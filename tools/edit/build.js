// Reads tc-builder build strings, to show a scene the way the plot's loader
// (src/show/scene.tc) places it.

/** The blocks of a scene: a Map from "x,y,z" to the block's name. `data` is a
    compile_build file, {strings: [...]}; positions count from the stage. */
export async function decodeScene(data) {
  const strings = data.strings;
  if (!Array.isArray(strings) || !strings.length) throw new Error("the file has no build strings");
  const blocks = new Map();
  for (const [i, s] of strings.entries()) {
    let b;
    try {
      const bin = Uint8Array.from(atob(s), c => c.charCodeAt(0));
      b = JSON.parse(await new Response(new Blob([bin]).stream().pipeThrough(new DecompressionStream("gzip"))).text());
    } catch {
      throw new Error(`build string ${i + 1} is damaged`);
    }
    const { BlockCache: cache, Origin: o, Size: size, Boxes: boxes, Blocks: runs } = b;
    if (!cache || !o || !size || !(boxes || runs)) throw new Error(`string ${i + 1} is not a tc-builder build`);
    const set = (x, y, z, n) => {
      const name = cache[n - 1].split("|")[0].replace("minecraft:", "");      // indexes count from 1
      const at = `${o[0] + x},${o[1] + y},${o[2] + z}`;
      if (name === "air") blocks.delete(at);
      else blocks.set(at, name);
    };
    for (const [n, x1, y1, z1, x2, y2, z2] of boxes || []) {
      for (let x = x1; x <= x2; x++) for (let y = y1; y <= y2; y++) for (let z = z1; z <= z2; z++) set(x, y, z, n);
    }
    let at = 0;                          // runs: x fastest, then y, then z
    for (const run of boxes ? [] : runs) {
      const [count, n] = Array.isArray(run) ? run : [1, run];
      for (let c = 0; c < count; c++, at++) {
        set(at % size[0], Math.floor(at / size[0]) % size[1], Math.floor(at / (size[0] * size[1])), n);
      }
    }
  }
  return blocks;
}

/** The blocks with a side open, [x, y, z, name]: the others can't be seen. */
export function exposed(blocks) {
  const out = [];
  for (const [at, name] of blocks) {
    const [x, y, z] = at.split(",").map(Number);
    if ([[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]
        .some(([a, b, c]) => !blocks.has(`${x + a},${y + b},${z + c}`))) out.push([x, y, z, name]);
  }
  return out;
}

// Rough block colours, by a word in the name (the first that fits).
const COLORS = [
  ["grass_block|moss|leaves|vine|fern|short_grass|tall_grass|lily|cactus|lime", 0x6f9a4a], ["green", 0x55702a],
  ["water|light_blue", 0x4a86c8], ["blue|lapis", 0x3c4fa0], ["cyan|prismarine|warped|oxidized", 0x3f8f8c],
  ["red_sand|copper|orange|acacia|terracotta", 0xb2663c], ["sand|birch|end_stone|bone", 0xd8c99a],
  ["snow|quartz|white|calcite|diorite|iron_block", 0xe4e4e0], ["netherrack|crimson|nether_brick|red|mangrove", 0x84332e],
  ["brick", 0x8e6a5a], ["deepslate|blackstone|black|basalt|coal|obsidian", 0x3c3c44],
  ["dark_oak|spruce|podzol|brown|soul", 0x5f4429], ["oak|jungle|planks|wood|log|barrel|chest|hay|bamboo", 0xa68250],
  ["dirt|mud|farmland|path|rooted", 0x7d5b3e], ["gold|yellow|glowstone|lantern|torch|lamp|candle", 0xe3b94c],
  ["pink|cherry", 0xdb9db4], ["purple|magenta|amethyst|purpur|chorus", 0x8d5aa8], ["glass|ice", 0xb5d3e6],
].map(([words, color]) => [new RegExp(words), color]);
export function colorOf(name) {
  return (COLORS.find(([words]) => words.test(name)) || [0, 0x84848a])[1];
}
