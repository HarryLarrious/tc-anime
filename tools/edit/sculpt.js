// Edit mode: an orbiting camera and tools for many blocks at once, in the
// manner of Blender and Axiom.
import * as THREE from "three";
import { World, info, states, load, idOf, keyOf, cellOf, inside, turner, LO, HI } from "./voxels.js";
import { placed, whole } from "./place.js";

const V = (...a) => new THREE.Vector3(...a);
const order = (a, b) => [a.map((v, i) => Math.min(v, b[i])), a.map((v, i) => Math.max(v, b[i]))];
const AXES = [V(1, 0, 0), V(0, 1, 0), V(0, 0, 1)], COLORS = [0xe8584f, 0x7cc04b, 0x4f8cff];

/** Is a cell in a shape that fills the box lo..hi? */
export function within(shape, lo, hi) {
  const c = lo.map((v, i) => (v + hi[i]) / 2), r = lo.map((v, i) => (hi[i] - v + 1) / 2);
  const n = (p, i) => (p[i] - c[i]) / r[i];
  if (shape === "ball") return p => n(p, 0) ** 2 + n(p, 1) ** 2 + n(p, 2) ** 2 <= 1;
  if (shape === "cylinder") return p => n(p, 0) ** 2 + n(p, 2) ** 2 <= 1;
  if (shape === "cone") return p => { const k = (hi[1] - p[1] + .5) / (2 * r[1]); return n(p, 0) ** 2 + n(p, 2) ** 2 <= k * k; };
  if (shape === "pyramid") return p => { const k = (hi[1] - p[1] + 1) / (2 * r[1]); return Math.max(Math.abs(n(p, 0)), Math.abs(n(p, 2))) <= k; };
  return () => true;
}
/** Every cell of a shape: f(x, y, z). how: "solid", "hollow" (a skin) or "walls". */
export function shapeCells(shape, how, lo, hi, f) {
  const is = within(shape, lo, hi), out = (x, y, z) => x < lo[0] || y < lo[1] || z < lo[2] || x > hi[0] || y > hi[1] || z > hi[2] || !is([x, y, z]);
  for (let x = lo[0]; x <= hi[0]; x++) for (let y = lo[1]; y <= hi[1]; y++) for (let z = lo[2]; z <= hi[2]; z++) {
    if (out(x, y, z)) continue;
    if (how !== "solid") {
      const edge = out(x - 1, y, z) || out(x + 1, y, z) || out(x, y, z - 1) || out(x, y, z + 1) || how === "hollow" && (out(x, y - 1, z) || out(x, y + 1, z));
      if (!edge) continue;
    }
    f(x, y, z);
  }
}
/** The cells of a line, one block apart. */
export function lineCells(a, b) {
  const n = Math.max(...a.map((v, i) => Math.abs(b[i] - v)), 1);
  return Array.from({ length: n + 1 }, (_, k) => a.map((v, i) => Math.round(v + (b[i] - v) * k / n)));
}

