import * as THREE from 'three';

// Every surface texture is painted on a canvas at load time: no image files.

function canvas(w, h) {
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  return [cv, cv.getContext('2d')];
}
const R = (a, b) => a + Math.random() * (b - a);

function grain(g, w, h, amount) {
  const img = g.getImageData(0, 0, w, h), d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (Math.random() - 0.5) * amount;
    d[i] += n; d[i + 1] += n; d[i + 2] += n;
  }
  g.putImageData(img, 0, 0);
}

function blotches(g, w, h, count, color, maxR, alpha) {
  for (let i = 0; i < count; i++) {
    const x = R(0, w), y = R(0, h), r = R(maxR * 0.2, maxR);
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, `rgba(${color},${R(alpha * 0.3, alpha)})`);
    gr.addColorStop(1, `rgba(${color},0)`);
    g.fillStyle = gr;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  }
}

function tex(cv, { srgb = true, repeat = null, aniso = 8 } = {}) {
  const t = new THREE.CanvasTexture(cv);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(repeat[0], repeat[1]); }
  t.anisotropy = aniso;
  return t;
}

// Hull side: u runs stern to bow, v maps height from yMin to yMax, so the
// waterline and boot stripe sit at fixed heights and grime runs straight down.
export function hullTextures(yMin, yMax) {
  const W = 2048, H = 512;
  const [cv, g] = canvas(W, H);
  const [rv, r] = canvas(W, H);
  const [wv, w] = canvas(W / 4, H);
  const Y = (y) => ((yMax - y) / (yMax - yMin)) * H;

  // clear coat: the hull is always wet for a hand's breadth above the water,
  // and the old gelcoat higher up has kept only a little of its shine
  {
    const gr = w.createLinearGradient(0, Y(1.5), 0, Y(0.25));
    gr.addColorStop(0, '#2e2e2e'); gr.addColorStop(0.55, '#5a5a5a'); gr.addColorStop(1, '#ffffff');
    w.fillStyle = gr; w.fillRect(0, 0, W / 4, H);
    w.fillStyle = '#ffffff'; w.fillRect(0, Y(0.25), W / 4, H);
    // splashes reach higher toward the bow and where the spray lands
    for (let i = 0; i < 160; i++) {
      const x = R(0, W / 4), top = Y(R(0.35, 1.1)), wd = R(2, 14);
      const sg = w.createLinearGradient(0, top, 0, Y(0.25));
      sg.addColorStop(0, 'rgba(255,255,255,0)'); sg.addColorStop(1, `rgba(255,255,255,${R(0.3, 0.8)})`);
      w.fillStyle = sg; w.fillRect(x, top, wd, Y(0.25) - top);
    }
    grain(w, W / 4, H, 26);
  }

  g.fillStyle = '#e9e5db'; g.fillRect(0, 0, W, H);                   // topsides
  r.fillStyle = '#4a4a4a'; r.fillRect(0, 0, W, H);                   // glossy gelcoat
  g.fillStyle = '#101820'; g.fillRect(0, Y(0.26), W, Y(0.12) - Y(0.26)); // boot stripe
  g.fillStyle = '#6b211c'; g.fillRect(0, Y(0.12), W, H);             // antifouling
  r.fillStyle = '#b8b8b8'; r.fillRect(0, Y(0.12), W, H);

  // uneven bottom paint and weed along the waterline
  g.save();
  g.beginPath(); g.rect(0, Y(0.12), W, H); g.clip();
  blotches(g, W, H, 260, '58,20,18', 90, 0.5);
  g.restore();
  g.save();
  g.beginPath(); g.rect(0, Y(0.34), W, Y(-0.1) - Y(0.34)); g.clip();
  blotches(g, W, H, 900, '74,88,52', 26, 0.34);
  blotches(g, W, H, 500, '120,110,80', 14, 0.3);
  g.restore();

  // rust and grime weeping down from the rail and the scuppers
  for (let i = 0; i < 230; i++) {
    const x = R(0, W), y0 = Y(R(0.6, 2.1)), len = R(30, 190), w = R(1.5, 9);
    const rust = Math.random() < 0.45;
    const gr = g.createLinearGradient(0, y0, 0, y0 + len);
    const col = rust ? '132,74,36' : '70,72,66';
    gr.addColorStop(0, `rgba(${col},${R(0.12, rust ? 0.5 : 0.3)})`);
    gr.addColorStop(1, `rgba(${col},0)`);
    g.fillStyle = gr; g.fillRect(x, y0, w, len);
    const rr = r.createLinearGradient(0, y0, 0, y0 + len);
    rr.addColorStop(0, 'rgba(190,190,190,0.6)'); rr.addColorStop(1, 'rgba(190,190,190,0)');
    r.fillStyle = rr; r.fillRect(x, y0, w, len);
  }
  // scuffs where traps and pots rub along the working side
  g.strokeStyle = 'rgba(60,62,60,0.22)';
  for (let i = 0; i < 420; i++) {
    const x = R(0, W), y = Y(R(0.3, 1.7));
    g.lineWidth = R(0.5, 2);
    g.beginPath(); g.moveTo(x, y); g.lineTo(x + R(-60, 60), y + R(-5, 5)); g.stroke();
  }
  blotches(g, W, H, 160, '90,96,92', 70, 0.1);
  grain(g, W, H, 12);
  blotches(r, W, H, 300, '200,200,200', 60, 0.3);
  grain(r, W, H, 24);
  return { map: tex(cv), roughnessMap: tex(rv, { srgb: false }), clearcoatMap: tex(wv, { srgb: false }) };
}

