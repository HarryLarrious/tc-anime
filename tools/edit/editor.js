import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";

// ---------------------------------------------------------------- rig ----
// The rig, as in tc-dungeon_quest: feet at the origin, face towards -z,
// right side +x, y up, 1 unit = 1 block. Joints follow R6: the torso (root
// joint at its centre) carries the head (neck), arms (shoulders) and legs
// (hips). Joint rest positions are relative to the torso joint.
const PARTS = [
  { id: "head",     name: "Head",      idx: 0 },
  { id: "torso",    name: "Torso",     idx: 1 },
  { id: "rightArm", name: "Right Arm", idx: 2 },
  { id: "leftArm",  name: "Left Arm",  idx: 3 },
  { id: "rightLeg", name: "Right Leg", idx: 4 },
  { id: "leftLeg",  name: "Left Leg",  idx: 5 },
  { id: "sword",    name: "Weapon (wrist)", idx: 6 },
];
const DEF = {
  torso:    { rest: [0, 1.125, 0],     size: [8, 12, 4], centre: [0, 0, 0] },
  head:     { rest: [0, 0.375, 0],     size: [8, 8, 8],  centre: [0, 0.25, 0] },
  rightArm: { rest: [0.375, 0.375, 0], size: [4, 12, 4], centre: [0, -0.375, 0] },
  leftArm:  { rest: [-0.375, 0.375, 0],size: [4, 12, 4], centre: [0, -0.375, 0] },
  rightLeg: { rest: [0.125, -0.375, 0],size: [4, 12, 4], centre: [0, -0.375, 0] },
  leftLeg:  { rest: [-0.125, -0.375, 0],size:[4, 12, 4], centre: [0, -0.375, 0] },
  sword:    { rest: [0, -0.65, 0] },
};
const D2R = Math.PI / 180;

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

// ---------------------------------------------------------------- skin ----
const skinCanvas = document.createElement("canvas");
skinCanvas.width = skinCanvas.height = 64;
const skinTex = new THREE.CanvasTexture(skinCanvas);
skinTex.magFilter = THREE.NearestFilter;
skinTex.minFilter = THREE.NearestFilter;
skinTex.colorSpace = THREE.SRGBColorSpace;

function defaultSkin() {
  const g = skinCanvas.getContext("2d");
  g.clearRect(0, 0, 64, 64);
  const box = (u, v, w, h, d, col) => {
    g.fillStyle = col;
    g.fillRect(u + d, v, w * 2, d);
    g.fillRect(u, v + d, 2 * d + 2 * w, h);
  };
  box(0, 0, 8, 8, 8, "#c99a74");
  g.fillStyle = "#2b2b33"; g.fillRect(10, 11, 1, 1); g.fillRect(13, 11, 1, 1);
  g.fillStyle = "#8a5a44"; g.fillRect(10, 14, 4, 1);
  g.fillStyle = "#5b3a26"; g.fillRect(8, 0, 8, 8); g.fillRect(8, 8, 8, 2);
  g.fillRect(0, 8, 8, 2); g.fillRect(16, 8, 16, 2);
  box(16, 16, 8, 12, 4, "#3f7fae");
  box(40, 16, 4, 12, 4, "#5a9bc9");
  box(32, 48, 4, 12, 4, "#4d8bb7");
  box(0, 16, 4, 12, 4, "#3b4a6b");
  box(16, 48, 4, 12, 4, "#33415f");
  skinTex.needsUpdate = true;
}

function loadSkin(url) {
  const img = new Image();
  img.onload = () => {
    const g = skinCanvas.getContext("2d");
    g.clearRect(0, 0, 64, 64);
    g.drawImage(img, 0, 0, 64, 64);
    skinTex.needsUpdate = true;
  };
  img.src = url;
}
defaultSkin();

// ---------------------------------------------------------------- joints ----
const rig = new THREE.Group();
scene.add(rig);
const joints = {}, meshes = [];
for (const p of PARTS) {
  const j = new THREE.Group();
  j.name = p.id;
  const d = DEF[p.id];
  if (d.size) {
    const geo = new THREE.BoxGeometry(d.size[0] / 16, d.size[1] / 16, d.size[2] / 16);
    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, map: skinTex, roughness: 0.9 });
    const m = new THREE.Mesh(geo, mat);
    m.position.set(d.centre[0] / 16, d.centre[1] / 16, d.centre[2] / 16);
    m.userData.part = p.id;
    j.add(m);
    meshes.push(m);
  }
  joints[p.id] = j;
}
rig.add(joints.torso);
for (const id of ["head", "rightArm", "leftArm", "rightLeg", "leftLeg"]) joints.torso.add(joints[id]);

