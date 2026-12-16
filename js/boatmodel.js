import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  hullTextures, deckTextures, woodTexture, paintTexture, nameTexture, wireTexture, buoyTexture, glowTexture, rustTextures,
} from './textures.js';

// Boat model space: +Z is the bow, +Y is up, +X is port (so -X is starboard).
// The waterline sits at y = 0.

const Z0 = -5.5, LEN = 11.6, SOLE = 0.52, YMIN = -1.0, YMAX = 2.25;
const HW = 1.3, HA = 0.35, HF = 3.25, HH = 2.05;   // wheelhouse half width, aft, front, wall height
const ROOF = SOLE + HH;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

const tOfZ = (z) => clamp((z - Z0) / LEN, 0, 1);
const halfBeam = (t) => Math.max(0.02,
  1.9 * (0.88 + 0.12 * smooth(0, 0.3, t)) * (1 - Math.pow(clamp((t - 0.45) / 0.55, 0, 1), 2.6)));
const sheerAt = (t) => 0.98 + 1.05 * Math.pow(t, 2.3) + 0.04 * Math.pow(1 - t, 6);
const zAt = (t, y) => Z0 + LEN * t + 0.32 * Math.max(0, y - 0.1) * smooth(0.72, 1, t); // raked stem
const beamAtZ = (z) => halfBeam(tOfZ(z));
const sheerAtZ = (z) => sheerAt(tOfZ(z));

// One half cross-section of the hull at station t: keel to chine, chine to sheer.
function section(t) {
  const w = halfBeam(t), sh = sheerAt(t);
  const b = clamp((t - 0.68) / 0.32, 0, 1);
  const ky = -0.72 * (1 - Math.pow(b, 1.7)) + 0.3 * b * b;
  const cw = w * (0.82 - 0.1 * b), cy = ky * 0.22 - 0.03 + 0.25 * b;
  const bottom = [], side = [];
  for (let i = 0; i <= 4; i++) { const s = i / 4; bottom.push([cw * s, ky + (cy - ky) * Math.pow(s, 1.25)]); }
  for (let i = 0; i <= 7; i++) {
    const s = i / 7;
    side.push([cw + (w - cw) * Math.pow(s, 0.85 + 0.95 * b), cy + (sh - cy) * s]); // flare forward
  }
  return { bottom, side };
}

// Loft a strip of the hull into a smooth grid. pick(t) returns the [x, y] row.
function loft(pick, sx, NS = 48, offset = 0) {
  const pos = [], uv = [], idx = [];
  const rows = pick(0).length;
  for (let i = 0; i <= NS; i++) {
    const t = i / NS, pts = pick(t);
    for (const [x, y] of pts) {
      pos.push(sx * (x + offset), y, zAt(t, y));
      uv.push(t, (y - YMIN) / (YMAX - YMIN));
    }
  }
  for (let i = 0; i < NS; i++) {
    for (let j = 0; j < rows - 1; j++) {
      const a = i * rows + j, b = a + rows, c = b + 1, d = a + 1;
      if (sx > 0) idx.push(a, c, b, a, d, c); else idx.push(a, b, c, a, c, d);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

// A flat ribbon running along the boat between two [x, y] edges given per z.
function ribbon(z0, z1, edge, n = 24, uvScale = 0.5) {
  const pos = [], uv = [], idx = [];
  for (let i = 0; i <= n; i++) {
    const z = z0 + ((z1 - z0) * i) / n;
    const pts = edge(z);
    for (const [x, y] of pts) { pos.push(x, y, z); uv.push(x * uvScale, z * uvScale); }
  }
  const rows = edge(z0).length;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < rows - 1; j++) {
      const a = i * rows + j, b = a + rows, c = b + 1, d = a + 1;
      idx.push(a, c, b, a, d, c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

// A wall in the XY plane (centre x = 0, base y = 0) with a row of window holes.
function wallWithHoles(w, h, thick, holes) {
  const frame = [], glass = [];
  const box = (x0, x1, y0, y1, list, th = thick) => {
    if (x1 - x0 < 0.001 || y1 - y0 < 0.001) return;
    const g = new THREE.BoxGeometry(x1 - x0, y1 - y0, th);
    g.translate((x0 + x1) / 2, (y0 + y1) / 2, 0);
    list.push(g);
  };
  if (!holes.length) { box(-w / 2, w / 2, 0, h, frame); return { frame: mergeGeometries(frame), glass: null }; }
  const y0 = holes[0].y0, y1 = holes[0].y1;
  box(-w / 2, w / 2, 0, y0, frame);
  box(-w / 2, w / 2, y1, h, frame);
  let x = -w / 2;
  for (const hole of holes) {
    box(x, hole.x0, y0, y1, frame);
    box(hole.x0, hole.x1, y0, y1, glass, thick * 0.25);
    x = hole.x1;
  }
  box(x, w / 2, y0, y1, frame);
  return { frame: mergeGeometries(frame), glass: mergeGeometries(glass) };
}

const _up = new THREE.Vector3(0, 1, 0);
function between(a, b, r, mat, seg = 8) {
  const d = new THREE.Vector3().subVectors(b, a);
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, d.length(), seg), mat);
  m.position.copy(a).addScaledVector(d, 0.5);
  m.quaternion.setFromUnitVectors(_up, d.normalize());
  return m;
}
function tube(points, r, mat, seg = 6) {
  const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)));
  return new THREE.Mesh(new THREE.TubeGeometry(curve, points.length * 6, r, seg, false), mat);
}

