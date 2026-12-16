import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { seeded } from './waves.js';
import { FOG_GLSL } from './AtmosphereManager.js';
import { FOREST_GLSL } from './TerrainShader.js';

// Spruce and fir along the near shore, drawn as one instanced mesh. Trees are
// scattered once over the forest of the biome map and filed into square cells;
// only the cells around the camera are copied into the draw buffer. Each tree
// dithers in as the boat comes closer and rises out of the painted canopy as
// it does, so there is no line where the real trees start.

const CELL = 100;        // metres, side of one cell of the tree index
const SPACING = 7;       // metres between trees before jitter
const REACH = 2700;      // trees are only planted this close to the fishing grounds
const INLAND = 720;      // and no further than this from the water
const STRIDE = 8;        // floats per tree: x, y, z, height, width, tone, turn, seed

function treeGeometry() {
  // unit tree: 1 tall, four drooping tiers of boughs on a short trunk
  const tiers = [[0.12, 0.5, 0.25], [0.33, 0.7, 0.2], [0.53, 0.87, 0.145], [0.72, 1.0, 0.09]];
  const parts = tiers.map(([y0, y1, r], i) => {
    const g = new THREE.ConeGeometry(r, y1 - y0, 7, 1, true);
    g.rotateY(i * 0.7);
    g.translate(0, (y0 + y1) / 2, 0);
    // boughs are bright at their tips and dark where they meet the trunk
    const p = g.attributes.position, shade = new Float32Array(p.count);
    for (let k = 0; k < p.count; k++) shade[k] = 0.42 + 0.58 * Math.min(1, Math.hypot(p.getX(k), p.getZ(k)) / r);
    g.setAttribute('aShade', new THREE.BufferAttribute(shade, 1));
    return g;
  });
  const trunk = new THREE.CylinderGeometry(0.014, 0.022, 0.3, 5, 1, true).translate(0, 0.15, 0);
  trunk.setAttribute('aShade', new THREE.BufferAttribute(new Float32Array(trunk.attributes.position.count).fill(-1), 1));
  const g = mergeGeometries([...parts, trunk]);
  g.deleteAttribute('uv');
  return g;
}

const VERT = /* glsl */ `
attribute vec4 aTree;    // x, y, z of the foot, height
attribute vec4 aVar;     // width, tone, turn, seed
attribute float aShade;
uniform vec2 uFade;      // metres: fully drawn inside x, gone beyond y
uniform float uTime;
varying vec3 vWorld;
varying vec3 vN;
varying float vFade;
varying float vShade;
varying float vTone;
void main() {
  float d = distance(aTree.xz, cameraPosition.xz);
  float fade = 1.0 - smoothstep(uFade.x, uFade.y, d);
  vFade = fade;
  if (fade <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float c = cos(aVar.z), s = sin(aVar.z);
  mat2 turn = mat2(c, s, -s, c);
  vec3 q = position;
  q.xz = turn * q.xz;
  // far trees are short, so they sit down into the canopy they came out of
  float grow = mix(0.4, 1.0, fade);
  vec3 P = aTree.xyz + q * vec3(aVar.x, aTree.w * grow, aVar.x);
  float sway = sin(uTime * 1.1 + aVar.w * 40.0) + 0.5 * sin(uTime * 2.3 + aVar.w * 17.0);
  P.x += position.y * position.y * sway * 0.018 * aTree.w;
  vec3 n = normal;
  n.xz = turn * n.xz;
  vN = normalize(vec3(n.x / aVar.x, n.y / (aTree.w * grow), n.z / aVar.x));
  vWorld = P;
  vShade = aShade;
  vTone = aVar.y;
  gl_Position = projectionMatrix * viewMatrix * vec4(P, 1.0);
}`;

const FRAG = /* glsl */ `
uniform samplerCube uSky;
uniform vec3 uSunCol, uSunDir;
uniform float uSunLight, uFogDensity, uFlash, uRain;
varying vec3 vWorld;
varying vec3 vN;
varying float vFade;
varying float vShade;
varying float vTone;
${FOG_GLSL}
${FOREST_GLSL}
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
void main() {
  if (vFade < ign(gl_FragCoord.xy) * 0.999 + 0.001) discard;
  vec3 N = normalize(vN);
  bool trunk = vShade < 0.0;
  float shade = trunk ? 0.6 : vShade;
  vec3 alb = trunk ? vec3(0.085, 0.062, 0.045) : spruceColor(vTone);
  alb *= 1.0 - 0.22 * uRain;
  float ndl = clamp((dot(N, uSunDir) + 0.3) / 1.3, 0.0, 1.0);
  float sunVis = textureLod(uSky, uSunDir, 3.0).a;
  vec3 sunL = uSunCol * uSunLight * (0.12 + 0.88 * sunVis);
  vec3 amb = textureLod(uSky, normalize(N + vec3(0.0, 0.5, 0.0)), 7.0).rgb;
  vec3 col = alb * (sunL * ndl * 0.33 * (0.3 + 0.7 * shade) + amb * (0.25 + 0.6 * shade));
  col += alb * vec3(0.6, 0.75, 1.0) * uFlash * 1.2;
  vec3 toCam = cameraPosition - vWorld;
  float dist = length(toCam);
  float fg = seaFog(dist, cameraPosition.y, vWorld.y, uFogDensity);
  col = mix(col, textureLod(uSky, normalize(vec3(-toCam.x, 0.07 * dist, -toCam.z)), 4.5).rgb, fg);
  gl_FragColor = vec4(col, 1.0);
}`;

