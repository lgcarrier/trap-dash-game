import * as THREE from 'three';
import { WAVE_GLSL, WIND_DIR, seeded } from './waves.js';
import { MAX_TRAPS, HAUL_R } from './config.js';
import { fullscreenPass, renderPass } from './post.js';
import { FOG_GLSL } from './AtmosphereManager.js';

// The sea: a grid that is dense under the boat and stretches to the horizon,
// moved by the Gerstner trains of waves.js (the same ones the boat floats on)
// and shaded with two cascades of finer waves, Fresnel reflection of the sky,
// light scattered back through the crests, and foam from breaking crests, the
// shore, rocks and the boat's wake.

// Sea states the player can force from the graphics panel. 'auto' leaves the
// day's weather in charge. sea: swell height, chop: slope of the wind waves,
// foam: how readily crests break.
export const SEA_STATES = {
  calm: { sea: 0.3, chop: 0.065, foam: 0.1 },
  swell: { sea: 0.95, chop: 0.15, foam: 0.55 },
  heavy: { sea: 1.65, chop: 0.235, foam: 1.0 },
};
export function applySeaState(weather, state) {
  const s = SEA_STATES[state];
  if (s) { weather.sea = s.sea; weather.chop = s.chop; weather.foam = s.foam; }
  return weather;
}

export const NT = 28;  // wake trail points
export const NR = 20;  // rocks that get a foam collar
const MODES = 56;      // wave modes summed into each detail cascade
const SPAN1 = 61.0;    // metres covered by one tile of the chop cascade
const SPAN2 = 9.7;     // metres covered by one tile of the ripple cascade

// ---- detail cascades -----------------------------------------------------------
// Each cascade is a tiling patch of sea built by summing wave modes whose
// wavelengths divide the tile exactly. It is redrawn every frame into a small
// float texture: rg = slope, b = crest convergence (whitecaps), a = height.
const CASCADE_FRAG = /* glsl */ `
varying vec2 vUv;
uniform vec4 uM[${MODES}];    // kx, kz, amplitude, omega
uniform vec2 uP[${MODES}];    // phase, |k|
uniform float uTime, uSpan, uAmp;
void main() {
  vec2 p = vUv * uSpan;
  vec2 slope = vec2(0.0);
  float h = 0.0, conv = 0.0;
  for (int i = 0; i < ${MODES}; i++) {
    vec4 m = uM[i];
    float ph = dot(m.xy, p) - m.w * uTime + uP[i].x;
    float s = sin(ph), c = cos(ph);
    h += m.z * c;
    slope -= m.z * m.xy * s;
    conv += m.z * uP[i].y * c;
  }
  gl_FragColor = vec4(slope * uAmp, conv * uAmp, h * uAmp);
}`;

class Cascade {
  constructor(renderer, span, nMin, nMax, seed, timeUniform) {
    this.renderer = renderer;
    const rnd = seeded(seed);
    const M = [], P = [];
    let variance = 0;
    const wind = Math.atan2(WIND_DIR.x, WIND_DIR.y);
    for (let i = 0; i < MODES; i++) {
      let ix = 0, iz = 0, n = 0;
      do {
        const mag = nMin * Math.pow(nMax / nMin, rnd());
        const ang = wind + (rnd() + rnd() + rnd() - 1.5) * 1.5;
        ix = Math.round(Math.sin(ang) * mag);
        iz = Math.round(Math.cos(ang) * mag);
        n = Math.hypot(ix, iz);
      } while (n < nMin * 0.8);
      const kx = (2 * Math.PI * ix) / span, kz = (2 * Math.PI * iz) / span;
      const k = Math.hypot(kx, kz);
      const amp = Math.pow(k, -1.55) * (0.6 + rnd() * 0.8);
      variance += (amp * k) ** 2 * 0.5;
      M.push(new THREE.Vector4(kx, kz, amp, Math.sqrt(9.81 * k)));
      P.push(new THREE.Vector2(rnd() * Math.PI * 2, k));
    }
    // normalise so the cascade has unit rms slope; uAmp then sets the sea state
    const norm = 1 / Math.sqrt(variance);
    for (const m of M) m.z *= norm;
    this.rt = new THREE.WebGLRenderTarget(256, 256, {
      type: THREE.HalfFloatType, depthBuffer: false, generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
      wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping,
    });
    this.rt.texture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    this.u = { uM: { value: M }, uP: { value: P }, uTime: timeUniform, uSpan: { value: span }, uAmp: { value: 0.1 } };
    this.pass = fullscreenPass(CASCADE_FRAG, this.u);
  }
  render(amp) {
    this.u.uAmp.value = amp;
    renderPass(this.renderer, this.pass, this.rt);
  }
}