// ---- lobster trap -----------------------------------------------------------------
let _trap = null;
export function makeTrapMesh() {
  if (!_trap) {
    const W = 0.95, H = 0.42, D = 0.6, e = 0.022;
    const edges = [];
    const bar = (w, h, d, x, y, z) => { const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); edges.push(g); };
    for (const sy of [-1, 1]) for (const sz of [-1, 1]) bar(W, e, e, 0, (sy * H) / 2, (sz * D) / 2);
    for (const sx of [-1, 0, 1]) for (const sz of [-1, 1]) bar(e, H, e, (sx * W) / 2, 0, (sz * D) / 2);
    for (const sx of [-1, 0, 1]) for (const sy of [-1, 1]) bar(e, e, D, (sx * W) / 2, (sy * H) / 2, 0);
    // a lobster: body, tail, two claws, built once and shared
    const lob = [];
    const part = (g, x, y, z, sx = 1, sy = 1, sz = 1) => { g.scale(sx, sy, sz); g.translate(x, y, z); lob.push(g); };
    part(new THREE.SphereGeometry(0.07, 8, 6), 0, 0, 0, 1.7, 0.75, 1);
    part(new THREE.SphereGeometry(0.055, 8, 6), -0.15, -0.005, 0, 1.6, 0.6, 1.1);
    part(new THREE.SphereGeometry(0.045, 6, 5), -0.26, -0.01, 0, 1.2, 0.35, 1.5);
    for (const s of [-1, 1]) {
      part(new THREE.SphereGeometry(0.04, 6, 5), 0.2, 0, s * 0.09, 1.9, 0.6, 0.9);
      part(new THREE.CylinderGeometry(0.012, 0.012, 0.14, 5).rotateZ(Math.PI / 2).rotateY(-s * 0.5), 0.1, 0, s * 0.05);
    }
    _trap = {
      box: new THREE.BoxGeometry(W, H, D),
      wire: new THREE.MeshStandardMaterial({
        map: wireTexture(), color: 0x9fb23a, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.55, metalness: 0.2,
      }),
      edges: mergeGeometries(edges),
      // the frame is where the coating wears through first
      edgeMat: new THREE.MeshStandardMaterial({ ...rustTextures('#59651f', 0.42), roughness: 1, metalness: 0.6 }),
      lobster: mergeGeometries(lob.map((g) => g.toNonIndexed())),
      lobMat: new THREE.MeshStandardMaterial({ color: 0x8f2f17, roughness: 0.35 }),
      head: new THREE.ConeGeometry(0.17, 0.3, 8, 1, true).rotateZ(Math.PI / 2),
      headMat: new THREE.MeshStandardMaterial({
        map: wireTexture(), color: 0xff7a1a, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.8,
      }),
      brick: new THREE.BoxGeometry(0.2, 0.06, 0.1),
      brickMat: new THREE.MeshStandardMaterial({ color: 0x8c4a35, roughness: 0.9 }),
    };
  }
  const T = _trap, grp = new THREE.Group();
  const add = (geo, mat, x = 0, y = 0, z = 0, ry = 0) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z); m.rotation.y = ry; m.castShadow = true; m.receiveShadow = true;
    grp.add(m);
    return m;
  };
  add(T.box, T.wire);
  add(T.edges, T.edgeMat);
  add(T.head, T.headMat, 0.3, 0, 0);
  add(T.brick, T.brickMat, -0.3, -0.17, 0.15);
  add(T.lobster, T.lobMat, -0.12, -0.15, -0.08, 0.5 + Math.random());
  if (Math.random() < 0.6) add(T.lobster, T.lobMat, 0.05, -0.15, 0.12, 3 + Math.random());
  return grp;
}

