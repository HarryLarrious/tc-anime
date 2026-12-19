import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

// ---------------------------------------------------------------- state ----
let show = {
  name: "new", length: 200,
  scene: null,          // tc-builder boxes JSON: {strings, min, size, ...}
  characters: [],       // {name, skin, pos:[x,y,z], yaw, anim, at, dur}
  shots: [],            // {t, eye:[x,y,z], look:[x,y,z], ease, dir}
  events: [],           // {t, say, at:[x,y,z]|null, speak, sound}
};
let selChar = -1, selShot = -1, selEvent = -1;
let time = 0, playing = false;
let history = [], future = [];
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
  history.push(JSON.stringify(show));
  if (history.length > 60) history.shift();
  future.length = 0;
}
function undo() { if (history.length) { future.push(JSON.stringify(show)); show = JSON.parse(history.pop()); syncAll(); } }
function redo() { if (future.length) { history.push(JSON.stringify(show)); show = JSON.parse(future.pop()); syncAll(); } }

// ---------------------------------------------------------------- scene ----
const view = $("view");
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(devicePixelRatio);
view.appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x1b1d22);
const camera = new THREE.PerspectiveCamera(50, 1, 0.05, 2000);
camera.position.set(12, 9, 16);
const orbit = new OrbitControls(camera, renderer.domElement);
orbit.target.set(0, 1.5, 0);
orbit.update();
scene.add(new THREE.HemisphereLight(0xffffff, 0x404050, 2.2));
const sun = new THREE.DirectionalLight(0xffffff, 1.6);
sun.position.set(-30, 60, -20);
scene.add(sun);
scene.add(new THREE.GridHelper(64, 64, 0x3a3e48, 0x2a2d34));

const MAT_COLORS = [0x8a7f6a, 0x6f8f5a, 0x7a8a99, 0x99705a, 0x5a7a99, 0x998a5a, 0x7a5a8a, 0x5a998a,
  0x995a5a, 0x5a5a99, 0x8a995a, 0x995a8a, 0x6a6a6a, 0x996a3a, 0x3a6a99, 0x993a6a];

let sceneMeshes = [];
function clearScene() {
  for (const m of sceneMeshes) scene.remove(m);
  sceneMeshes = [];
}

/** Load a tc-builder "boxes" scene into instanced meshes. Each build string
    is gzip+base64 of a JSON list of fills [x, y, z, sx, sy, sz, matId]. */
async function loadSceneData(data) {
  clearScene();
  const strings = data.strings || data.builds || (Array.isArray(data) ? data : null);
  if (!strings) { toast("That file has no build strings."); return; }
  const min = data.min || [0, 0, 0];
  const size = data.size || [16, 16, 16];
  const fills = [];
  for (const s of strings) {
    try {
      const bin = Uint8Array.from(atob(s), c => c.charCodeAt(0));
      const stream = new Blob([bin]).stream().pipeThrough(new DecompressionStream("gzip"));
      const text = await new Response(stream).text();
      const list = JSON.parse(text);
      for (const f of list) fills.push(f);
    } catch { /* skip */ }
  }
  if (!fills.length) { toast("No fills decoded from the scene."); return; }
  const byMat = new Map();
  for (const f of fills) {
    const id = f[6] !== undefined ? f[6] : 0;
    if (!byMat.has(id)) byMat.set(id, []);
    byMat.get(id).push(f);
  }
  const geo = new THREE.BoxGeometry(1, 1, 1);
  let i = 0;
  for (const [id, list] of byMat) {
    const mat = new THREE.MeshStandardMaterial({ color: MAT_COLORS[id % MAT_COLORS.length], roughness: 0.95 });
    const inst = new THREE.InstancedMesh(geo, mat, list.length);
    const m = new THREE.Matrix4();
    list.forEach((f, n) => {
      m.makeScale(f[3], f[4], f[5]);
      m.setPosition(min[0] + f[0] + f[3] / 2, min[1] + f[1] + f[4] / 2, min[2] + f[2] + f[5] / 2);
      inst.setMatrixAt(n, m);
    });
    inst.instanceMatrix.needsUpdate = true;
    inst.userData.mat = id;
    scene.add(inst);
    sceneMeshes.push(inst);
    i++;
  }
  orbit.target.set(min[0] + size[0] / 2, min[1] + size[1] / 2, min[2] + size[2] / 2);
  const d = Math.max(size[0], size[2]) * 0.9 + 10;
  camera.position.set(orbit.target.x + d * 0.7, orbit.target.y + d * 0.5, orbit.target.z + d * 0.7);
  orbit.update();
  toast(`Scene loaded: ${fills.length} fills, ${i} materials.`);
}

