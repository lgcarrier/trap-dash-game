import * as THREE from 'three';
import {
  WEATHER, cloneWeather, lerpWeather, dayConfig, rankFor,
  HAUL_R, HAUL_TIME, COMBO_WINDOW, MAX_TIME, BOAT, QUALITY, GFX,
} from './config.js';
import { Waves } from './waves.js';
import { OceanSystem, createRain, applySeaState, SEA_STATES } from './OceanSystem.js';
import { AtmosphereManager } from './AtmosphereManager.js';
import { GfxPanel } from './gfxpanel.js';
import { Sky } from './sky.js';
import { Post } from './post.js';
import { loadGeo, PLACES } from './geo.js';
import { Terrain } from './terrain.js';
import { Boat, makeTrapMesh } from './boat.js';
import { World } from './world.js';
import { Particles } from './fx.js';
import { Sfx } from './audio.js';
import { Hud } from './hud.js';

const BEST_KEY = 'trapdash.best';
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const rand = (n) => Math.floor(Math.random() * n);

// ---------------------------------------------------------------------------
// Renderer and scene
// ---------------------------------------------------------------------------
const canvas = document.getElementById('game');
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
} catch (err) {
  const f = document.getElementById('fatal');
  f.hidden = false;
  f.textContent = 'Trap Dash needs WebGL, and this browser could not start it.';
  throw err;
}
renderer.toneMapping = THREE.NoToneMapping; // tone mapping happens in the post pass
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(62, 1, 0.8, 30000);

// the real coast of Percé: elevation tiles and the outline of the Rock
const startButton = document.getElementById('btn-start');
startButton.disabled = true;
startButton.textContent = 'CHARTING THE COAST…';
const geo = await loadGeo();

const wx = cloneWeather(WEATHER.dawn);
let wxTarget = WEATHER.dawn;

const waves = new Waves();
// uniforms shared by the sky, the ocean and anything else that follows the weather
const U = {
  uTime: { value: 0 },
  uZenith: { value: wx.zenith },
  uHorizon: { value: wx.horizon },
  uSunCol: { value: wx.sunCol },
  uSunDir: { value: new THREE.Vector3(0, 1, 0) },
  uSunInt: { value: 1 },
  uCloud: { value: 0.3 },
  uCloudDark: { value: 0.6 },
  uFlash: { value: 0 },
  uWaveA: { value: waves.uA },
  uWaveB: { value: waves.uB },
  uPinch: { value: waves.q },
};
const sun = new THREE.DirectionalLight(0xffffff, 2);
// the atmosphere owns the sun, the fog and the sky model; the Sky bakes its clouds from them
const atmos = new AtmosphereManager(scene, sun, U);
Object.assign(wx, { skyElev: wx.sunElev, skyAz: wx.sunAz });
const sky = new Sky(renderer, scene, U);
atmos.sky = sky;
U.uSkyTex = { value: sky.cube.texture };
const ocean = new OceanSystem(renderer, U, wx, sky, geo);
scene.add(ocean.mesh);
const rain = createRain();
scene.add(rain.mesh);
const post = new Post(renderer);

sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.left = sun.shadow.camera.bottom = -11;
sun.shadow.camera.right = sun.shadow.camera.top = 11;
sun.shadow.camera.near = 1;
sun.shadow.camera.far = 120;
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.03;
// lightning lights the scene from wherever the bolt struck
const boltLight = new THREE.DirectionalLight(0xa8c4ff, 0);
scene.add(sun, sun.target, boltLight);

