# Trap Dash

An arcade lobster-fishing game set at Percé, Gaspésie (Québec). Race your boat from one trap buoy to the next around Rocher Percé. Every trap you haul adds time to the clock; haul them all before it runs out.

It runs in the browser with three.js and WebGL 2. There is no build step and nothing to install.

**Play it now:** <https://lgcarrier.github.io/trap-dash-game/>

## Play locally

The game has to be served over HTTP (browsers will not load its scripts from a `file://` path). From this folder:

```sh
python3 -m http.server 8765
```

Then open <http://localhost:8765>. Any static file server works.

## Controls

| Key | Action |
| --- | --- |
| `W` `A` `S` `D` or arrows | Helm: throttle and steering |
| `Space` | Boost |
| `P` or `Esc` | Pause |
| `M` | Sound on/off |
| `G` | Graphics quality: high, medium, low |

On a touch screen there is a helm stick and a boost button.

## How it plays

- Sit inside the glowing ring around a buoy for a moment to haul the trap. Clip it at speed for a fly-by bonus.
- Each haul adds time, scaled to how far the next trap is. Chain hauls for a hot streak, up to x5.
- From day 2, one prize trap sits right under the arch of the Rock. You can sail through it.
- Five days run from a calm dawn to a night storm, then the days keep getting harder.
- The shore, the Rock, the wharf and the reefs are solid.

## What is real

The world is Percé at 1:1 scale. The mainland and Île Bonaventure come from surveyed elevation data. Rocher Percé and L'Obélisque are modelled from their real outlines, because the survey is too coarse to show them. The wharf, the church and the Cap Blanc lighthouse stand at their real positions. The houses are simple blocks placed on suitable ground, not real buildings.

## Project layout

| Path | What it holds |
| --- | --- |
| `index.html`, `css/` | Page, HUD and screens |
| `js/main.js` | Game loop, rules, camera, input |
| `js/config.js` | Tuning: boat, weather, days, time bonuses |
| `js/geo.js` | Percé geography: elevation tiles, outlines, shore distance |
| `js/terrain.js` | Coast, Rocher Percé, village, wharf, gannets |
| `js/ocean.js`, `js/waves.js` | Sea surface, foam, rain, wave physics |
| `js/sky.js`, `js/post.js` | Volumetric clouds, lighting, HDR and film grading |
| `js/boat.js`, `js/boatmodel.js` | Boat physics and model |
| `js/world.js` | Trap buoys, reefs, lighthouse |
| `js/fx.js`, `js/audio.js`, `js/hud.js`, `js/textures.js` | Spray, synthesised sound, HUD and radar, painted textures |
| `assets/terrain/` | Elevation tiles for the area |
| `vendor/three/` | three.js 0.170.0 and two add-ons |

For testing, the page exposes `window.__trapdash`, including `step(frames, dt, render)` to advance the game by hand.

## Licence

The game's own code is released under the [MIT License](LICENSE).

Three things bundled with it keep their own terms, which the MIT licence does not replace:

- `vendor/three/`: three.js, MIT, copyright the three.js authors (`vendor/three/LICENSE`).
- `assets/terrain/`: elevation tiles from Mapzen Terrain Tiles, which require attribution to their data sources (`assets/terrain/SOURCE.txt`).
- The outlines of Rocher Percé and L'Obélisque and the landmark coordinates in `js/geo.js`: taken from OpenStreetMap, under the Open Database License. Keep the attribution if you reuse them.

## Credits

- Coast outlines and landmark positions: © OpenStreetMap contributors, [ODbL](https://www.openstreetmap.org/copyright).
- Elevation: Mapzen Terrain Tiles on AWS Open Data. See `assets/terrain/SOURCE.txt`.
- [three.js](https://threejs.org), MIT licence. See `vendor/three/LICENSE`.
- Visual inspiration: [Storm Passage](https://stormpassage.xyz). No code or assets from it are used.