// Deck: grey non-skid, with a roughness map of its own. Feet and dragged traps
// have polished the working paths; salt has dried into a rough crust elsewhere.
export function deckTextures() {
  const S = 512;
  const map = deckTexture();
  const [rv, r] = canvas(S, S);
  r.fillStyle = '#cfcfcf'; r.fillRect(0, 0, S, S);
  r.fillStyle = 'rgba(255,255,255,0.35)';
  for (let y = 0; y < S; y += 8) for (let x = (y / 8) % 2 ? 4 : 0; x < S; x += 8) r.fillRect(x, y, 3, 3);
  blotches(r, S, S, 46, '112,112,112', 90, 0.6);     // worn smooth
  blotches(r, S, S, 70, '255,255,255', 46, 0.55);    // salt crust
  r.strokeStyle = 'rgba(120,120,120,0.35)';
  for (let i = 0; i < 90; i++) {                      // drag marks
    const x = R(0, S), y = R(0, S);
    r.lineWidth = R(1, 4);
    r.beginPath(); r.moveTo(x, y); r.lineTo(x + R(-30, 30), y + R(-160, 160)); r.stroke();
  }
  grain(r, S, S, 26);
  return { map, roughnessMap: tex(rv, { srgb: false, repeat: [1, 1] }) };
}

// Steel that lives at sea: bare or galvanised metal with rust breaking through.
// Returns colour plus one map holding roughness (green) and metalness (blue).
export function rustTextures(base = '#6f7477', amount = 0.5) {
  const S = 256;
  const [cv, g] = canvas(S, S);
  const [ov, o] = canvas(S, S);
  g.fillStyle = base; g.fillRect(0, 0, S, S);
  o.fillStyle = 'rgb(0,105,255)'; o.fillRect(0, 0, S, S);   // fairly smooth, fully metal
  const spot = (x, y, rad, rgb, a) => {
    for (const [ctx, col] of [[g, rgb], [o, '0,235,20']]) {
      const gr = ctx.createRadialGradient(x, y, 0, x, y, rad);
      gr.addColorStop(0, `rgba(${col},${a})`); gr.addColorStop(0.6, `rgba(${col},${a * 0.7})`); gr.addColorStop(1, `rgba(${col},0)`);
      ctx.fillStyle = gr; ctx.fillRect(x - rad, y - rad, rad * 2, rad * 2);
    }
  };
  const n = Math.round(260 * amount);
  for (let i = 0; i < n; i++) spot(R(0, S), R(0, S), R(6, 34), Math.random() < 0.5 ? '120,62,28' : '82,40,20', R(0.35, 0.9));
  for (let i = 0; i < n * 2; i++) spot(R(0, S), R(0, S), R(1.5, 6), '150,84,38', R(0.5, 1));
  // rust weeps downward from where it starts
  for (let i = 0; i < n / 3; i++) {
    const x = R(0, S), y = R(0, S), len = R(20, 80), wd = R(1.5, 5);
    for (const [ctx, col] of [[g, '112,60,30'], [o, '0,225,40']]) {
      const gr = ctx.createLinearGradient(0, y, 0, y + len);
      gr.addColorStop(0, `rgba(${col},0.7)`); gr.addColorStop(1, `rgba(${col},0)`);
      ctx.fillStyle = gr; ctx.fillRect(x, y, wd, len);
    }
  }
  grain(g, S, S, 18);
  const orm = tex(ov, { srgb: false, repeat: [2, 2] });
  return { map: tex(cv, { repeat: [2, 2] }), roughnessMap: orm, metalnessMap: orm };
}

