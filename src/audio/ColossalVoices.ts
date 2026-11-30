import * as THREE from 'three';
import type {
  ColossalBase,
  ColossalSpecies,
  ColossalState
} from '../colossals/ColossalBase';
import type { SeedRNG } from '../core/SeedRNG';
import {
  type AudioColossalEmitterSnapshot,
  AudioResourceRegistry,
  clampFinite,
  expRampSafe,
  initParam,
  linearRampSafe,
  safeDisconnect,
  setTargetSafe
} from './audioUtils';

interface ColossalEmitter {
  readonly id: string;
  readonly species: ColossalSpecies;
  readonly isTemporary: boolean;
  readonly panner: PannerNode;
  readonly distanceLpf: BiquadFilterNode;
  readonly focusGain: GainNode;
  readonly stateGain: GainNode;
  readonly registry: AudioResourceRegistry;
  state: ColossalState;
  lastDistance: number;
  lastLpfHz: number;
  lastFocusGain: number;
  lastFocused: boolean;
  lastState: ColossalState;
  nextCallSec: number;
  activeVoices: number;
  // DeepLeviathan continuous surface surge
  surgeBrownSource?: AudioBufferSourceNode;
  surgePinkSource?: AudioBufferSourceNode;
  surgeLpf?: BiquadFilterNode;
  surgeBpf?: BiquadFilterNode;
  surgeGain?: GainNode;
}

interface RetiringColossalEmitter {
  readonly emitter: ColossalEmitter;
  readonly retireAt: number;
}

export class ColossalVoices {
  private readonly ctx: AudioContext;
  private readonly outputBus: AudioNode;
  private readonly pinkNoiseBuffer: AudioBuffer;
  private readonly brownNoiseBuffer: AudioBuffer;
  private readonly parentRegistry: AudioResourceRegistry;

  private rng: SeedRNG;
  private readonly emitters = new Map<string, ColossalEmitter>();
  private readonly retiringEmitters: RetiringColossalEmitter[] = [];
  private readonly registry = new AudioResourceRegistry();

  private focusTargetId: string | null = null;
  private focused = false;
  private tempCounter = 0;
  private disposed = false;

  private readonly tmpHeadPos = new THREE.Vector3();
  private readonly tmpVel = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();

  constructor(
    ctx: AudioContext,
    outputBus: AudioNode,
    rng: SeedRNG,
    pinkNoiseBuffer: AudioBuffer,
    brownNoiseBuffer: AudioBuffer,
    parentRegistry: AudioResourceRegistry
  ) {
    this.ctx = ctx;
    this.outputBus = outputBus;
    this.rng = rng;
    this.pinkNoiseBuffer = pinkNoiseBuffer;
    this.brownNoiseBuffer = brownNoiseBuffer;
    this.parentRegistry = parentRegistry;
  }

  public setFocusTarget(colossalId: string | null, focused: boolean): void {
    this.focusTargetId = colossalId;
    this.focused = focused && colossalId !== null;
  }

  public getActiveVoiceCount(): number {
    let total = 0;
    for (const emitter of this.emitters.values()) {
      total += emitter.activeVoices;
    }
    return total;
  }

  public getEmitterCount(): number {
    return this.emitters.size;
  }

  public getTimerCount(): number {
    return this.registry.getTimerCount();
  }

  private retireEmitter(emitter: ColossalEmitter, now: number): void {
    setTargetSafe(emitter.stateGain.gain, 0.0001, now, 0.045, 0.0001);
    this.retiringEmitters.push({
      emitter,
      retireAt: now + 0.24
    });
  }

  private sweepRetiringEmitters(now: number): void {
    for (let i = this.retiringEmitters.length - 1; i >= 0; i--) {
      const item = this.retiringEmitters[i];
      if (now >= item.retireAt) {
        this.disposeEmitter(item.emitter);
        this.retiringEmitters.splice(i, 1);
      }
    }
  }