// ---------------------------------------------------------------- rigs ----
// A simple standing rig per character: six boxes, posed by the anim's baked
// frames when one is set (the game's rig is the same shape, with the skin's
// textures on it).
const rigGroups = new Map();   // character name -> {group, parts:{id:mesh}}
const RIG_DEF = {
  head:     { size: [8, 8, 8],  pos: [0, 1.875, 0], col: 0xc99a74 },
  torso:    { size: [8, 12, 4], pos: [0, 1.125, 0], col: 0x3f7fae },
  rightArm: { size: [4, 12, 4], pos: [0.375, 1.125, 0], col: 0x5a9bc9 },
  leftArm:  { size: [4, 12, 4], pos: [-0.375, 1.125, 0], col: 0x4d8bb7 },
  rightLeg: { size: [4, 12, 4], pos: [0.125, 0.375, 0], col: 0x3b4a6b },
  leftLeg:  { size: [4, 12, 4], pos: [-0.125, 0.375, 0], col: 0x33415f },
};

function makeRig(name) {
  const g = new THREE.Group();
  g.name = name;
  const parts = {};
  for (const [id, d] of Object.entries(RIG_DEF)) {
    const m = new THREE.Mesh(
      new THREE.BoxGeometry(d.size[0] / 16, d.size[1] / 16, d.size[2] / 16),
      new THREE.MeshStandardMaterial({ color: d.col, roughness: 0.9 }));
    m.position.set(...d.pos);
    m.userData.part = id;
    g.add(m);
    parts[id] = m;
  }
  scene.add(g);
  rigGroups.set(name, { group: g, parts });
  return rigGroups.get(name);
}

function removeRig(name) {
  const r = rigGroups.get(name);
  if (!r) return;
  scene.remove(r.group);
  rigGroups.delete(name);
}

function syncRigs() {
  const names = new Set(show.characters.map(c => c.name));
  for (const n of [...rigGroups.keys()]) if (!names.has(n)) removeRig(n);
  for (const c of show.characters) {
    let r = rigGroups.get(c.name);
    if (!r) r = makeRig(c.name);
    r.group.position.set(c.pos[0], c.pos[1], c.pos[2]);
    r.group.rotation.y = (c.yaw || 0) * Math.PI / 180;
    r.group.visible = time >= (c.at || 0) && (c.dur ? time < (c.at || 0) + c.dur : true);
  }
}

// ---------------------------------------------------------------- markers ----
const markerGroup = new THREE.Group();
scene.add(markerGroup);

function syncMarkers() {
  while (markerGroup.children.length) markerGroup.remove(markerGroup.children[0]);
  show.characters.forEach((c, i) => {
    const m = new THREE.Mesh(
      new THREE.ConeGeometry(0.3, 0.8, 8),
      new THREE.MeshBasicMaterial({ color: i === selChar ? 0xe0a33a : 0x4f8cff }));
    m.position.set(c.pos[0], c.pos[1] + 2.4, c.pos[2]);
    m.rotation.x = Math.PI;
    m.userData = { kind: "char", i };
    markerGroup.add(m);
  });
  show.shots.forEach((s, i) => {
    const m = new THREE.Mesh(
      new THREE.SphereGeometry(0.25, 8, 8),
      new THREE.MeshBasicMaterial({ color: i === selShot ? 0xe0a33a : 0x59d98c }));
    m.position.set(...s.eye);
    m.userData = { kind: "shot", i };
    markerGroup.add(m);
  });
}

