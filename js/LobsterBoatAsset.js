// LobsterBoatAsset.js
// A fully procedural Gaspé lobster boat (Cape Island style), its fisherman, and a working
// pot hauler with davit, live rope and lobster trap. No image or model files.
//
//   import { createLobsterBoatAsset, LobsterBoatState } from './LobsterBoatAsset.js';
//   const boat = createLobsterBoatAsset();
//   scene.add(boat.group);
//   boat.setState(LobsterBoatState.HAULING);
//   boat.setTrapDepth(0.4);            // 0 = aboard, 1 = on the sea bed
//   boat.update(dt);
//   hull.rotation.z = roll + boat.getHeelOffset();
//
// Model space: +Z is the bow, +Y is up, +X is port, so starboard is -X.
// The waterline is y = 0 and one unit is one metre.

import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export const LobsterBoatState = Object.freeze({
  IDLE: 'IDLE', HAULING: 'HAULING', EMPTYING: 'EMPTYING', LOWERING: 'LOWERING',
});

// ---------------------------------------------------------------------------------------
// maths
// ---------------------------------------------------------------------------------------
const TAU = Math.PI * 2;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const damp = (cur, target, rate, dt) => lerp(cur, target, 1 - Math.exp(-rate * dt));
const V = (x, y, z) => new THREE.Vector3(x, y, z);
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------------------
// hull lines
// ---------------------------------------------------------------------------------------
const Z0 = -5.5, LEN = 11.6, SOLE = 0.52, YMIN = -1.0, YMAX = 2.5;
const HW = 1.3, HA = 0.35, HF = 3.2, HH = 2.05, ROOF = SOLE + HH;   // wheelhouse
const RAKE = 0.13;                                                   // windshield leans forward, radians
const tOfZ = (z) => clamp((z - Z0) / LEN, 0, 1);
const halfBeam = (t) => Math.max(0.02,
  1.92 * (0.9 + 0.1 * smooth(0, 0.3, t)) * (1 - Math.pow(clamp((t - 0.46) / 0.54, 0, 1), 2.5)));
const sheerAt = (t) => 1.12 + 1.0 * Math.pow(t, 2.3) + 0.05 * Math.pow(1 - t, 6);
const zAt = (t, y) => Z0 + LEN * t + 0.34 * Math.max(0, y - 0.1) * smooth(0.72, 1, t);   // raked stem
const beamAtZ = (z) => halfBeam(tOfZ(z));
const sheerAtZ = (z) => sheerAt(tOfZ(z));
const BULWARK = 0.16;                                                // thickness at the cap rail

// Half a cross-section at station t: keel to chine (bottom), chine to sheer (topsides).
function section(t) {
  const w = halfBeam(t), sh = sheerAt(t);
  const b = clamp((t - 0.68) / 0.32, 0, 1);
  const ky = -0.74 * (1 - Math.pow(b, 1.7)) + 0.3 * b * b;
  const cw = w * (0.82 - 0.1 * b), cy = ky * 0.22 - 0.03 + 0.25 * b;
  const bottom = [], side = [];
  for (let i = 0; i <= 6; i++) { const s = i / 6; bottom.push([cw * s, ky + (cy - ky) * Math.pow(s, 1.25)]); }
  for (let i = 0; i <= 12; i++) {
    const s = i / 12;
    side.push([cw + (w - cw) * Math.pow(s, 0.85 + 0.95 * b), cy + (sh - cy) * s]);       // flare forward
  }
  return { bottom, side };
}

// ---------------------------------------------------------------------------------------
// geometry helpers
// ---------------------------------------------------------------------------------------
function grid(pos, uv, col, rows, cols, flip) {
  const idx = [];
  for (let i = 0; i < cols - 1; i++) {
    for (let j = 0; j < rows - 1; j++) {
      const a = i * rows + j, b = a + rows, c = b + 1, d = a + 1;
      if (flip) idx.push(a, b, c, a, c, d); else idx.push(a, c, b, a, d, c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  if (col) g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

// Loft a strip of the hull through NS stations. pick(t) returns the [x, y] row;
// shade(y, t) returns the vertex colour used as baked ambient occlusion.
function loft(pick, sx, shade, NS = 64, offset = 0) {
  const pos = [], uv = [], col = [];
  const rows = pick(0).length;
  for (let i = 0; i <= NS; i++) {
    const t = i / NS;
    for (const [x, y] of pick(t)) {
      pos.push(sx * (x + offset), y, zAt(t, y));
      uv.push(t, (y - YMIN) / (YMAX - YMIN));
      const k = shade ? shade(y, t) : 1;
      col.push(k, k, k);
    }
  }
  return grid(pos, uv, col, rows, NS + 1, sx < 0);
}

// A ribbon running fore and aft. edge(z) returns rows of [x, y, shade].
function ribbon(z0, z1, edge, n = 32, uvScale = 0.5) {
  const pos = [], uv = [], col = [];
  for (let i = 0; i <= n; i++) {
    const z = lerp(z0, z1, i / n);
    for (const [x, y, k = 1] of edge(z)) { pos.push(x, y, z); uv.push(x * uvScale, z * uvScale); col.push(k, k, k); }
  }
  return grid(pos, uv, col, edge(z0).length, n + 1, false);
}

// Sweep a closed [dx, dy] profile along a fore-and-aft path. path(s) returns [x, y, z];
// dx is measured outboard on side sx, dy upward.
function sweep(sx, path, profile, n = 48) {
  const pos = [], uv = [], rows = profile.length + 1;
  for (let i = 0; i <= n; i++) {
    const [x, y, z] = path(i / n);
    for (let j = 0; j < rows; j++) {
      const [dx, dy] = profile[j % profile.length];
      pos.push(x + sx * dx, y + dy, z);
      uv.push(j / (rows - 1), (i / n) * 8);
    }
  }
  return grid(pos, uv, null, rows, n + 1, sx < 0);
}
function roundRect(w, h, r, seg = 4) {
  const pts = [], c = [[w / 2 - r, h / 2 - r, 0], [-w / 2 + r, h / 2 - r, 1], [-w / 2 + r, -h / 2 + r, 2], [w / 2 - r, -h / 2 + r, 3]];
  for (const [cx, cy, q] of c) {
    for (let i = 0; i <= seg; i++) { const a = (q + i / seg) * Math.PI / 2; pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); }
  }
  return pts;
}
function halfRound(r, seg = 10) {
  const pts = [];
  for (let i = 0; i <= seg; i++) { const a = -Math.PI / 2 + (i / seg) * Math.PI; pts.push([r * Math.cos(a), r * Math.sin(a)]); }
  return pts;
}

function tubeGeo(points, r, radial = 12, closed = false, tubular = 0) {
  const curve = new THREE.CatmullRomCurve3(points.map((p) => (p.isVector3 ? p : V(p[0], p[1], p[2]))), closed, 'centripetal');
  return new THREE.TubeGeometry(curve, tubular || points.length * 8, r, radial, closed);
}
// A turned solid. The profile may be listed in either direction: it is put in the order
// that makes the faces point outward (anticlockwise around the section, closed along the axis).
function lathe(profile, seg = 32) {
  const pts = profile.map(([x, y]) => new THREE.Vector2(Math.max(0, x), y));
  const loop = [...pts, new THREE.Vector2(0, pts[pts.length - 1].y), new THREE.Vector2(0, pts[0].y)];
  let area = 0;
  for (let i = 0; i < loop.length; i++) { const a = loop[i], b = loop[(i + 1) % loop.length]; area += a.x * b.y - b.x * a.y; }
  if (area < 0) pts.reverse();
  return new THREE.LatheGeometry(pts, seg);
}
// A rounded slab: an extruded shape with bevelled edges, centred on its thickness.
function slab(shape, thick, bevel = 0.012, curveSegments = 12) {
  const g = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(0.001, thick - 2 * bevel), bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel,
    bevelSegments: 3, curveSegments,
  });
  g.translate(0, 0, -(thick - 2 * bevel) / 2);
  return g;
}
function rectShape(x0, y0, x1, y1, r = 0.03) {
  const s = new THREE.Shape();
  s.moveTo(x0 + r, y0); s.lineTo(x1 - r, y0); s.quadraticCurveTo(x1, y0, x1, y0 + r);
  s.lineTo(x1, y1 - r); s.quadraticCurveTo(x1, y1, x1 - r, y1);
  s.lineTo(x0 + r, y1); s.quadraticCurveTo(x0, y1, x0, y1 - r);
  s.lineTo(x0, y0 + r); s.quadraticCurveTo(x0, y0, x0 + r, y0);
  return s;
}
function rectHole(x0, y0, x1, y1, r = 0.05) {
  const p = new THREE.Path();
  p.moveTo(x0 + r, y0); p.quadraticCurveTo(x0, y0, x0, y0 + r); p.lineTo(x0, y1 - r);
  p.quadraticCurveTo(x0, y1, x0 + r, y1); p.lineTo(x1 - r, y1); p.quadraticCurveTo(x1, y1, x1, y1 - r);
  p.lineTo(x1, y0 + r); p.quadraticCurveTo(x1, y0, x1 - r, y0); p.lineTo(x0 + r, y0);
  return p;
}
// Merge parts that share a material. Everything is flattened to plain triangles first.
function merge(list) {
  const flat = list.map((g) => {
    const n = g.index ? g.toNonIndexed() : g;
    for (const k of Object.keys(n.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv') n.deleteAttribute(k);
    return n;
  });
  return mergeGeometries(flat, false);
}
const place = (g, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, s = null) => {
  if (s) g.scale(s[0], s[1], s[2]);
  if (rx) g.rotateX(rx);
  if (rz) g.rotateZ(rz);
  if (ry) g.rotateY(ry);
  return g.translate(x, y, z);
};
const _up = V(0, 1, 0);
function between(a, b, r, seg = 16, r2 = r) {
  const d = new THREE.Vector3().subVectors(b, a), len = d.length();
  const g = new THREE.CylinderGeometry(r2, r, len, seg);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(_up, d.normalize()));
  return g.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
}

// ---------------------------------------------------------------------------------------
// procedural textures
// ---------------------------------------------------------------------------------------
function canvas(w, h) {
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  return [cv, cv.getContext('2d')];
}
function tex(cv, { srgb = true, repeat = null } = {}) {
  const t = new THREE.CanvasTexture(cv);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(repeat[0], repeat[1]); }
  t.anisotropy = 8;
  return t;
}
function blotches(g, R, w, h, count, rgb, maxR, alpha) {
  for (let i = 0; i < count; i++) {
    const x = R() * w, y = R() * h, r = maxR * (0.2 + 0.8 * R());
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, `rgba(${rgb},${alpha * (0.3 + 0.7 * R())})`);
    gr.addColorStop(1, `rgba(${rgb},0)`);
    g.fillStyle = gr; g.fillRect(x - r, y - r, r * 2, r * 2);
  }
}
function grain(g, R, w, h, amount) {
  const img = g.getImageData(0, 0, w, h), d = img.data;
  for (let i = 0; i < d.length; i += 4) { const n = (R() - 0.5) * amount; d[i] += n; d[i + 1] += n; d[i + 2] += n; }
  g.putImageData(img, 0, 0);
}

// Hull paint and its roughness. u runs stern to bow, v is height, so the waterline,
// the boot stripe and the sheer band land where they belong and grime runs straight down.
function hullTextures(pal, R) {
  const W = 2048, H = 512;
  const [cv, g] = canvas(W, H), [rv, r] = canvas(W, H);
  const Y = (y) => ((YMAX - y) / (YMAX - YMIN)) * H;
  g.fillStyle = pal.topsides; g.fillRect(0, 0, W, H);
  r.fillStyle = '#3a3a3a'; r.fillRect(0, 0, W, H);                       // glossy gelcoat
  // sheer band follows the sheer line
  g.fillStyle = pal.trim;
  g.beginPath(); g.moveTo(0, Y(sheerAt(0) + 0.05));
  for (let i = 0; i <= 64; i++) g.lineTo((i / 64) * W, Y(sheerAt(i / 64) + 0.05));
  for (let i = 64; i >= 0; i--) g.lineTo((i / 64) * W, Y(sheerAt(i / 64) - 0.2 - 0.1 * (i / 64)));
  g.fill();
  g.fillStyle = pal.trim; g.fillRect(0, Y(0.27), W, Y(0.13) - Y(0.27));    // boot stripe
  g.fillStyle = pal.bottom; g.fillRect(0, Y(0.13), W, H);                // antifouling
  r.fillStyle = '#b4b4b4'; r.fillRect(0, Y(0.13), W, H);
  // chalky, salt-dulled band just above the waterline
  const salt = r.createLinearGradient(0, Y(0.75), 0, Y(0.13));
  salt.addColorStop(0, 'rgba(170,170,170,0)'); salt.addColorStop(1, 'rgba(170,170,170,0.85)');
  r.fillStyle = salt; r.fillRect(0, Y(0.75), W, Y(0.13) - Y(0.75));
  g.save(); g.beginPath(); g.rect(0, Y(0.13), W, H); g.clip();
  blotches(g, R, W, H, 260, '48,18,16', 90, 0.5);
  g.restore();
  g.save(); g.beginPath(); g.rect(0, Y(0.4), W, Y(-0.12) - Y(0.4)); g.clip();
  blotches(g, R, W, H, 900, '74,88,52', 26, 0.32);                       // weed and scum
  blotches(g, R, W, H, 500, '124,112,82', 14, 0.28);
  blotches(r, R, W, H, 700, '225,225,225', 26, 0.5);
  g.restore();
  // rust and grime weeping down from the rail and the scuppers
  for (let i = 0; i < 120; i++) {
    const x = R() * W, y0 = Y(lerp(0.6, 2.1, R())), len = lerp(30, 170, R()), w = lerp(1.5, 7, R());
    const rust = R() < 0.4, c = rust ? '132,74,36' : '70,72,66';
    const gr = g.createLinearGradient(0, y0, 0, y0 + len);
    gr.addColorStop(0, `rgba(${c},${lerp(0.06, rust ? 0.3 : 0.2, R())})`); gr.addColorStop(1, `rgba(${c},0)`);
    g.fillStyle = gr; g.fillRect(x, y0, w, len);
    const rr = r.createLinearGradient(0, y0, 0, y0 + len);
    rr.addColorStop(0, 'rgba(190,190,190,0.3)'); rr.addColorStop(1, 'rgba(190,190,190,0)');
    r.fillStyle = rr; r.fillRect(x, y0, w, len);
  }
  // scuffs where traps rub along the working side
  for (let i = 0; i < 150; i++) {
    const x = R() * W, y = Y(lerp(0.3, 1.3, R()));
    g.strokeStyle = 'rgba(60,62,60,0.11)'; g.lineWidth = lerp(0.5, 1.6, R());
    g.beginPath(); g.moveTo(x, y); g.lineTo(x + lerp(-60, 60, R()), y + lerp(-5, 5, R())); g.stroke();
    r.strokeStyle = 'rgba(200,200,200,0.14)'; r.lineWidth = g.lineWidth;
    r.beginPath(); r.moveTo(x, y); r.lineTo(x + lerp(-50, 50, R()), y + lerp(-4, 4, R())); r.stroke();
  }
  blotches(g, R, W, H, 160, '90,96,92', 70, 0.1);
  grain(g, R, W, H, 10);
  blotches(r, R, W, H, 300, '200,200,200', 60, 0.25);
  grain(r, R, W, H, 22);
  return { map: tex(cv), roughnessMap: tex(rv, { srgb: false }) };
}