// ---- foam pattern, baked once --------------------------------------------------
const FOAM_FRAG = /* glsl */ `
varying vec2 vUv;
vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}
float vnoise(vec2 p, float freq) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash22(mod(i, freq)).x, b = hash22(mod(i + vec2(1., 0.), freq)).x;
  float c = hash22(mod(i + vec2(0., 1.), freq)).x, d = hash22(mod(i + vec2(1., 1.), freq)).x;
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
float fbm(vec2 uv, float freq) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 5; i++) { s += a * vnoise(uv * freq, freq); freq *= 2.0; a *= 0.5; }
  return s;
}
// distance to the nearest and second nearest feature point, tiling at freq
vec2 worley(vec2 uv, float freq) {
  vec2 p = uv * freq, id = floor(p), f = fract(p);
  float d1 = 9.0, d2 = 9.0;
  for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) {
    vec2 o = vec2(float(x), float(y));
    vec2 r = o + hash22(mod(id + o, freq)) - f;
    float d = dot(r, r);
    if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) { d2 = d; }
  }
  return sqrt(vec2(d1, d2));
}
void main() {
  vec2 warp = vec2(fbm(vUv + 0.13, 4.0), fbm(vUv + 0.57, 4.0)) - 0.5;
  float lace = 0.0;
  // bubble walls: bright where two cells meet, at three scales
  vec2 w = worley(vUv + warp * 0.05, 7.0);
  lace += (1.0 - smoothstep(0.0, 0.16, w.y - w.x)) * 0.5;
  w = worley(vUv + warp * 0.03, 17.0);
  lace += (1.0 - smoothstep(0.0, 0.2, w.y - w.x)) * 0.36;
  w = worley(vUv - warp * 0.02, 41.0);
  lace += (1.0 - smoothstep(0.0, 0.26, w.y - w.x)) * 0.26;
  float clump = smoothstep(0.32, 0.72, fbm(vUv, 5.0));
  float fine = fbm(vUv + 0.31, 48.0);
  gl_FragColor = vec4(clamp(lace * (0.55 + 0.6 * clump), 0.0, 1.0), clump, fine, 1.0);
}`;

function bakeFoam(renderer) {
  const rt = new THREE.WebGLRenderTarget(1024, 1024, {
    depthBuffer: false, generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
    wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping,
  });
  rt.texture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const pass = fullscreenPass(FOAM_FRAG, {});
  renderPass(renderer, pass, rt);
  renderer.setRenderTarget(null);
  pass.material.dispose();
  return rt.texture;
}

// ---- the surface ------------------------------------------------------------------
function oceanGeometry(N = 448) {
  // Grid that is dense under the boat and stretches out toward the horizon.
  // reaches the horizon: the coast and Bonaventure Island are kilometres away
  const R = 14000, a = 0.0105;
  // odd function: the cubic term must keep the sign of u, or the grid folds back on itself
  const warp = (u) => R * (a * u + (1 - a) * u * Math.abs(u) * Math.abs(u));
  const pos = new Float32Array((N + 1) * (N + 1) * 3);
  let p = 0;
  for (let j = 0; j <= N; j++) {
    for (let i = 0; i <= N; i++) {
      pos[p++] = warp((i / N) * 2 - 1);
      pos[p++] = 0;
      pos[p++] = warp((j / N) * 2 - 1);
    }
  }
  const idx = new Uint32Array(N * N * 6);
  let q = 0;
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const v = j * (N + 1) + i;
      idx[q++] = v; idx[q++] = v + N + 1; idx[q++] = v + 1;
      idx[q++] = v + 1; idx[q++] = v + N + 1; idx[q++] = v + N + 2;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  return g;
}