  public update(
    dt: number,
    playerPos: THREE.Vector3,
    colossals: readonly ColossalBase[]
  ): void {
    if (this.disposed) {
      return;
    }

    const safeDt = clampFinite(dt, 0.0, 0.1, 1 / 60);
    const now = this.ctx.currentTime;
    this.sweepRetiringEmitters(now);
    const seenIds = new Set<string>();

    for (let i = 0; i < colossals.length; i++) {
      const colossal = colossals[i];
      if (colossal.isDisposed()) {
        continue;
      }

      seenIds.add(colossal.id);
      let emitter = this.emitters.get(colossal.id);
      if (!emitter) {
        emitter = this.createEmitter(colossal.id, colossal.species, false, colossal);
        this.emitters.set(colossal.id, emitter);
      }

      colossal.getHeadPosition(this.tmpHeadPos);
      if (
        !Number.isFinite(this.tmpHeadPos.x) ||
        !Number.isFinite(this.tmpHeadPos.y) ||
        !Number.isFinite(this.tmpHeadPos.z)
      ) {
        colossal.getPosition(this.tmpHeadPos);
      }

      const hx = clampFinite(this.tmpHeadPos.x, -4096, 4096, 0);
      const hy = clampFinite(this.tmpHeadPos.y, -256, 2048, 40);
      const hz = clampFinite(this.tmpHeadPos.z, -4096, 4096, 0);

      setTargetSafe(emitter.panner.positionX, hx, now, 0.05, hx);
      setTargetSafe(emitter.panner.positionY, hy, now, 0.05, hy);
      setTargetSafe(emitter.panner.positionZ, hz, now, 0.05, hz);

      const dist = clampFinite(
        Math.hypot(hx - playerPos.x, hy - playerPos.y, hz - playerPos.z),
        1.0,
        4096,
        350
      );
      const lpfCutoff = clampFinite(4200.0 * Math.exp(-dist / 520.0), 180.0, 4200.0, 1200.0);
      setTargetSafe(emitter.distanceLpf.frequency, lpfCutoff, now, 0.12, 1200.0);

      const isTargetFocused = this.focused && this.focusTargetId === colossal.id;
      const targetFocus = isTargetFocused ? 1.45 : 1.0;
      setTargetSafe(emitter.focusGain.gain, targetFocus, now, 0.18, 1.0);

      const currentState = colossal.getState();
      const targetStateGain = currentState === 'departing' ? 0.15 : 1.0;
      setTargetSafe(emitter.stateGain.gain, targetStateGain, now, 0.35, 1.0);

      emitter.state = currentState;
      emitter.lastDistance = dist;
      emitter.lastLpfHz = lpfCutoff;
      emitter.lastFocusGain = targetFocus;
      emitter.lastFocused = isTargetFocused;

      // Update DeepLeviathan hydrodynamic surge
      if (
        colossal.species === 'deep_leviathan' &&
        emitter.surgeGain &&
        emitter.surgeLpf &&
        emitter.surgeBpf
      ) {
        const activity = clampFinite(colossal.getSurfaceActivity(), 0.0, 1.0, 0.0);
        setTargetSafe(emitter.surgeLpf.frequency, 95 + 260 * activity, now, 0.22, 120);
        setTargetSafe(emitter.surgeBpf.frequency, 280 + 520 * activity, now, 0.22, 340);
        setTargetSafe(
          emitter.surgeGain.gain,
          clampFinite(activity * 0.28, 0.0001, 0.32, 0.0001),
          now,
          0.25,
          0.0001
        );
      }

      // Autonomous vocal scheduling
      const enteredGaze = emitter.lastState !== 'gazing' && currentState === 'gazing';
      emitter.lastState = currentState;

      if (currentState !== 'departing') {
        emitter.nextCallSec -= safeDt;
        if (enteredGaze || emitter.nextCallSec <= 0) {
          colossal.getVelocity(this.tmpVel);
          this.tmpDir.set(hx - playerPos.x, hy - playerPos.y, hz - playerPos.z);
          const radialVel =
            dist > 1e-3
              ? clampFinite(this.tmpVel.dot(this.tmpDir) / dist, -30, 30, 0)
              : 0;

          this.synthesizeSpeciesPhrase(emitter, radialVel);
          emitter.nextCallSec = this.rng.range(11.0, 23.0);
        }
      }
    }

    // Retire emitters whose Colossals departed/disposed (keep active temporary QA emitters)
    for (const [id, emitter] of this.emitters) {
      if (!emitter.isTemporary && !seenIds.has(id)) {
        this.retireEmitter(emitter, now);
        this.emitters.delete(id);
      }
    }
  }

