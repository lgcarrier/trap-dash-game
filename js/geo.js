import * as THREE from 'three';

// Real geography of Percé, Gaspésie (Québec).
//  - Land elevation: Mapzen/AWS Terrain Tiles ("terrarium" PNGs), saved in assets/terrain.
//  - Outlines of Rocher Percé and L'Obélisque: © OpenStreetMap contributors (ODbL).
// World space: metres, +x = east, +z = south, origin in the channel between the
// Rock and Île Bonaventure.

export const LAT0 = 48.519, LON0 = -64.19;
const MY = 111200, MX = 111320 * Math.cos((LAT0 * Math.PI) / 180);
export const toWorld = (lat, lon) => [(lon - LON0) * MX, -(lat - LAT0) * MY];

// region covered by the terrain
const X0 = -5200, X1 = 5600, Z0 = -3800, Z1 = 5800;
const HCELL = 20, FCELL = 10;
const TILE_Z = 12, TILE_X = 1316, TILE_Y = 1414, TILES_X = 3, TILES_Y = 2;
const SEA_RAW = 1;   // the data stores open water as exactly 1 m

const ROCK_LL = [
  [48.52401, -64.20027], [48.52386, -64.20004], [48.52382, -64.19984], [48.52368, -64.19958], [48.5235, -64.1993],
  [48.52341, -64.19899], [48.52339, -64.19838], [48.52328, -64.19793], [48.52326, -64.19744], [48.52321, -64.1972],
  [48.52309, -64.19698], [48.5229, -64.19686], [48.52281, -64.19672], [48.5228, -64.19656], [48.52285, -64.19643],
  [48.52294, -64.19638], [48.52335, -64.19661], [48.52345, -64.19674], [48.52353, -64.19694], [48.52359, -64.19734],
  [48.52386, -64.19817], [48.52408, -64.19858], [48.52417, -64.19906], [48.52428, -64.19951], [48.52463, -64.20041],
  [48.5249, -64.20079], [48.52512, -64.20121], [48.52518, -64.20152], [48.5251, -64.20176], [48.52498, -64.20185],
  [48.52484, -64.2018], [48.52477, -64.20169], [48.52454, -64.20109], [48.52431, -64.20091],
];
const OBELISK_LL = [
  [48.52235, -64.19602], [48.52238, -64.19594], [48.52259, -64.19563], [48.52282, -64.19549], [48.5229, -64.19552],
  [48.52297, -64.19558], [48.523, -64.19589], [48.52295, -64.19607], [48.52289, -64.19613], [48.52254, -64.19621],
  [48.52241, -64.1962], [48.52236, -64.19611],
];

export const PLACES = {
  wharfShore: toWorld(48.5213, -64.21266),
  wharfEnd: toWorld(48.5204, -64.21085),
  church: toWorld(48.52602, -64.21643),
  capBlancLight: toWorld(48.50149, -64.21811),
  montSainteAnne: toWorld(48.52128, -64.23536),
};

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

// ---- polygons -------------------------------------------------------------------------
// Signed distance to a closed polygon (negative inside). pts: flat [x0, z0, x1, z1, ...]
function polySdf(pts, x, z) {
  let d = Infinity, inside = false;
  const n = pts.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const ax = pts[j * 2], az = pts[j * 2 + 1], bx = pts[i * 2], bz = pts[i * 2 + 1];
    const ex = bx - ax, ez = bz - az, px = x - ax, pz = z - az;
    const t = clamp((px * ex + pz * ez) / (ex * ex + ez * ez), 0, 1);
    const dx = px - ex * t, dz = pz - ez * t;
    d = Math.min(d, dx * dx + dz * dz);
    if ((az > z) !== (bz > z) && x < ax + ((z - az) / (bz - az)) * ex) inside = !inside;
  }
  return inside ? -Math.sqrt(d) : Math.sqrt(d);
}

