// Which way a block goes when it is placed by hand, as in the game.
import { DIRS, nameOf } from "./voxels.js";

const OPP = { north: "south", south: "north", east: "west", west: "east", up: "down", down: "up" };
const CW = { north: "east", east: "south", south: "west", west: "north" };
const dirOf = v => Object.keys(DIRS).find(d => DIRS[d].every((n, i) => n === v[i]));
/** The side of the compass a direction points to most. */
export const compass = f => Math.abs(f.x) > Math.abs(f.z) ? (f.x > 0 ? "east" : "west") : f.z > 0 ? "south" : "north";

export function parse(state) {
  const [name, rest] = state.split("|");
  return { name, props: Object.fromEntries((rest || "").split(",").filter(Boolean).map(kv => kv.split("="))) };
}
/** A state's name, without the properties that have their default value. */
export function write(name, props, block) {
  const keep = Object.entries(props).filter(([k, v]) => block.p[k]?.includes(v) && block.d[k] !== v).sort(([a], [b]) => a < b ? -1 : 1);
  return name + (keep.length ? "|" + keep.map(kv => kv.join("=")).join(",") : "");
}

const WALL = [[/^(redstone_|soul_|copper_|)torch$/, m => `${m[1]}wall_torch`], [/^(.*)_hanging_sign$/, m => `${m[1]}_wall_hanging_sign`],
  [/^(.*)_sign$/, m => `${m[1]}_wall_sign`], [/^(.*)_banner$/, m => `${m[1]}_wall_banner`], [/^(.*)_(head|skull)$/, m => `${m[1]}_wall_${m[2]}`],
  [/^(.*coral)_fan$/, m => `${m[1]}_wall_fan`]];
/** The form of a block that hangs on a wall ("" if it has none). */
function wallForm(name, blocks) {
  for (const [re, to] of WALL) {
    const m = name.match(re);
    if (m && blocks.has(to(m))) return to(m);
  }
  return "";
}
export const isWallForm = name => /(^|_)wall_(torch|sign|hanging_sign|banner|head|skull|fan)$/.test(name);

// blocks that face the way the player looks; the others face the player
const LOOKS = /_(stairs|door|bed|fence_gate)$|^(observer|repeater|comparator|campfire|soul_campfire|bell)$/;
const ONFACE = /^(ladder|.*wall_.*|.*amethyst_(bud|cluster)|end_rod|.*lightning_rod|.*shulker_box|tripwire_hook|cocoa|hopper)$/;

/** Where and how `state` goes when placed against a block.
    hit: {cell, face, point}, forward: where the player looks, at: cell -> state.
    Returns [[x, y, z, state], ...], or [] where it can't go. */
export function placed(state, hit, forward, blocks, at) {
  let { name, props } = parse(state);
  let block = blocks.get(name);
  if (!block) return [];
  const face = dirOf(hit.face), side = face !== "up" && face !== "down", look = compass(forward);
  const there = parse(at(...hit.cell) || ""), upper = hit.point[1] - hit.cell[1] > .5;
  // a slab on its other half makes a double one
  if (name.endsWith("_slab") && there.name === name) {
    const type = there.props.type || "bottom";
    if (type === "bottom" && face === "up" || type === "top" && face === "down") return [[...hit.cell, write(name, { ...there.props, type: "double" }, block)]];
  }
  // grass and the like is replaced, anything else is built against
  const soft = /^(short_grass|fern|dead_bush|short_dry_grass|tall_dry_grass|snow|vine|water|lava|fire)$/.test(there.name) && there.name !== name;
  const p = soft ? [...hit.cell] : hit.cell.map((v, i) => v + hit.face[i]);
  if (side && !soft) {
    const wall = wallForm(name, blocks);
    if (wall) { name = wall; block = blocks.get(name); props = {}; }
  }
  const has = k => k in block.p, set = (k, v) => { if (block.p[k]?.includes(v)) props[k] = v; };
  const high = face === "down" || side && upper;
  if (has("axis")) set("axis", side ? (face === "east" || face === "west" ? "x" : "z") : "y");
  if (has("facing")) {
    const any = block.p.facing.includes("up");
    if (has("face")) {                        // buttons and levers
      set("face", side ? "wall" : face === "up" ? "floor" : "ceiling");
      set("facing", side ? face : look);
    } else if (ONFACE.test(name)) {
      if (name === "hopper") set("facing", side ? OPP[face] : "down");
      else if (any || side) set("facing", face);
    } else if (name.endsWith("_trapdoor")) set("facing", side ? face : OPP[look]);
    else if (name.endsWith("anvil")) set("facing", CW[look]);
    else {
      const steep = any && Math.abs(forward.y) > .707 ? (forward.y > 0 ? "up" : "down") : look;
      set("facing", LOOKS.test(name) ? steep : OPP[steep]);
    }
  }
  if (has("rotation")) {
    const yaw = Math.atan2(-forward.x, forward.z) * 180 / Math.PI + (/(head|skull)$/.test(name) ? 0 : 180);
    set("rotation", String(((Math.round(yaw / 22.5) % 16) + 16) % 16));
  }
  if (name.endsWith("_slab")) set("type", high ? "top" : "bottom");
  if (/_(stairs|trapdoor)$/.test(name)) set("half", high ? "top" : "bottom");
  if (has("hanging") && name.endsWith("lantern")) set("hanging", String(face === "down"));
  if (name.endsWith("_leaves")) set("persistent", "true");
  if (/^(vine|glow_lichen|sculk_vein|resin_clump)$/.test(name)) { for (const d of Object.keys(DIRS)) if (has(d)) props[d] = String(d === OPP[face]); }
  if (/rail$/.test(name)) set("shape", look === "east" || look === "west" ? "east_west" : "north_south");
  const out = [[...p, write(name, props, block)]];
  // doors, beds and tall plants are two blocks
  if (block.p.half?.includes("upper")) {
    if (at(p[0], p[1] + 1, p[2])) return [];
    out[0][3] = write(name, { ...props, half: "lower" }, block);
    out.push([p[0], p[1] + 1, p[2], write(name, { ...props, half: "upper" }, block)]);
  } else if (block.p.part?.includes("foot")) {
    const d = DIRS[props.facing || block.d.facing], q = p.map((v, i) => v + d[i]);
    if (at(...q)) return [];
    out[0][3] = write(name, { ...props, part: "foot" }, block);
    out.push([...q, write(name, { ...props, part: "head" }, block)]);
  }
  return out;
}

/** The cells a block takes up with its other half (a door, a bed, a tall plant). */
export function whole(cell, state, blocks, at) {
  const { name, props } = parse(state), block = blocks.get(name), out = [cell];
  if (!block) return out;
  const p = { ...block.d, ...props };
  const other = block.p.half?.includes("upper") ? [0, p.half === "lower" ? 1 : -1, 0]
    : block.p.part?.includes("foot") ? DIRS[p.facing].map(v => p.part === "foot" ? v : -v) : null;
  if (other) {
    const q = cell.map((v, i) => v + other[i]);
    if (nameOf(at(...q) || "") === name) out.push(q);
  }
  return out;
}

/** A door, gate or trapdoor with `open` switched; null for anything else. */
export function opened(state, blocks) {
  const { name, props } = parse(state), block = blocks.get(name);
  if (!block?.p.open || name === "barrel" || /^iron_/.test(name)) return null;
  return write(name, { ...props, open: (props.open || block.d.open) === "true" ? "false" : "true" }, block);
}
