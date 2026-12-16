import * as THREE from 'three';

// HDR pipeline: the scene renders into a float buffer with MSAA, then gets
// bloom, light shafts, lens droplets, filmic tone mapping, grading and grain.

const TRI = new THREE.BufferGeometry();
TRI.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
const CLIP_CAM = new THREE.Camera();

const VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

export function fullscreenPass(fragmentShader, uniforms, extra = {}) {
  const mesh = new THREE.Mesh(TRI, new THREE.ShaderMaterial({
    uniforms, vertexShader: VERT, fragmentShader, depthTest: false, depthWrite: false, ...extra,
  }));
  mesh.frustumCulled = false;
  return mesh;
}

export function renderPass(renderer, pass, target, face) {
  renderer.setRenderTarget(target, face);
  renderer.render(pass, CLIP_CAM);
}

const DOWN = /* glsl */ `
varying vec2 vUv;
uniform sampler2D tSrc;
uniform vec2 uTexel;
uniform float uFirst;
uniform float uThreshold;
vec3 s(float x, float y) { return min(texture2D(tSrc, vUv + vec2(x, y) * uTexel).rgb, vec3(60.0)); }
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
void main() {
  vec3 a = s(-2., 2.), b = s(0., 2.), c = s(2., 2.);
  vec3 d = s(-2., 0.), e = s(0., 0.), f = s(2., 0.);
  vec3 g = s(-2., -2.), h = s(0., -2.), i = s(2., -2.);
  vec3 j = s(-1., 1.), k = s(1., 1.), l = s(-1., -1.), m = s(1., -1.);
  vec3 col;
  if (uFirst > 0.5) {
    // weight each tap group by inverse brightness so single hot pixels do not flicker
    vec3 g0 = (a + b + d + e) * 0.25, g1 = (b + c + e + f) * 0.25;
    vec3 g2 = (d + e + g + h) * 0.25, g3 = (e + f + h + i) * 0.25, g4 = (j + k + l + m) * 0.25;
    float w0 = 0.125 / (1.0 + luma(g0)), w1 = 0.125 / (1.0 + luma(g1));
    float w2 = 0.125 / (1.0 + luma(g2)), w3 = 0.125 / (1.0 + luma(g3)), w4 = 0.5 / (1.0 + luma(g4));
    col = (g0 * w0 + g1 * w1 + g2 * w2 + g3 * w3 + g4 * w4) / (w0 + w1 + w2 + w3 + w4);
    float br = max(col.r, max(col.g, col.b));
    float knee = uThreshold * 0.6;
    float soft = clamp(br - uThreshold + knee, 0.0, 2.0 * knee);
    soft = soft * soft / (4.0 * knee + 0.0001);
    col *= max(soft, br - uThreshold) / max(br, 0.0001);
  } else {
    col = e * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125;
  }
  gl_FragColor = vec4(col, 1.0);
}`;

const UP = /* glsl */ `
varying vec2 vUv;
uniform sampler2D tSrc;
uniform vec2 uTexel;
uniform float uGain;
void main() {
  vec2 d = uTexel;
  vec3 c = texture2D(tSrc, vUv).rgb * 4.0;
  c += (texture2D(tSrc, vUv + vec2(d.x, 0.)).rgb + texture2D(tSrc, vUv - vec2(d.x, 0.)).rgb
      + texture2D(tSrc, vUv + vec2(0., d.y)).rgb + texture2D(tSrc, vUv - vec2(0., d.y)).rgb) * 2.0;
  c += texture2D(tSrc, vUv + d).rgb + texture2D(tSrc, vUv - d).rgb
     + texture2D(tSrc, vUv + vec2(d.x, -d.y)).rgb + texture2D(tSrc, vUv + vec2(-d.x, d.y)).rgb;
  gl_FragColor = vec4(c * (uGain / 16.0), 1.0);
}`;

const RAYS = /* glsl */ `
varying vec2 vUv;
uniform sampler2D tSrc;
uniform vec2 uSun;
uniform float uStrength;
uniform float uAspect;
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
void main() {
  const int N = 28;
  vec2 delta = (uSun - vUv) * (0.85 / float(N));
  vec2 uv = vUv + delta * ign(gl_FragCoord.xy);
  vec3 acc = vec3(0.0);
  float w = 1.0, tot = 0.0;
  for (int i = 0; i < N; i++) {
    // only the sun and the hottest cloud edges throw shafts, not the whole bright sky
    acc += max(texture2D(tSrc, uv).rgb - 2.2, 0.0) * w;
    tot += w;
    w *= 0.955;
    uv += delta;
  }
  vec2 q = (vUv - uSun) * vec2(uAspect, 1.0);
  float fall = 1.0 / (1.0 + dot(q, q) * 1.6);
  gl_FragColor = vec4(min(acc / tot * uStrength * fall, vec3(1.5)), 1.0);
}`;

