// The graphics panel: sea state, time of day and quality preset. It only
// reads and writes the settings object through the callback it is given.

const fmtHour = (h) => {
  const m = Math.round(h * 60) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};

export class GfxPanel {
  // gfx: the live settings. quality: the preset table. set(patch): apply a change.
  constructor(gfx, quality, set) {
    this.gfx = gfx;
    const $ = (id) => document.getElementById(id);
    this.el = { toggle: $('gfx-toggle'), panel: $('gfx-panel'), hour: $('gfx-hour'), hourOut: $('gfx-hour-out'), auto: $('gfx-hour-auto') };
    this.el.toggle.hidden = false;
    this.el.toggle.addEventListener('click', () => this.toggle());

    // keyboard focus goes straight back to the game, so the helm keys never drive a control
    const release = () => { document.activeElement?.blur(); document.getElementById('game').focus(); };
    this.buttons = [...this.el.panel.querySelectorAll('button[data-set]')];
    for (const b of this.buttons) {
      b.addEventListener('click', () => {
        const key = b.dataset.set, v = b.dataset.value;
        set({ [key]: key === 'quality' ? Number(v) : v });
        release();
      });
    }
    this.el.auto.addEventListener('click', () => { set({ hour: null }); release(); });
    this.el.hour.addEventListener('input', () => set({ hour: Number(this.el.hour.value) }));
    this.el.hour.addEventListener('change', release);
    this.el.panel.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.sync();
  }

  toggle() {
    const open = this.el.panel.hidden;
    this.el.panel.hidden = !open;
    this.el.toggle.setAttribute('aria-expanded', String(open));
    document.getElementById('game').focus();
  }

  // Show the current settings on the controls.
  sync() {
    const g = this.gfx;
    for (const b of this.buttons) {
      const on = String(g[b.dataset.set]) === b.dataset.value;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    }
    const auto = g.hour === null;
    this.el.auto.classList.toggle('on', auto);
    this.el.auto.setAttribute('aria-pressed', String(auto));
    if (!auto) this.el.hour.value = String(g.hour);
    this.el.hour.classList.toggle('idle', auto);
    this.el.hourOut.textContent = auto ? 'day’s own' : fmtHour(g.hour);
  }
}
