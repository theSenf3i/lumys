import type { SeedRNG } from '../core/SeedRNG';
import {
  AudioResourceRegistry,
  type FootstepSurface,
  clampFinite,
  expRampSafe,
  initParam,
  linearRampSafe,
  safeDisconnect,
  setTargetSafe
} from './audioUtils';

const MIN_STEP_INTERVAL_SEC = 0.12;

interface FootstepBatch {
  readonly gainNode: GainNode;
  readonly registry: AudioResourceRegistry;
  activeVoices: number;
  retireAt: number;
}

export class Footsteps {
  private readonly ctx: AudioContext;
  private readonly outputBus: AudioNode;
  private readonly pinkNoiseBuffer: AudioBuffer;
  private readonly parentRegistry: AudioResourceRegistry;

  private rng: SeedRNG;
  private currentBatch: FootstepBatch;
  private readonly retiringBatches: FootstepBatch[] = [];
  private lastStepTime = -10.0;
  private disposed = false;

  constructor(
    ctx: AudioContext,
    outputBus: AudioNode,
    rng: SeedRNG,
    pinkNoiseBuffer: AudioBuffer,
    parentRegistry: AudioResourceRegistry
  ) {
    this.ctx = ctx;
    this.outputBus = outputBus;
    this.rng = rng;
    this.pinkNoiseBuffer = pinkNoiseBuffer;
    this.parentRegistry = parentRegistry;
    this.currentBatch = this.createBatch(ctx.currentTime);
  }

  private createBatch(now: number): FootstepBatch {
    const registry = new AudioResourceRegistry();
    const gainNode = this.ctx.createGain();
    initParam(gainNode.gain, 1.0, now);
    registry.trackNode(gainNode);
    this.parentRegistry.trackNode(gainNode);
    registry.trackParam(gainNode.gain);
    this.parentRegistry.trackParam(gainNode.gain);
    gainNode.connect(this.outputBus);
    return {
      gainNode,
      registry,
      activeVoices: 0,
      retireAt: 0
    };
  }

  public sweepRetiring(): void {
    if (this.disposed || this.retiringBatches.length === 0) {
      return;
    }
    const now = this.ctx.currentTime;
    for (let i = this.retiringBatches.length - 1; i >= 0; i--) {
      const batch = this.retiringBatches[i];
      if (now >= batch.retireAt) {
        batch.registry.disposeWithParent(this.parentRegistry);
        safeDisconnect(batch.gainNode);
        batch.activeVoices = 0;
        this.retiringBatches.splice(i, 1);
      }
    }
  }

  private trackNode<T extends AudioNode>(batch: FootstepBatch, node: T): T {
    batch.registry.trackNode(node);
    this.parentRegistry.trackNode(node);
    return node;
  }

  private trackSource<T extends AudioScheduledSourceNode>(
    batch: FootstepBatch,
    src: T
  ): T {
    batch.registry.trackSource(src);
    this.parentRegistry.trackSource(src);
    return src;
  }

  private untrackNode(batch: FootstepBatch, node: AudioNode): void {
    batch.registry.untrackNode(node);
    this.parentRegistry.untrackNode(node);
  }

  private untrackSource(batch: FootstepBatch, src: AudioScheduledSourceNode): void {
    batch.registry.untrackSource(src);
    this.parentRegistry.untrackSource(src);
  }

  public getActiveVoiceCount(): number {
    return this.currentBatch.activeVoices;
  }

  public trigger(
    surface: FootstepSurface,
    speedNorm = 0.65,
    waterDepth = 0.0
  ): boolean {
    if (this.disposed) {
      return false;
    }

    this.sweepRetiring();
    const now = this.ctx.currentTime;
    if (now - this.lastStepTime < MIN_STEP_INTERVAL_SEC) {
      return false;
    }
    this.lastStepTime = now;

    const spd = clampFinite(speedNorm, 0.2, 1.5, 0.65);
    const depth = clampFinite(waterDepth, 0.0, 1.0, 0.0);
    const pitchVar = this.rng.range(0.92, 1.08);
    const pan = this.rng.range(-0.14, 0.14);

    switch (surface) {
      case 'grass':
        this.playGrassStep(now, spd, pitchVar, pan);
        break;
      case 'earth':
        this.playEarthStep(now, spd, pitchVar, pan);
        break;
      case 'rock':
        this.playRockStep(now, spd, pitchVar, pan);
        break;
      case 'water':
        this.playWaterStep(now, spd, depth, pitchVar, pan);
        break;
      case 'swim':
        this.playSwimStroke(now, spd, pitchVar, pan);
        break;
    }

    return true;
  }

