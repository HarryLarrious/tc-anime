#!/usr/bin/env python3
"""tc-anime core library: characters, shows and the Terracotta emitters.

A *character* is the tc-dungeon_quest rig (six item displays holding player
heads, a resource-pack shader that maps the skin's body parts onto them, and
a seventh display for a held item), posed by the same display actions the
game's own animations use.

An *animation* is a list of keyframed tracks (dungeon_quest's editor
format, ticks from 0):

    {"name": "greet", "step": 2, "loop": 0,
     "tracks": {"rightArm": [{"t": 0, "rot": [0,0,45], "ease": "Sine", "dir": "InOut"}, ...]}}

Part keys are "head", "torso", "rightArm", "leftArm", "rightLeg", "leftLeg";
each track is offset/rotation keyframes; the root track ("root") also moves
the whole rig. `rot` is Euler XYZ in degrees, the way the editor stores it;
each part's rotation is relative to its rest pose and its position offsets
its joint (see REST below). Baking samples every track through the R6 joint
hierarchy (the torso carries everything) and produces, per step, one display
action string per part, exactly what the rig's item displays take:

    "k,tx,ty,tz,ax,ay,az,angle;k,..."

A *show* plays characters (with skins) against a scene made of tc-builder
build strings, with camera shots, subtitles and sound cues:

    {"name": "ep1", "length": 200, "scene": {...compile_build file...},
     "characters": [{"name": "hero", "pos": [0,0,0], "yaw": 180, "anim": "wave", "at": 0, "skin": "Steve"}],
     "shots":      [{"t": 0, "eye": [4,3,8], "look": [0,1.6,0], "ease": "Sine", "dir": "InOut"}],
     "events":     [{"t": 30, "say": "Well met.", "speak": "hero", "at": null, "sound": "Pling"}]}

Baking and emitting are shared with the animation editor and the show
player (tools/). Run `python3 anime.py sample <anim.json>` to bake and
print a sample.
"""
import base64
import gzip
import json
import math
import pathlib

HERE = pathlib.Path(__file__).resolve().parent

# ------------------------------------------------------------------ rig ----
# The rig, from tc-dungeon_quest/src/rig/rig.tc: part k of a rig standing on
# the ground has its display pushed 1024 * k blocks down; the pack's shader
# reads k back from the height. Part numbers as in the game's code:
# 0 head, 1 torso, 2 right arm, 3 left arm, 4 right leg, 5 left leg.
PART_IDS = ["head", "torso", "rightArm", "leftArm", "rightLeg", "leftLeg"]

# Joint offsets in blocks from the torso's anchor, in the rig's own frame
# (feet at the origin, face towards -z, right side +x) -- the dungeon quest
# editor's rig (anim_editor/index.html PARTS) and gen_animations.py's REST.
# A track's rot is the part's *absolute* pose relative to this joint (the
# editor poses with three.js bones, so rot 0 is straight), its pos offsets
# the joint. The torso's anchor itself sits at (0, 1.5, 0) from the feet
# (rig.tc rigPivots, the neck).
TORSO_ANCHOR = (0.0, 1.5, 0.0)
REST = {
    "torso":    (0.0, 1.125, 0.0),     # the torso joint; + 0.375 is its neck anchor
    "head":     (0.0, 0.375, 0.0),      # neck
    "rightArm": (0.375, 0.375, 0.0),    # shoulder
    "leftArm":  (-0.375, 0.375, 0.0),
    "rightLeg": (0.125, -0.375, 0.0),   # hip
    "leftLeg":  (-0.125, -0.375, 0.0),
}


# ------------------------------------------------------------- math bits ----
def q_euler_xyz(rx, ry, rz):
    """Euler XYZ degrees -> quaternion (x, y, z, w), three.js order XYZ."""
    c1, c2, c3 = (math.cos(math.radians(a) / 2) for a in (rx, ry, rz))
    s1, s2, s3 = (math.sin(math.radians(a) / 2) for a in (rx, ry, rz))
    return (s1 * c2 * c3 + c1 * s2 * s3, c1 * s2 * c3 - s1 * c2 * s3,
            c1 * c2 * s3 + s1 * s2 * c3, c1 * c2 * c3 - s1 * s2 * s3)


def q_mul(a, b):
    ax, ay, az, aw = a
    bx, by, bz, bw = b
    return (aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx,
            aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz)


def q_conj(q):
    return (-q[0], -q[1], -q[2], q[3])


