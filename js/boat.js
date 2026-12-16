import * as THREE from 'three';
import { BOAT, WORLD_R } from './config.js';
import { NT } from './OceanSystem.js';
import { createLobsterBoatAsset, LobsterBoatState as GEAR } from './LobsterBoatAsset.js';

const EMPTY_TIME = 1.5;   // seconds the skipper spends emptying a trap before it joins the stack

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const _s = { y: 0, nx: 0, ny: 1, nz: 0 };

export class Boat {
  constructor(scene, waves) {
    this.waves = waves;
    this.group = new THREE.Group();
    this.group.rotation.order = 'YXZ';
    scene.add(this.group);

    this.start = { x: 0, z: -130, heading: Math.PI / 2 };
    this.clearance = null;   // set by the game: metres of open water at a point
    this.pos = new THREE.Vector3(0, 0, -130);
    this.heading = Math.PI / 2;
    this.vx = 0; this.vz = 0;
    this.speed = 0;          // forward speed, m/s
    this.rudder = 0;
    this.boost = 1;          // 0..1 boost tank
    this.boosting = false;
    this.pitch = 0; this.roll = 0; this.heave = 0;
    this.bump = 0;           // set when we hit a rock this frame
    this.outside = false;    // beyond the fishing grounds
    this.trail = [];
    this._trailDist = 0;
    this.lampLevel = 0;
    this.haul = 0;           // how far the trap alongside is hauled, 0..1
    this.landT = 0;          // time left emptying the trap just landed

    // hull, skipper and pot hauler; the water is shallow under the davit so a haul fits the game's pace
    this.asset = createLobsterBoatAsset({ stack: 0, maxDepth: 5, stroke: 4 });
    this.group.add(this.asset.group);
    this.slots = this.asset.stackSlots;
    this.lampLocal = this.asset.lampLocal;
  }

  setLamps(level, rain = 0) {
    this.lampLevel = level;
    this.asset.setLamps(level, rain);
  }

  // World position of the next free slot on the trap stack.
  nextSlotWorld(out) {
    const slot = this.slots[Math.min(this.asset.stackCount, this.slots.length - 1)];
    return this.group.localToWorld(out.copy(slot));
  }

  addTrapToStack() { this.asset.setStackCount(this.asset.stackCount + 1); }

  clearStack() { this.asset.setStackCount(0); }

  // The game reports how far the trap alongside is hauled: 0 when there is none, 1 when it is up.
  setHaul(progress) { this.haul = clamp(progress, 0, 1); }

  // The trap is up: the skipper empties it at the rail, then it joins the stack.
  landTrap() {
    if (this.landT > 0) this.addTrapToStack();   // the one before is still on the rail: stow it now
    this.landT = EMPTY_TIME;
    this.asset.setState(GEAR.EMPTYING);
    this.asset.setTrapDepth(0, this.asset.trapDepth > 0.3);
  }

  _updateGear(dt) {
    const a = this.asset;
    let swap = false;
    if (this.landT > 0) {
      this.landT -= dt;
      // a new haul cuts the emptying short
      if (this.landT > 0 && this.haul <= 0) a.setTrapDepth(0);
      else { this.landT = 0; this.addTrapToStack(); swap = true; }
    }
    if (this.landT <= 0) {
      a.setState(this.haul > 0 ? GEAR.HAULING : GEAR.IDLE);
      // after a swap the next trap is already on the bottom, not sinking back from the rail
      a.setTrapDepth(this.haul > 0 ? 1 - this.haul : 1, swap);
    }
    a.setHelm(this.rudder);
    a.update(dt);
  }

  reset() {
    this.pos.set(this.start.x, 0, this.start.z);
    this.heading = this.start.heading;
    this.vx = this.vz = this.speed = this.rudder = 0;
    this.boost = 1;
    this.trail.length = 0;
    this.clearStack();
    this.haul = this.landT = 0;
    this.asset.setState(GEAR.IDLE);
    this.asset.setTrapDepth(1, true);
  }

