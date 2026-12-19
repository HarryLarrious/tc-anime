#!/usr/bin/env python3
"""Block data for the scene builder, from tc-builder (its block registry, the
game's own models and textures, its build compiler and its build library).

edit.py keeps one of these running, with tc-builder's own Python: one JSON
request a line on stdin, one JSON reply a line on stdout. See the op_...
functions for the requests. TC_BUILDER says where tc-builder is.

A block state is "name" or "name|prop=value,...", without the properties that
have their default value. A volume of blocks is
    {"names": ["", state, ...], "lo": [x, y, z], "size": [x, y, z],
     "a": base64 of little-endian uint16 indexes into names, z fastest}
where index 0 is a cell that isn't part of the scene.
"""
import base64
import json
import pathlib
import sys
import tempfile

import numpy as np
from tc_builder import blocks, canvas, compiler, connect, files, models, store

OPPOSITE = canvas.OPPOSITE
JOINED = ("fence", "pane", "wall", "stairs")


def volume(c):
    """A canvas as a volume. Cells set to air are left out; "air" says if
    there were any."""
    air = False
    for i, n in enumerate(c.names):
        if i and blocks.is_air(n) and (c.a == i).any():
            air = True
            c.a[c.a == i] = 0
    c.crop()
    return {"names": c.names, "lo": [int(v) for v in c.lo], "size": list(c.a.shape), "air": air,
            "a": base64.b64encode(c.a.astype("<u2").tobytes()).decode()}


def to_canvas(v):
    c = canvas.Canvas()
    c.connect = False                           # the builder has joined them already
    c.names = [canvas.VOID] + [blocks.norm(n) for n in v["names"][1:]]
    c._ids = {n: i for i, n in enumerate(c.names)}
    a = np.frombuffer(base64.b64decode(v["a"]), "<u2").reshape(v["size"])
    if a.size and a.max() >= len(c.names):
        raise ValueError("the scene is damaged: a cell has no block")
    c.a, c.lo = a.astype(np.uint16), np.array(v["lo"], int)
    return c


# ---------------------------------------------------------------- blocks ----

def op_palette(_):
    """Every block: its properties, their defaults and its colour."""
    out = []
    for name, (props, default) in blocks.registry().items():
        if blocks.is_air(name):
            continue
        out.append({"n": name, "p": props, "d": default, "c": [round(v) for v in models.color(name)],
                    "cube": models.is_full(name)})
    return {"blocks": out}


def collision(s, quads):
    """Boxes a player bumps into, [x1, y1, z1, x2, y2, z2] in blocks."""
    name, p = blocks.state(s)
    if name.endswith(("_stairs", "_slab")):
        m = canvas._filled(s)
        return [[(b & 1) / 2, (b >> 1 & 1) / 2, (b >> 2 & 1) / 2, (b & 1) / 2 + .5, (b >> 1 & 1) / 2 + .5, (b >> 2 & 1) / 2 + .5]
                for b in range(8) if m >> b & 1]
    k = connect.kind(s)
    if k in ("fence", "wall", "pane", "gate"):
        if k == "gate" and p.get("open") == "true":
            return []
        r = {"fence": .125, "wall": .25, "pane": .0625, "gate": .125}[k]
        top = 1 if k == "pane" else 1.5
        if k == "gate":
            ns = p["facing"] in ("north", "south")
            return [[0, 0, .5 - r, 1, top, .5 + r] if ns else [.5 - r, 0, 0, .5 + r, top, 1]]
        out = [[.5 - r, 0, .5 - r, .5 + r, top, .5 + r]]
        for d, box in (("north", [.5 - r, 0, 0, .5 + r, top, .5]), ("south", [.5 - r, 0, .5, .5 + r, top, 1]),
                       ("west", [0, 0, .5 - r, .5, top, .5 + r]), ("east", [.5, 0, .5 - r, 1, top, .5 + r])):
            if p.get(d) not in ("false", "none", None):
                out.append(box)
        return out
    if not blocks_player(name, quads):
        return []
    return [outline(quads)]


THROUGH = ("torch", "button", "lever", "sign", "pressure_plate", "rail", "banner", "redstone_wire", "tripwire", "vine",
           "water", "lava", "fire", "sapling", "portal", "cobweb", "string", "glow_lichen", "sculk_vein", "carpet",
           "leaf_litter", "wildflowers", "pink_petals", "sugar_cane", "kelp", "coral_fan", "hanging_moss", "frogspawn")


def blocks_player(name, quads):
    if not quads or any(t in name for t in THROUGH):
        return False
    # plants and the like are flat pictures standing at an angle
    return any(max(abs(float(v)) for v in q.n) > .99 for q in quads) and not flat(quads)


def flat(quads):
    e = np.ptp(np.concatenate([q.v for q in quads]), 0)
    return float(min(e)) < .02


