# tc-anime

Make animated shows for a DiamondFire plot: animate player-model characters,
set them in a scene with camera shots, subtitles and sounds, and play the show
for everyone on the plot. The plot code is
[Terracotta](https://owlfroggy.github.io/terracotta-beta-docs/).

## The app

```bash
python3 tools/app.py
```

It opens in a window of its own (`--install` also adds it to the applications
menu). It needs GTK and WebKit (`python3-gi`, `gir1.2-webkit2-4.1`), but no
internet. `python3 tools/edit.py` serves the same editors to a
browser at <http://localhost:8766>.

- **Animate**: pose the parts, key them on the timeline, pick an easing.
  Kept in `animations/`.
- **Show**: characters (a player name for the skin, and an animation), camera
  shots, events and the scene they play in. Kept in `shows/`.
- **Build**: the scenes. Kept in `scenes/`.

Saving also regenerates the plot code in `src/generated/`. A change that would
break it is refused, with the reason.

### Connected to the game

The strip at the top shows two connections, both on this computer only:

- **Terracotta** (the Terracotta client mod) puts the code on the plot and
  switches between play, build and dev mode. The first time, press **Connect**
  and click [Accept] in the game's chat.
- **MC Bridge** (the MC Bridge mod) reads where you are and the blocks around
  you, and types `@show` and `@scene` for you.

Under **Build**, press **Stage where I stand** once on each plot: that runs
`@show stage` and tells the app where the stage is in the game. Then you can:

- **Put in game**: save, send the code and place the scene on the stage.
- **Clear the scene in game**: take exactly those blocks away again.
- **Bring in**: copy blocks from the game, between two corners you stand on or
  in the selection (up to 128 blocks a side, where the game has loaded them).
- Under **Show**: **Play in game**, and put a character or a camera shot where
  you are in the game.

### Build: two ways

**Tab** switches between them.

**Walk** is like the game's creative mode: WASD, Space twice to fly, left
button breaks, right button places, middle button picks, 1 to 9 or the wheel
for the hotbar, E for all blocks. Blocks turn the way they would in the game.

**Edit** is like Blender or Axiom. Middle button orbits (Shift: pans), right
button looks, with WASD it flies.

| Key | |
|---|---|
| Q | select a box: then F fill, X delete, G move, R turn, M mirror, Ctrl+C/X/V/D |
| T | place single blocks |
| C | shapes: box, ball, cylinder, cone, pyramid; solid, hollow or walls |
| L | lines |
| B | brush: add, erase, paint, smooth, raise and lower ground |
| E | push and pull a flat side |
| I | pick a block |
| / | all blocks |
| Numpad 1, 3, 7, `.`, Home | front, side, top, the selection, everything |

Shift-click hotbar slots to use several blocks at random. **Mirror x / z**
repeats everything you do on the other side. **Cut at y** hides what is above.
**Add from file** reads `.schem`, `.litematic`, `.nbt` and tc-builder's
`.json`; **Library** has the builds saved with tc-builder.

Scenes reach from -160 to 159 in x and z and from -64 to 255 in y. Block
models, the compiler and the library come from
tc-builder in `~/Projects/mcp_servers/tc-builder` (or `TC_BUILDER`).

Good to know:

- 20 ticks are one second. Yaw 0 faces +z (south), 90 faces -x (west).
- Positions count from the stage. A block at 0, 0, 0 is centred on 0.5, 0.5.
- The camera glides to the next shot with the easing of the shot it leaves.
  `Constant (cut)` holds the shot, then cuts.
- A line floats above its speaker, or at **At**. A narrator's line without
  **At** shows above everyone's hotbar.
- Every scene in `scenes/` is put on the plot, used in a show or not. Delete
  big ones you don't need, they take code space.

## Play it

| Command | |
|---|---|
| `@show <name>` | play a show for everyone on the plot |
| `@show stop` | stop it |
| `@show list` | list the shows |
| `@show stage` | put the stage where you stand (builders and developers) |
| `@scene <name>` | put a scene on the stage without a show (builders and developers) |
| `@scene clear` | take it away |

Players watch as spectators and are put back afterwards, in the place and game
mode they had. The plot's owner needs Mythic rank for that (spectator mode).

A scene stays until another show's scene replaces it. It overwrites the blocks
where it stands, and leaves air there when it is cleared, so keep the stage
away from builds you want to keep.

## Files

| | |
|---|---|
| `src/show/player.tc` | the show player and `@show` |
| `src/show/scene.tc` | places and clears scenes |
| `src/events/startup.tc` | sends the resource pack on join |
| `src/generated/` | made by `tools/gen_animations.py` and `tools/gen_show.py`; don't edit |
| `tools/app.py`, `tools/edit.py` | the app's window, and its server |
| `tools/link.py` | the connection to the two mods |
| `tools/blocks.py` | block models and scene files, by tc-builder |
| `tools/edit/` | the editors' pages |
| `tools/edit/three/` | three.js 0.170.0 (MIT license), from npm |
| `anime.py` | baking, easing and the show format |
| `resourcepack/` | the rig's models and shader; `tools/build_pack.py` zips it and explains how to publish it |

The rig, its shader and the animation format come from tc-dungeon_quest. Its
weapon part is not used here.

```bash
python3 -m unittest discover tests
```