const OCEAN_VERT = /* glsl */ `
${WAVE_GLSL}
uniform vec2 uCenter;
uniform sampler2D uC1;
uniform float uBreak;
uniform float uBreakW;
uniform sampler2D uShore;
uniform vec4 uShoreRect;   // x0, z0, 1/width, 1/depth
varying vec3 vWorld;
varying vec2 vP0;
varying vec3 vN;
varying float vFoam;
void main() {
  vec2 p0 = (modelMatrix * vec4(position, 1.0)).xz;
  float dist = distance(p0, uCenter);
  vec3 d = vec3(0.0);
  vec3 n = vec3(0.0, 1.0, 0.0);
  // The Jacobian of the horizontal displacement says where the surface folds
  // over itself, i.e. where a crest is breaking. Track it now and at two
  // moments in the past so foam lingers behind the crest that made it.
  vec3 jxx = vec3(1.0), jzz = vec3(1.0), jxz = vec3(0.0);
  // the swell dies away in the lee of the land and in the shallows
  float shoreF = textureLod(uShore, (p0 - uShoreRect.xy) * uShoreRect.zw, 0.0).r;
  float lee = smoothstep(-5.0, 55.0, shoreF);
  for (int i = 0; i < NW; i++) {
    vec4 w = uWaveA[i];
    float L = 6.2832 / w.z;
    float amp = w.w * lee * (1.0 - smoothstep(L * 4.0, L * 9.0, dist));
    float f = w.z * dot(w.xy, p0) - uWaveB[i].x * uTime + uWaveB[i].y;
    float s = sin(f), c = cos(f);
    d.x += uPinch * amp * w.x * c;
    d.z += uPinch * amp * w.y * c;
    d.y += amp * s;
    float wa = w.z * amp;
    n.x -= w.x * wa * c;
    n.z -= w.y * wa * c;
    n.y -= uPinch * wa * s;
    vec3 sl = sin(f + uWaveB[i].x * vec3(0.0, 0.9, 2.1)) * (uPinch * wa);
    jxx -= w.x * w.x * sl;
    jzz -= w.y * w.y * sl;
    jxz -= w.x * w.y * sl;
  }
  vec3 J = jxx * jzz - jxz * jxz;
  vec3 br = 1.0 - smoothstep(vec3(uBreak - uBreakW), vec3(uBreak), J);
  vFoam = max(br.x, max(br.y * 0.6, br.z * 0.34));

  // near the boat the chop cascade also moves the geometry, for a rough silhouette
  float near = 1.0 - smoothstep(25.0, 120.0, dist);
  if (near > 0.0) {
    vec4 c1 = textureLod(uC1, p0 / ${SPAN1.toFixed(1)}, 0.0);
    d.y += c1.a * near * (0.25 + 0.75 * lee);
    d.xz += c1.rg * 0.6 * near * lee;
  }
  vec3 P = vec3(p0.x + d.x, d.y, p0.y + d.z);
  vWorld = P;
  vP0 = p0;
  vN = n;
  gl_Position = projectionMatrix * viewMatrix * vec4(P, 1.0);
}`;