  private playGrassStep(
    now: number,
    spd: number,
    pitchVar: number,
    pan: number
  ): void {
    const batch = this.currentBatch;
    const dur = 0.125;
    const offset = this.rng.range(0, Math.max(0.2, this.pinkNoiseBuffer.duration - 0.25));

    const noise = this.trackSource(batch, this.ctx.createBufferSource());
    noise.buffer = this.pinkNoiseBuffer;

    const hpf = this.trackNode(batch, this.ctx.createBiquadFilter());
    hpf.type = 'highpass';
    initParam(hpf.frequency, 620 * pitchVar, now);

    const bpf = this.trackNode(batch, this.ctx.createBiquadFilter());
    bpf.type = 'bandpass';
    initParam(bpf.frequency, 1650 * pitchVar, now);
    initParam(bpf.Q, 0.75, now);

    const noiseEnv = this.trackNode(batch, this.ctx.createGain());
    const noisePeak = clampFinite(0.105 * spd, 0.02, 0.24, 0.075);
    initParam(noiseEnv.gain, 0.0001, now);
    linearRampSafe(noiseEnv.gain, noisePeak, now + 0.014, noisePeak);
    expRampSafe(noiseEnv.gain, 0.0001, now + dur, 0.0001);

    const thump = this.trackSource(batch, this.ctx.createOscillator());
    thump.type = 'sine';
    initParam(thump.frequency, 78 * pitchVar, now);
    expRampSafe(thump.frequency, 42, now + 0.055, 25);

    const thumpEnv = this.trackNode(batch, this.ctx.createGain());
    const thumpPeak = clampFinite(0.055 * spd, 0.01, 0.14, 0.04);
    initParam(thumpEnv.gain, 0.0001, now);
    linearRampSafe(thumpEnv.gain, thumpPeak, now + 0.008, thumpPeak);
    expRampSafe(thumpEnv.gain, 0.0001, now + 0.068, 0.0001);

    const panner = this.trackNode(batch, this.ctx.createStereoPanner());
    initParam(panner.pan, pan, now);

    noise.connect(hpf);
    hpf.connect(bpf);
    bpf.connect(noiseEnv);
    noiseEnv.connect(panner);

    thump.connect(thumpEnv);
    thumpEnv.connect(panner);
    panner.connect(batch.gainNode);

    batch.activeVoices++;
    let cleaned = false;
    const cleanup = (): void => {
      if (cleaned) return;
      cleaned = true;
      batch.activeVoices = Math.max(0, batch.activeVoices - 1);
      safeDisconnect(noise);
      safeDisconnect(hpf);
      safeDisconnect(bpf);
      safeDisconnect(noiseEnv);
      safeDisconnect(thump);
      safeDisconnect(thumpEnv);
      safeDisconnect(panner);
      this.untrackSource(batch, noise);
      this.untrackSource(batch, thump);
      this.untrackNode(batch, hpf);
      this.untrackNode(batch, bpf);
      this.untrackNode(batch, noiseEnv);
      this.untrackNode(batch, thumpEnv);
      this.untrackNode(batch, panner);
    };

    noise.onended = cleanup;
    noise.start(now, offset, dur + 0.02);
    thump.start(now);
    thump.stop(now + 0.08);
  }