const boat = new Boat(scene, waves);
const terrain = new Terrain(scene, geo, U, renderer);
const world = new World(scene, waves, geo);
waves.shore = geo.shore;
boat.clearance = (x, z) => geo.clearance(x, z);
// cast off from the end of the Percé wharf
{
  const [sx, sz] = PLACES.wharfShore, [ex, ez] = PLACES.wharfEnd;
  const l = Math.hypot(ex - sx, ez - sz), dx = (ex - sx) / l, dz = (ez - sz) / l;
  const x = ex + dx * 60 + dz * 14, z = ez + dz * 60 - dx * 14;
  // bow toward the Rock, so the first thing in view is the sunrise behind it
  const c = geo.rock.toWorld(geo.rock.length * 0.5, 0, [0, 0]);
  boat.start = { x, z, heading: Math.atan2(c[0] - x, c[1] - z) };
  boat.reset();
}
world.writeRocks(ocean.uniforms.uRocks.value);
const particles = new Particles(scene);
const sfx = new Sfx();
const hud = new Hud();

// ---- the big pointer arrow above the boat ----
const arrow = (() => {
  const s = new THREE.Shape();
  s.moveTo(0, 2.3); s.lineTo(1.6, 0.3); s.lineTo(0.65, 0.3); s.lineTo(0.65, -1.9);
  s.lineTo(-0.65, -1.9); s.lineTo(-0.65, 0.3); s.lineTo(-1.6, 0.3); s.closePath();
  const geo = new THREE.ExtrudeGeometry(s, { depth: 0.5, bevelEnabled: false });
  geo.translate(0, 0, -0.25);
  geo.rotateX(Math.PI / 2); // lie flat, pointing along +Z
  const mat = new THREE.MeshBasicMaterial({ color: 0x4dff6a, fog: false });
  const mesh = new THREE.Mesh(geo, mat);
  const edge = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0x06121c, fog: false, side: THREE.BackSide }));
  edge.scale.set(1.12, 1.5, 1.08);
  const spin = new THREE.Group();
  spin.add(mesh, edge);
  const tilt = new THREE.Group();
  tilt.rotation.order = 'YXZ';
  tilt.add(spin);
  tilt.visible = false;
  scene.add(tilt);
  return { tilt, spin, mat };
})();

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------
let ready = false;   // true once the coast is built and the first frame is lit
const keys = new Set();
const touch = { steer: 0, throttle: 0, boost: false };
const input = { steer: 0, throttle: 0, boost: false };
const GAME_KEYS = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'];

addEventListener('keydown', (e) => {
  if (GAME_KEYS.includes(e.code)) e.preventDefault();
  if (e.repeat) return;
  keys.add(e.code);
  if (e.code === 'KeyM') sfx.toggleMute();
  if (e.code === 'KeyG') cycleQuality();
  if (e.code === 'KeyO') panel.toggle();
  if (e.code === 'KeyP' || e.code === 'Escape') togglePause();
  if (e.code === 'Enter' || e.code === 'Space') {
    // a held boost key must not skip the results screen
    if (!ready) return;
    if (game.mode === 'title' || (game.mode === 'over' && performance.now() - game.overAt > 1200)) startRun();
    else if (game.mode === 'paused') togglePause();
  }
});
addEventListener('keyup', (e) => keys.delete(e.code));
addEventListener('blur', () => { keys.clear(); if (game.mode === 'play') togglePause(); });

function readInput() {
  const k = (...codes) => codes.some((c) => keys.has(c));
  const thr = (k('KeyW', 'ArrowUp') ? 1 : 0) - (k('KeyS', 'ArrowDown') ? 1 : 0);
  const st = (k('KeyD', 'ArrowRight') ? 1 : 0) - (k('KeyA', 'ArrowLeft') ? 1 : 0);
  input.throttle = clamp(thr + touch.throttle, -1, 1);
  input.steer = clamp(st + touch.steer, -1, 1);
  input.boost = k('Space', 'ShiftLeft', 'ShiftRight') || touch.boost;
}

