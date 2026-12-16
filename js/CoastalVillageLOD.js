import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { PLACES } from './geo.js';
import { seeded } from './waves.js';
import { paintTexture, glowTexture, wireTexture } from './textures.js';

// The village of Percé: houses and fish sheds in the building traditions of the
// Gaspé coast, the wharf, and the church. Every house type is one instanced
// mesh up close (eaves, gallery, chimney, window casings) and another, far
// simpler one beyond a few hundred metres; the two cross-fade with a dither.
// Siding, shingles, tin roofs and lit windows are drawn by the shader, so a
// whole house costs no textures and its type costs two draw calls.

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const WALL = 0, ROOF = 1, TRIM = 2, GLASS = 3, STONE = 4, DOOR = 5, WOOD = 6, TRAP = 7;

// ---- a small mesh builder: flat faces, each tagged with the part it belongs to ----------
class Builder {
  constructor() { this.p = []; this.n = []; this.part = []; this.m = null; }

  // Run fn with every point turned a quarter turn about the vertical (ridge along z).
  turned(fn) { this.m = true; fn(); this.m = null; }

  // A flat convex face. out: a direction the face has to look toward, which
  // settles its winding whatever order the corners come in.
  poly(pts, part, out) {
    if (this.m) { pts = pts.map(([x, y, z]) => [z, y, -x]); out = [out[2], out[1], -out[0]]; }
    const [a, b, c] = pts;
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    if (nx * out[0] + ny * out[1] + nz * out[2] < 0) { pts = pts.slice().reverse(); nx = -nx; ny = -ny; nz = -nz; }
    for (let i = 1; i < pts.length - 1; i++) {
      for (const q of [pts[0], pts[i], pts[i + 1]]) { this.p.push(q[0], q[1], q[2]); this.n.push(nx, ny, nz); this.part.push(part); }
    }
  }

  // skip: faces to leave out, e.g. 'y-' for the underside.
  box(x0, y0, z0, x1, y1, z1, part, skip = '') {
    const f = (name, pts, out) => { if (!skip.includes(name)) this.poly(pts, part, out); };
    f('x-', [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]], [-1, 0, 0]);
    f('x+', [[x1, y0, z0], [x1, y0, z1], [x1, y1, z1], [x1, y1, z0]], [1, 0, 0]);
    f('y-', [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], [0, -1, 0]);
    f('y+', [[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]], [0, 1, 0]);
    f('z-', [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0]], [0, 0, -1]);
    f('z+', [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], [0, 0, 1]);
  }

  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('aPart', new THREE.Float32BufferAttribute(this.part, 1));
    return g;
  }
}

// A wall seen as a flat sheet: u runs along it, y up, off pushes out of it.
const FACES = { 'z+': [[0, 0, 1], [1, 0, 0]], 'z-': [[0, 0, -1], [-1, 0, 0]], 'x+': [[1, 0, 0], [0, 0, -1]], 'x-': [[-1, 0, 0], [0, 0, 1]] };
function wall(face, c) {
  const [o, r] = FACES[face];
  const P = (u, y, off = 0) => [r[0] * u + o[0] * (c + off), y, r[2] * u + o[2] * (c + off)];
  return { P, o, r, back: [-o[0], 0, -o[2]], right: r, left: [-r[0], 0, -r[2]] };
}

// A bar standing proud of a wall: its face and four edges.
function bar(b, W, u0, y0, u1, y1, depth, part) {
  const { P, o, right, left } = W;
  b.poly([P(u0, y0, depth), P(u1, y0, depth), P(u1, y1, depth), P(u0, y1, depth)], part, o);
  b.poly([P(u0, y0), P(u0, y0, depth), P(u0, y1, depth), P(u0, y1)], part, left);
  b.poly([P(u1, y0), P(u1, y0, depth), P(u1, y1, depth), P(u1, y1)], part, right);
  b.poly([P(u0, y1), P(u1, y1), P(u1, y1, depth), P(u0, y1, depth)], part, [0, 1, 0]);
  b.poly([P(u0, y0), P(u1, y0), P(u1, y0, depth), P(u0, y0, depth)], part, [0, -1, 0]);
}

// A sash window: the glass sits on the wall and the casing stands proud of it,
// so the pane reads as set back in its frame.
function windowAt(b, W, u, y, w, h, muntins = true) {
  const { P, o } = W, u0 = u - w / 2, u1 = u + w / 2;
  b.poly([P(u0, y, 0.015), P(u1, y, 0.015), P(u1, y + h, 0.015), P(u0, y + h, 0.015)], GLASS, o);
  bar(b, W, u0 - 0.1, y, u0, y + h, 0.07, TRIM);
  bar(b, W, u1, y, u1 + 0.1, y + h, 0.07, TRIM);
  bar(b, W, u0 - 0.15, y + h, u1 + 0.15, y + h + 0.13, 0.085, TRIM);
  bar(b, W, u0 - 0.15, y - 0.08, u1 + 0.15, y, 0.12, TRIM);
  if (muntins) {
    b.poly([P(u0, y + h * 0.5 - 0.025, 0.04), P(u1, y + h * 0.5 - 0.025, 0.04), P(u1, y + h * 0.5 + 0.025, 0.04), P(u0, y + h * 0.5 + 0.025, 0.04)], TRIM, o);
    b.poly([P(u - 0.02, y, 0.04), P(u + 0.02, y, 0.04), P(u + 0.02, y + h, 0.04), P(u - 0.02, y + h, 0.04)], TRIM, o);
  }
}

function doorAt(b, W, u, y, w, h, part = DOOR) {
  const { P, o } = W, u0 = u - w / 2, u1 = u + w / 2;
  b.poly([P(u0, y, 0.03), P(u1, y, 0.03), P(u1, y + h, 0.03), P(u0, y + h, 0.03)], part, o);
  bar(b, W, u0 - 0.1, y, u0, y + h, 0.07, TRIM);
  bar(b, W, u1, y, u1 + 0.1, y + h, 0.07, TRIM);
  bar(b, W, u0 - 0.14, y + h, u1 + 0.14, y + h + 0.12, 0.085, TRIM);
}

// Four walls with a gable at each end; the ridge runs along x.
function gableWalls(b, w, d, wallH, rise, y0 = 0) {
  const X = w / 2, Z = d / 2, top = wallH + rise;
  b.poly([[-X, y0, Z], [X, y0, Z], [X, wallH, Z], [-X, wallH, Z]], WALL, [0, 0, 1]);
  b.poly([[-X, y0, -Z], [X, y0, -Z], [X, wallH, -Z], [-X, wallH, -Z]], WALL, [0, 0, -1]);
  for (const s of [-1, 1]) {
    b.poly([[s * X, y0, -Z], [s * X, y0, Z], [s * X, wallH, Z], [s * X, top, 0], [s * X, wallH, -Z]], WALL, [s, 0, 0]);
  }
}