  private playEarthStep(
    now: number,
    spd: number,
    pitchVar: number,
    pan: number
  ): void {
    const batch = this.currentBatch;
    const dur = 0.09;
    const offset = this.rng.range(0, Math.max(0.2, this.pinkNoiseBuffer.duration - 0.2));

    const noise = this.trackSource(batch, this.ctx.createBufferSource());
    noise.buffer = this.pinkNoiseBuffer;

    const bpf = this.trackNode(batch, this.ctx.createBiquadFilter());
    bpf.type = 'bandpass';
    initParam(bpf.frequency, 720 * pitchVar, now);
    initParam(bpf.Q, 1.05, now);

    const noiseEnv = this.trackNode(batch, this.ctx.createGain());
    const noisePeak = clampFinite(0.095 * spd, 0.02, 0.22, 0.07);
    initParam(noiseEnv.gain, 0.0001, now);
    linearRampSafe(noiseEnv.gain, noisePeak, now + 0.011, noisePeak);
    expRampSafe(noiseEnv.gain, 0.0001, now + dur, 0.0001);

    const thud = this.trackSource(batch, this.ctx.createOscillator());
    thud.type = 'sine';
    initParam(thud.frequency, 102 * pitchVar, now);
    expRampSafe(thud.frequency, 44, now + 0.065, 28);

    const thudEnv = this.trackNode(batch, this.ctx.createGain());
    const thudPeak = clampFinite(0.10 * spd, 0.02, 0.22, 0.07);
    initParam(thudEnv.gain, 0.0001, now);
    linearRampSafe(thudEnv.gain, thudPeak, now + 0.007, thudPeak);
    expRampSafe(thudEnv.gain, 0.0001, now + 0.078, 0.0001);

    const panner = this.trackNode(batch, this.ctx.createStereoPanner());
    initParam(panner.pan, pan, now);

    noise.connect(bpf);
    bpf.connect(noiseEnv);
    noiseEnv.connect(panner);
    thud.connect(thudEnv);
    thudEnv.connect(panner);
    panner.connect(batch.gainNode);

    batch.activeVoices++;
    let cleaned = false;
    const cleanup = (): void => {
      if (cleaned) return;
      cleaned = true;
      batch.activeVoices = Math.max(0, batch.activeVoices - 1);
      safeDisconnect(noise);
      safeDisconnect(bpf);
      safeDisconnect(noiseEnv);
      safeDisconnect(thud);
      safeDisconnect(thudEnv);
      safeDisconnect(panner);
      this.untrackSource(batch, noise);
      this.untrackSource(batch, thud);
      this.untrackNode(batch, bpf);
      this.untrackNode(batch, noiseEnv);
      this.untrackNode(batch, thudEnv);
      this.untrackNode(batch, panner);
    };

    noise.onended = cleanup;
    noise.start(now, offset, dur + 0.02);
    thud.start(now);
    thud.stop(now + 0.085);
  }