def q_rot(q, v):
    x, y, z, w = q
    vx, vy, vz = v
    tx, ty, tz = 2 * (y * vz - z * vy), 2 * (z * vx - x * vz), 2 * (x * vy - y * vx)
    return (vx + w * tx + y * tz - z * ty, vy + w * ty + z * tx - x * tz,
            vz + w * tz + x * ty - y * tx)


def q_to_axis_angle(q):
    """Quaternion -> ((axis xyz), angle degrees), angle 0..180."""
    n = math.sqrt(sum(c * c for c in q))
    q = tuple(c / n for c in q)
    if q[3] < 0:
        q = tuple(-c for c in q)
    s = math.sqrt(max(0.0, 1 - q[3] * q[3]))
    angle = math.degrees(2 * math.acos(min(1.0, q[3])))
    axis = (0.0, 1.0, 0.0) if s < 1e-5 else (q[0] / s, q[1] / s, q[2] / s)
    return axis, angle


def q_yaw(yaw_deg):
    """A rotation about +y (up) by yaw_deg degrees."""
    h = math.radians(yaw_deg) / 2
    return (0.0, math.sin(h), 0.0, math.cos(h))


def q_apply_to_rot(q, axis, angle):
    """Rotate an axis-angle rotation by q (q * v * q^-1)."""
    vq = (axis[0], axis[1], axis[2], 0.0)
    r = q_mul(q_mul(q, vq), q_conj(q))
    w = max(-1.0, min(1.0, r[3]))
    ang = math.degrees(2 * math.acos(w))
    s = math.sqrt(max(1e-12, r[0] ** 2 + r[1] ** 2 + r[2] ** 2))
    if ang < 1e-6:
        return (0.0, 1.0, 0.0), 0.0
    return (r[0] / s, r[1] / s, r[2] / s), ang


EASE_IN = {
    "Linear": lambda t: t,
    "Constant": lambda t: 1.0 if t >= 1 else 0.0,
    "Sine": lambda t: 1 - math.cos(t * math.pi / 2),
    "Quad": lambda t: t * t,
    "Cubic": lambda t: t ** 3,
    "Quart": lambda t: t ** 4,
    "Quint": lambda t: t ** 5,
    "Expo": lambda t: 0.0 if t == 0 else 2 ** (10 * t - 10),
    "Circ": lambda t: 1 - math.sqrt(max(0.0, 1 - t * t)),
    "Back": lambda t: 2.70158 * t ** 3 - 1.70158 * t * t,
    "Elastic": lambda t: t if t in (0, 1) else -(2 ** (10 * t - 10)) * math.sin((t * 10 - 10.75) * (2 * math.pi / 3)),
    "Bounce": lambda t: 1 - _bounce_out(1 - t),
}
EASES = set(EASE_IN)
DIRS = {"In", "Out", "InOut"}


def _bounce_out(t):
    n, d = 7.5625, 2.75
    if t < 1 / d:
        return n * t * t
    if t < 2 / d:
        t -= 1.5 / d
        return n * t * t + 0.75
    if t < 2.5 / d:
        t -= 2.25 / d
        return n * t * t + 0.9375
    t -= 2.625 / d
    return n * t * t + 0.984375


def ease(style, direction, t):
    f = EASE_IN.get(style, EASE_IN["Linear"])
    if style in ("Linear", "Constant") or direction == "In":   # (Constant: hold, then cut)
        return f(t)
    if direction == "Out":
        return 1 - f(1 - t)
    return f(t * 2) / 2 if t < 0.5 else 1 - f((1 - t) * 2) / 2


def sample_track(keys, t):
    """(rot, pos) of one track at tick t, eased between keys. Keys without a
    rot/pos hold the previous one (like the editor)."""
    if not keys:
        return [0, 0, 0], [0, 0, 0]
    if t <= keys[0]["t"]:
        return list(keys[0].get("rot", [0, 0, 0])), list(keys[0].get("pos", [0, 0, 0]))
    if t >= keys[-1]["t"]:
        return list(keys[-1].get("rot", [0, 0, 0])), list(keys[-1].get("pos", [0, 0, 0]))
    i = 0
    while keys[i + 1]["t"] <= t:
        i += 1
    a, b = keys[i], keys[i + 1]
    e = ease(a.get("ease", "Linear"), a.get("dir", "InOut"), (t - a["t"]) / (b["t"] - a["t"]))
    ra, rb = a.get("rot") or b.get("rot") or [0, 0, 0], b.get("rot") or a.get("rot") or [0, 0, 0]
    pa, pb = a.get("pos") or b.get("pos") or [0, 0, 0], b.get("pos") or a.get("pos") or [0, 0, 0]
    mix = lambda x, y: [v + (y[n] - v) * e for n, v in enumerate(x)]
    return mix(ra, rb), mix(pa, pb)


