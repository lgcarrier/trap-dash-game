import * as THREE from 'three';
import { WEATHER, cloneWeather } from './config.js';

// Atmosphere: where the sun is, what colour the sky and the haze are, and how
// the light reaches everything else. The cloud bake in sky.js, the ocean, the
// land and every standard material read what this module sets.

const RAD = Math.PI / 180;
export const LATITUDE = 48.52;   // Percé
const DECLINATION = 21.9;        // early June, the heart of the lobster season

// Sun position for a local solar hour (0..24). Azimuth uses the game's own
// convention: degrees from south (+z), positive toward the east (+x).
export function sunFromHour(hour) {
  const phi = LATITUDE * RAD, dec = DECLINATION * RAD, H = (hour - 12) * 15 * RAD;
  const sinE = Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H);
  const compass = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(phi) - Math.tan(dec) * Math.cos(phi)) + Math.PI;
  return { elev: Math.asin(sinE) / RAD, az: 180 - compass / RAD };
}

// ---- Rayleigh and Mie scattering -------------------------------------------------------
// Preetham's analytic daylight model, in the form three.js uses for its Sky
// object, written out here so the cloud bake can call it per direction. The
// output is scene-linear radiance; uSkyGain plays the part of a camera's
// exposure as the sun gets low.
const SKY_SCALE = 0.26, SKY_KNEE = 2.0;
const MIE_COEFF = 0.002, MIE_G = 0.8, RAYLEIGH = 2.2;
const turbidityFor = (cloud) => 2.2 + 4 * cloud;
const BETA_R = [5.804542996261093e-6, 1.3562911419845635e-5, 3.0265902468824876e-5];
const MIE_K = [1.8399918514433978e14, 2.7798023919660528e14, 4.0790479543861094e14];

export const PHYS_SKY_GLSL = /* glsl */ `
uniform vec3 uSkySun;      // the real sun, even when the moon is the light
uniform float uPhys;       // 0 = painted gradient, 1 = scattering model
uniform float uTurbidity;
uniform float uSkyGain;
vec3 physSky(vec3 d) {
  const vec3 BR0 = vec3(5.804542996e-6, 1.356291142e-5, 3.026590247e-5);
  const vec3 MIE = vec3(1.839991851e14, 2.779802392e14, 4.079047954e14);
  float sy = clamp(uSkySun.y, -1.0, 1.0);
  float sunE = 1000.0 * max(0.0, 1.0 - exp(-((1.6110731557 - acos(sy)) / 1.5)));
  float fade = 1.0 - clamp(1.0 - exp(sy), 0.0, 1.0);
  vec3 bR = BR0 * (${RAYLEIGH.toFixed(2)} - (1.0 - fade));
  vec3 bM = MIE * (0.434 * 0.2 * uTurbidity * 1.0e-17 * ${MIE_COEFF.toFixed(4)});
  float za = acos(clamp(d.y, 0.0, 1.0));
  float inv = 1.0 / (cos(za) + 0.15 * pow(93.885 - degrees(za), -1.253));
  vec3 Fex = exp(-(bR * 8400.0 + bM * 1250.0) * inv);
  float ct = dot(d, uSkySun);
  float rP = 0.0596831037 * (1.0 + pow(ct * 0.5 + 0.5, 2.0));
  const float g = ${MIE_G.toFixed(2)};
  float mP = 0.0795774715 * (1.0 - g * g) / pow(1.0 - 2.0 * g * ct + g * g, 1.5);
  vec3 sc = (bR * rP + bM * mP) / (bR + bM);
  vec3 Lin = pow(sunE * sc * (1.0 - Fex), vec3(1.5));
  Lin *= mix(vec3(1.0), pow(sunE * sc * Fex, vec3(0.5)), clamp(pow(1.0 - sy, 5.0), 0.0, 1.0));
  vec3 c = ((Lin + 0.1 * Fex) * 0.04 + vec3(0.0, 0.0003, 0.00075)) * ${SKY_SCALE.toFixed(2)} * uSkyGain;
  // roll off the glare around the sun, keeping its hue; the disc itself is drawn by the dome
  return c * (${SKY_KNEE.toFixed(1)} / (max(c.r, max(c.g, c.b)) + ${SKY_KNEE.toFixed(1)}));
}`;

