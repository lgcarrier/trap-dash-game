import { WORLD_R } from './config.js';

const $ = (id) => document.getElementById(id);

export class Hud {
  constructor() {
    this.el = {
      hud: $('hud'), timer: $('timer'), dayLabel: $('day-label'), dayTitle: $('day-title'), pips: $('pips'),
      cash: $('cash'), lobsters: $('lobsters'), combo: $('combo'), comboX: $('combo-x'), comboFill: $('combo-fill'),
      speed: $('speed'), boostFill: $('boost-fill'), boost: document.querySelector('.boost'),
      target: $('target'), targetDist: $('target-dist'), haul: $('haul'), haulFill: $('haul-fill'),
      warn: $('warn'), toasts: $('toasts'), banner: $('banner'), bannerKicker: $('banner-kicker'),
      bannerTitle: $('banner-title'), bannerSub: $('banner-sub'), flash: $('flash'),
      title: $('screen-title'), pause: $('screen-pause'), over: $('screen-over'),
    };
    this.radar = $('radar');
    this.rctx = this.radar.getContext('2d');
    this.shownCash = 0;
    this._last = {};
    this._bannerTimer = 0;
    this._toastSlot = 0;
  }

  // only touch the DOM when a value actually changes
  _set(key, value, fn) {
    if (this._last[key] === value) return;
    this._last[key] = value;
    fn(value);
  }

  showHud(on) { this.el.hud.hidden = !on; }
  showScreen(name) {
    this.el.title.hidden = name !== 'title';
    this.el.pause.hidden = name !== 'pause';
    this.el.over.hidden = name !== 'over';
  }

  setDay(n, title, total) {
    this.el.dayLabel.textContent = `DAY ${n}`;
    this.el.dayTitle.textContent = title;
    this.el.pips.innerHTML = '';
    for (let i = 0; i < total; i++) this.el.pips.appendChild(document.createElement('i'));
    this._last.done = -1;
  }

  setTraps(done) {
    this._set('done', done, () => {
      [...this.el.pips.children].forEach((p, i) => p.classList.toggle('done', i < done));
    });
  }

  setTimer(sec) {
    const s = Math.max(0, sec);
    const text = s < 10 ? s.toFixed(1) : String(Math.ceil(s));
    this._set('timer', text, (v) => { this.el.timer.textContent = v; });
    this._set('low', s < 10, (v) => this.el.timer.classList.toggle('low', v));
  }

  bumpTimer() {
    const t = this.el.timer;
    t.classList.remove('bump');
    void t.offsetWidth;
    t.classList.add('bump');
  }

  setScore(cash, lobsters, dt) {
    this.shownCash += (cash - this.shownCash) * Math.min(1, dt * 8);
    if (Math.abs(cash - this.shownCash) < 1) this.shownCash = cash;
    this._set('cash', Math.round(this.shownCash), (v) => { this.el.cash.textContent = v.toLocaleString('en-US'); });
    this._set('lob', lobsters, (v) => { this.el.lobsters.textContent = v; });
  }

  setCombo(combo, frac) {
    this._set('comboOn', combo > 1, (v) => { this.el.combo.hidden = !v; });
    if (combo > 1) {
      this._set('comboX', combo, (v) => { this.el.comboX.textContent = `x${v}`; });
      this.el.comboFill.style.transform = `scaleX(${Math.max(0, frac).toFixed(3)})`;
    }
  }

  setSpeed(knots) { this._set('speed', Math.round(knots), (v) => { this.el.speed.textContent = v; }); }

  setBoost(frac, active) {
    this.el.boostFill.style.transform = `scaleX(${frac.toFixed(3)})`;
    this._set('boostOn', active, (v) => this.el.boost.classList.toggle('active', v));
  }

  setTarget(dist, urgency) {
    this._set('targetOn', dist != null, (v) => { this.el.target.hidden = !v; });
    if (dist == null) return;
    this._set('targetDist', Math.round(dist / 5) * 5, (v) => { this.el.targetDist.textContent = `${v} m`; });
    this._set('urg', urgency, (v) => {
      this.el.target.classList.toggle('urgent', v === 2);
      this.el.target.classList.toggle('tight', v === 1);
    });
  }

  setHaul(p) {
    this._set('haulOn', p > 0, (v) => { this.el.haul.hidden = !v; });
    if (p > 0) this.el.haulFill.style.transform = `scaleX(${Math.min(1, p).toFixed(3)})`;
  }

  setWarn(on) { this._set('warn', on, (v) => { this.el.warn.hidden = !v; }); }
  setFlash(v) { this._set('flash', Math.round(v * 20), (q) => { this.el.flash.style.opacity = (q / 20) * 0.35; }); }

  toast(text, cls = '') {
    const t = document.createElement('div');
    t.className = `toast ${cls}`;
    t.textContent = text;
    // stagger stacked toasts so they don't overlap
    t.style.top = `${(this._toastSlot++ % 3) * 52}px`;
    this.el.toasts.appendChild(t);
    setTimeout(() => t.remove(), 1500);
    setTimeout(() => { this._toastSlot = Math.max(0, this._toastSlot - 1); }, 700);
  }

