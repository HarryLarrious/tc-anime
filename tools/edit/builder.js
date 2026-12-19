// The scene builder: the scene, its history, the blocks in hand, the panels
// and the game. Walk mode is walk.js, edit mode sculpt.js.
import * as THREE from "three";
import { makeBar, api, game, onStatus, status } from "./bar.js";
import { World, states, info, load, fill, icon, turner, keyOf, cellOf, nameOf, inside, LO, HI } from "./voxels.js";
import { parse, write, isWallForm } from "./place.js";
import { makeWalk } from "./walk.js";
import { makeSculpt } from "./sculpt.js";
import { makeSkin, makeRig, poseRig, fitView } from "./rig.js";

const $ = id => document.getElementById(id);
let toastTimer = 0;
function toast(msg, ms = 4000) {
  $("toast").textContent = msg;
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $("toast").hidden = true; }, ms);
}
makeBar("/build", toast);
/** Run something that may fail; say so if it does. */
const attempt = f => async (...a) => { try { return await f(...a); } catch (e) { toast(e.message, 9000); } };

// ---------------------------------------------------------------- view ----
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(devicePixelRatio);
const canvas = renderer.domElement;
canvas.tabIndex = 0;
$("view").prepend(canvas);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x8fb4dc);
const camera = new THREE.PerspectiveCamera(70, 1, .05, 2000);
camera.rotation.order = "YXZ";
camera.position.set(9, 8, 13);
const view = { yaw: .6, pitch: -.45 };
scene.add(new THREE.HemisphereLight(0xffffff, 0x777788, 2.6));
const world = new World();
scene.add(world.group);
// the stage's floor: y = 0, with its middle block marked
const grid = new THREE.GridHelper(320, 320, 0x46586c, 0x6f8aa8);
grid.material.transparent = true;
grid.material.opacity = .45;
grid.position.y = -.004;
const middle = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2)), new THREE.LineBasicMaterial({ color: 0xffc14d }));
middle.position.set(.5, .006, .5);
scene.add(grid, middle);