// The roof over gableWalls. bell: the eave kicks outward in a curve, the mark
// of the old Québec house (toit à larmier).
function roofLine(d, wallH, rise, eave, bell) {
  const Z = d / 2, sl = rise / Z, lift = 0.06;
  if (!bell) return [[0, wallH + rise + lift], [Z + eave, wallH - eave * sl + lift]];
  const k = wallH + 0.3 * sl + lift;
  return [[0, wallH + rise + lift], [Z - 0.3, k], [Z + eave * 0.45, k - (0.3 + eave * 0.45) * sl * 0.5],
    [Z + eave, k - (0.3 + eave * 0.45) * sl * 0.5 - eave * 0.55 * sl * 0.22]];
}
function gableRoof(b, w, d, wallH, rise, { eave = 0.45, rake = 0.35, bell = false, detail = true } = {}) {
  const line = roofLine(d, wallH, rise, eave, bell), X = w / 2 + rake, t = 0.16;
  for (const s of [-1, 1]) {
    for (let i = 0; i < line.length - 1; i++) {
      const [z0, y0] = line[i], [z1, y1] = line[i + 1];
      b.poly([[-X, y0, s * z0], [X, y0, s * z0], [X, y1, s * z1], [-X, y1, s * z1]], ROOF, [0, 1, s * 0.3]);
      if (!detail) continue;
      b.poly([[-X, y0 - t, s * z0], [X, y0 - t, s * z0], [X, y1 - t, s * z1], [-X, y1 - t, s * z1]], TRIM, [0, -1, -s * 0.3]);
      for (const e of [-1, 1]) {
        b.poly([[e * X, y0, s * z0], [e * X, y1, s * z1], [e * X, y1 - t, s * z1], [e * X, y0 - t, s * z0]], TRIM, [e, 0, 0]);
      }
    }
    if (detail) {
      const [z, y] = line[line.length - 1];
      b.poly([[-X, y, s * z], [X, y, s * z], [X, y - t, s * z], [-X, y - t, s * z]], TRIM, [0, 0, s]);
    }
  }
  return line;
}

function chimney(b, x, z, y0, y1, r = 0.34) {
  b.box(x - r, y0, z - r, x + r, y1, z + r, STONE, 'y-');
  b.box(x - r - 0.06, y1, z - r - 0.06, x + r + 0.06, y1 + 0.12, z + r + 0.06, STONE);
}

function foundation(b, w, d, part = STONE) {
  b.box(-w / 2 - 0.04, -2.3, -d / 2 - 0.04, w / 2 + 0.04, 0.3, d / 2 + 0.04, part, 'y-y+');
}

function cornerBoards(b, w, d, wallH) {
  const span = (a, c) => [Math.min(a, c), Math.max(a, c)];
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const x = sx * w / 2, z = sz * d / 2;
    const [xa, xb] = span(x - sx * 0.12, x + sx * 0.025), [za, zb] = span(z, z + sz * 0.025);
    b.box(xa, 0.3, za, xb, wallH, zb, TRIM, 'y-y+');
    const [xc, xd] = span(x, x + sx * 0.025), [zc, zd] = span(z - sz * 0.12, z + sz * 0.025);
    b.box(xc, 0.3, zc, xd, wallH, zd, TRIM, 'y-y+');
  }
}

// A gallery along the front: deck, posts, rail and steps.
function gallery(b, x0, x1, z0, depth, deckY, postTop, posts, { rail = true, steps = 0 } = {}) {
  const z1 = z0 + depth;
  b.box(x0, deckY - 0.14, z0, x1, deckY, z1, WOOD, 'z-');
  b.box(x0 + 0.05, 0, z1 - 0.1, x1 - 0.05, deckY - 0.14, z1 - 0.04, TRIM, 'y-y+z-');
  for (const x of posts) b.box(x - 0.07, deckY, z1 - 0.2, x + 0.07, postTop, z1 - 0.06, TRIM, 'y-y+');
  if (rail) {
    for (let i = 0; i < posts.length - 1; i++) {
      const a = posts[i] + 0.07, c = posts[i + 1] - 0.07;
      if (steps > a && steps < c) continue;   // the gap where the steps come up
      b.box(a, deckY + 0.82, z1 - 0.16, c, deckY + 0.9, z1 - 0.1, TRIM);
      b.box(a, deckY + 0.14, z1 - 0.15, c, deckY + 0.2, z1 - 0.11, TRIM);
      for (let x = a + 0.16; x < c - 0.05; x += 0.32) b.poly([[x - 0.02, deckY + 0.2, z1 - 0.1], [x + 0.02, deckY + 0.2, z1 - 0.1], [x + 0.02, deckY + 0.82, z1 - 0.1], [x - 0.02, deckY + 0.82, z1 - 0.1]], TRIM, [0, 0, 1]);
    }
  }
  if (steps !== 0 || !rail) {
    const sx = steps || (x0 + x1) / 2;
    b.box(sx - 0.7, 0, z1, sx + 0.7, deckY * 0.66, z1 + 0.3, WOOD, 'y-z-');
    b.box(sx - 0.7, 0, z1 + 0.3, sx + 0.7, deckY * 0.33, z1 + 0.6, WOOD, 'y-z-');
  }
}

// A lean-to roof: one slope from y1 at the wall (z0) down to y0 at z1.
function shedRoof(b, x0, x1, z0, z1, yWall, yEave, detail = true) {
  const s = Math.sign(z1 - z0), t = 0.12;
  b.poly([[x0, yWall, z0], [x1, yWall, z0], [x1, yEave, z1], [x0, yEave, z1]], ROOF, [0, 1, s * 0.2]);
  if (!detail) return;
  b.poly([[x0, yWall - t, z0], [x1, yWall - t, z0], [x1, yEave - t, z1], [x0, yEave - t, z1]], TRIM, [0, -1, 0]);
  b.poly([[x0, yEave, z1], [x1, yEave, z1], [x1, yEave - t, z1], [x0, yEave - t, z1]], TRIM, [0, 0, s]);
  for (const x of [x0, x1]) b.poly([[x, yWall, z0], [x, yEave, z1], [x, yEave - t, z1], [x, yWall - t, z0]], TRIM, [x === x0 ? -1 : 1, 0, 0]);
}

