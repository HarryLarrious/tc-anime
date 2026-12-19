// A world of blocks, drawn with the game's own models and textures.
//
// Blocks are numbers: 0 is empty, others index `states` ("oak_stairs|half=top").
// Cells are limited to LO..HI, so a scene always fits a tc-builder build.
import * as THREE from "three";
import { api } from "./bar.js";

export const LO = [-160, -64, -160], HI = [159, 255, 159];
export const inside = (x, y, z) => x >= LO[0] && x <= HI[0] && y >= LO[1] && y <= HI[1] && z >= LO[2] && z <= HI[2];
/** A cell as one number, and back. */
export const keyOf = (x, y, z) => ((x + 512) * 1024 + y + 512) * 1024 + z + 512;
export const cellOf = k => [Math.floor(k / 1048576) - 512, (Math.floor(k / 1024) & 1023) - 512, (k & 1023) - 512];
export const DIRS = { west: [-1, 0, 0], east: [1, 0, 0], down: [0, -1, 0], up: [0, 1, 0], north: [0, 0, -1], south: [0, 0, 1] };
export const nameOf = s => s.split("|")[0];

// ---------------------------------------------------------------- blocks ----
/** states[id] is a block's state, info[id] its model (see tools/blocks.py). */
export const states = [""], info = [null];
const ids = new Map([["", 0]]);
const SIZE = 16, LAYERS = 2048;
let layers = 0;
const texture = new THREE.DataArrayTexture(new Uint8Array(SIZE * SIZE * 4 * LAYERS), SIZE, SIZE, LAYERS);
texture.magFilter = THREE.NearestFilter;
texture.minFilter = THREE.NearestMipmapLinearFilter;
texture.generateMipmaps = true;
export const bytes = b64 => Uint8Array.from(atob(b64), c => c.charCodeAt(0));

/** Learn the block states not known yet. */
async function learn(list) {
  const want = [...new Set(list)].filter(s => !ids.has(s));
  if (!want.length) return;
  const r = await api("/api/blocks", { op: "models", states: want, layers });
  if (r.layers < layers) throw new Error("the block data was restarted: save, then reload the page");
  if (r.pixels) {
    const px = bytes(r.pixels);
    texture.image.data.set(px.subarray(0, (LAYERS - layers) * SIZE * SIZE * 4), layers * SIZE * SIZE * 4);
    texture.needsUpdate = true;
  }
  layers = r.layers;
  for (const s of want) {
    const d = r.states[s];
    if (!ids.has(d.s)) {
      ids.set(d.s, states.length);
      states.push(d.s);
      info.push(d);
    }
    ids.set(s, ids.get(d.s));
  }
}
let learning = Promise.resolve();
/** Get states ready to use: resolves to their ids, in order. */
export async function load(list) {
  const turn = learning.then(() => learn(list));
  learning = turn.catch(() => {});            // one request at a time: textures are numbered in order
  await turn;
  return list.map(s => ids.get(s));
}
/** The id of a loaded state. */
export const idOf = s => ids.get(s);

/** ids -> the ids of the same blocks turned (quarter: clockwise from above) or
    mirrored (axis), as a function. */
const turned = new Map();
export async function turner(list, how) {
  const tag = how.axis || "q" + how.quarter;
  if (!turned.has(tag)) turned.set(tag, new Map([[0, 0]]));
  const map = turned.get(tag), want = [...new Set(list)].filter(i => !map.has(i));
  if (want.length) {
    const r = (await api("/api/blocks", { op: "turn", ...how, states: want.map(i => states[i]) })).states;
    const got = await load(want.map(i => r[states[i]]));
    want.forEach((i, n) => map.set(i, got[n]));
  }
  return i => map.get(i);
}