# ----------------------------------------------------------------- baking ----
SWORD = 6
SWORD_FIST = (0, -10.4 / 16, 0)     # the fist below the arm's anchor, editor units


def q_inv(q):
    return (-q[0], -q[1], -q[2], q[3])


def bake(anim, step=None):
    """Bake an animation: the pose of every part every `step` ticks, resolved
    through the R6 joint hierarchy. Returns

        {"step": step, "frames": [[[x, y, z, ax, ay, az, angle] per part]...]}

    with the parts in PART_IDS order and (x, y, z, axis, angle) the part's
    anchor (pivot) and rotation in blocks, degrees -- the editor's baked
    frames, which gen_animations emits as-is: the rig in its own space, feet
    at y = 0, face towards -z, right side +x, torso anchor at 1.5. An
    animation with a "sword" track gets a seventh part (the held weapon),
    posed like the editor: a wrist turn about the right fist.
    """
    step = step or anim.get("step", 2)
    length = anim.get("length", max([k["t"] for ks in anim.get("tracks", {}).values() for k in ks] or [0]))
    tracks = anim.get("tracks", {})
    frames = []
    for f in range(math.ceil(length / step) + 1):
        t = min(f * step, length)
        local = {}
        for pid in PART_IDS:
            rot, pos = sample_track(tracks.get(pid, []), t)
            local[pid] = (q_euler_xyz(*rot), tuple(REST[pid][i] + pos[i] for i in range(3)))
        tq, tp = local["torso"]
        frame = []
        for idx, pid in enumerate(PART_IDS):
            if pid == "torso":
                q = tq
                v = tuple(tp[i] + q_rot(tq, (0, 0.375, 0))[i] for i in range(3))   # anchor: the neck
            else:
                lq, lp = local[pid]
                q = q_mul(tq, lq)
                v = tuple(tp[i] + q_rot(tq, lp)[i] for i in range(3))
            axis, angle = q_to_axis_angle(q)
            frame.append([round(c, 5) for c in (*v, *axis, angle)])
        if "sword" in tracks:
            # the sword hangs from the right arm's anchor with a wrist turn:
            # keep the fist where the arm's pose puts it (gen_animations)
            rot, _ = sample_track(tracks["sword"], t)
            arm = frame[2]
            qa = (arm[3] * math.sin(math.radians(arm[6]) / 2),
                  arm[4] * math.sin(math.radians(arm[6]) / 2),
                  arm[5] * math.sin(math.radians(arm[6]) / 2),
                  math.cos(math.radians(arm[6]) / 2))
            va = arm[0:3]
            q = q_mul(qa, q_euler_xyz(*rot))
            fa, fs = q_rot(qa, SWORD_FIST), q_rot(q, SWORD_FIST)
            v = tuple(va[i] + fa[i] - fs[i] for i in range(3))
            if q[3] < 0:
                q = tuple(-c for c in q)
            s = math.sqrt(max(0.0, 1 - q[3] * q[3]))
            angle = math.degrees(2 * math.acos(min(1.0, q[3])))
            axis = (0, 1, 0) if s < 1e-5 else (q[0] / s, q[1] / s, q[2] / s)
            frame.append([round(c, 5) for c in (*v, *axis, angle)])
        frames.append(frame)
    return {"step": step, "frames": frames}