// Moulded non-skid: colour plus a height map for the raised diamond pattern.
function nonSkidTextures(R, base = '#9aa09a') {
  const S = 512;
  const [cv, g] = canvas(S, S), [bv, b] = canvas(S, S);
  g.fillStyle = base; g.fillRect(0, 0, S, S);
  b.fillStyle = '#404040'; b.fillRect(0, 0, S, S);
  b.fillStyle = '#e0e0e0'; g.fillStyle = 'rgba(255,255,255,0.07)';
  for (let y = 0; y < S; y += 8) {
    for (let x = (y / 8) % 2 ? 4 : 0; x < S; x += 8) {
      b.beginPath(); b.arc(x + 2, y + 2, 2.2, 0, TAU); b.fill();
      g.fillRect(x, y, 3, 3);
    }
  }
  blotches(g, R, S, S, 70, '50,54,50', 70, 0.28);
  blotches(g, R, S, S, 40, '110,84,50', 40, 0.22);
  blotches(g, R, S, S, 30, '205,210,205', 50, 0.16);
  grain(g, R, S, S, 20);
  return { map: tex(cv, { repeat: [1, 1] }), bumpMap: tex(bv, { srgb: false, repeat: [1, 1] }) };
}

function woodTexture(R, base = '#7d5532', dark = '40,24,12', light = '176,134,88') {
  const S = 512;
  const [cv, g] = canvas(S, S);
  g.fillStyle = base; g.fillRect(0, 0, S, S);
  for (let i = 0; i < 900; i++) {
    const y = R() * S;
    g.strokeStyle = `rgba(${R() < 0.5 ? dark : light},${lerp(0.05, 0.25, R())})`;
    g.lineWidth = lerp(0.5, 2.5, R());
    g.beginPath(); g.moveTo(0, y);
    g.bezierCurveTo(S * 0.3, y + lerp(-4, 4, R()), S * 0.7, y + lerp(-4, 4, R()), S, y + lerp(-3, 3, R()));
    g.stroke();
  }
  blotches(g, R, S, S, 40, '50,34,20', 60, 0.28);
  blotches(g, R, S, S, 30, '176,176,166', 50, 0.2);                       // sun-bleached patches
  grain(g, R, S, S, 14);
  return tex(cv, { repeat: [1, 1] });
}

// Knotted twine netting with transparent holes (used with alphaTest).
function netTexture() {
  const S = 128;
  const [cv, g] = canvas(S, S);
  g.clearRect(0, 0, S, S);
  g.strokeStyle = '#fff'; g.lineWidth = 5; g.lineCap = 'round';
  for (let i = -S; i <= S * 2; i += 32) {
    g.beginPath(); g.moveTo(i, 0); g.lineTo(i + S, S); g.stroke();
    g.beginPath(); g.moveTo(i, S); g.lineTo(i + S, 0); g.stroke();
  }
  g.fillStyle = '#fff';
  for (let y = 0; y <= S; y += 16) for (let x = (y / 16) % 2 ? 16 : 0; x <= S; x += 32) { g.beginPath(); g.arc(x, y, 5, 0, TAU); g.fill(); }
  return tex(cv, { repeat: [6, 2] });
}

// Three-strand laid rope: colour and a matching height map.
function ropeTextures(color = '#d9a441') {
  const S = 64;
  const [cv, g] = canvas(S, S), [bv, b] = canvas(S, S);
  g.fillStyle = color; g.fillRect(0, 0, S, S);
  b.fillStyle = '#808080'; b.fillRect(0, 0, S, S);
  for (let i = -S; i < S * 2; i += 16) {
    g.strokeStyle = 'rgba(60,34,8,0.55)'; g.lineWidth = 3;
    g.beginPath(); g.moveTo(i, 0); g.lineTo(i + S / 2, S); g.stroke();
    g.strokeStyle = 'rgba(255,240,200,0.35)'; g.lineWidth = 4;
    g.beginPath(); g.moveTo(i + 8, 0); g.lineTo(i + 8 + S / 2, S); g.stroke();
    b.strokeStyle = '#101010'; b.lineWidth = 4;
    b.beginPath(); b.moveTo(i, 0); b.lineTo(i + S / 2, S); b.stroke();
  }
  const opt = { repeat: [1, 1] };
  return { map: tex(cv, opt), bumpMap: tex(bv, { srgb: false, ...opt }) };
}

function nameTexture(name, port, ink) {
  const [cv, g] = canvas(1024, 256);
  g.clearRect(0, 0, 1024, 256);
  g.textAlign = 'center'; g.fillStyle = ink;
  g.font = 'italic 900 104px Georgia, "Times New Roman", serif';
  g.fillText(name, 512, 124, 980);
  g.font = '600 50px Georgia, "Times New Roman", serif';
  g.fillText(port, 512, 200, 980);
  return tex(cv);
}

function dropTexture() {
  const [cv, g] = canvas(64, 64);
  const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.35, 'rgba(255,255,255,0.55)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(cv);
}

// ---------------------------------------------------------------------------------------
// materials
// ---------------------------------------------------------------------------------------
const liveCopy = (t) => { const c = t.clone(); c.needsUpdate = true; return c; };
function makeMaterials(pal, R) {
  const P = (o) => new THREE.MeshPhysicalMaterial(o);
  const S = (o) => new THREE.MeshStandardMaterial(o);
  const wood = woodTexture(R), lathWood = woodTexture(R, '#a98a5e', '70,52,30', '214,190,150');
  const deck = nonSkidTextures(R), rope = ropeTextures(pal.rope);
  const hot = (hex, k) => new THREE.Color(hex).multiplyScalar(k);
  return {
    hull: P({ ...hullTextures(pal, R), roughness: 1, clearcoat: 0.75, clearcoatRoughness: 0.18, vertexColors: true, side: THREE.DoubleSide }),
    paint: P({ color: pal.house, roughness: 0.42, clearcoat: 0.35, clearcoatRoughness: 0.35 }),
    paintIn: S({ color: pal.house, roughness: 0.55, vertexColors: true, side: THREE.DoubleSide }),
    trim: P({ color: pal.trim, roughness: 0.38, clearcoat: 0.5, clearcoatRoughness: 0.25 }),
    bottom: S({ color: pal.bottom, roughness: 0.85 }),
    deck: S({ ...deck, bumpScale: 1.2, roughness: 0.92, vertexColors: true, side: THREE.DoubleSide }),
    wood: S({ map: wood, roughness: 0.62 }),
    lath: S({ map: lathWood, roughness: 0.78 }),
    rubber: S({ color: 0x0c0d0e, roughness: 0.88 }),
    dark: S({ color: 0x1c2024, roughness: 0.7 }),
    steel: S({ color: 0xbfc6ca, roughness: 0.3, metalness: 1 }),
    // oiled, slightly rusted working steel on the hauler
    iron: P({ color: 0x4a4038, roughness: 0.48, metalness: 0.9, clearcoat: 0.3, clearcoatRoughness: 0.5 }),
    hydraulic: P({ color: pal.hauler, roughness: 0.45, metalness: 0.3, clearcoat: 0.4, clearcoatRoughness: 0.4 }),
    glass: P({
      color: 0x9fc4cc, roughness: 0.03, metalness: 0, transparent: true, opacity: 0.32,
      envMapIntensity: 1.8, clearcoat: 1, clearcoatRoughness: 0.02, depthWrite: false, side: THREE.DoubleSide,
    }),
    orange: P({ color: 0xe8591a, roughness: 0.5, clearcoat: 0.3 }),
    white: S({ color: 0xe8e8e2, roughness: 0.5 }),
    rope: S({ ...rope, bumpScale: 2, roughness: 0.85 }),
    // the running part of the warp has its own copies so its texture can slide with the rope
    ropeLive: S({ map: liveCopy(rope.map), bumpMap: liveCopy(rope.bumpMap), bumpScale: 2, roughness: 0.85 }),
    twine: S({ color: 0x2f8f5a, roughness: 0.9 }),
    net: S({ map: netTexture(), color: 0x35a86a, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.9 }),
    brick: S({ color: 0x8c4a35, roughness: 0.95 }),
    shell: P({ color: 0xc8341a, roughness: 0.35, clearcoat: 0.8, clearcoatRoughness: 0.2 }),
    black: S({ color: 0x08090a, roughness: 0.3 }),
    // the fisherman
    slicker: P({ color: 0xf2c21a, roughness: 0.42, clearcoat: 0.6, clearcoatRoughness: 0.28 }),
    slickerDark: P({ color: 0xc9980e, roughness: 0.5, clearcoat: 0.4, clearcoatRoughness: 0.35 }),
    boot: P({ color: 0x16211f, roughness: 0.5, clearcoat: 0.5, clearcoatRoughness: 0.3 }),
    glove: P({ color: 0xe2541a, roughness: 0.55, clearcoat: 0.3 }),
    skin: S({ color: 0xd59a72, roughness: 0.65 }),
    cheek: S({ color: 0xc9765a, roughness: 0.7 }),
    beard: S({ color: 0xd8d4cc, roughness: 0.95 }),
    navRed: new THREE.MeshBasicMaterial({ color: hot(0xff2010, 4) }),
    navGreen: new THREE.MeshBasicMaterial({ color: hot(0x20ff50, 4) }),
    navWhite: new THREE.MeshBasicMaterial({ color: hot(0xffffff, 2.5) }),
    screen: new THREE.MeshBasicMaterial({ color: hot(0x1ae6cc, 1.5) }),
  };
}

// ---------------------------------------------------------------------------------------
// build context: static parts are binned by material and merged into one mesh each
// ---------------------------------------------------------------------------------------
function makeContext(group, mat, R) {
  const bins = new Map(), bolts = [], noShadow = new Set();
  const ctx = {
    g: group, mat, R, noShadow,
    // a static part, already placed in boat space
    part(key, geo) { if (!bins.has(key)) bins.set(key, []); bins.get(key).push(geo); return geo; },
    // a mesh of its own (moving, vertex coloured or transparent)
    mesh(geo, material, parent = group) { const m = new THREE.Mesh(geo, material); parent.add(m); return m; },
    // a bolt head at p, standing along normal n
    bolt(x, y, z, nx, ny, nz, s = 1) { bolts.push([x, y, z, nx, ny, nz, s]); },
    flush() {
      for (const [key, list] of bins) {
        const m = new THREE.Mesh(merge(list), mat[key]);
        m.name = `static:${key}`;
        group.add(m);
        for (const g of list) g.dispose();
      }
      bins.clear();
      if (!bolts.length) return;
      const head = merge([
        new THREE.CylinderGeometry(0.011, 0.013, 0.008, 6).translate(0, 0.004, 0),
        new THREE.SphereGeometry(0.0085, 10, 5, 0, TAU, 0, Math.PI / 2).translate(0, 0.007, 0),
      ]);
      const inst = new THREE.InstancedMesh(head, mat.steel, bolts.length);
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), n = new THREE.Vector3(), sc = new THREE.Vector3();
      bolts.forEach(([x, y, z, nx, ny, nz, s], i) => {
        q.setFromUnitVectors(_up, n.set(nx, ny, nz).normalize());
        inst.setMatrixAt(i, m4.compose(V(x, y, z), q, sc.setScalar(s)));
      });
      inst.name = 'bolts';
      group.add(inst);
    },
  };
  return ctx;
}

// Hull x at height y on the topsides of station t.
function sideX(t, y) {
  const s = section(t).side;
  for (let i = 1; i < s.length; i++) {
    if (y <= s[i][1]) return lerp(s[i - 1][0], s[i][0], clamp((y - s[i - 1][1]) / (s[i][1] - s[i - 1][1]), 0, 1));
  }
  return s[s.length - 1][0];
}
const FD = HF - 0.02;                                   // where the cockpit sole steps up to the foredeck
const foredeckY = (z) => sheerAtZ(z) - 0.08;