// The same model on the CPU, for the colours that are not looked up per pixel:
// cloud ambient, rain, spray and the fallback fog colour.
function physSky(dx, dy, dz, sun, turbidity, gain, out) {
  const sy = Math.max(-1, Math.min(1, sun.y));
  const sunE = 1000 * Math.max(0, 1 - Math.exp(-((1.6110731557 - Math.acos(sy)) / 1.5)));
  const fade = 1 - Math.min(1, Math.max(0, 1 - Math.exp(sy)));
  const za = Math.acos(Math.max(0, Math.min(1, dy)));
  const inv = 1 / (Math.cos(za) + 0.15 * Math.pow(93.885 - za / RAD, -1.253));
  const ct = dx * sun.x + dy * sun.y + dz * sun.z;
  const rP = 0.0596831037 * (1 + Math.pow(ct * 0.5 + 0.5, 2));
  const mP = 0.0795774715 * (1 - MIE_G * MIE_G) / Math.pow(1 - 2 * MIE_G * ct + MIE_G * MIE_G, 1.5);
  const k = Math.min(1, Math.max(0, Math.pow(1 - sy, 5)));
  const haze = [0, 0.0003, 0.00075];
  for (let i = 0; i < 3; i++) {
    const bR = BETA_R[i] * (RAYLEIGH - (1 - fade));
    const bM = MIE_K[i] * (0.434 * 0.2 * turbidity * 1e-17 * MIE_COEFF);
    const Fex = Math.exp(-(bR * 8400 + bM * 1250) * inv);
    const sc = (bR * rP + bM * mP) / (bR + bM);
    let Lin = Math.pow(sunE * sc * (1 - Fex), 1.5);
    Lin *= (1 - k) + k * Math.pow(sunE * sc * Fex, 0.5);
    out[i] = ((Lin + 0.1 * Fex) * 0.04 + haze[i]) * SKY_SCALE * gain;
  }
  const roll = SKY_KNEE / (Math.max(out[0], out[1], out[2]) + SKY_KNEE);
  out[0] *= roll; out[1] *= roll; out[2] *= roll;
  return out;
}

const smooth = (a, b, v) => { const t = Math.max(0, Math.min(1, (v - a) / (b - a))); return t * t * (3 - 2 * t); };

// A camera opens up as the light goes: without this the model's dawn is far
// darker than its noon and the picture would sink with it.
function skyGain(elev) {
  const open = 1 + 1.6 * (1 - smooth(4, 30, elev)) + 5 * (1 - smooth(-4, 6, elev)) + 7 * (1 - smooth(-3, 2, elev));
  // the model goes black the moment the sun sets; real dusk fades over half an hour
  return open * (elev > TWILIGHT ? 1 : Math.exp((elev - TWILIGHT) / 2.4));
}
// below this the sky keeps the colours of the last light and only dims
const TWILIGHT = -1.2;

// ---- haze -------------------------------------------------------------------------------
// Sea haze is thickest at the surface and thins with height, so hilltops stand
// clearer than the shore below them. Shared by every custom shader.
export const FOG_GLSL = /* glsl */ `
float seaFog(float dist, float camY, float y, float density) {
  const float H = 170.0;
  float y0 = max(min(camY, y), 0.0), y1 = max(max(camY, y), 0.0);
  float dy = (y1 - y0) / H;
  float a = exp(-y0 / H);
  float avg = dy > 0.02 ? (a - exp(-y1 / H)) / dy : a;
  float x = dist * density;
  return 1.0 - exp(-x * x * avg);
}`;

