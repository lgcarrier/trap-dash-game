import * as THREE from 'three';
import { fullscreenPass, renderPass } from './post.js';
import { PHYS_SKY_GLSL } from './AtmosphereManager.js';

// Sky: volumetric clouds are ray-marched into a cube map, one face at a time,
// so the cost is spread over frames. The dome, the ocean reflections and the
// image-based lighting on every object all read that same cube.

const NOISE_SIZE = 96;
const CUBE_SIZE = 512;

// ---- tileable 3D noise, baked on the GPU slice by slice ----------------------
const NOISE_FRAG = /* glsl */ `
varying vec2 vUv;
uniform float uSlice;
vec3 hash33(vec3 p) {
  p = vec3(dot(p, vec3(127.1, 311.7, 74.7)), dot(p, vec3(269.5, 183.3, 246.1)), dot(p, vec3(113.5, 271.9, 124.6)));
  return fract(sin(p) * 43758.5453123);
}
float worley(vec3 uvw, float freq) {
  vec3 p = uvw * freq, id = floor(p), f = fract(p);
  float md = 10.0;
  for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) for (int z = -1; z <= 1; z++) {
    vec3 o = vec3(float(x), float(y), float(z));
    vec3 d = o + hash33(mod(id + o, freq)) - f;
    md = min(md, dot(d, d));
  }
  return 1.0 - clamp(sqrt(md), 0.0, 1.0);
}
float gnoise(vec3 uvw, float freq) {
  vec3 p = uvw * freq, i = floor(p), f = fract(p);
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float r = 0.0;
  for (int x = 0; x <= 1; x++) for (int y = 0; y <= 1; y++) for (int z = 0; z <= 1; z++) {
    vec3 o = vec3(float(x), float(y), float(z));
    vec3 g = hash33(mod(i + o, freq) + 17.0) * 2.0 - 1.0;
    vec3 w = mix(1.0 - u, u, o);
    r += dot(g, f - o) * w.x * w.y * w.z;
  }
  return r;
}
float perlinFbm(vec3 p, float freq) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 5; i++) { s += a * gnoise(p, freq); freq *= 2.0; a *= 0.5; }
  return s;
}
float worleyFbm(vec3 p, float freq) {
  return worley(p, freq) * 0.625 + worley(p, freq * 2.0) * 0.25 + worley(p, freq * 4.0) * 0.125;
}
float remap(float x, float a, float b, float c, float d) { return c + (x - a) / (b - a) * (d - c); }
void main() {
  vec3 p = vec3(vUv, uSlice);
  float pf = clamp(perlinFbm(p, 4.0) * 1.35 + 0.5, 0.0, 1.0);
  float wf = worleyFbm(p, 4.0);
  float shape = clamp(remap(pf, wf - 1.0, 1.0, 0.0, 1.0), 0.0, 1.0);
  gl_FragColor = vec4(shape, worleyFbm(p, 8.0), worleyFbm(p, 16.0), pf);
}`;

function bakeNoise(renderer) {
  const rt = new THREE.WebGL3DRenderTarget(NOISE_SIZE, NOISE_SIZE, NOISE_SIZE);
  const t = rt.texture;
  t.format = THREE.RGBAFormat;
  t.type = THREE.UnsignedByteType;
  t.minFilter = t.magFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping;
  t.generateMipmaps = false;
  const u = { uSlice: { value: 0 } };
  const pass = fullscreenPass(NOISE_FRAG, u);
  for (let i = 0; i < NOISE_SIZE; i++) {
    u.uSlice.value = (i + 0.5) / NOISE_SIZE;
    renderPass(renderer, pass, rt, i);
  }
  renderer.setRenderTarget(null);
  pass.material.dispose();
  return t;
}

// ---- cloud + atmosphere bake ---------------------------------------------------
export const ATMOS_GLSL = /* glsl */ `
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uSunCol;
uniform vec3 uSunDir;
uniform float uSunInt;
${PHYS_SKY_GLSL}
// Clear air comes from the scattering model; under heavy cloud and at night the
// painted gradient takes over, since the model knows nothing of either.
vec3 atmosphere(vec3 d) {
  float h = max(d.y, 0.0);
  vec3 c = mix(uHorizon, uZenith, 1.0 - exp(-h * 3.6));
  c += uHorizon * 0.18 * exp(-h * 16.0);
  float sd = max(dot(d, uSunDir), 0.0);
  c += uSunCol * uSunInt * (0.10 * pow(sd, 5.0) + 0.42 * pow(sd, 36.0) + 1.3 * pow(sd, 320.0));
  if (uPhys > 0.001) c = mix(c, physSky(normalize(vec3(d.x, h, d.z))), uPhys);
  return c;
}`;