  private playRockStep(
    now: number,
    spd: number,
    pitchVar: number,
    pan: number
  ): void {
    const batch = this.currentBatch;
    const dur = 0.055;
    const offset = this.rng.range(0, Math.max(0.2, this.pinkNoiseBuffer.duration - 0.15));

    const noise = this.trackSource(batch, this.ctx.createBufferSource());
    noise.buffer = this.pinkNoiseBuffer;

    const bpfMain = this.trackNode(batch, this.ctx.createBiquadFilter());
    bpfMain.type = 'bandpass';
    initParam(bpfMain.frequency, 1380 * pitchVar, now);
    initParam(bpfMain.Q, 2.0, now);

    const bpfTransient = this.trackNode(batch, this.ctx.createBiquadFilter());
    bpfTransient.type = 'bandpass';
    initParam(bpfTransient.frequency, 2350 * pitchVar, now);
    initParam(bpfTransient.Q, 2.4, now);

    const mainEnv = this.trackNode(batch, this.ctx.createGain());
    const mainPeak = clampFinite(0.105 * spd, 0.02, 0.24, 0.075);
    initParam(mainEnv.gain, 0.0001, now);
    linearRampSafe(mainEnv.gain, mainPeak, now + 0.005, mainPeak);
    expRampSafe(mainEnv.gain, 0.0001, now + dur, 0.0001);

    const transientEnv = this.trackNode(batch, this.ctx.createGain());
    const transPeak = clampFinite(0.042 * spd, 0.008, 0.12, 0.032);
    initParam(transientEnv.gain, 0.0001, now);
    linearRampSafe(transientEnv.gain, transPeak, now + 0.004, transPeak);
    expRampSafe(transientEnv.gain, 0.0001, now + 0.026, 0.0001);

    const stoneBody = this.trackSource(batch, this.ctx.createOscillator());
    stoneBody.type = 'sine';
    initParam(stoneBody.frequency, 142 * pitchVar, now);
    expRampSafe(stoneBody.frequency, 62, now + 0.048, 35);

    const bodyEnv = this.trackNode(batch, this.ctx.createGain());
    const bodyPeak = clampFinite(0.08 * spd, 0.01, 0.18, 0.055);
    initParam(bodyEnv.gain, 0.0001, now);
    linearRampSafe(bodyEnv.gain, bodyPeak, now + 0.004, bodyPeak);
    expRampSafe(bodyEnv.gain, 0.0001, now + 0.052, 0.0001);

    const panner = this.trackNode(batch, this.ctx.createStereoPanner());
    initParam(panner.pan, pan, now);

    noise.connect(bpfMain);
    noise.connect(bpfTransient);
    bpfMain.connect(mainEnv);
    bpfTransient.connect(transientEnv);
    mainEnv.connect(panner);
    transientEnv.connect(panner);

    stoneBody.connect(bodyEnv);
    bodyEnv.connect(panner);
    panner.connect(batch.gainNode);

    batch.activeVoices++;
    let cleaned = false;
    const cleanup = (): void => {
      if (cleaned) return;
      cleaned = true;
      batch.activeVoices = Math.max(0, batch.activeVoices - 1);
      safeDisconnect(noise);
      safeDisconnect(bpfMain);
      safeDisconnect(bpfTransient);
      safeDisconnect(mainEnv);
      safeDisconnect(transientEnv);
      safeDisconnect(stoneBody);
      safeDisconnect(bodyEnv);
      safeDisconnect(panner);
      this.untrackSource(batch, noise);
      this.untrackSource(batch, stoneBody);
      this.untrackNode(batch, bpfMain);
      this.untrackNode(batch, bpfTransient);
      this.untrackNode(batch, mainEnv);
      this.untrackNode(batch, transientEnv);
      this.untrackNode(batch, bodyEnv);
      this.untrackNode(batch, panner);
    };

    noise.onended = cleanup;
    noise.start(now, offset, dur + 0.02);
    stoneBody.start(now);
    stoneBody.stop(now + 0.06);
  }