// Standard materials get the same haze: three's fog chunks are replaced so that
// fog thins with height and takes its colour from the sky behind the object,
// read from the environment map, instead of one flat colour.
let fogInstalled = false;
export function installSeaFog() {
  if (fogInstalled) return;
  fogInstalled = true;
  const C = THREE.ShaderChunk;
  C.fog_pars_vertex = /* glsl */ `
#ifdef USE_FOG
  varying float vFogDepth;
  varying vec3 vFogRay;
#endif`;
  C.fog_vertex = /* glsl */ `
#ifdef USE_FOG
  vFogDepth = - mvPosition.z;
  vFogRay = mvPosition.xyz * mat3( viewMatrix );
#endif`;
  C.fog_pars_fragment = /* glsl */ `
#ifdef USE_FOG
  uniform vec3 fogColor;
  varying float vFogDepth;
  varying vec3 vFogRay;
  #ifdef FOG_EXP2
    uniform float fogDensity;
  #else
    uniform float fogNear;
    uniform float fogFar;
  #endif
  ${FOG_GLSL}
#endif`;
  C.fog_fragment = /* glsl */ `
#ifdef USE_FOG
  #ifdef FOG_EXP2
    float fogFactor = seaFog( length( vFogRay ), cameraPosition.y, cameraPosition.y + vFogRay.y, fogDensity );
  #else
    float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
  #endif
  vec3 fogTint = fogColor;
  #if defined( STANDARD ) && defined( ENVMAP_TYPE_CUBE_UV )
    fogTint = textureCubeUV( envMap, normalize( vec3( vFogRay.x, 0.07 * length( vFogRay.xz ), vFogRay.z ) ), 0.45 ).rgb;
  #endif
  gl_FragColor.rgb = mix( gl_FragColor.rgb, fogTint, fogFactor );
#endif`;
}

// ---- the manager ------------------------------------------------------------------------
const _sun = new THREE.Vector3();
const _rgb = [0, 0, 0];
const _c = new THREE.Color();

export class AtmosphereManager {
  // U: the uniforms shared across the game's shaders. sun: the directional light.
  constructor(scene, sun, U) {
    installSeaFog();
    this.scene = scene;
    this.sun = sun;
    this.U = U;
    this.sky = null;          // set once the Sky exists (it needs these uniforms first)
    this.hour = null;         // null = let each day's weather place the sun
    U.uSkySun = { value: new THREE.Vector3(0, 1, 0) };
    U.uPhys = { value: 1 };
    U.uTurbidity = { value: 5 };
    U.uSkyGain = { value: 1 };
    scene.fog = new THREE.FogExp2(0xffffff, 0.002);
    this._target = cloneWeather(WEATHER.dawn);
    this._target.skyElev = 0; this._target.skyAz = 0; this._target.phys = 1;
  }