// touch: a stick for the helm and a boost button
if (matchMedia('(pointer: coarse)').matches) {
  document.getElementById('touch').hidden = false;
  const stick = document.getElementById('stick'), knob = document.getElementById('stick-knob');
  let pid = null;
  const move = (e) => {
    const r = stick.getBoundingClientRect();
    let x = (e.clientX - (r.left + r.width / 2)) / (r.width / 2);
    let y = (e.clientY - (r.top + r.height / 2)) / (r.height / 2);
    const l = Math.hypot(x, y);
    if (l > 1) { x /= l; y /= l; }
    knob.style.transform = `translate(${x * 40}px, ${y * 40}px)`;
    touch.steer = Math.abs(x) > 0.15 ? x : 0;
    touch.throttle = Math.abs(y) > 0.15 ? -y : 0;
  };
  const end = () => { pid = null; touch.steer = touch.throttle = 0; knob.style.transform = ''; };
  stick.addEventListener('pointerdown', (e) => { pid = e.pointerId; stick.setPointerCapture(pid); move(e); });
  stick.addEventListener('pointermove', (e) => { if (e.pointerId === pid) move(e); });
  stick.addEventListener('pointerup', end);
  stick.addEventListener('pointercancel', end);
  const bb = document.getElementById('btn-boost');
  bb.addEventListener('pointerdown', () => { touch.boost = true; });
  bb.addEventListener('pointerup', () => { touch.boost = false; });
  bb.addEventListener('pointercancel', () => { touch.boost = false; });
}

document.getElementById('btn-start').addEventListener('click', () => startRun());
document.getElementById('btn-again').addEventListener('click', () => startRun());
document.getElementById('btn-resume').addEventListener('click', () => togglePause());

// ---------------------------------------------------------------------------
// Game state
// ---------------------------------------------------------------------------
const game = {
  mode: 'title',       // title | play | paused | over
  day: 0, cfg: dayConfig(0),
  time: 0, cash: 0, lobsters: 0, traps: 0,
  done: 0, total: 0,
  combo: 1, comboT: 0,
  readyT: 0, clearT: 0,
  shake: 0, lastSecond: 0,
  overAt: 0,
  best: Number(localStorage.getItem(BEST_KEY)) || 0,
  clock: 0,
};
hud.setBest(game.best);

const flying = [];   // traps in the air between the water and the deck
let target = null;   // nearest trap still set
let camYaw = boat.heading, orbit = 0;
let flashT = 99, boltT = 6, wasBoosting = false, wet = 0, weatherShift = 1;

function startRun() {
  sfx.init();
  game.cash = game.lobsters = game.traps = 0;
  game.combo = 1; game.comboT = 0; game.clearT = 0;
  hud.shownCash = 0;
  boat.reset();
  for (const f of flying) scene.remove(f.mesh);
  flying.length = 0;
  camYaw = boat.heading;
  game.mode = 'play';
  hud.showScreen(null);
  hud.showHud(true);
  startDay(0);
  canvas.focus();
}

function startDay(n) {
  const cfg = dayConfig(n);
  game.day = n;
  game.cfg = cfg;
  wxTarget = WEATHER[cfg.weather];
  boat.clearStack();
  world.spawnTraps(cfg, n, boat.pos);
  game.total = world.traps.length;
  game.done = 0;
  const first = nearestTrap(boat.pos.x, boat.pos.z);
  game.time = 10 + first.dist / cfg.pace;
  game.readyT = 1.5;
  game.clearT = 0;
  game.lastSecond = Math.ceil(game.time);
  hud.setDay(n + 1, cfg.title, game.total);
  hud.banner(`DAY ${n + 1}`, cfg.title, `${game.total} traps to haul`, 2300);
}

function nearestTrap(x, z, except = null) {
  let best = null, bd = Infinity;
  for (const t of world.traps) {
    if (t.state !== 'set' || t === except) continue;
    const d = Math.hypot(t.x - x, t.z - z);
    if (d < bd) { bd = d; best = t; }
  }
  return { trap: best, dist: bd };
}

