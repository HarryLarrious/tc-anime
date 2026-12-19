#!/usr/bin/env python3
"""Turn the shows in shows/*.json into src/generated/shows.tc: the code the
plot runs to play a show.

A show is a scene (tc-builder build strings), characters (dungeon quest
rigs with skins, each playing an animation from its start tick), camera
shots (the camera glides between them with each shot's easing), and events
(subtitles above a character's head, or sound cues).

The generated code:

    showNames(): list[str]
    showRunShows(name): the switch that calls the show's function
    show_<name>(): plays one show -- spawns the scene, the rigs and the
                   camera rail, then runs it with showPlay

The plot code in src/show/player.tc (spawned once, on the plot's startup)
calls showRun on command; see that file for the @show command.

DiamondFire lists start at 1, so the emitted indexes are 1-based, and the
characters' data goes into globals the player code reads by index.

Usage:  python3 tools/gen_show.py [--root ..]
"""
import json
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
import anime  # noqa: E402

SHOWS = ROOT / "shows"
ANIMS = ROOT / "animations"
OUT = ROOT / "src/generated" / "shows.tc"
MAX_LINE = 38000          # DiamondFire rejects code lines over ~40 KB


def clip_len(name):
    """Length in ticks of an animation, or 0 if there is none."""
    f = ANIMS / f"{name}.json"
    if not f.exists():
        return 0
    anim = json.loads(f.read_text())
    baked = anime.bake(anim)
    return (len(baked["frames"]) - 1) * baked["step"]


def emit_show(show):
    """One Terracotta function that plays `show`, plus its data."""
    name = show["name"]
    length = show.get("length", 200)
    chars = show.get("characters", [])
    shots = show.get("shots", [])
    events = show.get("events", [])
    scene = show.get("scene")

    lines = []
    lines.append(f'/** Play the show "{name}": the scene, the characters and the camera. */')
    lines.append(f'process show_{name}() {{')

    # --- the characters: rigs with their skins, each playing its anim
    lines.append("    // the characters")
    for i, c in enumerate(chars):
        cname = c["name"]
        pos = c.get("pos") or [0, 0, 0]
        yaw = c.get("yaw") or 0
        skin = c.get("skin") or "Steve"
        anim = c.get("anim") or ""
        at = c.get("at", 0)
        dur = c.get("dur", 0)
        idx = i + 1                       # DiamondFire lists are 1-based
        lines.append(f'    // {cname}: {skin}, at {json.dumps(pos)}, yaw {yaw}'
                     + (f', anim {anim} from tick {at}' if anim else ""))
        lines.append(f'    line {cname}_rig = showSpawnRig(loc({pos[0]}, {pos[1]}, {pos[2]}), "{skin}");')
        lines.append(f'    showFace({cname}_rig, {yaw});')
        lines.append(f'    global "showRigs".append({cname}_rig);')
        lines.append(f'    global "showClips".append({json.dumps(anim)});')
        lines.append(f'    global "showStarts".append({at});')
        lines.append(f'    global "showDurs".append({dur});')

    # --- the camera: a rail of shots; the player code glides along it
    lines.append("    // the camera shots")
    for s in shots:
        eye = s.get("eye") or [8, 5, 10]
        look = s.get("look") or [0, 1.5, 0]
        ease = s.get("ease") or "Sine"
        d = s.get("dir") or "InOut"
        lines.append(f'    global "showShots".append(loc({eye[0]}, {eye[1]}, {eye[2]}));')
        lines.append(f'    global "showLooks".append(loc({look[0]}, {look[1]}, {look[2]}));')
        lines.append(f'    global "showEases".append({json.dumps(ease)});')
        lines.append(f'    global "showDirs".append({json.dumps(d)});')
        lines.append(f'    global "showShotAt".append({s.get("t", 0)});')

    # --- the events: subtitles and sounds (the player code reads them
    #     1-based: [t, say, at, sound])
    lines.append("    // the events")
    for ev in events:
        t = ev.get("t", 0)
        say = ev.get("say") or ""
        at = ev.get("at")
        sound = ev.get("sound") or ""
        if say:
            where = f'loc({at[0]}, {at[1]}, {at[2]})' if at else "default.location + vec(0, 2, 0)"
            lines.append(f'    global "showEvents".append([{json.dumps(str(t))}, {json.dumps(say)}, {where}, ""]);')
        if sound:
            lines.append(f'    global "showEvents".append([{json.dumps(str(t))}, "", loc(0, 0, 0), {json.dumps(sound)}]);')

    # --- the scene: one tc-builder loader call per build string
    if scene:
        strings = scene.get("strings") or []
        min_ = scene.get("min") or [0, 0, 0]
        lines.append(f"    // the scene, {len(strings)} build strings at {json.dumps(min_)}")
        lines.append(f'    line sceneAt: loc = loc({min_[0]}, {min_[1]}, {min_[2]});')
        for s in strings:
            # the loader (src/generated/mcbuilds/loader.tc) takes the string
            lines.append(f'    mcbFeed([{json.dumps(s)}], sceneAt);')

    lines.append(f'    showPlay({json.dumps(name)}, {length});')
    lines.append("}")
    return lines


def main():
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", default=str(ROOT))
    args = ap.parse_args()
    root = pathlib.Path(args.root)
    shows_dir = root / "shows"
    shows = sorted(shows_dir.glob("*.json")) if shows_dir.exists() else []
    out = ["// Generated by tools/gen_show.py from shows/*.json; don't edit.",
           "// Make shows with the scene creator: python3 tools/edit.py (Scene)",
           "",
           "/** Names of the shows. */",
           "function showNames(): list[str] {",
           "    return [" + ", ".join(json.dumps(p.stem) for p in shows) + "];",
           "}",
           "",
           "/** Run the show called `name` (the switch the @show command uses). */",
           "function showRunShows(name: str) {"]
    for p in shows:
        out.append(f'    if (name == {json.dumps(p.stem)}) {{')
        out.append(f'        start show_{p.stem}();')
        out.append("    }")
    out.append("}")
    out.append("")
    for p in shows:
        show = json.loads(p.read_text())
        out.extend(emit_show(show))
        out.append("")
    if not shows:
        out.append("// no shows yet")
    OUT.parent.mkdir(parents=True, exist_ok=True)
        # keep the generated file inside the line limit
    text = "\n".join(out) + "\n"
    OUT.write_text(text)
    print(f"wrote {OUT} ({len(shows)} shows, {len(text)} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())