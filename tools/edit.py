#!/usr/bin/env python3
"""Local server for the tc-anime editors in tools/edit/: the animation editor
(/), the show creator (/scene) and the scene builder (/build).

    python3 tools/app.py              the app: its own window
    python3 tools/edit.py [port]      or in a browser, http://localhost:8766

It keeps the animations in animations/<name>.json, the shows in
shows/<name>.json and the scenes in scenes/<name>.json. Saving or deleting one also regenerates its code in
src/generated/ (tools/gen_animations.py, tools/gen_show.py); a change the
generators refuse is taken back. "Send to plot" regenerates the code and
places it on the plot with the Terracotta client mod.

The skin shown on the rig is tools/edit/skin.png (load one from the editor;
it isn't committed).
"""
import http.server
import json
import math
import os
import pathlib
import re
import subprocess
import sys
import threading
import urllib.parse

import link

ROOT = pathlib.Path(__file__).resolve().parent.parent
WEB = ROOT / "tools/edit"
ANIMS = ROOT / "animations"
SHOWS = ROOT / "shows"
SCENES = ROOT / "scenes"
FOLDERS = {"/api/anim": ANIMS, "/api/show": SHOWS, "/api/scene": SCENES}
SKIN = WEB / "skin.png"
STAGE = WEB / "stage.json"                  # where the stage is in the game's world
SCRIPTS = link.SCRIPTS
TC_BUILDER = pathlib.Path(os.environ.get("TC_BUILDER", "~/Projects/mcp_servers/tc-builder")).expanduser()
NAME = re.compile(r"^[a-z0-9_]{1,32}$")
LOCAL = re.compile(r"^(localhost|127\.0\.0\.1)(:\d+)?$")


def run(tool):
    r = subprocess.run([sys.executable, str(ROOT / "tools" / tool)], capture_output=True, text=True)
    return (r.stdout + r.stderr).strip(), r.returncode == 0


def regenerate():
    """Both generated files (a show depends on its animations): (log, ok)."""
    out, ok = run("gen_animations.py")
    if ok:
        out2, ok = run("gen_show.py")
        out = out + "\n" + out2 if ok else out2
    return out, ok


LOCK = threading.Lock()


def change(path, text):
    """Write a file (None: delete it) and regenerate the code, or put it back
    the way it was if that fails: (log, ok)."""
    with LOCK:
        old = path.read_text() if path.exists() else None

        def put(t):
            if t is None:
                path.unlink(missing_ok=True)
            else:
                path.parent.mkdir(exist_ok=True)
                path.write_text(t)
        put(text)
        log, ok = regenerate()
        if not ok:
            put(old)
            regenerate()
        return log, ok


def send_to_plot():
    """Regenerate the code and place it on the plot the client mod is on."""
    out, ok = regenerate()
    if not ok:
        return False, out
    r = subprocess.run([sys.executable, str(SCRIPTS / "tc-send.py"), str(ROOT)],
                       capture_output=True, text=True, cwd=SCRIPTS)
    log = (r.stdout + r.stderr).strip()
    return r.returncode == 0, out + "\n" + log


class Blocks:
    """The running tools/blocks.py: block models, the compiler, the library."""

    def __init__(self):
        self.p, self.lock = None, threading.Lock()

    def ask(self, op, **r):
        with self.lock:
            if not self.p or self.p.poll() is not None:
                python = TC_BUILDER / ".venv/bin/python"
                if not python.exists():
                    raise link.LinkError(f"tc-builder isn't at {TC_BUILDER}: set TC_BUILDER to its folder")
                self.p = subprocess.Popen([str(python), str(ROOT / "tools/blocks.py")], stdin=subprocess.PIPE,
                                          stdout=subprocess.PIPE, text=True)
            try:
                self.p.stdin.write(json.dumps({"op": op, **r}) + "\n")
                self.p.stdin.flush()
                d = json.loads(self.p.stdout.readline())
            except (OSError, ValueError):
                self.p.kill()
                raise link.LinkError("the block data program stopped: reload the page")
        if "error" in d:
            raise link.LinkError(d["error"])
        return d