// picking
const ray = new THREE.Raycaster();
const mouse = new THREE.Vector2();
renderer.domElement.addEventListener("pointerdown", e => {
  if (e.button !== 0) return;
  const r = renderer.domElement.getBoundingClientRect();
  mouse.x = ((e.clientX - r.left) / r.width) * 2 - 1;
  mouse.y = -((e.clientY - r.top) / r.height) * 2 + 1;
  ray.setFromCamera(mouse, camera);
  const hits = ray.intersectObjects(markerGroup.children, false);
  if (hits.length) {
    const { kind, i } = hits[0].object.userData;
    if (kind === "char") selectChar(i);
    else selectShot(i);
    return;
  }
  const rigHits = ray.intersectObjects([...rigGroups.values()].map(r => r.group), true);
  if (rigHits.length) {
    let o = rigHits[0].object;
    while (o && !o.name) o = o.parent;
    if (o) {
      const i = show.characters.findIndex(c => c.name === o.name);
      if (i >= 0) selectChar(i);
    }
  }
});

// ---------------------------------------------------------------- editing ----
function selectChar(i) { selChar = i; selShot = -1; selEvent = -1; syncSide(); syncMarkers(); }
function selectShot(i) { selShot = i; selChar = -1; selEvent = -1; syncSide(); syncMarkers(); }
function selectEvent(i) { selEvent = i; selChar = -1; selShot = -1; syncSide(); }

function syncSide() {
  const cl = $("charList");
  cl.innerHTML = "";
  show.characters.forEach((c, i) => {
    const d = document.createElement("div");
    d.className = "item" + (i === selChar ? " on" : "");
    d.innerHTML = `<span>${c.name}${c.anim ? " · " + c.anim : ""}</span><span class="del">×</span>`;
    d.onclick = e => {
      if (e.target.classList.contains("del")) {
        pushHistory();
        show.characters.splice(i, 1);
        if (selChar === i) selChar = -1;
        syncAll();
        return;
      }
      selectChar(i);
    };
    cl.appendChild(d);
  });
  $("charEdit").style.display = selChar >= 0 ? "" : "none";
  if (selChar >= 0) {
    const c = show.characters[selChar];
    $("charTitle").textContent = c.name || "character";
    $("cName").value = c.name || "";
    $("cSkin").value = c.skin || "";
    $("cX").value = c.pos[0]; $("cY").value = c.pos[1]; $("cZ").value = c.pos[2];
    $("cYaw").value = c.yaw || 0;
    $("cAt").value = c.at || 0;
    $("cDur").value = c.dur || 0;
    fillAnimSelect($("cAnim"), c.anim);
  }
  const sl = $("shotList");
  sl.innerHTML = "";
  show.shots.forEach((s, i) => {
    const d = document.createElement("div");
    d.className = "item" + (i === selShot ? " on" : "");
    d.innerHTML = `<span>shot @ ${s.t}</span><span class="del">×</span>`;
    d.onclick = e => {
      if (e.target.classList.contains("del")) {
        pushHistory();
        show.shots.splice(i, 1);
        if (selShot === i) selShot = -1;
        syncAll();
        return;
      }
      selectShot(i);
    };
    sl.appendChild(d);
  });
  $("shotEdit").style.display = selShot >= 0 ? "" : "none";
  if (selShot >= 0) {
    const s = show.shots[selShot];
    $("shotTitle").textContent = `Shot @ ${s.t}`;
    $("sX").value = s.eye[0]; $("sY").value = s.eye[1]; $("sZ").value = s.eye[2];
    $("lX").value = s.look[0]; $("lY").value = s.look[1]; $("lZ").value = s.look[2];
    $("sT").value = s.t;
    $("sEase").value = s.ease || "Sine";
    $("sDir").value = s.dir || "InOut";
  }
  const el = $("eventList");
  el.innerHTML = "";
  show.events.forEach((ev, i) => {
    const d = document.createElement("div");
    d.className = "item" + (i === selEvent ? " on" : "");
    const label = ev.say ? `"${ev.say.slice(0, 24)}${ev.say.length > 24 ? "…" : ""}"` : (ev.sound ? `♪ ${ev.sound}` : "event");
    d.innerHTML = `<span>${ev.t} · ${label}</span><span class="del">×</span>`;
    d.onclick = e => {
      if (e.target.classList.contains("del")) {
        pushHistory();
        show.events.splice(i, 1);
        if (selEvent === i) selEvent = -1;
        syncAll();
        return;
      }
      selectEvent(i);
    };
    el.appendChild(d);
  });
  $("eventEdit").style.display = selEvent >= 0 ? "" : "none";
  if (selEvent >= 0) {
    const ev = show.events[selEvent];
    $("eventTitle").textContent = `Event @ ${ev.t}`;
    $("eT").value = ev.t;
    fillSpeakSelect($("eSpeak"), ev.speak);
    $("eSay").value = ev.say || "";
    $("eX").value = ev.at ? ev.at[0] : "";
    $("eY").value = ev.at ? ev.at[1] : "";
    $("eZ").value = ev.at ? ev.at[2] : "";
    fillSoundSelect($("eSound"), ev.sound);
  }
  $("showInfo").textContent = `${show.characters.length} characters, ${show.shots.length} shots, ${show.events.length} events, ${show.length} ticks`;
}