def display_frame_strings(baked, yaw=0.0, ride_height=0.0, parts=None, loop=False):
    """The baked frames as dungeon_quest rig frame strings: per frame a list
    of "k,tx,ty,tz,ax,ay,az,angle" (one per part). The bake is already in
    the rig's space (feet at 0), so this only turns the whole rig about +y
    (`yaw`; the rig display's yaw is the body yaw + 180, applied outside)
    and lowers everything by `ride_height` (1.8 when the rig rides a player,
    rig.tc; 0 for the editor's own export). `parts` keeps only those part
    ids (an override clip drives only the parts it lists, the way
    animations/sets works); the sword (part 6) follows the right arm unless
    its own track keeps it. Frames only carry the parts that changed since
    the previous one, the way the game's clips do; with `loop` the second
    frame carries them all, as it also follows the last one."""
    out = []
    yq = q_yaw(yaw) if yaw else None
    ids = PART_IDS + ["sword"]
    only = {ids.index(p) for p in parts} if parts else None
    last = [None] * 7
    for n, frame in enumerate(baked["frames"]):
        kept = []
        if loop and n == 1:
            last = [None] * 7
        for k, v in enumerate(frame):
            if only is not None and k not in only:
                continue
            t = list(v[0:3])
            ax, ay, az = v[3:6]
            ang = v[6]
            if yq is not None:
                t = list(q_rot(yq, t))
                (ax, ay, az), ang = q_apply_to_rot(yq, (ax, ay, az), ang)
            s = f"{k},{fmt(t[0], 4)},{fmt(t[1] - ride_height, 4)},{fmt(t[2], 4)}," \
                f"{fmt(ax, 4)},{fmt(ay, 4)},{fmt(az, 4)},{fmt(ang, 2)}"
            if s != last[k]:
                kept.append(s)
                last[k] = s
            # the right arm poses the sword too, so the sword's own pose goes
            # out again after it (gen_animations)
            if k == 2 and any(p.startswith("6,") for p in kept):
                kept.append(f"6,{fmt(t[0], 4)},{fmt(t[1] - ride_height, 4)},{fmt(t[2], 4)},"
                            f"{fmt(ax, 4)},{fmt(ay, 4)},{fmt(az, 4)},{fmt(ang, 2)}")
        out.append(";".join(kept))
    return out


def fmt(x, places=4):
    s = f"{x:.{places}f}".rstrip("0").rstrip(".")
    return "0" if s in ("-0", "") else s


# --------------------------------------------------------------- shows ----
TEMPLATE_BYTES = 30_000     # strings per generated function: DiamondFire refuses bigger templates


def chunk(strings):
    """Split strings into lists that each fit one code template."""
    groups = []
    for s in strings:
        if not groups or len(groups[-1]) >= 100 or sum(map(len, groups[-1])) + len(s) > TEMPLATE_BYTES:
            groups.append([])
        groups[-1].append(s)
    return groups


def scene_strings(data):
    """The build strings of a scene: a tc-builder compile_build file
    ({"strings": [...], "min", "size"}) or a bare list of strings."""
    strings = data.get("strings") if isinstance(data, dict) else data
    if not isinstance(strings, list) or not all(isinstance(s, str) for s in strings):
        raise ValueError("the scene has no list of build strings")
    return strings


def unpack_build(s):
    """One build string -> {"BlockCache", "Origin", "Size", "Boxes" | "Blocks"}."""
    return json.loads(gzip.decompress(base64.b64decode(s, validate=True)))


def sample_camera(shots, t):
    """(eye, look) of the show's camera at tick t, eased between shots."""
    shots = sorted(shots, key=lambda s: s["t"])
    if not shots:
        return [4, 3, 8], [0, 1.6, 0]
    if t <= shots[0]["t"]:
        return shots[0]["eye"], shots[0]["look"]
    if t >= shots[-1]["t"]:
        return shots[-1]["eye"], shots[-1]["look"]
    i = 0
    while shots[i + 1]["t"] <= t:
        i += 1
    a, b = shots[i], shots[i + 1]
    e = ease(a.get("ease", "Linear"), a.get("dir", "InOut"), (t - a["t"]) / (b["t"] - a["t"]))
    mix = lambda x, y: [v + (y[n] - v) * e for n, v in enumerate(x)]
    return mix(a["eye"], b["eye"]), mix(a["look"], b["look"])


# ---------------------------------------------------------------- sample ----
def main():
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument("what", choices=["sample"])
    ap.add_argument("file")
    args = ap.parse_args()
    anim = json.loads(pathlib.Path(args.file).read_text())
    baked = bake(anim)
    print(f"{anim.get('name', '?')}: step {baked['step']}, {len(baked['frames'])} frames")
    for i, frame in enumerate(baked["frames"][:6]):
        pos, angle = frame[2][0:3], frame[2][6]
        print(f"  f{i} (t={i * baked['step']}): rightArm "
              f"pos=({pos[0]:.3f},{pos[1]:.3f},{pos[2]:.3f}) angle={angle:.1f}")


if __name__ == "__main__":
    main()