/** b: what builder.js shares (see there). */
export function makeSculpt(b) {
  const { world, camera, canvas, scene } = b, $ = id => document.getElementById(id);
  let on = true, tool = "select";
  const pivot = V(0, 2, 0);
  const keys = new Set();
  let mouse = null;                           // the last pointer event over the view

  // ------------------------------------------------------------ camera ----
  let cam = null;                             // the drag that moves it: orbit, pan or look
  let ease = null;
  const clampPitch = v => Math.max(-1.5706, Math.min(1.5706, v));
  function frameBox(lo, hi, yaw = b.view.yaw, pitch = b.view.pitch) {
    const c = lo.map((v, i) => (v + hi[i] + 1) / 2), r = Math.hypot(...lo.map((v, i) => hi[i] - v + 1)) / 2;
    moveTo(V(...c), Math.max(6, r / Math.sin(camera.fov * Math.PI / 360) * 1.05), yaw, pitch);
  }
  /** Glide to look at a point from a distance. */
  function moveTo(at, dist, yaw, pitch) {
    while (yaw - b.view.yaw > Math.PI) yaw -= 2 * Math.PI;
    while (yaw - b.view.yaw < -Math.PI) yaw += 2 * Math.PI;
    ease = { t: 0, from: [pivot.clone(), camera.position.distanceTo(pivot), b.view.yaw, b.view.pitch], to: [at, dist, yaw, pitch] };
  }
  const back = (at, dist) => camera.position.copy(at).addScaledVector(b.forward(), -dist);

  // ------------------------------------------------------------ pointing ----
  const caster = new THREE.Raycaster();
  function rayOf(e) {
    const r = canvas.getBoundingClientRect();
    caster.setFromCamera(new THREE.Vector2((e.clientX - r.left) / r.width * 2 - 1, 1 - (e.clientY - r.top) / r.height * 2), camera);
    return caster.ray;
  }
  /** What the pointer is on: a block, or the stage's floor. */
  function aim(e, seen) {
    const ray = rayOf(e), hit = world.ray(ray.origin, ray.direction, 900, seen);
    const t = -ray.origin.y / ray.direction.y;
    if (t > 0 && ray.origin.y > 0 && (!hit || t < hit.dist)) {
      const p = ray.at(t, V()), c = [Math.floor(p.x), -1, Math.floor(p.z)];
      if (inside(c[0], 0, c[2])) return { cell: c, face: [0, 1, 0], point: [p.x, 0, p.z], id: 0, floor: true, dist: t };
    }
    return hit;
  }
  const beside = h => h.cell.map((v, i) => v + h.face[i]);
  /** How far along an axis (through p) the pointer is. */
  function along(e, p, axis) {
    const ray = rayOf(e), w = p.clone().sub(ray.origin), k = axis.dot(ray.direction), n = 1 - k * k;
    return n < .0004 ? 0 : (k * w.dot(ray.direction) - w.dot(axis)) / n;
  }
  /** Where the pointer meets the level y. */
  function level(e, y) {
    const ray = rayOf(e), t = (y - ray.origin.y) / ray.direction.y;
    if (!(t > 0 && t < 900)) return null;
    const p = ray.at(t, V());
    return [Math.floor(p.x), y, Math.floor(p.z)];
  }

  // ------------------------------------------------------------ overlays ----
  const wire = (color, through) => {
    const m = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)),
      new THREE.LineBasicMaterial({ color, depthTest: !through, transparent: true, opacity: through ? .35 : 1 }));
    m.visible = false;
    scene.add(m);
    return m;
  };
  const boxes = { sel: [wire(0xffc14d), wire(0xffc14d, true)], hover: [wire(0xffffff)], shape: [wire(0x8fd0ff), wire(0x8fd0ff, true)] };
  function showBox(which, lo, hi) {
    for (const m of boxes[which]) {
      m.visible = !!lo;
      if (!lo) continue;
      m.scale.set(...lo.map((v, i) => hi[i] - v + 1.02));
      m.position.set(...lo.map((v, i) => (v + hi[i] + 1) / 2));
    }
  }
  const ball = new THREE.LineSegments(new THREE.WireframeGeometry(new THREE.SphereGeometry(1, 16, 10)), new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: .22 }));
  ball.visible = false;
  scene.add(ball);
  const patch = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ color: 0xffc14d, transparent: true, opacity: .45, side: THREE.DoubleSide, depthWrite: false }));
  patch.visible = false;
  scene.add(patch);
  // handles: the selection's six sides, and the arrows of floating blocks
  const handles = new THREE.Group();
  scene.add(handles);
  for (let i = 0; i < 6; i++) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: COLORS[i >> 1], depthTest: false, transparent: true }));
    m.userData = { axis: i >> 1, end: i & 1 };
    m.renderOrder = 10;
    handles.add(m);
  }
  const arrows = new THREE.Group();
  scene.add(arrows);
  AXES.forEach((axis, i) => {
    const cone = new THREE.ConeGeometry(.11, .34, 12).translate(0, 1.17, 0), rod = new THREE.CylinderGeometry(.03, .03, 1, 8).translate(0, .5, 0);
    for (const g of [rod, cone]) {
      const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: COLORS[i], depthTest: false, transparent: true }));
      m.quaternion.setFromUnitVectors(V(0, 1, 0), axis);
      m.userData = { axis: i };
      m.renderOrder = 10;
      arrows.add(m);
    }
  });
  arrows.visible = false;

  // ------------------------------------------------------------ selection ----
  let sel = null;                             // [lo, hi], inclusive
  function select(lo, hi) {
    sel = lo && order(lo.map((v, i) => Math.max(LO[i], Math.min(HI[i], v))), hi.map((v, i) => Math.max(LO[i], Math.min(HI[i], v))));
    b.sync();
  }
  function eachSel(f) {
    const [lo, hi] = sel;
    for (let x = lo[0]; x <= hi[0]; x++) for (let y = lo[1]; y <= hi[1]; y++) for (let z = lo[2]; z <= hi[2]; z++) f(x, y, z);
  }
  function needSel() {
    if (!sel) b.toast("Select something first (drag a box with Select).");
    return sel;
  }
  /** Change every block of the selection: f(x, y, z, id) -> the new id. */
  function change(f) {
    if (float || !needSel()) return;
    const tx = b.begin();
    eachSel((x, y, z) => { const id = f(x, y, z, world.get(x, y, z)); if (id !== undefined) tx.put(x, y, z, id); });
    return b.commit(tx);
  }

  // ------------------------------------------------------------ floating blocks ----
  // What is being moved, pasted or brought in from elsewhere: it floats until
  // it is put down. cells count from the middle of its underside.
  let float = null, clip = null;
  function lift(cells, at, tx = null, follow = false) {
    drop();
    const size = extent(cells);
    float = { cells, at: [...at], tx, follow, world: new World(), size };
    const fresh = float.world;
    for (const [x, y, z, id] of cells) fresh.set(x, y, z, id);
    for (const m of fresh.materials) { m.transparent = true; m.uniforms.fade.value = .82; }
    scene.add(fresh.group);
    fresh.group.position.set(...at);
    b.sync();
  }
  function extent(cells) {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const c of cells) for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], c[i]); hi[i] = Math.max(hi[i], c[i]); }
    return [lo, hi];
  }
  /** Cells counted from the middle of their underside, and where that is. */
  function centred(cells) {
    const [lo, hi] = extent(cells), o = [Math.floor((lo[0] + hi[0] + 1) / 2), lo[1], Math.floor((lo[2] + hi[2] + 1) / 2)];
    return [cells.map(([x, y, z, id]) => [x - o[0], y - o[1], z - o[2], id]), o];
  }
  /** Take the floating blocks away. What they were lifted from stays changed. */
  function drop() {
    if (!float) return;
    scene.remove(float.world.group);
    float.world.clear();
    for (const m of float.world.materials) m.dispose();
    float = null;
    arrows.visible = false;
  }
  function putDown() {
    if (!float) return;
    const { cells, at, tx = null } = float, t = tx || b.begin();
    let out = 0;
    for (const [x, y, z, id] of cells) { if (inside(x + at[0], y + at[1], z + at[2])) t.put(x + at[0], y + at[1], z + at[2], id); else out++; }
    const [lo, hi] = float.size;
    drop();
    select(lo.map((v, i) => v + at[i]), hi.map((v, i) => v + at[i]));
    if (out) b.toast(`${out} blocks were past the edge of the scene and are gone (undo brings them back).`);
    return b.commit(t);
  }
  function cancel() {
    if (!float) return false;
    float.tx?.revert();
    drop();
    b.sync();
    return true;
  }
  function grab() {
    const cells = [];
    if (needSel()) eachSel((x, y, z) => { const id = world.get(x, y, z); if (id) cells.push([x, y, z, id]); });
    if (sel && !cells.length) b.toast("There are no blocks in the selection.");
    return cells;
  }
  const actions = {
    copy() {
      if (float) { clip = float.cells; b.toast(`Copied ${clip.length} blocks.`); return; }
      const cells = grab();
      if (cells.length) { [clip] = centred(cells); b.toast(`Copied ${cells.length} blocks.`); }
    },
    cut() { if (float) return; const n = grab().length; if (n) { actions.copy(); actions.delete(); } },
    paste() {
      if (!clip) { b.toast("Nothing is copied yet."); return; }
      putDown();
      const h = mouse && aim(mouse);
      lift(clip, h ? beside(h) : pivot.toArray().map(Math.floor), null, true);
    },
    move() {
      if (float) return;
      const cells = grab();
      if (!cells.length) return;
      const tx = b.begin(), [c, at] = centred(cells);
      for (const [x, y, z] of cells) tx.put(x, y, z, 0);
      lift(c, at, tx);
    },
    duplicate() { if (float) return; const cells = grab(); if (cells.length) lift(...centred(cells)); },
    delete() { if (float) { const tx = float.tx; drop(); if (tx) b.commit(tx); b.sync(); } else return change(() => 0); },
    fill() { const m = b.material(); return change(() => m()); },
    replace() {
      const m = b.material(), only = $("replaceOnly").value;
      if (!only) return change((x, y, z, id) => id ? m() : undefined);
      return change((x, y, z, id) => states[id].split("|")[0] === only ? m() : undefined);
    },
    async shape() {
      if (float || !needSel()) return;
      const m = b.material(), tx = b.begin();
      shapeCells(b.opt.shape, b.opt.how, ...sel, (x, y, z) => tx.put(x, y, z, m()));
      return b.commit(tx);
    },
    /** Empty blocks no one can see: all six sides are covered. */
    hollow() {
      const inner = new Set();
      if (float || !needSel()) return;
      eachSel((x, y, z) => { if (world.get(x, y, z) && [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].every(([i, j, k]) => info[world.get(x + i, y + j, z + k)]?.opaque)) inner.add(keyOf(x, y, z)); });
      return change((x, y, z) => inner.has(keyOf(x, y, z)) ? 0 : undefined);
    },
    all() { const all = world.bounds(); if (all) select(...all); },
    none() { select(null); },
    async turn(how) {
      if (!float) { actions.move(); if (!float) return; }
      const f = float, t = await turner(f.cells.map(c => c[3]), how);
      if (float !== f) return;
      const spin = ([x, y, z, id]) => how.axis === "x" ? [-x, y, z, t(id)] : how.axis === "z" ? [x, y, -z, t(id)] : [-z, y, x, t(id)];
      lift0(f, f.cells.map(spin));
    },
  };
  /** The same floating blocks with other cells. */
  function lift0(f, cells) {
    const { at, tx, follow } = f;
    f.tx = null;
    lift(cells, at, tx, follow);
  }
  function nudge(v) {
    if (float) { float.at = float.at.map((n, i) => n + v[i]); float.follow = false; }
    else if (sel) select(sel[0].map((n, i) => n + v[i]), sel[1].map((n, i) => n + v[i]));
  }

  // ------------------------------------------------------------ brushes ----
  /** Cells of the brush around c. */
  function brush(c, f) {
    const r = b.opt.radius - 1, n = Math.ceil(r), rr = (r + .35) ** 2;
    for (let x = -n; x <= n; x++) for (let y = -n; y <= n; y++) for (let z = -n; z <= n; z++)
      if (b.opt.tip === "cube" || x * x + y * y + z * z <= rr) f(c[0] + x, c[1] + y, c[2] + z);
  }
  const solidAt = (x, y, z) => !!world.get(x, y < 0 && y >= -2 ? 0 : y, z);
  const dabs = {
    add(h, s) { const m = s.mat; brush(beside(h), (x, y, z) => { if (!world.get(x, y, z) && (y >= 0 || h.cell[1] < -1)) s.tx.put(x, y, z, m()); }); },
    erase(h, s) { brush(h.cell, (x, y, z) => s.tx.put(x, y, z, 0)); },
    paint(h, s) {
      brush(h.cell, (x, y, z) => {
        if (world.get(x, y, z) && !s.done.has(keyOf(x, y, z)) && [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].some(([i, j, k]) => !info[world.get(x + i, y + j, z + k)]?.opaque)) {
          s.done.add(keyOf(x, y, z));
          s.tx.put(x, y, z, s.mat());
        }
      });
    },
    smooth(h, s) {
      const puts = [];
      brush(h.cell, (x, y, z) => {
        let n = 0;
        const near = new Map(), id = world.get(x, y, z);
        for (let i = -1; i < 2; i++) for (let j = -1; j < 2; j++) for (let k = -1; k < 2; k++) if (solidAt(x + i, y + j, z + k)) {
          n++;
          const o = world.get(x + i, y + j, z + k);
          if (o) near.set(o, (near.get(o) || 0) + 1);
        }
        if (id && n < 13) puts.push([x, y, z, 0]);
        else if (!id && n > 14 && near.size) puts.push([x, y, z, [...near].sort((p, q) => q[1] - p[1])[0][0]]);
      });
      for (const p of puts) s.tx.put(...p);
    },
    raise(h, s) { heave(h, s, 1); },
    lower(h, s) { heave(h, s, -1); },
  };
  /** Push the ground up or down, most in the middle of the brush. */
  function heave(h, s, by) {
    const r = b.opt.radius, [cx, cy, cz] = h.cell, far = r + 4 + (s.gone += .2);      // it has moved that much
    for (let x = -r; x <= r; x++) for (let z = -r; z <= r; z++) {
      const d = Math.hypot(x, z) / (r + .5);
      if (d >= 1) continue;
      const k = keyOf(cx + x, 0, cz + z), all = (s.heave.get(k) || 0) + (Math.cos(d * Math.PI) + 1) / 2 * .2;
      s.heave.set(k, all % 1);
      if (all < 1) continue;
      // the ground nearest to the brush in this column
      let y = Math.min(HI[1], Math.ceil(cy + far));
      while (y >= cy - far && !(world.get(cx + x, y, cz + z) && !world.get(cx + x, y + 1, cz + z))) y--;
      if (y < cy - far) { if (by > 0 && cy < 1) s.tx.put(cx + x, 0, cz + z, s.mat()); continue; }
      if (by > 0) s.tx.put(cx + x, y + 1, cz + z, world.get(cx + x, y, cz + z));
      else s.tx.put(cx + x, y, cz + z, 0);
    }
  }
  function stroke(kind, e) {
    const s = { tx: b.begin(), mat: b.material(), done: new Set(), heave: new Map(), gone: 0, last: null };
    const slow = ["raise", "lower", "smooth"].includes(kind);
    // brushes run over what was there when the stroke began, not over themselves
    const seen = kind === "smooth" ? undefined : (x, y, z) => y >= world.top ? 0 : s.tx.before(x, y, z);
    const dab = ev => {
      const h = aim(ev, seen);
      if (!h || h.floor && ["erase", "paint", "smooth", "lower"].includes(kind)) { s.last = null; return; }
      const path = s.last && !slow ? lineCells(s.last.cell, h.cell).slice(1) : [];
      const every = Math.max(1, Math.floor(b.opt.radius / 2));
      path.forEach((cell, i) => { if (i % every === 0) dabs[kind]({ ...h, cell }, s); });
      dabs[kind](h, s);
      s.last = h;
    };
    dab(e);
    if (slow) s.timer = setInterval(() => dab(mouse), 50);
    return { move: slow ? null : dab, up() { clearInterval(s.timer); b.commit(s.tx); }, stop() { clearInterval(s.timer); s.tx.revert(); } };
  }

  // ------------------------------------------------------------ push and pull ----
  /** The flat patch of blocks around a hit that share its open side. */
  function patchOf(h) {
    if (!h?.id) return null;
    const [fx, fy, fz] = h.face, k = h.face.findIndex(v => v), u = (k + 1) % 3, w = (k + 2) % 3;
    const ok = c => { const id = world.seen(...c); return id && (!b.opt.same || id === h.id) && !info[world.seen(c[0] + fx, c[1] + fy, c[2] + fz)]?.opaque; };
    const seen = new Set([keyOf(...h.cell)]), out = [h.cell];
    for (let i = 0; i < out.length && out.length < 6000; i++) for (const [a, d] of [[u, 1], [u, -1], [w, 1], [w, -1]]) {
      const c = [...out[i]];
      c[a] += d;
      if (!seen.has(keyOf(...c)) && ok(c)) { seen.add(keyOf(...c)); out.push(c); }
    }
    return { cells: out, face: h.face, key: h.cell.join() + h.face.join() };
  }
  let shown = "";
  function showPatch(p) {
    patch.visible = !!p;
    if (!p || p.key === shown && patch.userData.count === world.count) return;
    shown = p.key;
    patch.userData.count = world.count;
    const k = p.face.findIndex(v => v), u = (k + 1) % 3, w = (k + 2) % 3, pts = [];
    for (const c of p.cells) {
      const q = [...c];
      q[k] += p.face[k] > 0 ? 1.015 : -.015;
      const at = (a, d) => { const o = [...q]; o[u] += a; o[w] += d; return o; };
      pts.push(...at(0, 0), ...at(1, 0), ...at(1, 1), ...at(0, 0), ...at(1, 1), ...at(0, 1));
    }
    patch.geometry.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
    patch.geometry.computeBoundingSphere();
  }
  function pull(e) {
    const h = aim(e), p = h && !h.floor && patchOf(h);
    if (!p) return null;
    const axis = V(...p.face), from = V(...h.point), start = along(e, from, axis), ids = p.cells.map(c => world.get(...c));
    let tx = b.begin(), last = 0;
    return {
      move(ev) {
        const n = Math.max(-64, Math.min(64, Math.round(along(ev, from, axis) - start)));
        if (n === last) return;
        last = n;
        tx.revert();
        tx = b.begin();
        p.cells.forEach((c, i) => {
          for (let d = 1; d <= n; d++) tx.put(...c.map((v, a) => v + p.face[a] * d), ids[i]);
          for (let d = 0; d > n; d--) tx.put(...c.map((v, a) => v + p.face[a] * d), 0);
        });
        tip(`${n > 0 ? "+" : ""}${n}`);
      },
      up() { tip(""); b.commit(tx); },
      stop() { tip(""); tx.revert(); },
    };
  }

  // ------------------------------------------------------------ the tools ----
  const tip = t => { $("tip").textContent = t; $("tip").hidden = !t; };
  const sizeText = (lo, hi) => lo.map((v, i) => hi[i] - v + 1).join(" × ");
  let drag = null;                            // {move, up, stop} of the button held down
  let rising = null;                          // a shape whose base is drawn: {lo, hi, y}

  function dragHandle(e) {
    if (float || !sel || !handles.visible) return null;
    const hit = caster.intersectObjects(handles.children)[0];
    if (!hit) return null;
    const { axis, end } = hit.object.userData, p = hit.object.position.clone(), was = sel.map(c => [...c]), start = along(e, p, AXES[axis]);
    return {
      move(ev) {
        const n = Math.round(along(ev, p, AXES[axis]) - start), next = was.map(c => [...c]);
        next[end][axis] = end ? Math.max(was[0][axis], was[1][axis] + n) : Math.min(was[1][axis], was[0][axis] + n);
        select(...next);
        tip(sizeText(...sel));
      },
      up() { tip(""); }, stop() { tip(""); select(...was); },
    };
  }
  function dragFloat(e) {
    const hit = arrows.visible && caster.intersectObjects(arrows.children)[0], was = [...float.at];
    if (hit) {
      const k = hit.object.userData.axis, p = arrows.position.clone(), start = along(e, p, AXES[k]);
      return { move(ev) { float.at[k] = was[k] + Math.round(along(ev, p, AXES[k]) - start); tip(float.at.map((v, i) => v - was[i]).join(" ")); }, up() { tip(""); } };
    }
    if (float.follow) { float.follow = false; b.sync(); return { }; }
    // the blocks themselves: slide them on the level they were taken hold of
    const ray = rayOf(e), at = V(...float.at), h = float.world.ray(ray.origin.clone().sub(at), ray.direction, 900);
    if (!h) return null;
    const y = h.cell[1] + float.at[1], from = level(e, y);
    return from && { move(ev) { const q = level(ev, y); if (q) float.at = [was[0] + q[0] - from[0], was[1], was[2] + q[2] - from[2]]; } };
  }
  const press = {
    select(e) {
      const h = aim(e);
      if (!h) return { up: () => { if (!e.shiftKey) select(null); } };
      const a = h.floor ? beside(h) : h.cell;
      if (e.shiftKey && sel) { select(sel[0].map((v, i) => Math.min(v, a[i])), sel[1].map((v, i) => Math.max(v, a[i]))); return {}; }
      select(a, a);
      return {
        move(ev) {
          const q = aim(ev), c = q && !q.floor ? q.cell : level(ev, a[1]);
          if (c) { select(a, c); tip(sizeText(...sel)); }
        },
        up() { tip(""); },
      };
    },
    place(e) {
      const h = aim(e);
      if (!h) return null;
      (async () => {
        const at = (x, y, z) => states[world.get(x, y, z)];
        if (e.shiftKey || e.ctrlKey) {
          const tx = b.begin();
          if (h.id) for (const c of whole(h.cell, states[h.id], b.blocks, at)) tx.put(...c, 0);
          return b.commit(tx);
        }
        const want = placed(b.held(), h, rayOf(e).direction.clone(), b.blocks, at);
        await load(want.map(w => w[3]));
        const tx = b.begin();
        for (const [x, y, z, s] of want) tx.put(x, y, z, idOf(s));
        return b.commit(tx);
      })().catch(err => b.toast(err.message));
      return {};
    },
    shape(e) {
      const h = aim(e);
      if (!h) return null;
      const a = beside(h);
      let c = a;
      return {
        move(ev) { const q = level(ev, a[1]); if (q) { c = ev.shiftKey ? square(a, q) : q; const [lo, hi] = order(a, c); showBox("shape", lo, hi); tip(sizeText(lo, hi)); } },
        up() { const [lo, hi] = order(a, c); rising = { lo, hi, y: a[1] }; showBox("shape", lo, hi); b.sync(); },
        stop() { showBox("shape"); tip(""); },
      };
    },
    line(e) {
      const h = aim(e);
      if (!h) return null;
      const a = beside(h), m = b.material();
      let tx = b.begin();
      const draw = c => { tx.revert(); tx = b.begin(); for (const p of lineCells(a, c)) brush(p, (x, y, z) => { if (!world.get(x, y, z)) tx.put(x, y, z, m()); }); };
      draw(a);
      return {
        move(ev) { const q = aim(ev, (x, y, z) => y >= world.top ? 0 : tx.before(x, y, z)), c = q ? beside(q) : level(ev, a[1]); if (c) draw(c); },
        up() { b.commit(tx); }, stop() { tx.revert(); },
      };
    },
    brush: e => stroke(e.shiftKey ? ({ add: "erase", erase: "add", raise: "lower", lower: "raise" })[b.opt.brush] || b.opt.brush : b.opt.brush, e),
    pull,
    pick(e) { const h = aim(e); if (h?.id) { b.setHeld(states[h.id]); setTool("place"); } return {}; },
  };
  const square = (a, q) => { const n = Math.max(Math.abs(q[0] - a[0]), Math.abs(q[2] - a[2])); return [a[0] + (q[0] < a[0] ? -n : n), q[1], a[2] + (q[2] < a[2] ? -n : n)]; };
  /** The other corner of a shape whose base is drawn, from the pointer's height. */
  function rise(e) {
    const c = V(...rising.lo.map((v, i) => (v + rising.hi[i] + 1) / 2)), h = Math.round(along(e, V(c.x, rising.y, c.z), AXES[1]));
    rising.lo[1] = Math.max(LO[1], rising.y + Math.min(0, h));
    rising.hi[1] = Math.min(HI[1], rising.y + Math.max(0, h));
    showBox("shape", rising.lo, rising.hi);
    tip(sizeText(rising.lo, rising.hi));
  }
  function finishShape() {
    const { lo, hi } = rising, m = b.material(), tx = b.begin();
    rising = null;
    showBox("shape");
    tip("");
    shapeCells(b.opt.shape, b.opt.how, lo, hi, (x, y, z) => tx.put(x, y, z, m()));
    b.commit(tx);
    b.sync();
  }
  function setTool(t) {
    stopAll();
    tool = t;
    showBox("hover");
    showPatch(null);
    ball.visible = false;
    b.sync();
  }
  /** Esc: undo what is half done. Returns whether there was anything. */
  function stopAll() {
    const busy = drag || rising;
    drag?.stop?.();
    drag = rising = null;
    showBox("shape");
    tip("");
    return !!busy;
  }

  // ------------------------------------------------------------ input ----
  canvas.addEventListener("pointerdown", e => {
    if (!on) return;
    canvas.focus();
    if (drag || cam) return;
    mouse = e;
    canvas.setPointerCapture(e.pointerId);
    ease = null;
    if (e.button === 1 || e.button === 0 && e.altKey) {
      const h = aim(e);                       // turn around what is under the pointer
      if (h && !e.shiftKey) pivot.copy(camera.position).addScaledVector(b.forward(), V(...h.point).sub(camera.position).dot(b.forward()));
      cam = { kind: e.shiftKey ? "pan" : "orbit", dist: camera.position.distanceTo(pivot) };
      e.preventDefault();
      return;
    }
    if (e.button === 2) { cam = { kind: "look" }; return; }
    if (e.button !== 0) return;
    if (rising) { rise(e); finishShape(); return; }
    rayOf(e);
    drag = float ? dragFloat(e) : tool === "select" && dragHandle(e) || press[tool](e);
  });
  canvas.addEventListener("pointermove", e => {
    if (!on) return;
    mouse = e;
    if (cam) {
      const dx = e.movementX, dy = e.movementY, v = b.view;
      if (cam.kind === "pan") {
        const k = cam.dist * 2 * Math.tan(camera.fov * Math.PI / 360) / canvas.clientHeight, m = V(-dx * k, dy * k, 0).applyQuaternion(camera.quaternion);
        camera.position.add(m);
        pivot.add(m);
      } else {
        const k = cam.kind === "orbit" ? .006 : .0035;
        v.yaw -= dx * k;
        v.pitch = clampPitch(v.pitch - dy * k);
        if (cam.kind === "orbit") back(pivot, cam.dist);
      }
      return;
    }
    if (drag) drag.move?.(e);
    else if (rising) rise(e);
  });
  for (const ev of ["pointerup", "pointercancel"]) canvas.addEventListener(ev, () => {
    if (cam?.kind === "look") pivot.copy(camera.position).addScaledVector(b.forward(), 12);
    cam = null;
    keys.clear();
    const d = drag;
    drag = null;
    d?.up?.();
  });
  canvas.addEventListener("pointerleave", () => { if (!drag) mouse = null; });
  canvas.addEventListener("contextmenu", e => e.preventDefault());
  canvas.addEventListener("auxclick", e => e.preventDefault());
  canvas.addEventListener("wheel", e => {
    if (!on) return;
    e.preventDefault();
    ease = null;
    const n = Math.sign(e.deltaY);
    if (e.ctrlKey && tool !== "select") { b.opt.radius = Math.max(1, Math.min(16, b.opt.radius - n)); b.sync(); return; }
    const dist = camera.position.distanceTo(pivot), next = Math.max(1.5, Math.min(600, dist * (n > 0 ? 1.15 : 1 / 1.15)));
    back(pivot, next);
  }, { passive: false });

  const TOOLS = { q: "select", t: "place", c: "shape", l: "line", b: "brush", e: "pull", i: "pick" };
  /** A key in edit mode; returns whether it did something. */
  function key(e) {
    const k = e.key.toLowerCase(), c = e.ctrlKey || e.metaKey;
    if (cam?.kind === "look") { keys.add(e.code); return true; }
    if (c) {
      const f = { c: "copy", x: "cut", v: "paste", d: "duplicate", a: "all" }[k];
      if (!f) return false;
      actions[f]();
      return true;
    }
    const v = b.view;
    const views = { Numpad1: [0, 0], Numpad3: [Math.PI / 2, 0], Numpad7: [0, -1.5706], Numpad9: [0, 1.5706] };
    if (views[e.code]) { moveTo(pivot.clone(), camera.position.distanceTo(pivot), ...views[e.code]); return true; }
    if (e.code === "NumpadDecimal" || k === ".") { if (sel) frameBox(...sel); return true; }
    if (k === "home") { frameBox(...(world.bounds() || [[-6, 0, -6], [5, 3, 5]]), v.yaw, v.pitch); return true; }
    const arrow = { ArrowUp: [0, 1], ArrowDown: [0, -1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[e.key];
    if (arrow) {                              // along the axis nearest to that way on screen
      const q = Math.round(v.yaw / (Math.PI / 2)) * Math.PI / 2, s = Math.round(Math.sin(q)), o = Math.round(Math.cos(q));
      nudge([o * arrow[0] - s * arrow[1], 0, -s * arrow[0] - o * arrow[1]]);
      return true;
    }
    if (k === "pageup" || k === "pagedown") { nudge([0, k === "pageup" ? 1 : -1, 0]); return true; }
    if (k === "enter") { if (float) putDown(); else if (rising) finishShape(); return true; }
    if (k === "escape") { if (!stopAll() && !cancel()) actions.none(); return true; }
    if (k === "[" || k === "]") { b.opt.radius = Math.max(1, Math.min(16, b.opt.radius + (k === "]" ? 1 : -1))); b.sync(); return true; }
    const act = { g: "move", f: "fill", x: "delete", delete: "delete", backspace: "delete" }[k];
    if (act) { actions[act](); return true; }
    if (k === "r") { actions.turn({ quarter: e.shiftKey ? 3 : 1 }); return true; }
    if (k === "m") { actions.turn({ axis: Math.abs(Math.cos(v.yaw)) > .7 ? "x" : "z" }); return true; }
    if (TOOLS[k]) { if (float) putDown(); setTool(TOOLS[k]); return true; }
    return false;
  }
  window.addEventListener("keyup", e => keys.delete(e.code));
  window.addEventListener("blur", () => keys.clear());

  return {
    key, setTool, actions, putDown, cancel, stopAll, select, frameBox,
    tool: () => tool, sel: () => sel, float: () => float, rising: () => !!rising, busy: () => !!drag,
    /** Float cells [[x, y, z, id]] that came from elsewhere, to be put somewhere. */
    bring(cells, follow = true) {
      putDown();
      const [c, at] = centred(cells);
      lift(c, follow ? at : at, null, follow);
      if (!follow) frameBox(float.size[0].map((v, i) => v + at[i]), float.size[1].map((v, i) => v + at[i]));
    },
    enter() { on = true; pivot.copy(camera.position).addScaledVector(b.forward(), 10); },
    leave() { stopAll(); putDown(); on = false; mouse = null; cam = null; handles.visible = arrows.visible = ball.visible = false; showPatch(null); showBox("hover"); showBox("sel"); },
    frame(dt) {
      if (!on) return;
      if (ease) {
        ease.t = Math.min(1, ease.t + dt / .25);
        const k = 1 - (1 - ease.t) ** 3, [p0, d0, y0, x0] = ease.from, [p1, d1, y1, x1] = ease.to;
        pivot.lerpVectors(p0, p1, k);
        b.view.yaw = y0 + (y1 - y0) * k;
        b.view.pitch = x0 + (x1 - x0) * k;
        back(pivot, d0 + (d1 - d0) * k);
        if (ease.t === 1) ease = null;
      }
      if (cam?.kind === "look") {
        const held = k => keys.has(k) ? 1 : 0, f = b.forward(), side = V(Math.cos(b.view.yaw), 0, -Math.sin(b.view.yaw));
        const speed = (held("ShiftLeft") ? 45 : 16) * dt;
        camera.position.addScaledVector(f, (held("KeyW") - held("KeyS")) * speed).addScaledVector(side, (held("KeyD") - held("KeyA")) * speed);
        camera.position.y += (held("KeyE") + held("Space") - held("KeyQ")) * speed;
      }
      // what the pointer is on
      const free = mouse && !drag && !cam && !rising && !float, h = free ? aim(mouse) : null;
      if (float?.follow && mouse && !cam) { const q = aim(mouse); if (q) float.at = beside(q); }
      const cell = h && (tool === "select" || tool === "pick" ? (h.floor ? beside(h) : h.cell) : beside(h));
      const brushing = (tool === "brush" || tool === "line") && mouse && !cam;
      showBox("hover", free && cell && tool !== "pull" && tool !== "brush" ? cell : null, cell);
      const q = brushing ? h || aim(mouse) : null;
      ball.visible = !!q;
      if (q) { ball.position.set(...(q.floor ? beside(q) : q.cell).map(v => v + .5)); ball.scale.setScalar(b.opt.radius - .4); }
      if (!drag) showPatch(tool === "pull" && h && !h.floor ? patchOf(h) : null);
      else patch.visible = false;
      // the selection and its handles; what floats and its arrows
      showBox("sel", float ? float.size[0].map((v, i) => v + float.at[i]) : sel?.[0], float ? float.size[1].map((v, i) => v + float.at[i]) : sel?.[1]);
      handles.visible = !!sel && !float && tool === "select";
      if (handles.visible) for (const m of handles.children) {
        const { axis, end } = m.userData;
        m.position.set(...sel[0].map((v, i) => i === axis ? (end ? sel[1][i] + 1 : v) : (v + sel[1][i] + 1) / 2));
        m.scale.setScalar(camera.position.distanceTo(m.position) * .016);
      }
      arrows.visible = !!float && !float.follow;
      if (float) {
        float.world.group.position.set(...float.at);
        float.world.update(20);
        const [lo, hi] = float.size;
        arrows.position.set(...lo.map((v, i) => float.at[i] + (v + hi[i] + 1) / 2));
        arrows.scale.setScalar(camera.position.distanceTo(arrows.position) * .13);
      }
    },
  };
}