function fillAnimSelect(sel, current) {
  sel.innerHTML = "";
  sel.add(new Option("(none)", ""));
  fetch("/api/anims").then(r => r.json()).then(names => {
    for (const n of names) sel.add(new Option(n, n));
    if (current) sel.value = current;
  }).catch(() => {});
}
function fillSpeakSelect(sel, current) {
  sel.innerHTML = "";
  sel.add(new Option("(narrator)", ""));
  for (const c of show.characters) sel.add(new Option(c.name, c.name));
  if (current) sel.value = current;
}
const SOUNDS = ["random.orb", "random.explode", "entity.wither.shoot", "block.note_block.pling",
  "entity.player.levelup", "random.anvil_land", "entity.enderdragon.growl", "ui.toast.challenge_complete"];
function fillSoundSelect(sel, current) {
  sel.innerHTML = "";
  sel.add(new Option("(none)", ""));
  for (const s of SOUNDS) sel.add(new Option(s, s));
  if (current) sel.value = current;
}

function bindField(id, get, set) {
  $(id).addEventListener("change", () => {
    if (selChar < 0 && selShot < 0 && selEvent < 0) return;
    pushHistory();
    set(get());
    syncAll();
  });
}
bindField("cName", () => $("cName").value.trim().toLowerCase().replace(/[^a-z0-9_]/g, "_"), v => show.characters[selChar].name = v);
bindField("cSkin", () => $("cSkin").value.trim(), v => show.characters[selChar].skin = v);
bindField("cX", () => +$("cX").value, v => show.characters[selChar].pos[0] = v);
bindField("cY", () => +$("cY").value, v => show.characters[selChar].pos[1] = v);
bindField("cZ", () => +$("cZ").value, v => show.characters[selChar].pos[2] = v);
bindField("cYaw", () => +$("cYaw").value, v => show.characters[selChar].yaw = v);
bindField("cAnim", () => $("cAnim").value, v => show.characters[selChar].anim = v);
bindField("cAt", () => +$("cAt").value, v => show.characters[selChar].at = v);
bindField("cDur", () => +$("cDur").value, v => show.characters[selChar].dur = v);
bindField("sX", () => +$("sX").value, v => show.shots[selShot].eye[0] = v);
bindField("sY", () => +$("sY").value, v => show.shots[selShot].eye[1] = v);
bindField("sZ", () => +$("sZ").value, v => show.shots[selShot].eye[2] = v);
bindField("lX", () => +$("lX").value, v => show.shots[selShot].look[0] = v);
bindField("lY", () => +$("lY").value, v => show.shots[selShot].look[1] = v);
bindField("lZ", () => +$("lZ").value, v => show.shots[selShot].look[2] = v);
bindField("sT", () => +$("sT").value, v => show.shots[selShot].t = v);
bindField("sEase", () => $("sEase").value, v => show.shots[selShot].ease = v);
bindField("sDir", () => $("sDir").value, v => show.shots[selShot].dir = v);
bindField("eT", () => +$("eT").value, v => show.events[selEvent].t = v);
bindField("eSpeak", () => $("eSpeak").value, v => show.events[selEvent].speak = v);
bindField("eSay", () => $("eSay").value, v => show.events[selEvent].say = v);
bindField("eSound", () => $("eSound").value, v => show.events[selEvent].sound = v);
const readAt = () => {
  const xs = [$("eX").value, $("eY").value, $("eZ").value];
  if (xs.every(v => v === "")) return null;
  return xs.map(v => +v);
};
for (const id of ["eX", "eY", "eZ"]) {
  $(id).addEventListener("change", () => {
    if (selEvent < 0) return;
    pushHistory();
    show.events[selEvent].at = readAt();
    syncAll();
  });
}