  public triggerPhrase(
    species: ColossalSpecies,
    listenerPos: THREE.Vector3,
    listenerForward: THREE.Vector3
  ): boolean {
    if (this.disposed) {
      return false;
    }

    // Prefer an existing live emitter of this species
    for (const emitter of this.emitters.values()) {
      if (!emitter.isTemporary && emitter.species === species) {
        this.synthesizeSpeciesPhrase(emitter, 0);
        return true;
      }
    }

    // Otherwise spawn a temporary 3D emitter 140m ahead of camera
    const fwd = this.tmpDir.copy(listenerForward);
    if (fwd.lengthSq() < 1e-6) {
      fwd.set(0, 0, -1);
    } else {
      fwd.normalize();
    }

    const tx = clampFinite(listenerPos.x + fwd.x * 140.0, -4096, 4096, 0);
    const ty = clampFinite(listenerPos.y + fwd.y * 140.0 + 18.0, 4, 1024, 24);
    const tz = clampFinite(listenerPos.z + fwd.z * 140.0, -4096, 4096, -140);
    const lpf = clampFinite(4200.0 * Math.exp(-140.0 / 520.0), 180, 4200, 3200);

    const tempId = `qa_temp_${species}_${++this.tempCounter}`;
    const emitter = this.createEmitter(
      tempId,
      species,
      true,
      undefined,
      this.tmpHeadPos.set(tx, ty, tz),
      lpf
    );
    emitter.lastDistance = 140.0;
    emitter.lastLpfHz = lpf;

    this.emitters.set(tempId, emitter);
    const phraseDur = this.synthesizeSpeciesPhrase(emitter, 0);

    this.registry.setTimeoutSafe(() => {
      if (this.disposed) return;
      const current = this.emitters.get(tempId);
      if (current) {
        this.retireEmitter(current, this.ctx.currentTime);
        this.emitters.delete(tempId);
      }
    }, Math.ceil((phraseDur + 1.0) * 1000));

    return true;
  }

  public getSnapshots(): AudioColossalEmitterSnapshot[] {
    const out: AudioColossalEmitterSnapshot[] = [];
    for (const e of this.emitters.values()) {
      out.push({
        id: e.id,
        species: e.species,
        state: e.state,
        distance: e.lastDistance,
        lpfCutoffHz: e.lastLpfHz,
        focusGain: e.lastFocusGain,
        focused: e.lastFocused
      });
    }
    return out;
  }