const OCEAN_FRAG = /* glsl */ `
#define NT ${NT}
#define NR ${NR}
#define NTR ${MAX_TRAPS}
uniform float uTime;
uniform samplerCube uSky;
uniform sampler2D uC1, uC2, uFoamTex;
uniform vec3 uDeep, uScatter, uSunCol, uSunDir, uLampCol;
uniform float uSunLight, uFogDensity, uFoam, uInvHs, uRain, uFlash, uLamp, uRingR, uFine;
uniform vec4 uTrail[NT];
uniform vec3 uRocks[NR];
uniform vec4 uTraps[NTR];
uniform vec4 uHaul;
uniform vec3 uBoat;
uniform vec2 uBoatDir;
uniform float uBoatSpeed;
uniform vec3 uLamps[3];
uniform sampler2D uShore;
uniform vec4 uShoreRect;
varying vec3 vWorld;
varying vec2 vP0;
varying vec3 vN;
varying float vFoam;

${FOG_GLSL}
float sat(float x) { return clamp(x, 0.0, 1.0); }
vec2 rot(vec2 p, float a) { float c = cos(a), s = sin(a); return vec2(c * p.x - s * p.y, s * p.x + c * p.y); }

// Warm glints from a point lamp: a tight highlight, a broad sheen, soft fill.
vec3 lamp(vec3 pos, vec3 N, vec3 V, float foam) {
  vec3 delta = pos - vWorld;
  float d2 = dot(delta, delta);
  vec3 l = delta * inversesqrt(d2 + 0.001);
  float nh = sat(dot(N, normalize(V + l)));
  float spec = pow(nh, 220.0) * 26.0 + pow(nh, 30.0) * 0.5;
  float diff = sat(dot(N, l));
  return uLampCol * (spec * (1.0 - foam * 0.9) + diff * (0.03 + 0.16 * foam)) / (1.0 + d2 * 0.05);
}

void main() {
  vec3 toCam = cameraPosition - vWorld;
  float dist = length(toCam);
  vec3 V = toCam / dist;
  vec2 p = vP0;
  float t = uTime;
  // metres to the nearest shore: positive in open water, negative under the land
  float shoreF = texture2D(uShore, (vWorld.xz - uShoreRect.xy) * uShoreRect.zw).r;
  if (shoreF < -30.0) discard;

  // ---- the wake: a ribbon of foam astern, and the V of waves that spreads from it ----
  float trail = 0.0, wakeAmp = 0.0;
  vec2 wakeSlope = vec2(0.0);
  for (int i = 0; i < NT - 1; i++) {
    vec4 ta = uTrail[i];
    vec4 tb = uTrail[i + 1];
    if (ta.z <= 0.0 && tb.z <= 0.0) continue;
    vec2 pa = vWorld.xz - ta.xy, ba = tb.xy - ta.xy;
    float hh = clamp(dot(pa, ba) / max(dot(ba, ba), 0.0001), 0.0, 1.0);
    vec2 off = pa - ba * hh;
    float d = length(off);
    float w = mix(ta.w, tb.w, hh);
    float s = mix(ta.z, tb.z, hh);
    trail = max(trail, s * (1.0 - smoothstep(w * 0.25, w, d)));
    // the width of the ribbon tells its age, and the arms have had that long to spread
    float arm = (w - 1.6) * 5.2;
    float k = s * exp(-pow((d - arm) / (2.2 + arm * 0.09), 2.0)) * smoothstep(0.4, 3.0, arm);
    if (k > wakeAmp) { wakeAmp = k; wakeSlope = off / max(d, 0.001) * cos((d - arm) * 1.9) * k; }
  }

  // ---- surface normal: big waves from the vertices, detail from the cascades ----
  vec2 uv1 = p / ${SPAN1.toFixed(1)}, uv2 = p / ${SPAN2.toFixed(1)};
  vec4 a = texture2D(uC1, uv1);
  vec4 b = texture2D(uC1, rot(uv1, 0.63) * 0.27 + 0.31);
  vec4 c = texture2D(uC2, uv2);
  vec4 e = texture2D(uC2, rot(uv2, -0.9) * 0.37 + vec2(0.13, 0.57));
  vec2 slope = a.rg + b.rg * 0.6 + (c.rg + e.rg * 0.7) * uFine + wakeSlope * 0.38;
  if (uRain > 0.01) {
    slope += (texture2D(uC2, uv2 * 3.3 + vec2(t * 0.21, t * 0.83)).rg
            - texture2D(uC2, uv2 * 2.7 - vec2(t * 0.77, t * 0.17)).gr) * uRain * 0.7;
  }
  vec3 Nb = vN / max(vN.y, 0.05);
  vec3 N = normalize(vec3(Nb.x - slope.x, 1.0, Nb.z - slope.y));

  float ndv = max(dot(N, V), 0.001);
  // detail that the textures filter away with distance comes back as roughness
  float rough = mix(0.035, 0.30, 1.0 - exp(-dist / 240.0)) + uRain * 0.04;
  float fres = 0.02 + (max(1.0 - rough, 0.02) - 0.02) * pow(1.0 - ndv, 5.0);
  vec3 R = reflect(-V, N);
  R.y = abs(R.y) + 0.015 + 0.2 * rough;
  R = normalize(R);
  vec3 refl = textureLod(uSky, R, 1.0 + rough * 13.0).rgb;

  // ambient light: the zenith alone is too blue at dawn and dusk, so fold in both horizons
  vec3 sunFlat = normalize(vec3(uSunDir.x, 0.25, uSunDir.z));
  vec3 skyAmb = textureLod(uSky, vec3(0.0, 1.0, 0.0), 8.0).rgb * 0.4
              + textureLod(uSky, sunFlat, 7.0).rgb * 0.3
              + textureLod(uSky, vec3(-sunFlat.x, sunFlat.y, -sunFlat.z), 7.0).rgb * 0.3;
  float sunVis = textureLod(uSky, uSunDir, 3.0).a;
  vec3 sunL = uSunCol * uSunLight * (0.15 + 0.85 * sunVis);

  // ---- light inside the water ----
  float thin = sat(vWorld.y * uInvHs * 0.5 + 0.35);
  float toward = pow(sat(dot(normalize(vec3(uSunDir.x, 0.0, uSunDir.z)), -V) * 0.5 + 0.5), 3.0);
  float facing = pow(sat(0.5 - 0.5 * dot(uSunDir, N)), 2.0);
  vec3 body = uDeep * (skyAmb * 0.9 + sunL * 0.05);
  body += uScatter * (sunL * (0.035 + 0.5 * toward * thin * thin * (0.4 + facing)) + skyAmb * (0.10 + 0.32 * thin));
  body += uScatter * skyAmb * 0.25 * pow(ndv, 2.0);
  // over the shallows the bottom shows through: paler, greener water
  float shallow = exp(-max(shoreF, 0.0) / 30.0);
  body = mix(body, (uScatter * 1.5 + vec3(0.10, 0.09, 0.06)) * (skyAmb * 0.75 + sunL * 0.14), shallow * 0.75);

  // ---- foam amount from several sources ----
  float amount = vFoam * (0.55 + 0.75 * uFoam);
  float sigma = 0.22 + 0.35 * uFoam;
  amount += smoothstep(1.55, 2.6, (a.b + b.b * 0.7) / sigma) * uFoam * 0.75 * (1.0 - smoothstep(150.0, 500.0, dist));

  amount += pow(trail, 1.4) * 1.05;

  // water piling up and tearing along the hull
  vec2 rel = vWorld.xz - uBoat.xz;
  vec2 local = vec2(dot(rel, vec2(-uBoatDir.y, uBoatDir.x)), dot(rel, uBoatDir));
  float halfW = 1.95 * (1.0 - pow(sat((local.y - 0.2) / 5.9), 2.2));
  float rim = abs(local.x) - halfW;
  float along = (1.0 - smoothstep(5.2, 6.6, local.y)) * smoothstep(-6.6, -5.0, local.y);
  float speed = smoothstep(1.0, 16.0, abs(uBoatSpeed));
  amount += exp(-pow(max(rim, 0.0) * 0.9, 2.0)) * step(-0.6, rim) * along * (0.1 + 1.05 * speed);
  // bow wave thrown outward
  float bow = exp(-pow((local.y - 4.2) * 0.34, 2.0) - pow((rim - 0.7) * 0.7, 2.0));
  amount += bow * speed * 0.9;
  float hullShade = (1.0 - smoothstep(0.0, 2.6, rim)) * along;

  for (int i = 0; i < NR; i++) {
    vec3 rk = uRocks[i];
    if (rk.z < 0.0) continue;
    float d = length(vWorld.xz - rk.xy) - rk.z;
    amount += (1.0 - smoothstep(-1.0, 9.0, d)) * (0.6 + 0.4 * sin(d * 1.1 - t * 2.0)) * (0.5 + 0.5 * uFoam);
  }

  // surf: lines of foam marching in and a ragged edge where the sea meets rock
  float surf = (1.0 - smoothstep(3.0, 30.0, shoreF)) * (0.5 + 0.5 * sin(shoreF * 0.38 - t * 1.4 + a.b * 3.0 + b.b * 2.0));
  amount += (surf * 0.9 + (1.0 - smoothstep(-2.0, 7.0, shoreF)) * 1.1) * (0.45 + 0.55 * uFoam);

  // ---- foam pattern: thin lace where there is a little, solid where there is a lot ----
  float lace = texture2D(uFoamTex, p * 0.071 + a.rg * 0.5 + vec2(t * 0.011, 0.0)).r;
  float lace2 = texture2D(uFoamTex, p * 0.27 - c.rg * 0.25 + 0.37).r;
  vec4 clump = texture2D(uFoamTex, p * 0.019 + b.rg * 0.2);
  float pattern = sat(lace * 0.8 + lace2 * 0.4 + clump.g * 0.22);
  float foam = sat((amount - (1.0 - pattern) * 0.86) * 2.4);
  float under = smoothstep(0.05, 0.9, amount);

  // aerated water around foam turns milky turquoise
  body += uScatter * (skyAmb * 0.55 + sunL * 0.10) * under * (0.6 + 0.4 * clump.b);

  vec3 col = mix(body, refl, fres);

  // ---- sun (or moon) glitter ----
  vec3 H = normalize(V + uSunDir);
  float ndh = sat(dot(N, H));
  float a2 = rough * rough;
  float den = ndh * ndh * (a2 - 1.0) + 1.0;
  float D = a2 / (3.14159 * den * den);
  float ndl = sat(dot(N, uSunDir));
  col += uSunCol * uSunLight * sunVis * min(D * 0.25, 60.0) * (0.03 + fres) * ndl / max(ndv, 0.08);

  // ---- foam shading ----
  float foamLit = sat(dot(normalize(N + vec3(0.0, 0.6, 0.0)), uSunDir));
  vec3 foamCol = (skyAmb * 1.15 + sunL * (0.08 + 0.30 * foamLit)) * (0.72 + 0.28 * lace2);
  col = mix(col, foamCol, foam * 0.94);

  // ---- the boat's own lights on the water ----
  if (uLamp > 0.01 && dist < 140.0) {
    vec3 g = lamp(uLamps[0], N, V, foam) + lamp(uLamps[1], N, V, foam) + 0.6 * lamp(uLamps[2], N, V, foam);
    col += min(g * uLamp * 0.3, vec3(2.5));
  }
  col *= 1.0 - 0.3 * hullShade;
  col += vec3(0.6, 0.75, 1.0) * uFlash * (0.04 + 0.35 * fres + 0.7 * foam);

  // ---- air between the camera and the water ----
  float fg = seaFog(dist, cameraPosition.y, vWorld.y, uFogDensity);
  vec3 fogCol = textureLod(uSky, normalize(vec3(-V.x, 0.07, -V.z)), 4.5).rgb;
  col = mix(col, fogCol, fg);

  // ---- haul rings painted on the water (bright enough to bloom) ----
  vec3 rings = vec3(0.0);
  for (int i = 0; i < NTR; i++) {
    vec4 tr = uTraps[i];
    if (tr.z <= 0.0) continue;
    vec2 d2 = vWorld.xz - tr.xy;
    float r = length(d2);
    if (r > uRingR + 3.0) continue;
    float band = 1.0 - smoothstep(0.0, 0.8, abs(r - uRingR));
    float ang = atan(d2.y, d2.x);
    float dash = smoothstep(0.35, 0.5, abs(fract(ang * 1.9099 + t * 0.35) - 0.5));
    float inner = (1.0 - smoothstep(0.0, uRingR, r)) * 0.06;
    vec3 rc = mix(vec3(0.25, 1.0, 0.4), vec3(1.0, 0.72, 0.12), tr.w);
    rings += rc * tr.z * (band * (0.35 + 0.65 * dash) + inner);
  }
  if (uHaul.z > 0.0) {
    float r = length(vWorld.xz - uHaul.xy);
    rings += vec3(1.0, 0.92, 0.45) * (1.0 - smoothstep(uRingR * uHaul.z - 0.6, uRingR * uHaul.z, r)) * 0.35;
  }
  col += rings * 2.6 * (1.0 - fg * 0.6);

  gl_FragColor = vec4(col, 1.0);
}`;

