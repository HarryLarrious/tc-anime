"""The app's connection to the running game: MC Bridge (sees and drives the
client) and the Terracotta client mod (edits the plot's code, switches mode).

Everything stays on this computer: both mods listen on localhost only, and
their tokens never leave the server side of the app.
"""
import asyncio
import importlib.util
import json
import os
import pathlib
import re
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor

SCRIPTS = pathlib.Path.home() / ".claude/skills/terracotta/scripts"
PRISM = ["~/.var/app/org.prismlauncher.PrismLauncher/data/PrismLauncher", "~/.local/share/PrismLauncher"]
RADIUS = 6                      # the most MC Bridge reads at once
MAX_READ = 128                  # blocks a side


class LinkError(Exception):
    pass


# ------------------------------------------------------------- MC Bridge ----

def bridge_config():
    """The newest config MC Bridge wrote: its port and token."""
    if os.environ.get("MCBRIDGE_CONFIG"):
        found = [pathlib.Path(os.environ["MCBRIDGE_CONFIG"]).expanduser()]
    else:
        found = [pathlib.Path("~/.minecraft/config/mcbridge.json").expanduser()]
        for p in PRISM:
            found += pathlib.Path(p).expanduser().glob("instances/*/*minecraft/config/mcbridge.json")
    found = [p for p in found if p.is_file()]
    if not found:
        raise LinkError("MC Bridge isn't installed: no config/mcbridge.json found")
    return json.loads(max(found, key=lambda p: p.stat().st_mtime).read_text())