const FINAL = /* glsl */ `
varying vec2 vUv;
uniform sampler2D tScene, tBloom, tWide, tRays;
uniform vec2 uRes;
uniform float uTime, uExposure, uBloom, uWet, uFlash, uGrain, uVignette, uSaturation, uContrast;
uniform vec3 uShadowTint, uHighlightTint;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

// Water beads on the lens. Each grid cell may hold one drop that fades in,
// sits, creeps downward and dries. Returns xy = refraction offset, z = cover.
vec3 beads(vec2 uv, float scale, float amount, float seed) {
  vec2 g = uv * scale;
  vec2 id = floor(g);
  vec2 rnd = hash22(id + seed);
  float life = fract(uTime * (0.05 + 0.09 * rnd.x) + rnd.y * 7.0);
  float born = floor(uTime * (0.05 + 0.09 * rnd.x) + rnd.y * 7.0);
  vec2 r2 = hash22(id + born * 1.37 + seed);
  float on = step(1.0 - amount, r2.x);
  float fade = smoothstep(0.0, 0.06, life) * (1.0 - smoothstep(0.6, 1.0, life));
  vec2 c = (r2 - 0.5) * 0.5;
  c.y -= smoothstep(0.35, 1.0, life) * 0.3 * r2.y;
  vec2 p = fract(g) - 0.5 - c;
  float rad = 0.12 + 0.2 * hash12(id + born + seed * 3.1);
  p.y *= 0.85;
  float d = length(p) / rad;
  float body = (1.0 - smoothstep(0.55, 1.0, d)) * on * fade;
  return vec3(-p / rad * body * body, body);
}

vec3 aces(vec3 v) {
  v = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777) * v;
  vec3 a = v * (v + 0.0245786) - 0.000090537;
  vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
  v = mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602) * (a / b);
  return clamp(v, 0.0, 1.0);
}
vec3 toSrgb(vec3 c) {
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}

void main() {
  vec2 v = vUv * 2.0 - 1.0;
  float r2 = dot(v, v);
  vec2 uv = vUv;
  float cover = 0.0;
  if (uWet > 0.01) {
    vec2 lens = vUv * vec2(uRes.x / uRes.y, 1.0);
    vec3 b = beads(lens, 5.0, uWet * 0.3, 1.0) + beads(lens + 3.7, 13.0, uWet * 0.35, 9.0) * 0.6;
    b *= 0.35 + 0.65 * smoothstep(0.05, 0.9, r2);
    uv += b.xy * vec2(uRes.y / uRes.x, 1.0) * 0.035;
    cover = clamp(b.z, 0.0, 1.0);
  }
  // a touch of lateral colour fringing toward the corners
  vec2 ca = v * r2 * 0.0018;
  vec3 col;
  col.r = texture2D(tScene, uv + ca).r;
  col.g = texture2D(tScene, uv).g;
  col.b = texture2D(tScene, uv - ca).b;
  vec3 bloom = texture2D(tBloom, uv).rgb;
  vec3 wide = texture2D(tWide, uv).rgb;
  if (cover > 0.001) {
    // a bead mostly bends the picture; it only catches a faint glint of its own
    col *= 1.0 - 0.12 * cover;
    col += vec3(0.6, 0.75, 1.0) * cover * cover * (0.006 + 0.2 * uFlash);
  }
  col += bloom * uBloom + wide * uBloom * 0.6;
  col += texture2D(tRays, vUv).rgb;
  col *= uExposure * (1.0 - uVignette * smoothstep(0.25, 2.1, r2));

  vec3 c = aces(col / 0.6);
  // grade: split tone, contrast, saturation
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c += uShadowTint * (1.0 - smoothstep(0.0, 0.45, l)) + uHighlightTint * smoothstep(0.5, 1.0, l);
  c = mix(vec3(l), c, uSaturation);
  c = mix(c, c * c * (3.0 - 2.0 * c), uContrast);
  c = toSrgb(clamp(c, 0.0, 1.0));
  float n = hash12(gl_FragCoord.xy + fract(uTime) * 311.7) - 0.5;
  c += n * uGrain * (1.0 - 0.6 * l);
  gl_FragColor = vec4(c, 1.0);
}`;

