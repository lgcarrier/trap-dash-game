// All sound is synthesised with WebAudio: no audio files to load.
export class Sfx {
  constructor() {
    this.ctx = null;
    this.muted = false;
  }

  init() {
    if (this.ctx) { this.ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = (this.ctx = new AC());
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.55;
    this.master.connect(ctx.destination);

    const len = ctx.sampleRate * 2;
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;

    const loop = (type, freq, gain) => {
      const src = ctx.createBufferSource();
      src.buffer = this.noise; src.loop = true;
      const f = ctx.createBiquadFilter();
      f.type = type; f.frequency.value = freq;
      const g = ctx.createGain(); g.gain.value = gain;
      src.connect(f).connect(g).connect(this.master);
      src.start();
      return { f, g };
    };
    this.sea = loop('lowpass', 420, 0.12);
    this.rain = loop('highpass', 3200, 0);
    this.wash = loop('bandpass', 900, 0);

    // engine: two detuned saws through a lowpass, with a slow chug
    this.engGain = ctx.createGain(); this.engGain.gain.value = 0;
    this.engFilter = ctx.createBiquadFilter(); this.engFilter.type = 'lowpass'; this.engFilter.frequency.value = 220;
    this.eng1 = ctx.createOscillator(); this.eng1.type = 'sawtooth'; this.eng1.frequency.value = 48;
    this.eng2 = ctx.createOscillator(); this.eng2.type = 'square'; this.eng2.frequency.value = 24.3;
    this.eng1.connect(this.engFilter); this.eng2.connect(this.engFilter);
    this.engFilter.connect(this.engGain).connect(this.master);
    this.eng1.start(); this.eng2.start();
  }

  toggleMute() {
    this.muted = !this.muted;
    if (this.ctx) this.master.gain.setTargetAtTime(this.muted ? 0 : 0.55, this.ctx.currentTime, 0.05);
    return this.muted;
  }

  setEngine(speedFrac, throttle, boosting) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const s = Math.min(1.6, Math.abs(speedFrac));
    const f = 42 + s * 52 + (boosting ? 18 : 0) + Math.abs(throttle) * 6;
    this.eng1.frequency.setTargetAtTime(f, t, 0.1);
    this.eng2.frequency.setTargetAtTime(f * 0.503, t, 0.1);
    this.engFilter.frequency.setTargetAtTime(180 + s * 420 + (boosting ? 300 : 0), t, 0.1);
    this.engGain.gain.setTargetAtTime(0.05 + 0.07 * Math.abs(throttle) + (boosting ? 0.05 : 0), t, 0.15);
    this.wash.g.gain.setTargetAtTime(0.1 * Math.min(1, s), t, 0.2);
  }

  setAmbience(sea, rain, running) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.sea.g.gain.setTargetAtTime(0.07 + 0.09 * sea, t, 0.5);
    this.rain.g.gain.setTargetAtTime(0.06 * rain, t, 0.5);
    if (!running) {
      this.engGain.gain.setTargetAtTime(0.03, t, 0.3);
      this.wash.g.gain.setTargetAtTime(0, t, 0.3);
    }
  }

  tone(freq, dur, type = 'triangle', vol = 0.2, delay = 0, slideTo = 0) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + delay;
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g).connect(this.master);
    o.start(t); o.stop(t + dur + 0.05);
  }

  burst(dur, freq, vol, type = 'lowpass', delay = 0) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + delay;
    const src = this.ctx.createBufferSource(); src.buffer = this.noise;
    const f = this.ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(f).connect(g).connect(this.master);
    src.start(t, Math.random()); src.stop(t + dur + 0.05);
  }

  haul(combo, golden) {
    const base = 392 * Math.pow(1.122, Math.min(combo - 1, 5));
    [1, 1.26, 1.5, 2].forEach((m, i) => this.tone(base * m, 0.22, 'triangle', 0.2, i * 0.06));
    if (golden) [2.52, 3, 4].forEach((m, i) => this.tone(base * m, 0.3, 'sine', 0.16, 0.26 + i * 0.07));
    this.burst(0.5, 1400, 0.22, 'bandpass');
  }
  tick(urgent) { this.tone(urgent ? 1320 : 880, 0.09, 'square', 0.1); }
  crash(power) { this.burst(0.45, 300, Math.min(0.6, 0.2 + power * 0.03)); this.tone(70, 0.3, 'sine', 0.3, 0, 40); }
  boost() { this.burst(0.7, 1800, 0.18, 'bandpass'); this.tone(180, 0.5, 'sawtooth', 0.08, 0, 520); }
  thunder(delay) { this.burst(2.6, 140, 0.6, 'lowpass', delay); this.burst(1.2, 400, 0.2, 'lowpass', delay); }
  go() { this.tone(660, 0.12, 'square', 0.12); this.tone(990, 0.3, 'square', 0.12, 0.13); }
  dayClear() { [523, 659, 784, 1047, 1319].forEach((f, i) => this.tone(f, 0.32, 'triangle', 0.2, i * 0.1)); }
  gameOver() { [440, 370, 311, 220].forEach((f, i) => this.tone(f, 0.5, 'sawtooth', 0.12, i * 0.22)); }
}