  private playWaterStep(
    now: number,
    spd: number,
    waterDepth: number,
    pitchVar: number,
    pan: number
  ): void {
    const batch = this.currentBatch;
    const dFactor = clampFinite(waterDepth / 0.75, 0.15, 1.0, 0.45);
    const splashDur = 0.19 + 0.17 * dFactor;
    const offset = this.rng.range(0, Math.max(0.3, this.pinkNoiseBuffer.duration - 0.45));

    const splashNoise = this.trackSource(batch, this.ctx.createBufferSource());
    splashNoise.buffer = this.pinkNoiseBuffer;

    const splashBpf = this.trackNode(batch, this.ctx.createBiquadFilter());
    splashBpf.type = 'bandpass';
    initParam(splashBpf.frequency, 1420 * pitchVar, now);
    initParam(splashBpf.Q, 0.8, now);
    expRampSafe(splashBpf.frequency, 480 * pitchVar, now + splashDur, 200);

    const splashEnv = this.trackNode(batch, this.ctx.createGain());
    const splashPeak = clampFinite(0.135 * spd * (0.55 + 0.45 * dFactor), 0.02, 0.28, 0.10);
    initParam(splashEnv.gain, 0.0001, now);
    linearRampSafe(splashEnv.gain, splashPeak, now + 0.022, splashPeak);
    expRampSafe(splashEnv.gain, 0.0001, now + splashDur, 0.0001);

    const waveDur = 0.12 + 0.1 * dFactor;
    const waveOsc = this.trackSource(batch, this.ctx.createOscillator());
    waveOsc.type = 'sine';
    initParam(waveOsc.frequency, 138 * pitchVar, now);
    expRampSafe(waveOsc.frequency, 52, now + waveDur, 30);

    const waveEnv = this.trackNode(batch, this.ctx.createGain());
    const wavePeak = clampFinite(0.12 * spd * (0.6 + 0.4 * dFactor), 0.02, 0.24, 0.08);
    initParam(waveEnv.gain, 0.0001, now);
    linearRampSafe(waveEnv.gain, wavePeak, now + 0.012, wavePeak);
    expRampSafe(waveEnv.gain, 0.0001, now + waveDur, 0.0001);

    const panner = this.trackNode(batch, this.ctx.createStereoPanner());
    initParam(panner.pan, pan, now);

    splashNoise.connect(splashBpf);
    splashBpf.connect(splashEnv);
    splashEnv.connect(panner);
    waveOsc.connect(waveEnv);
    waveEnv.connect(panner);
    panner.connect(batch.gainNode);

    batch.activeVoices++;
    let cleaned = false;
    const cleanupSplash = (): void => {
      if (cleaned) return;
      cleaned = true;
      batch.activeVoices = Math.max(0, batch.activeVoices - 1);
      safeDisconnect(splashNoise);
      safeDisconnect(splashBpf);
      safeDisconnect(splashEnv);
      safeDisconnect(waveOsc);
      safeDisconnect(waveEnv);
      safeDisconnect(panner);
      this.untrackSource(batch, splashNoise);
      this.untrackSource(batch, waveOsc);
      this.untrackNode(batch, splashBpf);
      this.untrackNode(batch, splashEnv);
      this.untrackNode(batch, waveEnv);
      this.untrackNode(batch, panner);
    };

    splashNoise.onended = cleanupSplash;
    splashNoise.start(now, offset, splashDur + 0.02);
    waveOsc.start(now);
    waveOsc.stop(now + waveDur + 0.02);

    // Droplet pings for shallow/deeper wading
    if (waterDepth > 0.12) {
      const dropletCount = waterDepth > 0.35 ? 3 : 2;
      for (let i = 0; i < dropletCount; i++) {
        const t0 = now + 0.045 + i * this.rng.range(0.038, 0.068);
        const dropDur = 0.042;
        const dropFreq = this.rng.range(1650, 2650);

        const dropOsc = this.trackSource(batch, this.ctx.createOscillator());
        dropOsc.type = 'sine';
        initParam(dropOsc.frequency, dropFreq, t0);
        expRampSafe(dropOsc.frequency, dropFreq * 1.15, t0 + dropDur, 800);

        const dropEnv = this.trackNode(batch, this.ctx.createGain());
        const dropAmp = clampFinite(0.022 * dFactor, 0.004, 0.045, 0.016);
        initParam(dropEnv.gain, 0.0001, t0);
        linearRampSafe(dropEnv.gain, dropAmp, t0 + 0.004, dropAmp);
        expRampSafe(dropEnv.gain, 0.0001, t0 + dropDur, 0.0001);

        const dropPan = this.trackNode(batch, this.ctx.createStereoPanner());
        initParam(dropPan.pan, clampFinite(pan + this.rng.range(-0.25, 0.25), -0.6, 0.6, 0), t0);

        dropOsc.connect(dropEnv);
        dropEnv.connect(dropPan);
        dropPan.connect(batch.gainNode);

        batch.activeVoices++;
        let dropCleaned = false;
        dropOsc.onended = (): void => {
          if (dropCleaned) return;
          dropCleaned = true;
          batch.activeVoices = Math.max(0, batch.activeVoices - 1);
          safeDisconnect(dropOsc);
          safeDisconnect(dropEnv);
          safeDisconnect(dropPan);
          this.untrackSource(batch, dropOsc);
          this.untrackNode(batch, dropEnv);
          this.untrackNode(batch, dropPan);
        };

        dropOsc.start(t0);
        dropOsc.stop(t0 + dropDur + 0.015);
      }
    }
  }

