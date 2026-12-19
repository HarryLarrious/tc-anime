// The dungeon quest rig, shared by the animation editor and the scene creator:
// its parts, how a track is sampled (the same as anime.py), and the model.
import * as THREE from "three";

// Feet at the origin, face towards -z, right side +x, y up, 1 unit = 1 block.
// Joints follow R6: the torso (joint at its centre) carries the head (neck),
// arms (shoulders) and legs (hips). Rest positions are relative to the torso
// joint; `centre` is the box's centre from its joint, `skin` its place on the
// skin (inner layer, outer layer).
export const PARTS = [
  { id: "head",     name: "Head" },
  { id: "torso",    name: "Torso" },
  { id: "rightArm", name: "Right Arm" },
  { id: "leftArm",  name: "Left Arm" },
  { id: "rightLeg", name: "Right Leg" },
  { id: "leftLeg",  name: "Left Leg" },
];
export const DEF = {
  torso:    { rest: [0, 1.125, 0],       size: [8, 12, 4], centre: [0, 0, 0],      skin: [16, 16, 16, 32] },
  head:     { rest: [0, 0.375, 0],       size: [8, 8, 8],  centre: [0, 0.25, 0],   skin: [0, 0, 32, 0] },
  rightArm: { rest: [0.375, 0.375, 0],   size: [4, 12, 4], centre: [0, -0.375, 0], skin: [40, 16, 40, 32] },
  leftArm:  { rest: [-0.375, 0.375, 0],  size: [4, 12, 4], centre: [0, -0.375, 0], skin: [32, 48, 48, 48] },
  rightLeg: { rest: [0.125, -0.375, 0],  size: [4, 12, 4], centre: [0, -0.375, 0], skin: [0, 16, 0, 32] },
  leftLeg:  { rest: [-0.125, -0.375, 0], size: [4, 12, 4], centre: [0, -0.375, 0], skin: [16, 48, 0, 48] },
};
export const D2R = Math.PI / 180;

