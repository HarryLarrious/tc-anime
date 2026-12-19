import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import { PARTS, DEF, D2R, sample as sampleKeys, fillEases, makeSkin, drawSkin, makeRig, poseRig, fitView, fitCanvas } from "./rig.js";
import { makeBar, game } from "./bar.js";

const view = document.getElementById("view");
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(devicePixelRatio);
view.appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x1b1d22);
const camera = new THREE.PerspectiveCamera(40, 1, 0.05, 100);
camera.position.set(-2.6, 2.0, -4.2);
const orbit = new OrbitControls(camera, renderer.domElement);
orbit.target.set(0, 1.0, 0);
orbit.update();
scene.add(new THREE.HemisphereLight(0xffffff, 0x404050, 2.2));
const sun = new THREE.DirectionalLight(0xffffff, 1.6);
sun.position.set(-3, 6, -4);
scene.add(sun);
scene.add(new THREE.GridHelper(8, 8, 0x3a3e48, 0x2a2d34));
const fineGrid = new THREE.GridHelper(2, 32, 0x30333b, 0x262930);
fineGrid.position.y = 0.001;
scene.add(fineGrid);
{
  const s = new THREE.Shape();
  s.moveTo(0, -0.9); s.lineTo(0.12, -0.7); s.lineTo(-0.12, -0.7); s.closePath();
  const m = new THREE.Mesh(new THREE.ShapeGeometry(s), new THREE.MeshBasicMaterial({ color: 0x555a66, side: THREE.DoubleSide }));
  m.rotation.x = Math.PI / 2; m.position.y = 0.002;
  scene.add(m);
}

// ----------------------------------------------------------------- rig ----
const skinTex = makeSkin();
function loadSkin(url) {
  const img = new Image();
  img.onload = () => drawSkin(skinTex, img);
  img.src = url;        // (none saved yet: the plain one stays)
}
loadSkin("skin.png?" + Date.now());
const { group: rig, joints, meshes } = makeRig(skinTex);
scene.add(rig);

// ---------------------------------------------------------------- anim ----
let anim = { name: "new", length: 20, step: 2, loop: 0, tracks: {} };
let selected = [];
let mode = "rotate";
let localSpace = false;
let time = 0;
let playing = false;
let history = [], future = [];
let dirty = false;

const $ = id => document.getElementById(id);
const toastEl = $("toast");
let toastTimer = 0;
function toast(msg, ms = 4000) {
  toastEl.textContent = msg;
  toastEl.style.display = "block";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.style.display = "none", ms);
}
makeBar("/", toast);

function pushHistory() {
  history.push(JSON.stringify(anim));
  if (history.length > 100) history.shift();
  future.length = 0;
}
function undo() {
  if (!history.length) return;
  future.push(JSON.stringify(anim));
  anim = JSON.parse(history.pop());
  changed();
}
function redo() {
  if (!future.length) return;
  history.push(JSON.stringify(anim));
  anim = JSON.parse(future.pop());
  changed();
}

function track(id) {
  if (!anim.tracks[id]) anim.tracks[id] = [];
  return anim.tracks[id];
}

/** The pose of a part at tick t: {pos, rot}, eased between keys. */
function sample(id, t) { return sampleKeys(anim.tracks[id], t); }

/** Put the rig in the pose of tick t. */
function applyPose(t) {
  poseRig(joints, anim.tracks, t);
  rig.updateMatrixWorld(true);
}

function syncAll() {
  $("animName").value = anim.name;
  $("length").value = anim.length;
  $("loop").checked = !!anim.loop;
  $("step").value = String(anim.step || 2);
  time = Math.min(Math.round(time), anim.length);
  applyPose(time);
  drawTimeline();
  updateSide();
  refreshDrives();
}
/** After an edit: everything shows it, and it wants saving. */
function changed() {
  syncAll();
  markDirty();
}