  private createEmitter(
    id: string,
    species: ColossalSpecies,
    isTemporary: boolean,
    colossal?: ColossalBase,
    initialPos?: THREE.Vector3,
    initialLpfHz?: number
  ): ColossalEmitter {
    const now = this.ctx.currentTime;
    const emitterReg = new AudioResourceRegistry();

    const panner = emitterReg.trackPanner(this.ctx.createPanner());
    this.parentRegistry.trackPanner(panner);
    panner.panningModel = 'HRTF';
    panner.distanceModel = 'inverse';
    panner.refDistance = 75.0;
    panner.maxDistance = 2200.0;
    panner.rolloffFactor = 0.9;
    panner.coneInnerAngle = 360;
    panner.coneOuterAngle = 360;

    let initX = 0;
    let initY = 30;
    let initZ = -140;
    if (initialPos) {
      initX = initialPos.x;
      initY = initialPos.y;
      initZ = initialPos.z;
    } else if (colossal) {
      colossal.getHeadPosition(this.tmpHeadPos);
      if (
        !Number.isFinite(this.tmpHeadPos.x) ||
        !Number.isFinite(this.tmpHeadPos.y) ||
        !Number.isFinite(this.tmpHeadPos.z)
      ) {
        colossal.getPosition(this.tmpHeadPos);
      }
      initX = this.tmpHeadPos.x;
      initY = this.tmpHeadPos.y;
      initZ = this.tmpHeadPos.z;
    }
    initParam(panner.positionX, clampFinite(initX, -4096, 4096, 0), now);
    initParam(panner.positionY, clampFinite(initY, -256, 2048, 30), now);
    initParam(panner.positionZ, clampFinite(initZ, -4096, 4096, -140), now);
    emitterReg.trackParam(panner.positionX);
    emitterReg.trackParam(panner.positionY);
    emitterReg.trackParam(panner.positionZ);
    this.parentRegistry.trackParam(panner.positionX);
    this.parentRegistry.trackParam(panner.positionY);
    this.parentRegistry.trackParam(panner.positionZ);

    const initLpf = clampFinite(initialLpfHz ?? 2200, 180, 4200, 2200);
    const distanceLpf = emitterReg.trackNode(this.ctx.createBiquadFilter());
    this.parentRegistry.trackNode(distanceLpf);
    distanceLpf.type = 'lowpass';
    initParam(distanceLpf.frequency, initLpf, now);
    initParam(distanceLpf.Q, 0.707, now);
    emitterReg.trackParam(distanceLpf.frequency);
    this.parentRegistry.trackParam(distanceLpf.frequency);

    const focusGain = emitterReg.trackNode(this.ctx.createGain());
    this.parentRegistry.trackNode(focusGain);
    initParam(focusGain.gain, 1.0, now);
    emitterReg.trackParam(focusGain.gain);
    this.parentRegistry.trackParam(focusGain.gain);

    const stateGain = emitterReg.trackNode(this.ctx.createGain());
    this.parentRegistry.trackNode(stateGain);
    initParam(stateGain.gain, isTemporary ? 1.0 : 0.0001, now);
    emitterReg.trackParam(stateGain.gain);
    this.parentRegistry.trackParam(stateGain.gain);
    if (!isTemporary) {
      setTargetSafe(stateGain.gain, 1.0, now, 0.35, 1.0);
    }

    panner.connect(distanceLpf);
    distanceLpf.connect(focusGain);
    focusGain.connect(stateGain);
    stateGain.connect(this.outputBus);

    const emitter: ColossalEmitter = {
      id,
      species,
      isTemporary,
      panner,
      distanceLpf,
      focusGain,
      stateGain,
      registry: emitterReg,
      state: colossal ? colossal.getState() : 'roaming',
      lastDistance: 140,
      lastLpfHz: initLpf,
      lastFocusGain: 1.0,
      lastFocused: false,
      lastState: colossal ? colossal.getState() : 'roaming',
      nextCallSec: this.rng.range(2.2, 6.5),
      activeVoices: 0
    };

    if (species === 'deep_leviathan') {
      const surgeBrown = emitterReg.trackSource(this.ctx.createBufferSource());
      this.parentRegistry.trackSource(surgeBrown);
      surgeBrown.buffer = this.brownNoiseBuffer;
      surgeBrown.loop = true;

      const surgePink = emitterReg.trackSource(this.ctx.createBufferSource());
      this.parentRegistry.trackSource(surgePink);
      surgePink.buffer = this.pinkNoiseBuffer;
      surgePink.loop = true;

      const surgeLpf = emitterReg.trackNode(this.ctx.createBiquadFilter());
      this.parentRegistry.trackNode(surgeLpf);
      surgeLpf.type = 'lowpass';
      initParam(surgeLpf.frequency, 130, now);

      const surgeBpf = emitterReg.trackNode(this.ctx.createBiquadFilter());
      this.parentRegistry.trackNode(surgeBpf);
      surgeBpf.type = 'bandpass';
      initParam(surgeBpf.frequency, 340, now);
      initParam(surgeBpf.Q, 0.85, now);

      const surgeGain = emitterReg.trackNode(this.ctx.createGain());
      this.parentRegistry.trackNode(surgeGain);
      initParam(surgeGain.gain, 0.0001, now);

      surgeBrown.connect(surgeLpf);
      surgePink.connect(surgeBpf);
      surgeLpf.connect(surgeGain);
      surgeBpf.connect(surgeGain);
      surgeGain.connect(panner);

      surgeBrown.start(now, this.rng.range(0, 2.0));
      surgePink.start(now, this.rng.range(0, 2.0));

      emitter.surgeBrownSource = surgeBrown;
      emitter.surgePinkSource = surgePink;
      emitter.surgeLpf = surgeLpf;
      emitter.surgeBpf = surgeBpf;
      emitter.surgeGain = surgeGain;
    }

    return emitter;
  }

  private synthesizeSpeciesPhrase(
    emitter: ColossalEmitter,
    radialVel: number
  ): number {
    switch (emitter.species) {
      case 'island_turtle':
        return this.playIslandTurtleVoice(emitter);
      case 'sky_ray':
        return this.playSkyRayVoice(emitter, radialVel);
      case 'tall_strider':
        return this.playTallStriderVoice(emitter);
      case 'deep_leviathan':
        return this.playDeepLeviathanVoice(emitter);
    }
  }