// the weapon: a simple blade in the right fist
{
  const j = new THREE.Group();
  const blade = new THREE.Mesh(
    new THREE.BoxGeometry(0.12, 1.6, 0.05),
    new THREE.MeshStandardMaterial({ color: 0xcfd6de, roughness: 0.4, metalness: 0.6 }));
  blade.position.y = 0.8;
  const grip = new THREE.Mesh(
    new THREE.BoxGeometry(0.09, 0.4, 0.09),
    new THREE.MeshStandardMaterial({ color: 0x5b3a26, roughness: 0.9 }));
  j.add(blade, grip);
  j.visible = false;
  joints.sword.add(j);
}

// ---------------------------------------------------------------- anim ----
let anim = { name: "new", length: 20, step: 2, loop: 0, tracks: {} };
let selected = [];
let mode = "rot";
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

function pushHistory() {
  history.push(JSON.stringify(anim));
  if (history.length > 100) history.shift();
  future.length = 0;
}
function undo() {
  if (!history.length) return;
  future.push(JSON.stringify(anim));
  anim = JSON.parse(history.pop());
  syncAll();
}
function redo() {
  if (!future.length) return;
  history.push(JSON.stringify(anim));
  anim = JSON.parse(future.pop());
  syncAll();
}

function track(id) {
  if (!anim.tracks[id]) anim.tracks[id] = [];
  return anim.tracks[id];
}

/** The pose of a part at tick t: {pos, rot}, eased between keys. */
function sample(id, t) {
  const keys = anim.tracks[id];
  if (!keys || !keys.length) return { pos: [0, 0, 0], rot: [0, 0, 0] };
  if (t <= keys[0].t) return { pos: keys[0].pos || [0, 0, 0], rot: keys[0].rot || [0, 0, 0] };
  if (t >= keys[keys.length - 1].t) {
    const k = keys[keys.length - 1];
    return { pos: k.pos || [0, 0, 0], rot: k.rot || [0, 0, 0] };
  }
  let i = 0;
  while (keys[i + 1].t <= t) i++;
  const a = keys[i], b = keys[i + 1];
  const u = ease(a, b, (t - a.t) / (b.t - a.t));
  const mix = (x, y) => x.map((v, n) => v + (y[n] - v) * u);
  const pa = a.pos || b.pos || [0, 0, 0], pb = b.pos || a.pos || [0, 0, 0];
  const ra = a.rot || b.rot || [0, 0, 0], rb = b.rot || a.rot || [0, 0, 0];
  return { pos: mix(pa, pb), rot: mix(ra, rb) };
}

const EASE = {
  Linear: t => t,
  Sine: t => 1 - Math.cos(t * Math.PI / 2),
  Quad: t => t * t,
  Cubic: t => t ** 3,
  Quart: t => t ** 4,
  Quint: t => t ** 5,
  Expo: t => t === 0 ? 0 : 2 ** (10 * t - 10),
  Circ: t => 1 - Math.sqrt(Math.max(0, 1 - t * t)),
  Back: t => 2.70158 * t ** 3 - 1.70158 * t * t,
  Elastic: t => t === 0 || t === 1 ? t : -(2 ** (10 * t - 10)) * Math.sin((t * 10 - 10.75) * (2 * Math.PI / 3)),
  Bounce: t => 1 - bounceOut(1 - t),
};
function bounceOut(t) {
  const n = 7.5625, d = 2.75;
  if (t < 1 / d) return n * t * t;
  if (t < 2 / d) { t -= 1.5 / d; return n * t * t + 0.75; }
  if (t < 2.5 / d) { t -= 2.25 / d; return n * t * t + 0.9375; }
  t -= 2.625 / d;
  return n * t * t + 0.984375;
}
function ease(a, b, u) {
  const f = EASE[a.ease] || EASE.Linear;
  if (a.ease === "Linear" || a.dir === "In") return f(u);
  if (a.dir === "Out") return 1 - f(1 - u);
  return u < 0.5 ? f(u * 2) / 2 : 1 - f((1 - u) * 2) / 2;
}