// A dormer window standing on the front slope of a roof.
function dormer(b, x, d, wallH, rise, detail) {
  const Z = d / 2, sl = rise / Z, yR = (z) => wallH + rise * (1 - z / Z) + 0.06;
  const zf = Z * 0.66, base = yR(zf), hw = 0.62, hD = 1.2, top = base + hD, ridge = top + 0.5;
  const zb = Z * (1 - (top - wallH - 0.06) / rise), zr = Z * (1 - (ridge - wallH - 0.06) / rise);
  b.poly([[x - hw, base, zf], [x + hw, base, zf], [x + hw, top, zf], [x, ridge, zf], [x - hw, top, zf]], WALL, [0, 0, 1]);
  for (const s of [-1, 1]) {
    b.poly([[x + s * hw, base, zf], [x + s * hw, top, zf], [x + s * hw, top, zb]], WALL, [s, 0, 0]);
    b.poly([[x + s * (hw + 0.14), top - 0.14, zf + 0.16], [x, ridge + 0.02, zf + 0.16], [x, ridge + 0.02, zr], [x + s * (hw + 0.14), top - 0.14, zb]], ROOF, [s, 1, 0]);
  }
  if (detail) windowAt(b, wall('z+', zf), x, base + 0.22, 0.72, 0.9);
  else b.poly([[x - 0.36, base + 0.22, zf + 0.015], [x + 0.36, base + 0.22, zf + 0.015], [x + 0.36, base + 1.12, zf + 0.015], [x - 0.36, base + 1.12, zf + 0.015]], GLASS, [0, 0, 1]);
  return sl;
}

// ---- the house types ----------------------------------------------------------------------
// Each returns the geometry for one level of detail. Object space: x along the
// front, y up, +z out of the front door (toward the sea once placed). wallH is
// handed to the shader so far houses know where to paint their windows.

// The old Québec house: a storey and a half, bell-cast eaves sheltering a
// gallery that runs the whole front, dormers in the roof.
function larmier(detail) {
  const b = new Builder(), w = 9.6, d = 7.2, wallH = 2.95, rise = 3.5, deck = 0.45;
  gableWalls(b, w, d, wallH, rise);
  const line = gableRoof(b, w, d, wallH, rise, { eave: 1.9, rake: 0.32, bell: true, detail });
  chimney(b, 1.3, 0, wallH + rise - 0.6, wallH + rise + 0.95);
  for (const x of [-2.5, 2.5]) dormer(b, x, d, wallH, rise, detail);
  if (detail) {
    foundation(b, w, d);
    cornerBoards(b, w, d, wallH);
    const F = wall('z+', d / 2), B = wall('z-', d / 2);
    doorAt(b, F, 0, deck, 0.95, 2.05);
    for (const u of [-3.1, 3.1]) windowAt(b, F, u, deck + 0.6, 1.0, 1.45);
    for (const u of [-3.0, 0, 3.0]) windowAt(b, B, u, deck + 0.6, 0.95, 1.4);
    for (const f of ['x+', 'x-']) {
      const S = wall(f, w / 2);
      for (const u of [-1.8, 1.8]) windowAt(b, S, u, deck + 0.6, 0.95, 1.4);
      windowAt(b, S, 0, wallH + 0.75, 0.8, 1.1);
    }
    const eaveY = line[line.length - 1][1] - 0.16;
    gallery(b, -w / 2, w / 2, d / 2, 1.75, deck, eaveY, [-4.65, -1.6, 1.6, 4.65], { steps: 0.001 });
  }
  return { geometry: b.geometry(), wallH, lights: [[0, 1.8, d / 2 + 0.3], [-3.1, 1.7, d / 2 + 0.3], [2.5, 4.6, 1.6]] };
}

// Gable to the sea, two full storeys: the plain village house.
function pignon(detail) {
  const b = new Builder(), w = 6.4, d = 9.0, wallH = 5.3, rise = 2.5, deck = 0.45;
  b.turned(() => {
    gableWalls(b, d, w, wallH, rise);
    gableRoof(b, d, w, wallH, rise, { eave: 0.42, rake: 0.38, detail });
    chimney(b, 2.6, 0, wallH + rise - 0.6, wallH + rise + 0.9);
  });
  if (detail) {
    foundation(b, w, d);
    cornerBoards(b, w, d, wallH);
    const F = wall('z+', d / 2), B = wall('z-', d / 2);
    doorAt(b, F, -1.45, deck, 0.92, 2.05);
    windowAt(b, F, 1.35, deck + 0.6, 1.0, 1.45);
    for (const u of [-1.45, 1.35]) windowAt(b, F, u, 3.25, 0.95, 1.4);
    windowAt(b, F, 0, wallH + 0.35, 0.7, 0.9);
    for (const u of [-1.4, 1.4]) { windowAt(b, B, u, deck + 0.6, 0.9, 1.4); windowAt(b, B, u, 3.25, 0.9, 1.4); }
    for (const f of ['x+', 'x-']) {
      const S = wall(f, w / 2);
      for (const u of [-2.7, 0, 2.7]) { windowAt(b, S, u, deck + 0.6, 0.9, 1.4); if (u) windowAt(b, S, u, 3.25, 0.9, 1.4); }
    }
    // a stoop with its own little roof over the door
    gallery(b, -2.6, -0.3, d / 2, 1.3, deck, 2.62, [-2.5, -0.4], { rail: false });
    shedRoof(b, -2.75, -0.15, d / 2, d / 2 + 1.5, 2.95, 2.62);
  }
  return { geometry: b.geometry(), wallH, lights: [[1.35, 1.8, d / 2 + 0.3], [-1.45, 4.0, d / 2 + 0.3]] };
}

// A low fisherman's cottage with a kitchen lean-to behind.
function cottage(detail) {
  const b = new Builder(), w = 11.4, d = 6.0, wallH = 2.6, rise = 2.1, deck = 0.3;
  gableWalls(b, w, d, wallH, rise);
  gableRoof(b, w, d, wallH, rise, { eave: 0.5, rake: 0.36, detail });
  chimney(b, 4.1, 0, wallH + rise - 0.5, wallH + rise + 0.85);
  // lean-to
  const x0 = -2.2, x1 = 4.2, zb = -d / 2 - 2.6;
  b.poly([[x0, 0, zb], [x1, 0, zb], [x1, 1.9, zb], [x0, 1.9, zb]], WALL, [0, 0, -1]);
  for (const x of [x0, x1]) b.poly([[x, 0, zb], [x, 1.9, zb], [x, 2.5, -d / 2], [x, 0, -d / 2]], WALL, [x === x0 ? -1 : 1, 0, 0]);
  shedRoof(b, x0 - 0.25, x1 + 0.25, -d / 2, zb - 0.35, 2.62, 1.88, detail);
  if (detail) {
    foundation(b, w, d);
    b.box(x0 - 0.04, -2.3, zb - 0.04, x1 + 0.04, 0.3, -d / 2, STONE, 'y-y+z+');
    cornerBoards(b, w, d, wallH);
    const F = wall('z+', d / 2), B = wall('z-', -zb);
    doorAt(b, F, -1.5, deck, 0.92, 2.0);
    for (const u of [-4.2, 1.3, 4.0]) windowAt(b, F, u, deck + 0.75, 0.95, 1.25);
    windowAt(b, B, -1.0, 0.8, 0.8, 0.9);
    for (const f of ['x+', 'x-']) { const S = wall(f, w / 2); windowAt(b, S, 0, deck + 0.75, 0.9, 1.25); windowAt(b, S, 0, wallH + 0.35, 0.6, 0.75, false); }
    gallery(b, -2.5, -0.5, d / 2, 1.1, deck, deck, [], { rail: false });
  }
  return { geometry: b.geometry(), wallH, lights: [[1.3, 1.6, d / 2 + 0.3], [-4.2, 1.6, d / 2 + 0.3]] };
}