const BAKE_FRAG = /* glsl */ `
precision highp sampler3D;
varying vec2 vUv;
uniform int uFace;
uniform sampler3D uNoise;
uniform float uTime, uCloud, uCloudDark, uDensity, uSunLight;
uniform vec3 uGround;
${ATMOS_GLSL}

const float H0 = 850.0;
const float H1 = 3100.0;

vec3 faceDir(int f, vec2 uv) {
  float sc = uv.x * 2.0 - 1.0, tc = uv.y * 2.0 - 1.0;
  if (f == 0) return vec3(1.0, -tc, -sc);
  if (f == 1) return vec3(-1.0, -tc, sc);
  if (f == 2) return vec3(sc, 1.0, tc);
  if (f == 3) return vec3(sc, -1.0, -tc);
  if (f == 4) return vec3(sc, -tc, 1.0);
  return vec3(-sc, -tc, -1.0);
}
float remap(float x, float a, float b, float c, float d) { return c + (x - a) / (b - a) * (d - c); }

float density(vec3 p, bool detail) {
  float h = (p.y - H0) / (H1 - H0);
  if (h < 0.0 || h > 1.0) return 0.0;
  vec3 wind = vec3(uTime * 14.0, 0.0, uTime * 6.0);
  vec4 n = texture(uNoise, (p + wind) / 5600.0);
  // a slow weather map opens gaps and piles up towers
  vec4 wm = texture(uNoise, vec3((p.xz + wind.xz * 0.6) / 26000.0, 0.37));
  float cover = clamp(uCloud + (wm.a - 0.5) * 0.75, 0.0, 1.0);
  float top = mix(0.35, 1.0, clamp(wm.r * 1.2 * (0.4 + uCloud), 0.0, 1.0));
  float grad = smoothstep(0.0, 0.1, h) * (1.0 - smoothstep(top * 0.55, top, h));
  float base = n.r * grad;
  float d = remap(base, 1.0 - cover, 1.0, 0.0, 1.0) * cover;
  if (d <= 0.0) return 0.0;
  if (detail) {
    vec4 hf = texture(uNoise, (p + wind * 1.4) / 1150.0 + vec3(0.0, uTime * 0.004, 0.0));
    float erode = hf.g * 0.6 + hf.b * 0.4;
    d = remap(d, erode * 0.42 * (1.0 - 0.5 * h), 1.0, 0.0, 1.0);
  }
  return max(d, 0.0) * uDensity;
}

float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }

void main() {
  vec3 d = normalize(faceDir(uFace, vUv));
  if (d.y < 0.0) {
    // below the horizon: what the sea sends back up, used as bounce light
    vec3 haze = atmosphere(normalize(vec3(d.x, 0.0, d.z)));
    gl_FragColor = vec4(mix(haze, uGround, smoothstep(0.0, -0.28, d.y)), 0.0);
    return;
  }
  vec3 sky = atmosphere(d);
  float dy = max(d.y, 0.012);
  float t0 = (H0 - 2.0) / dy, t1 = (H1 - 2.0) / dy;
  t1 = min(t1, t0 + 9000.0);
  vec3 L = vec3(0.0);
  float T = 1.0;
  if (t0 < 48000.0 && uCloud > 0.02) {
    const int STEPS = 44;
    float dt = (t1 - t0) / float(STEPS);
    float t = t0 + dt * ign(gl_FragCoord.xy);
    float mu = dot(d, uSunDir);
    float phase = min(5.0, mix(0.0796 * 0.36 / pow(1.64 - 1.6 * mu, 1.5), 0.0796 * 0.96 / pow(1.04 + 0.4 * mu, 1.5), 0.35) * 12.566);
    vec3 sunL = uSunCol * uSunLight;
    vec3 ambTop = mix(uHorizon, uZenith, 0.72) * uCloudDark;
    vec3 ambBase = mix(uHorizon, uZenith, 0.6) * uCloudDark * 0.45 + uGround * 0.12;
    for (int i = 0; i < STEPS; i++) {
      vec3 p = d * t;
      float dens = density(p, true);
      if (dens > 0.001) {
        float od = 0.0, ls = 70.0;
        vec3 lp = p;
        for (int j = 0; j < 5; j++) {
          lp += uSunDir * ls;
          od += density(lp, false) * ls;
          ls *= 1.7;
        }
        od *= 0.022;
        float beer = max(exp(-od), 0.55 * exp(-od * 0.22));
        float h = (p.y - H0) / (H1 - H0);
        float powder = 1.0 - 0.7 * exp(-dens * 9.0);
        vec3 lit = sunL * beer * phase * powder + mix(ambBase, ambTop, h);
        float sigma = dens * 0.022 * dt;
        float a = 1.0 - exp(-sigma);
        L += T * a * lit;
        T *= 1.0 - a;
        if (T < 0.015) break;
      }
      t += dt;
    }
  }
  vec3 col = sky * T + L;
  // distant cloud fades into the haze so the horizon stays soft
  float far = 1.0 - exp(-t0 / 17000.0);
  col = mix(col, atmosphere(normalize(vec3(d.x, 0.02, d.z))), far * 0.9);
  T = mix(T, 0.0, far * 0.5 * (1.0 - T));
  gl_FragColor = vec4(col, T);
}`;