// ---------------------------------------------------------------- gizmo ----
const gizmo = new TransformControls(camera, renderer.domElement);
gizmo.setMode(mode);
gizmo.addEventListener("dragging-changed", e => {
  orbit.enabled = !e.value;
  if (e.value) {
    if (playing) togglePlay();
    pushHistory();
  }
});
gizmo.addEventListener("objectChange", () => {
  if (!selected.length) return;
  const id = selected[0], j = joints[id], s = sample(id, time);
  if (mode === "rotate") s.rot = [j.rotation.x / D2R, j.rotation.y / D2R, j.rotation.z / D2R];
  else s.pos = j.position.toArray().map((v, n) => v - DEF[id].rest[n]);
  setKey(id, time, s);
  updateSide();
  refreshDrives();
  drawTimeline();
  markDirty();
});
scene.add(gizmo.getHelper());

function selectPart(id, additive) {
  if (!additive) selected = [id];
  else if (selected.includes(id)) selected = selected.filter(p => p !== id);
  else selected.push(id);
  if (selected.length) gizmo.attach(joints[selected[0]]);
  else gizmo.detach();
  for (const m of meshes) {
    const i = selected.indexOf(m.userData.part);
    m.material.emissive.set(i === 0 ? 0x5a3c08 : i > 0 ? 0x12306a : 0);
  }
  updateSide();
  drawTimeline();
}

// raycast picking
const ray = new THREE.Raycaster();
const mouse = new THREE.Vector2();
renderer.domElement.addEventListener("pointerdown", e => {
  if (e.button !== 0 || gizmo.axis) return;      // on the gizmo: not a click on the part behind it
  const r = renderer.domElement.getBoundingClientRect();
  mouse.x = ((e.clientX - r.left) / r.width) * 2 - 1;
  mouse.y = -((e.clientY - r.top) / r.height) * 2 + 1;
  ray.setFromCamera(mouse, camera);
  const hit = ray.intersectObjects(meshes, false)[0];
  if (hit) selectPart(hit.object.userData.part, e.shiftKey);
});

// ---------------------------------------------------------------- keys ----
function setKey(id, t, pose) {
  const keys = track(id);
  const i = keys.findIndex(k => k.t === t);
  // a new key goes on with the easing of the one before it
  const before = keys.filter(k => k.t < t).pop() || {};
  const k = i >= 0 ? keys[i] : { t, ease: before.ease || "Sine", dir: before.dir || "InOut" };
  if (pose.pos) k.pos = pose.pos.map(v => +v.toFixed(4));
  if (pose.rot) k.rot = pose.rot.map(v => +v.toFixed(4));
  if (i < 0) keys.push(k);
  keys.sort((a, b) => a.t - b.t);
  if (t > anim.length) anim.length = t;
}

function deleteKeyAt(id, t) {
  const keys = track(id);
  const i = keys.findIndex(k => k.t === t);
  if (i >= 0) keys.splice(i, 1);
}

function keyAll() {
  pushHistory();
  for (const p of PARTS) setKey(p.id, time, sample(p.id, time));
  changed();
}

// ---------------------------------------------------------------- side ----
function updateSide() {
  const id = selected[0];
  $("partName").textContent = id ? PARTS.find(p => p.id === id).name : "—";
  if (!id) return;
  const s = sample(id, time);
  $("rx").value = s.rot[0].toFixed(2);
  $("ry").value = s.rot[1].toFixed(2);
  $("rz").value = s.rot[2].toFixed(2);
  $("px").value = s.pos[0].toFixed(4);
  $("py").value = s.pos[1].toFixed(4);
  $("pz").value = s.pos[2].toFixed(4);
  const keys = anim.tracks[id] || [], key = keys.find(k => k.t === time);
  $("groupNote").textContent = keys.length ? `${keys.length} key(s)${key ? ", one at the playhead" : ""}` : "no keys yet";
  $("ease").disabled = $("dir").disabled = !key;
  $("ease").value = key?.ease || "Linear";
  $("dir").value = key?.dir || "InOut";
}
for (const [el, idx] of [["rx", 0], ["ry", 1], ["rz", 2]]) {
  $(el).addEventListener("change", () => {
    if (!selected.length) return;
    pushHistory();
    const id = selected[0];
    const s = sample(id, time);
    s.rot[idx] = +$(el).value;
    setKey(id, time, s);
    changed();
  });
}
for (const [el, idx] of [["px", 0], ["py", 1], ["pz", 2]]) {
  $(el).addEventListener("change", () => {
    if (!selected.length) return;
    pushHistory();
    const id = selected[0];
    const s = sample(id, time);
    s.pos[idx] = +$(el).value;
    setKey(id, time, s);
    changed();
  });
}

