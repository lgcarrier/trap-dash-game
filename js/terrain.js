import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { PLACES } from './geo.js';
import { makeNoise } from './world.js';
import { seeded } from './waves.js';
import { rockTextures, paintTexture, glowTexture } from './textures.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

// ---- the mainland and Île Bonaventure, from surveyed elevation -------------------------
const LAND_VERT = /* glsl */ `
varying vec3 vWorld;
varying vec3 vN;
void main() {
  vWorld = position;
  vN = normal;
  gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
}`;

const LAND_FRAG = /* glsl */ `
uniform samplerCube uSky;
uniform sampler2D uNoise;
uniform vec3 uSunCol, uSunDir;
uniform float uSunLight, uFogDensity, uFlash, uRain;
varying vec3 vWorld;
varying vec3 vN;
float sat(float x) { return clamp(x, 0.0, 1.0); }
void main() {
  // the grid is too coarse to hold a cliff edge, so steep ground takes its
  // normal from the actual triangle and stays crisp
  vec3 Ng = normalize(cross(dFdx(vWorld), dFdy(vWorld)));
  vec3 Nv = normalize(vN);
  if (dot(Ng, Nv) < 0.0) Ng = -Ng;
  vec3 N = normalize(mix(Nv, Ng, smoothstep(0.42, 0.72, 1.0 - Ng.y)));
  float h = vWorld.y;
  vec2 p = vWorld.xz;

  vec4 big = texture2D(uNoise, p * 0.0013);
  vec4 mid = texture2D(uNoise, p * 0.011);
  vec4 fine = texture2D(uNoise, p * 0.09);
  // on rock faces, project the pattern onto the wall so beds run level
  vec4 wallA = texture2D(uNoise, vec2((p.x + p.y) * 0.006, h * 0.021));
  vec4 wallB = texture2D(uNoise, vec2((p.x - p.y) * 0.031, h * 0.05));

  float slope = 1.0 - N.y;
  float rock = smoothstep(0.30, 0.52, slope + (mid.g - 0.5) * 0.22);

  // Percé's cliffs: red conglomerate and sandstone, buff and grey limestone above
  float bed = wallA.g * 0.65 + wallB.b * 0.35;
  vec3 rockCol = mix(vec3(0.40, 0.14, 0.085), vec3(0.52, 0.36, 0.23), smoothstep(0.38, 0.66, bed));
  rockCol = mix(rockCol, vec3(0.36, 0.34, 0.31), smoothstep(0.5, 0.78, big.g * 0.7 + h * 0.0022));
  rockCol *= (1.0 - 0.45 * wallB.r) * (0.75 + 0.5 * fine.b);

  // boreal forest with a few meadows on the low ground
  vec3 forest = mix(vec3(0.030, 0.075, 0.032), vec3(0.075, 0.15, 0.05), mid.g) * (0.65 + 0.7 * fine.g);
  vec3 grass = mix(vec3(0.16, 0.27, 0.07), vec3(0.28, 0.31, 0.12), mid.b);
  float meadow = smoothstep(0.52, 0.68, big.b) * (1.0 - smoothstep(50.0, 130.0, h));
  vec3 veg = mix(forest, grass, meadow);

  float beach = (1.0 - smoothstep(1.2, 3.6, h)) * (1.0 - rock);
  vec3 shingle = vec3(0.50, 0.42, 0.36) * (0.65 + 0.6 * fine.b);

  vec3 alb = mix(veg, rockCol, rock);
  alb = mix(alb, shingle, beach);
  alb *= mix(0.5, 1.0, smoothstep(0.0, 1.0, h)) * (1.0 - 0.25 * uRain);   // dark and wet at the tide line

  // lumpy tree canopy and broken rock catch the light unevenly
  vec3 bump = vec3(mid.g + fine.g - 1.0, 0.0, mid.b + fine.b - 1.0);
  vec3 Nd = normalize(N + bump * mix(0.75, 0.45, rock));
  // light wraps a little way round trees and broken ground
  float ndl = sat((dot(Nd, uSunDir) + 0.25) / 1.25);
  float sunVis = textureLod(uSky, uSunDir, 3.0).a;
  vec3 amb = textureLod(uSky, normalize(Nd + vec3(0.0, 0.5, 0.0)), 7.0).rgb;
  float ao = mix(0.55 + 0.45 * fine.g, 0.7 + 0.3 * (1.0 - wallB.r), rock);
  vec3 col = alb * (uSunCol * uSunLight * (0.12 + 0.88 * sunVis) * ndl * 0.33 + amb * ao);
  col += alb * vec3(0.6, 0.75, 1.0) * uFlash * 1.2;

  float dist = distance(cameraPosition, vWorld);
  vec3 V = (cameraPosition - vWorld) / dist;
  float fg = 1.0 - exp(-pow(dist * uFogDensity, 2.0));
  col = mix(col, textureLod(uSky, normalize(vec3(-V.x, 0.07, -V.z)), 4.5).rgb, fg);
  gl_FragColor = vec4(col, 1.0);
}`;