  // Turn a weather preset into the target the game eases toward. With an hour
  // set, the sun, the sky colours and the lamps follow the clock and the preset
  // only supplies the weather itself: cloud, rain, sea and haze.
  resolve(base) {
    const t = this._target;
    for (const k in base) { if (base[k].isColor) t[k].copy(base[k]); else t[k] = base[k]; }
    t.skyElev = base.night > 0.5 ? -18 : base.sunElev;
    t.skyAz = base.sunAz;
    t.phys = (base.phys ?? 1) * (1 - base.night);
    if (this.hour === null) return t;

    const s = sunFromHour(this.hour);
    const N = WEATHER.night;
    const night = smooth(-3.5, -10, s.elev);
    const overcast = smooth(0.5, 0.86, base.cloud);
    const turb = turbidityFor(base.cloud);
    const e = Math.max(s.elev, TWILIGHT) * RAD, a = s.az * RAD;
    _sun.set(Math.cos(e) * Math.sin(a), Math.sin(e), Math.cos(e) * Math.cos(a));
    const gain = skyGain(s.elev);
    const sa = Math.atan2(_sun.x, _sun.z);

    physSky(0, 1, 0, _sun, turb, gain, _rgb);
    t.zenith.setRGB(_rgb[0], _rgb[1], _rgb[2]);
    // the horizon away from the sun's own glare
    let r = 0, g = 0, b = 0;
    for (const off of [1.0, -1.0, 2.1, -2.1, 3.14]) {
      physSky(Math.sin(sa + off) * 0.998, 0.06, Math.cos(sa + off) * 0.998, _sun, turb, gain, _rgb);
      r += _rgb[0] / 5; g += _rgb[1] / 5; b += _rgb[2] / 5;
    }
    t.horizon.setRGB(r, g, b);
    // cloud cover greys the sky and takes most of the colour out of it
    for (const c of [t.zenith, t.horizon]) {
      const l = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
      _c.setRGB(l * 0.92, l * 0.98, l * 1.04).multiplyScalar(c === t.zenith ? 1.6 : 0.8);
      c.lerp(_c, overcast * 0.85).lerp(c === t.zenith ? N.zenith : N.horizon, night);
    }

    // sunlight reddens along its long path through the air at dawn and dusk
    const za = Math.acos(Math.max(0, Math.min(1, _sun.y)));
    const inv = 1 / (Math.cos(za) + 0.15 * Math.pow(93.885 - za / RAD, -1.253));
    for (let i = 0; i < 3; i++) _rgb[i] = Math.sqrt(Math.exp(-BETA_R[i] * RAYLEIGH * 8400 * inv));
    const m = Math.max(_rgb[0], 1e-4);
    t.sunCol.setRGB(1, _rgb[1] / m, _rgb[2] / m).lerp(_c.setRGB(0.9, 0.93, 0.95), overcast * 0.7);
    const direct = 3.6 * Math.max(0, 1 - Math.exp(-(s.elev + 1.5) / 7)) * (1 - 0.68 * overcast);
    const moon = smooth(0.5, 1, night);
    t.sun = direct * (1 - moon) + N.sun * moon;
    t.sunCol.lerp(N.sunCol, moon);
    t.sunInt = (1 + 0.3 * (1 - smooth(4, 30, s.elev))) * (1 - 0.7 * overcast) * (1 - night) + N.sunInt * night;
    // below the horizon the moon takes over as the light, from its own place in the sky
    t.sunElev = moon > 0 ? N.sunElev : Math.max(s.elev, 0.5);
    t.sunAz = moon > 0 ? N.sunAz : s.az;
    t.skyElev = s.elev;
    t.skyAz = s.az;
    t.phys = (1 - 0.75 * overcast) * (1 - night);
    t.night = night;
    t.exposure = (0.95 + 0.1 * (1 - smooth(4, 30, s.elev)) + 0.08 * overcast) * (1 - night) + N.exposure * night;
    t.lamps = Math.max(base.rain * 0.4, 1 - smooth(-3, 12, s.elev));
    t.rays = (0.2 + 0.5 * (1 - smooth(4, 30, s.elev))) * smooth(-1, 3, s.elev) * (1 - 0.8 * overcast);
    t.cloudDark = base.cloudDark * (1 - night) + N.cloudDark * night;
    t.deep.copy(base.deep).lerp(N.deep, night);
    t.scatter.copy(base.scatter).lerp(N.scatter, night);
    return t;
  }

  // Push the current (eased) weather into the lights, the fog and the sky.
  // flash: lightning, 0..1. focus: the point the sun's shadow follows.
  apply(wx, flash, focus) {
    const U = this.U, sky = this.sky;
    let e = wx.sunElev * RAD, a = wx.sunAz * RAD;
    U.uSunDir.value.set(Math.cos(e) * Math.sin(a), Math.sin(e), Math.cos(e) * Math.cos(a));
    e = Math.max(wx.skyElev, TWILIGHT) * RAD; a = wx.skyAz * RAD;
    U.uSkySun.value.set(Math.cos(e) * Math.sin(a), Math.sin(e), Math.cos(e) * Math.cos(a));
    U.uPhys.value = wx.phys;
    U.uTurbidity.value = turbidityFor(wx.cloud);
    U.uSkyGain.value = skyGain(wx.skyElev);
    U.uSunInt.value = wx.sunInt;
    U.uCloud.value = wx.cloud;
    U.uCloudDark.value = wx.cloudDark;
    U.uFlash.value = flash;
    if (sky) {
      sky.bakeU.uDensity.value = wx.density;
      sky.bakeU.uSunLight.value = wx.sun * 0.9;
      // what the sea sends back up into the sky cube, as bounce light
      _c.copy(wx.zenith).lerp(wx.horizon, 0.5);
      sky.bakeU.uGround.value.copy(wx.scatter).multiplyScalar(0.25).add(wx.deep).multiply(_c);
      sky.domeU.uNight.value = wx.night;
    }
    const scene = this.scene, sun = this.sun;
    scene.fog.color.copy(wx.horizon).lerp(wx.zenith, 0.25 + 0.35 * wx.cloud);
    scene.fog.density = wx.fog;
    scene.environmentIntensity = 1 + flash * 3;
    sun.color.copy(wx.sunCol);
    sun.intensity = wx.sun;
    sun.target.position.copy(focus);
    sun.position.copy(U.uSunDir.value).multiplyScalar(55).add(focus);
  }
}