$("modeRot").onclick = () => setMode("rotate");
$("modeMove").onclick = () => setMode("translate");
function setMode(m) {
  mode = m;
  $("modeRot").classList.toggle("on", m === "rotate");
  $("modeMove").classList.toggle("on", m === "translate");
  gizmo.setMode(m);
}
$("space").onclick = () => {
  localSpace = !localSpace;
  $("space").textContent = localSpace ? "Local" : "World";
  gizmo.setSpace(localSpace ? "local" : "world");
};

$("btnKey").onclick = () => {
  if (!selected.length) return;
  pushHistory();
  for (const id of selected) {
    const s = sample(id, time);
    setKey(id, time, s);
  }
  changed();
};
$("btnDelKey").onclick = () => {
  if (!selected.length) return;
  pushHistory();
  for (const id of selected) deleteKeyAt(id, time);
  changed();
};
$("btnKeyAll").onclick = keyAll;
$("btnReset").onclick = () => {
  if (!selected.length) return;
  pushHistory();
  for (const id of selected) setKey(id, time, { pos: [0, 0, 0], rot: [0, 0, 0] });
  changed();
};

// easing selects: for the key at the playhead of every selected part
fillEases($("ease"));
for (const field of ["ease", "dir"]) {
  $(field).onchange = () => {
    pushHistory();
    for (const id of selected) {
      const k = (anim.tracks[id] || []).find(k => k.t === time);
      if (k) k[field] = $(field).value;
    }
    changed();
  };
}

// drives: which parts the clip moves
const drivesEl = $("drives");
for (const p of PARTS) {
  const b = document.createElement("button");
  b.textContent = p.name;
  b.dataset.id = p.id;
  b.onclick = () => {
    const keys = anim.tracks[p.id];
    pushHistory();
    if (keys && keys.length) {
      delete anim.tracks[p.id];
    } else {
      anim.tracks[p.id] = [{ t: 0, pos: [0, 0, 0], rot: [0, 0, 0], ease: "Sine", dir: "InOut" }];
    }
    changed();
  };
  drivesEl.appendChild(b);
}
function refreshDrives() {
  for (const b of drivesEl.children) {
    const has = anim.tracks[b.dataset.id] && anim.tracks[b.dataset.id].length;
    b.classList.toggle("on", !!has);
  }
}

// ---------------------------------------------------------------- timeline ----
const timeEl = $("time");
const tcanvas = document.createElement("canvas");
timeEl.appendChild(tcanvas);
const ROW_H = 22, HEAD_H = 18;
let selectedKeys = [];