// ---------------------------------------------------------------- history ----
let past = [], future = [], changed = 0, saved = 0, edits = 0, queue = Promise.resolve();
/** Changes to blocks that will be undone together. */
class Change {
  constructor() { this.old = new Map(); }
  put(x, y, z, id) {
    const was = world.get(x, y, z);
    if (world.set(x, y, z, id) && !this.old.has(keyOf(x, y, z))) this.old.set(keyOf(x, y, z), was);
  }
  before(x, y, z) { const k = keyOf(x, y, z); return this.old.has(k) ? this.old.get(k) : world.get(x, y, z); }
  revert() { for (const [k, id] of this.old) world.set(...cellOf(k), id); this.old.clear(); }
}
const NEAR = [[0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
/** Finish a change: mirror it, join fences and stairs, and remember it. */
function commit(tx) {
  const entry = { cells: [] };
  const keys = () => [...tx.old.keys()].filter(k => world.get(...cellOf(k)) !== tx.old.get(k));
  if (!keys().length) return Promise.resolve();
  past.push(entry);
  if (past.length > 200) past.shift();
  future = [];
  changed = ++edits;
  const note = () => { entry.cells = keys().map(k => [k, tx.old.get(k), world.get(...cellOf(k))]); };
  note();
  queue = queue.then(async () => {
    for (const [box, at, axis] of [["symX", "symXAt", "x"], ["symZ", "symZAt", "z"]]) {
      if (!$(box).checked) continue;
      const own = keys().map(k => [cellOf(k), world.get(...cellOf(k))]), t = await turner(own.map(c => c[1]), { axis }), twice = Math.round(2 * +$(at).value) - 1;
      for (const [[x, y, z], id] of own) axis === "x" ? tx.put(twice - x, y, z, t(id)) : tx.put(x, y, twice - z, t(id));
    }
    await join(tx, keys());
    note();
  }).catch(e => toast(e.message, 9000)).then(sync);
  sync();
  return queue;
}
/** Give fences, walls, panes and stairs near changed cells their right shape. */
async function join(tx, keys) {
  for (let round = 0; round < 8 && keys.length; round++) {
    const fix = new Map(), cells = [], index = new Map();
    const add = c => { const k = keyOf(...c); if (!index.has(k)) { index.set(k, cells.length); cells.push([...c, states[world.get(...c)]]); } return index.get(k); };
    for (const k of keys) for (const d of NEAR) {
      const c = cellOf(k).map((v, i) => v + d[i]);
      if (info[world.get(...c)]?.join) fix.set(keyOf(...c), c);
    }
    if (!fix.size) return;
    const want = [...fix.values()].map(c => { for (const d of NEAR) add(c.map((v, i) => v + d[i])); return add(c); });
    const got = Object.entries((await api("/api/blocks", { op: "join", cells, fix: want })).states);
    await load(got.map(g => g[1]));
    keys = [];
    const now = await load(got.map(g => g[1]));
    got.forEach(([i], n) => {
      const [x, y, z, was] = cells[i];
      if (states[world.get(x, y, z)] !== was) return;         // changed again meanwhile
      tx.put(x, y, z, now[n]);
      keys.push(keyOf(x, y, z));
    });
  }
}
function step(from, to, which) {
  if (sculpt.float() || sculpt.busy()) { sculpt.stopAll(); sculpt.cancel(); return; }
  queue = queue.then(() => {
    const e = from.pop();
    if (!e) return;
    for (const c of e.cells) world.set(...cellOf(c[0]), c[which]);
    to.push(e);
    changed = ++edits;
    sync();
  });
}
const undo = () => step(past, future, 1), redo = () => step(future, past, 2);
const dirty = () => changed !== saved || !!sculpt?.float();
window.addEventListener("beforeunload", e => { if (dirty()) { e.preventDefault(); e.returnValue = ""; } });
const leaveOk = () => !dirty() || confirm("This scene has changes that aren't saved. Leave it?");

// ---------------------------------------------------------------- blocks in hand ----
const blocks = new Map();                      // name -> {n, p: properties, d: defaults, c: colour}
const START = ["stone_bricks", "oak_planks", "oak_stairs", "oak_slab", "oak_log", "glass", "grass_block", "oak_fence", "lantern"];
let hot = START.slice(), slot = 0;
try { const h = JSON.parse(localStorage.hotbar); if (h.length === 9 && h.every(s => typeof s === "string")) hot = h; } catch { /* none kept */ }
const mix = new Set();                         // slots used together, at random
const held = () => hot[slot];
/** A function that gives the id of the block to use next. */
function material() {
  const all = (mix.size ? [...mix] : [slot]).map(i => hotIds[i]).filter(Boolean);
  return () => all[Math.floor(Math.random() * all.length)];
}
let hotIds = [];
const syncHot = attempt(async () => {
  localStorage.hotbar = JSON.stringify(hot);
  hotIds = await load(hot);
  [...$("hot").children].forEach((el, i) => {
    if (el.dataset.state !== hot[i]) { icon(el.querySelector("canvas"), hotIds[i]); el.dataset.state = hot[i]; el.title = title(hot[i]) + " · Shift-click: mix it in"; }
    el.classList.toggle("on", i === slot);
    el.classList.toggle("mix", mix.has(i));
  });
  syncBlock();
});
const title = s => nameOf(s).replaceAll("_", " ");
function setSlot(i) { slot = (i + 9) % 9; syncHot(); }
/** Take a block in hand: the slot that has it, or this one. */
function setHeld(state) {
  const { name } = parse(state), i = hot.findIndex(h => h === state);
  if (i >= 0) slot = i;
  else if (blocks.has(name)) hot[slot] = state;
  syncHot();
}
for (let i = 0; i < 9; i++) {
  const el = document.createElement("div");
  el.className = "slot";
  el.append(document.createElement("canvas"), Object.assign(document.createElement("i"), { textContent: i + 1 }));
  el.onclick = e => {
    if (e.shiftKey) { if (!mix.size) mix.add(slot); mix.has(i) ? mix.delete(i) : mix.add(i); if (mix.size === 1 && mix.has(slot)) mix.clear(); syncHot(); }
    else if (i === slot) openPalette();
    else setSlot(i);
  };
  $("hot").append(el);
}
/** The properties of the block in hand, to change by hand. */
function syncBlock() {
  const { name, props } = parse(held()), b = blocks.get(name);
  $("blockTitle").textContent = title(held());
  $("blockProps").replaceChildren(...Object.entries(b?.p || {}).map(([k, values]) => {
    const row = document.createElement("div"), label = document.createElement("label"), sel = document.createElement("select");
    row.className = "row";
    label.textContent = k.replaceAll("_", " ");
    label.style.width = "90px";
    for (const v of values) sel.add(new Option(v, v));
    sel.value = props[k] || b.d[k];
    sel.onchange = () => { hot[slot] = write(name, { ...props, [k]: sel.value }, b); syncHot(); };
    row.append(label, sel);
    return row;
  }));
  if (!Object.keys(b?.p || {}).length) $("blockProps").innerHTML = '<p class="muted">No properties.</p>';
}

// every block, to pick from
const HIDE = /^(piston_head|moving_piston|bubble_column|.*_(plant|stem)$|attached_.*|potted_.*|.*candle_cake|redstone_wire|tripwire|fire|soul_fire|nether_portal|end_portal|frosted_ice|water_cauldron|lava_cauldron|powder_snow_cauldron|light|barrier|structure_void|end_gateway|carrots|potatoes|beetroots|cocoa|sweet_berry_bush)$/;
const KEEP = /^(chorus_plant|mushroom_stem|crimson_stem|warped_stem|stripped_.*_stem)$/;
let palette = [];
function hue([r, g, b]) {
  const hi = Math.max(r, g, b), lo = Math.min(r, g, b), d = hi - lo;
  if (d < 18) return -1000 + hi;               // greys first
  const h = hi === r ? ((g - b) / d + 6) % 6 : hi === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return Math.floor(h * 3) * 1000 + hi;
}
// pictures are drawn when they come into view
const seen = new IntersectionObserver(es => {
  const now = es.filter(e => e.isIntersecting).map(e => e.target);
  for (const el of now) seen.unobserve(el);
  if (now.length) load(now.map(el => el.dataset.n)).then(ids => now.forEach((el, i) => icon(el.firstChild, ids[i]))).catch(e => toast(e.message));
}, { root: $("palGrid"), rootMargin: "200px" });
function drawPalette() {
  const words = $("palSearch").value.toLowerCase().replaceAll("_", " ").split(/\s+/).filter(Boolean);
  const list = palette.filter(b => words.every(w => title(b.n).includes(w)));
  if ($("palSort").value === "color") list.sort((a, b) => hue(a.c) - hue(b.c));
  $("palGrid").replaceChildren(...list.map(b => b.el));
  $("palInfo").textContent = `${list.length} blocks`;
}
function openPalette() {
  $("library").hidden = true;
  $("palette").hidden = false;
  $("palSearch").value = "";
  drawPalette();
  if (mode === "walk") document.exitPointerLock();
  $("palSearch").focus();
}
function closePalette() {
  if ($("palette").hidden) return;
  $("palette").hidden = true;
  canvas.focus();
  if (mode === "walk") { $("paused").hidden = false; walk.lock(); }
}
$("palSearch").oninput = $("palSort").onchange = drawPalette;
$("palSearch").onkeydown = e => { if (e.key === "Enter") $("palGrid").firstChild?.click(); };
$("palClose").onclick = closePalette;
const loadPalette = attempt(async () => {
  toast("Loading blocks…", 60000);
  for (const b of (await api("/api/blocks", { op: "palette" })).blocks) blocks.set(b.n, b);
  hot = hot.map((s, i) => blocks.has(nameOf(s)) ? s : START[i]);
  palette = [...blocks.values()].filter(b => (!HIDE.test(b.n) || KEEP.test(b.n)) && !isWallForm(b.n)).sort((a, b) => a.n < b.n ? -1 : 1);
  for (const b of palette) {
    b.el = document.createElement("button");
    b.el.dataset.n = b.n;
    b.el.title = title(b.n);
    b.el.append(document.createElement("canvas"));
    b.el.onclick = () => { hot[slot] = b.n; syncHot(); closePalette(); };
    b.el.onmouseenter = () => { $("palInfo").textContent = title(b.n); };
    seen.observe(b.el);
  }
  $("toast").hidden = true;
});

// ---------------------------------------------------------------- the two modes ----
let mode = "edit";
const opt = { shape: "box", how: "solid", brush: "add", radius: 3, tip: "ball", same: false };
const shared = {
  app: navigator.userAgent.includes("tc-anime"),             // in the app's own window Ctrl+W is free
  world, camera, canvas, scene, view, blocks, opt, toast, material, held, setHeld, commit,
  begin: () => new Change(),
  forward: () => new THREE.Vector3(-Math.sin(view.yaw) * Math.cos(view.pitch), Math.sin(view.pitch), -Math.cos(view.yaw) * Math.cos(view.pitch)),
  paletteOpen: () => !$("palette").hidden,
  sync: () => sync(),
};
const sculpt = makeSculpt(shared), walk = makeWalk(shared);
function setMode(m) {
  if (m === mode) { if (m === "walk") walk.lock(); return; }
  (mode === "walk" ? walk : sculpt).leave();
  mode = m;
  $("app").classList.toggle("walk", m === "walk");
  $("cross").hidden = $("walkInfo").hidden = m !== "walk";
  $("library").hidden = true;
  (m === "walk" ? walk : sculpt).enter();
  document.activeElement?.blur?.();
  canvas.focus();
  sync();
}
$("modeEdit").onclick = () => setMode("edit");
$("modeWalk").onclick = () => setMode("walk");

const svg = d => `<svg viewBox="0 0 20 20"><path d="${d}"/></svg>`;
const TOOLS = [
  ["select", "Select (Q)", "M3 6V3h3M14 3h3v3M17 14v3h-3M6 17H3v-3M9 3h2M9 17h2M3 9v2M17 9v2", "Drag a box over blocks · pull its handles · G move · F fill · X delete · R turn"],
  ["place", "Place single blocks (T)", "M10 2l7 4v8l-7 4-7-4V6zM3 6l7 4 7-4M10 10v8", "Click to place · Shift-click to remove"],
  ["shape", "Shape (C)", "M3 13l7 4 7-4M10 3l7 10M10 3L3 13M10 3v14", "Drag the base, let go, move up, click · Shift: square base"],
  ["line", "Line (L)", "M4 16L16 4M2.5 14.500h3v3h-3zM14.500 2.500h3v3h-3z", "Drag from end to end · [ ] thickness"],
  ["brush", "Brush (B)", "M17 3l-8 8M9 11c-2-1-4 0-4 2.500 0 2-1.500 3-2.500 3 3 1.500 8 .5 7.500-3.500zM9 11l2 2", "Drag over blocks · Shift: the opposite · [ ] or Ctrl+wheel: size"],
  ["pull", "Push and pull (E)", "M3 15h14v3H3zM10 12V3M6.500 6L10 2.500 13.500 6", "Drag a flat side out to add blocks, or in to remove them"],
  ["pick", "Pick a block (I)", "M3 17l1-4 7-7 3 3-7 7zM10 5l2-2c2-1.500 6 2 4.500 4.500l-2 2", "Click a block to take it in hand"],
];
for (const [id, name, d] of TOOLS) {
  const b = document.createElement("button");
  b.innerHTML = svg(d);
  b.title = name;
  b.setAttribute("aria-label", name);
  b.dataset.tool = id;
  b.onclick = () => { if (sculpt.float()) sculpt.putDown(); sculpt.setTool(id); canvas.focus(); };
  $("tools").append(b);
}

// ---------------------------------------------------------------- panels ----
const bind = (id, key, get) => { $(id).onchange = $(id).oninput = () => { opt[key] = get($(id)); sync(); }; };
bind("oShape", "shape", e => e.value);
bind("oHow", "how", e => e.value);
bind("oBrush", "brush", e => e.value);
bind("oRadius", "radius", e => +e.value);
bind("oTip", "tip", e => e.value);
bind("oSame", "same", e => e.checked);
const act = { aFill: "fill", aShape: "shape", aDelete: "delete", aReplace: "replace", aMove: "move", aDuplicate: "duplicate", aCopy: "copy", aHollow: "hollow" };
for (const [id, a] of Object.entries(act)) $(id).onclick = attempt(async () => { await sculpt.actions[a](); canvas.focus(); });
$("aTurn").onclick = attempt(() => sculpt.actions.turn({ quarter: 1 }));
$("aMirrorX").onclick = attempt(() => sculpt.actions.turn({ axis: "x" }));
$("aMirrorZ").onclick = attempt(() => sculpt.actions.turn({ axis: "z" }));
$("flDown").onclick = () => sculpt.putDown();
$("flCancel").onclick = () => sculpt.cancel();
for (let i = 0; i < 6; i++) $("s" + i).onchange = () => {
  const v = [0, 1, 2, 3, 4, 5].map(n => Math.round(+$("s" + n).value) || 0);
  sculpt.select(v.slice(0, 3), v.slice(3));
};
$("cut").onchange = () => world.cut($("cut").value === "" ? Infinity : Math.round(+$("cut").value));
for (const [box, at] of [["symX", "symXAt"], ["symZ", "symZAt"]]) $(at).value = .5;
$("clear").onchange = () => { changed = ++edits; sync(); };
$("btnUndo").onclick = undo;
$("btnRedo").onclick = redo;

let kinds = "";
function sync() {
  if (!sculpt) return;                         // still starting
  const tool = sculpt.tool(), sel = sculpt.sel(), float = sculpt.float();
  $("modeEdit").classList.toggle("on", mode === "edit");
  $("modeWalk").classList.toggle("on", mode === "walk");
  $("btnSave").classList.toggle("on", dirty());
  $("btnUndo").disabled = !past.length;
  $("btnRedo").disabled = !future.length;
  $("count").textContent = `${world.count.toLocaleString("en")} blocks`;
  for (const b of $("tools").children) b.classList.toggle("on", b.dataset.tool === tool);
  $("hint").textContent = mode === "walk" ? "" : (float ? (float.follow ? "Click where it goes" : "Drag the arrows or the blocks · arrow keys, PgUp, PgDn · R turn · M mirror · Enter put down · Esc cancel")
    : sculpt.rising() ? "Move up or down, then click · Esc cancel" : TOOLS.find(t => t[0] === tool)[3]) + "   —   middle button: orbit, with Shift: pan · right button: look, with WASD: fly";
  $("pFloat").hidden = !float;
  $("pShape").hidden = tool !== "shape" && !(tool === "select" && sel);
  $("pBrush").hidden = tool !== "brush" && tool !== "line";
  $("brushKind").hidden = tool === "line";
  $("brushTitle").textContent = tool === "line" ? "Line" : "Brush";
  $("pPull").hidden = tool !== "pull";
  $("oRadius").value = opt.radius;
  $("oRadiusText").textContent = opt.radius;
  $("selNone").hidden = !!sel;
  $("selSome").hidden = !sel;
  if (sel) {
    sel.flat().forEach((v, i) => { $("s" + i).value = v; });
    // what Replace can be limited to: the blocks of the scene
    const names = [...new Set([...usedIds()].map(i => nameOf(states[i])))].sort();
    if (names.join() !== kinds) {
      kinds = names.join();
      const was = $("replaceOnly").value;
      $("replaceOnly").replaceChildren(new Option("every block", ""), ...names.map(n => new Option(title(n), n)));
      $("replaceOnly").value = names.includes(was) ? was : "";
    }
  }
}
let used = new Set(), usedAt = -1;
function usedIds() {
  if (usedAt !== edits) { used = new Set(); for (const c of world.chunks.values()) for (const id of c.a) if (id) used.add(id); usedAt = edits; }
  return used;
}

// ---------------------------------------------------------------- open and save ----
const query = new URLSearchParams(location.search);
let forShow = query.get("show");              // the show this scene is made for
let name = "";
function reset() {
  sculpt.stopAll();
  sculpt.cancel();
  sculpt.select(null);
  world.clear();
  past = [];
  future = [];
  changed = saved = ++edits;
}
/** Open a scene: {scene: its name, or build strings} or null for a new one. */
async function open(which, called) {
  const v = which && await api("/api/blocks", { op: "decode", ...which });
  if (v) await load(v.names);
  await queue;
  reset();
  name = called;
  $("sceneName").value = called;
  $("clear").checked = !!v?.air;
  if (v) {
    const out = await fill(world, v);
    if (out) toast(`${out} blocks are past the edge of what can be edited (x and z ${LO[0]} to ${HI[0]}, y ${LO[1]} to ${HI[1]}). Saving would lose them.`, 15000);
  }
  sculpt.frameBox(...(world.bounds() || [[-6, 0, -6], [5, 3, 5]]), .6, -.45);
  sync();
}
async function listScenes() {
  const names = await api("/api/scenes"), s = $("sceneList");
  s.replaceChildren(new Option(names.length ? "Open…" : "No saved scenes", ""), ...names.map(n => new Option(n, n)));
}
$("sceneList").onchange = attempt(async () => {
  const n = $("sceneList").value;
  $("sceneList").value = "";
  if (n && leaveOk()) { forShow = null; await open({ scene: n }, n); }
});
$("btnNew").onclick = attempt(async () => { if (leaveOk()) { forShow = null; await open(null, ""); } });
$("sceneName").onchange = () => { $("sceneName").value = $("sceneName").value.trim().toLowerCase().replace(/[^a-z0-9_]/g, "_"); };
async function save() {
  if (sculpt.float()) sculpt.putDown();
  await queue;
  const n = $("sceneName").value.trim();
  if (!n) { $("sceneName").focus(); throw new Error("Give the scene a name first."); }
  if (!world.count) throw new Error("The scene is empty: there is nothing to save.");
  if (n !== name && (await api("/api/scenes")).includes(n) && !confirm(`There is a scene "${n}" already. Replace it?`)) return false;
  const at = edits;
  const r = await api("/api/scene", { name: n, volume: world.volume(), clear: $("clear").checked });
  if (!r.ok) throw new Error("Not saved: " + r.log);
  name = n;
  saved = changed === at || edits === at ? changed : saved;
  let said = "Saved.";
  if (forShow) {
    const show = await api("/api/show?name=" + encodeURIComponent(forShow));
    if (show.scene !== n) {
      await api("/api/show", { ...show, scene: n });
      said = `Saved. The show "${forShow}" uses this scene now.`;
    }
  }
  toast(said);
  listScenes();
  sync();
  return true;
}
$("btnSave").onclick = attempt(save);
$("btnPut").onclick = attempt(async () => {
  if ((dirty() || !name || name !== $("sceneName").value) && !await save()) return;
  await game(toast, { do: "scene", name }, "Putting the scene in the game…");
});

// ---------------------------------------------------------------- blocks from elsewhere ----
/** A volume as floating blocks, to put where they should go. */
async function bring(v, follow = true) {
  const map = await load(v.names), a = new Uint16Array(Uint8Array.from(atob(v.a), c => c.charCodeAt(0)).buffer), [, sy, sz] = v.size, cells = [];
  a.forEach((n, i) => { if (n) cells.push([v.lo[0] + Math.floor(i / (sy * sz)), v.lo[1] + Math.floor(i / sz) % sy, v.lo[2] + i % sz, map[n]]); });
  if (!cells.length) throw new Error("There are no blocks in it.");
  if (mode !== "edit") setMode("edit");
  sculpt.bring(cells, follow);
}
$("btnFile").onclick = () => $("file").click();
$("file").onchange = attempt(async () => {
  const f = $("file").files[0];
  if (!f) return;
  toast(`Reading ${f.name}…`, 60000);
  const data = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result.split(",")[1] || ""); r.onerror = () => no(new Error("the file can't be read")); r.readAsDataURL(f); });
  $("file").value = "";
  await bring(await api("/api/blocks", { op: "read_file", name: f.name, data }));
  $("toast").hidden = true;
});
const showLibrary = attempt(async () => {
  const { builds } = await api("/api/blocks", { op: "library", query: $("libSearch").value });
  $("libGrid").replaceChildren(...builds.map(b => {
    const el = document.createElement("button"), t = document.createElement("b"), s = document.createElement("div");
    if (b.thumb) el.append(Object.assign(new Image(), { src: `data:image/${b.thumb.startsWith("/9j") ? "jpeg" : b.thumb.startsWith("UklG") ? "webp" : "png"};base64,${b.thumb}`, alt: "" }));
    t.textContent = b.name;
    s.className = "muted";
    s.textContent = b.size.join(" × ");
    el.append(t, s);
    el.title = b.about;
    el.onclick = attempt(async () => { $("library").hidden = true; await bring(await api("/api/blocks", { op: "library_build", name: b.name })); });
    return el;
  }));
  if (!builds.length) $("libGrid").innerHTML = '<p class="muted">Nothing found.</p>';
});
$("btnLibrary").onclick = () => { $("palette").hidden = true; $("library").hidden = false; $("libSearch").focus(); showLibrary(); };
$("libSearch").oninput = showLibrary;
$("libClose").onclick = () => { $("library").hidden = true; };