export class OceanSystem {
  constructor(renderer, U, wx, sky, geo) {
    this.renderer = renderer;
    this.c1 = new Cascade(renderer, SPAN1, 3, 28, 101, U.uTime);
    this.c2 = new Cascade(renderer, SPAN2, 3, 30, 202, U.uTime);
    this.uniforms = {
      uTime: U.uTime, uWaveA: U.uWaveA, uWaveB: U.uWaveB, uPinch: U.uPinch,
      uSunCol: U.uSunCol, uSunDir: U.uSunDir, uFlash: U.uFlash,
      uSky: { value: sky.cube.texture },
      uC1: { value: this.c1.rt.texture }, uC2: { value: this.c2.rt.texture },
      uFoamTex: { value: bakeFoam(renderer) },
      uCenter: { value: new THREE.Vector2() },
      uDeep: { value: wx.deep }, uScatter: { value: wx.scatter },
      uSunLight: { value: 1 }, uFogDensity: { value: 0.002 }, uFoam: { value: 0.5 },
      uBreak: { value: 0.7 }, uBreakW: { value: 0.1 }, uInvHs: { value: 1 }, uRain: { value: 0 }, uFine: { value: 1 },
      uLamp: { value: 0 }, uLampCol: { value: new THREE.Color(1.0, 0.42, 0.12) },
      uLamps: { value: [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()] },
      uTrail: { value: Array.from({ length: NT }, () => new THREE.Vector4()) },
      uRocks: { value: Array.from({ length: NR }, () => new THREE.Vector3(0, 0, -1)) },
      uTraps: { value: Array.from({ length: MAX_TRAPS }, () => new THREE.Vector4()) },
      uHaul: { value: new THREE.Vector4() },
      uBoat: { value: new THREE.Vector3() },
      uBoatDir: { value: new THREE.Vector2(0, 1) },
      uBoatSpeed: { value: 0 },
      uRingR: { value: HAUL_R },
      uShore: { value: geo.shoreTex },
      uShoreRect: { value: new THREE.Vector4(geo.rect.x0, geo.rect.z0, 1 / geo.rect.w, 1 / geo.rect.d) },
    };
    this.grid = 448;
    this.mesh = new THREE.Mesh(oceanGeometry(this.grid), new THREE.ShaderMaterial({
      uniforms: this.uniforms, vertexShader: OCEAN_VERT, fragmentShader: OCEAN_FRAG,
    }));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2; // after the boat's hull mask, so water never shows on deck
  }

