import * as THREE from 'three';
import { fullscreenPass, renderPass } from './post.js';
import { makeNoise } from './world.js';
import { FOG_GLSL } from './AtmosphereManager.js';

// Land material: the surveyed mesh stays as it is and this shader decides what
// covers it. Slope and height pick between tide-line rock, shingle, bedded
// cliff, meadow and boreal forest. Cliffs are textured from the side so the
// beds run level instead of smearing down the face, and the forest is a field
// of pointed crowns that shade one another, which reads as thousands of trees
// from the water without drawing one.

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

export const CANOPY_TILE = 46;   // metres covered by one tile of the crown texture
const ROCK_TILE = 30;

const BAKE_COMMON = /* glsl */ `
varying vec2 vUv;
vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}
float vnoise(vec2 p, vec2 freq) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash22(mod(i, freq)).x, b = hash22(mod(i + vec2(1., 0.), freq)).x;
  float c = hash22(mod(i + vec2(0., 1.), freq)).x, d = hash22(mod(i + vec2(1., 1.), freq)).x;
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
float fbm(vec2 uv, vec2 freq) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 5; i++) { s += a * vnoise(uv * freq, freq); freq *= 2.0; a *= 0.5; }
  return s;
}`;

// rg = slope of the crown surface, b = its height, a = one tone per tree
const CANOPY_FRAG = /* glsl */ `
${BAKE_COMMON}
// A stand of conifers seen from above: every cell holds one pointed crown.
vec2 crowns(vec2 uv, float freq, float seed) {
  vec2 p = uv * freq, id = floor(p), f = fract(p);
  float best = 0.0, tone = 0.5;
  for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) {
    vec2 o = vec2(float(x), float(y));
    vec2 cell = mod(id + o, freq);
    vec2 r1 = hash22(cell + seed), r2 = hash22(cell + seed + 17.3);
    vec2 c = o + 0.15 + 0.7 * r1 - f;
    float h = (0.5 + 0.5 * r2.y) * (1.0 - length(c) / (0.5 + 0.42 * r2.x));
    if (h > best) { best = h; tone = r1.x; }
  }
  return vec2(best, tone);
}
float height(vec2 uv, out float tone) {
  vec2 a = crowns(uv, 13.0, 0.0), b = crowns(uv, 29.0, 5.0);
  tone = a.x > b.x * 0.45 ? a.y : b.y;
  return max(a.x, b.x * 0.45) + 0.05 * fbm(uv, vec2(64.0));
}
void main() {
  float e = 1.0 / 1024.0, t, tt;
  float h = height(vUv, t);
  float hx = height(vUv + vec2(e, 0.0), tt) - height(vUv - vec2(e, 0.0), tt);
  float hy = height(vUv + vec2(0.0, e), tt) - height(vUv - vec2(0.0, e), tt);
  // crowns stand about 6 m proud of the gaps between them
  vec2 slope = vec2(hx, hy) / (2.0 * e) * (6.0 / ${CANOPY_TILE.toFixed(1)});
  gl_FragColor = vec4(clamp(slope / 4.0, -1.0, 1.0) * 0.5 + 0.5, clamp(h, 0.0, 1.0), t);
}`;