export class Post {
  constructor(renderer) {
    this.renderer = renderer;
    const half = { type: THREE.HalfFloatType, depthBuffer: false };
    this.scene = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: 4 });
    this.mips = Array.from({ length: 6 }, () => new THREE.WebGLRenderTarget(2, 2, half));
    this.rays = new THREE.WebGLRenderTarget(2, 2, half);

    this.down = fullscreenPass(DOWN, {
      tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uFirst: { value: 0 }, uThreshold: { value: 1.15 },
    });
    this.up = fullscreenPass(UP, {
      tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uGain: { value: 1 },
    }, { transparent: true, blending: THREE.AdditiveBlending });
    this.raysPass = fullscreenPass(RAYS, {
      tSrc: { value: null }, uSun: { value: new THREE.Vector2(0.5, 0.5) }, uStrength: { value: 0 }, uAspect: { value: 1 },
    });
    this.u = {
      tScene: { value: this.scene.texture }, tBloom: { value: this.mips[0].texture },
      tWide: { value: this.mips[2].texture }, tRays: { value: this.rays.texture },
      uRes: { value: new THREE.Vector2(1, 1) }, uTime: { value: 0 }, uExposure: { value: 1 },
      uBloom: { value: 0.06 }, uWet: { value: 0 }, uFlash: { value: 0 }, uGrain: { value: 0.028 },
      uVignette: { value: 0.32 }, uSaturation: { value: 1.06 }, uContrast: { value: 0.22 },
      uShadowTint: { value: new THREE.Vector3(-0.004, 0.004, 0.012) },
      uHighlightTint: { value: new THREE.Vector3(0.012, 0.004, -0.008) },
    };
    this.final = fullscreenPass(FINAL, this.u);
    this.sunScreen = new THREE.Vector3();
  }

  // MSAA level of the HDR buffer: 4, 2 or 0
  setSamples(n) {
    if (this.scene.samples === n) return;
    const { width, height } = this.scene;
    this.scene.dispose();
    this.scene = new THREE.WebGLRenderTarget(width, height, { type: THREE.HalfFloatType, samples: n });
    this.u.tScene.value = this.scene.texture;
  }

  setSize(w, h) {
    this.scene.setSize(w, h);
    this.u.uRes.value.set(w, h);
    let mw = w, mh = h;
    for (const m of this.mips) {
      mw = Math.max(1, Math.round(mw / 2));
      mh = Math.max(1, Math.round(mh / 2));
      m.setSize(mw, mh);
    }
    this.rays.setSize(this.mips[1].width, this.mips[1].height);
    this.raysPass.material.uniforms.uAspect.value = w / h;
  }

  // sunDir: world direction of the sun. rays: 0..1 strength of light shafts.
  render(scene, camera, { time, sunDir, rays }) {
    const r = this.renderer;
    this.u.uTime.value = time;
    r.setRenderTarget(this.scene);
    r.render(scene, camera);

    const du = this.down.material.uniforms;
    let src = this.scene;
    this.mips.forEach((m, i) => {
      du.tSrc.value = src.texture;
      du.uTexel.value.set(1 / src.width, 1 / src.height);
      du.uFirst.value = i === 0 ? 1 : 0;
      renderPass(r, this.down, m);
      src = m;
    });

    // light shafts, marched through the thresholded bright pass
    const ru = this.raysPass.material.uniforms;
    this.sunScreen.copy(sunDir).multiplyScalar(1000).add(camera.position).project(camera);
    const facing = this.sunScreen.z < 1 ? THREE.MathUtils.smoothstep(1.6 - Math.hypot(this.sunScreen.x, this.sunScreen.y), 0, 0.8) : 0;
    ru.uStrength.value = rays * facing;
    if (ru.uStrength.value > 0.002) {
      ru.tSrc.value = this.mips[1].texture;
      ru.uSun.value.set(this.sunScreen.x * 0.5 + 0.5, this.sunScreen.y * 0.5 + 0.5);
      renderPass(r, this.raysPass, this.rays);
    } else if (this._raysOn !== false) {
      r.setRenderTarget(this.rays);
      r.clear();
    }
    this._raysOn = ru.uStrength.value > 0.002;

    // upsample: each level is added onto the one above it, so nothing may be cleared
    const uu = this.up.material.uniforms;
    r.autoClear = false;
    for (let i = this.mips.length - 1; i > 0; i--) {
      uu.tSrc.value = this.mips[i].texture;
      uu.uTexel.value.set(1 / this.mips[i].width, 1 / this.mips[i].height);
      renderPass(r, this.up, this.mips[i - 1]);
    }
    r.autoClear = true;
    renderPass(r, this.final, null);
  }
}
