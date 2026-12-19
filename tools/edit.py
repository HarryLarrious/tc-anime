#!/usr/bin/env python3
"""Local server for the tc-anime animation editor (tools/edit/index.html).

    python3 tools/edit.py [port]      then open http://localhost:8766

It serves the editor and keeps the animations in animations/<name>.json.
Saving one also regenerates src/generated/animations.tc
(tools/gen_animations.py); "Send to plot" regenerates the code and places
it with the Terracotta client mod, so the show player can play the clip.

The skin shown on the rig is tools/edit/skin.png (load one from the editor;
it isn't committed).
"""
import http.server
import json
import pathlib
import re
import subprocess
import sys
import urllib.parse

ROOT = pathlib.Path(__file__).resolve().parent.parent
WEB = ROOT / "tools/edit"
ANIMS = ROOT / "animations"
SHOWS = ROOT / "shows"
SKIN = WEB / "skin.png"
SCRIPTS = pathlib.Path.home() / ".claude/skills/terracotta/scripts"
NAME = re.compile(r"^[a-z0-9_]{1,32}$")


def regenerate():
    r = subprocess.run([sys.executable, str(ROOT / "tools/gen_animations.py")],
                       capture_output=True, text=True)
    return (r.stdout + r.stderr).strip(), r.returncode == 0


def generate_show():
    r = subprocess.run([sys.executable, str(ROOT / "tools/gen_show.py")],
                       capture_output=True, text=True)
    return (r.stdout + r.stderr).strip(), r.returncode == 0


def send_to_plot():
    """Regenerate the code and place it on the plot the client mod is on."""
    out, ok = regenerate()
    if not ok:
        return False, out
    out2, ok2 = generate_show()
    if not ok2:
        return False, out + "\n" + out2
    r = subprocess.run([sys.executable, str(SCRIPTS / "tc-send.py"), str(ROOT)],
                       capture_output=True, text=True, cwd=SCRIPTS)
    log = (r.stdout + r.stderr).strip()
    return r.returncode == 0, out + "\n" + out2 + "\n" + log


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

    def body(self):
        return self.rfile.read(int(self.headers.get("Content-Length", 0)))

    def do_GET(self):
        path = urllib.parse.urlparse(self.path).path
        if path == "/api/anims":
            return self.reply(200, sorted(p.stem for p in ANIMS.glob("*.json")))
        if path == "/api/anim":
            name = self.query_name()
            f = ANIMS / f"{name}.json"
            if not name or not f.exists():
                return self.reply(404, {"error": "no such animation"})
            return self.reply(200, json.loads(f.read_text()))
        if path == "/api/shows":
            return self.reply(200, sorted(p.stem for p in SHOWS.glob("*.json")))
        if path == "/api/show":
            name = self.query_name()
            f = SHOWS / f"{name}.json"
            if not name or not f.exists():
                return self.reply(404, {"error": "no such show"})
            return self.reply(200, json.loads(f.read_text()))
        if path == "/scene":
            # the scene creator
            self.path = "/scene.html"
            return super().do_GET()
        return super().do_GET()

    def do_POST(self):
        path = urllib.parse.urlparse(self.path).path
        if path == "/api/anim":
            try:
                anim = json.loads(self.body())
            except ValueError:
                return self.reply(400, {"error": "bad json"})
            name = anim.get("name", "")
            if not NAME.match(name):
                return self.reply(400, {"error": "name: 1-32 of a-z 0-9 _"})
            ANIMS.mkdir(exist_ok=True)
            (ANIMS / f"{name}.json").write_text(json.dumps(anim, indent=1) + "\n")
            out, ok = regenerate()
            return self.reply(200 if ok else 500, {"ok": ok, "log": out})
        if path == "/api/show":
            try:
                show = json.loads(self.body())
            except ValueError:
                return self.reply(400, {"error": "bad json"})
            name = show.get("name", "")
            if not NAME.match(name):
                return self.reply(400, {"error": "name: 1-32 of a-z 0-9 _"})
            SHOWS.mkdir(exist_ok=True)
            (SHOWS / f"{name}.json").write_text(json.dumps(show, indent=1) + "\n")
            out, ok = generate_show()
            return self.reply(200 if ok else 500, {"ok": ok, "log": out})
        if path == "/api/skin":
            data = self.body()
            if not data.startswith(b"\x89PNG"):
                return self.reply(400, {"error": "not a png"})
            SKIN.write_bytes(data)
            return self.reply(200, {"ok": True})
        if path == "/api/send":
            ok, log = send_to_plot()
            return self.reply(200 if ok else 500, {"ok": ok, "log": log})
        self.reply(404, {"error": "not found"})

    def do_DELETE(self):
        path = urllib.parse.urlparse(self.path).path
        if path == "/api/anim":
            name = self.query_name()
            f = ANIMS / f"{name}.json"
            if name and f.exists():
                f.unlink()
                out, ok = regenerate()
                return self.reply(200, {"ok": ok, "log": out})
        if path == "/api/show":
            name = self.query_name()
            f = SHOWS / f"{name}.json"
            if name and f.exists():
                f.unlink()
                out, ok = generate_show()
                return self.reply(200, {"ok": ok, "log": out})
        self.reply(404, {"error": "no such animation or show"})


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8766
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler)
    print(f"tc-anime editor: http://localhost:{port}", flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()