// rg = slope of the rock face, b = its height (dark in the joints), a = tone of the bed
const ROCK_FRAG = /* glsl */ `
${BAKE_COMMON}
vec2 worley(vec2 uv, vec2 freq) {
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
// Sedimentary beds: each one stands out or sits back by its own amount, with
// a groove along every bedding plane and joints cutting down through them.
float height(vec2 uv, out float tone) {
  const float BEDS = 19.0;
  float warp = (fbm(uv, vec2(3.0)) - 0.5) * 0.11 + (fbm(uv + 0.31, vec2(11.0)) - 0.5) * 0.018;
  float s = (uv.y + warp) * BEDS;
  // beds of uneven thickness: a second, slower count pushes the planes around
  s += 0.21 * sin(s * (6.2831853 * 6.0 / BEDS) + 1.3);   // whole turns per tile, so it still wraps
  float id = mod(floor(s), BEDS), f = fract(s);
  vec2 r = hash22(vec2(id, 7.0));
  float groove = smoothstep(0.0, 0.13, f) * (1.0 - smoothstep(0.84, 1.0, f));
  // joints: few, and each bed breaks in its own places
  vec2 w = worley(uv + vec2(r.y, 0.0), vec2(5.0, 2.0));
  float joint = (1.0 - smoothstep(0.0, 0.035, w.y - w.x)) * step(0.35, r.y);
  float rough = fbm(uv, vec2(9.0)), fine = fbm(uv + 0.7, vec2(72.0));
  tone = clamp(r.x * 0.72 + rough * 0.4 - 0.06, 0.0, 1.0);
  return clamp(r.x * 0.42 + groove * 0.3 + rough * 0.24 + fine * 0.14 - joint * 0.3, 0.0, 1.0);
}
void main() {
  float e = 1.0 / 1024.0, t, tt;
  float h = height(vUv, t);
  float hx = height(vUv + vec2(e, 0.0), tt) - height(vUv - vec2(e, 0.0), tt);
  float hy = height(vUv + vec2(0.0, e), tt) - height(vUv - vec2(0.0, e), tt);
  // about 0.7 m of relief across the face
  vec2 slope = vec2(hx, hy) / (2.0 * e) * (0.7 / ${ROCK_TILE.toFixed(1)});
  gl_FragColor = vec4(clamp(slope / 3.0, -1.0, 1.0) * 0.5 + 0.5, h, t);
}`;

function bake(renderer, frag) {
  const rt = new THREE.WebGLRenderTarget(1024, 1024, {
    depthBuffer: false, generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
    wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping,
  });
  rt.texture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const pass = fullscreenPass(frag, {});
  renderPass(renderer, pass, rt);
  renderer.setRenderTarget(null);
  pass.material.dispose();
  return rt.texture;
}

// ---- what grows where -------------------------------------------------------------------
// One value per cell of the elevation grid, worked out on the CPU so the shader
// and the tree placement agree: r = forest, g = slow tone drift, b = meadow tone.
// clearings: [{x, z, r}] where the forest is cut back (houses, the church).
export function buildBiome(geo, clearings = []) {
  const { nx, nz, hcell, H, rect } = geo;
  const n = makeNoise(77);
  const forest = new Float32Array(nx * nz);
  const data = new Uint8Array(nx * nz * 4);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i, x = rect.x0 + i * hcell, z = rect.z0 + j * hcell, h = H[k];
    const gx = (H[j * nx + Math.min(i + 1, nx - 1)] - H[j * nx + Math.max(i - 1, 0)]) / (2 * hcell);
    const gz = (H[Math.min(j + 1, nz - 1) * nx + i] - H[Math.max(j - 1, 0) * nx + i]) / (2 * hcell);
    const slope = 1 - 1 / Math.sqrt(1 + gx * gx + gz * gz);
    const big = clamp(0.5 + 0.8 * n.fbm(x * 0.0016, 3.3, z * 0.0016, 3), 0, 1);
    const meadow = smooth(0.58, 0.72, big) * (1 - smooth(50, 130, h));
    let f = (1 - meadow) * (1 - smooth(0.2, 0.33, slope)) * smooth(3, 9, h);
    // trees stand back from the beach, but come right to the edge of a cliff top
    f *= Math.max(smooth(-14, -45, geo.shore(x, z)), smooth(14, 30, h));
    forest[k] = h > 0 ? f : 0;
    data[k * 4 + 1] = 255 * clamp(0.5 + 0.9 * n.fbm(x * 0.004, 9.1, z * 0.004, 3), 0, 1);
    data[k * 4 + 2] = 255 * clamp(0.5 + 0.9 * n.fbm(x * 0.011, 5.7, z * 0.011, 2), 0, 1);
    data[k * 4 + 3] = 255;
  }
  for (const c of clearings) {
    const R = c.r + 28;
    const i0 = Math.max(0, Math.floor((c.x - R - rect.x0) / hcell)), i1 = Math.min(nx - 1, Math.ceil((c.x + R - rect.x0) / hcell));
    const j0 = Math.max(0, Math.floor((c.z - R - rect.z0) / hcell)), j1 = Math.min(nz - 1, Math.ceil((c.z + R - rect.z0) / hcell));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const d = Math.hypot(rect.x0 + i * hcell - c.x, rect.z0 + j * hcell - c.z);
      forest[j * nx + i] *= smooth(c.r * 0.7, R, d);
    }
  }
  for (let k = 0; k < forest.length; k++) data[k * 4] = 255 * forest[k];
  const tex = new THREE.DataTexture(data, nx, nz, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.minFilter = tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  const forestAt = (x, z) => {
    const gx = clamp((x - rect.x0) / hcell, 0, nx - 1.001), gz = clamp((z - rect.z0) / hcell, 0, nz - 1.001);
    const ix = Math.floor(gx), iz = Math.floor(gz), fx = gx - ix, fz = gz - iz, i = iz * nx + ix;
    return (forest[i] * (1 - fx) + forest[i + 1] * fx) * (1 - fz) + (forest[i + nx] * (1 - fx) + forest[i + nx + 1] * fx) * fz;
  };
  // texel centres sit on the grid nodes
  const rectUniform = new THREE.Vector4(rect.x0 - hcell / 2, rect.z0 - hcell / 2, 1 / (nx * hcell), 1 / (nz * hcell));
  return { tex, forestAt, rect: rectUniform };
}