// A fish shed: gable to the water, a wide sliding door, traps stacked outside.
function hangar(detail, { onPiles = true } = {}) {
  const b = new Builder(), w = 7.2, d = 10.4, wallH = 3.3, rise = 2.1;
  b.turned(() => {
    gableWalls(b, d, w, wallH, rise);
    gableRoof(b, d, w, wallH, rise, { eave: 0.3, rake: 0.3, detail });
  });
  if (detail) {
    if (onPiles) {
      for (const x of [-w / 2 + 0.2, 0, w / 2 - 0.2]) for (const z of [-d / 2 + 0.2, -d / 6, d / 6, d / 2 - 0.2]) b.box(x - 0.15, -2.3, z - 0.15, x + 0.15, 0.05, z + 0.15, WOOD, 'y-y+');
      b.box(-w / 2 - 0.05, 0.05, -d / 2 - 0.05, w / 2 + 0.05, 0.3, d / 2 + 0.05, WOOD, 'y-y+');
    }
    cornerBoards(b, w, d, wallH);
    const F = wall('z+', d / 2);
    doorAt(b, F, 0, 0.3, 3.0, 2.75);
    b.box(-1.9, 3.1, d / 2 + 0.07, 3.3, 3.2, d / 2 + 0.13, TRIM);            // the door's track
    doorAt(b, F, 0, wallH + 0.25, 0.95, 1.0);                                 // loft hatch
    for (const f of ['x+', 'x-']) { const S = wall(f, w / 2); for (const u of [-2.8, 2.6]) windowAt(b, S, u, 1.5, 0.8, 0.8, false); }
    b.box(-1.7, 0, d / 2, 1.7, 0.3, d / 2 + 1.6, WOOD, 'y-z-');               // loading ramp
    // lobster traps stacked along the wall
    for (let i = 0; i < 4; i++) for (let j = 0; j < 3 - (i % 2); j++) {
      const z = -3.6 + i * 1.02;
      b.box(w / 2 + 0.25, 0.02 + j * 0.44, z, w / 2 + 0.87, 0.44 + j * 0.44, z + 0.95, TRAP, 'y-');
    }
  }
  return { geometry: b.geometry(), wallH, lights: [[0, 3.6, d / 2 + 0.4]] };
}

// Two storeys in an L, a wing stepping forward and a porch in the corner.
function equerre(detail) {
  const b = new Builder(), w = 8.4, d = 6.6, wallH = 5.0, rise = 2.3, deck = 0.45;
  const wx0 = -w / 2, wx1 = -0.4, wLen = 3.4, wW = wx1 - wx0, wRise = rise * (wW / d), wc = (wx0 + wx1) / 2;
  gableWalls(b, w, d, wallH, rise);
  gableRoof(b, w, d, wallH, rise, { eave: 0.45, rake: 0.36, detail });
  chimney(b, 2.4, 0, wallH + rise - 0.6, wallH + rise + 0.9);
  // the wing: its ridge runs back into the main roof
  const zf = d / 2 + wLen;
  b.poly([[wx0, 0, zf], [wx1, 0, zf], [wx1, wallH, zf], [wc, wallH + wRise, zf], [wx0, wallH, zf]], WALL, [0, 0, 1]);
  b.poly([[wx0, 0, d / 2], [wx0, 0, zf], [wx0, wallH, zf], [wx0, wallH, d / 2]], WALL, [-1, 0, 0]);
  b.poly([[wx1, 0, d / 2], [wx1, 0, zf], [wx1, wallH, zf], [wx1, wallH, d / 2]], WALL, [1, 0, 0]);
  const sl = wRise / (wW / 2), e = 0.4, ry = wallH + wRise + 0.06, t = 0.16;
  for (const s of [-1, 1]) {
    const xe = wc + s * (wW / 2 + e), ye = wallH - e * sl + 0.06;
    b.poly([[wc, ry, zf + 0.36], [wc, ry, 0], [xe, ye, 0], [xe, ye, zf + 0.36]], ROOF, [s, 1, 0]);
    if (detail) {
      b.poly([[wc, ry, zf + 0.36], [xe, ye, zf + 0.36], [xe, ye - t, zf + 0.36], [wc, ry - t, zf + 0.36]], TRIM, [0, 0, 1]);
      b.poly([[xe, ye, d / 2], [xe, ye, zf + 0.36], [xe, ye - t, zf + 0.36], [xe, ye - t, d / 2]], TRIM, [s, 0, 0]);
      b.poly([[wc, ry - t, zf + 0.36], [wc, ry - t, d / 2], [xe, ye - t, d / 2], [xe, ye - t, zf + 0.36]], TRIM, [0, -1, 0]);
    }
  }
  if (detail) {
    foundation(b, w, d);
    b.box(wx0 - 0.04, -2.3, d / 2, wx1 + 0.04, 0.3, zf + 0.04, STONE, 'y-y+z-');
    cornerBoards(b, w, d, wallH);
    const F = wall('z+', d / 2), W = wall('z+', zf), B = wall('z-', d / 2);
    doorAt(b, F, 1.0, deck, 0.92, 2.05);
    windowAt(b, F, 3.0, deck + 0.6, 0.95, 1.45);
    for (const u of [1.0, 3.0]) windowAt(b, F, u, 3.15, 0.95, 1.4);
    windowAt(b, W, wc, deck + 0.6, 1.3, 1.45);
    windowAt(b, W, wc, 3.15, 1.0, 1.4);
    windowAt(b, W, wc, wallH + 0.1, 0.6, 0.7, false);
    for (const u of [-2.6, 0, 2.6]) { windowAt(b, B, u, deck + 0.6, 0.9, 1.4); windowAt(b, B, u, 3.15, 0.9, 1.4); }
    for (const f of ['x+', 'x-']) { const S = wall(f, w / 2); for (const y of [deck + 0.6, 3.15]) windowAt(b, S, 0.9 * (f === 'x+' ? 1 : -1), y, 0.9, 1.4); }
    gallery(b, wx1, w / 2, d / 2, 1.8, deck, 2.62, [wx1 + 0.15, 1.9, w / 2 - 0.1], { steps: 1.0 });
    shedRoof(b, wx1, w / 2 + 0.2, d / 2, d / 2 + 2.0, 3.0, 2.62);
  }
  return { geometry: b.geometry(), wallH, lights: [[3.0, 1.8, d / 2 + 0.3], [wc, 4.0, zf + 0.3], [1.0, 3.9, d / 2 + 0.3]] };
}