$("btnAddChar").onclick = () => {
  pushHistory();
  const name = "char" + (show.characters.length + 1);
  show.characters.push({ name, skin: "Steve", pos: [show.characters.length * 2, 0, 0], yaw: 0, anim: "", at: 0, dur: 0 });
  selectChar(show.characters.length - 1);
  syncAll();
};
$("btnAddShot").onclick = () => {
  pushHistory();
  show.shots.push({ t: time, eye: [8, 5, 10], look: [0, 1.5, 0], ease: "Sine", dir: "InOut" });
  selectShot(show.shots.length - 1);
  syncAll();
};
$("btnAddEvent").onclick = () => {
  pushHistory();
  show.events.push({ t: time, say: "", speak: "", at: null, sound: "" });
  selectEvent(show.events.length - 1);
  syncAll();
};
$("cAtHere").onclick = () => { $("cAt").value = time; $("cAt").dispatchEvent(new Event("change")); };
$("cDurEnd").onclick = () => { $("cDur").value = 0; $("cDur").dispatchEvent(new Event("change")); };
$("sTHere").onclick = () => { $("sT").value = time; $("sT").dispatchEvent(new Event("change")); };
$("eTHere").onclick = () => { $("eT").value = time; $("eT").dispatchEvent(new Event("change")); };

const easeSel = $("sEase");
for (const k of ["Linear", "Sine", "Quad", "Cubic", "Quart", "Quint", "Expo", "Circ", "Back", "Elastic", "Bounce"]) {
  easeSel.add(new Option(k, k));
}// ---------------------------------------------------------------- timeline ----
const timeEl = $("time");
const tcanvas = document.createElement("canvas");
timeEl.appendChild(tcanvas);
const tctx = tcanvas.getContext("2d");