/** Put the rig in the pose of tick t. */
function applyPose(t) {
  for (const p of PARTS) {
    const j = joints[p.id];
    const s = sample(p.id, t);
    const d = DEF[p.id];
    j.rotation.set(s.rot[0] * D2R, s.rot[1] * D2R, s.rot[2] * D2R, "XYZ");
    j.position.set(d.rest[0] + s.pos[0], d.rest[1] + s.pos[1], d.rest[2] + s.pos[2]);
  }
  joints.sword.visible = anim.tracks.sword && anim.tracks.sword.length > 0;
  rig.updateMatrixWorld(true);
}

function syncAll() {
  $("animName").value = anim.name;
  $("length").value = anim.length;
  $("loop").checked = !!anim.loop;
  $("step").value = String(anim.step);
  drawTimeline();
  updateSide();
  refreshDrives();
}

// ---------------------------------------------------------------- gizmo ----
const gizmo = new TransformControls(camera, renderer.domElement);
gizmo.addEventListener("dragging-changed", e => orbit.enabled = !e.value);
gizmo.addEventListener("objectChange", () => {
  if (!selected.length) return;
  const id = selected[0];
  const j = joints[id];
  const s = sample(id, time);
  if (mode === "rot") {
    const e = new THREE.Euler().setFromQuaternion(j.quaternion, "XYZ");
    s.rot = [e.x / D2R, e.y / D2R, e.z / D2R];
  } else {
    const d = DEF[id];
    s.pos = [j.position.x - d.rest[0], j.position.y - d.rest[1], j.position.z - d.rest[2]];
  }
  setKey(id, time, s);
  updateSide();
  drawTimeline();
  markDirty();
});
scene.add(gizmo);

function selectPart(id, additive) {
  if (!additive) {
    selected = [id];
    gizmo.attach(joints[id]);
    gizmo.setMode(mode);
    gizmo.setSpace(localSpace ? "local" : "world");
  } else {
    const i = selected.indexOf(id);
    if (i >= 0) selected.splice(i, 1);
    else selected.push(id);
    if (selected.length) gizmo.attach(joints[selected[0]]);
    else gizmo.detach();
  }
  updateSide();
}