// ---------------------------------------------------------------- the game ----
const corner = [null, null];                  // in the game's world
const me = makeRig(makeSkin());               // you, where you stand in the game
me.group.visible = false;
scene.add(me.group);
const gameAt = () => status?.bridge?.world ? status.bridge.pos : null;
onStatus(s => {
  const at = s?.bridge?.world && s.bridge.pos, o = s?.stage;
  me.group.visible = !!(at && o) && mode === "edit";
  if (at && o) {
    me.group.position.set(...at.map((v, i) => v - o[i]));
    me.group.rotation.y = (180 - s.bridge.yaw) * Math.PI / 180;
  }
  $("gameInfo").textContent = !s?.bridge?.ok ? "Start Minecraft with MC Bridge to connect." : !at ? "Join your plot in the game."
    : o ? `You stand at ${at.map((v, i) => Math.floor(v - o[i])).join(" ")} from the stage.` : "Set the stage here once, so the app knows where it is in the game.";
  for (const id of ["gStage", "gA", "gB", "gClear"]) $(id).disabled = !at;
  $("gGo").disabled = !(at && o);
  $("gRead").disabled = !at;
});
function syncCorners() {
  const t = c => c ? c.join(" ") : "not set";
  $("gCorners").textContent = corner[0] || corner[1] ? `Corners in the game: ${t(corner[0])}, and ${t(corner[1])}` : "Corners mark what to bring in. Without them it's the selection.";
}
syncCorners();
for (const [id, i] of [["gA", 0], ["gB", 1]]) $(id).onclick = () => { const at = gameAt(); if (at) { corner[i] = at.map(v => Math.floor(v + 1e-6)); syncCorners(); } };
$("gStage").onclick = () => game(toast, { do: "stage" }, "Setting the stage…");
$("gClear").onclick = () => game(toast, { do: "clear" }, "Clearing…");
$("gGo").onclick = () => {
  const b = status.bridge, o = status.stage;
  sculpt.leave();
  camera.position.set(...b.pos.map((v, i) => v - o[i] + (i === 1 ? 1.62 : 0)));
  view.yaw = (180 - b.yaw) * Math.PI / 180;
  view.pitch = -b.pitch * Math.PI / 180;
  sculpt.enter();
};
$("gRead").onclick = attempt(async () => {
  const o = status?.stage, sel = sculpt.sel(), marked = corner[0] && corner[1];
  if (!marked && !(sel && o)) throw new Error(o ? "Set both corners in the game, or select a box here." : "Set both corners in the game first.");
  const [lo, hi] = marked ? corner : sel.map(c => c.map((v, i) => v + o[i]));
  toast("Reading blocks from the game…", 120000);
  const { cells } = await api("/api/read", { lo, hi });
  if (!cells.length) throw new Error("There are no blocks there, or the game hasn't loaded that place.");
  const from = o || lo.map((v, i) => Math.min(v, hi[i])), near = cells.map(([x, y, z, s]) => [x - from[0], y - from[1], z - from[2], s]);
  const ids = await load(near.map(c => c[3]));
  const here = near.every(c => inside(c[0], c[1], c[2]));
  const floating = near.map((c, i) => [c[0], c[1], c[2], ids[i]]);
  sculpt.bring(floating, !here);
  toast(`Brought in ${cells.length.toLocaleString("en")} blocks. ${here ? "Press Enter to keep them where they are." : "Click where they go."}`, 7000);
});

