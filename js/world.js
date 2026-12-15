import * as THREE from 'three';
import { mergeVertices, mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { WORLD_R, MAX_TRAPS } from './config.js';
import { seeded } from './waves.js';
import { glowTexture, rockTextures, buoyTexture, paintTexture } from './textures.js';
import { PLACES } from './geo.js';

const BUOY_SCHEMES = [
  ['#ff5a1f', '#fff4d6'],
  ['#19b8d6', '#ffd23f'],
  ['#e8336a', '#ffffff'],
  ['#7bd137', '#1c3d5a'],
  ['#ffc21a', '#d1262b'],
];

// ---- small 3D value noise for shaping rock on the CPU -------------------------------
export function makeNoise(seed) {
  const rnd = seeded(seed);
  const perm = new Uint8Array(512), val = new Float32Array(256);
  for (let i = 0; i < 256; i++) { perm[i] = i; val[i] = rnd() * 2 - 1; }
  for (let i = 255; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [perm[i], perm[j]] = [perm[j], perm[i]]; }
  for (let i = 0; i < 256; i++) perm[i + 256] = perm[i];
  const at = (x, y, z) => val[perm[perm[perm[x & 255] + (y & 255)] + (z & 255)]];
  const noise = (x, y, z) => {
    const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
    let fx = x - xi, fy = y - yi, fz = z - zi;
    fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy); fz = fz * fz * (3 - 2 * fz);
    const l = (a, b, t) => a + (b - a) * t;
    return l(
      l(l(at(xi, yi, zi), at(xi + 1, yi, zi), fx), l(at(xi, yi + 1, zi), at(xi + 1, yi + 1, zi), fx), fy),
      l(l(at(xi, yi, zi + 1), at(xi + 1, yi, zi + 1), fx), l(at(xi, yi + 1, zi + 1), at(xi + 1, yi + 1, zi + 1), fx), fy), fz);
  };
  const fbm = (x, y, z, oct) => { let s = 0, a = 0.5, f = 1; for (let i = 0; i < oct; i++) { s += a * noise(x * f, y * f, z * f); f *= 2.03; a *= 0.5; } return s; };
  const ridged = (x, y, z, oct) => { let s = 0, a = 0.5, f = 1; for (let i = 0; i < oct; i++) { s += a * (1 - Math.abs(noise(x * f, y * f, z * f))); f *= 2.1; a *= 0.5; } return s; };
  return { fbm, ridged };
}