function collect(trap) {
  trap.state = 'done';
  trap.progress = 0;
  game.done++;
  game.traps++;
  game.combo = game.comboT > 0 ? Math.min(5, game.combo + 1) : 1;
  game.comboT = COMBO_WINDOW;

  const lob = trap.golden ? 8 + rand(5) : 2 + rand(4);
  const flyby = boat.speed > BOAT.maxSpeed * 0.62;
  const gain = lob * 10 * game.combo + (flyby ? 40 * game.combo : 0);
  game.cash += gain;
  game.lobsters += lob;
  boat.boost = Math.min(1, boat.boost + 0.45);
  game.shake = Math.max(game.shake, 0.3);

  const wy = waves.height(trap.x, trap.z);
  particles.burst(trap.x, wy + 0.2, trap.z, 90, 6.5, 0.4);
  const mesh = makeTrapMesh();
  mesh.position.set(trap.x, wy - 1, trap.z);
  scene.add(mesh);
  flying.push({ mesh, from: mesh.position.clone(), t: 0 });
  sfx.haul(game.combo, trap.golden);

  const next = nearestTrap(trap.x, trap.z);
  if (next.trap) {
    const bonus = Math.round(game.cfg.base + next.dist / game.cfg.pace + (trap.golden ? 3 : 0));
    game.time = Math.min(MAX_TIME, game.time + bonus);
    game.lastSecond = Math.ceil(game.time);
    hud.toast(`+${bonus} SEC`);
    hud.bumpTimer();
  }
  hud.toast(`${lob} lobsters  +$${gain}`, 'small');
  if (trap.golden) hud.toast('BLUE LOBSTER!', 'gold');
  else if (game.combo > 1) hud.toast(`HOT STREAK x${game.combo}`, 'hot');
  else if (flyby) hud.toast('FLY-BY!', 'hot');

  if (!next.trap) dayClear();
}

function dayClear() {
  const bonus = Math.floor(game.time) * 15;
  game.cash += bonus;
  game.clearT = 3.4;
  sfx.dayClear();
  hud.banner('ALL TRAPS HAULED', 'Day clear!', `Time bonus +$${bonus}`, 3200);
}

function gameOver() {
  game.mode = 'over';
  game.overAt = performance.now();
  const newBest = game.cash > game.best;
  if (newBest) {
    game.best = game.cash;
    try { localStorage.setItem(BEST_KEY, String(game.best)); } catch { /* private mode */ }
  }
  hud.setBest(game.best);
  hud.hideBanner();
  hud.showHud(false);
  arrow.tilt.visible = false;
  sfx.gameOver();
  hud.gameOver({
    rank: rankFor(game.cash), cash: game.cash, lobsters: game.lobsters,
    traps: game.traps, day: game.day + 1, best: game.best, newBest,
  });
}

function togglePause() {
  if (game.mode === 'play') { game.mode = 'paused'; hud.showScreen('pause'); }
  else if (game.mode === 'paused') { game.mode = 'play'; hud.showScreen(null); canvas.focus(); }
}

// ---------------------------------------------------------------------------
// Per-frame updates
// ---------------------------------------------------------------------------
const _v = new THREE.Vector3();
const _c = new THREE.Color();
const WHITE = new THREE.Color(1, 1, 1);
// brighter than white so the arrow glows through the bloom
const ARROW_COLORS = [new THREE.Color(0x4dff6a), new THREE.Color(0xffd23f), new THREE.Color(0xff3b3b)].map((col) => col.multiplyScalar(2.2));
let sprayAcc = 0, mistAcc = 0;
const _wave = { y: 0, nx: 0, ny: 1, nz: 0 };