// Église Saint-Michel: a stone nave, a tower at the door and a tall spire.
function church() {
  const b = new Builder(), w = 15, d = 34, wallH = 10.5, rise = 6.5, tw = 3.8, tz = d / 2 + 1.2, tH = 24;
  b.turned(() => {
    gableWalls(b, d, w, wallH, rise);
    gableRoof(b, d, w, wallH, rise, { eave: 0.5, rake: 0.5 });
  });
  foundation(b, w, d);
  for (const f of ['x+', 'x-']) {
    const S = wall(f, w / 2);
    for (let u = -13; u <= 13; u += 5.2) {
      windowAt(b, S, u, 3.2, 1.5, 5.0);
      bar(b, S, u - 2.75, 0.3, u - 2.45, wallH - 0.4, 0.45, WALL);   // buttresses between the windows
    }
  }
  // tower, belfry and spire
  b.box(-tw, -2.3, tz - tw, tw, tH, tz + tw, WALL, 'y-');
  b.box(-tw - 0.25, tH, tz - tw - 0.25, tw + 0.25, tH + 0.5, tz + tw + 0.25, TRIM);
  const F = wall('z+', tz + tw);
  doorAt(b, F, 0, 0.4, 2.4, 4.2);
  windowAt(b, F, 0, 7.5, 1.6, 4.2);
  // louvred belfry openings on all four faces
  for (const [S, u] of [[wall('z+', tz + tw), 0], [wall('z-', tw - tz), 0], [wall('x+', tw), -tz], [wall('x-', tw), tz]]) {
    for (let k = 0; k < 6; k++) bar(b, S, u - 0.9, 18 + k * 0.55, u + 0.9, 18.3 + k * 0.55, 0.16, WOOD);
  }
  const sy = tH + 0.5, sr = tw + 0.1, sh = 19;
  for (let k = 0; k < 8; k++) {
    const a0 = (k / 8) * Math.PI * 2 + Math.PI / 8, a1 = ((k + 1) / 8) * Math.PI * 2 + Math.PI / 8, am = (a0 + a1) / 2;
    const R = sr / Math.cos(Math.PI / 8);
    b.poly([[Math.cos(a0) * R, sy, tz + Math.sin(a0) * R], [Math.cos(a1) * R, sy, tz + Math.sin(a1) * R], [0, sy + sh, tz]], ROOF, [Math.cos(am), 0.3, Math.sin(am)]);
  }
  b.box(-0.09, sy + sh - 0.3, tz - 0.09, 0.09, sy + sh + 2.2, tz + 0.09, TRIM);
  b.box(-0.7, sy + sh + 1.2, tz - 0.09, 0.7, sy + sh + 1.4, tz + 0.09, TRIM);
  return { geometry: b.geometry(), wallH, lights: [[0, 9.5, tz + tw + 1], [0, 20, tz]] };
}

export const ARCHETYPES = { larmier, pignon, cottage, hangar, equerre };

// ---- the shared material ------------------------------------------------------------------
const HEAD = /* glsl */ `
varying float vPart;
varying vec3 vWall, vRoof, vTrim, vDoor, vObj, vObjN, vAxisX;
varying vec4 vMisc;
varying float vLodDist;
`;

const FRAG_HEAD = /* glsl */ `
${HEAD}
uniform vec2 uLod;
uniform float uLamps;
float hHash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float hNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hHash(i), hHash(i + vec2(1.0, 0.0)), f.x), mix(hHash(i + vec2(0.0, 1.0)), hHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float hIgn(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
`;