/** The show's characters, as they stand when it starts. */
const showActors = attempt(async () => {
  if (!forShow) return;
  const show = await api("/api/show?name=" + encodeURIComponent(forShow)), skin = makeSkin();
  for (const c of show.characters || []) {
    const r = makeRig(skin), a = c.anim ? await api("/api/anim?name=" + encodeURIComponent(c.anim)).catch(() => null) : null;
    poseRig(r.joints, a?.tracks || {}, 0);
    r.group.position.set(...c.pos);
    r.group.rotation.y = (180 - (c.yaw || 0)) * Math.PI / 180;
    scene.add(r.group);
  }
});

// ---------------------------------------------------------------- keys ----
window.addEventListener("keydown", e => {
  if (["INPUT", "SELECT", "TEXTAREA"].includes(e.target.tagName) && e.target.type !== "checkbox" && e.target.type !== "range") {
    if (e.key === "Escape") { closePalette(); $("library").hidden = true; e.target.blur(); canvas.focus(); }
    return;
  }
  const k = e.key.toLowerCase(), c = e.ctrlKey || e.metaKey;
  const did = () => { e.preventDefault(); return true; };
  if (c && k === "s") { did(); return attempt(save)(); }
  if (c && (k === "y" || k === "z" && e.shiftKey)) { did(); return redo(); }
  if (c && k === "z") { did(); return undo(); }
  if (!$("palette").hidden) { if (k === "escape" || k === "e") { did(); closePalette(); } return; }
  if (!$("library").hidden) { if (k === "escape") { did(); $("library").hidden = true; } return; }
  if (k === "tab") { did(); return setMode(mode === "edit" ? "walk" : "edit"); }
  if (/^Digit[1-9]$/.test(e.code) && !c) { did(); return setSlot(+e.code[5] - 1); }
  if (mode === "walk") { if (k === "e" && !c) { did(); openPalette(); } return; }
  if (k === "/" || k === " ") { did(); return openPalette(); }
  if (sculpt.key(e)) did();
});
canvas.addEventListener("wheel", e => { if (mode === "walk") { e.preventDefault(); setSlot(slot + Math.sign(e.deltaY)); } }, { passive: false });

// ---------------------------------------------------------------- start ----
let last = performance.now();
function frame(now) {
  const dt = Math.min(.1, (now - last) / 1000);
  last = now;
  (mode === "walk" ? walk : sculpt).frame(dt);
  camera.rotation.set(view.pitch, view.yaw, 0);
  world.update();
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}
fitView($("view"), renderer, camera);
requestAnimationFrame(frame);
sync();
await loadPalette();
await syncHot();
await attempt(listScenes)();
await attempt(async () => {
  const s = query.get("scene");
  if (s) return open({ scene: s }, s);
  if (!forShow) return open(null, "");
  const show = await api("/api/show?name=" + encodeURIComponent(forShow));
  await open(show.scene ? { scene: show.scene } : null, typeof show.scene === "string" ? show.scene : forShow);
})();
showActors();