// -------------------------------------------------------------- easing ----
export const EASE = {
  Linear: t => t,
  Constant: t => t >= 1 ? 1 : 0,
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
/** How far from key (or shot) `a` to the next one, for the fraction `u` of the time. */
export function ease(a, u) {
  const f = EASE[a.ease] || EASE.Linear;
  if (f === EASE.Linear || f === EASE.Constant || a.dir === "In") return f(u);
  if (a.dir === "Out") return 1 - f(1 - u);
  return u < 0.5 ? f(u * 2) / 2 : 1 - f((1 - u) * 2) / 2;
}
/** Fill an easing <select>. */
export function fillEases(sel) {
  for (const k of Object.keys(EASE)) sel.add(new Option(k === "Constant" ? "Constant (cut)" : k, k));
}

/** The pose of one track at tick t: {pos, rot}, eased between its keys. */
export function sample(keys, t) {
  const zero = [0, 0, 0];
  if (!keys || !keys.length) return { pos: [...zero], rot: [...zero] };
  const at = k => ({ pos: [...(k.pos || zero)], rot: [...(k.rot || zero)] });
  if (t <= keys[0].t) return at(keys[0]);
  if (t >= keys[keys.length - 1].t) return at(keys[keys.length - 1]);
  let i = 0;
  while (keys[i + 1].t <= t) i++;
  const a = keys[i], b = keys[i + 1];
  const u = ease(a, (t - a.t) / (b.t - a.t));
  const mix = (x, y) => x.map((v, n) => v + (y[n] - v) * u);
  return {
    pos: mix(a.pos || b.pos || zero, b.pos || a.pos || zero),
    rot: mix(a.rot || b.rot || zero, b.rot || a.rot || zero),
  };
}

// --------------------------------------------------------------- model ----
/** A box of w x h x d pixels with the skin's box layout at (u, v). */
function skinBox(w, h, d, u, v, inflate) {
  const px = 1 / 16;
  const geo = new THREE.BoxGeometry((w + inflate * 2) * px, (h + inflate * 2) * px, (d + inflate * 2) * px);
  const pos = geo.attributes.position, nor = geo.attributes.normal, uv = geo.attributes.uv;
  const W = (w + inflate * 2) * px, H = (h + inflate * 2) * px, D = (d + inflate * 2) * px;
  for (let i = 0; i < pos.count; i++) {
    const a = pos.getX(i) / W + 0.5, b = pos.getY(i) / H + 0.5, c = pos.getZ(i) / D + 0.5;
    const nx = nor.getX(i), ny = nor.getY(i), nz = nor.getZ(i);
    let ru, rv, rw, rh, s, t;
    if (nz < -0.5) { ru = u + d; rv = v + d; rw = w; rh = h; s = 1 - a; t = 1 - b; }          // front (-z)
    else if (nz > 0.5) { ru = u + 2 * d + w; rv = v + d; rw = w; rh = h; s = a; t = 1 - b; }   // back
    else if (nx > 0.5) { ru = u; rv = v + d; rw = d; rh = h; s = 1 - c; t = 1 - b; }           // right side (+x)
    else if (nx < -0.5) { ru = u + d + w; rv = v + d; rw = d; rh = h; s = c; t = 1 - b; }      // left side
    else if (ny > 0.5) { ru = u + d; rv = v; rw = w; rh = d; s = 1 - a; t = 1 - c; }           // top
    else { ru = u + d + w; rv = v; rw = w; rh = d; s = 1 - a; t = c; }                          // bottom
    uv.setXY(i, (ru + s * rw) / 64, 1 - (rv + t * rh) / 64);
  }
  return geo;
}

/** A 64x64 canvas texture with a plain skin on it. */
export function makeSkin() {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 64;
  const tex = new THREE.CanvasTexture(canvas);
  tex.magFilter = tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  const g = canvas.getContext("2d");
  const box = (u, v, w, h, d, col) => {
    g.fillStyle = col;
    g.fillRect(u + d, v, w * 2, d);
    g.fillRect(u, v + d, 2 * d + 2 * w, h);
  };
  box(0, 0, 8, 8, 8, "#c99a74");
  g.fillStyle = "#5b3a26"; g.fillRect(8, 0, 8, 8); g.fillRect(0, 8, 32, 2); g.fillRect(24, 8, 8, 8);
  g.fillStyle = "#2b2b33"; g.fillRect(10, 12, 1, 1); g.fillRect(13, 12, 1, 1);
  g.fillStyle = "#8a5a44"; g.fillRect(10, 14, 4, 1);
  box(16, 16, 8, 12, 4, "#3f7fae");
  box(40, 16, 4, 12, 4, "#5a9bc9");
  box(32, 48, 4, 12, 4, "#4d8bb7");
  box(0, 16, 4, 12, 4, "#3b4a6b");
  box(16, 48, 4, 12, 4, "#33415f");
  return tex;
}
/** Draw a skin image onto a skin texture. */
export function drawSkin(tex, img) {
  const g = tex.image.getContext("2d");
  g.clearRect(0, 0, 64, 64);
  g.imageSmoothingEnabled = false;
  g.drawImage(img, 0, 0);
  tex.needsUpdate = true;
}

/** A rig wearing `skin`: {group, joints, meshes}; every mesh knows its part. */
export function makeRig(skin) {
  const group = new THREE.Group(), joints = {}, meshes = [];
  for (const p of PARTS) {
    const d = DEF[p.id], j = new THREE.Group();
    const inner = new THREE.MeshStandardMaterial({ map: skin, roughness: 0.9 });
    const outer = new THREE.MeshStandardMaterial({ map: skin, roughness: 0.9, alphaTest: 0.5, side: THREE.DoubleSide });
    for (const [mat, u, v, grow] of [[inner, d.skin[0], d.skin[1], 0], [outer, d.skin[2], d.skin[3], p.id === "head" ? 0.5 : 0.25]]) {
      const m = new THREE.Mesh(skinBox(...d.size, u, v, grow), mat);
      m.position.fromArray(d.centre);
      m.userData.part = p.id;
      j.add(m);
      meshes.push(m);
    }
    joints[p.id] = j;
  }
  group.add(joints.torso);
  for (const p of PARTS) if (p.id !== "torso") joints.torso.add(joints[p.id]);
  poseRig(joints, {}, 0);
  return { group, joints, meshes };
}

/** Put a rig's joints in the pose of tick t. */
export function poseRig(joints, tracks, t) {
  for (const p of PARTS) {
    const s = sample(tracks[p.id], t), r = DEF[p.id].rest;
    joints[p.id].rotation.set(s.rot[0] * D2R, s.rot[1] * D2R, s.rot[2] * D2R, "XYZ");
    joints[p.id].position.set(r[0] + s.pos[0], r[1] + s.pos[1], r[2] + s.pos[2]);
  }
}

/** Free a rig's meshes. */
export function disposeRig(r) {
  for (const m of r.meshes) { m.geometry.dispose(); m.material.dispose(); }
}

/** Keep a renderer and its camera the size of the element they are in. */
export function fitView(view, renderer, camera) {
  const fit = () => {
    const w = Math.max(1, view.clientWidth), h = Math.max(1, view.clientHeight);
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };
  new ResizeObserver(fit).observe(view);
  fit();
}

/** Size a canvas to its box on this screen; returns its 2d context in CSS pixels. */
export function fitCanvas(canvas, box) {
  const w = box.clientWidth, h = box.clientHeight, r = devicePixelRatio;
  if (canvas.width !== Math.round(w * r) || canvas.height !== Math.round(h * r)) {
    canvas.width = Math.round(w * r);
    canvas.height = Math.round(h * r);
    canvas.style.width = w + "px";
    canvas.style.height = h + "px";
  }
  const c = canvas.getContext("2d");
  c.setTransform(r, 0, 0, r, 0, 0);
  return c;
}