function buildLand(geo, uniforms) {
  const { nx, nz, hcell, H, rect } = geo;
  const pos = new Float32Array(nx * nz * 3);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const k = (j * nx + i) * 3;
    pos[k] = rect.x0 + i * hcell; pos[k + 1] = H[j * nx + i]; pos[k + 2] = rect.z0 + j * hcell;
  }
  // skip cells that are entirely deep water: the ocean covers them anyway
  const idx = [];
  for (let j = 0; j < nz - 1; j++) for (let i = 0; i < nx - 1; i++) {
    const a = j * nx + i, b = a + nx;
    if (Math.max(H[a], H[a + 1], H[b], H[b + 1]) < -3) continue;
    idx.push(a, b, a + 1, a + 1, b, b + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  const m = new THREE.Mesh(g, new THREE.ShaderMaterial({ uniforms, vertexShader: LAND_VERT, fragmentShader: LAND_FRAG }));
  m.frustumCulled = false;
  return m;
}

// ---- surface nets: turn a grid of signed distances into a smooth mesh --------------------
function surfaceNets(f, nx, ny, nz) {
  const at = (i, j, k) => f[i + nx * (j + ny * k)];
  const cell = new Int32Array(nx * ny * nz).fill(-1);
  const verts = [], quads = [];
  const E = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
  const c = new Float32Array(8);
  for (let k = 0; k < nz - 1; k++) for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    let neg = 0;
    for (let b = 0; b < 8; b++) { c[b] = at(i + (b & 1), j + ((b >> 1) & 1), k + ((b >> 2) & 1)); if (c[b] < 0) neg++; }
    if (neg === 0 || neg === 8) continue;
    let sx = 0, sy = 0, sz = 0, n = 0;
    for (const [a, b] of E) {
      if ((c[a] < 0) === (c[b] < 0)) continue;
      const t = c[a] / (c[a] - c[b]);
      sx += (a & 1) + ((b & 1) - (a & 1)) * t;
      sy += ((a >> 1) & 1) + (((b >> 1) & 1) - ((a >> 1) & 1)) * t;
      sz += ((a >> 2) & 1) + (((b >> 2) & 1) - ((a >> 2) & 1)) * t;
      n++;
    }
    cell[i + nx * (j + ny * k)] = verts.length / 3;
    verts.push(i + sx / n, j + sy / n, k + sz / n);
  }
  const C = (i, j, k) => cell[i + nx * (j + ny * k)];
  for (let k = 1; k < nz - 1; k++) for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
    const v = at(i, j, k) < 0;
    if (v !== at(i + 1, j, k) < 0) quads.push(C(i, j - 1, k - 1), C(i, j, k - 1), C(i, j, k), C(i, j - 1, k));
    if (v !== at(i, j + 1, k) < 0) quads.push(C(i - 1, j, k - 1), C(i, j, k - 1), C(i, j, k), C(i - 1, j, k));
    if (v !== at(i, j, k + 1) < 0) quads.push(C(i - 1, j - 1, k), C(i, j - 1, k), C(i, j, k), C(i - 1, j, k));
  }
  return { verts, quads };
}

