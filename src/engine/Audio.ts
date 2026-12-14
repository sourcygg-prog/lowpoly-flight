import { clamp } from './math';

export interface AudioState {
  spool: number;
  thrustFrac: number;
  afterburner: number;
  airspeed: number;
  stallWarning: boolean;
  engineRunning: boolean;
  jet: 'fighter' | 'airliner';
  cockpit: boolean;
  paused: boolean;
}

/**
 * Fully procedural Web Audio: turbine whine, jet roar, afterburner rumble, wind,
 * stall warning and touchdown thump. No audio files are loaded. The context is created
 * and resumed on the first user gesture (required by iOS Safari).
 */
export class AudioEngine {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private tone!: BiquadFilterNode;
  private roarGain!: GainNode;
  private roarFilter!: BiquadFilterNode;
  private whineGain!: GainNode;
  private whine1!: OscillatorNode;
  private whine2!: OscillatorNode;
  private whineFilter!: BiquadFilterNode;
  private abGain!: GainNode;
  private abFilter!: BiquadFilterNode;
  private windGain!: GainNode;
  private windFilter!: BiquadFilterNode;
  private warnGain!: GainNode;
  private warnOsc!: OscillatorNode;
  private noise!: AudioBuffer;
  private volume = 0.8;

  get ready(): boolean {
    return this.ctx !== null && this.ctx.state === 'running';
  }

  unlock(): void {
    if (this.ctx) {
      if (this.ctx.state !== 'running') void this.ctx.resume();
      return;
    }
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    const ctx = new Ctor();
    this.ctx = ctx;
    this.build(ctx);
    void ctx.resume();
  }

  setVolume(v: number): void {
    this.volume = clamp(v, 0, 1);
    if (this.ctx) this.master.gain.setTargetAtTime(this.volume * 0.9, this.ctx.currentTime, 0.05);
  }

  suspend(): void {
    if (this.ctx && this.ctx.state === 'running') void this.ctx.suspend();
  }

  resume(): void {
    if (this.ctx && this.ctx.state === 'suspended') void this.ctx.resume();
  }

  private build(ctx: AudioContext): void {
    // 2 s of white noise shared by all noise sources
    const len = ctx.sampleRate * 2;
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = this.noise.getChannelData(0);
    let b = 0;
    for (let i = 0; i < len; i += 1) {
      // lightly pinked noise (one-pole) for a less hissy base
      const w = Math.random() * 2 - 1;
      b = 0.97 * b + 0.03 * w;
      data[i] = w * 0.55 + b * 3.2;
    }

    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 4;
    comp.connect(ctx.destination);
    this.tone = ctx.createBiquadFilter();
    this.tone.type = 'lowpass';
    this.tone.frequency.value = 18000;
    this.tone.connect(comp);
    this.master = ctx.createGain();
    this.master.gain.value = this.volume * 0.9;
    this.master.connect(this.tone);

    const noiseSrc = (rate = 1): AudioBufferSourceNode => {
      const s = ctx.createBufferSource();
      s.buffer = this.noise;
      s.loop = true;
      s.playbackRate.value = rate;
      s.start(0, Math.random() * 1.5);
      return s;
    };

    // jet roar
    this.roarFilter = ctx.createBiquadFilter();
    this.roarFilter.type = 'lowpass';
    this.roarFilter.frequency.value = 300;
    this.roarFilter.Q.value = 0.4;
    this.roarGain = ctx.createGain();
    this.roarGain.gain.value = 0;
    noiseSrc(1).connect(this.roarFilter).connect(this.roarGain).connect(this.master);

    // turbine whine (two detuned oscillators through a band-pass)
    this.whineFilter = ctx.createBiquadFilter();
    this.whineFilter.type = 'bandpass';
    this.whineFilter.Q.value = 3;
    this.whineGain = ctx.createGain();
    this.whineGain.gain.value = 0;
    this.whine1 = ctx.createOscillator();
    this.whine1.type = 'sawtooth';
    this.whine2 = ctx.createOscillator();
    this.whine2.type = 'triangle';
    this.whine1.connect(this.whineFilter);
    this.whine2.connect(this.whineFilter);
    this.whineFilter.connect(this.whineGain).connect(this.master);
    this.whine1.start();
    this.whine2.start();

    // afterburner: deep rumble with a crackle band
    this.abFilter = ctx.createBiquadFilter();
    this.abFilter.type = 'lowpass';
    this.abFilter.frequency.value = 520;
    this.abGain = ctx.createGain();
    this.abGain.gain.value = 0;
    noiseSrc(0.6).connect(this.abFilter).connect(this.abGain).connect(this.master);

    // wind
    this.windFilter = ctx.createBiquadFilter();
    this.windFilter.type = 'bandpass';
    this.windFilter.Q.value = 0.8;
    this.windFilter.frequency.value = 500;
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0;
    noiseSrc(1.3).connect(this.windFilter).connect(this.windGain).connect(this.master);

    // stall warning tone
    this.warnOsc = ctx.createOscillator();
    this.warnOsc.type = 'square';
    this.warnOsc.frequency.value = 820;
    const warnFilter = ctx.createBiquadFilter();
    warnFilter.type = 'lowpass';
    warnFilter.frequency.value = 2400;
    this.warnGain = ctx.createGain();
    this.warnGain.gain.value = 0;
    this.warnOsc.connect(warnFilter).connect(this.warnGain).connect(this.master);
    this.warnOsc.start();
  }

