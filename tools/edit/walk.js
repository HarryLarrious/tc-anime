// Walk mode: first person, with the game's movement, reach and hands.
import * as THREE from "three";
import { info, states, load, idOf } from "./voxels.js";
import { placed, whole, opened } from "./place.js";

const WIDE = .3, TALL = 1.8, EYE = 1.62, REACH = 5, TICK = .05;

/** b: what builder.js shares (see there). Returns {enter, leave, frame}. */
export function makeWalk(b) {
  const { world, camera, canvas } = b, $ = id => document.getElementById(id);
  let on = false, locked = false, skip = 0;
  const pos = new THREE.Vector3(), old = new THREE.Vector3(), vel = new THREE.Vector3();
  let flying = true, ground = false, sprint = false, sneak = 0, eye = EYE, spare = 0;
  const keys = new Set();
  let lastSpace = -1e9, lastW = -1e9, hand = 0, wait = 0;
  const outline = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)), new THREE.LineBasicMaterial({ color: 0x000000, transparent: true, opacity: .7 }));
  outline.visible = false;
  b.scene.add(outline);

  // ------------------------------------------------------------ moving ----
  /** The boxes that could be bumped into between two corners. */
  function walls(lo, hi) {
    const out = [];
    for (let x = Math.floor(lo[0]); x <= Math.floor(hi[0]); x++) for (let y = Math.floor(lo[1]) - 1; y <= Math.floor(hi[1]); y++) for (let z = Math.floor(lo[2]); z <= Math.floor(hi[2]); z++) {
      const id = world.get(x, y, z);
      if (id) for (const h of info[id].hit) out.push([x + h[0], y + h[1], z + h[2], x + h[3], y + h[4], z + h[5]]);
    }
    if (lo[1] < .01 && pos.y >= -.001) out.push([-1e4, -1, -1e4, 1e4, 0, 1e4]);      // the stage's floor
    return out;
  }
  const bodyAt = p => [p.x - WIDE, p.y, p.z - WIDE, p.x + WIDE, p.y + TALL, p.z + WIDE];
  const touch = (a, w) => a[0] < w[3] - 1e-6 && a[3] > w[0] + 1e-6 && a[1] < w[4] - 1e-6 && a[4] > w[1] + 1e-6 && a[2] < w[5] - 1e-6 && a[5] > w[2] + 1e-6;
  /** How far the body can go along one axis. */
  function slide(body, boxes, axis, d) {
    const u = (axis + 1) % 3, v = (axis + 2) % 3;
    for (const w of boxes) {
      if (body[u] >= w[u + 3] - 1e-6 || body[u + 3] <= w[u] + 1e-6 || body[v] >= w[v + 3] - 1e-6 || body[v + 3] <= w[v] + 1e-6) continue;
      if (d > 0 && body[axis + 3] <= w[axis] + 1e-6) d = Math.min(d, w[axis] - body[axis + 3]);
      if (d < 0 && body[axis] >= w[axis + 3] - 1e-6) d = Math.max(d, w[axis + 3] - body[axis]);
    }
    return d;
  }
  function go(from, d, boxes) {
    const body = bodyAt(from), got = [0, 0, 0];
    for (const a of [1, 0, 2]) {
      got[a] = slide(body, boxes, a, d[a]);
      body[a] += got[a]; body[a + 3] += got[a];
    }
    return got;
  }
  function move() {
    const d = [vel.x, vel.y, vel.z], body = bodyAt(pos);
    const lo = [0, 1, 2].map(i => Math.min(body[i], body[i] + d[i]) - .1), hi = [0, 1, 2].map(i => Math.max(body[i + 3], body[i + 3] + d[i]) + .1);
    hi[1] += .7; lo[1] -= .7;
    const boxes = walls(lo, hi);
    if (sneak && ground && !flying && d[1] <= 0) {           // don't walk off an edge
      const held = (x, z) => boxes.some(w => touch(bodyAt({ x: pos.x + x, y: pos.y - .6, z: pos.z + z }), w));
      for (let n = 0; n < 20 && d[0] && !held(d[0], 0); n++) d[0] = Math.abs(d[0]) < .05 ? 0 : d[0] - Math.sign(d[0]) * .05;
      for (let n = 0; n < 20 && d[2] && !held(0, d[2]); n++) d[2] = Math.abs(d[2]) < .05 ? 0 : d[2] - Math.sign(d[2]) * .05;
      if (d[0] && d[2] && !held(d[0], d[2])) d[0] = d[2] = 0;
    }
    let got = go(pos, d, boxes);
    const bumped = () => got[0] !== d[0] || got[2] !== d[2];
    const landed = got[1] !== d[1] && d[1] < 0;
    if (bumped() && (ground || landed)) {                    // step up slabs and stairs
      const up = go(pos, [0, .6, 0], boxes)[1], raised = { x: pos.x, y: pos.y + up, z: pos.z }, over = go(raised, [d[0], 0, d[2]], boxes);
      if (Math.hypot(over[0], over[2]) > Math.hypot(got[0], got[2]) + 1e-6) {
        const down = go({ x: raised.x + over[0], y: raised.y, z: raised.z + over[2] }, [0, -up, 0], boxes)[1];
        got = [over[0], up + down, over[2]];
      }
    }
    pos.x += got[0]; pos.y += got[1]; pos.z += got[2];
    ground = landed || (ground && got[1] > 0 && d[1] < 0);
    if (got[0] !== d[0]) vel.x = 0;
    if (got[2] !== d[2]) vel.z = 0;
    if (got[1] !== d[1]) vel.y = 0;
    if (bumped()) sprint = false;
  }

  function tick() {
    old.copy(pos);
    const held = k => keys.has(k) ? 1 : 0;
    let f = held("KeyW") - held("KeyS"), s = held("KeyD") - held("KeyA");
    const l = Math.hypot(f, s) || 1;
    f /= l; s /= l;
    sneak = held("ShiftLeft") || held("ShiftRight");
    if (b.app && held("ControlLeft") && f > 0) sprint = true;
    if (f <= 0 || sneak && !flying) sprint = false;
    const slip = ground && !flying ? .546 : .91;
    let a = flying ? (sprint ? .1 : .05) : ground ? (sprint ? .13 : .1) : (sprint ? .026 : .02);
    if (sneak && !flying) a *= .3;
    const sin = Math.sin(b.view.yaw), cos = Math.cos(b.view.yaw);
    vel.x += (-sin * f + cos * s) * a;
    vel.z += (-cos * f - sin * s) * a;
    if (flying) vel.y += (held("Space") - sneak) * .15;
    else if (held("Space") && ground) {
      vel.y = .42;
      if (sprint) { vel.x -= sin * .2; vel.z -= cos * .2; }
    }
    move();
    vel.x *= slip; vel.z *= slip;
    if (flying) { vel.y *= .6; if (ground && sneak) flying = false; }
    else vel.y = (vel.y - .08) * .98;
    if (pos.y < -70) { pos.y = 80; vel.y = 0; }
    eye += ((sneak && !flying ? 1.27 : EYE) - eye) * .5;
    if (hand && --wait <= 0) act(hand);
  }

  // ------------------------------------------------------------ building ----
  const aim = () => {
    const f = b.forward(), hit = world.ray(camera.position, f, REACH);
    if (hit) return hit;
    const t = -camera.position.y / f.y;                      // the floor, where nothing stands yet
    if (!(f.y < 0 && t <= REACH && camera.position.y >= 0)) return null;
    const p = camera.position.clone().addScaledVector(f, t);
    return { cell: [Math.floor(p.x), -1, Math.floor(p.z)], face: [0, 1, 0], point: [p.x, 0, p.z], id: 0, floor: true };
  };
  const at = (x, y, z) => states[world.get(x, y, z)];
  async function act(button) {
    wait = button === 3 ? 4 : 6;
    const hit = aim();
    if (!hit) return;
    if (button === 1) {
      if (hit.floor) return;
      const tx = b.begin();
      for (const c of whole(hit.cell, states[hit.id], b.blocks, at)) tx.put(...c, 0);
      return b.commit(tx);
    }
    const swung = !sneak && hit.id && opened(states[hit.id], b.blocks);
    if (swung) {
      if (hand && wait < 0) return;
      const cells = whole(hit.cell, states[hit.id], b.blocks, at), next = cells.map(c => opened(at(...c), b.blocks));
      const got = await load(next), tx = b.begin();
      cells.forEach((c, i) => tx.put(...c, got[i]));
      hand = 0;                                              // once a click
      return b.commit(tx);
    }
    const want = placed(b.held(), hit, b.forward(), b.blocks, at);
    if (!want.length) return;
    if (want.some(w => idOf(w[3]) === undefined)) await load(want.map(w => w[3]));
    const body = bodyAt(pos);
    const bad = want.some(([x, y, z, s]) => info[idOf(s)].hit.some(h => touch(body, [x + h[0], y + h[1], z + h[2], x + h[3], y + h[4], z + h[5]])));
    if (bad || want.some(([x, y, z], i) => i && world.get(x, y, z))) return;
    const tx = b.begin();
    for (const [x, y, z, s] of want) tx.put(x, y, z, idOf(s));
    b.commit(tx);
  }

  // ------------------------------------------------------------ input ----
  const lock = () => { try { Promise.resolve(canvas.requestPointerLock()).catch(() => {}); } catch { /* asked too soon after Esc */ } };
  document.addEventListener("pointerlockchange", () => {
    locked = document.pointerLockElement === canvas;
    skip = 2;                                                // the first moves count from where the mouse was
    keys.clear();
    hand = 0;
    $("paused").hidden = !on || locked || b.paletteOpen();
  });
  document.addEventListener("mousemove", e => {
    if (!locked || !on) return;
    if (skip) { skip--; return; }
    b.view.yaw -= e.movementX * .0025;
    b.view.pitch = Math.max(-1.5706, Math.min(1.5706, b.view.pitch - e.movementY * .0025));
  });
  canvas.addEventListener("mousedown", e => {
    if (!on) return;
    e.preventDefault();
    if (!locked) return lock();
    if (e.button === 1) { const h = aim(); if (h?.id) b.setHeld(states[h.id]); return; }
    hand = e.button === 0 ? 1 : 3;
    act(hand);
  });
  window.addEventListener("mouseup", () => { hand = 0; });
  $("paused").onclick = lock;
  window.addEventListener("keydown", e => {
    if (!on || !locked) return;
    if (!e.ctrlKey || b.app) keys.add(e.code);
    if (["Space", "Tab", "Slash", "Quote"].includes(e.code)) e.preventDefault();
    if (e.repeat) return;
    const now = performance.now();
    if (e.code === "Space") {
      if (now - lastSpace < 300) { flying = !flying; vel.y = 0; lastSpace = -1e9; } else lastSpace = now;
    } else if (e.code === "KeyW") {
      if (now - lastW < 300) sprint = true;
      lastW = now;
    }
  });
  window.addEventListener("keyup", e => keys.delete(e.code));
  window.addEventListener("blur", () => { keys.clear(); hand = 0; });

  return {
    lock,
    locked: () => locked,
    enter() {
      on = true;
      pos.copy(camera.position); pos.y -= EYE;
      if (pos.y < 0) pos.y = 0;
      // not inside a wall
      for (let n = 0; n < 400 && walls([pos.x - WIDE, pos.y, pos.z - WIDE], [pos.x + WIDE, pos.y + TALL, pos.z + WIDE]).some(w => touch(bodyAt(pos), w)); n++) pos.y = Math.floor(pos.y) + 1;
      old.copy(pos);
      vel.set(0, 0, 0);
      flying = true;
      spare = 0;
      $("paused").hidden = false;
      lock();
    },
    leave() {
      on = false;
      hand = 0;
      keys.clear();
      outline.visible = false;
      $("paused").hidden = true;
      if (locked) document.exitPointerLock();
    },
    frame(dt) {
      if (!on) return;
      if (locked) for (spare += dt; spare >= TICK; spare -= TICK) tick();
      const k = Math.min(1, spare / TICK);
      camera.position.lerpVectors(old, pos, k);
      camera.position.y += eye;
      const hit = aim();
      outline.visible = !!hit?.id;
      if (hit?.id) {
        const o = info[hit.id].box;
        outline.scale.set(o[3] - o[0] + .004, o[4] - o[1] + .004, o[5] - o[2] + .004);
        outline.position.set(hit.cell[0] + (o[0] + o[3]) / 2, hit.cell[1] + (o[1] + o[4]) / 2, hit.cell[2] + (o[2] + o[5]) / 2);
      }
      $("walkInfo").textContent = `${[pos.x, pos.y, pos.z].map(v => Math.floor(v)).join(" ")} · ${flying ? "flying" : sprint ? "sprinting" : "walking"}`;
    },
  };
}
