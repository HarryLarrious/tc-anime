import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { makeSkin, makeRig, disposeRig, poseRig, fillEases, fitView, fitCanvas } from "./rig.js";
import { decodeScene, exposed, colorOf } from "./build.js";
import { makeBar, api, game, onStatus, status } from "./bar.js";
import { World, fill } from "./voxels.js";

// ---------------------------------------------------------------- state ----
let show = {
  name: "new", length: 200,
  scene: null,          // the name of a saved scene, or a tc-builder file: {strings, min, size, ...}
  characters: [],       // {name, skin, pos:[x,y,z], yaw, anim, at, dur}
  shots: [],            // {t, eye:[x,y,z], look:[x,y,z], ease, dir}
  events: [],           // {t, say, at:[x,y,z]|null, speak, sound}; at null: above who speaks
};
let selChar = -1, selShot = -1, selEvent = -1;
let time = 0, playing = false, dirty = false;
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
makeBar("/scene", toast);
/** Remember the show before an edit (its scene by reference: it is big and
    never edited in place). */
const snap = () => ({ scene: show.scene, text: JSON.stringify({ ...show, scene: null }) });
function pushHistory() {
  history.push(snap());
  if (history.length > 60) history.shift();
  future.length = 0;
  markDirty();
}
function restore(from, to) {
  if (!from.length) return;
  to.push(snap());
  const { scene: s, text } = from.pop(), old = show.scene;
  show = { ...JSON.parse(text), scene: s };
  if (s !== old) loadSceneData(s);
  markDirty();
  syncAll();
}
function undo() { restore(history, future); }
function redo() { restore(future, history); }
function markDirty() { dirty = true; $("btnSave").classList.add("on"); }
function markSaved() { dirty = false; $("btnSave").classList.remove("on"); }
window.addEventListener("beforeunload", e => { if (dirty) e.preventDefault(); });
const leaveOk = () => !dirty || confirm("This show has changes that aren't saved. Leave it?");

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
const grid = new THREE.GridHelper(64, 64, 0x3a3e48, 0x2a2d34);
grid.position.y = -0.002;
scene.add(grid);

const world = new World();
scene.add(world.group);
let sceneMeshes = [];               // the same scene as plain boxes, where there is no block data
function clearScene() {
  for (const m of sceneMeshes) { scene.remove(m); m.geometry.dispose(); m.material.dispose(); m.dispose(); }
  sceneMeshes = [];
  world.clear();
}

let sceneLoad = 0;
/** Show a show's scene (null: none), and look at it if `look`. Resolves to
    whether it could be read. */
async function loadSceneData(data, look = false) {
  const load = ++sceneLoad;
  if (!data) { clearScene(); return true; }
  let blocks;
  try {
    const v = await api("/api/blocks", { op: "decode", scene: data }).catch(e => { if (typeof data === "string") throw e; return null; });
    if (load !== sceneLoad) return false;
    if (v) {
      clearScene();
      if (!await fill(world, v)) {
        if (look && world.count) lookAt(new THREE.Box3(new THREE.Vector3(...v.lo), new THREE.Vector3(...v.lo.map((n, i) => n + v.size[i]))));
        return true;
      }
    }
    if (typeof data === "string") data = await api("/api/scene?name=" + encodeURIComponent(data));
    blocks = exposed(await decodeScene(data));
  } catch (e) {
    toast("Can't read that scene: " + e.message);
    return false;
  }
  if (load !== sceneLoad) return false;        // another one was opened meanwhile
  clearScene();
  const inst = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({ roughness: 0.95 }), blocks.length);
  const m = new THREE.Matrix4(), box = new THREE.Box3(), col = new THREE.Color();
  blocks.forEach(([x, y, z, name], i) => {
    inst.setMatrixAt(i, m.makeTranslation(x + 0.5, y + 0.5, z + 0.5));
    inst.setColorAt(i, col.set(colorOf(name)));
    box.expandByPoint(new THREE.Vector3(x, y, z)).expandByPoint(new THREE.Vector3(x + 1, y + 1, z + 1));
  });
  scene.add(inst);
  sceneMeshes.push(inst);
  if (look && blocks.length) lookAt(box);
  return true;
}
function lookAt(box) {
  const size = box.getSize(new THREE.Vector3());
  box.getCenter(orbit.target);
  const d = Math.max(size.x, size.z) * 0.9 + 10;
  camera.position.set(orbit.target.x + d * 0.7, orbit.target.y + d * 0.5, orbit.target.z + d * 0.7);
  orbit.update();
  toast(`Scene loaded: ${size.x} x ${size.y} x ${size.z} blocks.`);
}

