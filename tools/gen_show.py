#!/usr/bin/env python3
"""Turn the shows in shows/*.json and the scenes in scenes/*.json into
src/generated/shows.tc: the code the plot runs to play a show.

A show is a scene (the name of one in scenes/, or tc-builder build strings of
its own), characters (dungeon quest
rigs with skins, each playing an animation from its start tick), camera
shots (the camera glides between them with each shot's easing), and events
(subtitles and sound cues). Positions count from the plot's stage.

The generated code:

    showNames(): list[str]
    showRunShows(name)     the switch @show uses: starts the show's process
    show_<name>()          builds the show with the showAdd... functions of
                           src/show/player.tc and src/show/scene.tc, and plays it
    showScene_<name>_000   the build strings of a show's own scene, in parts
                           that fit a code template
    sceneNames(), sceneRun(name), scene_<name>(), sceneData_<name>_000
                           the same for the scenes of scenes/, for @scene

Nothing is written if a show has a mistake in it: the message says which.

Usage:  python3 tools/gen_show.py [--root ..]
"""
import json
import pathlib
import re
import sys
import zlib

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
import anime  # noqa: E402



NAME = re.compile(r"^[a-z0-9_]{1,32}$")
RESERVED = {"stop", "list", "stage", "show"}      # what @show takes besides names
SOUNDS = set(json.loads((ROOT / "tools/edit/sounds.json").read_text()))


class ShowError(ValueError):
    pass


def q(text):
    """A Terracotta string. Line breaks become the text tag for them."""
    return json.dumps(str(text).replace("\r", "").replace("\n", "<newline>"), ensure_ascii=False)


def num(x):
    """A number as DiamondFire keeps it: three decimals."""
    return anime.fmt(float(x), 3)


def vec(v):
    return f"vec({num(v[0])}, {num(v[1])}, {num(v[2])})"


def hold_ticks(say):
    """How long a subtitle stays: long enough to read."""
    return max(40, min(200, 25 + round(1.5 * len(re.sub(r"<[^>]*>", "", say)))))


def check_scene(scene):
    """The build strings of a tc-builder scene, checked: each must unpack to
    a build the plot's loader can place."""
    strings = anime.scene_strings(scene)
    for i, s in enumerate(strings):
        try:
            build = anime.unpack_build(s)
            ok = all(k in build for k in ("BlockCache", "Origin", "Size")) and ("Boxes" in build or "Blocks" in build)
        except Exception:
            ok = False
        if not ok:
            raise ShowError(f"scene: string {i + 1} of {len(strings)} is not a tc-builder build string")
    return strings


def scene_parts(out, prefix, scene):
    """Add functions with a scene's build strings to `out`. Returns the lines
    that place it, for a process with its id in `id`."""
    strings = check_scene(scene)
    groups = anime.chunk(strings)
    for i, g in enumerate(groups):
        out.append(f"function {prefix}_{i:03d}(): list[str] {{")
        out.append("    return [")
        out.extend(f"        {q(s)}," for s in g)
        out.append("    ];")
        out.append("}")
        out.append("")
    return place_scene(prefix, strings, len(groups))


def place_scene(prefix, strings, groups):
    key = f"{zlib.crc32(''.join(strings).encode()):08x}"
    return [f"    showSceneBegin(id, {q(key)});", *(f"    showSceneAdd(id, {prefix}_{i:03d}());" for i in range(groups))]


def emit_scene(scene, name):
    """The code of a scene in scenes/: its build strings, and the process that
    places it: (code, the lines that place it in a show)."""
    if not NAME.match(name) or name in ("list", "clear"):
        raise ShowError(f'a scene can\'t be called "{name}"')
    out = []
    place = scene_parts(out, f"sceneData_{name}", scene)
    out += [f'/** Put the scene "{name}" on the stage. */', f"process scene_{name}() {{", '    line id = showBegin("", 0);',
            *place, f"    showScenePlaced(id, {q(name)});", "}"]
    return out, place


def check(show, name, anims, scenes=()):
    """Problems that would break the plot code, as one clear message."""
    if not NAME.match(name):
        raise ShowError(f"{name}: a show's name is 1-32 of a-z 0-9 _")
    if name in RESERVED:
        raise ShowError(f'a show can\'t be called "{name}": @show {name} is a command')
    names = [c.get("name") for c in show.get("characters", [])]
    for n in names:
        if names.count(n) > 1:
            raise ShowError(f'two characters are called "{n}"')
    if isinstance(show.get("scene"), str) and show["scene"] not in scenes:
        raise ShowError(f'there is no scene "{show["scene"]}"')
    for c in show.get("characters", []):
        if c.get("anim") and c["anim"] not in anims:
            raise ShowError(f'{c["name"]}: there is no animation "{c["anim"]}"')
    for s in show.get("shots", []):
        if (s.get("ease") or "Sine") not in anime.EASES or (s.get("dir") or "InOut") not in anime.DIRS:
            raise ShowError(f'the shot at {s.get("t", 0)}: unknown easing {s.get("ease")} {s.get("dir")}')
    for ev in show.get("events", []):
        if ev.get("sound") and ev["sound"] not in SOUNDS:
            raise ShowError(f'the event at {ev.get("t", 0)}: DiamondFire has no sound "{ev["sound"]}"')
        if ev.get("speak") and ev["speak"] not in names:
            raise ShowError(f'the event at {ev.get("t", 0)}: there is no character "{ev["speak"]}"')