function drawTimeline() {
  const w = timeEl.clientWidth, h = timeEl.clientHeight;
  const c = fitCanvas(tcanvas, timeEl);
  c.clearRect(0, 0, w, h);
  const rows = PARTS.filter(p => anim.tracks[p.id] && anim.tracks[p.id].length);
  const rowH = Math.min(ROW_H, (h - HEAD_H - 6) / Math.max(1, rows.length));
  const maxT = Math.max(anim.length, time, 1);
  const pad = 60;
  const t2x = t => pad + (t / maxT) * (w - pad - 10);

  // ruler
  c.fillStyle = "#1b1d22";
  c.fillRect(0, 0, w, HEAD_H);
  c.strokeStyle = "#33363f";
  c.beginPath();
  c.moveTo(0, HEAD_H - 0.5); c.lineTo(w, HEAD_H - 0.5);
  c.stroke();
  c.fillStyle = "#8b8f99";
  c.font = "10px system-ui";
  const stepT = maxT > 200 ? 20 : maxT > 100 ? 10 : maxT > 40 ? 5 : 1;
  for (let t = 0; t <= maxT; t += stepT) {
    const x = t2x(t);
    c.fillRect(x, HEAD_H - 5, 1, 5);
    c.fillText(String(t), x + 2, HEAD_H - 7);
  }

  // rows
  rows.forEach((p, ri) => {
    const y = HEAD_H + 4 + ri * rowH;
    c.fillStyle = selected.includes(p.id) ? "#23262c" : "#1f2126";
    c.fillRect(0, y, w, rowH);
    c.strokeStyle = "#33363f";
    c.beginPath();
    c.moveTo(0, y + rowH - 0.5); c.lineTo(w, y + rowH - 0.5);
    c.stroke();
    c.fillStyle = "#8b8f99";
    c.font = "10px system-ui";
    c.fillText(p.name, 6, y + rowH / 2 + 3);
    // keys
    for (const k of anim.tracks[p.id]) {
      const x = t2x(k.t);
      const sel = selectedKeys.some(s => s.id === p.id && s.t === k.t);
      c.fillStyle = sel ? "#4f8cff" : "#e7e9ee";
      c.beginPath();
      c.moveTo(x, y + rowH / 2 - 4);
      c.lineTo(x + 4, y + rowH / 2);
      c.lineTo(x, y + rowH / 2 + 4);
      c.lineTo(x - 4, y + rowH / 2);
      c.closePath();
      c.fill();
      if (sel) {
        c.strokeStyle = "#e0a33a";
        c.stroke();
      }
    }
  });

  // playhead
  const x = t2x(time);
  c.strokeStyle = "#e0a33a";
  c.beginPath();
  c.moveTo(x, 0); c.lineTo(x, h);
  c.stroke();
  c.fillStyle = "#e0a33a";
  c.beginPath();
  c.moveTo(x - 5, 0); c.lineTo(x + 5, 0); c.lineTo(x, 7);
  c.closePath();
  c.fill();
  $("clock").textContent = `tick ${Math.round(time)} / ${anim.length}`;
}

// timeline interaction
let dragKey = null, scrubbing = false;
/** The tick under the pointer. */
function tickAt(e) {
  const maxT = Math.max(anim.length, time, 1);
  const x = e.clientX - tcanvas.getBoundingClientRect().left;
  return Math.max(0, Math.round(((x - 60) / (tcanvas.clientWidth - 70)) * maxT));
}
function setTime(t) {
  time = Math.max(0, Math.min(anim.length, t));
  applyPose(time);
  drawTimeline();
  updateSide();
}
tcanvas.addEventListener("pointerdown", e => {
  const r = tcanvas.getBoundingClientRect();
  const x = e.clientX - r.left, y = e.clientY - r.top;
  if (playing) togglePlay();
  tcanvas.setPointerCapture(e.pointerId);
  const maxT = Math.max(anim.length, time, 1);
  const rows = PARTS.filter(p => anim.tracks[p.id] && anim.tracks[p.id].length);
  const rowH = Math.min(ROW_H, (tcanvas.clientHeight - HEAD_H - 6) / Math.max(1, rows.length));
  const p = y >= HEAD_H ? rows[Math.floor((y - HEAD_H - 4) / rowH)] : null;
  if (p) {
    const t2x = t => 60 + (t / maxT) * (tcanvas.clientWidth - 70);
    const k = anim.tracks[p.id].find(k => Math.abs(t2x(k.t) - x) < 6);
    if (k) {
      dragKey = { id: p.id, t: k.t, moved: false };
      selectedKeys = [{ id: p.id, t: k.t }];
      selectPart(p.id, e.shiftKey);
      return;
    }
    if (x < 60) { selectPart(p.id, e.shiftKey); return; }
  }
  scrubbing = true;
  selectedKeys = [];
  setTime(tickAt(e));
});
tcanvas.addEventListener("pointermove", e => {
  if (scrubbing) return setTime(tickAt(e));
  if (!dragKey) return;
  const t = tickAt(e), keys = anim.tracks[dragKey.id];
  const k = keys.find(k => k.t === dragKey.t);
  if (!k || t === k.t || t > anim.length || keys.some(o => o.t === t)) return;
  if (!dragKey.moved) { pushHistory(); dragKey.moved = true; }
  k.t = dragKey.t = t;
  keys.sort((a, b) => a.t - b.t);
  selectedKeys = [{ id: dragKey.id, t }];
  changed();
});
for (const ev of ["pointerup", "pointercancel"]) {
  tcanvas.addEventListener(ev, e => {
    if (dragKey && !dragKey.moved && ev === "pointerup") setTime(dragKey.t);   // a click on a key goes to it
    dragKey = null;
    scrubbing = false;
  });
}
tcanvas.addEventListener("dblclick", e => {
  // double-click adds a key for the selected part at that tick
  const t = Math.min(tickAt(e), anim.length);
  if (!selected.length) return;
  pushHistory();
  for (const id of selected) {
    const s = sample(id, t);
    setKey(id, t, s);
  }
  changed();
});