  private playIslandTurtleVoice(emitter: ColossalEmitter): number {
    const now = this.ctx.currentTime;
    const totalDur = 7.2;
    const f0 = this.rng.range(48, 57);
    const reg = emitter.registry;

    const fund = reg.trackSource(this.ctx.createOscillator());
    this.parentRegistry.trackSource(fund);
    fund.type = 'sine';
    initParam(fund.frequency, f0, now);
    linearRampSafe(fund.frequency, f0 - 6.0, now + totalDur, f0 - 4.0);

    const h2 = reg.trackSource(this.ctx.createOscillator());
    this.parentRegistry.trackSource(h2);
    h2.type = 'triangle';
    initParam(h2.frequency, f0 * 2.0, now);
    linearRampSafe(h2.frequency, (f0 - 6.0) * 2.0, now + totalDur, f0 * 1.9);
    const h2Gain = reg.trackNode(this.ctx.createGain());
    this.parentRegistry.trackNode(h2Gain);
    initParam(h2Gain.gain, 0.36, now);

    const h3 = reg.trackSource(this.ctx.createOscillator());
    this.parentRegistry.trackSource(h3);
    h3.type = 'sine';
    initParam(h3.frequency, f0 * 3.0, now);
    const h3Gain = reg.trackNode(this.ctx.createGain());
    this.parentRegistry.trackNode(h3Gain);
    initParam(h3Gain.gain, 0.16, now);

    const vibrato = reg.trackSource(this.ctx.createOscillator());
    this.parentRegistry.trackSource(vibrato);
    vibrato.type = 'sine';
    initParam(vibrato.frequency, 0.42, now);
    const vibDepth = reg.trackNode(this.ctx.createGain());
    this.parentRegistry.trackNode(vibDepth);
    initParam(vibDepth.gain, 1.4, now);
    vibrato.connect(vibDepth);
    vibDepth.connect(fund.frequency);

    const formant1 = reg.trackNode(this.ctx.createBiquadFilter());
    this.parentRegistry.trackNode(formant1);
    formant1.type = 'bandpass';
    initParam(formant1.frequency, 160, now);
    initParam(formant1.Q, 3.2, now);
    linearRampSafe(formant1.frequency, 220, now + 3.2, 190);
    linearRampSafe(formant1.frequency, 145, now + totalDur, 150);

    const formant2 = reg.trackNode(this.ctx.createBiquadFilter());
    this.parentRegistry.trackNode(formant2);
    formant2.type = 'bandpass';
    initParam(formant2.frequency, 390, now);
    initParam(formant2.Q, 3.8, now);
    linearRampSafe(formant2.frequency, 470, now + 3.2, 430);

    const rumbleNoise = reg.trackSource(this.ctx.createBufferSource());
    this.parentRegistry.trackSource(rumbleNoise);
    rumbleNoise.buffer = this.brownNoiseBuffer;
    rumbleNoise.loop = true;
    const rumbleLpf = reg.trackNode(this.ctx.createBiquadFilter());
    this.parentRegistry.trackNode(rumbleLpf);
    rumbleLpf.type = 'lowpass';
    initParam(rumbleLpf.frequency, 88, now);
    const rumbleGain = reg.trackNode(this.ctx.createGain());
    this.parentRegistry.trackNode(rumbleGain);
    initParam(rumbleGain.gain, 0.18, now);

    const env = reg.trackNode(this.ctx.createGain());
    this.parentRegistry.trackNode(env);
    initParam(env.gain, 0.0001, now);
    linearRampSafe(env.gain, 0.46, now + 1.5, 0.4);
    linearRampSafe(env.gain, 0.36, now + 4.0, 0.32);
    expRampSafe(env.gain, 0.0001, now + totalDur, 0.0001);

    fund.connect(formant1);
    fund.connect(formant2);
    h2.connect(h2Gain);
    h2Gain.connect(formant1);
    h2Gain.connect(formant2);
    h3.connect(h3Gain);
    h3Gain.connect(formant2);
    formant1.connect(env);
    formant2.connect(env);
    rumbleNoise.connect(rumbleLpf);
    rumbleLpf.connect(rumbleGain);
    rumbleGain.connect(env);
    env.connect(emitter.panner);

    emitter.activeVoices++;
    let cleaned = false;
    fund.onended = (): void => {
      if (cleaned) return;
      cleaned = true;
      emitter.activeVoices = Math.max(0, emitter.activeVoices - 1);
      const nodes: AudioNode[] = [
        fund,
        h2,
        h2Gain,
        h3,
        h3Gain,
        vibrato,
        vibDepth,
        formant1,
        formant2,
        rumbleNoise,
        rumbleLpf,
        rumbleGain,
        env
      ];
      for (const n of nodes) {
        safeDisconnect(n);
        reg.untrackNode(n);
        this.parentRegistry.untrackNode(n);
      }
      reg.untrackSource(fund);
      reg.untrackSource(h2);
      reg.untrackSource(h3);
      reg.untrackSource(vibrato);
      reg.untrackSource(rumbleNoise);
      this.parentRegistry.untrackSource(fund);
      this.parentRegistry.untrackSource(h2);
      this.parentRegistry.untrackSource(h3);
      this.parentRegistry.untrackSource(vibrato);
      this.parentRegistry.untrackSource(rumbleNoise);
    };

    const offset = this.rng.range(0, Math.max(0.2, this.brownNoiseBuffer.duration - 0.5));
    fund.start(now);
    h2.start(now);
    h3.start(now);
    vibrato.start(now);
    rumbleNoise.start(now, offset);

    fund.stop(now + totalDur + 0.05);
    h2.stop(now + totalDur + 0.05);
    h3.stop(now + totalDur + 0.05);
    vibrato.stop(now + totalDur + 0.05);
    rumbleNoise.stop(now + totalDur + 0.05);

    return totalDur;
  }