// ---------------------------------------------------------------- drawing ----
const shader = glass => new THREE.RawShaderMaterial({
  glslVersion: THREE.GLSL3,
  uniforms: { map: { value: texture }, fade: { value: 1 } },
  vertexShader: `
    precision highp float;
    uniform mat4 modelViewMatrix, projectionMatrix;
    in vec3 position, tex, color;
    out vec3 vTex, vColor;
    void main() { vTex = tex; vColor = color; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`,
  fragmentShader: `
    precision highp float; precision highp sampler2DArray;
    uniform sampler2DArray map; uniform float fade;
    in vec3 vTex, vColor; out vec4 o;
    void main() {
      vec4 c = texture(map, vec3(vTex.xy, floor(vTex.z + .5)));
      ${glass ? "if (c.a < .02) discard;" : "if (c.a < .4) discard; c.a = 1.;"}
      o = vec4(c.rgb * vColor, c.a * fade);
    }`,
  transparent: glass, depthWrite: !glass, side: THREE.DoubleSide,
});

const shadeOf = n => n[1] > .5 ? 1 : n[1] < -.5 ? .58 : Math.abs(n[2]) > Math.abs(n[0]) ? .84 : .7;
const AO = [.55, .72, .87, 1];

/** Collects quads into geometries. */
class Mesher {
  constructor() { this.parts = [0, 1].map(() => ({ pos: [], tex: [], col: [], idx: [] })); }
  /** A block at x, y, z; at(dx, dy, dz) is the id of the block beside it. */
  add(id, x, y, z, at) {
    for (const [v, uv, layer, cull, tint, n, shaded, glass] of info[id].q) {
      const d = cull && DIRS[cull];
      if (d) {
        const o = at(d[0], d[1], d[2]);
        if (o && (info[o].opaque || o === id && info[id].full || info[o].fluid && info[id].fluid)) continue;
      }
      const p = this.parts[glass ? 1 : 0], base = p.pos.length / 3, light = shaded ? shadeOf(n) : 1, ao = [1, 1, 1, 1];
      for (let i = 0; i < 4; i++) {
        const a = v[i * 3], b = v[i * 3 + 1], c = v[i * 3 + 2];
        if (d && shaded) {                    // corners darken where blocks meet
          const s = [a > .5 ? 1 : -1, b > .5 ? 1 : -1, c > .5 ? 1 : -1], k = d[0] ? 0 : d[1] ? 1 : 2, u = (k + 1) % 3, w = (k + 2) % 3;
          const solid = (su, sw) => { const q = [...d]; q[u] += su; q[w] += sw; const o = at(q[0], q[1], q[2]); return o && info[o].opaque ? 1 : 0; };
          const s1 = solid(s[u], 0), s2 = solid(0, s[w]);
          ao[i] = AO[s1 && s2 ? 0 : 3 - s1 - s2 - solid(s[u], s[w])];
        }
        const l = light * ao[i];
        p.pos.push(x + a, y + b, z + c);
        p.tex.push(uv[i * 2] / 16, uv[i * 2 + 1] / 16, layer);
        p.col.push(l * (tint ? tint[0] : 1), l * (tint ? tint[1] : 1), l * (tint ? tint[2] : 1));
      }
      if (ao[0] + ao[2] >= ao[1] + ao[3]) p.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
      else p.idx.push(base + 1, base + 2, base + 3, base + 1, base + 3, base);
    }
  }
  /** The meshes: solid blocks, then glass and water. */
  meshes(materials) {
    return this.parts.flatMap((p, i) => {
      if (!p.idx.length) return [];
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(p.pos, 3));
      g.setAttribute("tex", new THREE.Float32BufferAttribute(p.tex, 3));
      g.setAttribute("color", new THREE.Uint8BufferAttribute(p.col.map(c => Math.min(255, Math.round(c * 255))), 3, true));
      g.setIndex(p.idx);
      const m = new THREE.Mesh(g, materials[i]);
      m.renderOrder = i;
      return [m];
    });
  }
}