// ---------------------------------------------------------------- rigs ----
// A rig per character, posed by its animation as the plot plays it.
const skin = makeSkin();
const rigs = [];                // one per character, in order
const clips = new Map();        // animation name -> its JSON (null while it loads)

function clip(name) {
  if (!clips.has(name)) {
    clips.set(name, null);
    fetch("/api/anim?name=" + encodeURIComponent(name)).then(r => r.ok ? r.json() : null)
      .then(a => { clips.set(name, a); syncRigs(); }).catch(() => {});
  }
  return clips.get(name);
}

function syncRigs() {
  while (rigs.length > show.characters.length) {
    const r = rigs.pop();
    scene.remove(r.group);
    disposeRig(r);
  }
  show.characters.forEach((c, i) => {
    if (!rigs[i]) {
      rigs[i] = makeRig(skin);
      scene.add(rigs[i].group);
    }
    const { group, joints } = rigs[i];
    group.userData.i = i;
    group.position.set(...c.pos);
    group.rotation.y = (180 - (c.yaw || 0)) * Math.PI / 180;     // the rig faces -z; yaw 0 is +z, 90 is -x
    const t = time - (c.at || 0);
    group.visible = t >= 0 && (!c.dur || t < c.dur);
    const a = c.anim ? clip(c.anim) : null;
    const len = a?.length || 1;
    poseRig(joints, a?.tracks || {}, a?.loop ? t % len : Math.min(t, len));
  });
}

// ---------------------------------------------------------------- markers ----
const markerGroup = new THREE.Group();
scene.add(markerGroup);

function syncMarkers() {
  for (const m of [...markerGroup.children]) { markerGroup.remove(m); m.geometry.dispose(); m.material.dispose(); }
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
  const rigHits = ray.intersectObjects(rigs.filter(r => r.group.visible).map(r => r.group), true);
  if (rigHits.length) {
    let o = rigHits[0].object;
    while (o && o.userData.i === undefined) o = o.parent;
    if (o) selectChar(o.userData.i);
  }
});

// ---------------------------------------------------------------- editing ----
function selectChar(i) { selChar = i; selShot = -1; selEvent = -1; syncSide(); syncMarkers(); drawTimeline(); }
function selectShot(i) { selShot = i; selChar = -1; selEvent = -1; syncSide(); syncMarkers(); drawTimeline(); }
function selectEvent(i) { selEvent = i; selChar = -1; selShot = -1; syncSide(); syncMarkers(); drawTimeline(); }

/** One row of a list: its text, what a click selects and what × deletes. */
function row(text, on, select, del) {
  const d = document.createElement("div"), label = document.createElement("span"), x = document.createElement("span");
  d.className = "item" + (on ? " on" : "");
  label.textContent = text;
  x.className = "del";
  x.textContent = "×";
  x.onclick = e => { e.stopPropagation(); pushHistory(); del(); selChar = selShot = selEvent = -1; syncAll(); };
  d.onclick = select;
  d.append(label, x);
  return d;
}