// A sea stack described in its own frame: u runs along its length, v across it.
function makeStack(ll, opts) {
  const world = ll.map(([la, lo]) => toWorld(la, lo));
  // long axis = the farthest pair of outline points, landward end first
  let best = 0, a = 0, b = 1;
  for (let i = 0; i < world.length; i++) for (let j = i + 1; j < world.length; j++) {
    const d = Math.hypot(world[i][0] - world[j][0], world[i][1] - world[j][1]);
    if (d > best) { best = d; a = i; b = j; }
  }
  if (world[a][0] > world[b][0]) [a, b] = [b, a];   // west (shore) end first
  const ax = (world[b][0] - world[a][0]) / best, az = (world[b][1] - world[a][1]) / best;
  const ox = world[a][0], oz = world[a][1];
  const local = [];
  for (const [x, z] of world) { const dx = x - ox, dz = z - oz; local.push(dx * ax + dz * az, -dx * az + dz * ax); }
  let vMin = Infinity, vMax = -Infinity;
  for (let i = 1; i < local.length; i += 2) { vMin = Math.min(vMin, local[i]); vMax = Math.max(vMax, local[i]); }
  const s = {
    ox, oz, ax, az, length: best, vMin, vMax, local, ...opts,
    toLocal(x, z, out) { const dx = x - ox, dz = z - oz; out[0] = dx * ax + dz * az; out[1] = -dx * az + dz * ax; return out; },
    toWorld(u, v, out) { out[0] = ox + u * ax - v * az; out[1] = oz + u * az + v * ax; return out; },
    foot(u, v) { return polySdf(local, u, v); },
    // Solid at the waterline? Negative inside rock. The arch is open water.
    solid(x, z) {
      const dx = x - ox, dz = z - oz, u = dx * ax + dz * az, v = -dx * az + dz * ax;
      let d = polySdf(local, u, v) - 3;
      if (s.arch) d = Math.max(d, s.arch.half - 2.5 - Math.abs(u - s.arch.u));
      return d;
    },
  };
  return s;
}