// ---------------------------------------------------------------- playback ----
let last = performance.now();
function frame(now) {
  const dt = Math.min(0.25, (now - last) / 1000);
  last = now;
  if (playing) {
    time += dt * 20;                     // 20 ticks a second
    if (time >= anim.length) {
      if (anim.loop) time %= anim.length;
      else { time = anim.length; togglePlay(); }
    }
    applyPose(time);
    drawTimeline();
    updateSide();
  }
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

function togglePlay() {
  playing = !playing;
  if (playing && time >= anim.length) time = 0;
  $("btnPlay").textContent = playing ? "❚❚" : "▶";
  if (!playing) setTime(Math.round(time));
}
$("btnPlay").onclick = togglePlay;
$("btnStop").onclick = () => {
  if (playing) togglePlay();
  setTime(0);
};

// ---------------------------------------------------------------- fields ----
$("length").addEventListener("change", () => {
  pushHistory();
  anim.length = Math.max(1, Math.min(2000, Math.round(+$("length").value) || 1));
  changed();
});
$("loop").addEventListener("change", () => {
  anim.loop = $("loop").checked ? 1 : 0;
  markDirty();
});
$("step").addEventListener("change", () => {
  anim.step = +$("step").value;
  markDirty();
});
$("animName").addEventListener("change", () => {
  anim.name = $("animName").value.trim().toLowerCase().replace(/[^a-z0-9_]/g, "_");
  $("animName").value = anim.name;
  markDirty();
});
$("skinFile").addEventListener("change", e => {
  const f = e.target.files[0];
  if (!f) return;
  loadSkin(URL.createObjectURL(f));
  fetch("/api/skin", { method: "POST", body: f }).then(r => r.json())
    .then(res => toast(res.ok ? "Skin loaded." : "Skin not kept: " + res.error))
    .catch(() => toast("Skin not kept: the server is not reachable."));
});

// ---------------------------------------------------------------- save/load ----
function markDirty() {
  dirty = true;
  $("btnSave").classList.add("on");
}
function markSaved() {
  dirty = false;
  $("btnSave").classList.remove("on");
}
window.addEventListener("beforeunload", e => { if (dirty) e.preventDefault(); });
const leaveOk = () => !dirty || confirm("This animation has changes that aren't saved. Leave it?");
/** Show another animation. */
function show(data) {
  anim = { name: "new", length: 20, step: 2, loop: 0, ...data, tracks: data.tracks || {} };
  if (playing) togglePlay();
  time = 0;
  selected = [];
  selectedKeys = [];
  history = [];
  future = [];
  gizmo.detach();
  for (const m of meshes) m.material.emissive.set(0);
  syncAll();
  markSaved();
}

async function loadAnims() {
  try {
    const names = await (await fetch("/api/anims")).json();
    const sel = $("animList");
    sel.innerHTML = "";
    sel.add(new Option(names.length ? "Open…" : "No saved animations", ""));
    for (const n of names) sel.add(new Option(n, n));
  } catch {
    toast("Server not reachable: run python3 tools/edit.py");
  }
}

async function openAnim(name) {
  if (!name) return;
  if (!leaveOk()) { $("animList").value = ""; return; }
  const data = await (await fetch("/api/anim?name=" + encodeURIComponent(name))).json();
  show(data);
  toast(`Opened ${name}.`);
}

async function save() {
  const body = JSON.stringify(anim);
  const r = await fetch("/api/anim", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
  });
  const res = await r.json();
  if (!res.ok) {
    toast("Not saved: " + (res.error || res.log || "unknown"));
    return false;
  }
  markSaved();
  toast("Saved.\n" + (res.log || ""));
  loadAnims();
  return true;
}