// ---------------------------------------------------------------------------------------
// hull, bulwarks and decks
// ---------------------------------------------------------------------------------------
function buildHull(ctx, opts) {
  const { mat, part, mesh, bolt, noShadow } = ctx;
  // baked occlusion: under the rub rail, and down towards the keel
  const shade = (y, t) => {
    const under = sheerAt(t) - 0.14 - y;
    return (1 - 0.3 * smooth(0.14, 0, under) * (under > 0 ? 1 : 0)) * lerp(0.72, 1, smooth(-0.75, 0.15, y));
  };
  const shell = [];
  for (const sx of [1, -1]) {
    shell.push(loft((t) => section(t).bottom, sx, shade), loft((t) => section(t).side, sx, shade));
  }
  {
    const s = section(0), outline = [...s.bottom, ...s.side.slice(1)];
    const pos = [], uv = [], col = [];
    for (const [x, y] of outline) {
      const v = (y - YMIN) / (YMAX - YMIN), k = shade(y, 0);
      pos.push(-x, y, Z0, x, y, Z0); uv.push(0.004, v, 0.012, v); col.push(k, k, k, k, k, k);
    }
    shell.push(grid(pos, uv, col, 2, outline.length, false));
  }
  mesh(mergeGeometries(shell), mat.hull).name = 'hull';

  const innerX = (z) => Math.max(0.012, beamAtZ(z) - BULWARK);
  const level = (z) => (z < FD ? SOLE : foredeckY(z));
  for (const sx of [1, -1]) {
    // cap rail (gunwale) and the rubber rub rail, swept along the sheer
    part('wood', sweep(sx, (s) => {
      const t = s * 0.992, sh = sheerAt(t);
      return [sx * Math.max(0.05, halfBeam(t) - BULWARK / 2 + 0.012), sh + 0.022, zAt(t, sh)];
    }, roundRect(BULWARK + 0.06, 0.055, 0.024), 64));
    part('rubber', sweep(sx, (s) => {
      const t = s * 0.985, y = sheerAt(t) - 0.12;
      return [sx * (sideX(t, y) - 0.004), y, zAt(t, y)];
    }, halfRound(0.05), 64));
    for (let i = 1; i < 22; i++) {
      const t = (i / 22) * 0.95, y = sheerAt(t) - 0.12;
      bolt(sx * (sideX(t, y) + 0.044), y, zAt(t, y), sx, 0, 0, 1.1);
    }
    // inside of the bulwark, darker where it meets the deck
    mesh(ribbon(Z0 + 0.06, 5.72, (z) => {
      const x = sx * innerX(z), top = sheerAtZ(z), lo = level(z);
      return [[x, top, 1], [x, lerp(lo, top, 0.35), 0.86], [x, lo, 0.55]];
    }, 72, 1), mat.paintIn);
    // scuppers
    for (const z of [-4.3, -2.6, -1.1]) {
      part('rubber', place(new RoundedBoxGeometry(0.03, 0.06, 0.26, 3, 0.014), sx * (sideX(tOfZ(z), SOLE + 0.03) + 0.004), SOLE + 0.03, z));
    }
  }
  // cockpit sole and foredeck, cambered, shaded into the corners
  const deckRows = (z, y, crown) => {
    const w = innerX(z), e = Math.min(0.22, w * 0.5);
    return [[w, y, 0.5], [w - e, y + crown * 0.3, 0.95], [0, y + crown, 1], [-(w - e), y + crown * 0.3, 0.95], [-w, y, 0.5]];
  };
  mesh(ribbon(Z0 + 0.1, FD, (z) => deckRows(z, SOLE, 0.014), 40), mat.deck).name = 'sole';
  mesh(ribbon(FD, 5.92, (z) => deckRows(z, foredeckY(z), 0.06), 32), mat.deck).name = 'foredeck';
  // the step up to the foredeck, and the inner face of the transom
  {
    const w = innerX(FD), h = foredeckY(FD) - SOLE;
    part('paint', place(slab(rectShape(-w, 0, w, h + 0.02, 0.02), 0.06, 0.014), 0, SOLE, FD + 0.03));
    const tw = halfBeam(0) - BULWARK + 0.02, th = sheerAt(0) - SOLE;
    part('paint', place(slab(rectShape(-tw, 0, tw, th, 0.02), 0.05, 0.012), 0, SOLE, Z0 + 0.14));
    part('wood', place(new RoundedBoxGeometry(2 * halfBeam(0) + 0.04, 0.055, 0.24, 4, 0.024), 0, sheerAt(0) + 0.022, Z0 + 0.09));
  }
  // keel, skeg and rudder
  {
    const k = new THREE.Shape();
    k.moveTo(-4.55, -0.62); k.lineTo(-4.55, -1.0); k.lineTo(0.6, -1.0);
    k.quadraticCurveTo(2.6, -0.98, 3.4, -0.66); k.lineTo(-4.55, -0.62);
    part('bottom', place(slab(k, 0.15, 0.035), 0, 0, 0, 0, -Math.PI / 2));
    part('bottom', place(slab(rectShape(-5.3, -0.98, -4.78, -0.28, 0.08), 0.05, 0.02), 0, 0, 0, 0, -Math.PI / 2));
    part('steel', between(V(0, -0.2, -5.04), V(0, -1.0, -5.04), 0.028, 16));
    // stem band
    const stem = [];
    for (let i = 0; i <= 8; i++) { const y = lerp(-0.1, sheerAt(1) + 0.03, i / 8); stem.push([0, y, zAt(1, y) + 0.012]); }
    part('steel', tubeGeo(stem, 0.024, 12));
  }
  // name and home port on the transom
  if (opts.name) {
    const m = mesh(new THREE.PlaneGeometry(2.2, 0.55), new THREE.MeshStandardMaterial({
      map: nameTexture(opts.name, opts.port, opts.palette.trim), transparent: true, roughness: 0.5, depthWrite: false,
    }));
    m.position.set(0, 0.74, Z0 - 0.012); m.rotation.y = Math.PI;
    noShadow.add(m);
  }
  // depth-only lid at gunwale height, so open water never draws inside the boat
  if (opts.waterMask) {
    const lid = ribbon(Z0, 6.05, (z) => { const w = beamAtZ(z), y = sheerAtZ(z) - 0.03; return [[w, y], [-w, y]]; }, 30);
    const m = mesh(lid, new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide }));
    m.renderOrder = 1; m.name = 'waterMask';
    noShadow.add(m);
  }
}

// ---------------------------------------------------------------------------------------
// wheelhouse
// ---------------------------------------------------------------------------------------
// A bevelled wall cut from `shape` with window openings: each window gets a rubber gasket
// standing proud of the wall and a pane set back in the middle of its thickness.
function wallPanel(ctx, shape, windows, thick, m4) {
  for (const [x0, y0, x1, y1] of windows) shape.holes.push(rectHole(x0, y0, x1, y1, 0.06));
  ctx.part('paint', slab(shape, thick, 0.012).applyMatrix4(m4));
  const panes = [];
  for (const [x0, y0, x1, y1] of windows) {
    const ring = rectShape(x0 - 0.035, y0 - 0.035, x1 + 0.035, y1 + 0.035, 0.085);
    ring.holes.push(rectHole(x0 + 0.012, y0 + 0.012, x1 - 0.012, y1 - 0.012, 0.05));
    ctx.part('rubber', slab(ring, thick + 0.02, 0.006).applyMatrix4(m4));
    panes.push(place(new THREE.BoxGeometry(x1 - x0 + 0.01, y1 - y0 + 0.01, 0.012), (x0 + x1) / 2, (y0 + y1) / 2, 0).applyMatrix4(m4));
  }
  return panes;
}

function buildWheelhouse(ctx) {
  const { mat, part, mesh, bolt, noShadow } = ctx;
  const lean = Math.tan(RAKE) * HH, T = 0.07;
  const panes = [];
  const M = (rx, ry, x, y, z) => new THREE.Matrix4().compose(V(x, y, z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, 0, 'YXZ')), V(1, 1, 1));

  // sides: the forward edge follows the raked windshield
  for (const sx of [1, -1]) {
    const s = new THREE.Shape();
    s.moveTo(HA, 0); s.lineTo(HF, 0); s.lineTo(HF + lean, HH); s.lineTo(HA, HH); s.lineTo(HA, 0);
    panes.push(...wallPanel(ctx, s, [[HA + 0.22, 1.2, HA + 1.22, 1.82], [HA + 1.42, 1.2, HF - 0.06, 1.82]], T, M(0, -Math.PI / 2, sx * HW, SOLE, 0)));
    // belt trim under the windows
    part('trim', place(new RoundedBoxGeometry(0.035, 0.07, HF - HA + 0.1, 3, 0.016), sx * (HW + T / 2 + 0.006), SOLE + 1.08, (HF + HA) / 2 + 0.06));
    // corner posts hide the joints
    part('paint', between(V(sx * HW, SOLE, HA), V(sx * HW, ROOF, HA), 0.055, 24));
    part('paint', between(V(sx * HW, SOLE, HF), V(sx * HW, ROOF, HF + lean), 0.055, 24));
  }
  // windshield: three panes, leaning forward at the top
  {
    const L = HH / Math.cos(RAKE), k = 1 / Math.cos(RAKE);
    const wins = [[-1.16, 1.2 * k, -0.43, 1.84 * k], [-0.365, 1.2 * k, 0.365, 1.84 * k], [0.43, 1.2 * k, 1.16, 1.84 * k]];
    panes.push(...wallPanel(ctx, rectShape(-HW, 0, HW, L, 0.02), wins, T, M(RAKE, 0, 0, SOLE, HF)));
    part('trim', place(new RoundedBoxGeometry(2 * HW + 0.1, 0.07, 0.035, 3, 0.016), 0, SOLE + 1.08, HF + Math.tan(RAKE) * 1.08 + T / 2 + 0.006, RAKE));
    // wipers
    for (const x of [-0.8, 0, 0.8]) {
      const y = SOLE + 1.86, z = HF + Math.tan(RAKE) * 1.86 + T / 2 + 0.012;
      part('dark', between(V(x, y, z), V(x + 0.2, y - 0.42, z - 0.055), 0.008, 8));
      part('dark', place(new THREE.SphereGeometry(0.022, 12, 8), x, y, z));
    }
  }
  // aft bulkhead: port half only, the starboard half is open to the working deck
  panes.push(...wallPanel(ctx, rectShape(0.08, 0, HW, HH, 0.02), [[0.3, 1.2, 1.08, 1.8]], T, M(0, 0, 0, SOLE, HA)));
  part('paint', place(new RoundedBoxGeometry(2 * HW, 0.24, T, 3, 0.02), 0, ROOF - 0.12, HA));
  part('paint', between(V(0.08, SOLE, HA), V(0.08, ROOF - 0.2, HA), 0.045, 20));
  const glass = mesh(merge(panes), mat.glass);
  glass.name = 'glass'; glass.renderOrder = 2;
  noShadow.add(glass);

  // roof: crowned, with a visor over the windshield and a drip rail
  {
    const z0 = HA - 0.32, z1 = HF + lean + 0.42, len = z1 - z0, hw = HW + 0.2;
    const crown = (geo) => {
      const p = geo.attributes.position;
      for (let i = 0; i < p.count; i++) p.setY(i, p.getY(i) + 0.07 * (1 - Math.pow(p.getX(i) / hw, 2)));
      geo.computeVertexNormals();
      return geo;
    };
    part('paint', place(crown(new RoundedBoxGeometry(2 * hw, 0.1, len, 6, 0.045)), 0, ROOF + 0.05, (z0 + z1) / 2));
    part('trim', place(crown(new RoundedBoxGeometry(2 * hw + 0.05, 0.05, len + 0.05, 6, 0.022)), 0, ROOF + 0.0, (z0 + z1) / 2));
  }
  const RT = ROOF + 0.1;                                      // roof top at the edge; the centre is 0.07 higher
  // grab rails
  for (const sx of [1, -1]) {
    const pts = [];
    for (let i = 0; i <= 6; i++) pts.push([sx * 1.3, RT + 0.2 - (i === 0 || i === 6 ? 0.17 : 0), 0.45 + i * 0.42]);
    part('steel', tubeGeo(pts, 0.017, 12));
    for (const z of [1.29, 2.13]) part('steel', between(V(sx * 1.3, RT + 0.02, z), V(sx * 1.3, RT + 0.2, z), 0.013, 12));
  }
  // mast with crosstree, radar and masthead light
  const mastTop = V(0, RT + 2.3, 1.42);
  part('paint', between(V(0, RT + 0.04, 1.55), mastTop, 0.055, 24, 0.03));
  part('steel', lathe([[0.1, 0], [0.1, 0.02], [0.065, 0.05], [0.06, 0.12]], 24).translate(0, RT + 0.05, 1.55));
  part('paint', place(new THREE.CapsuleGeometry(0.022, 1.4, 6, 16), 0, RT + 1.72, 1.46, 0, 0, Math.PI / 2));
  for (const sx of [1, -1]) part('dark', between(V(sx * 0.7, RT + 1.72, 1.46), V(sx * 1.25, RT + 0.05, 0.3), 0.006, 6));
  part('paint', place(new RoundedBoxGeometry(0.2, 0.04, 0.5, 3, 0.018), 0, RT + 1.0, 1.78));
  part('white', lathe([[0, 0], [0.16, 0], [0.17, 0.03], [0.15, 0.1], [0.07, 0.13], [0, 0.13]], 28).translate(0, RT + 1.02, 1.92));
  const scanner = mesh(new RoundedBoxGeometry(1.05, 0.075, 0.13, 4, 0.034), mat.white);
  scanner.position.set(0, RT + 1.2, 1.92); scanner.name = 'radarScanner';
  part('dark', place(new THREE.CylinderGeometry(0.035, 0.04, 0.05, 16), mastTop.x, mastTop.y + 0.02, mastTop.z));
  const lamps = [];
  const lamp = (m, x, y, z, r) => { const l = mesh(new THREE.SphereGeometry(r, 16, 12), m); l.position.set(x, y, z); noShadow.add(l); lamps.push(l); };
  lamp(mat.navWhite, mastTop.x, mastTop.y + 0.075, mastTop.z, 0.04);
  // side lights: red to port, green to starboard
  for (const sx of [1, -1]) {
    part('dark', place(new RoundedBoxGeometry(0.1, 0.16, 0.24, 3, 0.03), sx * (HW + 0.12), RT + 0.1, HF - 0.1));
    lamp(sx > 0 ? mat.navRed : mat.navGreen, sx * (HW + 0.175), RT + 0.1, HF - 0.06, 0.045);
  }
  // exhaust stack with a lagged base and a bend aft
  {
    const x = 0.92, z = 0.85;
    part('iron', tubeGeo([[x, RT - 0.02, z], [x, RT + 0.7, z], [x, RT + 1.25, z], [x, RT + 1.5, z - 0.07], [x, RT + 1.62, z - 0.3]], 0.07, 24, false, 48));
    part('steel', lathe([[0.15, 0], [0.15, 0.025], [0.095, 0.05], [0.09, 0.5], [0.075, 0.52]], 28).translate(x, RT + 0.03, z));
    part('black', place(new THREE.CylinderGeometry(0.06, 0.06, 0.01, 24), x, RT + 1.62, z - 0.3, Math.PI / 2 - 0.35));
    for (let i = 0; i < 6; i++) bolt(x + 0.125 * Math.cos(i * TAU / 6), RT + 0.085, z + 0.125 * Math.sin(i * TAU / 6), 0, 1, 0);
  }
  // horns, whip aerials, life raft canister
  for (const dx of [-0.09, 0.09]) {
    part('steel', place(lathe([[0.016, 0], [0.02, 0.2], [0.04, 0.3], [0.075, 0.36]], 20), 0.45 + dx, RT + 0.19, HF - 0.25, Math.PI / 2));
    part('steel', between(V(0.45 + dx, RT + 0.05, HF - 0.2), V(0.45 + dx, RT + 0.19, HF - 0.2), 0.014, 10));
  }
  for (const sx of [1, -1]) {
    part('dark', between(V(sx * 1.05, RT + 0.1, 2.75), V(sx * 1.12, RT + 3.1, 2.55), 0.012, 8, 0.003));
    part('steel', lathe([[0.04, 0], [0.04, 0.03], [0.022, 0.06], [0.02, 0.16]], 16).translate(sx * 1.05, RT + 0.03, 2.75));
  }
  part('white', place(new THREE.CapsuleGeometry(0.21, 0.55, 8, 28), -0.6, RT + 0.34, 2.3, 0, 0, Math.PI / 2));
  for (const dx of [-0.2, 0.2]) part('dark', place(new THREE.TorusGeometry(0.212, 0.012, 8, 32), -0.6 + dx, RT + 0.34, 2.3, 0, Math.PI / 2));
  part('steel', place(new RoundedBoxGeometry(0.8, 0.12, 0.16, 3, 0.03), -0.6, RT + 0.13, 2.3));

  // lifebuoy on the port side of the house
  {
    const ring = new THREE.Group();
    ring.add(new THREE.Mesh(new THREE.TorusGeometry(0.25, 0.075, 24, 48), mat.orange));
    for (let i = 0; i < 4; i++) {
      const band = new THREE.Mesh(new THREE.TorusGeometry(0.25, 0.079, 24, 8, 0.32), mat.white);
      band.rotation.z = i * Math.PI / 2 + 0.62;
      ring.add(band);
    }
    const loop = [];
    for (let i = 0; i < 16; i++) { const a = (i / 16) * TAU, r = 0.335 + 0.03 * Math.cos(a * 4); loop.push([r * Math.cos(a), r * Math.sin(a), 0.02]); }
    ring.add(new THREE.Mesh(tubeGeo(loop, 0.009, 8, true, 96), mat.white));
    ring.position.set(HW + T / 2 + 0.085, SOLE + 0.66, HA + 0.72); ring.rotation.y = Math.PI / 2;
    ring.name = 'lifebuoy';
    ctx.g.add(ring);
    part('steel', place(new RoundedBoxGeometry(0.03, 0.05, 0.12, 2, 0.012), HW + T / 2 + 0.02, SOLE + 0.93, HA + 0.72));
  }

  // helm: console, wheel and screens, seen through the open back
  const hx = -0.72;
  part('paint', place(new RoundedBoxGeometry(1.0, 0.96, 0.5, 4, 0.05), hx, SOLE + 0.48, 1.62));
  part('dark', place(new RoundedBoxGeometry(1.02, 0.05, 0.56, 3, 0.022), hx, SOLE + 0.99, 1.6, -0.2));
  for (const [dx, w] of [[-0.24, 0.34], [0.2, 0.28]]) {
    part('dark', place(new RoundedBoxGeometry(w + 0.04, 0.26, 0.05, 3, 0.02), hx + dx, SOLE + 1.2, 1.74, -0.25));
    const s = mesh(new THREE.PlaneGeometry(w, 0.2), mat.screen);
    s.position.set(hx + dx, SOLE + 1.2, 1.712); s.rotation.set(0.25, Math.PI, 0);
    noShadow.add(s);
  }
  const wheel = new THREE.Group();
  wheel.add(new THREE.Mesh(new THREE.TorusGeometry(0.2, 0.022, 16, 40), mat.wood));
  wheel.add(new THREE.Mesh(new THREE.SphereGeometry(0.045, 20, 14), mat.steel));
  for (let i = 0; i < 3; i++) {
    const sp = new THREE.Mesh(new THREE.CapsuleGeometry(0.012, 0.38, 4, 12), mat.steel);
    sp.rotation.z = i * Math.PI / 3;
    wheel.add(sp);
  }
  wheel.position.set(hx, SOLE + 1.06, 1.31); wheel.rotation.x = 0.3; wheel.name = 'helmWheel';
  ctx.g.add(wheel);
  part('steel', between(V(hx, SOLE + 1.06, 1.31), V(hx, SOLE + 1.0, 1.42), 0.022, 12));
  part('steel', between(V(hx + 0.36, SOLE + 1.02, 1.5), V(hx + 0.36, SOLE + 1.2, 1.44), 0.012, 10));
  part('black', place(new THREE.SphereGeometry(0.03, 16, 12), hx + 0.36, SOLE + 1.2, 1.44));
  // locker bench to port
  part('paint', place(new RoundedBoxGeometry(0.62, 0.5, 1.7, 4, 0.04), 0.93, SOLE + 0.25, 1.95));
  part('trim', place(new RoundedBoxGeometry(0.62, 0.09, 1.7, 4, 0.04), 0.93, SOLE + 0.54, 1.95));

  // trunk cabin and foredeck fittings
  const ty = foredeckY(4.15);
  part('paint', place(new RoundedBoxGeometry(1.34, 0.5, 1.3, 5, 0.09), 0, ty + 0.22, 4.15));
  part('trim', place(new RoundedBoxGeometry(1.38, 0.05, 1.34, 4, 0.024), 0, ty + 0.47, 4.15));
  part('dark', place(new RoundedBoxGeometry(0.52, 0.05, 0.52, 3, 0.022), 0, ty + 0.51, 4.2));
  for (const sx of [1, -1]) for (const z of [3.85, 4.45]) {
    part('steel', place(new THREE.TorusGeometry(0.1, 0.02, 12, 32), sx * 0.672, ty + 0.26, z, 0, Math.PI / 2));
    part('black', place(new THREE.CylinderGeometry(0.09, 0.09, 0.012, 28), sx * 0.668, ty + 0.26, z, 0, 0, Math.PI / 2));
    for (let i = 0; i < 6; i++) bolt(sx * 0.682, ty + 0.26 + 0.1 * Math.cos(i * TAU / 6), z + 0.1 * Math.sin(i * TAU / 6), sx, 0, 0, 0.7);
  }
  const by = foredeckY(5.3);
  part('wood', place(new RoundedBoxGeometry(0.11, 0.36, 0.11, 3, 0.025), 0, by + 0.17, 5.3));
  part('steel', place(new THREE.CapsuleGeometry(0.016, 0.3, 4, 12), 0, by + 0.25, 5.3, 0, 0, Math.PI / 2));
  // bow rail
  {
    const top = [], mid = [];
    const rx = (z) => Math.max(0.04, beamAtZ(z) - BULWARK / 2);
    const zs = [HF + 0.5, 4.0, 4.6, 5.1, 5.5, 5.8];
    for (const z of zs) { top.push([rx(z), sheerAtZ(z) + 0.58, z]); mid.push([rx(z), sheerAtZ(z) + 0.31, z]); }
    top.push([0, sheerAtZ(6.0) + 0.6, 6.08]); mid.push([0, sheerAtZ(6.0) + 0.33, 6.08]);
    for (const z of [...zs].reverse()) { top.push([-rx(z), sheerAtZ(z) + 0.58, z]); mid.push([-rx(z), sheerAtZ(z) + 0.31, z]); }
    part('steel', tubeGeo(top, 0.021, 12, false, 120));
    part('steel', tubeGeo(mid, 0.013, 10, false, 120));
    for (const z of zs) for (const sx of [1, -1]) {
      part('steel', between(V(sx * rx(z), sheerAtZ(z) + 0.04, z), V(sx * rx(z), sheerAtZ(z) + 0.58, z), 0.016, 12));
      part('steel', lathe([[0.04, 0], [0.04, 0.012], [0.02, 0.03]], 16).translate(sx * rx(z), sheerAtZ(z) + 0.045, z));
    }
    for (const sx of [1, -1]) {
      part('steel', place(new THREE.SphereGeometry(0.021, 12, 8), sx * rx(zs[0]), sheerAtZ(zs[0]) + 0.58, zs[0]));
    }
  }
  return { scanner, wheel, lamps };
}