/** Draw one block's picture into a canvas (the hotbar, the block list). */
let studio = null;
export function icon(canvas, id) {
  if (!studio) {
    const r = new THREE.WebGLRenderer({ alpha: true, antialias: true });
    r.setSize(64, 64);
    const cam = new THREE.OrthographicCamera(-.82, .82, .82, -.82, .1, 20);
    cam.position.set(5, 4.1, 5).add(new THREE.Vector3(.5, .5, .5));
    cam.lookAt(.5, .5, .5);
    studio = { r, cam, scene: new THREE.Scene(), mats: [shader(false), shader(true)] };
  }
  const { r, cam, scene, mats } = studio, m = new Mesher();
  if (id) m.add(id, 0, 0, 0, () => 0);
  const meshes = m.meshes(mats);
  scene.add(...meshes);
  r.render(scene, cam);
  canvas.width = canvas.height = 64;
  canvas.getContext("2d").drawImage(r.domElement, 0, 0, 64, 64);
  for (const o of meshes) { scene.remove(o); o.geometry.dispose(); }
}

// ---------------------------------------------------------------- world ----
const CHUNK = 16;
export class World {
  constructor() {
    this.group = new THREE.Group();
    this.materials = [shader(false), shader(true)];
    this.chunks = new Map();                // chunk key -> {a: ids, meshes, count}
    this.dirty = new Set();
    this.top = Infinity;                    // cells from this height up are hidden
    this.count = 0;
  }
  ckey(x, y, z) { return keyOf(x >> 4, y >> 4, z >> 4); }
  get(x, y, z) {
    const c = this.chunks.get(this.ckey(x, y, z));
    return c ? c.a[(x & 15) << 8 | (y & 15) << 4 | z & 15] : 0;
  }
  /** What is seen at a cell: as get, without what is hidden. */
  seen(x, y, z) { return y >= this.top ? 0 : this.get(x, y, z); }
  set(x, y, z, id) {
    if (!inside(x, y, z)) return false;
    const k = this.ckey(x, y, z);
    let c = this.chunks.get(k);
    if (!c) {
      if (!id) return false;
      this.chunks.set(k, c = { a: new Uint16Array(4096), meshes: [], count: 0 });
    }
    const i = (x & 15) << 8 | (y & 15) << 4 | z & 15, old = c.a[i];
    if (old === id) return false;
    c.a[i] = id;
    const more = (id ? 1 : 0) - (old ? 1 : 0);
    c.count += more;
    this.count += more;
    // this chunk, and the ones that touch the cell
    const at = v => (v & 15) === 0 ? [0, -1] : (v & 15) === 15 ? [0, 1] : [0];
    for (const dx of at(x)) for (const dy of at(y)) for (const dz of at(z)) this.dirty.add(keyOf((x >> 4) + dx, (y >> 4) + dy, (z >> 4) + dz));
    return true;
  }
  clear() {
    for (const c of this.chunks.values()) this.drop(c);
    this.chunks.clear();
    this.dirty.clear();
    this.count = 0;
  }
  drop(c) { for (const m of c.meshes) { this.group.remove(m); m.geometry.dispose(); } c.meshes = []; }
  /** Hide everything from height y up. */
  cut(y) {
    this.top = y;
    for (const k of this.chunks.keys()) this.dirty.add(k);
  }
  /** Redraw changed chunks, for at most `ms` (the rest waits for the next frame). */
  update(ms = 12) {
    const end = performance.now() + ms;
    for (const k of this.dirty) {
      this.dirty.delete(k);
      const c = this.chunks.get(k);
      if (!c) continue;
      this.drop(c);
      if (!c.count) { this.chunks.delete(k); continue; }
      const [cx, cy, cz] = cellOf(k).map(v => v * CHUNK), m = new Mesher();
      let i = 0;
      for (let x = cx; x < cx + 16; x++) for (let y = cy; y < cy + 16; y++) for (let z = cz; z < cz + 16; z++) {
        const id = c.a[i++];
        if (id && y < this.top) m.add(id, x, y, z, (a, b, d) => this.seen(x + a, y + b, z + d));
      }
      c.meshes = m.meshes(this.materials);
      if (c.meshes.length) this.group.add(...c.meshes);
      if (performance.now() > end) break;
    }
  }
  /** Every block: f(x, y, z, id). */
  each(f) {
    for (const [k, c] of this.chunks) {
      const [cx, cy, cz] = cellOf(k).map(v => v * CHUNK);
      for (let i = 0; i < 4096; i++) if (c.a[i]) f(cx + (i >> 8), cy + (i >> 4 & 15), cz + (i & 15), c.a[i]);
    }
  }
  /** The corners of everything, [lo, hi] (inclusive), or null. */
  bounds() {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    this.each((x, y, z) => { [x, y, z].forEach((v, i) => { lo[i] = Math.min(lo[i], v); hi[i] = Math.max(hi[i], v); }); });
    return this.count ? [lo, hi] : null;
  }
  /** All blocks as a volume for the server (see tools/blocks.py). */
  volume() {
    const [lo, hi] = this.bounds(), size = hi.map((v, i) => v - lo[i] + 1), a = new Uint16Array(size[0] * size[1] * size[2]);
    const names = [""], local = new Map();
    this.each((x, y, z, id) => {
      if (!local.has(id)) { local.set(id, names.length); names.push(states[id]); }
      a[((x - lo[0]) * size[1] + y - lo[1]) * size[2] + z - lo[2]] = local.get(id);
    });
    const b = new Uint8Array(a.buffer);
    let s = "";
    for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode(...b.subarray(i, i + 32768));
    return { names, lo, size, a: btoa(s) };
  }
  /** The first block a ray meets: {cell, id, face: [dx, dy, dz], point, dist}.
      `at` says what is in a cell (default: what is seen). */
  ray(from, dir, far = 400, at = (x, y, z) => this.seen(x, y, z)) {
    const o = [from.x, from.y, from.z], d = [dir.x, dir.y, dir.z], c = o.map(Math.floor);
    const step = d.map(Math.sign), next = d.map((v, i) => v ? ((v > 0 ? c[i] + 1 : c[i]) - o[i]) / v : Infinity), each = d.map(v => v ? Math.abs(1 / v) : Infinity);
    for (let t = 0; t <= far;) {
      const id = at(c[0], c[1], c[2]);
      if (id && !info[id].fluid) {
        const hit = rayBox(o, d, info[id].box, c);
        if (hit && hit.t <= far) return { cell: [...c], id, face: hit.face, dist: hit.t, point: o.map((v, i) => v + d[i] * hit.t) };
      }
      const k = next[0] < next[1] ? next[0] < next[2] ? 0 : 2 : next[1] < next[2] ? 1 : 2;
      t = next[k];
      next[k] += each[k];
      c[k] += step[k];
    }
    return null;
  }
}

