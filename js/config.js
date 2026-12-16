import * as THREE from 'three';

// ---- World and gameplay constants -----------------------------------------
export const WORLD_R = 1800;     // radius of the fishing grounds, in metres
export const HAUL_R = 13;        // radius of the haul ring around a buoy
export const HAUL_TIME = 0.75;   // seconds inside the ring to haul a trap
export const MAX_TRAPS = 16;     // most traps in one day (shader array size)
export const COMBO_WINDOW = 10;  // seconds to keep a hot streak alive
export const MAX_TIME = 60;      // the clock never banks more than this

export const BOAT = {
  maxSpeed: 27,
  boostSpeed: 40,
  accel: 16,
  brake: 24,
  reverseSpeed: 7,
  drag: 0.5,
  turnRate: 1.3,
  grip: 2.4,
  radius: 2.4,
};

const c = (hex) => new THREE.Color(hex);

// ---- Weather presets (colours are linear, shaders work in linear) ----------
// Colours are linear. zenith/horizon are sky radiance; deep/scatter are water
// albedos that get lit by the sky and sun; sun is the direct light intensity.
// phys: how much of the clear sky comes from the Rayleigh/Mie model rather than
// the painted zenith-to-horizon gradient (see AtmosphereManager.js).
export const WEATHER = {
  dawn: {
    zenith: c(0x1d3f7a), horizon: c(0xf0a070), sunCol: c(0xffb070), sunElev: 6, sunAz: 112, sunInt: 1.3, sun: 2.6,
    deep: c(0x06222e), scatter: c(0x1c8f86), fog: 0.00024, cloud: 0.42, cloudDark: 0.75, density: 1.0,
    rain: 0, lightning: 0, sea: 0.55, chop: 0.10, foam: 0.3, exposure: 1.0, lamps: 0.5, night: 0, rays: 0.6, phys: 0.75,
  },
  morning: {
    zenith: c(0x2a66b8), horizon: c(0xb9dbea), sunCol: c(0xfff1dc), sunElev: 34, sunAz: 72, sunInt: 1.0, sun: 3.4,
    deep: c(0x04283c), scatter: c(0x17988f), fog: 0.0002, cloud: 0.38, cloudDark: 1.0, density: 0.9,
    rain: 0, lightning: 0, sea: 0.75, chop: 0.13, foam: 0.45, exposure: 0.95, lamps: 0.0, night: 0, rays: 0.25, phys: 1.0,
  },
  overcast: {
    zenith: c(0x4a5863), horizon: c(0x9aa6aa), sunCol: c(0xe6ecee), sunElev: 42, sunAz: 5, sunInt: 0.3, sun: 1.1,
    deep: c(0x061e26), scatter: c(0x2a7a72), fog: 0.00042, cloud: 0.82, cloudDark: 0.7, density: 1.5,
    rain: 0.35, lightning: 0, sea: 1.0, chop: 0.17, foam: 0.7, exposure: 1.05, lamps: 0.3, night: 0, rays: 0.1, phys: 0.3,
  },
  dusk: {
    zenith: c(0x18213c), horizon: c(0xb86a48), sunCol: c(0xff8448), sunElev: 5, sunAz: 246, sunInt: 1.2, sun: 1.5,
    deep: c(0x05161f), scatter: c(0x1b6a68), fog: 0.00034, cloud: 0.7, cloudDark: 0.4, density: 1.4,
    rain: 0.6, lightning: 0.35, sea: 1.3, chop: 0.2, foam: 0.85, exposure: 1.1, lamps: 0.9, night: 0, rays: 0.8, phys: 0.5,
  },
  night: {
    zenith: c(0x04070f), horizon: c(0x16263a), sunCol: c(0xa9c4ff), sunElev: 38, sunAz: 30, sunInt: 0.35, sun: 0.55,
    deep: c(0x02090f), scatter: c(0x0f5258), fog: 0.0006, cloud: 0.85, cloudDark: 0.55, density: 1.6,
    rain: 1.0, lightning: 1.0, sea: 1.6, chop: 0.23, foam: 1.0, exposure: 1.5, lamps: 1.0, night: 1, rays: 0, phys: 0.0,
  },
};