function applyWeather(dt) {
  const k = 1 - Math.exp(-dt * 0.8);
  // the day's weather, with whatever the graphics panel overrides: clock and sea state
  const goal = applySeaState(atmos.resolve(wxTarget), GFX.sea);
  lerpWeather(wx, goal, k);
  weatherShift = Math.abs(wx.cloud - goal.cloud) + (Math.abs(wx.sunElev - goal.sunElev) + Math.abs(wx.skyElev - goal.skyElev)) * 0.02
    + Math.abs(wx.night - goal.night) + Math.abs(wx.phys - goal.phys);

  // lightning
  if (wx.lightning > 0.05) {
    boltT -= dt;
    if (boltT <= 0) {
      boltT = (4 + Math.random() * 9) / wx.lightning;
      flashT = 0;
      const a = Math.random() * Math.PI * 2;
      sky.domeU.uBoltDir.value.set(Math.sin(a), 0, Math.cos(a));
      boltLight.position.set(Math.sin(a) * 100, 60, Math.cos(a) * 100);
      sfx.thunder(0.3 + Math.random() * 1.4);
    }
  }
  flashT += dt;
  const flash = Math.max(Math.exp(-flashT * 9), flashT > 0.16 ? 0.8 * Math.exp(-(flashT - 0.16) * 10) : 0);

  atmos.apply(wx, flash, boat.pos);
  boltLight.intensity = flash * 5;
  boltLight.target = sun.target;

  waves.setScale(wx.sea);
  boat.setLamps(wx.lamps, wx.rain);
  rain.uniforms.uOpacity.value = wx.rain;
  rain.uniforms.uColor.value.copy(wx.horizon).lerp(wx.zenith, 0.5).multiplyScalar(1.6).addScalar(flash * 1.5);
  _c.copy(wx.sunCol).multiplyScalar(wx.sun * 0.12);
  particles.uniforms.uTint.value.copy(wx.horizon).lerp(wx.zenith, 0.4).multiplyScalar(1.1).add(_c).addScalar(flash * 0.8);

  terrain.update(wx, scene.fog.color, flash, camera);

  const ou = ocean.uniforms;
  ou.uFogDensity.value = wx.fog;
  ou.uFoam.value = wx.foam;
  ou.uBreak.value = 1 - waves.fold * (2.6 - 1.4 * wx.foam);
  ou.uBreakW.value = Math.max(0.02, waves.fold * 1.1);
  ou.uInvHs.value = 1 / Math.max(0.2, waves.rms * 2);
  ou.uSunLight.value = wx.sun;
  ou.uRain.value = wx.rain;
  ou.uLamp.value = wx.lamps;

  // water on the lens: steady in rain, a splash when the bow digs in or we hit something
  wet = Math.max(wet - dt * 0.25, wx.rain * 0.4);
  post.u.uWet.value = wet;
  post.u.uFlash.value = flash;
  post.u.uExposure.value = wx.exposure;
}

function updatePlay(dt) {
  if (game.clearT > 0) {
    game.clearT -= dt;
    if (game.clearT <= 0) startDay(game.day + 1);
  } else if (game.readyT > 0) {
    game.readyT -= dt;
    if (game.readyT <= 0) sfx.go();
  } else {
    game.time -= dt;
    const sec = Math.ceil(game.time);
    if (sec !== game.lastSecond) {
      game.lastSecond = sec;
      if (sec <= 10 && sec > 0) sfx.tick(sec <= 3);
    }
    if (game.time <= 0) { game.time = 0; gameOver(); return; }
  }

  if (game.comboT > 0) {
    game.comboT -= dt;
    if (game.comboT <= 0) game.combo = 1;
  }

  // hauling
  const near = nearestTrap(boat.pos.x, boat.pos.z);
  target = near.trap;
  let haulP = 0;
  for (const t of world.traps) {
    if (t.state !== 'set') continue;
    if (t === target && near.dist < HAUL_R) t.progress += dt / HAUL_TIME;
    else t.progress = Math.max(0, t.progress - dt * 1.5);
  }
  if (target) {
    haulP = target.progress;
    ocean.uniforms.uHaul.value.set(target.x, target.z, clamp(haulP, 0, 1), 0);
    if (target.progress >= 1) { collect(target); haulP = 0; target = nearestTrap(boat.pos.x, boat.pos.z).trap; }
  } else {
    ocean.uniforms.uHaul.value.set(0, 0, 0, 0);
  }

  // HUD
  hud.setTimer(game.time);
  hud.setTraps(game.done);
  hud.setScore(game.cash, game.lobsters, dt);
  hud.setCombo(game.combo, game.comboT / COMBO_WINDOW);
  hud.setSpeed(Math.abs(boat.speed) * 1.94);
  hud.setBoost(boat.boost, boat.boosting);
  hud.setHaul(haulP);
  hud.setWarn(boat.outside);
  let urgency = 0;
  if (target) {
    const d = Math.hypot(target.x - boat.pos.x, target.z - boat.pos.z);
    const margin = game.time - d / 22;
    urgency = margin > 4 ? 0 : margin > 0 ? 1 : 2;
    hud.setTarget(d, urgency);
  } else hud.setTarget(null, 0);
  updateArrow(urgency);
  hud.drawRadar(boat, world, target, game.clock, geo);
}