/** Where a ray enters a box (in cell c), from outside. */
function rayBox(o, d, box, c) {
  let t0 = -Infinity, t1 = Infinity, face = [0, 1, 0];
  for (let i = 0; i < 3; i++) {
    const a = c[i] + box[i], b = c[i] + box[i + 3];
    if (!d[i]) { if (o[i] < a || o[i] > b) return null; continue; }
    const n = ((d[i] > 0 ? a : b) - o[i]) / d[i], f = ((d[i] > 0 ? b : a) - o[i]) / d[i];
    if (n > t0) { t0 = n; face = [0, 0, 0]; face[i] = -Math.sign(d[i]); }
    t1 = Math.min(t1, f);
  }
  return t0 <= t1 && t0 >= 0 ? { t: t0, face } : null;
}

/** Put a volume's blocks in a world (moved by `by`). Cells out of bounds are
    left out; returns how many. */
export async function fill(world, v, by = [0, 0, 0]) {
  const map = await load(v.names), b = bytes(v.a), a = new Uint16Array(b.buffer), [sx, sy, sz] = v.size;
  let i = 0, out = 0;
  for (let x = 0; x < sx; x++) for (let y = 0; y < sy; y++) for (let z = 0; z < sz; z++) {
    const id = map[a[i++]], at = [x + v.lo[0] + by[0], y + v.lo[1] + by[1], z + v.lo[2] + by[2]];
    if (id && !inside(...at)) out++;
    else if (id) world.set(...at, id);
  }
  return out;
}