function syncSide() {
  if (selChar >= show.characters.length) selChar = -1;
  if (selShot >= show.shots.length) selShot = -1;
  if (selEvent >= show.events.length) selEvent = -1;
  $("charList").replaceChildren(...show.characters.map((c, i) =>
    row(c.name + (c.anim ? " · " + c.anim : ""), i === selChar, () => selectChar(i), () => {
      show.characters.splice(i, 1);
      for (const ev of show.events) if (ev.speak === c.name) ev.speak = "";
    })));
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
  $("shotList").replaceChildren(...show.shots.map((s, i) =>
    row(`shot @ ${s.t}`, i === selShot, () => selectShot(i), () => show.shots.splice(i, 1))));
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
  $("eventList").replaceChildren(...show.events.map((ev, i) => {
    const say = ev.say || "";
    const label = say ? `"${say.slice(0, 24)}${say.length > 24 ? "…" : ""}"` : ev.sound ? `♪ ${ev.sound}` : "event";
    return row(`${ev.t} · ${label}`, i === selEvent, () => selectEvent(i), () => show.events.splice(i, 1));
  }));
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
    $("eSound").value = ev.sound || "";
  }
  $("showInfo").textContent = `${show.characters.length} characters, ${show.shots.length} shots, ${show.events.length} events, ${show.length} ticks`;
}

function fillAnimSelect(sel, current) {
  sel.innerHTML = "";
  sel.add(new Option("(none)", ""));
  fetch("/api/anims").then(r => r.json()).then(names => {
    for (const n of names) sel.add(new Option(n, n));
    if (current && !names.includes(current)) sel.add(new Option(current + " (missing)", current));
    sel.value = current || "";
  }).catch(() => {});
}
function fillSpeakSelect(sel, current) {
  sel.innerHTML = "";
  sel.add(new Option("(narrator)", ""));
  for (const c of show.characters) sel.add(new Option(c.name, c.name));
  if (current) sel.value = current;
}
// every sound DiamondFire has, by its name there
let sounds = [];
fetch("/sounds.json").then(r => r.json()).then(names => {
  sounds = names;
  $("sounds").replaceChildren(...names.map(n => new Option(n, n)));
}).catch(() => {});
/** The sound meant by what was typed, "" if there is none. */
function soundNamed(text) {
  const t = text.trim().toLowerCase();
  const name = sounds.find(s => s.toLowerCase() === t) || "";
  if (t && !name) toast(`DiamondFire has no sound "${text.trim()}".`);
  return name;
}