def bridge(path, body=None, timeout=10):
    c = bridge_config()
    req = urllib.request.Request(f"http://127.0.0.1:{c['port']}{path}", json.dumps(body or {}).encode(), method="POST",
                                 headers={"Authorization": f"Bearer {c['token']}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            d = json.load(r)
    except urllib.error.HTTPError as e:
        raise LinkError(f"MC Bridge: {e.read().decode(errors='replace')[:200]}")
    except (OSError, ValueError):
        raise LinkError("MC Bridge doesn't answer: start Minecraft with the mod")
    if d.get("error"):
        raise LinkError(f"MC Bridge: {d['error']}")
    return d


def player():
    """Where the player is, or a LinkError if they aren't in a world."""
    s = bridge("/state", timeout=3)
    if not s.get("in_world"):
        raise LinkError("you aren't in a world")
    return s


def xyz(v):
    return [v["x"], v["y"], v["z"]] if isinstance(v, dict) else [float(n) for n in v]


def say(text, wait=None, timeout=6):
    """Send a chat line; with `wait`, until a message that fits it arrives."""
    since = bridge("/chat", {"since": 0, "limit": 1}).get("last_seq", 0)
    bridge("/say", {"text": text})
    end = time.time() + timeout
    while wait and time.time() < end:
        time.sleep(.2)
        for m in bridge("/chat", {"since": since, "limit": 100}).get("messages", []):
            if re.search(wait, m.get("text", "")):
                return m["text"]
    if wait:
        raise LinkError(f'the plot didn\'t answer "{text}". Is the code on the plot, and are you in play mode?')


def state_name(text):
    """Block{minecraft:oak_log}[axis=y] -> oak_log|axis=y"""
    m = re.match(r"Block\{(?:minecraft:)?([a-z0-9_]+)\}(?:\[(.*)\])?$", text)
    if not m:
        raise LinkError(f"MC Bridge sent a block this app can't read: {text[:60]}")
    return m[1] + ("|" + m[2] if m[2] else "")


def read_blocks(lo, hi):
    """The blocks of the game from corner to corner: [[x, y, z, state], ...]"""
    lo, hi = [min(a, b) for a, b in zip(lo, hi)], [max(a, b) for a, b in zip(lo, hi)]
    if max(b - a + 1 for a, b in zip(lo, hi)) > MAX_READ:
        raise LinkError(f"that's over {MAX_READ} blocks long: read it in parts")
    player()
    step = 2 * RADIUS + 1
    spots = [(x, y, z) for x in range(lo[0] + RADIUS, hi[0] + RADIUS + 1, step)
             for y in range(lo[1] + RADIUS, hi[1] + RADIUS + 1, step) for z in range(lo[2] + RADIUS, hi[2] + RADIUS + 1, step)]

    def part(c):
        out = []
        for b in bridge("/blocks", {"x": c[0] + .5, "y": c[1] + .5, "z": c[2] + .5, "radius": RADIUS}, 20)["blocks"]:
            p = [int(v) for v in xyz(b["pos"])]
            if all(a <= v <= c for a, v, c in zip(lo, p, hi)):
                out.append([*p, state_name(b["state"])])
        return out
    with ThreadPoolExecutor(4) as pool:
        return [b for p in pool.map(part, spots) for b in p]


# ------------------------------------------------------------ Terracotta ----

class Terracotta:
    """One lasting connection to the Terracotta client mod, so the app knows
    the plot and the mode. Uses tc-send.py's client and saved token."""

    def __init__(self):
        self.ok, self.why, self.client, self.loop = False, "connecting", None, None
        self.asking = False
        threading.Thread(target=lambda: asyncio.run(self.run()), daemon=True).start()

    async def run(self):
        self.loop = asyncio.get_running_loop()
        try:
            spec = importlib.util.spec_from_file_location("tc_send", SCRIPTS / "tc-send.py")
            self.tc = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(self.tc)
        except (OSError, ImportError) as e:
            self.why = f"the terracotta scripts don't load: {e}"
            return
        while True:
            try:
                async with self.tc.websockets.connect(self.tc.API_URL, max_size=None) as ws:
                    c = self.tc.Client(ws)
                    reader = asyncio.create_task(c.reader())
                    try:
                        await self.login(c)
                        self.client, self.ok, self.why = c, True, ""
                        await reader                    # until the game closes it
                    finally:
                        reader.cancel()
            except self.tc.APIError as e:
                self.why = str(e)
            except asyncio.TimeoutError:
                self.why = "no answer: click [Accept] in the game's chat"
            except OSError:
                self.why = "the Terracotta mod doesn't answer: start Minecraft with it"
            except Exception as e:                      # the connection was dropped
                self.why = f"disconnected ({type(e).__name__})"
            self.ok, self.client, self.asking = False, None, False
            await asyncio.sleep(4)

    async def login(self, c):
        """With the saved token; a new one only when the user asks for it,
        since the game then shows them a question."""
        if self.tc.TOKEN_FILE.exists():
            try:
                return await c.request("PROVIDE_TOKEN", {"token": self.tc.TOKEN_FILE.read_text().strip()})
            except self.tc.APIError as e:
                if e.code != "INVALID_TOKEN":
                    raise
        self.why = "needs your permission: press Connect, then [Accept] in the game's chat"
        while not self.asking:
            if c.ws.closed:
                raise OSError
            await asyncio.sleep(.3)
        self.tc.TOKEN_FILE.unlink(missing_ok=True)
        await self.tc.authenticate(c)

    def status(self):
        s = self.client.state if self.client else {}
        return {"ok": self.ok, "why": self.why, "mode": s.get("new_mode"), "plot": s.get("plot_name")}

    def set_mode(self, mode):
        if not self.client:
            raise LinkError("Terracotta: " + self.why)

        async def go():
            c = self.client
            if c.state.get("new_mode") != mode:
                await c.request("CHANGE_MODE", {"new_mode": mode})
                await c.wait_for("new_mode", mode, 30)
        try:
            asyncio.run_coroutine_threadsafe(go(), self.loop).result(70)
        except self.tc.APIError as e:
            raise LinkError(f"Terracotta: {e}")
        except (asyncio.TimeoutError, TimeoutError):
            raise LinkError("the mode didn't change in time")