const FRAG_SURFACE = /* glsl */ `
{
  // cross-fade between the detailed and the simple house
  float lodT = smoothstep(uLod.x, uLod.y, vLodDist), lodN = hIgn(gl_FragCoord.xy);
  #ifdef FAR_LOD
    if (lodN >= lodT) discard;
  #else
    if (lodN < lodT) discard;
  #endif
}
int hPart = int(vPart + 0.5);
float hSeed = vMisc.x;
bool hAlongZ = abs(vObjN.x) > abs(vObjN.z);
float hu = hAlongZ ? vObj.z : vObj.x;         // metres along the wall
float hy = vObj.y;
// siding and shingle patterns fade out before they are too fine to draw
float hFine = 1.0 - smoothstep(0.035, 0.09, fwidth(hy) + fwidth(hu));
vec3 hBase = vWall;
float hRough = 0.86, hMetal = 0.0;
vec3 hEmis = vec3(0.0);
vec2 hBump = vec2(0.0);                         // x: along the wall, y: up
float hGlass = 0.0;
vec2 hPane = vec2(0.0);
if (hPart == ${WALL}) {
  float style = vMisc.y;
  if (style < 0.5) {            // clapboard
    float f = fract(hy / 0.125);
    hBase *= 1.0 - 0.22 * hFine * (1.0 - smoothstep(0.0, 0.24, f));
    hBump.y = hFine * (f < 0.16 ? -0.55 : 0.1);
  } else if (style < 1.5) {     // cedar shingles
    float row = floor(hy / 0.17), f = fract(hy / 0.17);
    float c = hu / 0.15 + 0.5 * mod(row, 2.0);
    hBase *= 1.0 - hFine * (0.22 * (1.0 - smoothstep(0.0, 0.2, f)) + 0.14 * (1.0 - smoothstep(0.0, 0.09, fract(c))));
    hBase *= 1.0 + hFine * 0.2 * (hHash(vec2(floor(c), row) + hSeed) - 0.5);
    hBump.y = hFine * (f < 0.16 ? -0.45 : 0.08);
    hRough = 0.95;
  } else if (style < 2.5) {     // board and batten
    float g = abs(fract(hu / 0.34) - 0.5);
    hBase *= 1.0 - 0.2 * hFine * (smoothstep(0.36, 0.4, g) - smoothstep(0.44, 0.48, g));
    hBump.x = hFine * 0.5 * (smoothstep(0.36, 0.4, g) - smoothstep(0.44, 0.48, g)) * sign(fract(hu / 0.34) - 0.5);
    hRough = 0.93;
  } else {                      // dressed stone
    float row = floor(hy / 0.45);
    vec2 q = vec2(hu / 0.85 + 0.5 * mod(row, 2.0), hy / 0.45), f2 = fract(q);
    float mortar = 1.0 - smoothstep(0.0, 0.07, min(min(f2.x, 1.0 - f2.x) * 1.9, min(f2.y, 1.0 - f2.y)));
    hBase *= (0.8 + 0.4 * hHash(floor(q) + hSeed)) * (1.0 - 0.35 * hFine * mortar);
    hRough = 0.96;
  }
  // weather: streaks running down from the eaves, damp at the foot of the wall
  hBase *= 0.84 + 0.26 * hNoise(vec2(hu * 1.1 + hSeed * 31.0, hy * 0.3));
  hBase *= 1.0 - 0.32 * (1.0 - smoothstep(0.0, 1.0, hy));
  #ifdef FAR_LOD
    // too far for real casings: the windows are painted on
    float storey = hy < 2.9 ? hy : hy - 2.75;
    float bay = abs(fract(hu / 2.7 + 0.5) - 0.5) * 2.7;
    if (bay < 0.5 && storey > 1.05 && storey < 2.4 && hy < vMisc.w - 0.25) { hGlass = 1.0; hPane = floor(vec2(hu / 2.7 + 0.5, hy / 2.75)); }
  #endif
} else if (hPart == ${ROOF}) {
  hBase = vRoof;
  float ur = abs(vObjN.x) < abs(vObjN.z) ? vObj.x : vObj.z;     // metres along the ridge
  if (vMisc.z < 0.5) {          // asphalt or cedar shingles
    float f = fract(hy / 0.11);
    hBase *= 1.0 - 0.2 * hFine * (1.0 - smoothstep(0.0, 0.3, f));
    hBase *= 0.86 + 0.28 * hNoise(vec2(ur * 1.4, hy * 1.4) + hSeed);
    hRough = 0.93;
  } else {                      // standing-seam tin
    float g = abs(fract(ur / 0.45) - 0.5);
    float seam = 1.0 - smoothstep(0.0, 0.05, g);
    hBase *= 1.0 + 0.3 * hFine * seam;
    float rust = smoothstep(0.6, 0.9, hNoise(vec2(ur * 0.7 + hSeed * 9.0, hy * 0.22)));
    hBase = mix(hBase, vec3(0.25, 0.10, 0.045), rust * 0.6);
    hRough = mix(0.38, 0.8, rust);
    hMetal = mix(0.7, 0.2, rust);
  }
} else if (hPart == ${TRIM}) {
  hBase = vTrim * (0.9 + 0.14 * hNoise(vec2(hu, hy) * 2.0 + hSeed));
  hRough = 0.62;
} else if (hPart == ${GLASS}) {
  hGlass = 1.0;
  hPane = floor(vec2(hu, hy) / 1.5) + (hAlongZ ? 7.0 : 0.0) + sign(vObjN.x + vObjN.z) * 3.0;
} else if (hPart == ${STONE}) {
  if (hy > 1.2) {               // brick chimney
    float row = floor(hy / 0.085);
    vec2 q = vec2((hu + vObj.x + vObj.z) / 0.23 + 0.5 * mod(row, 2.0), hy / 0.085), f2 = fract(q);
    float mortar = 1.0 - smoothstep(0.0, 0.1, min(f2.x * 2.7, f2.y));
    hBase = mix(vec3(0.33, 0.085, 0.05), vec3(0.42, 0.14, 0.085), hHash(floor(q))) * (1.0 - 0.3 * hFine * mortar);
    hBase *= 1.0 - 0.5 * smoothstep(0.5, 1.0, hNoise(vec2(hu * 3.0, hy * 0.8)));   // soot
  } else {                      // fieldstone footing
    hBase = vec3(0.24, 0.23, 0.215) * (0.7 + 0.6 * hNoise(vec2(hu + vObj.x, hy) * 3.0 + hSeed));
  }
  hRough = 0.95;
} else if (hPart == ${DOOR}) {
  float panel = smoothstep(0.0, 0.03, abs(fract(hu / 0.5) - 0.5) - 0.44);
  hBase = vDoor * (1.0 - 0.25 * hFine * panel) * (0.85 + 0.2 * hNoise(vec2(hu * 2.0, hy * 0.6) + hSeed));
  hRough = 0.55;
} else if (hPart == ${WOOD}) {
  float plank = 1.0 - smoothstep(0.0, 0.02, abs(fract((vObj.x + vObj.z) / 0.16) - 0.5) - 0.46);
  hBase = vec3(0.24, 0.225, 0.2) * (0.7 + 0.5 * hNoise(vec2(vObj.x * 0.8, vObj.z * 5.0) + hSeed)) * (1.0 - 0.3 * hFine * (1.0 - plank));
  hRough = 0.92;
} else {                        // lobster traps: wire mesh over a wooden frame
  vec2 g = abs(fract(vec2(hu + vObj.x + vObj.z, hy) / 0.11) - 0.5);
  float wire = smoothstep(0.3, 0.42, max(g.x, g.y));
  hBase = mix(vec3(0.03, 0.035, 0.02), vec3(0.32, 0.38, 0.10), mix(0.45, wire, hFine));
  hRough = 0.7;
}
if (hGlass > 0.5) {
  // by day the pane mirrors the sky; as the light goes, some of them are lit from inside
  float lit = step(0.42, hHash(hPane + hSeed * 17.0));
  hBase = vec3(0.012, 0.018, 0.024);
  hRough = 0.07;
  hMetal = 0.55;
  hEmis = vec3(1.0, 0.58, 0.24) * (3.2 * uLamps * lit);
}
diffuseColor.rgb = hBase;
`;

function villageMaterial(shared, far) {
  const m = new THREE.MeshStandardMaterial({ roughness: 0.85, metalness: 0 });
  if (far) m.defines.FAR_LOD = 1;
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uLod = shared.uLod;
    shader.uniforms.uLamps = shared.uLamps;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', /* glsl */ `#include <common>
attribute float aPart;
attribute vec3 aWall, aRoof, aTrim, aDoor;
attribute vec4 aMisc;
${HEAD}`)
      .replace('#include <begin_vertex>', /* glsl */ `#include <begin_vertex>
vPart = aPart; vWall = aWall; vRoof = aRoof; vTrim = aTrim; vDoor = aDoor; vMisc = aMisc;
vObj = position; vObjN = normal;
#ifdef USE_INSTANCING
  mat4 hWorld = modelMatrix * instanceMatrix;
#else
  mat4 hWorld = modelMatrix;
#endif
vAxisX = normalize(hWorld[0].xyz);
vLodDist = distance(hWorld[3].xyz, cameraPosition);`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${FRAG_HEAD}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${FRAG_SURFACE}`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = hRough;')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = hMetal;')
      .replace('#include <normal_fragment_maps>', /* glsl */ `#include <normal_fragment_maps>
{
  vec3 hAxis = hAlongZ ? cross(vAxisX, vec3(0.0, 1.0, 0.0)) : vAxisX;
  normal = normalize(normal + (viewMatrix * vec4(hAxis * hBump.x + vec3(0.0, hBump.y, 0.0), 0.0)).xyz);
}`)
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += hEmis;');
  };
  return m;
}

// ---- colours of the coast -------------------------------------------------------------------
const C = (hex) => new THREE.Color(hex);
const WALLS = [0xf2efe6, 0xf2efe6, 0xf2efe6, 0xe9dcae, 0x9c3327, 0x5d7890, 0xbfd3dc, 0x8d8a82, 0xd6a94a, 0x9db3a0, 0x7e2a22].map(C);
const SHED_WALLS = [0x8d8a82, 0x8d8a82, 0x7e2a22, 0x9c3327, 0xe8e4d8, 0x6f6a60].map(C);
const ROOFS = [0x3a3d42, 0x25272a, 0x4c3a30, 0x2f4f42].map(C);
const TIN = [0x8a2f25, 0x9aa3a6, 0x9aa3a6, 0x2f5a46, 0x3b4a5a].map(C);
const TRIMS = [0xf5f3ec, 0xf5f3ec, 0xf5f3ec, 0xe9e2cc].map(C);
const ACCENTS = [0x2f5d8a, 0x9c3327, 0x2f5a46, 0x24313c, 0xd9a520].map(C);