  banner(kicker, title, sub, ms = 2200) {
    this.el.bannerKicker.textContent = kicker;
    this.el.bannerTitle.textContent = title;
    this.el.bannerSub.textContent = sub;
    this.el.banner.hidden = true;
    void this.el.banner.offsetWidth;
    this.el.banner.hidden = false;
    clearTimeout(this._bannerTimer);
    this._bannerTimer = setTimeout(() => { this.el.banner.hidden = true; }, ms);
  }

  hideBanner() { clearTimeout(this._bannerTimer); this.el.banner.hidden = true; }

  gameOver(stats) {
    $('over-rank').textContent = stats.rank;
    $('over-cash').textContent = stats.cash.toLocaleString('en-US');
    $('over-lobsters').textContent = stats.lobsters;
    $('over-traps').textContent = stats.traps;
    $('over-day').textContent = `Day ${stats.day}`;
    $('over-best').textContent = stats.newBest ? 'New best haul!' : `Best haul: $${stats.best.toLocaleString('en-US')}`;
    this.showScreen('over');
  }

  setBest(v) { $('best').textContent = v.toLocaleString('en-US'); }

  // Heading-up radar: the boat is at the centre, bow pointing up.
  drawRadar(boat, world, target, time, geo) {
    const g = this.rctx, W = this.radar.width, c = W / 2, R = c - 6;
    const range = 620, k = R / range;
    const sh = Math.sin(boat.heading), ch = Math.cos(boat.heading);
    const toXY = (wx, wz) => {
      const dx = wx - boat.pos.x, dz = wz - boat.pos.z;
      return [c + (dx * -ch + dz * sh) * k, c - (dx * sh + dz * ch) * k];
    };
    g.clearRect(0, 0, W, W);
    g.save();
    g.beginPath(); g.arc(c, c, R, 0, 6.2832); g.clip();
    g.fillStyle = 'rgba(4, 22, 30, 0.72)';
    g.fillRect(0, 0, W, W);

    // the charted coast, turned to match the boat's heading
    if (geo) {
      const s = k * geo.hcell, dx = geo.rect.x0 - boat.pos.x, dz = geo.rect.z0 - boat.pos.z;
      g.save();
      g.transform(-ch * s, -sh * s, sh * s, -ch * s, c + k * (-ch * dx + sh * dz), c + k * (-sh * dx - ch * dz));
      g.globalAlpha = 0.85;
      g.drawImage(geo.chart, 0, 0);
      g.restore();
    }
    g.strokeStyle = 'rgba(120, 255, 210, 0.16)';
    g.lineWidth = 2;
    for (const f of [0.33, 0.66]) { g.beginPath(); g.arc(c, c, R * f, 0, 6.2832); g.stroke(); }
    // sweep
    const sw = time * 1.6;
    const grad = g.createConicGradient ? g.createConicGradient(sw, c, c) : null;
    if (grad) {
      grad.addColorStop(0, 'rgba(120,255,210,0.0)');
      grad.addColorStop(0.92, 'rgba(120,255,210,0.0)');
      grad.addColorStop(1, 'rgba(120,255,210,0.22)');
      g.fillStyle = grad;
      g.fillRect(0, 0, W, W);
    }
    // edge of the fishing grounds
    const [ox, oy] = toXY(0, 0);
    g.strokeStyle = 'rgba(255, 90, 90, 0.7)';
    g.setLineDash([10, 8]);
    g.beginPath(); g.arc(ox, oy, WORLD_R * k, 0, 6.2832); g.stroke();
    g.setLineDash([]);
    // rocks
    g.fillStyle = 'rgba(190, 200, 205, 0.75)';
    for (const r of world.rocks) {
      const [x, y] = toXY(r.x, r.z);
      g.beginPath(); g.arc(x, y, Math.max(3, r.r * k), 0, 6.2832); g.fill();
    }
    g.restore();

    // traps (pinned to the rim when out of range)
    for (const t of world.traps) {
      if (t.state !== 'set') continue;
      let [x, y] = toXY(t.x, t.z);
      const dx = x - c, dy = y - c, d = Math.hypot(dx, dy);
      const out = d > R - 4;
      if (out) { x = c + (dx / d) * (R - 4); y = c + (dy / d) * (R - 4); }
      const isT = t === target;
      const rad = (isT ? 9 + 3 * Math.sin(time * 8) : 6) * (out ? 0.75 : 1);
      g.fillStyle = t.golden ? '#ffc21a' : isT ? '#7dff8f' : '#3fd0a0';
      g.beginPath(); g.arc(x, y, rad, 0, 6.2832); g.fill();
      g.strokeStyle = '#06121c'; g.lineWidth = 2; g.stroke();
    }
    // boat
    g.fillStyle = '#fff';
    g.beginPath(); g.moveTo(c, c - 13); g.lineTo(c + 8, c + 9); g.lineTo(c, c + 4); g.lineTo(c - 8, c + 9); g.closePath(); g.fill();
    g.strokeStyle = 'rgba(255,255,255,0.5)';
    g.lineWidth = 3;
    g.beginPath(); g.arc(c, c, R, 0, 6.2832); g.stroke();
  }
}
