import * as THREE from 'three';
import { puffTexture } from './textures.js';

// Spray, splashes and wind-blown mist: one pool of camera-facing textured quads.
export class Particles {
  constructor(scene, max = 1600) {
    this.max = max;
    this.n = 0;
    this.p = new Float32Array(max * 3);     // position
    this.v = new Float32Array(max * 3);     // velocity
    this.life = new Float32Array(max);
    this.maxLife = new Float32Array(max);
    this.size0 = new Float32Array(max);
    this.grow = new Float32Array(max);
    this.grav = new Float32Array(max);
    this.alpha0 = new Float32Array(max);
    this.aData = new Float32Array(max * 4); // size, alpha, sprite variant, spin

    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, -0.5, 0, 0.5, -0.5, 0, -0.5, 0.5, 0, 0.5, 0.5, 0], 3));
    g.setIndex([0, 1, 2, 2, 1, 3]);
    this.aPos = new THREE.InstancedBufferAttribute(this.p, 3).setUsage(THREE.DynamicDrawUsage);
    this.aDat = new THREE.InstancedBufferAttribute(this.aData, 4).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('aPos', this.aPos);
    g.setAttribute('aData', this.aDat);
    g.instanceCount = 0;
    this.uniforms = { uTint: { value: new THREE.Color(1, 1, 1) }, uMap: { value: puffTexture() } };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      vertexShader: /* glsl */ `
        attribute vec3 aPos;
        attribute vec4 aData;
        varying vec2 vUv;
        varying float vAlpha;
        void main() {
          float c = cos(aData.w), s = sin(aData.w);
          vec2 q = vec2(c * position.x - s * position.y, s * position.x + c * position.y) * aData.x;
          vec4 mv = viewMatrix * vec4(aPos, 1.0);
          mv.xy += q;
          // four sprites in a 2x2 atlas
          float k = floor(aData.z + 0.5);
          vUv = (position.xy + 0.5) * 0.5 + vec2(mod(k, 2.0), floor(k * 0.5)) * 0.5;
          // fade out right in front of the lens instead of popping
          vAlpha = aData.y * smoothstep(0.4, 2.5, -mv.z);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uTint;
        uniform sampler2D uMap;
        varying vec2 vUv;
        varying float vAlpha;
        void main() {
          float a = texture2D(uMap, vUv).a * vAlpha;
          if (a < 0.004) discard;
          gl_FragColor = vec4(uTint, a);
        }`,
    });
    this.geo = g;
    this.mesh = new THREE.Mesh(g, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 6;
    scene.add(this.mesh);
  }

  // grow: how much the puff swells over its life (1 = doubles)
  emit(x, y, z, vx, vy, vz, life, size, grav = 9.8, alpha = 0.7, grow = 0.8) {
    if (this.n >= this.max) return;
    const i = this.n++;
    this.p[i * 3] = x; this.p[i * 3 + 1] = y; this.p[i * 3 + 2] = z;
    this.v[i * 3] = vx; this.v[i * 3 + 1] = vy; this.v[i * 3 + 2] = vz;
    this.life[i] = this.maxLife[i] = life;
    this.size0[i] = size;
    this.grow[i] = grow;
    this.grav[i] = grav;
    this.alpha0[i] = alpha;
    this.aData[i * 4 + 2] = Math.floor(Math.random() * 4);
    this.aData[i * 4 + 3] = Math.random() * 6.28;
  }

  burst(x, y, z, count, power, size = 0.6) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2, r = Math.random() * power * 0.7;
      this.emit(x + Math.cos(a) * 0.9, y, z + Math.sin(a) * 0.9,
        Math.cos(a) * r, power * (0.7 + Math.random() * 1.2), Math.sin(a) * r,
        0.7 + Math.random() * 0.8, size * (0.6 + Math.random() * 0.9), 9.8, 0.6, 1.4);
    }
  }

  update(dt) {
    let i = 0;
    const drag = Math.exp(-dt * 1.1);
    while (i < this.n) {
      this.life[i] -= dt;
      if (this.life[i] <= 0) {
        // swap the last live particle into this slot
        const l = --this.n;
        if (l !== i) {
          for (let k = 0; k < 3; k++) { this.p[i * 3 + k] = this.p[l * 3 + k]; this.v[i * 3 + k] = this.v[l * 3 + k]; }
          this.life[i] = this.life[l]; this.maxLife[i] = this.maxLife[l];
          this.size0[i] = this.size0[l]; this.grow[i] = this.grow[l];
          this.grav[i] = this.grav[l]; this.alpha0[i] = this.alpha0[l];
          this.aData[i * 4 + 2] = this.aData[l * 4 + 2]; this.aData[i * 4 + 3] = this.aData[l * 4 + 3];
        }
        continue;
      }
      this.v[i * 3] *= drag; this.v[i * 3 + 2] *= drag;
      this.v[i * 3 + 1] -= this.grav[i] * dt;
      this.p[i * 3] += this.v[i * 3] * dt;
      this.p[i * 3 + 1] += this.v[i * 3 + 1] * dt;
      this.p[i * 3 + 2] += this.v[i * 3 + 2] * dt;
      const f = 1 - this.life[i] / this.maxLife[i];
      this.aData[i * 4] = this.size0[i] * (1 + this.grow[i] * f);
      this.aData[i * 4 + 1] = this.alpha0[i] * Math.min(1, f * 8) * (1 - f) * (1 - f);
      this.aData[i * 4 + 3] += dt * 0.4;
      i++;
    }
    this.geo.instanceCount = this.n;
    this.aPos.needsUpdate = true;
    this.aDat.needsUpdate = true;
  }
}