  private playSkyRayVoice(emitter: ColossalEmitter, radialVel: number): number {
    const now = this.ctx.currentTime;
    const totalDur = 8.4;
    const reg = emitter.registry;
    const doppler = clampFinite(1.0 - radialVel / 340.0, 0.94, 1.06, 1.0);
    // Airy F Lydian choir chord
    const chord = [174.61, 261.63, 392.0, 493.88];

    const windNoise = reg.trackSource(this.ctx.createBufferSource());
    this.parentRegistry.trackSource(windNoise);
    windNoise.buffer = this.pinkNoiseBuffer;
    windNoise.loop = true;
    const windBpf = reg.trackNode(this.ctx.createBiquadFilter());
    this.parentRegistry.trackNode(windBpf);
    windBpf.type = 'bandpass';
    initParam(windBpf.frequency, 1120 * doppler, now);
    initParam(windBpf.Q, 2.8, now);
    const windGain = reg.trackNode(this.ctx.createGain());
    this.parentRegistry.trackNode(windGain);
    initParam(windGain.gain, 0.075, now);

    const env = reg.trackNode(this.ctx.createGain());
    this.parentRegistry.trackNode(env);
    initParam(env.gain, 0.0001, now);
    linearRampSafe(env.gain, 0.3, now + 2.1, 0.25);
    linearRampSafe(env.gain, 0.25, now + 4.8, 0.22);
    expRampSafe(env.gain, 0.0001, now + totalDur, 0.0001);

    windNoise.connect(windBpf);
    windBpf.connect(windGain);
    windGain.connect(env);
    env.connect(emitter.panner);

    const createdNodes: AudioNode[] = [windNoise, windBpf, windGain, env];
    const createdSources: AudioScheduledSourceNode[] = [windNoise];

    for (let i = 0; i < chord.length; i++) {
      const f = chord[i] * doppler;
      const oscA = reg.trackSource(this.ctx.createOscillator());
      this.parentRegistry.trackSource(oscA);
      oscA.type = 'sine';
      initParam(oscA.frequency, f, now);
      initParam(oscA.detune, -5.0, now);

      const oscB = reg.trackSource(this.ctx.createOscillator());
      this.parentRegistry.trackSource(oscB);
      oscB.type = 'sine';
      initParam(oscB.frequency, f, now);
      initParam(oscB.detune, 5.5, now);

      const voiceGain = reg.trackNode(this.ctx.createGain());
      this.parentRegistry.trackNode(voiceGain);
      initParam(voiceGain.gain, 0.22, now);

      oscA.connect(voiceGain);
      oscB.connect(voiceGain);
      voiceGain.connect(env);

      createdNodes.push(oscA, oscB, voiceGain);
      createdSources.push(oscA, oscB);

      oscA.start(now);
      oscB.start(now);
      oscA.stop(now + totalDur + 0.05);
      oscB.stop(now + totalDur + 0.05);
    }

    const offset = this.rng.range(0, Math.max(0.2, this.pinkNoiseBuffer.duration - 0.5));
    windNoise.start(now, offset);
    windNoise.stop(now + totalDur + 0.05);

    emitter.activeVoices++;
    let cleaned = false;
    windNoise.onended = (): void => {
      if (cleaned) return;
      cleaned = true;
      emitter.activeVoices = Math.max(0, emitter.activeVoices - 1);
      for (const n of createdNodes) {
        safeDisconnect(n);
        reg.untrackNode(n);
        this.parentRegistry.untrackNode(n);
      }
      for (const s of createdSources) {
        reg.untrackSource(s);
        this.parentRegistry.untrackSource(s);
      }
    };

    return totalDur;
  }