// ---------------------------------------------------------------------------------------
// lights: side-light glows, deck floods, cabin light and a searchlight on the roof
// ---------------------------------------------------------------------------------------
function glowTexture() {
  const [cv, g] = canvas(128, 128);
  const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.12, 'rgba(255,255,255,0.6)');
  gr.addColorStop(0.4, 'rgba(255,255,255,0.12)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(cv);
}
function buildLights(ctx, house) {
  const { mat, part, mesh, noShadow, g } = ctx;
  const RT = ROOF + 0.1, glowMap = glowTexture();
  const hot = (hex, k) => new THREE.Color(hex).multiplyScalar(k);
  const glow = (hex, pos, size, k) => {
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowMap, color: hot(hex, k), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, fog: false,
    }));
    sp.scale.setScalar(size); sp.position.copy(pos);
    g.add(sp);
    return sp;
  };
  // the three navigation lamps the wheelhouse made: masthead, port, starboard
  const nav = [glow(0xffffff, house.lamps[0].position, 0.7, 1), glow(0xff2010, house.lamps[1].position, 0.8, 1.5), glow(0x20ff50, house.lamps[2].position, 0.8, 1.5)];
  // a shaft of lit air under each lamp, visible in rain and mist
  const coneMat = new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Color(1.0, 0.72, 0.42) }, uPower: { value: 0 } },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      varying vec3 vN; varying vec3 vV; varying float vT;
      void main() {
        vT = uv.y;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor; uniform float uPower;
      varying vec3 vN; varying vec3 vV; varying float vT;
      void main() {
        float rim = pow(abs(dot(normalize(vN), normalize(vV))), 2.2);
        gl_FragColor = vec4(uColor * uPower * rim * vT * vT, 1.0);
      }`,
  });
  const searchMat = coneMat.clone();
  const cone = (len, rad, pos, rx, material) => {
    const c = mesh(new THREE.ConeGeometry(rad, len, 24, 1, true).translate(0, -len / 2, 0), material);
    c.position.copy(pos); c.rotation.x = rx; c.visible = false;
    noShadow.add(c);
    return c;
  };
  // work floods under the aft edge of the roof, aimed at the working deck
  const floods = [], lampLocal = [];
  for (const sx of [1, -1]) {
    const pos = V(sx * 0.88, ROOF - 0.06, HA - 0.2);
    part('dark', place(new RoundedBoxGeometry(0.22, 0.09, 0.15, 3, 0.03), pos.x, pos.y, pos.z));
    const lens = mesh(new THREE.BoxGeometry(0.17, 0.015, 0.1), new THREE.MeshBasicMaterial({ color: 0x000000 }));
    lens.position.set(pos.x, pos.y - 0.05, pos.z);
    noShadow.add(lens);
    const light = new THREE.SpotLight(0xffd0a0, 0, 16, 1.0, 0.7, 1.4);
    light.position.set(pos.x, pos.y - 0.06, pos.z);
    light.target.position.set(sx * 0.75, SOLE, pos.z - 2.6);
    g.add(light, light.target);
    floods.push({ light, lens, glow: glow(0xffc890, V(pos.x, pos.y - 0.09, pos.z), 1.6, 2.5), cone: cone(3.2, 1.9, V(pos.x, pos.y - 0.06, pos.z), 0.45, coneMat) });
    lampLocal.push(pos);
  }
  lampLocal.push(V(0, SOLE + 1.5, HA));
  const cabin = new THREE.PointLight(0xffb878, 0, 7, 1.6);
  cabin.position.set(0.3, ROOF - 0.3, 1.9);
  g.add(cabin);
  // searchlight on the forward end of the roof
  const sp = V(0, RT + 0.36, 3.25);
  part('steel', place(lathe([[0, 0], [0.1, 0], [0.13, 0.03], [0.13, 0.2], [0.11, 0.24], [0, 0.24]], 28), sp.x, sp.y, sp.z - 0.12, Math.PI / 2));
  part('steel', between(V(sp.x, RT + 0.04, sp.z), V(sp.x, sp.y - 0.12, sp.z), 0.03, 14));
  part('steel', lathe([[0.07, 0], [0.07, 0.015], [0.035, 0.04]], 20).translate(sp.x, RT + 0.05, sp.z));
  const searchLens = mesh(new THREE.CylinderGeometry(0.105, 0.105, 0.012, 28).rotateX(Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x000000 }));
  searchLens.position.set(sp.x, sp.y, sp.z + 0.125);
  noShadow.add(searchLens);
  const search = new THREE.SpotLight(0xfff0d8, 0, 110, 0.2, 0.5, 1.1);
  search.position.set(sp.x, sp.y, sp.z + 0.13);
  search.target.position.set(0, -1, 40);
  g.add(search, search.target);
  const searchGlow = glow(0xfff0d8, V(sp.x, sp.y, sp.z + 0.16), 1.1, 2);
  const searchCone = cone(24, 4.2, V(sp.x, sp.y, sp.z + 0.13), -Math.PI / 2 + 0.09, searchMat);

  const warm = new THREE.Color(1.0, 0.62, 0.3);
  const wet = [[mat.paint, mat.paint.roughness], [mat.paintIn, mat.paintIn.roughness], [mat.deck, mat.deck.roughness],
    [mat.wood, mat.wood.roughness], [mat.trim, mat.trim.roughness], [mat.hull, mat.hull.roughness]];
  const glassBase = mat.glass.opacity;
  function setLamps(level = 0, rain = 0) {
    const on = THREE.MathUtils.smoothstep(level, 0.15, 0.6), night = THREE.MathUtils.smoothstep(level, 0.6, 1.0);
    for (const f of floods) {
      f.light.intensity = on * (6 - 2.5 * night);
      f.lens.material.color.copy(warm).multiplyScalar(on * 9);
      f.glow.material.opacity = on;
      f.cone.visible = on > 0.01;
    }
    cabin.intensity = on * 2.5;
    search.intensity = night * 900;
    searchLens.material.color.setRGB(1, 0.95, 0.85).multiplyScalar(night * 14);
    searchGlow.material.opacity = night;
    searchCone.visible = night > 0.01;
    coneMat.uniforms.uPower.value = on * (0.03 + 0.09 * rain);
    searchMat.uniforms.uPower.value = night * (0.006 + 0.02 * rain);
    const dim = 0.06 + 0.94 * level * level;
    for (const n of nav) n.material.opacity = dim;
    mat.glass.opacity = glassBase * (1 - 0.45 * on);
    // rain leaves every painted surface slick
    for (const [m, base] of wet) m.roughness = base * (1 - 0.5 * rain);
  }
  setLamps(0, 0);
  return { setLamps, lampLocal };
}

// ---------------------------------------------------------------------------------------
// lobster, trap and buoys
// ---------------------------------------------------------------------------------------
// A stylised lobster facing +Z, about 0.4 m from tail fan to claw tips.
function makeLobster(mat) {
  const shell = [], eyes = [];
  const ball = (x, y, z, sx, sy, sz, rx = 0, ry = 0) => shell.push(place(new THREE.SphereGeometry(1, 20, 14), x, y, z, rx, ry, 0, [sx, sy, sz]));
  ball(0, 0, 0.02, 0.05, 0.044, 0.09);                                   // carapace
  ball(0, 0.012, 0.1, 0.022, 0.018, 0.04);                               // rostrum
  for (let i = 0; i < 5; i++) ball(0, -0.004 * i * i, -0.075 - i * 0.034, 0.043 - i * 0.004, 0.032 - i * 0.002, 0.026, 0.12 * i);
  for (const a of [-0.7, -0.35, 0, 0.35, 0.7]) ball(Math.sin(a) * 0.035, -0.105, -0.25 - Math.cos(a) * 0.03, 0.02, 0.006, 0.036, 0.5, a);
  for (const s of [-1, 1]) {
    shell.push(between(V(s * 0.035, 0, 0.08), V(s * 0.085, 0.005, 0.15), 0.014, 12, 0.016));
    ball(s * 0.085, 0.005, 0.15, 0.019, 0.019, 0.019);
    ball(s * 0.105, 0.008, 0.215, 0.036, 0.024, 0.062, 0, s * 0.18);     // crusher claw
    ball(s * 0.072, 0.008, 0.235, 0.012, 0.014, 0.04, 0, -s * 0.3);      // thumb
    for (let i = 0; i < 4; i++) {
      const z = 0.05 - i * 0.03;
      shell.push(tubeGeo([[s * 0.03, -0.01, z], [s * 0.075, 0.0, z + 0.008], [s * 0.1, -0.05, z + 0.012]], 0.0055, 8, false, 10));
    }
    shell.push(tubeGeo([[s * 0.014, 0.022, 0.11], [s * 0.04, 0.06, 0.2], [s * 0.1, 0.075, 0.3], [s * 0.17, 0.05, 0.37]], 0.0032, 6, false, 16));
    eyes.push(place(new THREE.SphereGeometry(0.0085, 12, 8), s * 0.022, 0.036, 0.092));
  }
  const g = new THREE.Group();
  g.add(new THREE.Mesh(merge(shell), mat.shell), new THREE.Mesh(merge(eyes), mat.black));
  g.name = 'lobster';
  return g;
}

// Half-round wooden lath trap, the traditional Gulf of St. Lawrence pattern. The origin is
// the middle of its base; it is TRAP.L long on Z. Returns shared geometry, built once.
const TRAP = { L: 0.95, W: 0.56, H: 0.4, BRIDLE: 0.34 };
function makeTrapParts() {
  const { L, W, H } = TRAP;
  const arc = (a, grow = 0) => [(W / 2 + grow) * Math.sign(Math.cos(a)) * Math.pow(Math.abs(Math.cos(a)), 0.8),
    0.03 + (H - 0.03 + grow) * Math.pow(Math.abs(Math.sin(a)), 0.8)];
  const wood = [], net = [], twine = [], brick = [];
  for (const sx of [-1, 1]) wood.push(place(new RoundedBoxGeometry(0.045, 0.034, L, 3, 0.012), sx * (W / 2 - 0.022), 0.017, 0));
  const zs = [-L / 2 + 0.022, 0, L / 2 - 0.022];
  for (const z of zs) {
    wood.push(place(new RoundedBoxGeometry(W, 0.034, 0.045, 3, 0.012), 0, 0.017, z));
    const bow = [];
    for (let i = 0; i <= 16; i++) { const [x, y] = arc((i / 16) * Math.PI, -0.016); bow.push([x, y, z]); }
    wood.push(tubeGeo(bow, 0.016, 12, false, 48));
  }
  // lath transforms: thirteen over the bows, five across the base
  const laths = [], q = new THREE.Quaternion(), zAxis = V(0, 0, 1), one = V(1, 1, 1);
  for (let i = 0; i < 13; i++) {
    const a = ((i + 0.5) / 13) * Math.PI, [x, y] = arc(a, 0.006), [x2, y2] = arc(a + 0.01, 0.006);
    q.setFromAxisAngle(zAxis, Math.atan2(y2 - y, x2 - x));
    laths.push(new THREE.Matrix4().compose(V(x, y, 0), q.clone(), one));
  }
  for (let i = 0; i < 5; i++) laths.push(new THREE.Matrix4().makeTranslation(lerp(-W / 2 + 0.07, W / 2 - 0.07, i / 4), 0.04, 0));
  // knitted heads: a net panel in each end with a funnel leading inside
  const end = new THREE.Shape();
  end.moveTo(W / 2 - 0.02, 0.03);
  for (let i = 0; i <= 20; i++) { const [x, y] = arc((i / 20) * Math.PI, -0.02); end.lineTo(x, y); }
  end.lineTo(W / 2 - 0.02, 0.03);
  end.holes.push(new THREE.Path().absarc(0, 0.19, 0.085, 0, TAU, true));
  for (const s of [-1, 1]) {
    const z = s * (L / 2 - 0.024);
    net.push(place(new THREE.ShapeGeometry(end, 16), 0, 0, z));
    net.push(place(new THREE.CylinderGeometry(0.05, 0.085, 0.24, 24, 1, true), 0, 0.19, z - s * 0.12, -s * Math.PI / 2));
    twine.push(place(new THREE.TorusGeometry(0.085, 0.008, 10, 28), 0, 0.19, z));
    twine.push(place(new THREE.TorusGeometry(0.05, 0.006, 10, 24), 0, 0.19, z - s * 0.24));
  }
  // bait bag and ballast bricks
  twine.push(place(new THREE.SphereGeometry(0.045, 16, 12), 0, 0.24, 0, 0, 0, 0, [1, 1.25, 1]));
  twine.push(between(V(0, 0.29, 0), V(0, H - 0.02, 0), 0.004, 6));
  for (const z of [-0.2, 0.2]) brick.push(place(new RoundedBoxGeometry(0.2, 0.06, 0.095, 3, 0.012), 0.1 * Math.sign(z), 0.075, z, 0, 0.2));
  return {
    wood: merge(wood), net: merge(net), twine: merge(twine), brick: merge(brick),
    lath: new RoundedBoxGeometry(0.036, 0.011, L + 0.02, 2, 0.005), laths,
  };
}

// Lobster buoys: a turned float on a spindle, painted in two colours with vertex colours.
function makeBuoyGeo(body, band) {
  const g = lathe([[0, -0.3], [0.012, -0.3], [0.013, -0.125], [0.06, -0.12], [0.1, -0.085], [0.116, 0], [0.106, 0.1],
    [0.072, 0.185], [0.03, 0.228], [0.013, 0.236], [0.012, 0.42], [0, 0.424]], 28);
  const p = g.attributes.position, col = new Float32Array(p.count * 3);
  const a = new THREE.Color(body), b = new THREE.Color(band), stick = new THREE.Color(0xe9e4d6);
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i), r = Math.hypot(p.getX(i), p.getZ(i));
    const c = r < 0.02 ? stick : y > 0.02 && y < 0.105 ? b : a;
    col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

// ---------------------------------------------------------------------------------------
// working deck: stacked traps, buoys, pot hauler and davit
// ---------------------------------------------------------------------------------------
const ROPE_R = 0.014, ROPE_UV = 9;                        // rope radius, texture repeats per metre
// A static length of rope whose texture runs at the same scale as the live one.
function ropeTube(points, r = ROPE_R, tubular = 0, dir = 1) {
  const g = tubeGeo(points, r, 8, false, tubular);
  let len = 0;
  for (let i = 1; i < points.length; i++) len += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1], points[i][2] - points[i - 1][2]);
  const uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setX(i, dir * uv.getX(i) * len * ROPE_UV);
  return g;
}
function coil(x, y, z, r, turns, rope = ROPE_R) {
  const pts = [];
  for (let i = 0; i <= turns * 20; i++) {
    const a = (i / 20) * TAU, k = i / (turns * 20);
    pts.push([x + (r - 0.05 * Math.sin(k * Math.PI * 3)) * Math.cos(a), y + rope + k * turns * rope * 1.7, z + (r - 0.05 * Math.sin(k * Math.PI * 3)) * Math.sin(a)]);
  }
  return ropeTube(pts, rope, turns * 40);
}

function buildDeckGear(ctx, trapParts) {
  const { mat, part, mesh, bolt, R, g } = ctx;
  // engine box with a wooden lid
  part('paint', place(new RoundedBoxGeometry(1.15, 0.52, 1.5, 4, 0.05), 0.2, SOLE + 0.26, -1.95));
  part('wood', place(new RoundedBoxGeometry(1.2, 0.045, 1.55, 3, 0.02), 0.2, SOLE + 0.545, -1.95));
  for (const z of [-2.45, -1.45]) part('steel', place(new RoundedBoxGeometry(0.02, 0.07, 0.12, 2, 0.008), -0.385, SOLE + 0.5, z));

  // Room for eighteen traps aft, filled in this order: against the transom four on the sole,
  // three bedded on top and two more on those; then the same again in a second row.
  const slots = [];
  for (const z of [-4.8, -3.78]) {
    for (let i = 0; i < 4; i++) slots.push(V(-0.87 + i * 0.58, SOLE + 0.012, z));
    for (let i = 0; i < 3; i++) slots.push(V(-0.58 + i * 0.58, SOLE + 0.4, z + 0.02));
    for (let i = 0; i < 2; i++) slots.push(V(-0.29 + i * 0.58, SOLE + 0.79, z + 0.04));
  }
  const per = trapParts.laths.length;
  const stackMeshes = ['wood', 'net', 'twine', 'brick'].map((key) => new THREE.InstancedMesh(trapParts[key], mat[key === 'wood' ? 'lath' : key], slots.length));
  stackMeshes.push(new THREE.InstancedMesh(trapParts.lath, mat.lath, slots.length * per));
  const m4 = new THREE.Matrix4(), tmp = new THREE.Matrix4();
  slots.forEach((slot, i) => {
    m4.makeRotationY((R() - 0.5) * 0.08).setPosition(slot.x, slot.y, slot.z + (R() - 0.5) * 0.05);
    for (let k = 0; k < 4; k++) stackMeshes[k].setMatrixAt(i, m4);
    trapParts.laths.forEach((lm, j) => stackMeshes[4].setMatrixAt(i * per + j, tmp.multiplyMatrices(m4, lm)));
  });
  stackMeshes.forEach((m, k) => { m.name = `stackedTraps:${k}`; m.frustumCulled = false; g.add(m); });
  const stack = {
    slots,
    setCount(n) {
      n = clamp(Math.round(n), 0, slots.length);
      stackMeshes.forEach((m, k) => { m.count = k === 4 ? n * per : n; m.visible = n > 0; });
      return n;
    },
  };

  // buoys lying on the port side of the deck, each with its warp coiled beside it
  const colours = [[0xff5a1f, 0xfff4d6], [0x19b8d6, 0xffd23f], [0xe8336a, 0xffffff], [0x7bd137, 0x1c3d5a]];
  const buoys = colours.map(([a, b], i) => {
    const bg = makeBuoyGeo(a, b);
    const flat = i < 3;
    if (flat) place(bg, 1.28 - (i % 2) * 0.1, SOLE + 0.125, -2.05 - i * 0.3, Math.PI / 2 + 0.05, 0.5 - i * 0.45, 0);
    else place(bg, 1.5, SOLE + 0.31, -3.05, 0, 0, 0.2);
    return bg;
  });
  mesh(mergeGeometries(buoys), new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: 0.5, clearcoat: 0.3, clearcoatRoughness: 0.4 })).name = 'buoys';
  part('rope', coil(-1.12, SOLE + 0.012, -2.72, 0.27, 5));
  // bait barrel and fish totes to port
  part('trim', lathe([[0, 0], [0.27, 0], [0.3, 0.03], [0.33, 0.4], [0.3, 0.78], [0.31, 0.8], [0.31, 0.84], [0.28, 0.84], [0.27, 0.8], [0, 0.8]], 32).translate(1.3, SOLE + 0.012, -0.55));
  [['orange', 0], ['white', 1]].forEach(([key, i]) => {
    part(key, place(new RoundedBoxGeometry(0.7, 0.28, 0.44, 3, 0.035), 1.28, SOLE + 0.155 + i * 0.3, -1.45 + i * 0.03, 0, i * 0.06));
    part(key, place(new RoundedBoxGeometry(0.75, 0.045, 0.49, 3, 0.02), 1.28, SOLE + 0.285 + i * 0.3, -1.45 + i * 0.03, 0, i * 0.06));
  });
  // stern cleats
  for (const sx of [1, -1]) {
    const y = sheerAt(0) + 0.05;
    part('steel', place(new THREE.CapsuleGeometry(0.016, 0.2, 4, 12), sx * 1.25, y + 0.045, Z0 + 0.09, Math.PI / 2));
    for (const dz of [-0.05, 0.05]) part('steel', between(V(sx * 1.25, y, Z0 + 0.09 + dz), V(sx * 1.25, y + 0.045, Z0 + 0.09 + dz), 0.014, 10));
  }

  // ---- davit over the starboard rail ----
  const DZ = -0.4;
  const GX = -(beamAtZ(DZ) - BULWARK / 2), GY = sheerAtZ(DZ) + 0.05;
  const tip = V(GX - 0.72, GY + 1.68, DZ);
  // the post stands a little forward of the hauler and sweeps aft, so the rope runs in clear view
  const BZ = DZ + 0.3;
  part('steel', tubeGeo([[GX, GY - 0.02, BZ], [GX, GY + 0.6, BZ], [GX, GY + 1.05, BZ - 0.01], [GX - 0.07, GY + 1.42, BZ - 0.07], [GX - 0.3, GY + 1.63, DZ + 0.1], [tip.x, tip.y, DZ]], 0.048, 24, false, 64));
  part('steel', place(new THREE.SphereGeometry(0.048, 24, 16), tip.x, tip.y, DZ));
  part('steel', lathe([[0.11, 0], [0.11, 0.018], [0.065, 0.04], [0.06, 0.12], [0.05, 0.13]], 28).translate(GX, GY, BZ));
  for (let i = 0; i < 6; i++) bolt(GX + 0.088 * Math.cos(i * TAU / 6 + 0.5), GY + 0.018, BZ + 0.088 * Math.sin(i * TAU / 6 + 0.5), 0, 1, 0);
  part('steel', between(V(GX, GY + 1.0, BZ), V(-HW - 0.03, ROOF - 0.3, HA + 0.1), 0.02, 12));        // brace to the house
  // snatch block: eye, shackle, cheeks and the sheave that turns
  const P = V(tip.x - 0.02, tip.y - 0.3, DZ), PR = 0.1;
  part('steel', place(new THREE.TorusGeometry(0.03, 0.009, 10, 20), tip.x - 0.02, tip.y - 0.075, DZ, 0, Math.PI / 2));
  part('steel', place(new THREE.TorusGeometry(0.032, 0.008, 10, 20), tip.x - 0.02, tip.y - 0.125, DZ));
  const cheek = () => { const s = new THREE.Shape(); s.absarc(0, 0, 0.135, -0.35, Math.PI + 0.35, true); s.lineTo(-0.035, 0.17); s.absarc(0, 0.17, 0.035, Math.PI, 0, true); return s; };
  for (const s of [-1, 1]) {
    part('iron', place(slab(cheek(), 0.012, 0.004, 24), P.x, P.y, DZ + s * 0.036));
    bolt(P.x, P.y, DZ + s * 0.042, 0, 0, s, 1.6);
  }
  const sheave = lathe([[0.02, -0.024], [0.118, -0.024], [0.124, -0.018], [PR + 0.002, -0.004], [PR, 0], [PR + 0.002, 0.004], [0.124, 0.018], [0.118, 0.024], [0.02, 0.024]], 32).rotateX(Math.PI / 2);
  const pulleyMesh = mesh(sheave, mat.steel);
  pulleyMesh.position.copy(P); pulleyMesh.name = 'pulleyMesh';
  const dots = [];
  for (let i = 0; i < 5; i++) for (const s of [-1, 1]) dots.push(place(new THREE.CylinderGeometry(0.016, 0.016, 0.004, 16), 0.07 * Math.cos(i * TAU / 5), 0.07 * Math.sin(i * TAU / 5), s * 0.0245, Math.PI / 2));
  pulleyMesh.add(new THREE.Mesh(merge(dots), mat.black));

  // ---- hydraulic pot hauler on its pedestal, just inboard of the rail ----
  const H = V(GX + 0.36, GY + 0.6, DZ), HR = 0.085, hz = DZ + 0.15;
  part('hydraulic', tubeGeo([[H.x, SOLE, hz], [H.x, SOLE + 0.6, hz], [H.x, H.y - 0.02, hz]], 0.05, 24, false, 16));
  part('hydraulic', lathe([[0.12, 0], [0.12, 0.016], [0.07, 0.035], [0.055, 0.1]], 28).translate(H.x, SOLE + 0.008, hz));
  for (let i = 0; i < 6; i++) bolt(H.x + 0.095 * Math.cos(i * TAU / 6), SOLE + 0.024, hz + 0.095 * Math.sin(i * TAU / 6), 0, 1, 0);
  // motor body behind the head, with its end caps
  part('hydraulic', place(lathe([[0, 0], [0.08, 0], [0.092, 0.012], [0.092, 0.2], [0.08, 0.212], [0.05, 0.23], [0, 0.23]], 28), H.x, H.y, DZ + 0.04, Math.PI / 2));
  for (let i = 0; i < 6; i++) bolt(H.x + 0.07 * Math.cos(i * TAU / 6), H.y + 0.07 * Math.sin(i * TAU / 6), DZ + 0.252, 0, 0, 1, 0.9);
  // hoses down the pedestal and forward to the house
  for (const dx of [-0.03, 0.03]) {
    part('rubber', tubeGeo([[H.x + dx, H.y + 0.08, DZ + 0.2], [H.x + dx, H.y + 0.1, DZ + 0.33], [H.x + dx * 2.6, H.y - 0.35, DZ + 0.3],
      [H.x + dx * 2.6, SOLE + 0.2, DZ + 0.3], [H.x + dx * 2, SOLE + 0.04, DZ + 0.5], [H.x + dx, SOLE + 0.03, HA + 0.2]], 0.014, 10, false, 48));
  }
  // control valve and lever
  part('iron', place(new RoundedBoxGeometry(0.09, 0.12, 0.09, 3, 0.02), H.x + 0.085, H.y - 0.28, hz));
  part('steel', between(V(H.x + 0.11, H.y - 0.24, hz), V(H.x + 0.2, H.y - 0.06, hz - 0.04), 0.009, 10));
  part('orange', place(new THREE.SphereGeometry(0.026, 16, 12), H.x + 0.2, H.y - 0.06, hz - 0.04));
  // the hauler head: two coned plates that pinch the rope
  const head = lathe([[0.028, -0.04], [0.172, -0.04], [0.178, -0.034], [HR - 0.02, -0.005], [HR - 0.02, 0.005], [0.178, 0.034], [0.172, 0.04], [0.028, 0.04]], 32).rotateX(Math.PI / 2);
  const haulerMesh = mesh(head, mat.iron);
  haulerMesh.position.copy(H); haulerMesh.name = 'haulerMesh';
  const ribs = [];
  for (let i = 0; i < 8; i++) {
    const a = i * TAU / 8;
    ribs.push(place(new THREE.CapsuleGeometry(0.008, 0.07, 4, 8), 0.125 * Math.cos(a), 0.125 * Math.sin(a), -0.041, 0, 0, a - Math.PI / 2));
  }
  ribs.push(place(new THREE.CylinderGeometry(0.03, 0.03, 0.02, 6), 0, 0, -0.05, Math.PI / 2));
  haulerMesh.add(new THREE.Mesh(merge(ribs), mat.steel));
  // rope tail: over the head, down into a coil on the side deck
  const rr = HR + ROPE_R;
  const tailMat = mat.ropeLive;
  mesh(ropeTube([[H.x - 0.6 * rr, H.y + 0.8 * rr, DZ], [H.x, H.y + rr, DZ], [H.x + 0.72 * rr, H.y + 0.72 * rr, DZ], [H.x + rr, H.y, DZ],
    [H.x + rr + 0.01, H.y - 0.45, DZ + 0.06], [H.x + 0.05, SOLE + 0.3, DZ + 0.42], [H.x - 0.02, SOLE + 0.1, DZ + 0.66]], ROPE_R, 56, -1), tailMat).name = 'ropeTail';
  part('rope', coil(H.x - 0.04, SOLE + 0.012, DZ + 0.82, 0.16, 4));

  return {
    pulleyMesh, haulerMesh, stack, P, PR: PR + ROPE_R, H, HR: rr, DZ, GX, GY,
    drum: V(H.x - 0.6 * rr, H.y + 0.8 * rr, DZ),         // where the live rope leaves the hauler head
  };
}

// ---------------------------------------------------------------------------------------
// live rope: a tube whose vertices are rewritten in place every frame
// ---------------------------------------------------------------------------------------
function makeRope(material, nCtrl, segs = 72, radial = 8) {
  const ctrl = [];
  for (let i = 0; i < nCtrl; i++) ctrl.push(V(0, -i, 0));
  const curve = new THREE.CatmullRomCurve3(ctrl, false, 'centripetal');
  const count = (segs + 1) * (radial + 1);
  const pos = new Float32Array(count * 3), nor = new Float32Array(count * 3), uv = new Float32Array(count * 2), idx = [];
  for (let i = 0; i < segs; i++) {
    for (let j = 0; j < radial; j++) {
      const a = i * (radial + 1) + j, b = a + radial + 1;
      idx.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2).setUsage(THREE.DynamicDrawUsage));
  geo.setIndex(idx);
  const mesh = new THREE.Mesh(geo, material);
  mesh.frustumCulled = false; mesh.name = 'rope';
  const pts = [];
  for (let i = 0; i <= segs; i++) pts.push(V(0, 0, 0));
  const T = V(0, 0, 0), N = V(0, 0, 0), B = V(0, 0, 0), ref = V(0, 0, 1);
  const cs = [], sn = [];
  for (let j = 0; j <= radial; j++) { cs.push(Math.cos((j / radial) * TAU)); sn.push(Math.sin((j / radial) * TAU)); }
  return {
    mesh, ctrl, length: 0,
    // Call after moving the control points.
    update(radius = ROPE_R) {
      for (let i = 0; i <= segs; i++) curve.getPoint(i / segs, pts[i]);
      let len = 0;
      for (let i = 0; i <= segs; i++) {
        const p = pts[i];
        T.subVectors(pts[Math.min(segs, i + 1)], pts[Math.max(0, i - 1)]).normalize();
        N.crossVectors(T, ref);
        if (N.lengthSq() < 1e-6) N.set(1, 0, 0);
        N.normalize(); B.crossVectors(T, N);
        if (i) len += p.distanceTo(pts[i - 1]);
        for (let j = 0; j <= radial; j++) {
          const k = i * (radial + 1) + j;
          const nx = N.x * cs[j] + B.x * sn[j], ny = N.y * cs[j] + B.y * sn[j], nz = N.z * cs[j] + B.z * sn[j];
          pos[k * 3] = p.x + nx * radius; pos[k * 3 + 1] = p.y + ny * radius; pos[k * 3 + 2] = p.z + nz * radius;
          nor[k * 3] = nx; nor[k * 3 + 1] = ny; nor[k * 3 + 2] = nz;
          uv[k * 2] = len * ROPE_UV; uv[k * 2 + 1] = j / radial;
        }
      }
      this.length = len;
      geo.attributes.position.needsUpdate = true;
      geo.attributes.normal.needsUpdate = true;
      geo.attributes.uv.needsUpdate = true;
    },
  };
}

// ---------------------------------------------------------------------------------------
// the fisherman: a chunky arcade figure on a strict hierarchy of pivots, no skinning
// ---------------------------------------------------------------------------------------
// Local space: he faces +Z, +X is his left, the origin is between his feet.
//   root > hips > torso > head
//                 torso > leftShoulder > leftElbow > leftHand   (and the same on the right)
//          hips > leftHip > leftKnee                             (and the same on the right)
function buildFisherman(mat) {
  const bone = (parent, x, y, z, name) => { const b = new THREE.Group(); b.position.set(x, y, z); b.name = name; parent.add(b); return b; };
  const skin = (b, material, geos) => { const m = new THREE.Mesh(geos.length > 1 ? merge(geos) : geos[0], material); b.add(m); return m; };
  const ball = (r, x, y, z, s = null, w = 24, h = 16) => place(new THREE.SphereGeometry(r, w, h), x, y, z, 0, 0, 0, s);
  const cap = (r, len, x, y, z, rx = 0, rz = 0) => place(new THREE.CapsuleGeometry(r, len, 8, 24), x, y, z, rx, 0, rz);

  const root = new THREE.Group(); root.name = 'fisherman';
  const hips = bone(root, 0, 0.82, 0, 'hips');
  const torso = bone(hips, 0, 0.07, 0, 'torso');
  const head = bone(torso, 0, 0.55, 0, 'head');
  const J = { root, hips, torso, head };

  // pelvis and the bib trousers
  skin(hips, mat.slickerDark, [ball(1, 0, 0, 0, [0.205, 0.15, 0.165])]);
  for (const s of [1, -1]) {
    const side = s > 0 ? 'left' : 'right';
    const hip = bone(hips, s * 0.115, -0.02, 0, `${side}Hip`);
    const knee = bone(hip, 0, -0.38, 0, `${side}Knee`);
    skin(hip, mat.slickerDark, [cap(0.108, 0.26, 0, -0.18, 0), ball(0.102, 0, -0.38, 0)]);
    skin(knee, mat.slickerDark, [lathe([[0.1, 0], [0.098, -0.1], [0.112, -0.2], [0.115, -0.215], [0.1, -0.22], [0, -0.22]], 24)]);
    skin(knee, mat.boot, [
      lathe([[0, -0.4], [0.088, -0.4], [0.09, -0.3], [0.096, -0.19], [0, -0.19]], 24),
      ball(1, 0, -0.365, 0.07, [0.097, 0.062, 0.165]),
      place(new RoundedBoxGeometry(0.19, 0.03, 0.34, 3, 0.014), 0, -0.415, 0.065),
    ]);
    J[`${side}Hip`] = hip; J[`${side}Knee`] = knee;
  }

  // jacket: a barrel of a torso with hem, placket, pockets, collar and a stowed hood
  const jacket = lathe([[0.2, -0.15], [0.228, -0.135], [0.224, 0], [0.208, 0.16], [0.216, 0.3], [0.212, 0.39], [0.175, 0.465], [0.09, 0.5], [0, 0.505]], 32);
  jacket.scale(1, 1, 0.78);
  skin(torso, mat.slicker, [
    jacket,
    place(new THREE.TorusGeometry(0.226, 0.013, 10, 40), 0, -0.135, 0, Math.PI / 2, 0, 0, [1, 0.78, 1]),      // hem seam
    place(new THREE.TorusGeometry(0.088, 0.032, 12, 28), 0, 0.5, 0.005, Math.PI / 2 - 0.12),                   // collar
    ball(1, 0, 0.44, -0.135, [0.135, 0.1, 0.07]),                                                             // hood
  ]);
  const detail = [place(new RoundedBoxGeometry(0.05, 0.52, 0.024, 3, 0.011), 0, 0.16, 0.168)];                  // storm placket
  for (const s of [1, -1]) {
    detail.push(place(new RoundedBoxGeometry(0.115, 0.1, 0.022, 3, 0.01), s * 0.115, -0.03, 0.158, 0, s * 0.3));
    detail.push(place(new RoundedBoxGeometry(0.125, 0.045, 0.03, 3, 0.012), s * 0.115, 0.03, 0.16, 0, s * 0.3));
  }
  skin(torso, mat.slickerDark, detail);
  const snaps = [];
  for (let i = 0; i < 5; i++) snaps.push(ball(0.011, 0, -0.05 + i * 0.105, 0.181, [1, 1, 0.6], 12, 8));
  skin(torso, mat.steel, snaps);

  // arms: shoulder, elbow and wrist joints are hidden by the rounded sleeves
  for (const s of [1, -1]) {
    const side = s > 0 ? 'left' : 'right';
    const shoulder = bone(torso, s * 0.238, 0.41, 0, `${side}Shoulder`);
    const elbow = bone(shoulder, 0, -0.28, 0, `${side}Elbow`);
    const hand = bone(elbow, 0, -0.27, 0, `${side}Hand`);
    skin(shoulder, mat.slicker, [ball(0.108, 0, 0, 0), cap(0.088, 0.19, 0, -0.14, 0), ball(0.086, 0, -0.28, 0)]);
    skin(elbow, mat.slicker, [cap(0.08, 0.14, 0, -0.115, 0), place(new THREE.TorusGeometry(0.079, 0.015, 10, 28), 0, -0.215, 0, Math.PI / 2)]);
    skin(hand, mat.glove, [
      lathe([[0.066, 0.045], [0.07, 0.03], [0.062, -0.02], [0, -0.02]], 20),                 // gauntlet cuff
      ball(1, 0, -0.06, 0.005, [0.072, 0.085, 0.062]),
      ball(1, -s * 0.062, -0.045, 0.03, [0.03, 0.045, 0.03]),                               // thumb
    ]);
    J[`${side}Shoulder`] = shoulder; J[`${side}Elbow`] = elbow; J[`${side}Hand`] = hand;
  }

  // head: weathered face, white beard, yellow sou'wester
  skin(head, mat.skin, [
    place(new THREE.CylinderGeometry(0.06, 0.066, 0.1, 20), 0, -0.01, 0),
    ball(0.155, 0, 0.13, 0, [1, 1.04, 1], 32, 24),
    ball(0.036, 0, 0.115, 0.153, [1, 0.9, 1.1]),
    ball(0.032, 0.153, 0.13, 0, [0.5, 1, 0.8]), ball(0.032, -0.153, 0.13, 0, [0.5, 1, 0.8]),
  ]);
  skin(head, mat.cheek, [ball(0.04, 0.092, 0.1, 0.1, [1, 0.8, 0.7]), ball(0.04, -0.092, 0.1, 0.1, [1, 0.8, 0.7])]);
  const beard = [
    place(new THREE.SphereGeometry(0.162, 32, 16, 0, TAU, Math.PI * 0.52, Math.PI * 0.48), 0, 0.125, 0.004, 0, 0, 0, [1, 1.12, 1]),
    ball(1, 0, -0.03, 0.085, [0.1, 0.085, 0.075]),
  ];
  for (const s of [1, -1]) {
    beard.push(cap(0.024, 0.055, s * 0.045, 0.074, 0.148, 0, s * 1.15));                     // moustache
    beard.push(ball(1, s * 0.15, 0.07, 0.02, [0.03, 0.07, 0.06]));                          // sideburn
  }
  skin(head, mat.beard, beard);
  const eyes = [];
  for (const s of [1, -1]) eyes.push(ball(0.021, s * 0.058, 0.165, 0.134, [1, 1.15, 0.7], 16, 12));
  skin(head, mat.black, eyes);
  const glints = [];
  for (const s of [1, -1]) glints.push(ball(0.006, s * 0.058 + 0.007, 0.173, 0.149, null, 8, 6));
  skin(head, mat.white, glints);
  const brows = [1, -1].map((s) => {
    const b = bone(head, s * 0.06, 0.203, 0.135, s > 0 ? 'leftBrow' : 'rightBrow');
    skin(b, mat.beard, [cap(0.013, 0.05, 0, 0, 0, 0, Math.PI / 2 - s * 0.2)]);
    return b;
  });
  const mouth = bone(head, 0, 0.05, 0.146, 'mouth');
  skin(mouth, mat.black, [ball(1, 0, 0, 0, [0.03, 0.012, 0.02], 16, 10)]);
  // sou'wester: turned up at the front, long and drooping at the back
  {
    const crown = lathe([[0.166, 0], [0.17, 0.045], [0.145, 0.125], [0.075, 0.168], [0, 0.175]], 32);
    const brim = lathe([[0.15, 0.014], [0.205, 0.004], [0.262, -0.024], [0.268, -0.034], [0.205, -0.012], [0.15, -0.002]], 40);
    const p = brim.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const z = p.getZ(i), r = Math.hypot(p.getX(i), z), out = smooth(0.15, 0.27, r);
      if (z < 0) { p.setZ(i, z * (1 + 0.5 * out)); p.setY(i, p.getY(i) - 0.07 * out * (-z / 0.27)); }
      else p.setY(i, p.getY(i) + 0.03 * out * (z / 0.27));
    }
    brim.computeVertexNormals();
    const hat = skin(head, mat.slicker, [crown, brim]);
    hat.position.set(0, 0.215, -0.005); hat.rotation.x = -0.1;
  }
  return { root, joints: J, brows, mouth };
}

// ---------------------------------------------------------------------------------------
// two-bone arm IK, solved in the space of the shoulder's parent (the torso)
// ---------------------------------------------------------------------------------------
const UPPER = 0.28, FORE = 0.33;                         // shoulder to elbow, elbow to palm
const _d = V(0, 0, 0), _down = V(0, -1, 0), _q1 = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _xAxis = V(1, 0, 0);
function solveArm(shoulder, elbow, target, weight) {
  _d.subVectors(target, shoulder.position);
  const L = clamp(_d.length(), 0.12, UPPER + FORE - 0.004);
  const flex = Math.PI - Math.acos(clamp((UPPER * UPPER + FORE * FORE - L * L) / (2 * UPPER * FORE), -1, 1));
  const lead = Math.acos(clamp((UPPER * UPPER + L * L - FORE * FORE) / (2 * UPPER * L), -1, 1));
  _q1.setFromUnitVectors(_down, _d.normalize()).multiply(_q2.setFromAxisAngle(_xAxis, lead));
  shoulder.quaternion.slerp(_q1, weight);
  elbow.rotation.x = lerp(elbow.rotation.x, -flex, weight);
}

// ---------------------------------------------------------------------------------------
// the asset
// ---------------------------------------------------------------------------------------
const DEFAULTS = {
  name: 'LA GASPÉSIENNE', port: 'PERCÉ, QC',
  seed: 7,
  waterMask: true,        // depth-only lid that keeps a separate ocean mesh from showing inside the hull
  maxDepth: 9,            // metres of water under the davit when the trap is on the bottom (depth = 1)
  haulTime: 3.4,          // seconds for a full haul when the game is not driving setTrapDepth
  lowerTime: 1.5,         // seconds for a full drop, likewise
  heel: 0.07,             // radians of heel with the trap hanging clear of the water
  particles: 220,
  stack: 7,               // traps shown in the stack aft to begin with (0 to 18)
  stroke: 2.5,            // metres of rope hauled per hand-over-hand cycle
  shadows: true,
};
const PALETTE = { topsides: '#ece8de', trim: '#17344d', bottom: '#7b2b21', house: '#efebe2', hauler: '#2a62a8', rope: '#d9a441' };
const GRAB = 0.7;                                        // seconds into EMPTYING when the lobster changes hands
const POSE_KEYS = ['x', 'z', 'yaw', 'y', 'lean', 'twist', 'side', 'crouch', 'hx', 'hy', 'lsx', 'lsz', 'lex', 'rsx', 'rsz', 'rex', 'brow', 'mouth', 'ik'];
const newPose = () => { const p = { tL: V(0, 0, 0), tR: V(0, 0, 0) }; for (const k of POSE_KEYS) p[k] = 0; return p; };

export function createLobsterBoatAsset(options = {}) {
  const opts = { ...DEFAULTS, ...options, palette: { ...PALETTE, ...(options.palette || {}) } };
  const S = LobsterBoatState, STATES = Object.values(S);
  const group = new THREE.Group();
  group.name = 'LobsterBoatAsset';
  const R = rng(opts.seed);
  const mat = makeMaterials(opts.palette, R);
  const ctx = makeContext(group, mat, R);
  buildHull(ctx, opts);
  const house = buildWheelhouse(ctx);
  const trapParts = makeTrapParts();
  const rig = buildDeckGear(ctx, trapParts);
  const lights = buildLights(ctx, house);
  ctx.flush();
  const { P, PR, H, DZ, GX, GY } = rig;

  // ---- the working trap ----
  const HB = TRAP.H + TRAP.BRIDLE;
  const trap = new THREE.Group();
  trap.name = 'trap';
  trap.add(new THREE.Mesh(trapParts.wood, mat.lath), new THREE.Mesh(trapParts.net, mat.net),
    new THREE.Mesh(trapParts.twine, mat.twine), new THREE.Mesh(trapParts.brick, mat.brick));
  const trapLaths = new THREE.InstancedMesh(trapParts.lath, mat.lath, trapParts.laths.length);
  trapParts.laths.forEach((m, i) => trapLaths.setMatrixAt(i, m));
  const bridle = new THREE.Mesh(merge([
    ropeTube([[0, 0, -0.3], [0, TRAP.BRIDLE * 0.55, -0.12], [0, TRAP.BRIDLE, 0]], 0.009),
    ropeTube([[0, 0, 0.3], [0, TRAP.BRIDLE * 0.55, 0.12], [0, TRAP.BRIDLE, 0]], 0.009),
  ]), mat.rope);
  bridle.position.y = TRAP.H - 0.01;
  const catchLobster = makeLobster(mat);
  catchLobster.position.set(0.03, 0.1, -0.06); catchLobster.rotation.y = 0.6; catchLobster.scale.setScalar(1.15);
  trap.add(trapLaths, bridle, catchLobster);
  group.add(trap);

  // ---- fisherman, with the lobster he holds up when the trap is emptied ----
  const man = buildFisherman(mat);
  const J = man.joints;
  group.add(man.root);
  const prize = makeLobster(mat);
  prize.position.set(0, -0.12, 0.03); prize.rotation.x = Math.PI / 2; prize.scale.setScalar(0.001); prize.visible = false;
  J.rightHand.add(prize);

  // ---- rope and spray ----
  const rope = makeRope(mat.ropeLive, 7);
  group.add(rope.mesh);
  const NP = opts.particles;
  const pPos = new Float32Array(NP * 3).fill(-1000), pVel = new Float32Array(NP * 3), pLife = new Float32Array(NP);
  const pGeo = new THREE.BufferGeometry();
  pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3).setUsage(THREE.DynamicDrawUsage));
  const spray = new THREE.Points(pGeo, new THREE.PointsMaterial({
    map: dropTexture(), size: 0.11, color: 0xe4f3ff, transparent: true, opacity: 0.95, depthWrite: false, sizeAttenuation: true,
  }));
  spray.frustumCulled = false; spray.name = 'spray';
  group.add(spray);
  let pNext = 0;
  const emit = (x, y, z, vx, vy, vz, life) => {
    if (!NP) return;
    const i = pNext; pNext = (pNext + 1) % NP;
    pPos[i * 3] = x; pPos[i * 3 + 1] = y; pPos[i * 3 + 2] = z;
    pVel[i * 3] = vx; pVel[i * 3 + 1] = vy; pVel[i * 3 + 2] = vz; pLife[i] = life;
  };

  if (opts.shadows) {
    group.traverse((o) => { if (o.isMesh && !ctx.noShadow.has(o)) { o.castShadow = true; o.receiveShadow = true; } });
  }

  // ---- stations and poses ----
  const HELM = { x: -0.72, z: 0.72 }, RAIL = { x: GX + 0.62, z: DZ - 0.65 }, HAUL = { x: GX + 0.5, z: DZ - 0.38 };
  const railPos = V(GX + 0.1, GY + 0.006, DZ - 0.65);
  const c1 = V(P.x + 0.766 * PR, P.y + 0.643 * PR, DZ);
  const gripHi = V(0, 0, 0).lerpVectors(rig.drum, c1, 0.36), gripLo = V(0, 0, 0).lerpVectors(rig.drum, c1, 0.03);
  const haulYaw = Math.atan2(gripLo.x * 0.5 + gripHi.x * 0.5 - HAUL.x, DZ - HAUL.z);
  const poses = {}; for (const s of STATES) poses[s] = newPose();
  const pose = newPose();
  const LEGS = [[J.leftHip, J.leftKnee, 1], [J.rightHip, J.rightKnee, -1]];
  const ARMS = [[J.leftShoulder, J.leftElbow, pose.tL], [J.rightShoulder, J.rightElbow, pose.tR]];
  const w = { IDLE: 1, HAULING: 0, EMPTYING: 0, LOWERING: 0 };

  let state = S.IDLE, stateTime = 0, time = 0;
  let depth = 0, depthTarget = 0, external = false;
  let onRail = 1, rigged = 1, heel = 0, wet = 0, kick = 0, kickV = 0, caught = 1, holding = false, prizeK = 0;
  let phase = 0, walk = 0, lastLen = -1, above = true, waterY = 0, dripDebt = 0, tilt = 0;
  let lastX = HELM.x, lastZ = HELM.z, helm = 0, helmTarget = 0, helmDriven = false;
  let stackCount = rig.stack.setCount(opts.stack);
  const tb = V(0, 0, 0), tmp = V(0, 0, 0), tmp2 = V(0, 0, 0), hang = V(0, 0, 0);

  function grip(u, out) {                                  // one hand's place in the hand-over-hand cycle
    u -= Math.floor(u);
    if (u < 0.6) return out.lerpVectors(gripHi, gripLo, smooth(0, 1, u / 0.6));
    const s = (u - 0.6) / 0.4;
    out.lerpVectors(gripLo, gripHi, smooth(0, 1, s));
    out.x += 0.16 * Math.sin(s * Math.PI); out.z -= 0.16 * Math.sin(s * Math.PI);
    return out;
  }
  const trapPoint = (x, y, z, out) => out.set(x, y, z).applyMatrix4(trap.matrix);

  function writePoses() {
    const st = stateTime, t = time;
    // IDLE: at the wheel, riding the swell
    let p = poses.IDLE;
    p.x = HELM.x; p.z = HELM.z; p.yaw = 0; p.y = 0;
    p.side = 0.035 * Math.sin(t * 0.8); p.lean = 0.03 + 0.015 * Math.sin(t * 0.8 + 1.3); p.twist = 0.04 * Math.sin(t * 0.6);
    p.crouch = 0.05 + 0.02 * Math.sin(t * 0.8 + 1);
    p.hx = 0.03 * Math.sin(t * 0.5); p.hy = 0.32 * Math.sin(t * 0.27) + 0.08 * Math.sin(t * 0.9);
    const steer = helmDriven ? 0.28 * helm : 0.07 * Math.sin(t * 0.6);
    p.lsx = -0.95 + steer; p.lsz = -0.1; p.lex = -0.5 - steer; p.rsx = -0.95 - steer; p.rsz = 0.1; p.rex = -0.5 + steer;
    p.brow = 0.15; p.mouth = 0; p.ik = 0;

    // HAULING: bent to the starboard rail, hand over hand on the warp, in step with the hauler
    p = poses.HAULING;
    p.x = HAUL.x; p.z = HAUL.z; p.yaw = haulYaw; p.y = 0;
    p.lean = 0.2 + 0.05 * Math.sin(phase * 2); p.twist = 0.16 * Math.sin(phase); p.side = -0.04;
    p.crouch = 0.2 + 0.03 * Math.sin(phase * 2);
    p.hx = -0.02 - 0.3 * smooth(0.35, 0.05, depth); p.hy = -0.15 - 0.1 * Math.sin(phase);
    p.lsx = p.rsx = -1.6; p.lex = p.rex = -0.6; p.lsz = 0.1; p.rsz = -0.1;
    p.brow = -0.3 + 0.9 * smooth(0.2, 0.05, depth); p.mouth = 0.2; p.ik = 1;
    grip(phase / TAU, p.tL); grip(phase / TAU + 0.5, p.tR);

    // EMPTYING: reach into the trap, then hold the catch up
    p = poses.EMPTYING;
    const e = smooth(GRAB - 0.08, GRAB + 0.16, st), fade = 0.35 + 0.65 * Math.exp(-Math.max(0, st - GRAB) * 0.9);
    const pump = Math.sin((st - GRAB) * 9.5) * fade;
    p.x = RAIL.x; p.z = RAIL.z; p.yaw = -Math.PI / 2;
    p.y = e * 0.1 * Math.abs(Math.sin((st - GRAB) * 4.75)) * fade;
    p.lean = lerp(0.42, -0.14, e); p.twist = e * 0.1 * pump; p.side = 0; p.crouch = lerp(0.2, 0.04 + 0.08 * Math.max(0, -pump), e);
    p.hx = lerp(0.3, -0.32, e); p.hy = e * 0.25;
    p.rsx = lerp(-1.2, -2.85 + 0.14 * pump, e); p.rsz = e * -0.22; p.rex = lerp(-0.6, -0.12, e);
    p.lsx = lerp(-1.2, -1.05, e); p.lsz = e * 0.35; p.lex = lerp(-0.6, -1.85 + 0.3 * pump, e);
    p.brow = lerp(-0.2, 1, e); p.mouth = e; p.ik = 1 - e;
    trapPoint(0.14, TRAP.H * 0.92, 0.26, p.tL); trapPoint(0.1, TRAP.H * 0.75, -0.08, p.tR);

    // LOWERING: shove the trap over the side, then stand back and watch the warp run
    p = poses.LOWERING;
    const push = smooth(0.0, 0.3, st) * smooth(0.75, 0.4, st), free = smooth(0.4, 0.75, st);
    p.x = RAIL.x - 0.1 * push; p.z = RAIL.z; p.yaw = -Math.PI / 2 + 0.25 * free; p.y = 0;
    p.lean = 0.12 + 0.4 * push; p.twist = 0.1 * free; p.side = 0; p.crouch = 0.08 + 0.16 * push;
    p.hx = 0.25 * free + 0.1; p.hy = 0.45 * free;
    p.lsx = lerp(-1.3, -1.25, free); p.lsz = 0.55 * free; p.lex = lerp(-0.4, -0.55, free);
    p.rsx = lerp(-1.3, 0.15, free); p.rsz = -0.55 * free; p.rex = lerp(-0.4, -1.5, free);
    p.brow = 0.1; p.mouth = 0.3 * push; p.ik = 1 - smooth(0.38, 0.6, st);
    trapPoint(0.22, TRAP.H * 0.8, 0.22, p.tL); trapPoint(0.22, TRAP.H * 0.8, -0.22, p.tR);
  }

  function applyPose(dt) {
    let ik = 0;
    for (const k of POSE_KEYS) pose[k] = 0;
    pose.tL.set(0, 0, 0); pose.tR.set(0, 0, 0);
    for (const s of STATES) {
      const p = poses[s], ws = w[s];
      for (const k of POSE_KEYS) pose[k] += p[k] * ws;
      pose.tL.addScaledVector(p.tL, ws * p.ik); pose.tR.addScaledVector(p.tR, ws * p.ik);
      ik += ws * p.ik;
    }
    // a shuffle of the feet whenever he changes station
    const speed = dt > 1e-4 ? Math.hypot(pose.x - lastX, pose.z - lastZ) / dt : 0;
    lastX = pose.x; lastZ = pose.z;
    const stride = clamp(speed / 1.1, 0, 1);
    walk += dt * (4 + speed * 5);
    const sw = Math.sin(walk) * stride, a = pose.crouch, legs = 0.38 + 0.42;
    man.root.position.set(pose.x, SOLE + 0.012 + pose.y + 0.025 * stride * Math.abs(Math.cos(walk)), pose.z);
    man.root.rotation.y = pose.yaw;
    J.hips.position.y = 0.82 - legs * (1 - Math.cos(a)) - 0.1 * Math.sin(Math.max(0, pose.lean)) * 0.3;
    J.hips.position.z = -0.22 * Math.sin(Math.max(0, pose.lean));      // hips go back as he bends forward
    J.hips.rotation.set(0, 0, pose.side);
    for (let i = 0; i < 2; i++) {
      const hip = LEGS[i][0], knee = LEGS[i][1], sgn = LEGS[i][2];
      const lift = sgn * sw * 0.45, back = Math.atan2(-J.hips.position.z, 0.8);
      hip.rotation.set(-a + lift - back, 0, -pose.side);
      knee.rotation.x = 2 * a + Math.max(0, -sgn * sw) * 0.7;
    }
    const breath = Math.sin(time * 1.7);
    J.torso.rotation.set(pose.lean, pose.twist, -pose.side * 0.6);
    J.torso.scale.set(1 + 0.012 * breath, 1 + 0.006 * breath, 1 + 0.03 * breath);
    J.head.rotation.set(pose.hx, pose.hy, pose.side * 0.5);
    J.leftShoulder.rotation.set(pose.lsx, 0, pose.lsz); J.leftElbow.rotation.x = pose.lex;
    J.rightShoulder.rotation.set(pose.rsx, 0, pose.rsz); J.rightElbow.rotation.x = pose.rex;
    J.leftShoulder.position.y = J.rightShoulder.position.y = 0.41 + 0.006 * breath;
    for (const b of man.brows) b.position.y = 0.203 + 0.022 * pose.brow;
    man.mouth.scale.set(1 + 0.3 * pose.mouth, 1 + 2.6 * pose.mouth, 1);
    if (ik > 0.002) {
      group.updateWorldMatrix(true, false);
      man.root.updateMatrixWorld(true);
      const k = smooth(0, 1, clamp(ik, 0, 1));
      for (let i = 0; i < 2; i++) {
        tmp.copy(ARMS[i][2]).multiplyScalar(1 / ik).applyMatrix4(group.matrixWorld);
        J.torso.worldToLocal(tmp);
        solveArm(ARMS[i][0], ARMS[i][1], tmp, k);
      }
    }
  }

  function update(dt) {
    dt = Number.isFinite(dt) ? clamp(dt, 0, 0.1) : 0;
    time += dt; stateTime += dt;
    let sum = 0;
    for (const s of STATES) { w[s] = damp(w[s], s === state ? 1 : 0, 7, dt); sum += w[s]; }
    for (const s of STATES) w[s] /= sum;

    // ---- trap depth: the game's value if it sets one, otherwise a haul or drop on a timer ----
    if (!external) {
      if (state === S.HAULING) depthTarget = Math.max(0, depthTarget - dt / opts.haulTime);
      else if (state === S.LOWERING && stateTime > 0.32) depthTarget = Math.min(1, depthTarget + dt / opts.lowerTime);
      else if (state === S.EMPTYING) depthTarget = 0;
    }
    depth = damp(depth, depthTarget, 16, dt);
    const aboard = state === S.EMPTYING || state === S.IDLE || (state === S.LOWERING && stateTime < 0.3);
    onRail = damp(onRail, aboard ? 1 : 0, 7, dt);
    // the gear is cast off (hidden) while steaming away from a trap left on the bottom
    rigged = damp(rigged, state === S.IDLE && depth > 0.5 ? 0 : 1, 9, dt);
    if (rigged < 0.02 && state === S.IDLE) caught = 1;                 // the next trap comes up full
    const r = smooth(0, 1, onRail) * smooth(0.14, 0.02, depth);         // 1 = sitting on the rail
    const slack = smooth(0.965, 1, depth) * (1 - w.HAULING);            // lying on the bottom
    const inAir = smooth(0.2, 0.1, depth) * (1 - r);

    // ---- trap: hanging from the block, or tipped onto the rail ----
    kickV += (-kick * 30 - kickV * 2.2) * dt; kick += kickV * dt;
    const swing = (0.045 * Math.sin(time * 2.3) + kick) * inAir;
    const topY = depth < 0.15
      ? lerp(P.y - PR - 0.32, waterY + TRAP.BRIDLE, depth / 0.15)
      : lerp(waterY + TRAP.BRIDLE, waterY - opts.maxDepth + HB, (depth - 0.15) / 0.85);
    hang.set(P.x - PR + HB * Math.sin(swing) + slack * 0.5, topY - HB * Math.cos(swing), DZ + 0.03 * Math.sin(time * 1.7 + 1) * inAir);
    tilt = damp(tilt, state === S.EMPTYING ? 0.2 : 0.04, 8, dt);
    const settle = state === S.EMPTYING ? 0.1 * Math.exp(-stateTime * 3.5) * Math.sin(stateTime * 15) : 0;
    trap.position.lerpVectors(hang, railPos, r);
    trap.position.y += 0.14 * Math.sin(Math.PI * r) + r * 0.05 * Math.abs(Math.sin(tilt));
    trap.rotation.set(0, lerp(depth * 2.4 + 0.2 * Math.sin(time * 0.9) * inAir, 0, r), lerp(swing, -(tilt + settle), r));
    trap.scale.setScalar(Math.max(0.001, rigged));
    trap.visible = rigged > 0.02;
    bridle.scale.y = lerp(1, 0.5, r);
    trap.updateMatrix();
    tb.set(0, TRAP.H - 0.01 + TRAP.BRIDLE * bridle.scale.y, 0).applyMatrix4(trap.matrix);

    // ---- rope: hauler head, over the sheave, down to the bridle ----
    const c = rope.ctrl;
    c[0].copy(rig.drum); c[1].copy(c1);
    c[2].set(P.x, P.y + PR, DZ);
    c[3].set(P.x - 0.766 * PR, P.y + 0.643 * PR, DZ);
    c[4].set(P.x - PR, P.y - 0.03, DZ);
    c[5].lerpVectors(c[4], tb, 0.5);
    c[5].x += 0.06 * r - 0.3 * slack; c[5].y -= 0.3 * r; c[5].z += 0.25 * slack;
    c[6].copy(tb);
    rope.mesh.visible = rigged > 0.02;
    rope.update(ROPE_R * rigged);
    // sheave and hauler head turn with the rope that actually passes over them
    const dL = lastLen < 0 || rigged < 0.98 ? 0 : rope.length - lastLen;
    lastLen = rope.length;
    rig.pulleyMesh.rotation.z += dL / PR;
    rig.haulerMesh.rotation.z += dL / rig.HR;
    if (state === S.HAULING && dL < 0) phase -= dL * (TAU / opts.stroke);   // hands move only while rope comes in
    const off = -((rope.length * ROPE_UV) % 1);
    mat.ropeLive.map.offset.x = off; mat.ropeLive.bumpMap.offset.x = off;

    // ---- water: a burst when the trap breaks the surface, then it drips ----
    const top = tb.y - TRAP.BRIDLE - waterY;
    const crossed = above ? top < -0.03 : top > 0.03;       // dead band, so a trap held at the surface splashes once
    if (crossed) above = !above;
    if (crossed && rigged > 0.5) {
      const up = above, n = up ? 70 : 55;
      for (let i = 0; i < n; i++) {
        const a = R() * TAU, sp = lerp(0.5, 2.2, R());
        emit(trap.position.x + Math.cos(a) * 0.25, waterY + 0.05, trap.position.z + Math.sin(a) * 0.4,
          Math.cos(a) * sp, lerp(1.2, up ? 3.6 : 2.8, R()), Math.sin(a) * sp, lerp(0.5, 1.0, R()));
      }
      if (up) { wet = 1; kickV += 0.5; }
    }
    wet = Math.max(0, wet - dt * (top < 0 ? -4 : 0.3));
    wet = Math.min(wet, 1);
    if (top > 0 && rigged > 0.5) {
      dripDebt += dt * 70 * wet;
      while (dripDebt >= 1) {
        dripDebt -= 1;
        trapPoint((R() - 0.5) * TRAP.W, R() * 0.12, (R() - 0.5) * TRAP.L, tmp2);
        emit(tmp2.x, tmp2.y, tmp2.z, (R() - 0.5) * 0.3, -0.2 - R() * 0.6, (R() - 0.5) * 0.3, 0.9);
      }
    }
    for (let i = 0; i < NP; i++) {
      if (pLife[i] <= 0) continue;
      pLife[i] -= dt;
      pVel[i * 3 + 1] -= 9.8 * dt;
      pPos[i * 3] += pVel[i * 3] * dt; pPos[i * 3 + 1] += pVel[i * 3 + 1] * dt; pPos[i * 3 + 2] += pVel[i * 3 + 2] * dt;
      if (pLife[i] <= 0 || pPos[i * 3 + 1] < waterY - 0.05) { pLife[i] = 0; pPos[i * 3 + 1] = -1000; }
    }
    pGeo.attributes.position.needsUpdate = true;

    // ---- the catch changes hands part way through EMPTYING ----
    if (state === S.EMPTYING && stateTime > GRAB && caught) { caught = 0; holding = true; }
    catchLobster.visible = caught > 0;
    catchLobster.rotation.y = 0.6 + 0.25 * Math.sin(time * 3.1) * inAir;
    prizeK = damp(prizeK, holding ? 1 : 0, 12, dt);
    prize.visible = prizeK > 0.02;
    prize.scale.setScalar(Math.max(0.001, 1.25 * prizeK * (1 + 0.25 * Math.sin(Math.min(1, prizeK) * Math.PI))));
    prize.rotation.z = 0.35 * Math.sin(time * 13);                      // it is not pleased

    // ---- heel: the trap's weight on the davit pulls the starboard rail down ----
    const load = rigged * ((1 - r) * (1 - slack) * lerp(0.4, 1, inAir) + 0.08 * r) + 0.15 * (w.HAULING + w.EMPTYING + w.LOWERING);
    heel = damp(heel, opts.heel * load, 3, dt);

    writePoses();
    applyPose(dt);
    house.scanner.rotation.y += dt * 4;
    helm = damp(helm, helmTarget, 8, dt);
    house.wheel.rotation.z = helmDriven ? -2.2 * helm : 0.35 * Math.sin(time * 0.6) * w.IDLE;
  }

  function setState(next) {
    if (!STATES.includes(next)) throw new Error(`LobsterBoatAsset: unknown state "${next}"`);
    if (next === state) return;
    const driven = external;                              // the game set the depth during the state just ended
    state = next; stateTime = 0; external = false; holding = false;
    if (next === S.HAULING) {
      // On the timer, hauling with nothing over the side starts a fresh haul from the bottom.
      if (!driven && depthTarget < 0.05) { depth = depthTarget = 1; onRail = 0; lastLen = -1; above = false; }
      if (depthTarget > 0.5) caught = 1;                    // a trap coming up from the bottom comes up full
    }
    if (next === S.LOWERING) { caught = 0; kickV -= 0.6; }
    if (next === S.EMPTYING) depthTarget = Math.min(depthTarget, 0.02);
  }

  const api = {
    group,
    update,
    setState,
    /**
     * 0 = aboard, 1 = on the sea bed. Call every frame to drive the trap from gameplay.
     * With snap the trap is put there at once, with no travel, splash or turn of the sheave:
     * use it to swap the trap just landed for the next one waiting on the bottom.
     */
    setTrapDepth(t, snap = false) {
      if (!Number.isFinite(t)) return;
      depthTarget = clamp(t, 0, 1); external = true;
      if (!snap) return;
      depth = depthTarget; lastLen = -1; above = depth < 0.15;
      if (depth > 0.5) { onRail = 0; caught = 1; if (state === S.IDLE) rigged = 0; }   // a fresh trap, on the bottom
    },
    /** Radians of heel to starboard caused by the gear. Add it to the boat's rotation.z. */
    getHeelOffset() { return heel; },
    /** Height of the sea surface in the asset's own space, for the splash. Default 0. */
    setWaterLevel(y) { waterY = y; },
    /** Rudder, -1 to 1: turns the wheel and the skipper's hands with it. Without it the helm idles by itself. */
    setHelm(v) { if (Number.isFinite(v)) { helmTarget = clamp(v, -1, 1); helmDriven = true; } },
    /** Deck lighting. level: 0 day to 1 night (floods come on, then the searchlight). rain: 0 to 1, wets the paint. */
    setLamps: lights.setLamps,
    /** Lamp positions in the asset's space: port flood, starboard flood, cabin door. */
    lampLocal: lights.lampLocal,
    /** How many traps sit in the stack aft, 0 to stackCapacity. */
    setStackCount(n) { stackCount = rig.stack.setCount(n); return stackCount; },
    get stackCount() { return stackCount; },
    stackCapacity: rig.stack.slots.length,
    stackSlots: rig.stack.slots,
    get state() { return state; },
    get trapDepth() { return depth; },
    pulleyMesh: rig.pulleyMesh,
    haulerMesh: rig.haulerMesh,
    trap,
    rope: rope.mesh,
    fisherman: man,
    dispose() {
      const geos = new Set(Object.values(trapParts).filter((g) => g.isBufferGeometry)), mats = new Set(Object.values(mat));
      group.traverse((o) => {
        if (o.geometry && !o.isSprite) geos.add(o.geometry);   // every Sprite in the page shares one geometry
        if (o.isLight) o.dispose();
        if (o.material) mats.add(o.material);
        if (o.isInstancedMesh) o.dispose();                 // frees the instance matrix buffer
      });
      for (const g of geos) g.dispose();
      for (const m of mats) {
        for (const k of ['map', 'roughnessMap', 'bumpMap']) if (m[k]) m[k].dispose();
        m.dispose();
      }
      group.removeFromParent();
    },
  };
  update(0);
  return api;
}

export default createLobsterBoatAsset;