export class ConiferLOD {
  // biome: from buildBiome (TerrainShader.js). U: the game's shared uniforms.
  constructor(geo, biome, U) {
    const rnd = seeded(2077);
    const cells = new Map();
    let total = 0;
    const R2 = REACH * REACH, x0 = Math.max(-REACH, geo.rect.x0 + 20), x1 = Math.min(REACH, geo.rect.x0 + geo.rect.w - 20);
    const z0 = Math.max(-REACH, geo.rect.z0 + 20), z1 = Math.min(REACH, geo.rect.z0 + geo.rect.d - 20);
    for (let gz = z0; gz < z1; gz += SPACING) for (let gx = x0; gx < x1; gx += SPACING) {
      const x = gx + (rnd() - 0.5) * SPACING * 0.95, z = gz + (rnd() - 0.5) * SPACING * 0.95;
      const r1 = rnd(), r2 = rnd(), r3 = rnd(), r4 = rnd();
      if (x * x + z * z > R2) continue;
      const f = geo.shore(x, z);
      if (f > -6 || f < -INLAND) continue;
      if (biome.forestAt(x, z) < 0.35 + r1 * 0.45) continue;
      // wind-cut and short at the edge of the sea, full height behind
      const shelter = 0.55 + 0.45 * Math.min(1, Math.max(0, (-f - 10) / 110));
      const height = (6.5 + r2 * r2 * 9) * shelter;
      const key = Math.floor(x / CELL) + ',' + Math.floor(z / CELL);
      let c = cells.get(key);
      if (!c) cells.set(key, c = []);
      c.push(x, geo.height(x, z) - 0.4, z, height, height * (0.36 + r3 * 0.2), r4, r1 * 6.283, r3);
      total++;
    }
    this.cells = [];
    for (const [key, list] of cells) {
      const [cx, cz] = key.split(',').map(Number);
      this.cells.push({ x: (cx + 0.5) * CELL, z: (cz + 0.5) * CELL, data: new Float32Array(list), d: 0 });
    }
    this.total = total;

    this.uniforms = {
      uSky: U.uSkyTex, uSunCol: U.uSunCol, uSunDir: U.uSunDir, uFlash: U.uFlash, uTime: U.uTime,
      uSunLight: { value: 1 }, uFogDensity: { value: 0.0003 }, uRain: { value: 0 },
      uFade: { value: new THREE.Vector2(400, 620) },
    };
    this.material = new THREE.ShaderMaterial({ uniforms: this.uniforms, vertexShader: VERT, fragmentShader: FRAG });
    this.base = treeGeometry();
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), this.material);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.capacity = 0;
    this.last = new THREE.Vector2(1e9, 1e9);
    this.drawn = 0;
  }

  // near/far: metres between which trees fade out. max: most trees drawn at once (0 = none).
  setQuality({ near, far, max }) {
    this.uniforms.uFade.value.set(near, far);
    this.far = far;
    if (max !== this.capacity) {
      this.capacity = max;
      this.mesh.geometry.dispose();
      const g = new THREE.InstancedBufferGeometry();
      g.setIndex(this.base.index);
      for (const name of ['position', 'normal', 'aShade']) g.setAttribute(name, this.base.attributes[name]);
      this.buffer = new THREE.InstancedInterleavedBuffer(new Float32Array(Math.max(1, max) * STRIDE), STRIDE);
      this.buffer.setUsage(THREE.DynamicDrawUsage);
      g.setAttribute('aTree', new THREE.InterleavedBufferAttribute(this.buffer, 4, 0));
      g.setAttribute('aVar', new THREE.InterleavedBufferAttribute(this.buffer, 4, 4));
      g.instanceCount = 0;
      this.mesh.geometry = g;
    }
    this.last.set(1e9, 1e9);
  }

  // Refill the draw buffer when the camera has moved far enough to matter.
  update(camera) {
    if (!this.capacity) { this.mesh.visible = false; this.drawn = 0; return; }
    const cx = camera.position.x, cz = camera.position.z;
    const SLACK = 45;
    if (Math.hypot(cx - this.last.x, cz - this.last.y) < SLACK) return;
    this.last.set(cx, cz);
    const reach = this.far + SLACK + CELL * 0.71;
    const near = [];
    for (const c of this.cells) {
      c.d = Math.hypot(c.x - cx, c.z - cz);
      if (c.d < reach) near.push(c);
    }
    near.sort((a, b) => a.d - b.d);   // if the buffer fills, it is the far cells that go without
    const out = this.buffer.array, room = this.capacity * STRIDE;
    let n = 0;
    for (const c of near) {
      if (n + c.data.length > room) break;
      out.set(c.data, n);
      n += c.data.length;
    }
    this.buffer.clearUpdateRanges();
    this.buffer.addUpdateRange(0, n);
    this.buffer.needsUpdate = true;
    this.drawn = n / STRIDE;
    this.mesh.geometry.instanceCount = this.drawn;
    this.mesh.visible = this.drawn > 0;
  }

  setWeather(wx) {
    this.uniforms.uSunLight.value = wx.sun;
    this.uniforms.uFogDensity.value = wx.fog;
    this.uniforms.uRain.value = wx.rain;
  }
}