function drawTimeline() {
  const w = timeEl.clientWidth, h = timeEl.clientHeight;
  if (tcanvas.width !== w || tcanvas.height !== h) {
    tcanvas.width = w;
    tcanvas.height = h;
  }
  const c = tctx;
  c.clearRect(0, 0, w, h);
  const maxT = Math.max(show.length, time, 1);
  const pad = 40;
  const t2x = t => pad + (t / maxT) * (w - pad - 10);
  const HEAD_H = 16;

  c.fillStyle = "#1b1d22";
  c.fillRect(0, 0, w, HEAD_H);
  c.strokeStyle = "#33363f";
  c.beginPath(); c.moveTo(0, HEAD_H - 0.5); c.lineTo(w, HEAD_H - 0.5); c.stroke();
  c.fillStyle = "#8b8f99";
  c.font = "10px system-ui";
  const stepT = maxT > 1000 ? 100 : maxT > 400 ? 50 : maxT > 100 ? 20 : maxT > 40 ? 5 : 1;
  for (let t = 0; t <= maxT; t += stepT) {
    const x = t2x(t);
    c.fillRect(x, HEAD_H - 5, 1, 5);
    c.fillText(String(t), x + 2, HEAD_H - 7);
  }

  const lanes = show.characters.map((ch, i) => ({ kind: "char", i, label: ch.name }));
  lanes.push({ kind: "shot", i: -1, label: "shots" });
  lanes.push({ kind: "event", i: -1, label: "events" });
  const rowH = Math.min(20, (h - HEAD_H - 6) / lanes.length);
  lanes.forEach((lane, ri) => {
    const y = HEAD_H + 4 + ri * rowH;
    c.fillStyle = "#1f2126";
    c.fillRect(0, y, w, rowH);
    c.strokeStyle = "#33363f";
    c.beginPath(); c.moveTo(0, y + rowH - 0.5); c.lineTo(w, y + rowH - 0.5); c.stroke();
    c.fillStyle = "#8b8f99";
    c.font = "10px system-ui";
    c.fillText(lane.label, 6, y + rowH / 2 + 3);
    if (lane.kind === "char") {
      const ch = show.characters[lane.i];
      const x0 = t2x(ch.at || 0);
      const x1 = t2x(ch.dur ? (ch.at || 0) + ch.dur : maxT);
      c.fillStyle = lane.i === selChar ? "#e0a33a" : "#4f8cff88";
      c.fillRect(x0, y + 3, Math.max(2, x1 - x0), rowH - 6);
      c.fillStyle = "#d9dbe0";
      c.fillText(ch.anim || "(idle)", x0 + 4, y + rowH / 2 + 3);
    } else if (lane.kind === "shot") {
      show.shots.forEach((s, i) => {
        const x = t2x(s.t);
        c.fillStyle = i === selShot ? "#e0a33a" : "#59d98c";
        c.beginPath();
        c.moveTo(x, y + rowH / 2 - 4); c.lineTo(x + 4, y + rowH / 2);
        c.lineTo(x, y + rowH / 2 + 4); c.lineTo(x - 4, y + rowH / 2);
        c.closePath(); c.fill();
      });
    } else {
      show.events.forEach((ev, i) => {
        const x = t2x(ev.t);
        c.fillStyle = i === selEvent ? "#e0a33a" : "#b48ae0";
        c.beginPath();
        c.arc(x, y + rowH / 2, 3.5, 0, Math.PI * 2);
        c.fill();
      });
    }
  });

  const x = t2x(time);
  c.strokeStyle = "#e0a33a";
  c.beginPath(); c.moveTo(x, 0); c.lineTo(x, h); c.stroke();
  c.fillStyle = "#e0a33a";
  c.beginPath(); c.moveTo(x - 5, 0); c.lineTo(x + 5, 0); c.lineTo(x, 7); c.closePath(); c.fill();
  $("clock").textContent = `tick ${Math.round(time)} / ${show.length}`;
}

let dragging = null;
tcanvas.addEventListener("pointerdown", e => {
  const r = tcanvas.getBoundingClientRect();
  const x = e.clientX - r.left, y = e.clientY - r.top;
  const maxT = Math.max(show.length, time, 1);
  const pad = 40;
  const t = Math.round(((x - pad) / (tcanvas.clientWidth - pad - 10)) * maxT);
  if (y < HEAD_H) {
    time = Math.max(0, Math.min(show.length, t));
    syncRigs(); drawTimeline();
    return;
  }
  const lanes = show.characters.length + 2;
  const rowH = Math.min(20, (tcanvas.clientHeight - HEAD_H - 6) / lanes);
  const ri = Math.floor((y - HEAD_H - 4) / rowH);
  if (ri >= 0 && ri < show.characters.length) {
    const ch = show.characters[ri];
    dragging = { kind: "char", i: ri, off: t - (ch.at || 0) };
    selectChar(ri);
  } else if (ri === show.characters.length) {
    let best = -1, bd = 1e9;
    show.shots.forEach((s, i) => {
      const d = Math.abs(t2x(s.t) - x);
      if (d < bd) { bd = d; best = i; }
    });
    if (best >= 0 && bd < 10) selectShot(best);
  } else if (ri === show.characters.length + 1) {
    let best = -1, bd = 1e9;
    show.events.forEach((ev, i) => {
      const d = Math.abs(t2x(ev.t) - x);
      if (d < bd) { bd = d; best = i; }
    });
    if (best >= 0 && bd < 10) selectEvent(best);
  }
  drawTimeline();
});
tcanvas.addEventListener("pointermove", e => {
  if (!dragging || dragging.kind !== "char") return;
  const r = tcanvas.getBoundingClientRect();
  const maxT = Math.max(show.length, time, 1);
  const pad = 40;
  const t = Math.max(0, Math.round(((e.clientX - r.left - pad) / (tcanvas.clientWidth - pad - 10)) * maxT));
  show.characters[dragging.i].at = Math.max(0, t - dragging.off);
  syncRigs(); drawTimeline();
});
tcanvas.addEventListener("pointerup", () => { if (dragging) { pushHistory(); dragging = null; } });