  private playTallStriderVoice(emitter: ColossalEmitter): number {
    const now = this.ctx.currentTime;
    const totalDur = 6.6;
    const reg = emitter.registry;
    const fBase = this.rng.range(118, 146);

    const carrier = reg.trackSource(this.ctx.createOscillator());
    this.parentRegistry.trackSource(carrier);
    carrier.type = 'triangle';
    initParam(carrier.frequency, fBase, now);
    linearRampSafe(carrier.frequency, fBase * 1.25, now + 1.4, fBase * 1.2);
    expRampSafe(carrier.frequency, fBase * 0.88, now + totalDur, 70);

    const mod = reg.trackSource(this.ctx.createOscillator());
    this.parentRegistry.trackSource(mod);
    mod.type = 'sine';
    initParam(mod.frequency, fBase * 2.0, now);
    const modGain = reg.trackNode(this.ctx.createGain());
    this.parentRegistry.trackNode(modGain);
    initParam(modGain.gain, fBase * 0.55, now);
    expRampSafe(modGain.gain, fBase * 0.14, now + 2.4, 8);

    const breathNoise = reg.trackSource(this.ctx.createBufferSource());
    this.parentRegistry.trackSource(breathNoise);
    breathNoise.buffer = this.pinkNoiseBuffer;
    breathNoise.loop = true;
    const breathBpf = reg.trackNode(this.ctx.createBiquadFilter());
    this.parentRegistry.trackNode(breathBpf);
    breathBpf.type = 'bandpass';
    initParam(breathBpf.frequency, 540, now);
    initParam(breathBpf.Q, 3.2, now);
    const breathGain = reg.trackNode(this.ctx.createGain());
    this.parentRegistry.trackNode(breathGain);
    initParam(breathGain.gain, 0.085, now);
    const breathLpf = reg.trackNode(this.ctx.createBiquadFilter());
    this.parentRegistry.trackNode(breathLpf);
    breathLpf.type = 'lowpass';
    initParam(breathLpf.frequency, 1180, now);
    initParam(breathLpf.Q, 1.1, now);

    const hornLpf = reg.trackNode(this.ctx.createBiquadFilter());
    this.parentRegistry.trackNode(hornLpf);
    hornLpf.type = 'lowpass';
    initParam(hornLpf.frequency, 1180, now);
    initParam(hornLpf.Q, 1.1, now);

    const env = reg.trackNode(this.ctx.createGain());
    this.parentRegistry.trackNode(env);
    initParam(env.gain, 0.0001, now);
    linearRampSafe(env.gain, 0.4, now + 0.8, 0.35);
    linearRampSafe(env.gain, 0.32, now + 3.1, 0.28);
    expRampSafe(env.gain, 0.0001, now + totalDur, 0.0001);

    mod.connect(modGain);
    modGain.connect(carrier.frequency);
    carrier.connect(hornLpf);
    hornLpf.connect(env);
    breathNoise.connect(breathBpf);
    breathBpf.connect(breathGain);
    breathGain.connect(breathLpf);
    breathLpf.connect(env);
    env.connect(emitter.panner);

    emitter.activeVoices++;
    let cleaned = false;
    carrier.onended = (): void => {
      if (cleaned) return;
      cleaned = true;
      emitter.activeVoices = Math.max(0, emitter.activeVoices - 1);
      const nodes: AudioNode[] = [
        carrier,
        mod,
        modGain,
        breathNoise,
        breathBpf,
        breathGain,
        breathLpf,
        hornLpf,
        env
      ];
      for (const n of nodes) {
        safeDisconnect(n);
        reg.untrackNode(n);
        this.parentRegistry.untrackNode(n);
      }
      reg.untrackSource(carrier);
      reg.untrackSource(mod);
      reg.untrackSource(breathNoise);
      this.parentRegistry.untrackSource(carrier);
      this.parentRegistry.untrackSource(mod);
      this.parentRegistry.untrackSource(breathNoise);
    };

    const offset = this.rng.range(0, Math.max(0.2, this.pinkNoiseBuffer.duration - 0.5));
    carrier.start(now);
    mod.start(now);
    breathNoise.start(now, offset);
    carrier.stop(now + totalDur + 0.05);
    mod.stop(now + totalDur + 0.05);
    breathNoise.stop(now + totalDur + 0.05);

    return totalDur;
  }