def emit_show(show, name, scenes=None):
    """The Terracotta code of one show: functions with its own scene's build
    strings, and the process that plays it (see src/show/player.tc). scenes:
    the lines that place each scene of scenes/."""
    length = int(show.get("length") or 200)
    chars = {c["name"]: c for c in show.get("characters", [])}
    out, place = [], []
    if isinstance(show.get("scene"), str):
        place = scenes[show["scene"]]
    elif show.get("scene"):
        place = scene_parts(out, f"showScene_{name}", show["scene"])

    out.append(f'/** Play the show "{name}". */')
    out.append(f"process show_{name}() {{")
    out.append(f"    line id = showBegin({q(name)}, {length});")
    if place:
        out += ["    // the scene", *place]
    if chars:
        out.append("    // the characters")
    for c in chars.values():
        out.append(f'    showAddCharacter(id, {q(c.get("skin") or "Steve")}, {vec(c.get("pos") or [0, 0, 0])}, '
                   f'{num(c.get("yaw") or 0)}, {q(c.get("anim") or "")}, {int(c.get("at") or 0)}, {int(c.get("dur") or 0)});'
                   f'    // {c["name"]}')
    if show.get("shots"):
        out.append("    // the camera shots")
    for s in sorted(show.get("shots", []), key=lambda s: s.get("t", 0)):
        out.append(f'    showAddShot(id, {int(s.get("t") or 0)}, {vec(s.get("eye") or [8, 5, 10])}, {vec(s.get("look") or [0, 1.5, 0])}, '
                   f'{q(s.get("ease") or "Sine")}, {q(s.get("dir") or "InOut")});')
    if show.get("events"):
        out.append("    // the events")
    for ev in sorted(show.get("events", []), key=lambda e: e.get("t", 0)):
        t, say = int(ev.get("t") or 0), (ev.get("say") or "").strip()
        if say:
            at = ev.get("at")
            if not at and ev.get("speak"):
                x, y, z = chars[ev["speak"]].get("pos") or [0, 0, 0]
                at = [x, y + 2.2, z]        # just above their head
            if at:
                out.append(f"    showAddLine(id, {t}, {vec(at)}, {q(say)}, {hold_ticks(say)});")
            else:
                out.append(f"    showAddCaption(id, {t}, {q(say)}, {hold_ticks(say)});")
        if ev.get("sound"):
            out.append(f'    showAddSound(id, {t}, snd({q(ev["sound"])}, 1, 1));')
    out.append("    showPlay(id);")
    out.append("}")
    return out


def generate(root=ROOT):
    """shows.tc for the shows in `root`. Raises ShowError on a broken one."""
    anims = {p.stem for p in (root / "animations").glob("*.json")}
    shows = [(p.stem, json.loads(p.read_text())) for p in sorted((root / "shows").glob("*.json"))]
    scenes = [(p.stem, json.loads(p.read_text())) for p in sorted((root / "scenes").glob("*.json"))]
    body, placing = [], {}
    for name, scene in scenes:
        try:
            code, placing[name] = emit_scene(scene, name)
            body += [*code, ""]
        except (ValueError, TypeError) as e:
            raise ShowError(f"scenes/{name}.json: {e}")
    for name, show in shows:
        try:
            check(show, name, anims, placing)
            body += [*emit_show(show, name, placing), ""]
        except (KeyError, TypeError, IndexError) as e:
            raise ShowError(f"shows/{name}.json is damaged: {type(e).__name__} {e}")
        except ShowError as e:
            raise ShowError(f"shows/{name}.json: {e}")
    out = ["// Generated by tools/gen_show.py from shows/*.json and scenes/*.json; don't edit.",
           "// Make them with the app: python3 tools/app.py",
           "",
           "/** Names of the shows. */",
           "function showNames(): list[str] {",
           "    return [" + ", ".join(q(n) for n, _ in shows) + "];",
           "}",
           "",
           "/** Start the show called `name` (the switch the @show command uses). */",
           "function showRunShows(name: str) {"]
    for n, _ in shows:
        out += [f"    if (name == {q(n)}) {{", f"        start show_{n}();", "    }"]
    out += ["}", "", "/** Names of the scenes. */", "function sceneNames(): list[str] {",
            "    return [" + ", ".join(q(n) for n, _ in scenes) + "];", "}", "",
            "/** Place the scene called `name` (the switch the @scene command uses). */", "function sceneRun(name: str) {"]
    for n, _ in scenes:
        out += [f"    if (name == {q(n)}) {{", f"        start scene_{n}();", "    }"]
    out += ["}", "", *body]
    return "\n".join(out).rstrip("\n") + "\n", len(shows)


def main():
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", default=str(ROOT))
    root = pathlib.Path(ap.parse_args().root)
    try:
        text, n = generate(root)
    except ShowError as e:
        print(e, file=sys.stderr)
        return 1
    out = root / "src/generated/shows.tc"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(text)
    print(f"wrote {out} ({n} shows, {len(text)} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
