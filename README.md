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
| `O` | Graphics panel: sea state, time of day, quality |

On a touch screen there is a helm stick and a boost button.

The graphics panel (the `GFX` tab on the right edge, or `O`) overrides the day's weather: the sea can be forced calm, to a swell or heavy, and the clock can be set to any hour, which moves the sun and recolours the sky, the haze and the village lights. `Auto` gives each back to the game. The choices are remembered.

## How it plays

- Sit inside the glowing ring around a buoy for a moment to haul the trap. Clip it at speed for a fly-by bonus.
- Each haul adds time, scaled to how far the next trap is. Chain hauls for a hot streak, up to x5.
- From day 2, one prize trap sits right under the arch of the Rock. You can sail through it.
- Five days run from a calm dawn to a night storm, then the days keep getting harder.
- The shore, the Rock, the wharf and the reefs are solid.

## What is real

The world is Percé at 1:1 scale. The mainland and Île Bonaventure come from surveyed elevation data. Rocher Percé and L'Obélisque are modelled from their real outlines, because the survey is too coarse to show them. The wharf, the church and the Cap Blanc lighthouse stand at their real positions. The houses are five building types of the Gaspé coast placed on suitable ground, not real buildings.

## Project layout

| Path | What it holds |
| --- | --- |
| `index.html`, `css/` | Page, HUD and screens |
| `js/main.js` | Game loop, rules, camera, input |
| `js/config.js` | Tuning: boat, weather, days, time bonuses |
| `js/geo.js` | Percé geography: elevation tiles, outlines, shore distance |
| `js/terrain.js` | Coast mesh, Rocher Percé, gannets; puts the land, forest and village together |
| `js/TerrainShader.js` | Land material: bedded cliffs projected from the side, forest canopy, shingle, wet tide line |
| `js/ConiferLOD.js` | Instanced spruce along the near shore, fading in with distance |
| `js/CoastalVillageLOD.js` | Houses, fish sheds, church and wharf, each house type at two levels of detail |
| `js/OceanSystem.js`, `js/waves.js` | Sea surface, foam, wake, sea states, rain, wave physics |
| `js/AtmosphereManager.js` | Sun position by the clock, Rayleigh/Mie sky model, sea haze, lighting |
| `js/sky.js`, `js/post.js` | Volumetric clouds, HDR, bloom and film grading |
| `js/gfxpanel.js` | Graphics panel |
| `js/boat.js` | Boat physics, and the link between hauling in the game and the gear on deck |
| `js/LobsterBoatAsset.js` | The boat itself: hull, wheelhouse, skipper, pot hauler with its rope and trap, deck lights. Standalone, with its own textures |
| `js/boatmodel.js` | The previous boat model. No longer loaded by the game |
| `boat-demo.html` | Viewer for `LobsterBoatAsset.js`: the four animation states, a depth slider and camera presets |
| `js/world.js` | Trap buoys, reefs, lighthouse |
| `js/fx.js`, `js/audio.js`, `js/hud.js`, `js/textures.js` | Spray, synthesised sound, HUD and radar, painted textures |
| `assets/terrain/` | Elevation tiles for the area |
| `vendor/three/` | three.js 0.170.0 and two add-ons |

For testing, the page exposes `window.__trapdash`, including `step(frames, dt, render)` to advance the game by hand and `setGfx({ sea, hour, quality })` to change the graphics settings (`sea`: `'auto'`, `'calm'`, `'swell'` or `'heavy'`; `hour`: `null` or 0 to 24; `quality`: 0 high, 1 medium, 2 low). The quality presets are the `QUALITY` table in `js/config.js`.

## Licence

The game's own code is released under the [MIT License](LICENSE).

Three things bundled with it keep their own terms, which the MIT licence does not replace:

- `vendor/three/`: three.js, MIT, copyright the three.js authors (`vendor/three/LICENSE`).
- `assets/terrain/`: elevation tiles from Mapzen Terrain Tiles, which require attribution to their data sources (`assets/terrain/SOURCE.txt`).
- The outlines of Rocher Percé and L'Obélisque and the landmark coordinates in `js/geo.js`: taken from OpenStreetMap, under the Open Database License. Keep the attribution if you reuse them.

## Credits

- Coast outlines and landmark positions: © OpenStreetMap contributors, [ODbL](https://www.openstreetmap.org/copyright).
- Elevation: Mapzen Terrain Tiles on AWS Open Data. See `assets/terrain/SOURCE.txt`.
- [three.js](https://threejs.org), MIT licence. See `vendor/three/LICENSE`. The clear-sky model in `js/AtmosphereManager.js` follows the Preetham daylight model as three.js implements it in its `Sky` object.
- Visual inspiration: [Storm Passage](https://stormpassage.xyz). No code or assets from it are used.