function updateArrow(urgency) {
  if (!target) { arrow.tilt.visible = false; return; }
  const dx = target.x - boat.pos.x, dz = target.z - boat.pos.z;
  const d = Math.hypot(dx, dz);
  arrow.tilt.visible = d > HAUL_R * 1.6;
  arrow.tilt.position.set(boat.pos.x, boat.pos.y + 6.3 + Math.sin(game.clock * 4) * 0.18, boat.pos.z);
  arrow.tilt.rotation.set(-0.85, camYaw, 0);
  arrow.spin.rotation.y = Math.atan2(dx, dz) - camYaw;
  const pulse = 0.5 + 0.04 * Math.sin(game.clock * 7);
  arrow.spin.scale.setScalar(pulse);
  // keep the glow steady as the exposure changes between day and night
  arrow.mat.color.copy(ARROW_COLORS[urgency]).multiplyScalar(1 / wx.exposure);
}

function updateFx(dt) {
  const fx = Math.sin(boat.heading), fz = Math.cos(boat.heading);
  const rx = -fz, rz = fx;
  const sp = Math.abs(boat.speed);
  if (sp > 4) {
    // sheets of spray peeling off both sides of the bow, plus finer mist that hangs in the air
    sprayAcc += sp * dt * (boat.boosting ? 7 : 4);
    const bx = boat.pos.x + fx * 4.4, bz = boat.pos.z + fz * 4.4;
    const by = waves.height(bx, bz) + 0.2;
    while (sprayAcc >= 1) {
      sprayAcc -= 1;
      const side = Math.random() < 0.5 ? 1 : -1;
      const out = 2 + Math.random() * 4.5;
      const mist = Math.random() < 0.12;
      particles.emit(bx + rx * side * (0.8 + Math.random() * 0.5), by, bz + rz * side * (0.8 + Math.random() * 0.5),
        rx * side * out + fx * sp * 0.5, (mist ? 1.5 : 2.4) + Math.random() * 3 + sp * 0.07, rz * side * out + fz * sp * 0.5,
        mist ? 1.3 + Math.random() : 0.5 + Math.random() * 0.5,
        mist ? 0.9 + Math.random() * 0.8 : 0.14 + Math.random() * 0.24,
        mist ? 1.5 : 9.8, mist ? 0.045 : 0.6, mist ? 1.6 : 0.9);
    }
  }
  // spindrift: in a blow, the wind tears the tops off the waves near the camera
  if (wx.foam > 0.55) {
    mistAcc += dt * (wx.foam - 0.5) * 16;
    while (mistAcc >= 1) {
      mistAcc -= 1;
      const a = Math.random() * 6.28, d = 8 + Math.random() * 45;
      const mx = camera.position.x + Math.sin(a) * d, mz = camera.position.z + Math.cos(a) * d;
      const s = waves.sample(mx, mz, _wave);
      if (s.y < waves.rms * 0.9) continue;   // only off the crests
      particles.emit(mx, s.y + 0.2, mz, 9 + Math.random() * 6, 0.6 + Math.random() * 1.2, 4 + Math.random() * 3,
        1.2 + Math.random() * 1.2, 1.2 + Math.random() * 1.6, 0.6, 0.035, 2.0);
    }
  }
  if (boat.bump > 3) {
    particles.burst(boat.pos.x + fx * 3, boat.pos.y + 0.5, boat.pos.z + fz * 3, 70, 5, 0.4);
    game.shake = Math.max(game.shake, clamp(boat.bump / 20, 0.3, 1));
    wet = Math.max(wet, 0.8);
    sfx.crash(boat.bump);
  }
  if (boat.boosting && !wasBoosting) sfx.boost();
  wasBoosting = boat.boosting;

  // hauled traps fly up out of the water and onto the stack
  for (let i = flying.length - 1; i >= 0; i--) {
    const f = flying[i];
    f.t += dt / 0.6;
    if (f.t >= 1) {
      scene.remove(f.mesh);
      flying.splice(i, 1);
      boat.addTrapToStack();
      continue;
    }
    boat.nextSlotWorld(_v);
    const e = f.t * f.t * (3 - 2 * f.t);
    f.mesh.position.lerpVectors(f.from, _v, e);
    f.mesh.position.y += Math.sin(f.t * Math.PI) * 4.5;
    f.mesh.rotation.set(f.t * 5, f.t * 3, 0);
  }
  particles.update(dt);
}