  update(dt, input, rocks) {
    const B = BOAT;
    this.bump = 0;
    this.rudder += (input.steer - this.rudder) * Math.min(1, dt * 5);

    const fx = Math.sin(this.heading), fz = Math.cos(this.heading);
    const rx = -fz, rz = fx; // starboard
    let vf = this.vx * fx + this.vz * fz;
    let vl = this.vx * rx + this.vz * rz;

    this.boosting = !!input.boost && this.boost > 0 && input.throttle >= 0;
    const maxS = this.boosting ? B.boostSpeed : B.maxSpeed;
    const thr = this.boosting ? 1 : input.throttle;
    if (thr > 0) {
      vf += (this.boosting ? B.accel * 1.9 : B.accel) * thr * (1 - vf / maxS) * dt;
    } else if (thr < 0) {
      if (vf > 0.5) vf -= B.brake * -thr * dt;
      else vf += (-B.reverseSpeed - vf) * Math.min(1, 2 * dt) * -thr;
    } else {
      vf -= vf * B.drag * dt;
    }
    vf -= Math.abs(this.rudder) * vf * 0.2 * dt;
    vl *= Math.exp(-B.grip * dt);

    if (this.boosting) this.boost = Math.max(0, this.boost - dt / 2.4);
    else this.boost = Math.min(1, this.boost + dt * 0.05);

    this.vx = fx * vf + rx * vl;
    this.vz = fz * vf + rz * vl;

    const sf = clamp(vf / 7, -1, 1);
    const hi = 1 - 0.3 * clamp(vf / B.maxSpeed, 0, 1);
    this.heading -= this.rudder * B.turnRate * sf * hi * dt;

    // keep the boat on the fishing grounds
    const d = Math.hypot(this.pos.x, this.pos.z);
    this.outside = d > WORLD_R;
    if (this.outside) {
      const over = d - WORLD_R, nx = this.pos.x / d, nz = this.pos.z / d;
      const vn = this.vx * nx + this.vz * nz;
      const push = (over * 0.6 + Math.max(vn, 0) * 1.5) * dt;
      this.vx -= nx * push;
      this.vz -= nz * push;
    }

    this.pos.x += this.vx * dt;
    this.pos.z += this.vz * dt;

    // rocks
    for (const r of rocks) {
      const dx = this.pos.x - r.x, dz = this.pos.z - r.z;
      const dist = Math.hypot(dx, dz), min = r.r + B.radius;
      if (dist < min && dist > 0.001) {
        const nx = dx / dist, nz = dz / dist;
        this.pos.x = r.x + nx * min;
        this.pos.z = r.z + nz * min;
        const vn = this.vx * nx + this.vz * nz;
        if (vn < 0) {
          this.bump = Math.max(this.bump, -vn);
          this.vx -= nx * vn * 1.45;
          this.vz -= nz * vn * 1.45;
          this.vx *= 0.6; this.vz *= 0.6;
        }
      }
    }
    // the shore, the Rock and the wharf
    if (this.clearance) {
      const c = this.clearance(this.pos.x, this.pos.z);
      if (c < B.radius) {
        const e = 2;
        let gx = this.clearance(this.pos.x + e, this.pos.z) - this.clearance(this.pos.x - e, this.pos.z);
        let gz = this.clearance(this.pos.x, this.pos.z + e) - this.clearance(this.pos.x, this.pos.z - e);
        const gl = Math.hypot(gx, gz);
        if (gl > 1e-4) {
          gx /= gl; gz /= gl;
          const push = Math.min(B.radius - c, 3);
          this.pos.x += gx * push; this.pos.z += gz * push;
          const vn = this.vx * gx + this.vz * gz;
          if (vn < 0) {
            this.bump = Math.max(this.bump, -vn);
            this.vx -= gx * vn * 1.35; this.vz -= gz * vn * 1.35;
            this.vx *= 0.7; this.vz *= 0.7;
          }
        }
      }
    }
    this.speed = this.vx * fx + this.vz * fz;

    // ride the waves
    const w = this.waves;
    const hb = w.sample(this.pos.x + fx * 5.0, this.pos.z + fz * 5.0, _s).y;
    const hs = w.sample(this.pos.x - fx * 4.4, this.pos.z - fz * 4.4, _s).y;
    const hp = w.sample(this.pos.x - rx * 1.5, this.pos.z - rz * 1.5, _s).y;
    const hr = w.sample(this.pos.x + rx * 1.5, this.pos.z + rz * 1.5, _s).y;
    const sp = clamp(this.speed / B.maxSpeed, -0.3, 1.5);
    const k = Math.min(1, dt * 6);
    const targetHeave = (hb + hs + hp + hr) / 4 + 0.05 + sp * 0.12;
    // clamp the attitude: storm seas are steep enough to lay the boat on her side otherwise
    const targetPitch = clamp(Math.atan2(hb - hs, 9.4), -0.3, 0.3) + sp * 0.06;
    const targetRoll = clamp(Math.atan2(hp - hr, 3.0), -0.32, 0.32) + this.rudder * clamp(sp, 0, 1.2) * 0.26;
    this.heave += (targetHeave - this.heave) * k;
    this.pitch += (targetPitch - this.pitch) * k;
    this.roll += (targetRoll - this.roll) * k;
    this.pos.y = this.heave;

    this.group.position.copy(this.pos);
    // the gear adds its own heel: a trap hanging from the davit pulls the starboard rail down
    this._updateGear(dt);
    this.group.rotation.set(-this.pitch, this.heading, this.roll + this.asset.getHeelOffset());

    this._updateTrail(dt, fx, fz);
  }

  _updateTrail(dt, fx, fz) {
    const life = 7;
    const sx = this.pos.x - fx * 5.3, sz = this.pos.z - fz * 5.3;
    const strength = clamp(Math.abs(this.speed) / 14, 0, 1);
    for (const p of this.trail) p.age += dt;
    while (this.trail.length && this.trail[this.trail.length - 1].age > life) this.trail.pop();
    const head = this.trail[0];
    if (!head || Math.hypot(head.x - sx, head.z - sz) > 4) {
      this.trail.unshift({ x: sx, z: sz, age: 0, s: strength });
      if (this.trail.length > NT - 1) this.trail.pop();
    }
    this._live = { x: sx, z: sz, s: strength };
  }

  // Fill the ocean shader's trail uniform: live stern point first, then history.
  writeTrail(arr) {
    const life = 7;
    arr[0].set(this._live.x, this._live.z, this._live.s, 1.7);
    for (let i = 1; i < NT; i++) {
      const p = this.trail[i - 1];
      if (p) arr[i].set(p.x, p.z, p.s * Math.pow(1 - p.age / life, 1.5), 1.6 + p.age * 0.75);
      else arr[i].set(0, 0, 0, 1);
    }
  }
}