// ---- Rocher Percé and the Obelisk -------------------------------------------------------
function buildStack(stack, seed, mat) {
  const n = makeNoise(seed);
  const S = 2.5, pad = 16;
  const u0 = -pad, v0 = stack.vMin - pad, y0 = -6;
  const nu = Math.ceil((stack.length + pad * 2) / S) + 1;
  const nv = Math.ceil((stack.vMax - stack.vMin + pad * 2) / S) + 1;
  const ny = Math.ceil((stack.height + 14 - y0) / S) + 1;
  const topAt = (u, v) => {
    const s = clamp(u / stack.length, 0, 1);
    return stack.height * (1 - 0.09 * s - 0.27 * smooth(0.5, 1, s)) + 3.5 * n.fbm(u * 0.03, v * 0.03, 7.1, 3);
  };
  // footprint distance is the same for every height, so work it out once per column
  const foot = new Float32Array(nu * nv);
  for (let k = 0; k < nv; k++) for (let i = 0; i < nu; i++) foot[k * nu + i] = stack.foot(u0 + i * S, v0 + k * S);
  const f = new Float32Array(nu * ny * nv);
  for (let k = 0; k < nv; k++) for (let i = 0; i < nu; i++) {
    const u = u0 + i * S, v = v0 + k * S, d2 = foot[k * nu + i], top = topAt(u, v);
    if (d2 > 26) { for (let j = 0; j < ny; j++) f[i + nu * (j + ny * k)] = d2; continue; }
    for (let j = 0; j < ny; j++) {
      const y = y0 + j * S, t = clamp(y / top, 0, 1);
      // vertical flutes: the beds stand almost on end, so noise is stretched along y
      const flute = 5.5 * n.fbm(u * 0.055, y * 0.011, v * 0.055, 4) + 2.2 * (n.ridged(u * 0.16, y * 0.03, v * 0.16, 3) - 0.6);
      const inset = stack.taper * Math.pow(t, 1.5) - 6 * Math.exp(-Math.max(y, 0) / 4.5) + flute;
      let d = Math.max(d2 + inset, y - top);
      if (stack.arch) {
        const a = stack.arch, du = (u - a.u) / a.half, dy = Math.max(y, 0) / (a.height + 1.2 * n.fbm(u * 0.2, v * 0.2, 3.3, 2));
        d = Math.max(d, -(Math.hypot(du, dy) - 1) * a.half);
      }
      f[i + nu * (j + ny * k)] = d;
    }
  }
  const { verts, quads } = surfaceNets(f, nu, ny, nv);
  const count = verts.length / 3;
  const pos = new Float32Array(count * 3), nrm = new Float32Array(count * 3), col = new Float32Array(count * 3), uv = new Float32Array(count * 2);
  const F = (i, j, k) => f[clamp(i, 0, nu - 1) + nu * (clamp(j, 0, ny - 1) + ny * clamp(k, 0, nv - 1))];
  const w = [0, 0];
  for (let q = 0; q < count; q++) {
    const gi = verts[q * 3], gj = verts[q * 3 + 1], gk = verts[q * 3 + 2];
    const u = u0 + gi * S, y = y0 + gj * S, v = v0 + gk * S;
    stack.toWorld(u, v, w);
    pos[q * 3] = w[0]; pos[q * 3 + 1] = y; pos[q * 3 + 2] = w[1];
    // normal from the field's gradient, turned from the stack's frame into the world
    const i = Math.round(gi), j = Math.round(gj), k = Math.round(gk);
    const gu = F(i + 1, j, k) - F(i - 1, j, k), gy = F(i, j + 1, k) - F(i, j - 1, k), gv = F(i, j, k + 1) - F(i, j, k - 1);
    const nxw = gu * stack.ax - gv * stack.az, nzw = gu * stack.az + gv * stack.ax, l = Math.hypot(nxw, gy, nzw) || 1;
    nrm[q * 3] = nxw / l; nrm[q * 3 + 1] = gy / l; nrm[q * 3 + 2] = nzw / l;
    uv[q * 2] = (u + v) / 13; uv[q * 2 + 1] = y / 13;

    // colour: warm ochre limestone streaked with red and grey, grass on top, weed at the tide line
    const top = topAt(u, v), up = gy / l;
    const streak = 0.5 + 0.5 * n.fbm(u * 0.09, y * 0.012, v * 0.09 + 4, 4);
    const patch = 0.5 + 0.5 * n.fbm(u * 0.02, y * 0.02, v * 0.02 + 9, 3);
    let r = 0.50, g = 0.34, b = 0.21;                                    // buff ochre
    const red = smooth(0.45, 0.75, streak);
    r += (0.46 - r) * red; g += (0.20 - g) * red; b += (0.11 - b) * red; // iron-red beds
    const grey = smooth(0.55, 0.85, patch);
    r += (0.44 - r) * grey * 0.8; g += (0.41 - g) * grey * 0.8; b += (0.37 - b) * grey * 0.8;
    const shade = 0.72 + 0.45 * n.fbm(u * 0.3, y * 0.3, v * 0.3, 3);
    r *= shade; g *= shade; b *= shade;
    // guano below the ledges where the gannets and cormorants sit
    const guano = smooth(0.55, 0.9, n.fbm(u * 0.07, y * 0.02, v * 0.07 + 20, 3) + 0.5) * smooth(0.35, 0.8, y / top) * (1 - Math.abs(up)) * 0.5;
    r += (0.7 - r) * guano; g += (0.69 - g) * guano; b += (0.64 - b) * guano;
    const turf = smooth(0.55, 0.85, up) * smooth(top - 9, top - 3, y);
    r += (0.12 - r) * turf; g += (0.19 - g) * turf; b += (0.06 - b) * turf;
    const wet = 1 - smooth(0.3, 3.2, y);
    r += (0.05 - r) * wet * 0.85; g += (0.065 - g) * wet * 0.85; b += (0.05 - b) * wet * 0.85;
    col[q * 3] = r; col[q * 3 + 1] = g; col[q * 3 + 2] = b;
  }
  // triangles, each turned to face the way the rock's surface does
  const idx = [];
  const tri = (a, b, c) => {
    if (a < 0 || b < 0 || c < 0) return;
    const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2];
    const e1x = pos[b * 3] - ax, e1y = pos[b * 3 + 1] - ay, e1z = pos[b * 3 + 2] - az;
    const e2x = pos[c * 3] - ax, e2y = pos[c * 3 + 1] - ay, e2z = pos[c * 3 + 2] - az;
    const fx = e1y * e2z - e1z * e2y, fy = e1z * e2x - e1x * e2z, fz = e1x * e2y - e1y * e2x;
    const d = fx * (nrm[a * 3] + nrm[b * 3] + nrm[c * 3]) + fy * (nrm[a * 3 + 1] + nrm[b * 3 + 1] + nrm[c * 3 + 1]) + fz * (nrm[a * 3 + 2] + nrm[b * 3 + 2] + nrm[c * 3 + 2]);
    if (d >= 0) idx.push(a, b, c); else idx.push(a, c, b);
  };
  for (let q = 0; q < quads.length; q += 4) { tri(quads[q], quads[q + 1], quads[q + 2]); tri(quads[q], quads[q + 2], quads[q + 3]); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(idx);
  const m = new THREE.Mesh(g, mat);
  m.receiveShadow = true;
  return m;
}