$("btnSave").onclick = save;
$("btnNew").onclick = () => {
  if (!leaveOk()) return;
  show({});
  toast("New animation. Name it and save.");
};
$("btnDelete").onclick = async () => {
  if (!anim.name) return;
  if (!confirm(`Delete animation "${anim.name}"?`)) return;
  const r = await fetch("/api/anim?name=" + encodeURIComponent(anim.name), { method: "DELETE" });
  const res = await r.json();
  if (res.ok) {
    toast("Deleted.");
    show({});
    loadAnims();
  } else {
    toast("Not deleted: " + (res.error || res.log || "unknown"));
  }
};
$("btnSend").onclick = async () => {
  if (dirty && !await save()) return;
  await game(toast, { do: "send" }, "Sending to the plot…");
};
$("animList").onchange = () => openAnim($("animList").value);

// ---------------------------------------------------------------- keys ----
window.addEventListener("keydown", e => {
  if (e.target.tagName === "INPUT" || e.target.tagName === "SELECT") return;
  if (e.ctrlKey || e.metaKey) {
    if (e.key === "s") { e.preventDefault(); save(); }
    else if (e.key === "z") { e.preventDefault(); undo(); }
    else if (e.key === "y") { e.preventDefault(); redo(); }
    else if (e.key === "c") {
      e.preventDefault();
      if (selected.length) {
        window.__copy = JSON.stringify(selected.map(id => ({ id, keys: anim.tracks[id] || [] })));
        toast("Copied " + selected.join(", "));
      }
    } else if (e.key === "v") {
      e.preventDefault();
      if (window.__copy && selected.length) {
        pushHistory();
        const data = JSON.parse(window.__copy);
        // one part's keys go onto every selected part; several go back onto their own
        for (const id of selected) {
          const d = data.length === 1 ? data[0] : data.find(d => d.id === id);
          if (d) anim.tracks[id] = structuredClone(d.keys);
        }
        changed();
        toast("Pasted.");
      }
    }
    return;
  }
  if (e.key === " ") { e.preventDefault(); $("btnPlay").click(); }
  else if (e.key === "ArrowLeft") { e.preventDefault(); if (playing) togglePlay(); setTime(time - 1); }
  else if (e.key === "ArrowRight") { e.preventDefault(); if (playing) togglePlay(); setTime(time + 1); }
  else if (e.key === "Home") { $("btnStop").click(); }
  else if (e.key === "r" || e.key === "R") { setMode("rotate"); }
  else if (e.key === "t" || e.key === "T") { setMode("translate"); }
  else if (e.key === "g" || e.key === "G") { $("space").click(); }
  else if (e.key === "Delete" || e.key === "Backspace") { $("btnDelKey").click(); }
  else if (e.key === "a" || e.key === "A") { $("btnKeyAll").click(); }
});

new ResizeObserver(drawTimeline).observe(timeEl);
fitView(view, renderer, camera);
loadAnims();
syncAll();