// ---------------------------------------------------------------- playback ----
function tick() {
  if (playing) {
    time += 1;
    if (time > show.length) { playing = false; $("btnPlay").textContent = "▶"; }
    syncRigs();
    drawTimeline();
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
  time = 0; playing = false;
  $("btnPlay").textContent = "▶";
  syncRigs(); drawTimeline();
};
$("length").addEventListener("change", () => {
  show.length = Math.max(1, Math.min(20000, +$("length").value || 1));
  drawTimeline();
});
$("showName").addEventListener("change", () => {
  show.name = $("showName").value.trim().toLowerCase().replace(/[^a-z0-9_]/g, "_");
  $("showName").value = show.name;
});
$("sceneFile").addEventListener("change", async e => {
  const f = e.target.files[0];
  if (!f) return;
  const data = JSON.parse(await f.text());
  pushHistory();
  show.scene = data;
  await loadSceneData(data);
});

// ---------------------------------------------------------------- save/load ----
async function save() {
  const r = await fetch("/api/show", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(show),
  });
  const res = await r.json();
  if (!res.ok) { toast("Not saved: " + (res.error || res.log || "unknown")); return; }
  toast("Saved. Regenerating the plot code…\n" + (res.log || ""));
  loadShows();
}
$("btnSave").onclick = save;
$("btnNew").onclick = () => {
  show = { name: "new", length: 200, scene: null, characters: [], shots: [], events: [] };
  selChar = selShot = selEvent = -1;
  time = 0;
  clearScene();
  syncAll();
  toast("New show.");
};
$("btnSend").onclick = async () => {
  toast("Sending to the plot…", 20000);
  const r = await fetch("/api/send", { method: "POST" });
  const res = await r.json();
  toast(res.ok ? "Sent to the plot.\n" + (res.log || "") : "Send failed: " + (res.log || res.error || "unknown"), 12000);
};

async function loadShows() {
  try {
    const names = await (await fetch("/api/shows")).json();
    const sel = $("showList");
    sel.innerHTML = "";
    sel.add(new Option(names.length ? "Open…" : "No saved shows", ""));
    for (const n of names) sel.add(new Option(n, n));
  } catch {
    toast("Server not reachable: run python3 tools/edit.py");
  }
}
async function openShow(name) {
  if (!name) return;
  const data = await (await fetch("/api/show?name=" + encodeURIComponent(name))).json();
  show = data;
  if (!show.characters) show.characters = [];
  if (!show.shots) show.shots = [];
  if (!show.events) show.events = [];
  selChar = selShot = selEvent = -1;
  time = 0;
  syncAll();
  if (show.scene) await loadSceneData(show.scene);
  toast(`Opened ${name}.`);
}
$("showList").onchange = () => openShow($("showList").value);

window.addEventListener("keydown", e => {
  if (e.target.tagName === "INPUT" || e.target.tagName === "SELECT" || e.target.tagName === "TEXTAREA") return;
  if (e.ctrlKey || e.metaKey) {
    if (e.key === "s") { e.preventDefault(); save(); }
    else if (e.key === "z") { e.preventDefault(); undo(); }
    else if (e.key === "y") { e.preventDefault(); redo(); }
    return;
  }
  if (e.key === " ") { e.preventDefault(); $("btnPlay").click(); }
  else if (e.key === "ArrowLeft") { time = Math.max(0, time - 1); syncRigs(); drawTimeline(); }
  else if (e.key === "ArrowRight") { time = Math.min(show.length, time + 1); syncRigs(); drawTimeline(); }
  else if (e.key === "Home") { $("btnStop").click(); }
});

function syncAll() {
  $("showName").value = show.name;
  $("length").value = show.length;
  syncSide();
  syncMarkers();
  syncRigs();
  drawTimeline();
}

window.addEventListener("resize", () => drawTimeline());
loadShows();
syncAll();