BLOCKS = Blocks()
TERRACOTTA = None                           # connected by serve()


def scene_of(show):
    """A show's scene: its own build strings, or the saved scene it names."""
    s = show.get("scene")
    if isinstance(s, str):
        f = SCENES / f"{s}.json"
        if not NAME.match(s) or not f.exists():
            raise link.LinkError(f'there is no scene "{s}"')
        return json.loads(f.read_text())
    return {"strings": s} if isinstance(s, list) else s


def save_scene(name, data):
    d = BLOCKS.ask("compile", scene=data["volume"], clear=bool(data.get("clear")))["scene"]
    return change(SCENES / f"{name}.json", json.dumps(d, indent=1) + "\n")


def stage():
    """Where the stage of this plot is in the game's world, if it was set
    with the app."""
    d = json.loads(STAGE.read_text()) if STAGE.exists() else {}
    plot = TERRACOTTA.status()["plot"] if TERRACOTTA else None
    return d["at"] if d and (plot is None or plot == d["plot"]) else None


def status():
    """What the app is connected to."""
    try:
        s = link.bridge("/state", timeout=3)
        b = {"ok": True, "world": s.get("in_world", False)}
        if b["world"]:
            b.update(pos=link.xyz(s["pos"]), yaw=s["yaw"], pitch=s["pitch"])
            t = s.get("target") or {}
            if t.get("type") == "block" and "block_pos" in t:
                b["target"] = link.xyz(t["block_pos"])
    except link.LinkError as e:
        b = {"ok": False, "why": str(e)}
    return {"bridge": b, "terracotta": TERRACOTTA.status() if TERRACOTTA else {"ok": False, "why": "off"}, "stage": stage()}


def to_plot(done, then=None):
    """Put the code on the plot, then go to play mode and say `then`:
    (ok, `done` or what went wrong)."""
    ok, log = send_to_plot()
    if ok and then:
        TERRACOTTA.set_mode("PLAY")
        link.say(*then)
    return ok, done if ok else log