export function deckTexture() {
  const S = 512;
  const [cv, g] = canvas(S, S);
  g.fillStyle = '#8f948f'; g.fillRect(0, 0, S, S);
  // moulded non-skid dots
  g.fillStyle = 'rgba(255,255,255,0.09)';
  for (let y = 0; y < S; y += 8) for (let x = (y / 8) % 2 ? 4 : 0; x < S; x += 8) g.fillRect(x, y, 3, 3);
  blotches(g, S, S, 70, '50,54,50', 70, 0.3);
  blotches(g, S, S, 40, '110,84,50', 40, 0.25);
  blotches(g, S, S, 30, '200,205,200', 50, 0.18);
  grain(g, S, S, 22);
  return tex(cv, { repeat: [1, 1] });
}

export function woodTexture() {
  const S = 512;
  const [cv, g] = canvas(S, S);
  g.fillStyle = '#7a5230'; g.fillRect(0, 0, S, S);
  for (let i = 0; i < 900; i++) {
    const y = R(0, S);
    g.strokeStyle = `rgba(${Math.random() < 0.5 ? '40,24,12' : '170,128,84'},${R(0.05, 0.25)})`;
    g.lineWidth = R(0.5, 2.5);
    g.beginPath(); g.moveTo(0, y);
    g.bezierCurveTo(S * 0.3, y + R(-4, 4), S * 0.7, y + R(-4, 4), S, y + R(-3, 3));
    g.stroke();
  }
  blotches(g, S, S, 40, '50,34,20', 60, 0.3);
  blotches(g, S, S, 30, '170,170,160', 50, 0.2); // sun-bleached patches
  grain(g, S, S, 16);
  return tex(cv, { repeat: [1, 1] });
}

// White painted panel with dirt gathering at the edges and streaks from above.
export function paintTexture(base = '#efebe2') {
  const S = 512;
  const [cv, g] = canvas(S, S);
  g.fillStyle = base; g.fillRect(0, 0, S, S);
  for (let i = 0; i < 70; i++) {
    const x = R(0, S), len = R(40, 260), w = R(1, 7);
    const gr = g.createLinearGradient(0, 0, 0, len);
    const col = Math.random() < 0.3 ? '128,78,40' : '86,88,82';
    gr.addColorStop(0, `rgba(${col},${R(0.08, 0.3)})`); gr.addColorStop(1, `rgba(${col},0)`);
    g.fillStyle = gr; g.fillRect(x, 0, w, len);
  }
  const edge = g.createLinearGradient(0, S * 0.75, 0, S);
  edge.addColorStop(0, 'rgba(70,72,66,0)'); edge.addColorStop(1, 'rgba(70,72,66,0.35)');
  g.fillStyle = edge; g.fillRect(0, S * 0.75, S, S * 0.25);
  blotches(g, S, S, 50, '96,100,96', 60, 0.12);
  grain(g, S, S, 10);
  return tex(cv);
}

export function nameTexture(name, port) {
  const [cv, g] = canvas(1024, 256);
  g.clearRect(0, 0, 1024, 256);
  g.textAlign = 'center';
  g.fillStyle = '#14323f';
  g.font = 'italic 900 118px Georgia, "Times New Roman", serif';
  g.fillText(name, 512, 130);
  g.font = '600 52px Georgia, "Times New Roman", serif';
  g.fillText(port, 512, 205);
  return tex(cv);
}

export function wireTexture() {
  const S = 128;
  const [cv, g] = canvas(S, S);
  g.clearRect(0, 0, S, S);
  g.strokeStyle = '#fff';
  g.lineWidth = 5;
  for (let i = 0; i <= S; i += 16) {
    g.beginPath(); g.moveTo(i, 0); g.lineTo(i, S); g.stroke();
    g.beginPath(); g.moveTo(0, i); g.lineTo(S, i); g.stroke();
  }
  const t = tex(cv, { repeat: [2, 1] });
  return t;
}

// Buoy paint: two colours in bands with scuffs.
export function buoyTexture(a, b) {
  const [cv, g] = canvas(128, 256);
  g.fillStyle = a; g.fillRect(0, 0, 128, 256);
  g.fillStyle = b; g.fillRect(0, 0, 128, 70); g.fillRect(0, 150, 128, 34);
  blotches(g, 128, 256, 40, '40,40,36', 26, 0.28);
  blotches(g, 128, 256, 24, '230,230,225', 18, 0.25);
  grain(g, 128, 256, 18);
  return tex(cv);
}

let _glow = null;
export function glowTexture() {
  if (_glow) return _glow;
  const [cv, g] = canvas(128, 128);
  const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, 'rgba(255,255,255,1)');
  gr.addColorStop(0.12, 'rgba(255,255,255,0.6)');
  gr.addColorStop(0.4, 'rgba(255,255,255,0.12)');
  gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
  _glow = new THREE.CanvasTexture(cv);
  return _glow;
}