def outline(quads):
    v = np.concatenate([q.v for q in quads])
    lo, hi = np.clip(v.min(0), 0, 1), np.clip(v.max(0), 0, 1)
    thin = hi - lo < .1
    lo, hi = np.where(thin, np.maximum(lo - .05, 0), lo), np.where(thin, np.minimum(hi + .05, 1), hi)
    return [round(float(x), 4) for x in (*lo, *hi)]


def op_models(r):
    """What the states look like, with the textures from number `layers` on
    (the browser has the earlier ones)."""
    out = {}
    for s in r["states"]:
        n = blocks.norm(s)
        qs = models.quads(n)
        name = blocks.split(n)[0]
        quads = []
        for q in qs:
            alpha = models.ATLAS.layers[q.tex][..., 3]
            glassy = bool(((alpha > 25) & (alpha < 230)).mean() > .2)
            quads.append([[round(float(x), 4) for x in q.v.ravel()], [round(float(x), 2) for x in q.uv.ravel()], q.tex,
                          q.cull, [round(float(x), 3) for x in q.tint] if q.tint is not None else None,
                          [round(float(x), 3) for x in q.n], bool(q.shade), glassy])
        out[s] = {"s": n, "q": quads, "opaque": models.is_opaque(n), "full": models.is_full(n),
                  "box": outline(qs) if qs else [0, 0, 0, 1, 1, 1], "hit": collision(n, qs),
                  "join": connect.kind(n) in JOINED, "fluid": name in ("water", "lava")}
    new = models.ATLAS.layers[r.get("layers", 0):]
    return {"states": out, "layers": len(models.ATLAS.layers),
            "pixels": base64.b64encode(np.stack(new).tobytes()).decode() if new else ""}


def op_turn(r):
    """Each state turned `quarter` times clockwise from above, or mirrored
    along `axis`."""
    f = (lambda s: blocks.mirror(s, r["axis"])) if r.get("axis") else (lambda s: blocks.rotate(s, r["quarter"]))
    return {"states": {s: f(blocks.norm(s)) for s in r["states"]}}


def op_join(r):
    """Join fences, walls, panes and stair corners as the game would. cells:
    [[x, y, z, state], ...] with every neighbour of those in `fix` (indexes
    into cells). Returns the ones that change, {index: state}."""
    at = {(x, y, z): blocks.norm(s) for x, y, z, s in r["cells"] if s}
    plain = {}
    for p, s in at.items():                     # corners are worked out afresh
        plain[p] = blocks.with_props(s, shape="straight") if connect.kind(s) == "stairs" else s
    out = {}
    for i in sorted(r["fix"], key=lambda i: -r["cells"][i][1]):     # walls depend on the wall above
        x, y, z = p = tuple(r["cells"][i][:3])
        s, name = plain[p], blocks.split(plain[p])[0]
        k = connect.kind(s)
        near = {d: plain.get((x + dx, y, z + dz), "") for d, (dx, dz) in canvas.HORIZONTAL.items()}
        if k == "stairs":
            new = blocks.with_props(s, shape=connect._corner(s, near))
        elif k in JOINED:
            on = {d: connect._joins(k, name, t, d) for d, t in near.items()}
            new = connect._wall(s, on, at.get((x, y + 1, z), "")) if k == "wall" else \
                blocks.with_props(s, **{d: str(v).lower() for d, v in on.items()})
        else:
            continue
        if new != at[p]:
            at[p] = out[i] = new
    return {"states": out}


# ---------------------------------------------------------------- scenes ----

def op_compile(r):
    """A volume -> a scene file. clear: also empty the rest of its box."""
    d = compiler.compile_build(to_canvas(r["scene"]), "boxes", "clear" if r.get("clear") else "keep")
    d.pop("chunks")
    return {"scene": d}


def op_decode(r):
    return volume(compiler.decode(r["strings"]))


def op_read_file(r):
    """A build file (.schem, .litematic, .nbt, .json, or a 3D model)."""
    ext = pathlib.PurePath(r["name"]).suffix.lower()
    with tempfile.TemporaryDirectory() as d:
        f = pathlib.Path(d) / ("build" + ext)
        f.write_bytes(base64.b64decode(r["data"]))
        return volume(files.load(f)[0])


def op_library(r):
    """Saved tc-builder builds that fit the search."""
    found = store.Store(read_only=True).search(r.get("query", ""), limit=60)
    return {"builds": [{"name": b["name"], "size": [b["sx"], b["sy"], b["sz"]], "about": b["description"],
                        "thumb": base64.b64encode(b["thumb"]).decode() if b["thumb"] else ""} for b in found]}


def op_library_build(r):
    return volume(connect.finish(store.Store(read_only=True).canvas(r["name"])))


def main():
    out, sys.stdout = sys.stdout, sys.stderr            # only replies go to stdout
    for line in sys.stdin:
        try:
            r = json.loads(line)
            reply = globals()["op_" + r["op"]](r)
        except Exception as e:
            reply = {"error": str(e) or type(e).__name__}
        out.write(json.dumps(reply, separators=(",", ":")) + "\n")
        out.flush()


if __name__ == "__main__":
    main()