// ---- elevation tiles --------------------------------------------------------------------
async function loadTiles() {
  const W = TILES_X * 256, H = TILES_Y * 256;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const g = cv.getContext('2d', { willReadFrequently: true });
  const jobs = [];
  for (let j = 0; j < TILES_Y; j++) for (let i = 0; i < TILES_X; i++) {
    // the tiles ship with the game; the public server is only a fallback
    const name = `${TILE_Z}-${TILE_X + i}-${TILE_Y + j}.png`, path = `${TILE_Z}/${TILE_X + i}/${TILE_Y + j}.png`;
    const get = (url) => fetch(url).then((r) => { if (!r.ok) throw new Error(`tile ${r.status}`); return r.blob(); });
    jobs.push(get(`assets/terrain/${name}`).catch(() => get(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${path}`))
      .then((b) => createImageBitmap(b, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' }))
      .then((bm) => g.drawImage(bm, i * 256, j * 256)));
  }
  await Promise.all(jobs);
  const d = g.getImageData(0, 0, W, H).data;
  const raw = new Float32Array(W * H);
  for (let i = 0; i < raw.length; i++) raw[i] = d[i * 4] * 256 + d[i * 4 + 1] + d[i * 4 + 2] / 256 - 32768;
  // Catmull-Rom sample of the mosaic at a world position
  const n = 2 ** TILE_Z * 256;
  const at = (x, y) => raw[clamp(y, 0, H - 1) * W + clamp(x, 0, W - 1)];
  const cr = (p0, p1, p2, p3, t) => 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (-p0 + 3 * p1 - 3 * p2 + p3) * t * t * t);
  return (wx, wz) => {
    const lon = LON0 + wx / MX, lat = LAT0 - wz / MY;
    const gx = ((lon + 180) / 360) * n - TILE_X * 256 - 0.5;
    const gy = ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * n - TILE_Y * 256 - 0.5;
    const ix = Math.floor(gx), iy = Math.floor(gy), fx = gx - ix, fy = gy - iy;
    const row = (y) => cr(at(ix - 1, y), at(ix, y), at(ix + 1, y), at(ix + 2, y), fx);
    return cr(row(iy - 1), row(iy), row(iy + 1), row(iy + 2), fy);
  };
}

// Two-pass chamfer distance: for every cell, metres to the nearest cell where mask is set.
function distanceField(mask, w, h, cell) {
  const d = new Float32Array(w * h), BIG = 1e6, a = cell, b = cell * 1.4142;
  for (let i = 0; i < d.length; i++) d[i] = mask[i] ? 0 : BIG;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    let v = d[i];
    if (x > 0) v = Math.min(v, d[i - 1] + a);
    if (y > 0) {
      v = Math.min(v, d[i - w] + a);
      if (x > 0) v = Math.min(v, d[i - w - 1] + b);
      if (x < w - 1) v = Math.min(v, d[i - w + 1] + b);
    }
    d[i] = v;
  }
  for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {
    const i = y * w + x;
    let v = d[i];
    if (x < w - 1) v = Math.min(v, d[i + 1] + a);
    if (y < h - 1) {
      v = Math.min(v, d[i + w] + a);
      if (x < w - 1) v = Math.min(v, d[i + w + 1] + b);
      if (x > 0) v = Math.min(v, d[i + w - 1] + b);
    }
    d[i] = v;
  }
  return d;
}

export async function loadGeo() {
  const rock = makeStack(ROCK_LL, { height: 88, taper: 6 });
  // the arch pierces the seaward end, straight through the rock's thickness
  rock.arch = { u: rock.length * 0.815, half: 16, height: 17 };
  const obelisk = makeStack(OBELISK_LL, { height: 46, taper: 15 });
  const stacks = [rock, obelisk];

  let dem = null;
  try {
    const survey = await loadTiles();
    // The survey shows the Rock as a low, smeared hill. It is modelled properly
    // from its outline instead, so read the sea around it as open water.
    const l = [0, 0];
    dem = (x, z) => {
      if (Math.abs(x + 670) < 420 && Math.abs(z + 560) < 420) {
        for (const s of stacks) { s.toLocal(x, z, l); if (s.foot(l[0], l[1]) < 130) return SEA_RAW; }
      }
      return survey(x, z);
    };
  } catch (err) { console.warn('Elevation tiles unavailable, sailing without the coast:', err); }

  // ---- shore field: signed metres to the waterline (+ in water, - on land) ----
  const fw = Math.round((X1 - X0) / FCELL) + 1, fh = Math.round((Z1 - Z0) / FCELL) + 1;
  const land = new Uint8Array(fw * fh), sea = new Uint8Array(fw * fh);
  for (let j = 0; j < fh; j++) for (let i = 0; i < fw; i++) {
    const x = X0 + i * FCELL, z = Z0 + j * FCELL;
    let isLand = dem ? dem(x, z) > SEA_RAW + 0.5 : false;
    if (!isLand && Math.abs(x + 670) < 320 && Math.abs(z + 560) < 320) {
      for (const s of stacks) if (s.solid(x, z) < -1) isLand = true;
    }
    land[j * fw + i] = isLand ? 1 : 0;
    sea[j * fw + i] = isLand ? 0 : 1;
  }
  const toLand = distanceField(land, fw, fh, FCELL), toSea = distanceField(sea, fw, fh, FCELL);
  const F = new Float32Array(fw * fh);
  for (let i = 0; i < F.length; i++) F[i] = land[i] ? -toSea[i] : toLand[i];
  const shore = (x, z) => {
    const gx = clamp((x - X0) / FCELL, 0, fw - 1.001), gz = clamp((z - Z0) / FCELL, 0, fh - 1.001);
    const ix = Math.floor(gx), iz = Math.floor(gz), fx = gx - ix, fz = gz - iz, i = iz * fw + ix;
    return (F[i] * (1 - fx) + F[i + 1] * fx) * (1 - fz) + (F[i + fw] * (1 - fx) + F[i + fw + 1] * fx) * fz;
  };
  const half = new Uint16Array(fw * fh);
  for (let i = 0; i < half.length; i++) half[i] = THREE.DataUtils.toHalfFloat(clamp(F[i], -2000, 6000));
  const shoreTex = new THREE.DataTexture(half, fw, fh, THREE.RedFormat, THREE.HalfFloatType);
  shoreTex.minFilter = shoreTex.magFilter = THREE.LinearFilter;
  shoreTex.needsUpdate = true;

  // ---- land heights on the mesh grid ----
  const nx = Math.round((X1 - X0) / HCELL) + 1, nz = Math.round((Z1 - Z0) / HCELL) + 1;
  const H = new Float32Array(nx * nz);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const x = X0 + i * HCELL, z = Z0 + j * HCELL, f = shore(x, z);
    const h = dem ? dem(x, z) - SEA_RAW : 0;
    // Sea bed falls away from the shore; land keeps its surveyed height. The
    // sea stacks are separate meshes, so under them this is just sea bed.
    H[j * nx + i] = h > 0.5 ? Math.max(0.4, h) : -Math.min(30, 0.6 + Math.max(f, 0) * 0.08);
  }
  // The survey smooths sea cliffs into ramps. Where high ground stands right
  // behind the shore, pull it forward so the land meets the sea as a wall.
  const src = H.slice();
  for (let j = 2; j < nz - 2; j++) for (let i = 2; i < nx - 2; i++) {
    const k = j * nx + i;
    if (src[k] <= 0) continue;
    const f = shore(X0 + i * HCELL, Z0 + j * HCELL);
    if (f < -70) continue;
    let m = src[k];
    for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) m = Math.max(m, src[k + dj * nx + di]);
    if (m - src[k] > 10) H[k] = src[k] + (m - src[k]) * 0.75 * smooth(-70, -15, f);
  }
  const height = (x, z) => {
    const gx = clamp((x - X0) / HCELL, 0, nx - 1.001), gz = clamp((z - Z0) / HCELL, 0, nz - 1.001);
    const ix = Math.floor(gx), iz = Math.floor(gz), fx = gx - ix, fz = gz - iz, i = iz * nx + ix;
    return (H[i] * (1 - fx) + H[i + 1] * fx) * (1 - fz) + (H[i + nx] * (1 - fx) + H[i + nx + 1] * fx) * fz;
  };

  // ---- chart of the coast for the radar ----
  const chart = document.createElement('canvas');
  chart.width = nx; chart.height = nz;
  {
    const g = chart.getContext('2d'), img = g.createImageData(nx, nz);
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      const f = shore(X0 + i * HCELL, Z0 + j * HCELL), k = (j * nx + i) * 4;
      if (f < 4) { img.data[k] = 150; img.data[k + 1] = 170; img.data[k + 2] = 150; img.data[k + 3] = f < -12 ? 150 : 255; }
    }
    g.putImageData(img, 0, 0);
  }

  const _l = [0, 0];
  return {
    hasCoast: !!dem,
    rect: { x0: X0, z0: Z0, w: X1 - X0, d: Z1 - Z0 },
    H, nx, nz, hcell: HCELL, height, shore, shoreTex, chart, rock, obelisk, stacks,
    // How close is the nearest thing a hull would hit? Negative = aground.
    clearance(x, z) {
      let c = shore(x, z) - 3;
      if (Math.abs(x + 670) < 400 && Math.abs(z + 560) < 400) {
        // near the Rock, use its exact outline instead of the coarse grid
        c = Infinity;
        for (const s of stacks) c = Math.min(c, s.solid(x, z));
      }
      if (this.wharf) c = Math.min(c, this.wharf(x, z));
      return c;
    },
    archCentre() {
      const u = rock.arch.u;
      // middle of the rock's thickness at the arch
      let v0 = 0, v1 = 0;
      for (let v = rock.vMin; v <= rock.vMax; v += 1) if (rock.foot(u - rock.arch.half - 4, v) < 0) { v0 = v0 || v; v1 = v; }
      return rock.toWorld(u, (v0 + v1) / 2, _l).slice();
    },
  };
}