// Atlas of four ragged spray puffs for the particle system.
let _puff = null;
export function puffTexture() {
  if (_puff) return _puff;
  const S = 256;
  const [cv, g] = canvas(S * 2, S * 2);
  for (let k = 0; k < 4; k++) {
    const ox = (k % 2) * S, oy = Math.floor(k / 2) * S;
    for (let i = 0; i < 46; i++) {
      const a = R(0, 6.28), d = Math.pow(Math.random(), 0.8) * S * 0.3;
      const x = ox + S / 2 + Math.cos(a) * d, y = oy + S / 2 + Math.sin(a) * d * 0.9;
      const r = R(S * 0.05, S * 0.17);
      const gr = g.createRadialGradient(x, y, 0, x, y, r);
      gr.addColorStop(0, `rgba(255,255,255,${R(0.12, 0.4)})`);
      gr.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = gr; g.fillRect(x - r, y - r, r * 2, r * 2);
    }
  }
  _puff = new THREE.CanvasTexture(cv);
  return _puff;
}

// Tiling rock surface: a height field of cracks and pits turned into a normal
// map (rgb) plus a roughness map, for crag detail finer than the geometry.
export function rockTextures() {
  const S = 512;
  const [cv, g] = canvas(S, S);
  g.fillStyle = '#808080'; g.fillRect(0, 0, S, S);
  const wrapBlot = (x, y, r, col) => {
    for (const ox of [-S, 0, S]) for (const oy of [-S, 0, S]) {
      const gr = g.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, r);
      gr.addColorStop(0, col); gr.addColorStop(1, 'rgba(128,128,128,0)');
      g.fillStyle = gr; g.fillRect(x + ox - r, y + oy - r, r * 2, r * 2);
    }
  };
  for (let i = 0; i < 260; i++) wrapBlot(R(0, S), R(0, S), R(8, 60), Math.random() < 0.5 ? `rgba(30,30,30,${R(0.1, 0.4)})` : `rgba(235,235,235,${R(0.1, 0.35)})`);
  // cracks
  g.lineCap = 'round';
  for (let i = 0; i < 70; i++) {
    let x = R(0, S), y = R(0, S), a = R(0, 6.28);
    g.strokeStyle = `rgba(10,10,10,${R(0.3, 0.8)})`;
    g.lineWidth = R(0.6, 2.4);
    g.beginPath(); g.moveTo(x, y);
    for (let k = 0; k < 12; k++) { a += R(-0.6, 0.6); x += Math.cos(a) * R(6, 22); y += Math.sin(a) * R(6, 22); g.lineTo(x, y); }
    g.stroke();
  }
  grain(g, S, S, 46);
  const h = g.getImageData(0, 0, S, S).data;
  const [nv, ng] = canvas(S, S);
  const [rv, rg] = canvas(S, S);
  const nimg = ng.createImageData(S, S), rimg = rg.createImageData(S, S);
  const H = (x, y) => h[(((y + S) % S) * S + ((x + S) % S)) * 4] / 255;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const dx = (H(x + 1, y) - H(x - 1, y)) * 3.2, dy = (H(x, y + 1) - H(x, y - 1)) * 3.2;
    const l = 1 / Math.hypot(dx, dy, 1), i = (y * S + x) * 4;
    nimg.data[i] = (-dx * l * 0.5 + 0.5) * 255; nimg.data[i + 1] = (dy * l * 0.5 + 0.5) * 255;
    nimg.data[i + 2] = (l * 0.5 + 0.5) * 255; nimg.data[i + 3] = 255;
    const r = 150 + (H(x, y) - 0.5) * 150;
    rimg.data[i] = rimg.data[i + 1] = rimg.data[i + 2] = r; rimg.data[i + 3] = 255;
  }
  ng.putImageData(nimg, 0, 0);
  rg.putImageData(rimg, 0, 0);
  return {
    normalMap: tex(nv, { srgb: false, repeat: [7, 4] }),
    roughnessMap: tex(rv, { srgb: false, repeat: [7, 4] }),
  };
}

// Soft vertical fade used by the additive light beams. Canvas top maps to v = 1.
export function beamTexture(brightAtTop = false) {
  const [cv, g] = canvas(64, 256);
  const gr = g.createLinearGradient(0, brightAtTop ? 256 : 0, 0, brightAtTop ? 0 : 256);
  gr.addColorStop(0, '#000'); gr.addColorStop(0.6, '#2a2a2a'); gr.addColorStop(1, '#fff');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 256);
  return new THREE.CanvasTexture(cv);
}