  // grid: cells along one side of the surface mesh
  setQuality({ grid }) {
    if (grid === this.grid) return;
    this.grid = grid;
    this.mesh.geometry.dispose();
    this.mesh.geometry = oceanGeometry(grid);
  }

  // chop: rms slope of the mid-scale waves, set by the weather
  update(chop) {
    this.c1.render(chop);
    this.c2.render(chop * 0.85 + 0.03);
    this.renderer.setRenderTarget(null);
  }
}

// ---- rain ---------------------------------------------------------------------------
export function createRain() {
  const COUNT = 2600;
  const base = new Float32Array(COUNT * 4 * 3);
  const corner = new Float32Array(COUNT * 4 * 2);
  const idx = new Uint16Array(COUNT * 6);
  for (let i = 0; i < COUNT; i++) {
    const x = Math.random() * 60, y = Math.random() * 40, z = Math.random() * 60;
    for (let k = 0; k < 4; k++) {
      base.set([x, y, z], (i * 4 + k) * 3);
      corner.set([k % 2 ? 1 : -1, k < 2 ? 0 : 1], (i * 4 + k) * 2);
    }
    idx.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 2, i * 4 + 1, i * 4 + 3], i * 6);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(base, 3));
  g.setAttribute('aCorner', new THREE.BufferAttribute(corner, 2));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  const uniforms = {
    uTime: { value: 0 },
    uWind: { value: new THREE.Vector3(9, 0, 4) },
    uOpacity: { value: 0 },
    uColor: { value: new THREE.Color(0xb9c8d6) },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uWind;
      attribute vec2 aCorner;
      varying float vA;
      varying float vX;
      void main() {
        vec3 box = vec3(60.0, 40.0, 60.0);
        float speed = 30.0 + fract(position.x * 13.7) * 14.0;
        vec3 fall = vec3(uWind.x, -speed, uWind.z);
        vec3 p = position + fall * uTime;
        p = mod(p - cameraPosition, box) - box * 0.5 + cameraPosition;
        vec3 dir = normalize(fall);
        // a thin streak that always faces the camera
        vec3 side = normalize(cross(dir, p - cameraPosition));
        float len = 0.9 + fract(position.z * 7.3) * 0.9;
        p += dir * aCorner.y * len + side * aCorner.x * 0.012;
        float d = distance(p, cameraPosition);
        vA = smoothstep(1.0, 4.0, d) * (1.0 - smoothstep(18.0, 30.0, d));
        vX = aCorner.x;
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform float uOpacity;
      uniform vec3 uColor;
      varying float vA;
      varying float vX;
      void main() {
        gl_FragColor = vec4(uColor, uOpacity * vA * 0.5 * (1.0 - abs(vX)));
      }`,
  });
  const mesh = new THREE.Mesh(g, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 5;
  return { mesh, uniforms };
}