function updateCamera(dt) {
  const sp = clamp(boat.speed / BOAT.maxSpeed, 0, 1.5);
  const playing = game.mode === 'play' || game.mode === 'paused';
  let dist, height, fov;
  if (playing) {
    let dy = boat.heading - camYaw;
    dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    camYaw += dy * Math.min(1, dt * 2.6);
    dist = 9.6 + sp * 2.2; height = 4.4 + sp * 0.5;
    fov = 58 + sp * 9 + (boat.boosting ? 7 : 0);
  } else {
    orbit += dt * 0.12;
    camYaw = boat.heading + 2.4 + orbit;
    dist = 15.5; height = 3.4; fov = 40;
  }
  const cx = Math.sin(camYaw), cz = Math.cos(camYaw);
  _v.set(boat.pos.x - cx * dist, boat.pos.y * 0.5 + height, boat.pos.z - cz * dist);
  const k = playing ? Math.min(1, dt * 7) : 1;
  camera.position.lerp(_v, k);
  // never let a wave swallow the camera
  const floor = waves.height(camera.position.x, camera.position.z) + 1.6;
  if (camera.position.y < floor) camera.position.y = floor;
  if (game.shake > 0) {
    game.shake = Math.max(0, game.shake - dt * 1.8);
    const s = game.shake * game.shake * 0.9;
    camera.position.x += (Math.random() - 0.5) * s;
    camera.position.y += (Math.random() - 0.5) * s;
  }
  camera.lookAt(boat.pos.x + cx * 7, boat.pos.y * 0.5 + 2.6, boat.pos.z + cz * 7);
  if (Math.abs(camera.fov - fov) > 0.01) {
    camera.fov += (fov - camera.fov) * Math.min(1, dt * 4);
    camera.updateProjectionMatrix();
  }
}

// Graphics settings: quality preset, sea state and time of day. They live in
// GFX (config.js), are remembered between visits, and can be changed from the
// panel, the G key, or window.__trapdash.setGfx({ ... }).
const GFX_KEY = 'trapdash.gfx';
try {
  const saved = JSON.parse(localStorage.getItem(GFX_KEY) || 'null');
  if (saved) {
    if (saved.sea === 'auto' || SEA_STATES[saved.sea]) GFX.sea = saved.sea;
    if (saved.hour === null || (typeof saved.hour === 'number' && saved.hour >= 0 && saved.hour <= 24)) GFX.hour = saved.hour;
    if (QUALITY[saved.quality]) GFX.quality = saved.quality;
  } else {
    GFX.quality = Math.min(2, Math.max(0, Number(localStorage.getItem('trapdash.quality')) || 0));
  }
} catch { /* private mode, or settings from an older version */ }

function setGfx(patch = {}) {
  if (patch.sea !== undefined && (patch.sea === 'auto' || SEA_STATES[patch.sea])) GFX.sea = patch.sea;
  if (patch.hour !== undefined) GFX.hour = patch.hour === null ? null : clamp(Number(patch.hour) || 0, 0, 24);
  if (patch.quality !== undefined && QUALITY[patch.quality]) GFX.quality = patch.quality;
  try { localStorage.setItem(GFX_KEY, JSON.stringify(GFX)); } catch { /* private mode */ }
  atmos.hour = GFX.hour;
  if (patch.quality !== undefined) resize();
  panel.sync();
  return GFX;
}
function cycleQuality() {
  setGfx({ quality: (GFX.quality + 1) % QUALITY.length });
  hud.toast(`GRAPHICS: ${QUALITY[GFX.quality].name}`, 'small');
}