  private playDeepLeviathanVoice(emitter: ColossalEmitter): number {
    const now = this.ctx.currentTime;
    const totalDur = 7.4;
    const reg = emitter.registry;
    const fStart = this.rng.range(130, 165);

    const carrier = reg.trackSource(this.ctx.createOscillator());
    this.parentRegistry.trackSource(carrier);
    carrier.type = 'sine';
    initParam(carrier.frequency, fStart, now);
    linearRampSafe(carrier.frequency, fStart * 1.48, now + 2.4, fStart * 1.4);
    linearRampSafe(carrier.frequency, fStart * 1.12, now + 4.8, fStart * 1.1);
    expRampSafe(carrier.frequency, fStart * 0.85, now + totalDur, 70);

    const mod = reg.trackSource(this.ctx.createOscillator());
    this.parentRegistry.trackSource(mod);
    mod.type = 'sine';
    initParam(mod.frequency, fStart * 2.0, now);
    const modGain = reg.trackNode(this.ctx.createGain());
    this.parentRegistry.trackNode(modGain);
    initParam(modGain.gain, fStart * 0.28, now);

    const vibrato = reg.trackSource(this.ctx.createOscillator());
    this.parentRegistry.trackSource(vibrato);
    vibrato.type = 'sine';
    initParam(vibrato.frequency, 0.55, now);
    const vibGain = reg.trackNode(this.ctx.createGain());
    this.parentRegistry.trackNode(vibGain);
    initParam(vibGain.gain, 3.2, now);
    vibrato.connect(vibGain);
    vibGain.connect(carrier.frequency);

    const songLpf = reg.trackNode(this.ctx.createBiquadFilter());
    this.parentRegistry.trackNode(songLpf);
    songLpf.type = 'lowpass';
    initParam(songLpf.frequency, 840, now);
    initParam(songLpf.Q, 1.1, now);

    const env = reg.trackNode(this.ctx.createGain());
    this.parentRegistry.trackNode(env);
    initParam(env.gain, 0.0001, now);
    linearRampSafe(env.gain, 0.42, now + 1.1, 0.36);
    linearRampSafe(env.gain, 0.34, now + 4.2, 0.3);
    expRampSafe(env.gain, 0.0001, now + totalDur, 0.0001);

    mod.connect(modGain);
    modGain.connect(carrier.frequency);
    carrier.connect(songLpf);
    songLpf.connect(env);
    env.connect(emitter.panner);

    emitter.activeVoices++;
    let cleaned = false;
    carrier.onended = (): void => {
      if (cleaned) return;
      cleaned = true;
      emitter.activeVoices = Math.max(0, emitter.activeVoices - 1);
      const nodes: AudioNode[] = [
        carrier,
        mod,
        modGain,
        vibrato,
        vibGain,
        songLpf,
        env
      ];
      for (const n of nodes) {
        safeDisconnect(n);
        reg.untrackNode(n);
        this.parentRegistry.untrackNode(n);
      }
      reg.untrackSource(carrier);
      reg.untrackSource(mod);
      reg.untrackSource(vibrato);
      this.parentRegistry.untrackSource(carrier);
      this.parentRegistry.untrackSource(mod);
      this.parentRegistry.untrackSource(vibrato);
    };

    carrier.start(now);
    mod.start(now);
    vibrato.start(now);
    carrier.stop(now + totalDur + 0.05);
    mod.stop(now + totalDur + 0.05);
    vibrato.stop(now + totalDur + 0.05);

    return totalDur;
  }

  private disposeEmitter(emitter: ColossalEmitter): void {
    emitter.activeVoices = 0;
    emitter.registry.disposeWithParent(this.parentRegistry);
  }

  public reset(nextRng: SeedRNG): void {
    if (this.disposed) {
      return;
    }
    this.rng = nextRng;
    const now = this.ctx.currentTime;
    this.registry.clearTimersOnly();
    this.sweepRetiringEmitters(now);
    for (const emitter of this.emitters.values()) {
      this.retireEmitter(emitter, now);
    }
    this.emitters.clear();
    this.focusTargetId = null;
    this.focused = false;
  }

  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.registry.clearTimersOnly();
    for (const emitter of this.emitters.values()) {
      this.disposeEmitter(emitter);
    }
    this.emitters.clear();
    for (const item of this.retiringEmitters) {
      this.disposeEmitter(item.emitter);
    }
    this.retiringEmitters.length = 0;
  }
}