// ---- the boat ---------------------------------------------------------------------------
export function buildBoat(g) {
  const M = (opts) => new THREE.MeshStandardMaterial(opts);
  const P = (opts) => new THREE.MeshPhysicalMaterial(opts);
  const hullTex = hullTextures(YMIN, YMAX);
  const deckTex = deckTextures(), woodTex = woodTexture(), paintTex = paintTexture();
  const mat = {
    // worn gelcoat under a clear coat that is glossiest where the hull stays wet
    hull: P({ ...hullTex, roughness: 1, side: THREE.DoubleSide, clearcoat: 1, clearcoatRoughness: 0.16 }),
    paint: P({ map: paintTex, roughness: 0.42, clearcoat: 0.3, clearcoatRoughness: 0.35 }),
    navy: P({ color: 0x122f3d, roughness: 0.4, clearcoat: 0.45, clearcoatRoughness: 0.25 }),
    deck: P({ ...deckTex, roughness: 1, side: THREE.DoubleSide, clearcoat: 0, clearcoatRoughness: 0.2 }),
    wood: P({ map: woodTex, roughness: 0.6, side: THREE.DoubleSide, clearcoat: 0.25, clearcoatRoughness: 0.45 }),
    steel: M({ color: 0xb8c0c4, roughness: 0.28, metalness: 1 }),
    iron: M({ ...rustTextures('#2c2f32', 0.55), roughness: 1, metalness: 1 }),
    // the pot hauler and its davit: galvanised once, rusting now
    winch: M({ ...rustTextures('#8d9598', 0.38), roughness: 1, metalness: 1 }),
    rubber: M({ color: 0x0d0f10, roughness: 0.9 }),
    dark: M({ color: 0x1c2024, roughness: 0.7 }),
    glass: new THREE.MeshPhysicalMaterial({
      color: 0x1c2a30, roughness: 0.04, metalness: 0, transparent: true, opacity: 0.42,
      envMapIntensity: 1.6, depthWrite: false,
    }),
    orange: M({ color: 0xe8591a, roughness: 0.55 }),
    yellow: M({ color: 0xe9b915, roughness: 0.5 }),
    blue: M({ color: 0x1f4f9a, roughness: 0.5 }),
    white: M({ color: 0xe6e6e0, roughness: 0.5 }),
    red: M({ color: 0xa0221c, roughness: 0.5 }),
    skin: M({ color: 0xc9946c, roughness: 0.7 }),
    screen: new THREE.MeshBasicMaterial({ color: new THREE.Color(0.1, 0.9, 0.8).multiplyScalar(1.6) }),
    screen2: new THREE.MeshBasicMaterial({ color: new THREE.Color(1.0, 0.45, 0.1).multiplyScalar(1.4) }),
    lens: new THREE.MeshBasicMaterial({ color: 0x000000 }),
  };
  const wetBase = [[mat.paint, 0.42], [mat.deck, 1], [mat.wood, 0.6], [mat.navy, 0.4]];
  const noShadow = new Set();

  const add = (mesh, x = 0, y = 0, z = 0, parent = g) => { mesh.position.set(x, y, z); parent.add(mesh); return mesh; };
  const mesh = (geo, m) => new THREE.Mesh(geo, m);
  const box = (w, h, d, m) => mesh(new THREE.BoxGeometry(w, h, d), m);
  const rbox = (w, h, d, m, r = 0.04) => mesh(new RoundedBoxGeometry(w, h, d, 2, r), m);
  const cyl = (r0, r1, h, m, seg = 16) => mesh(new THREE.CylinderGeometry(r1, r0, h, seg), m);
  const V = (x, y, z) => new THREE.Vector3(x, y, z);

  // ---------- hull ----------
  const hullParts = [];
  for (const sx of [1, -1]) {
    hullParts.push(loft((t) => section(t).bottom, sx), loft((t) => section(t).side, sx));
  }
  // transom, closed with horizontal strips between the two sides
  {
    const s = section(0), outline = [...s.bottom, ...s.side.slice(1)];
    const pos = [], uv = [], idx = [];
    outline.forEach(([x, y]) => {
      pos.push(-x, y, Z0, x, y, Z0);
      const v = (y - YMIN) / (YMAX - YMIN);
      uv.push(0.012, v, 0.02, v);
    });
    for (let j = 0; j < outline.length - 1; j++) { const a = j * 2; idx.push(a, a + 1, a + 3, a, a + 3, a + 2); }
    const tg = new THREE.BufferGeometry();
    tg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    tg.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    tg.setIndex(idx);
    tg.computeVertexNormals();
    hullParts.push(tg);
  }
  add(mesh(mergeGeometries(hullParts), mat.hull));

  for (const sx of [1, -1]) {
    // painted sheer band, rub rail, wooden cap rail and the inside of the bulwark
    add(mesh(loft((t) => { const s = section(t).side; return [s[6], s[7]]; }, sx, 48, 0.006), mat.navy));
    const rail = [];
    for (let i = 0; i <= 40; i++) { const t = i / 40; rail.push([sx * (halfBeam(t) + 0.02), sheerAt(t) - 0.035, zAt(t, sheerAt(t))]); }
    add(tube(rail, 0.05, mat.rubber, 8));
    const inner = (z) => beamAtZ(z) - 0.14;
    const level = (z) => (z < HA ? SOLE : sheerAtZ(z) - 0.07);
    add(mesh(ribbon(Z0, 5.75, (z) => {
      const w = beamAtZ(z), sh = sheerAtZ(z) + 0.012;
      return [[sx * w, sh], [sx * Math.max(0.01, inner(z)), sh]];
    }, 40, 1), mat.wood));
    add(mesh(ribbon(Z0, 5.75, (z) => {
      const x = sx * Math.max(0.01, inner(z));
      return [[x, sheerAtZ(z) + 0.012], [x, level(z)]];
    }, 40, 1), M({ map: paintTex, roughness: 0.5, side: THREE.DoubleSide })));
    // side deck beside the wheelhouse, and the step down into the cockpit
    add(mesh(ribbon(HA, HF, (z) => [[sx * HW, sheerAtZ(z) - 0.07], [sx * inner(z), sheerAtZ(z) - 0.07]], 8), mat.deck));
    const stepH = sheerAtZ(HA) - 0.07 - SOLE, stepW = inner(HA) - HW;
    add(box(stepW, stepH, 0.05, mat.paint), sx * (HW + stepW / 2), SOLE + stepH / 2, HA);
    // scuppers and fenders
    for (const z of [-4.2, -2.4, -0.6]) add(box(0.02, 0.05, 0.24, mat.rubber), sx * (beamAtZ(z) + 0.004), SOLE + 0.03, z);
    for (const z of [-2.7, 1.1]) {
      const fx = sx * (beamAtZ(z) + 0.15), fy = sheerAtZ(z) - 0.55;
      add(cyl(0.12, 0.12, 0.52, mat.white, 12), fx, fy, z);
      add(cyl(0.1, 0.05, 0.08, mat.blue, 12), fx, fy + 0.3, z);
      add(cyl(0.05, 0.1, 0.08, mat.blue, 12), fx, fy - 0.3, z);
      add(between(V(fx, fy + 0.33, z), V(sx * (beamAtZ(z) - 0.05), sheerAtZ(z) + 0.03, z), 0.012, mat.dark, 5));
    }
  }
  // transom cap and inner face
  add(box(2 * halfBeam(0), 0.03, 0.16, mat.wood), 0, sheerAt(0) + 0.012, Z0 + 0.07);
  add(box(2 * halfBeam(0) - 0.26, sheerAt(0) - SOLE, 0.03, mat.paint), 0, (sheerAt(0) + SOLE) / 2, Z0 + 0.14);
  // keel and skeg
  add(box(0.14, 0.5, 6.2, mat.red), 0, -0.9, -1.4);

  // decks
  add(mesh(ribbon(Z0 + 0.1, HF, (z) => { const w = beamAtZ(z) - 0.14; return [[w, SOLE], [0, SOLE + 0.012], [-w, SOLE]]; }, 24), mat.deck));
  add(mesh(ribbon(HF, 5.95, (z) => {
    const w = Math.max(0.01, beamAtZ(z) - 0.14), y = sheerAtZ(z) - 0.07;
    return [[w, y], [0, y + 0.05], [-w, y]];
  }, 20), mat.deck));

  // invisible lid at gunwale height: depth only, so waves never show through the deck
  {
    const lid = ribbon(Z0, 6.05, (z) => { const w = beamAtZ(z); const y = sheerAtZ(z) - 0.03; return [[w, y], [-w, y]]; }, 30);
    const m = add(mesh(lid, new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide })));
    m.renderOrder = 1;
    noShadow.add(m);
  }

  // name on the transom
  {
    const m = add(mesh(new THREE.PlaneGeometry(2.1, 0.52),
      new THREE.MeshStandardMaterial({ map: nameTexture('SALTY CLAW', 'PERCÉ, QC'), transparent: true, roughness: 0.5, depthWrite: false })),
    0, 0.68, Z0 - 0.012);
    m.rotation.y = Math.PI;
    noShadow.add(m);
  }

  // ---------- wheelhouse ----------
  const glassMeshes = [];
  const wall = (w, holes, x, z, ry) => {
    const { frame, glass } = wallWithHoles(w, HH, 0.06, holes);
    const f = add(mesh(frame, mat.paint), x, SOLE, z); f.rotation.y = ry;
    if (glass) { const gl = add(mesh(glass, mat.glass), x, SOLE, z); gl.rotation.y = ry; glassMeshes.push(gl); noShadow.add(gl); }
  };
  const win = (x0, x1) => ({ x0, x1, y0: 1.28, y1: 1.86 });
  wall(2 * HW, [win(-1.14, -0.42), win(-0.36, 0.36), win(0.42, 1.14)], 0, HF, 0);
  for (const sx of [1, -1]) wall(HF - HA, [win(-1.2, -0.15), win(0.1, 1.15)], sx * HW, (HF + HA) / 2, Math.PI / 2);
  wall(1.25, [{ x0: -0.4, x1: 0.4, y0: 1.2, y1: 1.8 }], 0.675, HA, 0);       // port half of the back
  add(box(2 * HW, 0.2, 0.06, mat.paint), 0, ROOF - 0.1, HA);
  add(box(0.08, HH, 0.08, mat.paint), -HW + 0.04, SOLE + HH / 2, HA);
  add(box(2 * HW + 0.06, 0.07, HF - HA + 0.06, mat.navy), 0, SOLE + 1.22, (HF + HA) / 2);   // belt trim under the windows
  // roof with a long overhang aft, held up by two posts
  add(rbox(2.95, 0.1, 4.85, mat.paint, 0.045), 0, ROOF + 0.05, 1.075);
  add(box(2.99, 0.05, 4.89, mat.navy), 0, ROOF + 0.005, 1.075);
  for (const sx of [1, -1]) {
    const z = -1.25;
    add(between(V(sx * 1.38, ROOF, z), V(sx * (beamAtZ(z) - 0.07), sheerAtZ(z), z), 0.035, mat.steel));
    // grab rail along the roof edge
    const pts = [];
    for (let i = 0; i <= 6; i++) pts.push([sx * 1.36, ROOF + 0.24, 0.1 + i * 0.5]);
    add(tube(pts, 0.018, mat.steel));
    for (const z2 of [0.1, 1.1, 2.1, 3.1]) add(between(V(sx * 1.36, ROOF + 0.1, z2), V(sx * 1.36, ROOF + 0.24, z2), 0.014, mat.steel, 6));
  }

  // helm, seen through the open back
  add(box(1.0, 0.95, 0.5, mat.paint), -0.72, SOLE + 0.475, HF - 0.3);
  const dash = add(box(1.0, 0.05, 0.42, mat.dark), -0.72, SOLE + 1.02, HF - 0.36); dash.rotation.x = 0.35;
  const s1 = add(box(0.3, 0.2, 0.02, mat.screen), -0.92, SOLE + 1.2, HF - 0.2); s1.rotation.x = 0.25;
  const s2 = add(box(0.26, 0.18, 0.02, mat.screen2), -0.56, SOLE + 1.19, HF - 0.2); s2.rotation.x = 0.25;
  noShadow.add(s1); noShadow.add(s2);
  const wheel = add(mesh(new THREE.TorusGeometry(0.2, 0.022, 8, 20), mat.wood), -0.72, SOLE + 0.98, HF - 0.6);
  for (let i = 0; i < 3; i++) { const sp = add(box(0.38, 0.02, 0.02, mat.steel), 0, 0, 0, wheel); sp.rotation.z = (i * Math.PI) / 3; }
  add(cyl(0.06, 0.06, 0.5, mat.steel, 10), -0.72, SOLE + 0.25, HF - 1.25);
  add(rbox(0.42, 0.1, 0.4, mat.navy), -0.72, SOLE + 0.55, HF - 1.25);
  add(rbox(0.42, 0.4, 0.08, mat.navy), -0.72, SOLE + 0.8, HF - 1.45);
  add(box(0.6, 0.5, 1.7, mat.paint), 0.95, SOLE + 0.25, 1.9);
  add(rbox(0.6, 0.08, 1.7, mat.navy, 0.03), 0.95, SOLE + 0.54, 1.9);

  // trunk cabin and foredeck gear
  const tY = sheerAtZ(3.95) - 0.07;
  add(rbox(1.4, 0.56, 1.3, mat.paint, 0.07), 0, tY + 0.26, 3.95);
  add(box(1.44, 0.05, 1.34, mat.navy), 0, tY + 0.5, 3.95);
  add(box(0.5, 0.05, 0.5, mat.dark), 0, tY + 0.56, 4.05);
  const ports = [];
  for (const sx of [1, -1]) for (const z of [3.65, 4.25]) {
    const ring = add(mesh(new THREE.TorusGeometry(0.1, 0.02, 6, 16), mat.steel), sx * 0.71, tY + 0.3, z); ring.rotation.y = Math.PI / 2;
    const p = add(cyl(0.09, 0.09, 0.02, new THREE.MeshBasicMaterial({ color: 0x000000 }), 14), sx * 0.705, tY + 0.3, z);
    p.rotation.z = Math.PI / 2; ports.push(p); noShadow.add(p);
  }
  const bowY = sheerAtZ(5.3) - 0.07;
  add(box(0.1, 0.32, 0.1, mat.wood), 0, bowY + 0.16, 5.25);
  add(box(0.34, 0.03, 0.03, mat.steel), 0, bowY + 0.24, 5.25);
  // anchor on the bow roller
  add(between(V(0, bowY + 0.12, 5.45), V(0, sheerAtZ(6.0) + 0.1, 6.15), 0.025, mat.iron));
  for (const sx of [1, -1]) add(between(V(0, sheerAtZ(6.0) + 0.08, 6.12), V(sx * 0.22, sheerAtZ(6.0) - 0.1, 5.95), 0.03, mat.iron));
  // bow rail
  {
    const top = [], mid = [];
    const railX = (z) => Math.max(0.03, beamAtZ(z) - 0.12);
    const zs = [HF - 0.4, 3.5, 4.1, 4.7, 5.2, 5.6, 5.9];
    for (const z of zs) { top.push([railX(z), sheerAtZ(z) + 0.6, z]); mid.push([railX(z), sheerAtZ(z) + 0.32, z]); }
    top.push([0, sheerAtZ(6.05) + 0.62, 6.12]); mid.push([0, sheerAtZ(6.05) + 0.34, 6.12]);
    for (const z of [...zs].reverse()) { top.push([-railX(z), sheerAtZ(z) + 0.6, z]); mid.push([-railX(z), sheerAtZ(z) + 0.32, z]); }
    add(tube(top, 0.022, mat.steel));
    add(tube(mid, 0.014, mat.steel));
    for (const z of zs) for (const sx of [1, -1]) {
      add(between(V(sx * railX(z), sheerAtZ(z), z), V(sx * railX(z), sheerAtZ(z) + 0.6, z), 0.018, mat.steel, 6));
    }
    add(between(V(0, sheerAtZ(6.0), 6.1), V(0, sheerAtZ(6.05) + 0.62, 6.12), 0.018, mat.steel, 6));
  }

  // ---------- roof gear ----------
  add(between(V(0, ROOF + 0.1, 1.9), V(0, ROOF + 2.45, 1.78), 0.045, mat.steel));
  add(box(1.5, 0.045, 0.045, mat.steel), 0, ROOF + 1.75, 1.82);
  for (const sx of [1, -1]) add(between(V(sx * 0.75, ROOF + 1.75, 1.82), V(sx * 1.3, ROOF + 0.1, 0.4), 0.007, mat.iron, 4));
  add(box(0.16, 0.05, 0.4, mat.steel), 0, ROOF + 0.95, 2.05);
  add(cyl(0.15, 0.15, 0.12, mat.white, 16), 0, ROOF + 1.03, 2.2);
  const scanner = add(rbox(1.0, 0.07, 0.12, mat.white, 0.03), 0, ROOF + 1.13, 2.2);
  add(cyl(0.07, 0.07, 0.07, mat.white, 12), -0.7, ROOF + 1.81, 1.82);
  add(mesh(new THREE.SphereGeometry(0.07, 12, 8, 0, 6.3, 0, 1.6), mat.white), -0.7, ROOF + 1.84, 1.82);
  for (const sx of [1, -1]) {
    const w = add(cyl(0.012, 0.004, 3.2, mat.dark, 5), sx * 1.1, ROOF + 1.7, 2.95);
    w.rotation.x = -0.1; w.rotation.z = -sx * 0.05;
    add(cyl(0.03, 0.03, 0.14, mat.steel, 8), sx * 1.1, ROOF + 0.17, 2.97);
  }
  // exhaust stack with a rain cap
  add(cyl(0.085, 0.075, 1.55, mat.iron, 12), 0.95, ROOF + 0.85, 0.75);
  add(cyl(0.1, 0.1, 0.06, mat.iron, 12), 0.95, ROOF + 0.15, 0.75);
  const flap = add(cyl(0.085, 0.085, 0.015, mat.iron, 12), 0.95, ROOF + 1.66, 0.79); flap.rotation.x = 0.5;
  // twin horns, life raft canister
  for (const sx of [1, -1]) { const h = add(cyl(0.02, 0.07, 0.34, mat.steel, 10), sx * 0.09 + 0.5, ROOF + 0.2, 2.95); h.rotation.x = Math.PI / 2; }
  const raft = add(cyl(0.22, 0.22, 0.9, mat.white, 16), -0.55, ROOF + 0.33, 0.9); raft.rotation.z = Math.PI / 2;
  for (const dx of [-0.25, 0.25]) { const b = add(cyl(0.225, 0.225, 0.05, mat.dark, 16), -0.55 + dx, ROOF + 0.33, 0.9); b.rotation.z = Math.PI / 2; }
  add(box(1.0, 0.1, 0.12, mat.steel), -0.55, ROOF + 0.13, 0.9);
  // spare buoys racked on the roof: the colours every lobsterman flies
  const buoyColors = [['#ff5a1f', '#fff4d6'], ['#19b8d6', '#ffd23f'], ['#e8336a', '#ffffff'], ['#7bd137', '#1c3d5a'], ['#ffc21a', '#d1262b']];
  const buoyGeo = mergeGeometries([
    new THREE.CylinderGeometry(0.11, 0.1, 0.34, 12),
    new THREE.ConeGeometry(0.11, 0.16, 12).translate(0, 0.25, 0),
    new THREE.SphereGeometry(0.1, 12, 6, 0, 6.3, 1.57, 1.57).translate(0, -0.17, 0),
  ]);
  buoyColors.forEach((cpair, i) => {
    const bm = M({ map: buoyTexture(cpair[0], cpair[1]), roughness: 0.55 });
    const b = add(mesh(buoyGeo, bm), 0.25 + (i % 3) * 0.3, ROOF + 0.22, -0.9 + Math.floor(i / 3) * 0.6 + (i % 2) * 0.1);
    b.rotation.set(Math.PI / 2 + (i % 2) * 0.2, 0, 0.3 * (i - 2));
    const hang = add(mesh(buoyGeo, bm), 0.86 - i * 0.02, SOLE + 1.75 - (i % 2) * 0.25, HA - 0.1 - i * 0.012);
    hang.rotation.z = 0.1 * (i - 2);
    if (i > 2) hang.visible = false;
  });

  // ---------- working deck ----------
  add(rbox(1.25, 0.55, 1.6, mat.paint, 0.05), 0.12, SOLE + 0.275, -0.85);
  add(box(1.29, 0.04, 1.64, mat.wood), 0.12, SOLE + 0.57, -0.85);
  // pot hauler: davit arm over the starboard rail with a snatch block, hauler head on the bulkhead
  const dz = -0.35, dx = -(beamAtZ(dz) - 0.07), dy = sheerAtZ(dz);
  add(tube([[dx, dy, dz], [dx, dy + 1.3, dz], [dx - 0.15, dy + 1.7, dz], [dx - 0.65, dy + 1.85, dz]], 0.05, mat.winch, 8));
  add(between(V(dx - 0.62, dy + 1.83, dz), V(dx - 0.62, dy + 1.55, dz), 0.012, mat.dark, 4));
  const blk = add(cyl(0.1, 0.1, 0.05, mat.winch, 14), dx - 0.62, dy + 1.47, dz); blk.rotation.x = Math.PI / 2;
  const hd = add(cyl(0.17, 0.17, 0.035, mat.winch, 18), -HW - 0.05, SOLE + 1.15, HA + 0.35); hd.rotation.z = Math.PI / 2;
  const hd2 = add(cyl(0.17, 0.17, 0.035, mat.winch, 18), -HW - 0.11, SOLE + 1.15, HA + 0.35); hd2.rotation.z = Math.PI / 2;
  add(box(0.14, 0.2, 0.2, mat.blue), -HW + 0.06, SOLE + 1.15, HA + 0.35);
  // sorting tray on the rail, bait barrels, fish totes, coiled warp
  const ty = sheerAtZ(-1.6) + 0.05, tx = -(beamAtZ(-1.6) - 0.3);
  add(box(0.55, 0.03, 0.95, mat.white), tx, ty, -1.6);
  for (const s of [-1, 1]) add(box(0.55, 0.1, 0.03, mat.white), tx, ty + 0.05, -1.6 + s * 0.47);
  for (const s of [-1, 1]) add(box(0.03, 0.1, 0.95, mat.white), tx + s * 0.27, ty + 0.05, -1.6);
  for (const z of [-0.25, -0.95]) {
    add(cyl(0.3, 0.33, 0.8, mat.blue, 18), 1.25, SOLE + 0.4, z + 0.55 - 0.9);
    add(cyl(0.34, 0.34, 0.05, mat.white, 18), 1.25, SOLE + 0.82, z + 0.55 - 0.9);
  }
  [mat.orange, M({ color: 0x6f7f8a, roughness: 0.6 }), mat.blue].forEach((m, i) => {
    add(rbox(0.72, 0.3, 0.46, m, 0.03), 1.2, SOLE + 0.16 + i * 0.31, -2.25 + (i % 2) * 0.03);
    add(box(0.76, 0.04, 0.5, m), 1.2, SOLE + 0.31 + i * 0.31, -2.25 + (i % 2) * 0.03);
  });
  const coil = (m, x, z, turns) => {
    for (let i = 0; i < turns; i++) {
      const c = add(mesh(new THREE.TorusGeometry(0.3 - i * 0.012, 0.03, 6, 22), m), x, SOLE + 0.04 + i * 0.055, z);
      c.rotation.x = Math.PI / 2; c.rotation.z = i * 0.7;
    }
  };
  coil(mat.orange, -1.05, -2.35, 5);
  coil(M({ color: 0x2a6fb0, roughness: 0.8 }), -0.15, -2.5, 3);
  // boat hook and gaff along the port bulwark
  add(between(V(beamAtZ(-3) - 0.2, SOLE + 0.5, -4.2), V(beamAtZ(-1) - 0.2, SOLE + 0.55, -1.6), 0.016, mat.wood, 6));
  // life ring on the bulkhead
  const lr = add(mesh(new THREE.TorusGeometry(0.26, 0.075, 8, 22), mat.orange), 0.68, SOLE + 0.72, HA - 0.07);
  for (let i = 0; i < 4; i++) { const b = add(mesh(new THREE.TorusGeometry(0.26, 0.078, 8, 4, 0.3), mat.white), 0, 0, 0, lr); b.rotation.z = i * 1.571 + 0.6; }
  // stern cleats
  for (const sx of [1, -1]) add(box(0.05, 0.05, 0.22, mat.steel), sx * 1.2, sheerAt(0) + 0.05, Z0 + 0.09);

  // slots for hauled traps, stacked aft
  const slots = [];
  for (let layer = 0; layer < 3; layer++) for (const z of [-4.9, -4.15, -3.4]) for (const x of [-1.0, 0, 1.0]) {
    slots.push(new THREE.Vector3(x, SOLE + 0.23 + layer * 0.44, z));
  }

  // ---------- the skipper, in orange oilskins ----------
  const crew = new THREE.Group();
  {
    const cap = (r, len, m) => mesh(new THREE.CapsuleGeometry(r, len, 4, 10), m);
    const bib = M({ color: 0xe0661a, roughness: 0.45 });
    for (const s of [-1, 1]) {
      add(cap(0.085, 0.62, bib), s * 0.11, 0.47, 0, crew);
      add(rbox(0.13, 0.12, 0.27, mat.rubber, 0.03), s * 0.11, 0.06, 0.04, crew);
    }
    add(cap(0.19, 0.42, mat.yellow), 0, 1.13, 0, crew);
    add(cap(0.2, 0.08, bib), 0, 0.92, 0, crew);
    for (const s of [-1, 1]) {
      const up = add(cap(0.07, 0.26, mat.yellow), s * 0.25, 1.26, 0.07, crew); up.rotation.set(-0.7, 0, s * 0.25);
      const lo = add(cap(0.06, 0.24, mat.yellow), s * 0.27, 1.1, 0.3, crew); lo.rotation.set(-1.5, 0, 0);
      add(mesh(new THREE.SphereGeometry(0.065, 8, 6), mat.blue), s * 0.27, 1.1, 0.47, crew);
    }
    add(mesh(new THREE.SphereGeometry(0.115, 14, 10), mat.skin), 0, 1.62, 0.02, crew);
    add(mesh(new THREE.SphereGeometry(0.122, 14, 8, 0, 6.3, 0, 1.75), M({ color: 0x1d2a33, roughness: 0.9 })), 0, 1.64, 0.01, crew);
    add(cap(0.06, 0.04, mat.skin), 0, 1.47, 0.01, crew);
    crew.position.set(-1.05, SOLE, -0.8);
    crew.rotation.y = -Math.PI / 2;
    g.add(crew);
  }

  // ---------- flag on the stern staff ----------
  add(between(V(1.25, sheerAt(0), Z0 + 0.12), V(1.25, sheerAt(0) + 1.25, Z0 + 0.02), 0.014, mat.steel, 6));
  const flagGeo = new THREE.PlaneGeometry(0.62, 0.36, 10, 2);
  flagGeo.translate(0.31, 0, 0);
  const flag = add(mesh(flagGeo, M({ color: 0xb5201c, roughness: 0.8, side: THREE.DoubleSide })), 1.25, sheerAt(0) + 1.05, Z0 + 0.03);
  flag.rotation.y = Math.PI / 2;
  const flagBase = flagGeo.attributes.position.array.slice();

  // ---------- lights ----------
  const HOT = (hex, k) => new THREE.Color(hex).multiplyScalar(k);
  const glow = (hex, x, y, z, size, k = 1) => {
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowTexture(), color: HOT(hex, k), blending: THREE.AdditiveBlending,
      depthWrite: false, transparent: true, fog: false,
    }));
    sp.scale.setScalar(size);
    return add(sp, x, y, z);
  };
  const dot = (hex, x, y, z, r, k) => { const m = add(mesh(new THREE.SphereGeometry(r, 10, 8), new THREE.MeshBasicMaterial({ color: HOT(hex, k) })), x, y, z); noShadow.add(m); return m; };
  // navigation lights are always on
  dot(0xffffff, 0, ROOF + 2.5, 1.78, 0.04, 2.5); const gMast = glow(0xffffff, 0, ROOF + 2.5, 1.78, 0.7, 1.0);
  add(box(0.1, 0.14, 0.2, mat.dark), 1.45, ROOF + 0.12, 2.6); dot(0xff2010, 1.5, ROOF + 0.12, 2.62, 0.045, 5); const gPort = glow(0xff2010, 1.52, ROOF + 0.12, 2.62, 0.8, 1.5);
  add(box(0.1, 0.14, 0.2, mat.dark), -1.45, ROOF + 0.12, 2.6); dot(0x20ff50, -1.5, ROOF + 0.12, 2.62, 0.045, 5); const gStar = glow(0x20ff50, -1.52, ROOF + 0.12, 2.62, 0.8, 1.5);
  // work floods under the roof overhang, searchlight on the roof
  const floods = [], cones = [];
  const coneMat = new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Color(1.0, 0.72, 0.42) }, uPower: { value: 0 } },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      varying vec3 vN; varying vec3 vV; varying float vT;
      void main() {
        vT = uv.y;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vN = normalize(normalMatrix * normal);
        vV = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor; uniform float uPower;
      varying vec3 vN; varying vec3 vV; varying float vT;
      void main() {
        // brightest where we look through the middle of the cone, fading along its length
        float rim = pow(abs(dot(normalize(vN), normalize(vV))), 2.2);
        gl_FragColor = vec4(uColor * uPower * rim * vT * vT, 1.0);
      }`,
  });
  const lightCone = (len, rad, x, y, z, rx, ry) => {
    const cg = new THREE.ConeGeometry(rad, len, 20, 1, true);
    cg.translate(0, -len / 2, 0);
    const c = add(mesh(cg, coneMat), x, y, z);
    c.rotation.set(rx, ry, 0); noShadow.add(c); cones.push(c);
    return c;
  };
  const lampLocal = [];
  for (const sx of [1, -1]) {
    const lx = sx * 0.9, ly = ROOF - 0.06, lz = -1.15;
    add(box(0.2, 0.08, 0.14, mat.dark), lx, ly, lz);
    const lens = add(box(0.16, 0.02, 0.1, mat.lens.clone()), lx, ly - 0.045, lz); noShadow.add(lens);
    const sp = new THREE.SpotLight(0xffd0a0, 0, 16, 1.0, 0.7, 1.4);
    sp.position.set(lx, ly - 0.05, lz);
    sp.target.position.set(lx * 0.6, SOLE, lz - 2.4);
    g.add(sp, sp.target);
    floods.push({ light: sp, lens, glow: glow(0xffc890, lx, ly - 0.08, lz, 1.6, 2.5) });
    lightCone(3.2, 1.9, lx, ly - 0.05, lz, 0.42, 0);
    lampLocal.push(new THREE.Vector3(lx, ly, lz));
  }
  lampLocal.push(new THREE.Vector3(0, SOLE + 1.5, HA));
  const cabinLight = new THREE.PointLight(0xffb878, 0, 7, 1.6);
  cabinLight.position.set(0, ROOF - 0.25, 1.7);
  g.add(cabinLight);
  const sh = add(cyl(0.13, 0.13, 0.22, mat.steel, 14), 0, ROOF + 0.3, 3.2); sh.rotation.x = Math.PI / 2;
  add(between(V(0, ROOF + 0.1, 3.2), V(0, ROOF + 0.2, 3.2), 0.03, mat.steel, 6));
  const searchLens = add(cyl(0.11, 0.11, 0.02, mat.lens.clone(), 14), 0, ROOF + 0.3, 3.32); searchLens.rotation.x = Math.PI / 2; noShadow.add(searchLens);
  const search = new THREE.SpotLight(0xfff0d8, 0, 110, 0.2, 0.5, 1.1);
  search.position.set(0, ROOF + 0.3, 3.3);
  search.target.position.set(0, -1, 40);
  g.add(search, search.target);
  const searchGlow = glow(0xfff0d8, 0, ROOF + 0.3, 3.36, 1.1, 2);
  const searchCone = lightCone(24, 4.2, 0, ROOF + 0.3, 3.3, -Math.PI / 2 + 0.09, 0);
  // seen end-on from the helm camera, so it needs far less power than the floods
  const searchMat = coneMat.clone();
  searchCone.material = searchMat;

  // shadows on everything solid
  g.traverse((o) => {
    if (o.isMesh && !noShadow.has(o)) { o.castShadow = true; o.receiveShadow = true; }
  });

  const warm = new THREE.Color(1.0, 0.62, 0.3);
  return {
    scanner, crew, slots, lampLocal, sole: SOLE,
    setLamps(level, rain) {
      const on = THREE.MathUtils.smoothstep(level, 0.15, 0.6);
      const night = THREE.MathUtils.smoothstep(level, 0.6, 1.0);
      for (const f of floods) {
        f.light.intensity = on * (6 - 2.5 * night);
        f.lens.material.color.copy(warm).multiplyScalar(on * 9);
        f.glow.material.opacity = on;
      }
      cabinLight.intensity = on * 2.5;
      for (const p of ports) p.material.color.copy(warm).multiplyScalar(on * 3);
      search.intensity = night * 900;
      searchLens.material.color.setRGB(1, 0.95, 0.85).multiplyScalar(night * 14);
      searchGlow.material.opacity = night;
      searchCone.visible = night > 0.01;
      coneMat.uniforms.uPower.value = on * (0.03 + 0.09 * rain);
      searchMat.uniforms.uPower.value = night * (0.006 + 0.02 * rain);
      for (const c of cones) if (c !== searchCone) c.visible = on > 0.01;
      const dim = 0.06 + 0.94 * level * level;
      gMast.material.opacity = dim; gPort.material.opacity = dim; gStar.material.opacity = dim;
      mat.glass.opacity = 0.42 - 0.2 * on;
      // rain leaves every painted surface slick
      for (const [m, base] of wetBase) m.roughness = base * (1 - 0.55 * rain);
      mat.hull.roughness = 1 - 0.4 * rain;
      // and a film of water on the deck and the house
      mat.deck.clearcoat = 0.85 * rain;
      mat.paint.clearcoat = 0.3 + 0.6 * rain;
      mat.wood.clearcoat = 0.25 + 0.6 * rain;
    },
    animate(time, speed, rudder) {
      scanner.rotation.y = time * 4;
      crew.rotation.y = -Math.PI / 2 + rudder * 0.25;
      crew.position.y = SOLE + Math.sin(time * 2.1) * 0.012;
      wheel.rotation.z = -rudder * 2.2;
      // flag streams aft, harder the faster we go
      const p = flag.geometry.attributes.position, a = 0.03 + Math.min(0.09, Math.abs(speed) * 0.004);
      for (let i = 0; i < p.count; i++) {
        const x = flagBase[i * 3];
        p.setZ(i, Math.sin(x * 9 - time * (7 + Math.abs(speed) * 0.5)) * a * (x / 0.62));
      }
      p.needsUpdate = true;
      flag.geometry.computeVertexNormals();
    },
  };
}