// A craggy, layered rock: radius r at the waterline, rising to about height h.
function rockGeometry(seed, r, h, detail) {
  const n = makeNoise(seed);
  let g = new THREE.IcosahedronGeometry(1, detail);
  g.deleteAttribute('normal');
  g = mergeVertices(g, 1e-4);
  const p = g.attributes.position, uv = g.attributes.uv;
  const band = [];   // how far the rock reaches at the waterline, for collisions
  const col = new Float32Array(p.count * 3);
  const o = seed * 0.37;
  for (let i = 0; i < p.count; i++) {
    let x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    // big shape, then ridges and ledges
    let rad = 1 + 0.45 * n.fbm(x * 1.3 + o, y * 1.3, z * 1.3, 4) + 0.55 * (n.ridged(x * 2.2, y * 2.2 + o, z * 2.2, 5) - 0.6);
    rad += 0.12 * n.fbm(x * 7, y * 7, z * 7 + o, 4);
    x *= rad; z *= rad;
    let yy = y * rad;
    if (yy > 0) {
      yy = Math.pow(yy, 0.8) * h;
      const step = h / 5;
      const led = Math.floor(yy / step) * step + step * THREE.MathUtils.smoothstep((yy / step) % 1, 0.55, 1.0);
      yy = THREE.MathUtils.lerp(yy, led, 0.75);
    } else {
      yy *= 4.0;                       // skirt under the water
      const grow = 1 + Math.min(1, -y) * 0.5;
      x *= grow; z *= grow;
    }
    p.setXYZ(i, x * r, yy, z * r);
    uv.setXY(i, uv.getX(i) * (r / 8), uv.getY(i) * (r / 8));   // keep the surface detail the same size on every rock
    if (yy > -0.5 && yy < 1.6) band.push(Math.hypot(x, z) * r);
    // colour: dark wet base with weed, grey-brown stone above, pale tops
    const tone = 0.5 + 0.5 * n.fbm(x * 3.1, yy * 0.4 + o, z * 3.1, 4);
    const wet = 1 - THREE.MathUtils.smoothstep(yy, 0.4, 2.6);
    const top = THREE.MathUtils.smoothstep(yy / h, 0.75, 1.05) * (0.5 + 0.5 * n.fbm(x * 6, z * 6, o, 2));
    let cr = 0.19 + 0.11 * tone, cg = 0.175 + 0.10 * tone, cb = 0.16 + 0.09 * tone;
    cr = THREE.MathUtils.lerp(cr, 0.045, wet * 0.85); cg = THREE.MathUtils.lerp(cg, 0.06, wet * 0.8); cb = THREE.MathUtils.lerp(cb, 0.045, wet * 0.85);
    cr = THREE.MathUtils.lerp(cr, 0.5, top * 0.45); cg = THREE.MathUtils.lerp(cg, 0.5, top * 0.45); cb = THREE.MathUtils.lerp(cb, 0.46, top * 0.45);
    col[i * 3] = cr; col[i * 3 + 1] = cg; col[i * 3 + 2] = cb;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.computeVertexNormals();
  // vertices along the texture seam share a position but not a normal: average them
  const nrm = g.attributes.normal, acc = new Map();
  const key = (i) => `${Math.round(p.getX(i) * 500)},${Math.round(p.getY(i) * 500)},${Math.round(p.getZ(i) * 500)}`;
  for (let i = 0; i < p.count; i++) {
    const k = key(i), a = acc.get(k) || [0, 0, 0];
    a[0] += nrm.getX(i); a[1] += nrm.getY(i); a[2] += nrm.getZ(i);
    acc.set(k, a);
  }
  for (let i = 0; i < p.count; i++) {
    const a = acc.get(key(i)), l = Math.hypot(a[0], a[1], a[2]) || 1;
    nrm.setXYZ(i, a[0] / l, a[1] / l, a[2] / l);
  }
  band.sort((a, b) => a - b);
  g.userData.waterR = band.length ? band[Math.floor(band.length * 0.8)] : r;
  return g;
}

const BEAM_FRAG = /* glsl */ `
  uniform vec3 uColor; uniform float uPower; uniform float uTime;
  varying vec3 vN; varying vec3 vV; varying float vT; varying vec3 vP;
  void main() {
    float rim = pow(abs(dot(normalize(vN), normalize(vV))), 1.6);
    float fade = pow(1.0 - vT, 1.5) * smoothstep(0.0, 0.03, vT);
    float mote = 0.8 + 0.2 * sin(vP.y * 0.9 - uTime * 3.0);
    gl_FragColor = vec4(uColor * uPower * rim * fade * mote, 1.0);
  }`;
const BEAM_VERT = /* glsl */ `
  varying vec3 vN; varying vec3 vV; varying float vT; varying vec3 vP;
  void main() {
    vT = uv.y; vP = position;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vN = normalize(normalMatrix * normal);
    vV = normalize(-mv.xyz);
    gl_Position = projectionMatrix * mv;
  }`;

export class World {
  constructor(scene, waves, geo) {
    this.scene = scene;
    this.waves = waves;
    this.geo = geo;
    this.rocks = [];      // collision circles {x, z, r}
    this.traps = [];
    this.trapGroup = new THREE.Group();
    scene.add(this.trapGroup);
    this.rockMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, ...rockTextures() });
    this.rockMat.normalScale.set(1.8, 1.8);
    this.time = { value: 0 };
    this._buoyMats = new Map();
    this._buildRocks();
    this._buildLighthouse();
  }

  _addRock(seed, x, z, r, h, collide = true, detail = 5) {
    const m = new THREE.Mesh(rockGeometry(seed, r, h, detail), this.rockMat);
    m.position.set(x, 0, z);
    m.castShadow = false;
    m.receiveShadow = true;
    this.scene.add(m);
    if (collide) this.rocks.push({ x, z, r: m.geometry.userData.waterR });
    return m;
  }

  // A few reefs just off the shore: the only rocks the chart does not show.
  _buildRocks() {
    const rng = seeded(90210), geo = this.geo;
    let placed = 0, guard = 0;
    while (placed < 9 && guard++ < 4000) {
      const ang = rng() * Math.PI * 2, rad = Math.sqrt(rng()) * (WORLD_R - 60);
      const x = Math.sin(ang) * rad, z = Math.cos(ang) * rad;
      const f = geo.shore(x, z);
      if (f < 22 || f > 80) continue;
      if (Math.hypot(x - PLACES.wharfEnd[0], z - PLACES.wharfEnd[1]) < 220) continue;
      if (this.rocks.some((k) => Math.hypot(k.x - x, k.z - z) < 140)) continue;
      this._addRock(100 + placed * 7, x, z, 4 + rng() * 5, 2 + rng() * 3.5, true, 4);
      placed++;
    }
  }

  _buildLighthouse() {

    const g = new THREE.Group();
    const M = (o) => new THREE.MeshStandardMaterial(o);
    const paint = paintTexture('#f2efe6');
    const white = M({ map: paint, roughness: 0.75 });
    const red = M({ map: paintTexture('#a82a20'), roughness: 0.6 });
    const iron = M({ color: 0x15191c, roughness: 0.5, metalness: 0.8 });
    const stone = M({ color: 0x6f6a62, roughness: 0.95 });
    const add = (m, x, y, z) => { m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true; g.add(m); return m; };
    const seg = (r0, r1, h, y, mat) => add(new THREE.Mesh(new THREE.CylinderGeometry(r1, r0, h, 28), mat), 0, y + h / 2, 0);
    const B = 0;
    seg(4.2, 4.0, 1.2, B - 0.6, stone);
    seg(3.5, 3.15, 6, B + 0.6, white);
    seg(3.15, 2.8, 6, B + 6.6, red);
    seg(2.8, 2.45, 6, B + 12.6, white);
    seg(3.2, 3.2, 0.3, B + 18.6, iron);                 // gallery deck
    seg(2.0, 2.0, 0.8, B + 18.9, white);
    // gallery rail
    const rail = add(new THREE.Mesh(new THREE.TorusGeometry(3.1, 0.05, 6, 32), iron), 0, B + 19.9, 0); rail.rotation.x = Math.PI / 2;
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      add(new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 1.1, 5), iron), Math.sin(a) * 3.1, B + 19.4, Math.cos(a) * 3.1);
    }
    // windows spiralling up the tower, and a door
    for (let i = 0; i < 4; i++) {
      const a = i * 1.7 + 0.4, y = B + 3.5 + i * 4.2, rr = 3.42 - i * 0.235;
      const w = add(new THREE.Mesh(new THREE.BoxGeometry(0.7, 1.1, 0.3), iron), Math.sin(a) * rr, y, Math.cos(a) * rr); w.rotation.y = a;
    }
    const door = add(new THREE.Mesh(new THREE.BoxGeometry(1.1, 2.0, 0.3), M({ color: 0x1f4b43, roughness: 0.6 })), 0, B + 1.6, 3.45);
    door.rotation.y = 0;
    // lantern room: glass, glazing bars, the lamp, a domed roof
    const LY = B + 20.9;
    this.lampY = LY;
    add(new THREE.Mesh(new THREE.CylinderGeometry(1.85, 1.85, 2.4, 20, 1, true),
      new THREE.MeshPhysicalMaterial({ color: 0xbfd6d8, roughness: 0.05, transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthWrite: false })), 0, LY, 0).castShadow = false;
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      add(new THREE.Mesh(new THREE.BoxGeometry(0.07, 2.4, 0.07), iron), Math.sin(a) * 1.85, LY, Math.cos(a) * 1.85);
    }
    this.lamp = add(new THREE.Mesh(new THREE.SphereGeometry(0.5, 14, 10), new THREE.MeshBasicMaterial({ color: 0xfff1b8 })), 0, LY, 0);
    this.lamp.castShadow = false;
    add(new THREE.Mesh(new THREE.SphereGeometry(2.15, 20, 10, 0, 6.3, 0, 1.4), iron), 0, LY + 1.1, 0).scale.y = 0.75;
    add(new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 1.6, 5), iron), 0, LY + 3.3, 0);
    add(new THREE.Mesh(new THREE.SphereGeometry(0.2, 8, 6), iron), 0, LY + 2.75, 0);
    // keeper's store beside the tower
    add(new THREE.Mesh(new THREE.BoxGeometry(4.5, 2.6, 3.4), white), -6.5, B + 1.0, 1.5);
    const roof = add(new THREE.Mesh(new THREE.CylinderGeometry(0.01, 2.7, 1.5, 4, 1), red), -6.5, B + 3.05, 1.5);
    roof.rotation.y = Math.PI / 4; roof.scale.set(1.25, 1, 0.95);

    this.lampGlow = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowTexture(), color: new THREE.Color(1.0, 0.92, 0.66), blending: THREE.AdditiveBlending,
      depthWrite: false, transparent: true, fog: false,
    }));
    this.lampGlow.position.y = LY;
    g.add(this.lampGlow);

    // two sweeping beams
    this.beams = new THREE.Group();
    this.beams.position.y = LY;
    const len = 420;
    const cone = new THREE.ConeGeometry(22, len, 24, 1, true);
    cone.translate(0, -len / 2, 0);
    cone.rotateX(Math.PI / 2);
    this.beamMat = new THREE.ShaderMaterial({
      uniforms: { uColor: { value: new THREE.Color(1.0, 0.9, 0.62) }, uPower: { value: 0 }, uTime: this.time },
      vertexShader: BEAM_VERT,
      fragmentShader: BEAM_FRAG.replace('pow(1.0 - vT, 1.5) * smoothstep(0.0, 0.03, vT)', 'vT * vT'),
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    });
    const b1 = new THREE.Mesh(cone, this.beamMat);
    const b2 = new THREE.Mesh(cone, this.beamMat);
    b2.rotation.y = Math.PI;
    this.beams.add(b1, b2);
    g.add(this.beams);
    // the real light stands on Cap Blanc, south of the village
    const [lx, lz] = PLACES.capBlancLight;
    g.position.set(lx, this.geo.hasCoast ? this.geo.height(lx, lz) - 0.5 : 2, lz);
    g.scale.setScalar(0.6);
    this.lightPos = g.position;
    this.scene.add(g);
  }

  writeRocks(arr) {
    // biggest rocks get the foam collars
    const sorted = [...this.rocks].sort((a, b) => b.r - a.r);
    for (let i = 0; i < arr.length; i++) {
      const r = sorted[i];
      if (r) arr[i].set(r.x, r.z, r.r);
      else arr[i].set(0, 0, -1);
    }
  }

  clearTraps() {
    for (const t of this.traps) { this.trapGroup.remove(t.group); t.beam.material.dispose(); }
    this.traps.length = 0;
  }

  // Lay a fresh string of traps for the day: in open water within reach of the
  // boat, clear of the shore and the reefs. From day 2 one prize trap sits
  // right under the arch of the Rock.
  spawnTraps(cfg, dayIndex, boatPos) {
    this.clearTraps();
    const geo = this.geo;
    const n = Math.min(cfg.traps, MAX_TRAPS);
    const scheme = BUOY_SCHEMES[dayIndex % BUOY_SCHEMES.length];
    if (dayIndex >= 1) {
      const [ax, az] = geo.archCentre();
      this.traps.push(this._makeTrap(ax, az, scheme, true));
    }
    let minSep = 110, spread = cfg.spread, tries = 0;
    while (this.traps.length < n) {
      if (++tries > 500) { minSep *= 0.85; spread *= 1.15; tries = 0; }
      const ang = Math.random() * Math.PI * 2, rad = 70 + Math.sqrt(Math.random()) * (spread - 70);
      const x = boatPos.x + Math.sin(ang) * rad, z = boatPos.z + Math.cos(ang) * rad;
      if (Math.hypot(x, z) > WORLD_R - 50) continue;
      if (geo.shore(x, z) < 45 || geo.clearance(x, z) < 30) continue;
      if (this.rocks.some((k) => Math.hypot(k.x - x, k.z - z) < k.r + 24)) continue;
      if (this.traps.some((k) => Math.hypot(k.x - x, k.z - z) < minSep)) continue;
      this.traps.push(this._makeTrap(x, z, scheme, false));
    }
  }

  _buoyMat(a, b) {
    const key = a + b;
    if (!this._buoyMats.has(key)) {
      this._buoyMats.set(key, new THREE.MeshStandardMaterial({ map: buoyTexture(a, b), roughness: 0.5 }));
    }
    return this._buoyMats.get(key);
  }

  _makeTrap(x, z, scheme, golden) {
    const group = new THREE.Group();
    const buoy = new THREE.Group();
    const [a, b] = golden ? ['#ffc928', '#2a6bff'] : scheme;
    if (!this._buoyGeo) {
      this._buoyGeo = mergeGeometries([
        new THREE.CylinderGeometry(0.34, 0.28, 0.85, 18).translate(0, 0.3, 0),
        new THREE.ConeGeometry(0.34, 0.45, 18).translate(0, 0.95, 0),
        new THREE.SphereGeometry(0.28, 18, 8, 0, 6.3, 1.57, 1.57).translate(0, -0.125, 0),
      ]);
      this._stickGeo = mergeGeometries([
        new THREE.CylinderGeometry(0.035, 0.035, 2.4, 6).translate(0, 1.9, 0),
        new THREE.BoxGeometry(0.5, 0.32, 0.02).translate(0.28, 2.9, 0),
        new THREE.TorusGeometry(0.1, 0.03, 5, 10).rotateX(Math.PI / 2).translate(0, -0.42, 0),
      ]);
    }
    const body = new THREE.Mesh(this._buoyGeo, this._buoyMat(a, b));
    const stick = new THREE.Mesh(this._stickGeo, new THREE.MeshStandardMaterial({ color: b, roughness: 0.6, side: THREE.DoubleSide }));
    body.castShadow = stick.castShadow = true;
    buoy.add(body, stick);
    buoy.scale.setScalar(1.7);
    group.add(buoy);

    const color = golden ? new THREE.Color(1.0, 0.62, 0.08) : new THREE.Color(0.2, 1.0, 0.36);
    const beam = new THREE.Mesh(
      new THREE.CylinderGeometry(1.5, 0.7, 90, 16, 1, true),
      new THREE.ShaderMaterial({
        uniforms: { uColor: { value: color }, uPower: { value: 1 }, uTime: this.time },
        vertexShader: BEAM_VERT, fragmentShader: BEAM_FRAG,
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      }),
    );
    beam.position.y = 45;
    group.add(beam);

    const marker = new THREE.Mesh(
      new THREE.OctahedronGeometry(1.1),
      new THREE.MeshBasicMaterial({ color: color.clone().multiplyScalar(2.4), fog: false }),
    );
    marker.position.y = 9;
    group.add(marker);

    group.position.set(x, 0, z);
    this.trapGroup.add(group);
    return { x, z, group, buoy, beam, marker, golden, state: 'set', progress: 0, fade: 1, phase: Math.random() * 6 };
  }

  activeTraps() {
    return this.traps.filter((t) => t.state === 'set');
  }

  update(dt, time, lamps, target, boatPos, camera) {
    const s = _s;
    this.time.value = time;
    for (const t of this.traps) {
      if (t.state === 'gone') continue;
      this.waves.sample(t.x, t.z, s);
      let power = 1;
      if (t.state === 'done') {
        t.fade -= dt * 2.5;
        if (t.fade <= 0) { t.state = 'gone'; t.group.visible = false; continue; }
        t.buoy.scale.setScalar(1.7 * t.fade);
        t.marker.scale.setScalar(t.fade);
        power = t.fade;
      }
      t.group.position.y = s.y;
      t.buoy.rotation.set(s.nz * 0.9 + Math.sin(time * 1.7 + t.phase) * 0.06, 0, -s.nx * 0.9);
      t.marker.rotation.y = time * 2 + t.phase;
      const isTarget = t === target;
      t.marker.position.y = 9 + Math.sin(time * 3 + t.phase) * 0.6;
      if (t.state === 'set') {
        t.marker.scale.setScalar(isTarget ? 1.35 + 0.15 * Math.sin(time * 8) : 0.8);
        // dim the beam as the boat closes in so it does not white out the view
        const near = THREE.MathUtils.clamp(Math.hypot(t.x - boatPos.x, t.z - boatPos.z) / 70, 0.1, 1);
        power = (isTarget ? 1.5 : 0.6) * near;
        t.beam.scale.x = t.beam.scale.z = isTarget ? 1.5 : 1;
      }
      t.beam.material.uniforms.uPower.value = power * 0.55;
    }
    // lighthouse: beams sweep, and the lamp flares when a beam swings past the camera
    const ang = time * 0.55;
    this.beams.rotation.y = ang;
    const night = THREE.MathUtils.smoothstep(lamps, 0.25, 1.0);
    this.beamMat.uniforms.uPower.value = 0.05 * night;
    this.beams.visible = night > 0.01;
    const dx = camera.position.x - this.lightPos.x, dz = camera.position.z - this.lightPos.z, d = Math.hypot(dx, dz) || 1;
    const align = Math.abs((dx / d) * Math.sin(ang) + (dz / d) * Math.cos(ang));
    const flare = Math.pow(align, 60);
    const k = 0.6 + 3.5 * night;
    this.lamp.material.color.setRGB(1.0, 0.92, 0.66).multiplyScalar(k * (1 + 4 * flare));
    this.lampGlow.scale.setScalar(6 + 22 * night + 60 * flare * (0.3 + night));
    this.lampGlow.material.opacity = 0.25 + 0.75 * night;
  }

  writeTraps(arr, target, time) {
    for (let i = 0; i < arr.length; i++) {
      const t = this.traps[i];
      if (t && t.state === 'set') {
        const pulse = t === target ? 1.0 + 0.25 * Math.sin(time * 6) : 0.4;
        arr[i].set(t.x, t.z, pulse, t.golden ? 1 : 0);
      } else arr[i].set(0, 0, 0, 0);
    }
  }
}

const _s = { y: 0, nx: 0, ny: 1, nz: 0 };