// Colours and light shared with the instanced conifers, so a tree fading in
// lands on ground of exactly its own colour.
export const FOREST_GLSL = /* glsl */ `
vec3 spruceColor(float tone) {
  return mix(vec3(0.021, 0.056, 0.028), vec3(0.056, 0.116, 0.046), tone);
}`;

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
uniform sampler2D uCanopy, uRock, uBiome, uShore;
uniform vec4 uBiomeRect, uShoreRect;
uniform vec3 uSunCol, uSunDir;
uniform float uSunLight, uFogDensity, uFlash, uRain;
varying vec3 vWorld;
varying vec3 vN;
${FOG_GLSL}
${FOREST_GLSL}
float sat(float x) { return clamp(x, 0.0, 1.0); }
void main() {
  vec3 Nv = normalize(vN);
  float h = vWorld.y;
  vec2 p = vWorld.xz;
  vec3 toCam = cameraPosition - vWorld;
  float dist = length(toCam);
  vec3 V = toCam / dist;
  vec4 biome = texture2D(uBiome, (p - uBiomeRect.xy) * uBiomeRect.zw);
  float far = smoothstep(260.0, 1100.0, dist);

  // ---- cliff: the rock is projected onto the wall from the side, never from above ----
  float slope = 1.0 - Nv.y;
  vec2 bw = pow(abs(Nv.xz) + 1e-4, vec2(3.0));
  bw /= bw.x + bw.y;
  // Percé's beds dip a few degrees, so the coordinates are tilted to match
  const float DIP = 0.16;
  vec2 qx = vec2(p.y + h * DIP, h - p.y * DIP), qz = vec2(p.x + h * DIP, h - p.x * DIP);
  vec4 rx = texture2D(uRock, qx / ${ROCK_TILE.toFixed(1)}), rz = texture2D(uRock, qz / ${ROCK_TILE.toFixed(1)});
  vec4 rk = rx * bw.x + rz * bw.y;
  vec4 rb = texture2D(uRock, qx / 131.0 + 0.37) * bw.x + texture2D(uRock, qz / 131.0 + 0.37) * bw.y;
  // metres inland from the waterline; a steep bank over the sea is washed down to bare rock
  float inland = -texture2D(uShore, (p - uShoreRect.xy) * uShoreRect.zw).r;
  float seaCut = 1.0 - smoothstep(25.0, 110.0, inland);
  float rock = smoothstep(0.19 - 0.1 * seaCut, 0.34 - 0.17 * seaCut, slope + (rb.b - 0.45) * 0.14 + (biome.g - 0.5) * 0.06);

  // red conglomerate and sandstone below, buff beds between, grey limestone above
  float bed = rk.a * 0.55 + rb.a * 0.45;
  vec3 rockCol = mix(vec3(0.38, 0.135, 0.082), vec3(0.50, 0.35, 0.225), smoothstep(0.36, 0.62, bed));
  rockCol = mix(rockCol, vec3(0.33, 0.31, 0.285), 0.6 * smoothstep(0.52, 0.8, biome.g * 0.8 + rb.a * 0.35));
  rockCol *= (0.6 + 0.42 * rk.b) * (0.78 + 0.36 * rb.b);
  vec2 sx = (rx.rg * 2.0 - 1.0) * 3.0, sz = (rz.rg * 2.0 - 1.0) * 3.0;
  vec3 nRock = Nv - 0.85 * (bw.x * vec3(0.0, sx.y, sx.x) + bw.y * vec3(sz.x, sz.y, 0.0));

  // ---- forest: a carpet of crowns, each lit on one side and shading its neighbour ----
  vec4 cn = texture2D(uCanopy, p / ${CANOPY_TILE.toFixed(1)});
  vec4 cm = texture2D(uCanopy, p / 173.0 + 0.21);
  vec2 cs = ((cn.rg * 2.0 - 1.0) * 0.62 + (cm.rg * 2.0 - 1.0) * 0.5) * 4.0;
  float ch = cn.b * 0.62 + cm.b * 0.38;
  vec3 nTree = Nv - vec3(cs.x, 0.0, cs.y) * 0.5;
  vec2 sunFlat = uSunDir.xz / max(length(uSunDir.xz), 0.001);
  float low = 1.0 - sat(uSunDir.y * 1.5);
  float hs = texture2D(uCanopy, (p + sunFlat * (1.1 + 2.6 * low)) / ${CANOPY_TILE.toFixed(1)}).b;
  float crownShade = sat((hs - cn.b) * 3.2 + 0.25 * low) * (0.4 + 0.6 * low);
  // the texture blurs away with distance, but the shade it stood for does not
  crownShade = mix(crownShade, 0.26 + 0.3 * low, far);
  float crownAo = mix(0.42 + 0.58 * ch, 0.72, far);
  vec3 forest = spruceColor(cn.a);
  // stands of birch and aspen among the conifers
  forest = mix(forest, vec3(0.075, 0.145, 0.040), smoothstep(0.6, 0.78, biome.g) * 0.7 * step(0.35, cn.a));
  forest *= 0.9 + 0.35 * cm.a;

  // ---- open ground ----
  vec4 gn = texture2D(uCanopy, p / 7.3 + 0.5);
  vec3 grass = mix(vec3(0.15, 0.25, 0.065), vec3(0.30, 0.31, 0.13), biome.b * 0.7 + cm.a * 0.3) * (0.9 + 0.14 * gn.b) * (0.86 + 0.28 * cm.b);
  // salt-burnt, sandy turf where the meadow meets the beach
  grass = mix(grass, vec3(0.27, 0.25, 0.14), (1.0 - smoothstep(14.0, 40.0, inland)) * 0.6);
  vec4 pb = texture2D(uCanopy, p / 1.3);
  // Percé's beaches are shingle: rounded pebbles of the same red and grey rock as the cliffs
  vec3 shingle = mix(vec3(0.25, 0.185, 0.155), vec3(0.36, 0.32, 0.29), pb.a) * (0.86 + 0.2 * pb.b) * (0.9 + 0.2 * cm.a);
  // the beach is a strip of flat ground along the water, not every piece of low land
  float beach = (1.0 - smoothstep(6.0, 17.0, inland + (cm.b - 0.5) * 9.0)) * (1.0 - smoothstep(2.5, 6.0, h))
              * (1.0 - smoothstep(0.05, 0.16, slope)) * (1.0 - rock);
  float tide = 1.0 - smoothstep(0.4, 3.0, h + (cm.b - 0.5) * 1.2);

  float woods = biome.r * (1.0 - rock) * (1.0 - beach);
  vec3 alb = mix(grass, forest, biome.r);
  alb = mix(alb, rockCol, rock);
  alb = mix(alb, shingle, beach);
  vec3 N = mix(Nv - vec3(gn.r - 0.5, 0.0, gn.g - 0.5) * 0.16, nTree, biome.r);
  N = mix(N, nRock, rock);
  N = normalize(mix(N, Nv - vec3(pb.r - 0.5, 0.0, pb.g - 0.5) * 0.9, beach));
  // dark and wet along the tide line, and everywhere in the rain
  float wet = sat(tide + uRain * 0.35);
  alb *= mix(1.0, 0.42, tide) * (1.0 - 0.22 * uRain);

  // ---- light ----
  float wrap = mix(0.1, 0.28, woods);
  float ndl = sat((dot(N, uSunDir) + wrap) / (1.0 + wrap));
  float sunVis = textureLod(uSky, uSunDir, 3.0).a;
  vec3 sunL = uSunCol * uSunLight * (0.12 + 0.88 * sunVis);
  vec3 amb = textureLod(uSky, normalize(N + vec3(0.0, 0.5, 0.0)), 7.0).rgb;
  float ao = mix(1.0, crownAo, woods);
  ao = mix(ao, 0.68 + 0.32 * rk.b, rock);
  vec3 col = alb * (sunL * ndl * 0.33 * (1.0 - crownShade * woods) + amb * ao);
  // wet rock and shingle mirror the sky
  float gloss = wet * (0.25 + 0.75 * max(rock, beach));
  if (gloss > 0.01) {
    float ndv = max(dot(N, V), 0.0);
    float fres = 0.04 + 0.96 * pow(1.0 - ndv, 5.0);
    vec3 R = reflect(-V, N);
    R.y = abs(R.y);
    col += textureLod(uSky, R, 3.5).rgb * fres * gloss * 0.55;
    float ndh = sat(dot(N, normalize(V + uSunDir)));
    col += sunL * sunVis * pow(ndh, 90.0) * gloss * 0.7;
  }
  col += alb * vec3(0.6, 0.75, 1.0) * uFlash * 1.2;

  float fg = seaFog(dist, cameraPosition.y, h, uFogDensity);
  col = mix(col, textureLod(uSky, normalize(vec3(-V.x, 0.07, -V.z)), 4.5).rgb, fg);
  gl_FragColor = vec4(col, 1.0);
}`;

// U: the game's shared uniforms. biome: from buildBiome. The textures are
// baked once on the GPU; nothing is loaded from disk.
export function createTerrainMaterial(renderer, U, biome, geo) {
  const textures = { canopy: bake(renderer, CANOPY_FRAG), rock: bake(renderer, ROCK_FRAG) };
  const uniforms = {
    uSky: U.uSkyTex, uCanopy: { value: textures.canopy }, uRock: { value: textures.rock },
    uBiome: { value: biome.tex }, uBiomeRect: { value: biome.rect },
    uShore: { value: geo.shoreTex },
    uShoreRect: { value: new THREE.Vector4(geo.rect.x0, geo.rect.z0, 1 / geo.rect.w, 1 / geo.rect.d) },
    uSunCol: U.uSunCol, uSunDir: U.uSunDir, uFlash: U.uFlash,
    uSunLight: { value: 1 }, uFogDensity: { value: 0.0003 }, uRain: { value: 0 },
  };
  const material = new THREE.ShaderMaterial({ uniforms, vertexShader: LAND_VERT, fragmentShader: LAND_FRAG });
  return { material, uniforms, textures };
}