def game(d):
    """A button that does something in the game: (ok, message)."""
    do, name = d.get("do"), d.get("name")
    if do in ("play", "scene") and not (isinstance(name, str) and NAME.match(name)):
        raise link.LinkError("save it under a name first")
    if do == "mode" and d.get("mode") in ("PLAY", "DEV", "BUILD"):
        TERRACOTTA.set_mode(d["mode"])
        return True, f"In {d['mode'].lower()} mode."
    if do == "connect":
        TERRACOTTA.asking = True
        return True, "Click [Accept] in the game's chat."
    if do == "send":
        return to_plot("The code is on the plot.")
    if do == "play":
        return to_plot(f"Playing {name}.", (f"@show {name}", "^playing"))
    if do == "scene":
        return to_plot(f"The scene {name} is in the game.", (f"@scene {name}", "^scene placed", 60))
    if do == "clear":
        link.say("@scene clear", "^scene cleared", 60)
        return True, "The scene is gone from the plot."
    if do == "stop":
        link.say("@show stop")
        return True, "Stopped."
    if do == "stage":
        at = [math.floor(v + 1e-6) for v in link.xyz(link.player()["pos"])]
        link.say("@show stage", "^stage set")
        STAGE.write_text(json.dumps({"at": at, "plot": TERRACOTTA.status()["plot"]}))
        return True, "The stage is where you stand."
    raise link.LinkError("unknown action")


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(WEB), **kw)

    def log_message(self, fmt, *args):
        pass

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def reply(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def query_name(self):
        q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        name = (q.get("name") or [""])[0]
        return name if NAME.match(name) else None

    def foreign(self):
        """Refuse changes asked for by some other web page in the browser."""
        origin = self.headers.get("Origin")
        if origin and origin != "http://" + self.headers.get("Host", "") or not LOCAL.match(self.headers.get("Host", "")):
            self.reply(403, {"error": "only the editor itself can do that"})
            return True
        return False

    def away(self):
        """Refuse a page that reached this server under some other name."""
        if LOCAL.match(self.headers.get("Host", "")):
            return False
        self.reply(403, {"error": "only the editor itself can do that"})
        return True

    def answer(self, f):
        """Reply with what f returns, or with its error."""
        try:
            return self.reply(200, f())
        except (link.LinkError, OSError) as e:
            return self.reply(400, {"error": str(e)})
        except (KeyError, TypeError, ValueError) as e:
            return self.reply(400, {"error": f"bad request: {type(e).__name__} {e}"})

    def body(self):
        return self.rfile.read(int(self.headers.get("Content-Length", 0)))

    def do_GET(self):
        if self.away():
            return
        path = urllib.parse.urlparse(self.path).path
        if path in ("/api/anims", "/api/shows", "/api/scenes"):
            return self.reply(200, sorted(p.stem for p in FOLDERS[path[:-1]].glob("*.json")))
        if path in FOLDERS:
            name = self.query_name()
            f = FOLDERS[path] / f"{name}.json"
            if not name or not f.exists():
                return self.reply(404, {"error": f"no such {path[5:]}"})
            return self.reply(200, json.loads(f.read_text()))
        if path == "/api/status":
            return self.answer(status)
        pages = {"/scene": "/scene.html", "/build": "/builder.html"}
        self.path = pages.get(path, self.path)
        return super().do_GET()

    def do_POST(self):
        if self.foreign():
            return
        path = urllib.parse.urlparse(self.path).path
        if path in FOLDERS:
            try:
                data = json.loads(self.body())
                name = data["name"]
            except (ValueError, KeyError, TypeError):
                return self.reply(400, {"error": "bad json"})
            if not isinstance(name, str) or not NAME.match(name):
                return self.reply(400, {"error": "name: 1-32 of a-z 0-9 _"})
            try:
                if path == "/api/scene":
                    out, ok = save_scene(name, data)
                else:
                    out, ok = change(FOLDERS[path] / f"{name}.json", json.dumps(data, indent=1, ensure_ascii=False) + "\n")
            except (link.LinkError, KeyError, TypeError, ValueError) as e:
                return self.reply(400, {"error": str(e)})
            return self.reply(200 if ok else 400, {"ok": ok, "log": out})
        if path == "/api/blocks":
            # models, joining, turning, files and the library: {"op": ..., ...}
            def ask():
                r = json.loads(self.body())
                if r["op"] not in ("palette", "models", "turn", "join", "read_file", "library", "library_build", "decode"):
                    raise link.LinkError("unknown request")
                if r["op"] == "decode":
                    scene = scene_of(r)
                    strings = scene["strings"] if scene else []
                    return BLOCKS.ask("decode", strings=strings)
                return BLOCKS.ask(**r)
            return self.answer(ask)
        if path == "/api/read":
            # blocks of the game between two corners
            def read():
                r = json.loads(self.body())
                return {"cells": link.read_blocks([int(v) for v in r["lo"]], [int(v) for v in r["hi"]])}
            return self.answer(read)
        if path == "/api/game":
            def act():
                ok, log = game(json.loads(self.body()))
                return {"ok": ok, "log": log}
            return self.answer(act)
        if path == "/api/skin":
            data = self.body()
            if not data.startswith(b"\x89PNG"):
                return self.reply(400, {"error": "not a png"})
            SKIN.write_bytes(data)
            return self.reply(200, {"ok": True})
        self.reply(404, {"error": "not found"})

    def do_DELETE(self):
        if self.foreign():
            return
        path = urllib.parse.urlparse(self.path).path
        name = self.query_name()
        if name and path in FOLDERS:
            f = FOLDERS[path] / f"{name}.json"
            if f.exists():
                out, ok = change(f, None)
                return self.reply(200 if ok else 400, {"ok": ok, "log": out})
        self.reply(404, {"error": "there is nothing of that name"})


def serve(port=8766):
    """The server, connected to the game but not yet serving."""
    global TERRACOTTA
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler)
    TERRACOTTA = link.Terracotta()
    return srv


def main():
    srv = serve(int(sys.argv[1]) if len(sys.argv) > 1 else 8766)
    print(f"tc-anime editor: http://localhost:{srv.server_port}", flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
