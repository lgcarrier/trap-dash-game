import * as THREE from 'three';

// The big waves: a directional set of Gerstner trains shared by the ocean
// shader and the boat/buoy physics, so things float on exactly the surface
// that is drawn. Finer detail is layered on in the shader only.
export const NW = 14;
const G = 9.81;
const WIND = (24 * Math.PI) / 180;

export function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Waves {
  constructor() {
    this.q = 0.9;        // horizontal "pinch" of the crests
    this.time = 0;
    this.rms = 1;
    this.shore = null;   // optional: metres to the nearest shore, to flatten waves in the shallows
    this.uA = [];
    this.uB = [];
    this.w = [];
    const rnd = seeded(4711);
    for (let i = 0; i < NW; i++) {
      const L = 150 * Math.pow(18 / 150, i / (NW - 1)) * (0.92 + rnd() * 0.16);
      // two long swell trains cross the wind sea at an angle
      let ang = WIND + (rnd() + rnd() + rnd() - 1.5) * 0.85;
      if (i === 0) ang = WIND + 0.6;
      if (i === 1) ang = WIND - 0.35;
      const k = (2 * Math.PI) / L;
      const steep = 0.032 * (0.75 + rnd() * 0.5) * Math.pow(L / 150, -0.14);
      this.w.push({
        dx: Math.sin(ang), dz: Math.cos(ang), k, om: Math.sqrt(G * k),
        ph: rnd() * Math.PI * 2, A0: steep / k, A: steep / k,
      });
      this.uA.push(new THREE.Vector4());
      this.uB.push(new THREE.Vector2());
    }
    this.setScale(1);
  }

  setScale(s) {
    let v = 0;
    for (let i = 0; i < NW; i++) {
      const w = this.w[i];
      w.A = w.A0 * s;
      v += w.A * w.A * 0.5;
      this.uA[i].set(w.dx, w.dz, w.k, w.A);
      this.uB[i].set(w.om, w.ph);
    }
    this.rms = Math.sqrt(v);
    // spread of the Jacobian around 1: how often crests fold over and break
    this.fold = this.q * Math.sqrt(this.w.reduce((a, w) => a + (w.k * w.A) ** 2 * 0.5, 0));
  }

  // Height and normal of the surface above world point (x, z).
  sample(x, z, out) {
    const t = this.time, W = this.w;
    let lee = 1;
    if (this.shore) { const f = Math.max(0, Math.min(1, (this.shore(x, z) + 5) / 60)); lee = f * f * (3 - 2 * f); }
    const q = this.q * lee;
    let px = x, pz = z;
    // Gerstner waves shift points sideways; undo that with two fixed-point steps.
    for (let it = 0; it < 2; it++) {
      let ox = 0, oz = 0;
      for (let i = 0; i < NW; i++) {
        const w = W[i];
        const c = Math.cos(w.k * (w.dx * px + w.dz * pz) - w.om * t + w.ph);
        ox += q * w.A * w.dx * c;
        oz += q * w.A * w.dz * c;
      }
      px = x - ox;
      pz = z - oz;
    }
    let y = 0, nx = 0, ny = 1, nz = 0;
    for (let i = 0; i < NW; i++) {
      const w = W[i];
      const f = w.k * (w.dx * px + w.dz * pz) - w.om * t + w.ph;
      const s = Math.sin(f), c = Math.cos(f);
      const wa = w.k * w.A * lee;
      y += w.A * s * lee;
      nx -= w.dx * wa * c;
      nz -= w.dz * wa * c;
      ny -= this.q * wa * s;
    }
    const l = Math.hypot(nx, ny, nz) || 1;
    out.y = y; out.nx = nx / l; out.ny = ny / l; out.nz = nz / l;
    return out;
  }

  height(x, z) {
    return this.sample(x, z, _tmp).y;
  }
}

const _tmp = { y: 0, nx: 0, ny: 1, nz: 0 };

export const WIND_DIR = new THREE.Vector2(Math.sin(WIND), Math.cos(WIND));

export const WAVE_GLSL = /* glsl */ `
#define NW ${NW}
uniform vec4 uWaveA[NW];   // dir.x, dir.z, k, amplitude
uniform vec2 uWaveB[NW];   // omega, phase
uniform float uTime;
uniform float uPinch;
`;