class HouseType {
  constructor(make, shared, opts) {
    const near = make(true, opts);
    this.wallH = near.wallH;
    this.lights = near.lights;
    this.items = [];
    this.near = { geo: near.geometry, mesh: null };
    this.far = opts?.nearOnly ? null : { geo: make(false, opts).geometry, mesh: null };
    this.shared = shared;
  }

  add(item) { this.items.push(item); }

  // Create the instanced meshes once every house has been added.
  finish(group, matNear, matFar) {
    const n = Math.max(1, this.items.length);
    for (const [lod, mat] of [[this.near, matNear], [this.far, matFar]]) {
      if (!lod) continue;
      for (const [name, size] of [['aWall', 3], ['aRoof', 3], ['aTrim', 3], ['aDoor', 3], ['aMisc', 4]]) {
        lod.geo.setAttribute(name, new THREE.InstancedBufferAttribute(new Float32Array(n * size), size).setUsage(THREE.DynamicDrawUsage));
      }
      lod.mesh = new THREE.InstancedMesh(lod.geo, mat, n);
      lod.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      lod.mesh.frustumCulled = false;
      lod.mesh.count = 0;
      group.add(lod.mesh);
    }
  }

  // Deal the houses out between the two levels of detail.
  sort(cx, cz, lodNear, lodFar) {
    const SLACK = 25;
    let nn = 0, nf = 0;
    for (const it of this.items) {
      const d = Math.hypot(it.x - cx, it.z - cz);
      if (!this.far || d < lodFar + SLACK) this._write(this.near, nn++, it);
      if (this.far && d > lodNear - SLACK) this._write(this.far, nf++, it);
    }
    this._flush(this.near, nn);
    if (this.far) this._flush(this.far, nf);
  }

  _write(lod, i, it) {
    lod.mesh.setMatrixAt(i, it.matrix);
    const a = lod.geo.attributes;
    it.wall.toArray(a.aWall.array, i * 3);
    it.roof.toArray(a.aRoof.array, i * 3);
    it.trim.toArray(a.aTrim.array, i * 3);
    it.door.toArray(a.aDoor.array, i * 3);
    a.aMisc.array.set(it.misc, i * 4);
  }

  _flush(lod, n) {
    lod.mesh.count = n;
    lod.mesh.visible = n > 0;
    lod.mesh.instanceMatrix.needsUpdate = true;
    for (const name of ['aWall', 'aRoof', 'aTrim', 'aDoor', 'aMisc']) lod.geo.attributes[name].needsUpdate = true;
  }
}

// ---- the wharf --------------------------------------------------------------------------------
function buildWharf(geo, grp, lights) {
  const M = (o) => new THREE.MeshStandardMaterial(o);
  const concrete = M({ map: paintTexture('#96958d'), roughness: 0.92 });
  const timber = M({ color: 0x3a2c20, roughness: 0.9 });
  const iron = M({ color: 0x2a2d30, roughness: 0.55, metalness: 0.7 });
  const rubber = M({ color: 0x0c0d0e, roughness: 0.95 });
  const [sx, sz] = PLACES.wharfShore, [ex, ez] = PLACES.wharfEnd;
  const len = Math.hypot(ex - sx, ez - sz) + 30, ang = Math.atan2(ex - sx, ez - sz);
  const wharf = new THREE.Group();
  wharf.position.set((sx + ex) / 2, 0, (sz + ez) / 2);
  wharf.rotation.y = ang;
  const deck = new THREE.Mesh(new THREE.BoxGeometry(13, 1.2, len), concrete);
  deck.position.y = 3.1;
  wharf.add(deck);

  const wood = [], metal = [], tyres = [], traps = [];
  for (let z = -len / 2 + 3; z < len / 2; z += 7) for (const x of [-6.2, 6.2]) wood.push(new THREE.CylinderGeometry(0.45, 0.45, 9, 8).translate(x, -1, z));
  // a timber curb along both edges, and a rubbing strake below it
  for (const x of [-6.35, 6.35]) {
    wood.push(new THREE.BoxGeometry(0.3, 0.3, len).translate(x, 3.85, 0));
    wood.push(new THREE.BoxGeometry(0.22, 0.4, len).translate(x * 1.022, 2.75, 0));
  }
  for (let z = -len / 2 + 9; z < len / 2; z += 26) for (const x of [-5.7, 5.7]) {
    metal.push(new THREE.CylinderGeometry(0.2, 0.26, 0.55, 10).translate(x, 3.97, z));
    metal.push(new THREE.CylinderGeometry(0.3, 0.3, 0.1, 10).translate(x, 4.28, z));
  }
  for (let z = -len / 2 + 12; z < len / 2 - 4; z += 13) for (const x of [-6.72, 6.72]) {
    tyres.push(new THREE.TorusGeometry(0.42, 0.17, 6, 12).rotateY(Math.PI / 2).translate(x, 2.55, z));
  }
  const lampPos = [];
  for (let z = -len / 2 + 20; z < len / 2; z += 26) {
    metal.push(new THREE.CylinderGeometry(0.09, 0.12, 6, 6).translate(5.6, 6.7, z));
    metal.push(new THREE.BoxGeometry(0.9, 0.12, 0.3).translate(5.2, 9.7, z));
    lampPos.push(new THREE.Vector3(5.0, 9.6, z));
  }
  // ladders down to the water
  for (const z of [len / 2 - 40, -len / 2 + 60]) {
    for (const dz of [-0.25, 0.25]) metal.push(new THREE.BoxGeometry(0.06, 4.2, 0.06).translate(-6.62, 1.9, z + dz));
    for (let y = 0.2; y < 3.9; y += 0.35) metal.push(new THREE.BoxGeometry(0.05, 0.05, 0.5).translate(-6.62, y, z));
  }
  // traps waiting on the deck
  const rnd = seeded(77);
  for (const z0 of [len / 2 - 22, len / 2 - 70, -len / 2 + 70]) {
    for (let i = 0; i < 5; i++) for (let j = 0; j < 4 - (i % 2); j++) {
      if (rnd() < 0.15) continue;
      traps.push(new THREE.BoxGeometry(0.95, 0.42, 0.6).rotateY((rnd() - 0.5) * 0.1).translate(-3.9 + (rnd() - 0.5) * 0.06, 3.92 + j * 0.43, z0 + i * 0.68));
    }
  }
  wharf.add(new THREE.Mesh(mergeGeometries(wood), timber));
  wharf.add(new THREE.Mesh(mergeGeometries(metal), iron));
  wharf.add(new THREE.Mesh(mergeGeometries(tyres), rubber));
  wharf.add(new THREE.Mesh(mergeGeometries(traps), M({ map: wireTexture(), color: 0x9fb23a, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.6, metalness: 0.2 })));
  grp.add(wharf);
  wharf.updateMatrixWorld(true);
  for (const p of lampPos) lights.push(p.applyMatrix4(wharf.matrixWorld));

  // the wharf is an obstacle too
  const hx = (ex - sx) / (len - 30), hz = (ez - sz) / (len - 30);
  geo.wharf = (x, z) => {
    const t = clamp((x - sx) * hx + (z - sz) * hz, -15, len - 15);
    return Math.hypot(x - (sx + hx * t), z - (sz + hz * t)) - 8.5;
  };
  // where the fish shed stands on the deck, in world space
  const shed = new THREE.Vector3(0.6, 3.7, -len / 2 + 34).applyMatrix4(wharf.matrixWorld);
  return { shed, ang };
}