// ---- gannets --------------------------------------------------------------------------------
function buildBirds(geo, timeUniform) {
  const COUNT = 130, rnd = seeded(1534);
  const g = new THREE.InstancedBufferGeometry();
  // body in the middle, a wing each side: x is the span
  g.setAttribute('position', new THREE.Float32BufferAttribute([
    -1.0, 0, 0.08, -0.45, 0, -0.16, -0.45, 0, 0.2, -0.45, 0, -0.16, 0, 0, -0.42, 0, 0, 0.38, -0.45, 0, -0.16, 0, 0, 0.38, -0.45, 0, 0.2,
    1.0, 0, 0.08, 0.45, 0, 0.2, 0.45, 0, -0.16, 0.45, 0, -0.16, 0, 0, 0.38, 0, 0, -0.42, 0.45, 0, -0.16, 0.45, 0, 0.2, 0, 0, 0.38,
  ], 3));
  const orbit = new Float32Array(COUNT * 4), wing = new Float32Array(COUNT * 4);
  const c = [0, 0];
  geo.rock.toWorld(geo.rock.length * 0.45, 0, c);
  for (let i = 0; i < COUNT; i++) {
    const nearRock = i < 85;
    const cx = nearRock ? c[0] + (rnd() - 0.5) * 380 : (rnd() - 0.5) * 2600;
    const cz = nearRock ? c[1] + (rnd() - 0.5) * 260 : (rnd() - 0.5) * 2600;
    orbit.set([cx, nearRock ? 55 + rnd() * 70 : 12 + rnd() * 40, cz, 35 + rnd() * 150], i * 4);
    wing.set([rnd() * 6.28, (rnd() < 0.5 ? -1 : 1) * (9 + rnd() * 7), 0.75 + rnd() * 0.5, rnd()], i * 4);
  }
  g.setAttribute('aOrbit', new THREE.InstancedBufferAttribute(orbit, 4));   // centre xyz, radius
  g.setAttribute('aWing', new THREE.InstancedBufferAttribute(wing, 4));     // phase, speed (m/s, signed), size, flap offset
  g.instanceCount = COUNT;
  const mat = new THREE.ShaderMaterial({
    uniforms: { uTime: timeUniform, uLight: { value: new THREE.Color(1, 1, 1) }, uFogDensity: { value: 0.0003 }, uFog: { value: new THREE.Color() } },
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      attribute vec4 aOrbit; attribute vec4 aWing;
      uniform float uTime;
      varying float vTip; varying float vDist;
      void main() {
        float a = aWing.x + uTime * aWing.y / aOrbit.w;
        vec3 centre = aOrbit.xyz + vec3(cos(a), 0.0, sin(a)) * aOrbit.w;
        centre.y += sin(uTime * 0.31 + aWing.x * 3.0) * 6.0;
        vec2 fwd = vec2(-sin(a), cos(a)) * sign(aWing.y);
        // glide most of the time, flap in bursts
        float burst = smoothstep(0.2, 0.6, sin(uTime * 0.45 + aWing.w * 30.0));
        float flap = sin(uTime * 7.5 + aWing.w * 50.0) * (0.25 + 0.55 * burst);
        vec3 p = position * 1.9 * aWing.z;
        p.y += abs(position.x) * flap - 0.12 * abs(position.x);
        vec3 w = centre + vec3(fwd.x * p.z - fwd.y * p.x, p.y, fwd.y * p.z + fwd.x * p.x);
        vTip = abs(position.x);
        vDist = distance(w, cameraPosition);
        gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uLight, uFog; uniform float uFogDensity;
      varying float vTip; varying float vDist;
      void main() {
        // gannet: white with black wing tips
        vec3 c = mix(vec3(0.85), vec3(0.03), smoothstep(0.62, 0.72, vTip)) * uLight;
        gl_FragColor = vec4(mix(c, uFog, 1.0 - exp(-pow(vDist * uFogDensity, 2.0))), 1.0);
      }`,
  });
  const m = new THREE.Mesh(g, mat);
  m.frustumCulled = false;
  return m;
}

// ---- the works of man: wharf, village, church ---------------------------------------------
function buildVillage(geo, scene) {
  const grp = new THREE.Group();
  const M = (o) => new THREE.MeshStandardMaterial(o);
  const concrete = M({ color: 0x8a8a84, roughness: 0.9 });
  const timber = M({ color: 0x3a2c20, roughness: 0.9 });

  // wharf: a deck on piles, running out from the village shore
  const [sx, sz] = PLACES.wharfShore, [ex, ez] = PLACES.wharfEnd;
  const len = Math.hypot(ex - sx, ez - sz) + 30, ang = Math.atan2(ex - sx, ez - sz);
  const wharf = new THREE.Group();
  wharf.position.set((sx + ex) / 2, 0, (sz + ez) / 2);
  wharf.rotation.y = ang;
  const deck = new THREE.Mesh(new THREE.BoxGeometry(13, 1.2, len), concrete);
  deck.position.y = 3.1;
  wharf.add(deck);
  const piles = [];
  for (let z = -len / 2 + 3; z < len / 2; z += 7) for (const x of [-6.2, 6.2]) piles.push(new THREE.CylinderGeometry(0.45, 0.45, 9, 8).translate(x, -1, z));
  wharf.add(new THREE.Mesh(mergeGeometries(piles), timber));
  const shed = new THREE.Mesh(new THREE.BoxGeometry(7, 4, 12), M({ map: paintTexture('#b9382c'), roughness: 0.8 }));
  shed.position.set(0, 5.7, -len / 2 + 34);
  wharf.add(shed);
  const lampGeo = [], lampPos = [];
  for (let z = -len / 2 + 20; z < len / 2; z += 26) {
    lampGeo.push(new THREE.CylinderGeometry(0.09, 0.12, 6, 6).translate(5.6, 6.7, z));
    lampPos.push(new THREE.Vector3(5.6, 9.8, z));
  }
  wharf.add(new THREE.Mesh(mergeGeometries(lampGeo), M({ color: 0x2a2d30, roughness: 0.6, metalness: 0.6 })));
  grp.add(wharf);
  wharf.updateMatrixWorld(true);
  const lights = lampPos.map((p) => p.applyMatrix4(wharf.matrixWorld));
  // the wharf is an obstacle too
  const hx = (ex - sx) / (len - 30), hz = (ez - sz) / (len - 30);
  geo.wharf = (x, z) => {
    const t = clamp((x - sx) * hx + (z - sz) * hz, -15, len - 15);
    return Math.hypot(x - (sx + hx * t), z - (sz + hz * t)) - 8.5;
  };

  // houses along the low ground behind the shore
  const rnd = seeded(1848);
  const wallGeo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  const roofGeo = new THREE.CylinderGeometry(0.02, 0.76, 0.55, 4, 1).rotateY(Math.PI / 4).translate(0, 1.27, 0);
  const spots = [];
  let guard = 0;
  while (spots.length < 170 && guard++ < 9000) {
    const x = -2700 + rnd() * 1650, z = -1500 + rnd() * 2300;
    const f = geo.shore(x, z), h = geo.height(x, z);
    if (f > -28 || f < -520 || h > 46 || h < 2.5) continue;
    if (Math.abs(geo.height(x + 14, z) - geo.height(x - 14, z)) + Math.abs(geo.height(x, z + 14) - geo.height(x, z - 14)) > 5.5) continue;
    if (spots.some((s) => Math.hypot(s.x - x, s.z - z) < 24)) continue;
    spots.push({ x, z, h });
  }
  const walls = new THREE.InstancedMesh(wallGeo, M({ roughness: 0.8 }), spots.length);
  const roofs = new THREE.InstancedMesh(roofGeo, M({ roughness: 0.7 }), spots.length);
  const wallCols = [0xf1ede2, 0xf1ede2, 0xe9d9a6, 0xc7dbe2, 0xb9382c, 0xe2c7b0, 0x9fb7a2];
  const roofCols = [0x3b3f44, 0x5a2a22, 0x2f4a3f, 0x6e6e6a];
  const mx = new THREE.Matrix4(), q = new THREE.Quaternion(), col = new THREE.Color(), up = new THREE.Vector3(0, 1, 0);
  spots.forEach((s, i) => {
    const w = 8 + rnd() * 6, d = 7 + rnd() * 5, hh = 4.5 + rnd() * 3.5;
    q.setFromAxisAngle(up, rnd() * 3.14);
    mx.compose(new THREE.Vector3(s.x, s.h - 0.4, s.z), q, new THREE.Vector3(w, hh, d));
    walls.setMatrixAt(i, mx);
    walls.setColorAt(i, col.setHex(wallCols[Math.floor(rnd() * wallCols.length)]));
    mx.compose(new THREE.Vector3(s.x, s.h - 0.4, s.z), q, new THREE.Vector3(w, hh, d));
    roofs.setMatrixAt(i, mx);
    roofs.setColorAt(i, col.setHex(roofCols[Math.floor(rnd() * roofCols.length)]));
    if (rnd() < 0.85) lights.push(new THREE.Vector3(s.x + (rnd() - 0.5) * 5, s.h + hh * 0.55, s.z + (rnd() - 0.5) * 5));
  });
  grp.add(walls, roofs);

  // Église Saint-Michel: stone nave and a tall spire, the landmark of the village
  {
    const [cx, cz] = PLACES.church, ch = geo.height(cx, cz);
    const stone = M({ color: 0x9a7f66, roughness: 0.9 }), lead = M({ color: 0x5d6f6a, roughness: 0.5, metalness: 0.3 });
    const c = new THREE.Group();
    const nave = new THREE.Mesh(new THREE.BoxGeometry(15, 11, 34), stone); nave.position.y = 5.5;
    const roof = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 10.8, 7, 4, 1).rotateY(Math.PI / 4), lead); roof.position.y = 14.4; roof.scale.z = 2.3;
    const tower = new THREE.Mesh(new THREE.BoxGeometry(7.5, 24, 7.5), stone); tower.position.set(0, 12, 17);
    const spire = new THREE.Mesh(new THREE.ConeGeometry(5, 17, 8), lead); spire.position.set(0, 32.5, 17);
    c.add(nave, roof, tower, spire);
    c.position.set(cx, ch - 0.5, cz);
    c.rotation.y = 2.3;
    grp.add(c);
    lights.push(new THREE.Vector3(cx, ch + 20, cz));
  }

  // lit windows and lamps, seen from the sea at dusk
  const lp = new Float32Array(lights.length * 3);
  lights.forEach((p, i) => lp.set([p.x, p.y, p.z], i * 3));
  const lg = new THREE.BufferGeometry();
  lg.setAttribute('position', new THREE.BufferAttribute(lp, 3));
  const lightMat = new THREE.PointsMaterial({
    map: glowTexture(), color: new THREE.Color(1.0, 0.66, 0.32), size: 14, sizeAttenuation: true,
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
  });
  const pts = new THREE.Points(lg, lightMat);
  pts.frustumCulled = false;
  grp.add(pts);
  scene.add(grp);
  return { lightMat };
}

export class Terrain {
  constructor(scene, geo, U, noiseTex) {
    this.geo = geo;
    this.uniforms = {
      uSky: U.uSkyTex, uNoise: { value: noiseTex }, uSunCol: U.uSunCol, uSunDir: U.uSunDir,
      uSunLight: { value: 1 }, uFogDensity: { value: 0.0003 }, uFlash: U.uFlash, uRain: { value: 0 },
    };
    if (geo.hasCoast) {
      scene.add(buildLand(geo, this.uniforms));
      this.village = buildVillage(geo, scene);
    }
    const rockMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, ...rockTextures() });
    rockMat.normalScale.set(1.6, 1.6);
    scene.add(buildStack(geo.rock, 31, rockMat), buildStack(geo.obelisk, 47, rockMat));
    this.birds = buildBirds(geo, U.uTime);
    scene.add(this.birds);
  }

  update(wx, fogColor, flash) {
    this.uniforms.uSunLight.value = wx.sun;
    this.uniforms.uFogDensity.value = wx.fog;
    this.uniforms.uRain.value = wx.rain;
    const bu = this.birds.material.uniforms;
    bu.uLight.value.copy(wx.horizon).lerp(wx.zenith, 0.5).multiplyScalar(1.3).addScalar(wx.sun * 0.2 + flash);
    bu.uFog.value.copy(fogColor);
    bu.uFogDensity.value = wx.fog;
    if (this.village) {
      const on = THREE.MathUtils.smoothstep(wx.lamps, 0.2, 0.8);
      this.village.lightMat.opacity = on;
      this.village.lightMat.visible = on > 0.01;
    }
  }
}
