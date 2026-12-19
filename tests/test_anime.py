"""Run with: python3 -m unittest discover tests"""
import base64
import gzip
import json
import pathlib
import sys
import tempfile
import unittest
import zipfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path[:0] = [str(ROOT), str(ROOT / "tools")]
import anime  # noqa: E402
import build_pack  # noqa: E402
import edit  # noqa: E402
import gen_animations  # noqa: E402
import gen_show  # noqa: E402
import link  # noqa: E402

WAVE = json.loads((ROOT / "animations/wave.json").read_text())
HERO = {"name": "hero", "pos": [1, 0, 2], "anim": "wave"}


def build_string(**more):
    d = {"BlockCache": ["stone"], "Origin": [0, 0, 0], "Size": [1, 1, 1], "Boxes": [[1, 0, 0, 0, 0, 0, 0]], **more}
    return base64.b64encode(gzip.compress(json.dumps(d).encode(), mtime=0)).decode()


class Animations(unittest.TestCase):
    def test_rest_pose_is_the_players(self):
        """The player skips parts already in place: both must write them alike."""
        src = (ROOT / "src/show/player.tc").read_text()
        for part in gen_animations.frames_of(WAVE)[1].split(";"):
            self.assertIn(f'"{part}"', src)

    def test_frames(self):
        frames = gen_animations.frames_of(WAVE)
        self.assertEqual(frames[0], "2,0")
        self.assertEqual(len(frames), 1 + 40 // 2 + 1)

    def test_loop_restarts_with_every_part(self):
        frames = gen_animations.frames_of({**WAVE, "loop": 1})
        self.assertEqual(frames[0], "2,1")
        self.assertEqual(len(frames[2].split(";")), 6)

    def test_constant_holds_then_cuts(self):
        for d in ("In", "Out", "InOut"):
            self.assertEqual([anime.ease("Constant", d, u) for u in (0, 0.5, 0.99, 1)], [0, 0, 0, 1])

    def test_long_animations_are_split(self):
        out = gen_animations.emit({**WAVE, "length": 2000, "step": 1, "tracks": {
            p: [{"t": 0, "rot": [0, 0, 0]}, {"t": 2000, "rot": [300, 200, 100]}] for p in anime.PART_IDS}}, "long")
        for body in "\n".join(out).split("function ")[1:]:
            self.assertLess(len(body), 36_000)

    def test_no_animations(self):
        with tempfile.TemporaryDirectory() as d:
            text, n = gen_animations.generate(pathlib.Path(d))
            self.assertEqual(n, 0)
            self.assertIn("return [];", text)


class Shows(unittest.TestCase):
    def emit(self, **show):
        show = {"name": "s", "length": 100, "characters": [HERO], "shots": [], "events": [], **show}
        gen_show.check(show, "s", {"wave"})
        return "\n".join(gen_show.emit_show(show, "s"))

    def refuse(self, word, name="s", **show):
        with self.assertRaisesRegex(gen_show.ShowError, word):
            gen_show.check({"characters": [HERO], **show}, name, {"wave"})

    def test_lines(self):
        out = self.emit(events=[{"t": 9, "say": "b", "speak": "hero"}, {"t": 3, "say": 'a "q"\nz'},
                                {"t": 5, "say": "c", "speak": "hero", "at": [7, 8, 9]}])
        self.assertIn('showAddLine(id, 9, vec(1, 2.2, 2), "b"', out)
        self.assertIn('showAddLine(id, 5, vec(7, 8, 9), "c"', out)
        self.assertIn('showAddCaption(id, 3, "a \\"q\\"<newline>z"', out)
        self.assertLess(out.index("id, 3,"), out.index("id, 9,"))

    def test_mistakes(self):
        self.refuse("command", name="stop")
        self.refuse("no sound", events=[{"t": 0, "sound": "random.orb"}])
        self.refuse("no character", events=[{"t": 0, "say": "x", "speak": "nobody"}])
        self.refuse("no animation", characters=[{"name": "a", "anim": "gone"}])
        self.refuse("two characters", characters=[{"name": "a"}, {"name": "a"}])
        self.refuse("easing", shots=[{"t": 0, "ease": "Wobble"}])

    def test_scene(self):
        out = self.emit(scene={"strings": [build_string()], "min": [5, 5, 5]})
        self.assertIn("showSceneAdd(id, showScene_s_000());", out)
        with self.assertRaisesRegex(gen_show.ShowError, "string 2 of 2"):
            gen_show.check_scene({"strings": [build_string(), "nope"]})

    def test_big_scenes_are_split(self):
        out = self.emit(scene={"strings": [build_string(Note="x" * n) for n in range(250)]})
        self.assertIn("showScene_s_002", out)

    def test_named_scenes(self):
        with tempfile.TemporaryDirectory() as d:
            root = pathlib.Path(d)
            for folder, data in (("scenes/hut", {"strings": [build_string()]}), ("shows/s", {"scene": "hut"})):
                (root / folder).parent.mkdir()
                (root / f"{folder}.json").write_text(json.dumps(data))
            out = gen_show.generate(root)[0]
            self.assertIn("start scene_hut();", out)
            self.assertEqual(out.count("showSceneAdd(id, sceneData_hut_000());"), 2)    # @scene, and the show
            (root / "scenes/hut.json").unlink()
            with self.assertRaisesRegex(gen_show.ShowError, 'no scene "hut"'):
                gen_show.generate(root)

    def test_generated_code_is_current(self):
        self.assertEqual(gen_show.generate(ROOT)[0], (ROOT / "src/generated/shows.tc").read_text())
        self.assertEqual(gen_animations.generate(ROOT)[0], (ROOT / "src/generated/animations.tc").read_text())


class Link(unittest.TestCase):
    def test_block_states(self):
        self.assertEqual(link.state_name("Block{minecraft:oak_log}[axis=y]"), "oak_log|axis=y")
        self.assertEqual(link.state_name("Block{minecraft:stone}"), "stone")
        with self.assertRaises(link.LinkError):
            link.state_name("nonsense")


@unittest.skipUnless((edit.TC_BUILDER / ".venv/bin/python").exists(), "needs tc-builder")
class Blocks(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.ask = staticmethod(edit.BLOCKS.ask)

    @classmethod
    def tearDownClass(cls):
        edit.BLOCKS.p.stdin.close()
        edit.BLOCKS.p.wait()
        edit.BLOCKS.p.stdout.close()

    def test_join(self):
        cells = [[0, 0, 0, "oak_fence"], [1, 0, 0, "oak_fence"], [-1, 0, 0, ""], [0, 0, 1, "stone"],
                 [5, 0, 0, "oak_stairs|facing=east"], [6, 0, 0, "oak_stairs|facing=north"]]
        got = self.ask("join", cells=cells, fix=[0, 1, 4])["states"]
        self.assertEqual(got, {"0": "oak_fence|east=true,south=true", "1": "oak_fence|west=true",
                               "4": "oak_stairs|facing=east,shape=outer_left"})

    def test_scene_round_trip(self):
        ids = [1, 0, 2, 2, 0, 1]
        v = {"names": ["", "stone", "oak_stairs|half=top"], "lo": [-3, 0, 5], "size": [1, 2, 3],
             "a": base64.b64encode(b"".join(i.to_bytes(2, "little") for i in ids)).decode()}
        for clear in (False, True):
            scene = self.ask("compile", scene=v, clear=clear)["scene"]
            gen_show.check_scene(scene)
            back = self.ask("decode", strings=scene["strings"])
            self.assertEqual((back["lo"], back["size"], back["air"]), (v["lo"], v["size"], clear))
            a = base64.b64decode(back["a"])
            self.assertEqual([back["names"][a[i]] for i in range(0, len(a), 2)], [v["names"][i] for i in ids])

    def test_mistakes_are_told(self):
        with self.assertRaisesRegex(link.LinkError, "unknown block"):
            self.ask("models", states=["stoen"])


class Pack(unittest.TestCase):
    def test_zip_is_current(self):
        with tempfile.TemporaryDirectory() as d:
            build_pack.build(pathlib.Path(d) / "p.zip")
            read = lambda p: {n: z.read(n) for z in [zipfile.ZipFile(p)] for n in z.namelist() if not n.endswith("/")}
            self.assertEqual(read(pathlib.Path(d) / "p.zip"), read(ROOT / "resourcepack.zip"))


if __name__ == "__main__":
    unittest.main()