// ---- Graphics ---------------------------------------------------------------
// budget: pixels in the HDR buffer. samples: MSAA. sky: frames between cloud
// bakes. grid: cells along one side of the sea mesh. shadow: sun shadow map.
// trees: metres over which conifers fade out, and the most drawn at once.
// houses: metres over which detailed houses give way to simple ones.
export const QUALITY = [
  { name: 'HIGH', budget: 3.4e6, samples: 4, sky: 2, grid: 448, shadow: 2048, trees: { near: 430, far: 660, max: 28000 }, houses: { near: 330, far: 410 } },
  { name: 'MEDIUM', budget: 1.9e6, samples: 2, sky: 3, grid: 320, shadow: 2048, trees: { near: 260, far: 430, max: 12000 }, houses: { near: 230, far: 300 } },
  { name: 'LOW', budget: 1.0e6, samples: 0, sky: 6, grid: 224, shadow: 1024, trees: { near: 0, far: 1, max: 0 }, houses: { near: 130, far: 180 } },
];

// What the graphics panel changes. sea: 'auto' | 'calm' | 'swell' | 'heavy'.
// hour: null to follow each day's weather, or 0..24 local solar time.
// quality: index into QUALITY.
export const GFX = { sea: 'auto', hour: null, quality: 0 };

export function cloneWeather(w) {
  const o = {};
  for (const k in w) o[k] = w[k].isColor ? w[k].clone() : w[k];
  return o;
}

export function lerpWeather(cur, target, k) {
  for (const key in target) {
    const t = target[key];
    if (t.isColor) cur[key].lerp(t, k);
    else cur[key] += (t - cur[key]) * k;
  }
}

// ---- Days ------------------------------------------------------------------
// pace: boat speed (m/s) the time bonus assumes. base: flat seconds per trap.
const DAYS = [
  { title: 'Dawn at the Rock', weather: 'dawn', traps: 6, spread: 620, pace: 21, base: 5.0 },
  { title: 'Anse du Sud', weather: 'morning', traps: 8, spread: 820, pace: 22.5, base: 4.2 },
  { title: 'Swell off Bonaventure', weather: 'overcast', traps: 10, spread: 1050, pace: 24, base: 3.5 },
  { title: 'Dusk Squall', weather: 'dusk', traps: 12, spread: 1300, pace: 25.5, base: 2.9 },
  { title: 'Night Storm', weather: 'night', traps: 14, spread: 1600, pace: 27, base: 2.4 },
];
const ENDLESS = [
  { title: 'Grey Gale', weather: 'overcast' },
  { title: 'Red Sky Squall', weather: 'dusk' },
  { title: 'Black Water', weather: 'night' },
];

export function dayConfig(n) {
  if (n < DAYS.length) return DAYS[n];
  const e = ENDLESS[(n - DAYS.length) % ENDLESS.length];
  const over = n - DAYS.length + 1;
  return {
    title: e.title,
    weather: e.weather,
    traps: Math.min(MAX_TRAPS, 14 + Math.ceil(over / 2)),
    spread: 1700,
    pace: Math.min(30, 27 + over * 0.5),
    base: Math.max(1.5, 2.4 - over * 0.15),
  };
}

export const RANKS = [
  [0, 'Bait Boy'],
  [600, 'Deckhand'],
  [1500, 'Sternman'],
  [3000, 'Skipper'],
  [5500, 'Highliner'],
  [9000, 'Legend of the Bay'],
];

export function rankFor(cash) {
  let r = RANKS[0][1];
  for (const [min, name] of RANKS) if (cash >= min) r = name;
  return r;
}