const DOME_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  gl_Position = (projectionMatrix * modelViewMatrix * vec4(position, 1.0)).xyww;
}`;

const DOME_FRAG = /* glsl */ `
varying vec3 vDir;
uniform samplerCube uSky;
uniform vec3 uSunCol, uSunDir, uBoltDir;
uniform float uSunDisc, uFlash, uNight, uTime;
float hash31(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
void main() {
  vec3 d = normalize(vDir);
  vec4 s = textureLod(uSky, d, 0.0);
  vec3 c = s.rgb;
  float sd = dot(d, uSunDir);
  // the disc itself (sun by day, moon by night), dimmed by the cloud in front of it
  float disc = smoothstep(0.99965, 0.99990, sd);
  float moon = smoothstep(0.9993, 0.9996, sd);
  c += uSunCol * mix(disc * uSunDisc, moon * 2.2, uNight) * s.a * s.a;
  if (uNight > 0.01 && d.y > 0.0) {
    vec3 g = floor(d * 260.0);
    float st = step(0.9965, hash31(g)) * (0.5 + 0.5 * sin(uTime * 3.0 + hash31(g + 3.0) * 40.0));
    c += vec3(0.8, 0.9, 1.0) * st * 0.6 * uNight * s.a * smoothstep(0.02, 0.2, d.y);
  }
  float bolt = pow(max(dot(normalize(vec3(d.x, 0.0, d.z)), uBoltDir), 0.0), 5.0);
  c += vec3(0.62, 0.76, 1.0) * uFlash * (0.25 + 2.6 * bolt) * (1.05 - s.a) * smoothstep(-0.05, 0.25, d.y + 0.1);
  gl_FragColor = vec4(c, 1.0);
}`;

export class Sky {
  constructor(renderer, scene, U) {
    this.renderer = renderer;
    this.scene = scene;
    this.U = U;
    this.noise = bakeNoise(renderer);
    this.cube = new THREE.WebGLCubeRenderTarget(CUBE_SIZE, {
      type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter,
    });
    this.maxMip = Math.log2(CUBE_SIZE);
    this.bakeU = {
      uFace: { value: 0 }, uNoise: { value: this.noise }, uTime: U.uTime,
      uCloud: U.uCloud, uCloudDark: U.uCloudDark, uDensity: { value: 1 }, uSunLight: { value: 1 },
      uGround: { value: new THREE.Color() },
      uZenith: U.uZenith, uHorizon: U.uHorizon, uSunCol: U.uSunCol, uSunDir: U.uSunDir, uSunInt: U.uSunInt,
      uSkySun: U.uSkySun, uPhys: U.uPhys, uTurbidity: U.uTurbidity, uSkyGain: U.uSkyGain,
    };
    this.bake = fullscreenPass(BAKE_FRAG, this.bakeU);
    this.face = 0;
    this.tick = 0;
    this.every = 2;         // frames between face bakes
    this.envAge = 99;
    this.envRT = null;
    this.pmrem = new THREE.PMREMGenerator(renderer);

    this.domeU = {
      uSky: { value: this.cube.texture }, uSunCol: U.uSunCol, uSunDir: U.uSunDir,
      uBoltDir: { value: new THREE.Vector3(1, 0, 0) }, uSunDisc: { value: 40 },
      uFlash: U.uFlash, uNight: { value: 0 }, uTime: U.uTime,
    };
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), new THREE.ShaderMaterial({
      uniforms: this.domeU, vertexShader: DOME_VERT, fragmentShader: DOME_FRAG,
      side: THREE.BackSide, depthWrite: false, depthFunc: THREE.LessEqualDepth,
    }));
    this.dome.scale.setScalar(4000);
    this.dome.frustumCulled = false;
    this.dome.renderOrder = -10;
    scene.add(this.dome);
  }

  bakeFace(face) {
    this.bakeU.uFace.value = face;
    renderPass(this.renderer, this.bake, this.cube, face);
  }

  bakeAll() {
    for (let f = 0; f < 6; f++) this.bakeFace(f);
    this.refreshEnv();
  }

  // Prefilter the cube for image-based lighting on the standard materials.
  refreshEnv() {
    const old = this.envRT;
    this.envRT = this.pmrem.fromCubemap(this.cube.texture);
    this.scene.environment = this.envRT.texture;
    if (old) old.dispose();
    this.envAge = 0;
  }

  update(dt, camera, changing) {
    this.dome.position.copy(camera.position);
    if (++this.tick % this.every === 0) {
      this.bakeFace(this.face);
      this.face = (this.face + 1) % 6;
    }
    this.envAge += dt;
    if (this.envAge > (changing ? 0.7 : 4) && this.face === 0 && this.tick % this.every === 0) this.refreshEnv();
    this.renderer.setRenderTarget(null);
  }
}