  private playSwimStroke(
    now: number,
    spd: number,
    pitchVar: number,
    pan: number
  ): void {
    const batch = this.currentBatch;
    const dur = 0.42;
    const offset = this.rng.range(0, Math.max(0.4, this.pinkNoiseBuffer.duration - 0.6));

    const swooshNoise = this.trackSource(batch, this.ctx.createBufferSource());
    swooshNoise.buffer = this.pinkNoiseBuffer;

    const swooshLpf = this.trackNode(batch, this.ctx.createBiquadFilter());
    swooshLpf.type = 'lowpass';
    initParam(swooshLpf.frequency, 580 * pitchVar, now);
    initParam(swooshLpf.Q, 0.9, now);
    expRampSafe(swooshLpf.frequency, 210 * pitchVar, now + dur, 140);

    const swooshEnv = this.trackNode(batch, this.ctx.createGain());
    const swooshPeak = clampFinite(0.115 * spd, 0.025, 0.22, 0.085);
    initParam(swooshEnv.gain, 0.0001, now);
    linearRampSafe(swooshEnv.gain, swooshPeak, now + 0.095, swooshPeak);
    expRampSafe(swooshEnv.gain, 0.0001, now + dur, 0.0001);

    const swellOsc = this.trackSource(batch, this.ctx.createOscillator());
    swellOsc.type = 'sine';
    initParam(swellOsc.frequency, 96 * pitchVar, now);
    expRampSafe(swellOsc.frequency, 52, now + 0.26, 36);

    const swellEnv = this.trackNode(batch, this.ctx.createGain());
    const swellPeak = clampFinite(0.068 * spd, 0.015, 0.14, 0.05);
    initParam(swellEnv.gain, 0.0001, now);
    linearRampSafe(swellEnv.gain, swellPeak, now + 0.065, swellPeak);
    expRampSafe(swellEnv.gain, 0.0001, now + 0.28, 0.0001);

    const panner = this.trackNode(batch, this.ctx.createStereoPanner());
    initParam(panner.pan, clampFinite(pan * 1.4, -0.35, 0.35, 0), now);

    swooshNoise.connect(swooshLpf);
    swooshLpf.connect(swooshEnv);
    swooshEnv.connect(panner);
    swellOsc.connect(swellEnv);
    swellEnv.connect(panner);
    panner.connect(batch.gainNode);

    batch.activeVoices++;
    let cleaned = false;
    const cleanup = (): void => {
      if (cleaned) return;
      cleaned = true;
      batch.activeVoices = Math.max(0, batch.activeVoices - 1);
      safeDisconnect(swooshNoise);
      safeDisconnect(swooshLpf);
      safeDisconnect(swooshEnv);
      safeDisconnect(swellOsc);
      safeDisconnect(swellEnv);
      safeDisconnect(panner);
      this.untrackSource(batch, swooshNoise);
      this.untrackSource(batch, swellOsc);
      this.untrackNode(batch, swooshLpf);
      this.untrackNode(batch, swooshEnv);
      this.untrackNode(batch, swellEnv);
      this.untrackNode(batch, panner);
    };

    swooshNoise.onended = cleanup;
    swooshNoise.start(now, offset, dur + 0.03);
    swellOsc.start(now);
    swellOsc.stop(now + 0.30);
  }

  public reset(nextRng: SeedRNG): void {
    if (this.disposed) {
      return;
    }
    this.rng = nextRng;
    const now = this.ctx.currentTime;
    this.sweepRetiring();
    const retiring = this.currentBatch;
    setTargetSafe(retiring.gainNode.gain, 0.0001, now, 0.03, 0.0001);
    retiring.retireAt = now + 0.20;
    this.retiringBatches.push(retiring);
    this.currentBatch = this.createBatch(now);
    this.lastStepTime = -10.0;
  }

  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    for (const batch of this.retiringBatches) {
      batch.registry.disposeWithParent(this.parentRegistry);
      safeDisconnect(batch.gainNode);
      batch.activeVoices = 0;
    }
    this.retiringBatches.length = 0;
    this.currentBatch.registry.disposeWithParent(this.parentRegistry);
    safeDisconnect(this.currentBatch.gainNode);
    this.currentBatch.activeVoices = 0;
  }
}