  update(s: AudioState): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const t = ctx.currentTime;
    const k = 0.08;
    const mute = s.paused ? 0 : 1;
    const fighter = s.jet === 'fighter';
    const spool = s.spool;

    const whineBase = fighter ? 420 : 260;
    const f = whineBase + spool * (fighter ? 2300 : 1500);
    this.whine1.frequency.setTargetAtTime(f, t, 0.12);
    this.whine2.frequency.setTargetAtTime(f * 1.503, t, 0.12);
    this.whineFilter.frequency.setTargetAtTime(f * 1.2, t, 0.12);
    this.whineGain.gain.setTargetAtTime(mute * clamp(spool * 1.3, 0, 1) * (fighter ? 0.05 : 0.07), t, k);

    const roar = s.engineRunning || spool > 0.05 ? 0.12 + 0.88 * s.thrustFrac : 0;
    this.roarFilter.frequency.setTargetAtTime(220 + spool * (fighter ? 2600 : 1700), t, 0.15);
    this.roarGain.gain.setTargetAtTime(mute * roar * spool * (fighter ? 0.55 : 0.48), t, k);

    this.abFilter.frequency.setTargetAtTime(380 + s.afterburner * 600, t, 0.1);
    this.abGain.gain.setTargetAtTime(mute * s.afterburner * 0.75, t, 0.1);

    const v = s.airspeed;
    this.windFilter.frequency.setTargetAtTime(350 + v * 6, t, 0.2);
    this.windGain.gain.setTargetAtTime(mute * clamp((v / 220) ** 2, 0, 0.55) * 0.5, t, 0.2);

    const on = s.stallWarning && !s.paused && (t * 7) % 1 < 0.55;
    this.warnGain.gain.setTargetAtTime(on ? 0.06 : 0, t, 0.008);

    this.tone.frequency.setTargetAtTime(s.cockpit ? 2600 : 18000, t, 0.1);
  }

  /** Short thump + tyre chirp, intensity 0..1. */
  touchdown(intensity: number): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 180;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.9 * intensity + 0.15, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.45);
    src.connect(lp).connect(g).connect(this.master);
    src.start(t, Math.random());
    src.stop(t + 0.5);

    const chirp = ctx.createBufferSource();
    chirp.buffer = this.noise;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 2200;
    bp.Q.value = 4;
    const g2 = ctx.createGain();
    g2.gain.setValueAtTime(0, t);
    g2.gain.linearRampToValueAtTime(0.25 + 0.25 * intensity, t + 0.02);
    g2.gain.exponentialRampToValueAtTime(0.001, t + 0.28);
    chirp.connect(bp).connect(g2).connect(this.master);
    chirp.start(t, Math.random());
    chirp.stop(t + 0.3);
  }

  /** Low impact for crashes. */
  impact(): void {
    this.touchdown(1);
  }
}