function resize() {
  const w = innerWidth, h = innerHeight;
  const q = QUALITY[GFX.quality];
  post.setSamples(q.samples);
  sky.every = q.sky;
  ocean.setQuality(q);
  terrain.setQuality(q);
  if (sun.shadow.mapSize.x !== q.shadow) {
    sun.shadow.mapSize.set(q.shadow, q.shadow);
    sun.shadow.map?.dispose();
    sun.shadow.map = null;
  }
  // cap the pixel count: the HDR buffer with MSAA is the main GPU cost
  let pr = Math.min(devicePixelRatio || 1, 2);
  const budget = q.budget;
  if (w * h * pr * pr > budget) pr = Math.sqrt(budget / (w * h));
  renderer.setPixelRatio(pr);
  renderer.setSize(w, h, false);
  post.setSize(renderer.domElement.width, renderer.domElement.height);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
const panel = new GfxPanel(GFX, QUALITY, setGfx);
atmos.hour = GFX.hour;
addEventListener('resize', resize);
resize();

// light the scene once before the first frame so no sky face starts out black
applyWeather(0);
sky.bakeAll();
ready = true;
startButton.disabled = false;
startButton.textContent = 'CAST OFF';

const IDLE = { steer: 0, throttle: 0, boost: false };
const TITLE_HELM = { steer: 0.05, throttle: 0.35, boost: false };
let last = performance.now();

function tick(dt, render = true) {
  if (game.mode !== 'paused') {
    game.clock += dt;
    waves.time = game.clock;
    U.uTime.value = game.clock;
    rain.uniforms.uTime.value = game.clock;
    post.u.uBloom.value = 0.055;
    applyWeather(dt);
    readInput();
    const helm = game.mode === 'play' ? input : game.mode === 'title' ? TITLE_HELM : IDLE;
    boat.update(dt, helm, world.rocks);
    if (game.mode === 'play') updatePlay(dt);
    else target = null;
    world.update(dt, game.clock, wx.lamps, target, boat.pos, camera);
    updateFx(dt);
    updateCamera(dt);

    const ou = ocean.uniforms;
    ocean.mesh.position.set(boat.pos.x, 0, boat.pos.z);
    ou.uCenter.value.set(boat.pos.x, boat.pos.z);
    ou.uBoat.value.copy(boat.pos);
    boat.writeTrail(ou.uTrail.value);
    world.writeTraps(ou.uTraps.value, target, game.clock);
    ou.uBoatDir.value.set(Math.sin(boat.heading), Math.cos(boat.heading));
    ou.uBoatSpeed.value = boat.speed;
    for (let i = 0; i < 3; i++) boat.group.localToWorld(ou.uLamps.value[i].copy(boat.lampLocal[i]));
    if (render) {
      ocean.update(wx.chop);
      sky.update(dt, camera, weatherShift > 0.02);
    }
    sfx.setAmbience(wx.sea, wx.rain, game.mode === 'play');
    if (game.mode === 'play') sfx.setEngine(boat.speed / BOAT.maxSpeed, input.throttle, boat.boosting);
  }
  if (render) post.render(scene, camera, { time: game.clock, sunDir: U.uSunDir.value, rays: wx.rays * (1 - wx.night) });
}

function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  tick(dt);
}
requestAnimationFrame(frame);

// handy for poking at the game from the console
window.__trapdash = {
  game, boat, world, waves, wx, camera, keys, renderer, scene, sky, ocean, post, geo, terrain, atmos, startRun, startDay,
  gfx: GFX, setGfx,
  step(n = 60, dt = 1 / 60, render = true) { for (let i = 0; i < n; i++) tick(dt, render && i === n - 1); },
};