function bindField(id, get, set) {
  $(id).addEventListener("change", () => {
    if (selChar < 0 && selShot < 0 && selEvent < 0) return;
    pushHistory();
    set(get());
    syncAll();
  });
}
bindField("cName", () => $("cName").value.trim().toLowerCase().replace(/[^a-z0-9_]/g, "_"), v => {
  const c = show.characters[selChar], old = c.name;
  if (!v || show.characters.some(o => o !== c && o.name === v)) { toast("Every character needs a name of its own."); return; }
  c.name = v;
  for (const ev of show.events) if (ev.speak === old) ev.speak = v;
});
bindField("cSkin", () => $("cSkin").value.trim(), v => show.characters[selChar].skin = v);
bindField("cX", () => +$("cX").value, v => show.characters[selChar].pos[0] = v);
bindField("cY", () => +$("cY").value, v => show.characters[selChar].pos[1] = v);
bindField("cZ", () => +$("cZ").value, v => show.characters[selChar].pos[2] = v);
bindField("cYaw", () => +$("cYaw").value, v => show.characters[selChar].yaw = v);
bindField("cAnim", () => $("cAnim").value, v => show.characters[selChar].anim = v);
bindField("cAt", () => Math.max(0, Math.round(+$("cAt").value || 0)), v => show.characters[selChar].at = v);
bindField("cDur", () => Math.max(0, Math.round(+$("cDur").value || 0)), v => show.characters[selChar].dur = v);
bindField("sX", () => +$("sX").value, v => show.shots[selShot].eye[0] = v);
bindField("sY", () => +$("sY").value, v => show.shots[selShot].eye[1] = v);
bindField("sZ", () => +$("sZ").value, v => show.shots[selShot].eye[2] = v);
bindField("lX", () => +$("lX").value, v => show.shots[selShot].look[0] = v);
bindField("lY", () => +$("lY").value, v => show.shots[selShot].look[1] = v);
bindField("lZ", () => +$("lZ").value, v => show.shots[selShot].look[2] = v);
bindField("sT", () => Math.max(0, Math.round(+$("sT").value || 0)), v => show.shots[selShot].t = v);
bindField("sEase", () => $("sEase").value, v => show.shots[selShot].ease = v);
bindField("sDir", () => $("sDir").value, v => show.shots[selShot].dir = v);
bindField("eT", () => Math.max(0, Math.round(+$("eT").value || 0)), v => show.events[selEvent].t = v);
bindField("eSpeak", () => $("eSpeak").value, v => show.events[selEvent].speak = v);
bindField("eSay", () => $("eSay").value, v => show.events[selEvent].say = v);
bindField("eSound", () => soundNamed($("eSound").value), v => show.events[selEvent].sound = v);
const readAt = () => {
  const xs = [$("eX").value, $("eY").value, $("eZ").value];
  if (xs.every(v => v === "")) return null;
  // filling in one: the others start above whoever speaks
  const who = show.characters.find(c => c.name === show.events[selEvent].speak)?.pos || [0, 0, 0];
  return xs.map((v, n) => v === "" ? who[n] + (n === 1 ? 2.2 : 0) : +v);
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
  let n = show.characters.length + 1;
  while (show.characters.some(c => c.name === "char" + n)) n++;
  const name = "char" + n;
  show.characters.push({ name, skin: "Steve", pos: [show.characters.length * 2, 0, 0], yaw: 0, anim: "", at: 0, dur: 0 });
  selectChar(show.characters.length - 1);
  syncAll();
};
$("btnAddShot").onclick = () => {
  pushHistory();
  show.shots.push({ t: Math.round(time), eye: [8, 5, 10], look: [0, 1.5, 0], ease: "Sine", dir: "InOut" });
  selectShot(show.shots.length - 1);
  syncAll();
};
$("btnAddEvent").onclick = () => {
  pushHistory();
  show.events.push({ t: Math.round(time), say: "", speak: "", at: null, sound: "" });
  selectEvent(show.events.length - 1);
  syncAll();
};
$("cAtHere").onclick = () => { $("cAt").value = Math.round(time); $("cAt").dispatchEvent(new Event("change")); };
$("cDurEnd").onclick = () => { $("cDur").value = 0; $("cDur").dispatchEvent(new Event("change")); };
$("sTHere").onclick = () => { $("sT").value = Math.round(time); $("sT").dispatchEvent(new Event("change")); };
$("eTHere").onclick = () => { $("eT").value = Math.round(time); $("eT").dispatchEvent(new Event("change")); };

fillEases($("sEase"));

// ---------------------------------------------------------------- timeline ----
const timeEl = $("time");
const tcanvas = document.createElement("canvas");
timeEl.appendChild(tcanvas);

const PAD = 60, HEAD_H = 16;
/** Where tick t is on the timeline, and the tick under a pointer. */
function t2x(t) { return PAD + (t / Math.max(show.length, time, 1)) * (timeEl.clientWidth - PAD - 10); }
function tickAt(e) {
  const x = e.clientX - tcanvas.getBoundingClientRect().left;
  return Math.max(0, Math.round(((x - PAD) / (timeEl.clientWidth - PAD - 10)) * Math.max(show.length, time, 1)));
}
function setTime(t) {
  time = Math.max(0, Math.min(show.length, t));
  syncRigs();
  drawTimeline();
}