// raycast picking
const ray = new THREE.Raycaster();
const mouse = new THREE.Vector2();
renderer.domElement.addEventListener("pointerdown", e => {
  if (e.button !== 0) return;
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
  const k = i >= 0 ? keys[i] : { t };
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
  for (const p of PARTS) {
    if (p.id === "sword" && !anim.tracks.sword) continue;
    const s = sample(p.id, time);
    setKey(p.id, time, s);
  }
  drawTimeline();
  markDirty();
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
  const keys = track(id);
  $("groupNote").textContent = keys.length ? `${keys.length} key(s)` : "no keys yet";
}
for (const [el, idx] of [["rx", 0], ["ry", 1], ["rz", 2]]) {
  $(el).addEventListener("change", () => {
    if (!selected.length) return;
    pushHistory();
    const id = selected[0];
    const s = sample(id, time);
    s.rot[idx] = +$(el).value;
    setKey(id, time, s);
    updateSide(); drawTimeline(); markDirty();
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
    updateSide(); drawTimeline(); markDirty();
  });
}

$("modeRot").onclick = () => setMode("rot");
$("modeMove").onclick = () => setMode("move");
function setMode(m) {
  mode = m;
  $("modeRot").classList.toggle("on", m === "rot");
  $("modeMove").classList.toggle("on", m === "move");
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
  drawTimeline(); updateSide(); markDirty();
};
$("btnDelKey").onclick = () => {
  if (!selected.length) return;
  pushHistory();
  for (const id of selected) deleteKeyAt(id, time);
  drawTimeline(); updateSide(); markDirty();
};
$("btnKeyAll").onclick = keyAll;
$("btnReset").onclick = () => {
  if (!selected.length) return;
  pushHistory();
  for (const id of selected) setKey(id, time, { pos: [0, 0, 0], rot: [0, 0, 0] });
  drawTimeline(); updateSide(); markDirty();
};

// easing selects
const easeSel = $("ease");
for (const k of Object.keys(EASE)) easeSel.add(new Option(k, k));
easeSel.onchange = () => {
  if (!selected.length) return;
  const id = selected[0];
  for (const k of track(id)) {
    if (k.t === time) k.ease = easeSel.value;
  }
  drawTimeline(); markDirty();
};
$("dir").onchange = () => {
  if (!selected.length) return;
  const id = selected[0];
  for (const k of track(id)) {
    if (k.t === time) k.dir = $("dir").value;
  }
  drawTimeline(); markDirty();
};

// drives: which parts the clip moves
const drivesEl = $("drives");
for (const p of PARTS) {
  const b = document.createElement("button");
  b.textContent = p.name;
  b.dataset.id = p.id;
  b.onclick = () => {
    const keys = anim.tracks[p.id];
    if (keys && keys.length) {
      delete anim.tracks[p.id];
    } else {
      anim.tracks[p.id] = [{ t: 0, pos: [0, 0, 0], rot: [0, 0, 0], ease: "Sine", dir: "InOut" }];
    }
    refreshDrives();
    drawTimeline(); markDirty();
  };
  drivesEl.appendChild(b);
}
function refreshDrives() {
  for (const b of drivesEl.children) {
    const has = anim.tracks[b.dataset.id] && anim.tracks[b.dataset.id].length;
    b.classList.toggle("on", !!has);
  }
}// ---------------------------------------------------------------- timeline ----
const timeEl = $("time");
const tcanvas = document.createElement("canvas");
timeEl.appendChild(tcanvas);
const tctx = tcanvas.getContext("2d");
const ROW_H = 22, HEAD_H = 18;
let selectedKeys = [];

function drawTimeline() {
  const w = timeEl.clientWidth, h = timeEl.clientHeight;
  if (tcanvas.width !== w || tcanvas.height !== h) {
    tcanvas.width = w;
    tcanvas.height = h;
  }
  const c = tctx;
  c.clearRect(0, 0, w, h);
  const rows = PARTS.filter(p => anim.tracks[p.id] && anim.tracks[p.id].length);
  const rowH = Math.min(ROW_H, (h - HEAD_H - 6) / Math.max(1, rows.length));
  const maxT = Math.max(anim.length, time, 1);
  const pad = 40;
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
let dragKey = null;
tcanvas.addEventListener("pointerdown", e => {
  const r = tcanvas.getBoundingClientRect();
  const x = e.clientX - r.left, y = e.clientY - r.top;
  const maxT = Math.max(anim.length, time, 1);
  const pad = 40;
  const t = Math.round(((x - pad) / (tcanvas.clientWidth - pad - 10)) * maxT);
  if (y < HEAD_H) {
    time = Math.max(0, Math.min(anim.length, t));
    applyPose(time);
    drawTimeline();
    updateSide();
    return;
  }
  const rows = PARTS.filter(p => anim.tracks[p.id] && anim.tracks[p.id].length);
  const rowH = Math.min(ROW_H, (tcanvas.clientHeight - HEAD_H - 6) / Math.max(1, rows.length));
  const ri = Math.floor((y - HEAD_H - 4) / rowH);
  if (ri >= 0 && ri < rows.length) {
    const p = rows[ri];
    // hit a key?
    const t2x = t2 => pad + (t2 / maxT) * (tcanvas.clientWidth - pad - 10);
    for (const k of anim.tracks[p.id]) {
      if (Math.abs(t2x(k.t) - x) < 6) {
        dragKey = { id: p.id, t: k.t };
        selectedKeys = [{ id: p.id, t: k.t }];
        selectPart(p.id, e.shiftKey);
        drawTimeline();
        return;
      }
    }
    // empty: move the playhead
    time = Math.max(0, Math.min(anim.length, t));
    selectedKeys = [];
    applyPose(time);
    drawTimeline();
    updateSide();
  }
});
tcanvas.addEventListener("pointermove", e => {
  if (!dragKey) return;
  const r = tcanvas.getBoundingClientRect();
  const maxT = Math.max(anim.length, time, 1);
  const pad = 40;
  const t = Math.max(0, Math.round(((e.clientX - r.left - pad) / (tcanvas.clientWidth - pad - 10)) * maxT));
  const keys = anim.tracks[dragKey.id];
  const k = keys.find(k => k.t === dragKey.t);
  if (k) {
    pushHistory();
    k.t = t;
    keys.sort((a, b) => a.t - b.t);
    dragKey.t = t;
    selectedKeys = [{ id: dragKey.id, t }];
    drawTimeline();
    markDirty();
  }
});
tcanvas.addEventListener("pointerup", () => dragKey = null);
tcanvas.addEventListener("dblclick", e => {
  // double-click adds a key for the selected part at that tick
  const r = tcanvas.getBoundingClientRect();
  const maxT = Math.max(anim.length, time, 1);
  const pad = 40;
  const t = Math.max(0, Math.round(((e.clientX - r.left - pad) / (tcanvas.clientWidth - pad - 10)) * maxT));
  if (!selected.length) return;
  pushHistory();
  for (const id of selected) {
    const s = sample(id, t);
    setKey(id, t, s);
  }
  drawTimeline();
  markDirty();
});

// ---------------------------------------------------------------- playback ----
let lastTick = 0;
function tick() {
  if (playing) {
    time += 1;
    if (time > anim.length) {
      if (anim.loop) time = 0;
      else { playing = false; $("btnPlay").textContent = "▶"; }
    }
    applyPose(time);
    drawTimeline();
    updateSide();
  }
  renderer.render(scene, camera);
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

$("btnPlay").onclick = () => {
  playing = !playing;
  $("btnPlay").textContent = playing ? "❚❚" : "▶";
};
$("btnStop").onclick = () => {
  time = 0;
  playing = false;
  $("btnPlay").textContent = "▶";
  applyPose(time);
  drawTimeline();
  updateSide();
};

// ---------------------------------------------------------------- fields ----
$("length").addEventListener("change", () => {
  anim.length = Math.max(1, Math.min(2000, +$("length").value || 1));
  drawTimeline();
  markDirty();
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
  const url = URL.createObjectURL(f);
  loadSkin(url);
  toast("Skin loaded.");
});

// ---------------------------------------------------------------- save/load ----
function markDirty() {
  dirty = true;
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
  const data = await (await fetch("/api/anim?name=" + encodeURIComponent(name))).json();
  anim = data;
  if (!anim.tracks) anim.tracks = {};
  time = 0;
  selected = [];
  gizmo.detach();
  syncAll();
  applyPose(time);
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
    return;
  }
  dirty = false;
  toast("Saved. Regenerating the plot code…\n" + (res.log || ""));
  loadAnims();
}

$("btnSave").onclick = save;
$("btnNew").onclick = () => {
  anim = { name: "new", length: 20, step: 2, loop: 0, tracks: {} };
  time = 0;
  selected = [];
  gizmo.detach();
  syncAll();
  applyPose(time);
  toast("New animation. Name it and save.");
};
$("btnDelete").onclick = async () => {
  if (!anim.name) return;
  if (!confirm(`Delete animation "${anim.name}"?`)) return;
  const r = await fetch("/api/anim?name=" + encodeURIComponent(anim.name), { method: "DELETE" });
  const res = await r.json();
  if (res.ok) {
    toast("Deleted.");
    $("btnNew").onclick();
    loadAnims();
  } else {
    toast("Not deleted: " + (res.error || "unknown"));
  }
};
$("btnSend").onclick = async () => {
  toast("Sending to the plot…", 15000);
  const r = await fetch("/api/send", { method: "POST" });
  const res = await r.json();
  toast(res.ok ? "Sent to the plot.\n" + (res.log || "") : "Send failed: " + (res.log || res.error || "unknown"), 10000);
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
        window.__copy = JSON.stringify(selected.map(id => ({ id, keys: anim.tracks[id] })));
        toast("Copied " + selected.join(", "));
      }
    } else if (e.key === "v") {
      e.preventDefault();
      if (window.__copy && selected.length) {
        pushHistory();
        const data = JSON.parse(window.__copy);
        for (const d of data) {
          if (selected.includes(d.id)) {
            anim.tracks[d.id] = d.keys.map(k => ({ ...k }));
          }
        }
        drawTimeline();
        markDirty();
        toast("Pasted.");
      }
    }
    return;
  }
  if (e.key === " ") { e.preventDefault(); $("btnPlay").click(); }
  else if (e.key === "ArrowLeft") { time = Math.max(0, time - 1); applyPose(time); drawTimeline(); updateSide(); }
  else if (e.key === "ArrowRight") { time = Math.min(anim.length, time + 1); applyPose(time); drawTimeline(); updateSide(); }
  else if (e.key === "Home") { $("btnStop").click(); }
  else if (e.key === "r" || e.key === "R") { setMode("rot"); }
  else if (e.key === "t" || e.key === "T") { setMode("move"); }
  else if (e.key === "g" || e.key === "G") { $("space").click(); }
  else if (e.key === "Delete" || e.key === "Backspace") { $("btnDelKey").click(); }
  else if (e.key === "a" || e.key === "A") { $("btnKeyAll").click(); }
});

window.addEventListener("resize", () => drawTimeline());
loadAnims();
syncAll();
applyPose(0);