// ---- putting the village together ---------------------------------------------------------------
export class CoastalVillageLOD {
  constructor(geo, scene) {
    this.group = new THREE.Group();
    this.shared = { uLod: { value: new THREE.Vector2(320, 400) }, uLamps: { value: 0 } };
    this.last = new THREE.Vector2(1e9, 1e9);
    const matNear = villageMaterial(this.shared, false), matFar = villageMaterial(this.shared, true);
    const lights = [];
    this.clearings = [];

    const types = {};
    for (const name in ARCHETYPES) types[name] = new HouseType(ARCHETYPES[name], this.shared);
    types.wharfShed = new HouseType(hangar, this.shared, { onPiles: false, nearOnly: true });
    types.church = new HouseType(church, this.shared, { nearOnly: true });
    this.types = Object.values(types);

    const rnd = seeded(1848), pick = (list) => list[Math.floor(rnd() * list.length)];
    const q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), v = new THREE.Vector3();
    const place = (type, x, y, z, turn, scale, look) => {
      const matrix = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), q.setFromAxisAngle(up, turn).clone(), new THREE.Vector3(scale, scale, scale));
      type.add({ x, z, matrix, ...look });
      for (const l of type.lights) if (rnd() < 0.8) lights.push(v.set(l[0], l[1], l[2]).applyMatrix4(matrix).clone());
    };
    const look = (shed) => {
      const wall = pick(shed ? SHED_WALLS : WALLS), tin = rnd() < (shed ? 0.7 : 0.45);
      // a white house often carries its colour on the trim and the door instead
      const white = wall.r > 0.75 && wall.g > 0.75;
      const accent = pick(ACCENTS);
      return {
        wall, roof: pick(tin ? TIN : ROOFS), trim: white && rnd() < 0.4 ? accent : pick(TRIMS),
        door: shed ? wall.clone().multiplyScalar(0.72) : (rnd() < 0.7 ? accent : pick(TRIMS)),
        // seed, siding (0 clapboard, 1 shingle, 2 board and batten, 3 stone), roof (0 shingle, 1 tin), wall height
        misc: [rnd(), shed ? (rnd() < 0.65 ? 2 : 1) : (rnd() < 0.68 ? 0 : 1), tin ? 1 : 0, 0],
      };
    };

    const { shed, ang } = buildWharf(geo, this.group, lights);
    {
      const l = look(true);
      l.wall = C(0x9c3327); l.door = C(0x6f241c); l.misc[3] = types.wharfShed.wallH;
      place(types.wharfShed, shed.x, shed.y, shed.z, ang, 0.85, l);
    }

    // houses along the low ground behind the shore, each turned to face the water
    const spots = [];
    let guard = 0;
    while (spots.length < 170 && guard++ < 9000) {
      const x = -2700 + rnd() * 1650, z = -1500 + rnd() * 2300;
      const f = geo.shore(x, z), h = geo.height(x, z);
      if (f > -28 || f < -520 || h > 46 || h < 2.5) continue;
      if (Math.abs(geo.height(x + 14, z) - geo.height(x - 14, z)) + Math.abs(geo.height(x, z + 14) - geo.height(x, z - 14)) > 5.5) continue;
      if (spots.some((s) => Math.hypot(s.x - x, s.z - z) < 24)) continue;
      spots.push({ x, z, h, f });
    }
    for (const s of spots) {
      const gx = geo.shore(s.x + 30, s.z) - geo.shore(s.x - 30, s.z), gz = geo.shore(s.x, s.z + 30) - geo.shore(s.x, s.z - 30);
      const turn = Math.atan2(gx, gz) + (rnd() - 0.5) * 0.6;
      const r = rnd();
      let name;
      if (s.f > -75) name = r < 0.55 ? 'hangar' : r < 0.85 ? 'cottage' : 'pignon';
      else name = r < 0.34 ? 'larmier' : r < 0.56 ? 'pignon' : r < 0.76 ? 'cottage' : r < 0.93 ? 'equerre' : 'hangar';
      const type = types[name], l = look(name === 'hangar');
      l.misc[3] = type.wallH;
      place(type, s.x, s.h - 0.35, s.z, turn, 0.92 + rnd() * 0.2, l);
      this.clearings.push({ x: s.x, z: s.z, r: 15 });
    }

    // Église Saint-Michel, the landmark of the village
    {
      const [cx, cz] = PLACES.church, ch = geo.height(cx, cz);
      place(types.church, cx, ch - 0.5, cz, 2.3, 1, {
        wall: C(0x9a7f66), roof: C(0x5d6f6a), trim: C(0xc9bca6), door: C(0x4a2a1c), misc: [0.37, 3, 1, 0],
      });
      this.clearings.push({ x: cx, z: cz, r: 42 });
    }
    for (const t of this.types) t.finish(this.group, matNear, matFar);

    // lit windows and lamps as points of light, for the view from far out at sea
    const lp = new Float32Array(lights.length * 3);
    lights.forEach((p, i) => lp.set([p.x, p.y, p.z], i * 3));
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.BufferAttribute(lp, 3));
    this.lightMat = new THREE.PointsMaterial({
      map: glowTexture(), color: new THREE.Color(1.0, 0.66, 0.32), size: 11, sizeAttenuation: true,
      transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
    });
    const pts = new THREE.Points(lg, this.lightMat);
    pts.frustumCulled = false;
    this.group.add(pts);
    scene.add(this.group);
  }

  // near/far: metres between which the detailed houses give way to the simple ones.
  setQuality({ near, far }) {
    this.shared.uLod.value.set(near, far);
    this.last.set(1e9, 1e9);
  }

  update(camera, lamps) {
    const on = THREE.MathUtils.smoothstep(lamps, 0.2, 0.8);
    this.shared.uLamps.value = on;
    this.lightMat.opacity = on;
    this.lightMat.visible = on > 0.01;
    const cx = camera.position.x, cz = camera.position.z;
    if (Math.hypot(cx - this.last.x, cz - this.last.y) < 12) return;
    this.last.set(cx, cz);
    const { x: near, y: far } = this.shared.uLod.value;
    for (const t of this.types) t.sort(cx, cz, near, far);
  }
}