function drawTimeline() {
  const w = timeEl.clientWidth, h = timeEl.clientHeight;
  const c = fitCanvas(tcanvas, timeEl);
  c.clearRect(0, 0, w, h);
  const maxT = Math.max(show.length, time, 1);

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

// drag on the ruler to move the playhead; drag a character's bar, a shot or an
// event to move it in time
let dragging = null;
tcanvas.addEventListener("pointerdown", e => {
  const r = tcanvas.getBoundingClientRect();
  const x = e.clientX - r.left, y = e.clientY - r.top, t = tickAt(e);
  if (playing) togglePlay();
  tcanvas.setPointerCapture(e.pointerId);
  const chars = show.characters.length;
  const rowH = Math.min(20, (tcanvas.clientHeight - HEAD_H - 6) / (chars + 2));
  const ri = y < HEAD_H ? -1 : Math.floor((y - HEAD_H - 4) / rowH);
  const near = list => {
    let best = -1, bd = 10;
    list.forEach((o, i) => { const d = Math.abs(t2x(o.t) - x); if (d < bd) { bd = d; best = i; } });
    return best;
  };
  if (ri >= 0 && ri < chars) {
    const ch = show.characters[ri];
    selectChar(ri);
    dragging = { item: ch, key: "at", off: t - (ch.at || 0) };
  } else if (ri === chars || ri === chars + 1) {
    const list = ri === chars ? show.shots : show.events, i = near(list);
    if (i < 0) return;
    (ri === chars ? selectShot : selectEvent)(i);
    dragging = { item: list[i], key: "t", off: t - list[i].t };
  } else if (ri < 0) {
    dragging = { scrub: true };
    setTime(t);
  }
});
tcanvas.addEventListener("pointermove", e => {
  if (!dragging) return;
  if (dragging.scrub) return setTime(tickAt(e));
  const t = Math.max(0, Math.min(show.length, tickAt(e) - dragging.off));
  if (t === (dragging.item[dragging.key] || 0)) return;
  if (!dragging.moved) { pushHistory(); dragging.moved = true; }
  dragging.item[dragging.key] = t;
  syncAll();
});
for (const ev of ["pointerup", "pointercancel"]) tcanvas.addEventListener(ev, () => { dragging = null; });

// ---------------------------------------------------------------- playback ----
let last = performance.now();
function frame(now) {
  const dt = Math.min(0.25, (now - last) / 1000);
  last = now;
  if (playing) {
    time += dt * 20;                     // 20 ticks a second
    if (time >= show.length) { time = show.length; togglePlay(); }
    syncRigs();
    drawTimeline();
  }
  world.update();
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

function togglePlay() {
  playing = !playing;
  if (playing && time >= show.length) time = 0;
  $("btnPlay").textContent = playing ? "❚❚" : "▶";
  if (!playing) setTime(Math.round(time));
}
$("btnPlay").onclick = togglePlay;
$("btnStop").onclick = () => {
  if (playing) togglePlay();
  setTime(0);
};
$("length").addEventListener("change", () => {
  pushHistory();
  show.length = Math.max(1, Math.min(20000, Math.round(+$("length").value) || 1));
  syncAll();
});
$("showName").addEventListener("change", () => {
  pushHistory();
  show.name = $("showName").value.trim().toLowerCase().replace(/[^a-z0-9_]/g, "_");
  $("showName").value = show.name;
});
$("btnScene").onclick = () => $("sceneFile").click();
$("sceneFile").addEventListener("change", async e => {
  const f = e.target.files[0];
  e.target.value = "";                   // so the same file can be picked again
  if (!f) return;
  let data;
  try { data = JSON.parse(await f.text()); } catch { toast("That file isn't JSON."); return; }
  if (Array.isArray(data)) data = { strings: data };
  if (!await loadSceneData(data, true)) return;
  pushHistory();
  show.scene = data;
  syncScenes();
});

// the show's scene: none, a saved one, or a file's
const OWN = " own";
let sceneNames = [];
function syncScenes() {
  const s = $("sceneSel"), own = show.scene && typeof show.scene === "object";
  s.replaceChildren(new Option("none", ""), ...(own ? [new Option("from a file", OWN)] : []), ...sceneNames.map(n => new Option(n, n)));
  if (typeof show.scene === "string" && !sceneNames.includes(show.scene)) s.add(new Option(show.scene + " (missing)", show.scene));
  s.value = own ? OWN : show.scene || "";
}
api("/api/scenes").then(names => { sceneNames = names; syncScenes(); }).catch(() => {});
$("sceneSel").onchange = () => {
  const v = $("sceneSel").value;
  if (v === OWN) return;
  pushHistory();
  show.scene = v || null;
  loadSceneData(show.scene, true);
  syncScenes();
};
$("btnEditScene").onclick = async () => {
  if ((dirty || !$("showList").querySelector(`[value="${show.name}"]`)) && !await save()) return;
  location.href = "/build?show=" + encodeURIComponent(show.name);
};

// ---------------------------------------------------------------- from the game ----
onStatus(s => { for (const id of ["cHere", "sHere"]) $(id).disabled = !(s?.bridge?.world && s.stage); });
for (const id of ["cHere", "sHere"]) $(id).parentElement.title = "Set the stage under Build first, so the app knows where it is in the game";
const tenth = v => Math.round(v * 10) / 10;
/** Where you are, from the stage. */
const here = () => status.bridge.pos.map((v, i) => tenth(v - status.stage[i]));
$("cHere").onclick = () => {
  pushHistory();
  Object.assign(show.characters[selChar], { pos: here(), yaw: Math.round(((status.bridge.yaw % 360) + 540) % 360 - 180) });
  syncAll();
};
$("sHere").onclick = () => {
  const { yaw, pitch } = status.bridge, a = yaw * Math.PI / 180, b = pitch * Math.PI / 180, eye = here();
  eye[1] = tenth(eye[1] + 1.62);
  pushHistory();
  show.shots[selShot].eye = eye;
  show.shots[selShot].look = [-Math.sin(a) * Math.cos(b), -Math.sin(b), Math.cos(a) * Math.cos(b)].map((v, i) => tenth(eye[i] + v * 10));
  syncAll();
};

// ---------------------------------------------------------------- save/load ----
async function save() {
  const r = await fetch("/api/show", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(show),
  });
  const res = await r.json();
  if (!res.ok) { toast("Not saved: " + (res.error || res.log || "unknown"), 8000); return false; }
  markSaved();
  toast("Saved.\n" + (res.log || ""));
  loadShows();
  return true;
}
$("btnSave").onclick = save;
/** Open a show (or a new one). */
function open(data) {
  show = { name: "new", length: 200, scene: null, characters: [], shots: [], events: [], ...data };
  if (playing) togglePlay();
  selChar = selShot = selEvent = -1;
  time = 0;
  history = [];
  future = [];
  clips.clear();
  loadSceneData(show.scene, true);
  syncAll();
  markSaved();
}
$("btnNew").onclick = () => {
  if (!leaveOk()) return;
  open({});
  toast("New show.");
};
$("btnSend").onclick = async () => {
  if (dirty && !await save()) return;
  await game(toast, { do: "send" }, "Sending to the plot…");
};
$("btnLive").onclick = async () => {
  if ((dirty || !$("showList").querySelector(`[value="${show.name}"]`)) && !await save()) return;
  await game(toast, { do: "play", name: show.name }, "Sending to the plot, then playing…");
};
$("btnLiveStop").onclick = () => game(toast, { do: "stop" });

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
  if (!leaveOk()) { $("showList").value = ""; return; }
  open(await (await fetch("/api/show?name=" + encodeURIComponent(name))).json());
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
  else if (e.key === "ArrowLeft") { e.preventDefault(); if (playing) togglePlay(); setTime(time - 1); }
  else if (e.key === "ArrowRight") { e.preventDefault(); if (playing) togglePlay(); setTime(time + 1); }
  else if (e.key === "Home") { $("btnStop").click(); }
});

function syncAll() {
  $("showName").value = show.name;
  $("length").value = show.length;
  syncScenes();
  time = Math.min(time, show.length);
  syncSide();
  syncMarkers();
  syncRigs();
  drawTimeline();
}

new ResizeObserver(drawTimeline).observe(timeEl);
fitView(view, renderer, camera);
loadShows();
syncAll();
// "/scene?show=name" opens that show
if (new URLSearchParams(location.search).get("show")) openShow(new URLSearchParams(location.search).get("show"));