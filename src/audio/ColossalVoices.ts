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
  computeSpatialCues,
  expRampSafe,
  initParam,
  linearRampSafe,
  safeDisconnect,
  setTargetSafe
} from './audioUtils';

const INITIAL_CALL_DELAY_MIN_SEC = 20.0;
const INITIAL_CALL_DELAY_MAX_SEC = 38.0;
const AUTONOMOUS_INTERVAL_MIN_SEC = 52.0;
const AUTONOMOUS_INTERVAL_MAX_SEC = 96.0;
const EMITTER_COOLDOWN_AFTER_END_SEC = 32.0;
const GLOBAL_CALL_STAGGER_SEC = 16.0;

interface ColossalEmitter {
  readonly id: string;
  readonly species: ColossalSpecies;
  readonly isTemporary: boolean;
  readonly voiceInput: GainNode;
  readonly panner: PannerNode;
  readonly earSplitter: ChannelSplitterNode;
  readonly earGainL: GainNode;
  readonly earGainR: GainNode;
  readonly earMerger: ChannelMergerNode;
  readonly distanceLpf: BiquadFilterNode;
  readonly focusGain: GainNode;
  readonly stateGain: GainNode;
  readonly drySendGain: GainNode;
  readonly wetSendGain: GainNode;
  readonly worldPos: THREE.Vector3;
  readonly registry: AudioResourceRegistry;
  state: ColossalState;
  lastDistance: number;
  lastLpfHz: number;
  lastFocusGain: number;
  lastFocused: boolean;
  lastState: ColossalState;
  nextCallSec: number;
  cooldownUntilSimSec: number;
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
  private readonly wetOutputBus: AudioNode;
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
  private elapsedSimSec = 0.0;
  private lastGlobalAutonomousCallSimSec = -Infinity;
  private disposed = false;

  private readonly tmpHeadPos = new THREE.Vector3();
  private readonly tmpVel = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private readonly lastListenerPos = new THREE.Vector3(0, 1.7, 0);
  private readonly lastListenerForward = new THREE.Vector3(0, 0, -1);
  private readonly lastListenerUp = new THREE.Vector3(0, 1, 0);

  constructor(
    ctx: AudioContext,
    outputBus: AudioNode,
    rng: SeedRNG,
    pinkNoiseBuffer: AudioBuffer,
    brownNoiseBuffer: AudioBuffer,
    parentRegistry: AudioResourceRegistry,
    wetOutputBus: AudioNode = outputBus
  ) {
    this.ctx = ctx;
    this.outputBus = outputBus;
    this.wetOutputBus = wetOutputBus;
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
    colossals: readonly ColossalBase[],
    listenerForward?: THREE.Vector3,
    listenerUp?: THREE.Vector3
  ): void {
    if (this.disposed) {
      return;
    }

    const safeDt = clampFinite(dt, 0.0, 0.1, 1 / 60);
    this.elapsedSimSec += safeDt;
    const now = this.ctx.currentTime;
    this.sweepRetiringEmitters(now);

    this.lastListenerPos.set(
      clampFinite(playerPos.x, -4096, 4096, 0),
      clampFinite(playerPos.y, -256, 2048, 1.7),
      clampFinite(playerPos.z, -4096, 4096, 0)
    );
    if (listenerForward) {
      this.lastListenerForward.set(
        clampFinite(listenerForward.x, -1, 1, 0),
        clampFinite(listenerForward.y, -1, 1, 0),
        clampFinite(listenerForward.z, -1, 1, -1)
      );
    }
    if (listenerUp) {
      this.lastListenerUp.set(
        clampFinite(listenerUp.x, -1, 1, 0),
        clampFinite(listenerUp.y, -1, 1, 1),
        clampFinite(listenerUp.z, -1, 1, 0)
      );
    }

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
      emitter.worldPos.set(hx, hy, hz);

      const dist = this.updateEmitterSpatialization(
        emitter,
        this.lastListenerPos,
        this.lastListenerForward,
        this.lastListenerUp,
        now,
        0.03
      );

      const isTargetFocused = this.focused && this.focusTargetId === colossal.id;
      const targetFocus = isTargetFocused ? 1.45 : 1.0;
      setTargetSafe(emitter.focusGain.gain, targetFocus, now, 0.18, 1.0);

      const currentState = colossal.getState();
      const targetStateGain = currentState === 'departing' ? 0.15 : 1.0;
      setTargetSafe(emitter.stateGain.gain, targetStateGain, now, 0.35, 1.0);

      emitter.state = currentState;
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
        setTargetSafe(emitter.surgeLpf.frequency, 85 + 210 * activity, now, 0.25, 110);
        setTargetSafe(emitter.surgeBpf.frequency, 240 + 400 * activity, now, 0.25, 280);
        setTargetSafe(
          emitter.surgeGain.gain,
          clampFinite(activity * 0.24, 0.0001, 0.26, 0.0001),
          now,
          0.28,
          0.0001
        );
      }

      // Contemplative autonomous vocal scheduling
      const enteredGaze = emitter.lastState !== 'gazing' && currentState === 'gazing';
      emitter.lastState = currentState;

      if (currentState !== 'departing') {
        emitter.nextCallSec -= safeDt;
        const emitterCooldownClear = this.elapsedSimSec >= emitter.cooldownUntilSimSec;
        const globalStaggerClear =
          this.elapsedSimSec - this.lastGlobalAutonomousCallSimSec >= GLOBAL_CALL_STAGGER_SEC;

        if ((emitter.nextCallSec <= 0 || enteredGaze) && emitterCooldownClear && globalStaggerClear) {
          colossal.getVelocity(this.tmpVel);
          this.tmpDir.set(
            hx - this.lastListenerPos.x,
            hy - this.lastListenerPos.y,
            hz - this.lastListenerPos.z
          );
          const radialVel =
            dist > 1e-3
              ? clampFinite(this.tmpVel.dot(this.tmpDir) / dist, -30, 30, 0)
              : 0;

          const phraseDur = this.synthesizeSpeciesPhrase(emitter, radialVel);
          emitter.cooldownUntilSimSec =
            this.elapsedSimSec + phraseDur + EMITTER_COOLDOWN_AFTER_END_SEC;
          this.lastGlobalAutonomousCallSimSec = this.elapsedSimSec;
          emitter.nextCallSec = this.rng.range(
            AUTONOMOUS_INTERVAL_MIN_SEC,
            AUTONOMOUS_INTERVAL_MAX_SEC
          );
        } else if (emitter.nextCallSec <= 0) {
          emitter.nextCallSec =
            Math.max(
              emitter.cooldownUntilSimSec - this.elapsedSimSec,
              this.lastGlobalAutonomousCallSimSec + GLOBAL_CALL_STAGGER_SEC - this.elapsedSimSec,
              0.0
            ) + 0.05;
        }
      }
    }

    // Keep temporary QA emitters tracking head rotation and retire departed Colossals
    for (const [id, emitter] of this.emitters) {
      if (emitter.isTemporary) {
        this.updateEmitterSpatialization(
          emitter,
          this.lastListenerPos,
          this.lastListenerForward,
          this.lastListenerUp,
          now,
          0.03
        );
      } else if (!seenIds.has(id)) {
        this.retireEmitter(emitter, now);
        this.emitters.delete(id);
      }
    }
  }

  private updateEmitterSpatialization(
    emitter: ColossalEmitter,
    listenerPos: THREE.Vector3,
    fwd: THREE.Vector3,
    up: THREE.Vector3,
    now: number,
    tau: number
  ): number {
    const hx = emitter.worldPos.x;
    const hy = emitter.worldPos.y;
    const hz = emitter.worldPos.z;

    setTargetSafe(emitter.panner.positionX, hx, now, tau, hx);
    setTargetSafe(emitter.panner.positionY, hy, now, tau, hy);
    setTargetSafe(emitter.panner.positionZ, hz, now, tau, hz);

    const dx = hx - listenerPos.x;
    const dy = hy - listenerPos.y;
    const dz = hz - listenerPos.z;
    const dist = clampFinite(Math.hypot(dx, dy, dz), 1.0, 4096, 350);

    const cues = computeSpatialCues(
      dx,
      dy,
      dz,
      fwd.x,
      fwd.y,
      fwd.z,
      up.x,
      up.y,
      up.z,
      0.815
    );

    const baseDistCutoff = clampFinite(4200.0 * Math.exp(-dist / 520.0), 220.0, 4200.0, 1400.0);
    const lpfCutoff = clampFinite(
      baseDistCutoff * (1.0 - 0.52 * cues.rearFactor),
      180.0,
      4200.0,
      1200.0
    );
    setTargetSafe(emitter.distanceLpf.frequency, lpfCutoff, now, 0.05, 1200.0);

    const rearGainMult = 1.0 - 0.18 * cues.rearFactor;
    setTargetSafe(emitter.earGainL.gain, cues.earGainL * rearGainMult, now, 0.025, 1.0);
    setTargetSafe(emitter.earGainR.gain, cues.earGainR * rearGainMult, now, 0.025, 1.0);

    const distNorm = clampFinite((dist - 55.0) / 460.0, 0.0, 1.0, 0.25);
    const dryLevel = 1.0 - 0.36 * distNorm;
    const wetLevel = 0.26 + 0.72 * distNorm;
    setTargetSafe(emitter.drySendGain.gain, dryLevel, now, 0.08, 0.9);
    setTargetSafe(emitter.wetSendGain.gain, wetLevel, now, 0.08, 0.4);

    emitter.lastDistance = dist;
    emitter.lastLpfHz = lpfCutoff;
    return dist;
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

    const voiceInput = emitterReg.trackNode(this.ctx.createGain());
    this.parentRegistry.trackNode(voiceInput);
    initParam(voiceInput.gain, 1.0, now);

    const panner = emitterReg.trackPanner(this.ctx.createPanner());
    this.parentRegistry.trackPanner(panner);
    panner.panningModel = 'HRTF';
    panner.distanceModel = 'inverse';
    panner.refDistance = 55.0;
    panner.maxDistance = 2000.0;
    panner.rolloffFactor = 1.15;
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
    const safeX = clampFinite(initX, -4096, 4096, 0);
    const safeY = clampFinite(initY, -256, 2048, 30);
    const safeZ = clampFinite(initZ, -4096, 4096, -140);
    initParam(panner.positionX, safeX, now);
    initParam(panner.positionY, safeY, now);
    initParam(panner.positionZ, safeZ, now);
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

    const earSplitter = emitterReg.trackNode(this.ctx.createChannelSplitter(2));
    this.parentRegistry.trackNode(earSplitter);
    const earGainL = emitterReg.trackNode(this.ctx.createGain());
    this.parentRegistry.trackNode(earGainL);
    initParam(earGainL.gain, 1.0, now);
    emitterReg.trackParam(earGainL.gain);
    this.parentRegistry.trackParam(earGainL.gain);
    const earGainR = emitterReg.trackNode(this.ctx.createGain());
    this.parentRegistry.trackNode(earGainR);
    initParam(earGainR.gain, 1.0, now);
    emitterReg.trackParam(earGainR.gain);
    this.parentRegistry.trackParam(earGainR.gain);
    const earMerger = emitterReg.trackNode(this.ctx.createChannelMerger(2));
    this.parentRegistry.trackNode(earMerger);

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

    const drySendGain = emitterReg.trackNode(this.ctx.createGain());
    this.parentRegistry.trackNode(drySendGain);
    initParam(drySendGain.gain, 0.9, now);
    emitterReg.trackParam(drySendGain.gain);
    this.parentRegistry.trackParam(drySendGain.gain);

    const wetSendGain = emitterReg.trackNode(this.ctx.createGain());
    this.parentRegistry.trackNode(wetSendGain);
    initParam(wetSendGain.gain, 0.4, now);
    emitterReg.trackParam(wetSendGain.gain);
    this.parentRegistry.trackParam(wetSendGain.gain);

    // Distance air/shadow filter BEFORE HRTF panner so pinna cues remain crisp;
    // L/R psychoacoustic ear sculpting AFTER HRTF panner; dry vs 75ms pre-delayed wet split at end.
    voiceInput.connect(distanceLpf);
    distanceLpf.connect(panner);
    panner.connect(earSplitter);
    earSplitter.connect(earGainL, 0);
    earSplitter.connect(earGainR, 1);
    earGainL.connect(earMerger, 0, 0);
    earGainR.connect(earMerger, 0, 1);
    earMerger.connect(focusGain);
    focusGain.connect(stateGain);
    stateGain.connect(drySendGain);
    stateGain.connect(wetSendGain);
    drySendGain.connect(this.outputBus);
    wetSendGain.connect(this.wetOutputBus);

    const emitter: ColossalEmitter = {
      id,
      species,
      isTemporary,
      voiceInput,
      panner,
      earSplitter,
      earGainL,
      earGainR,
      earMerger,
      distanceLpf,
      focusGain,
      stateGain,
      drySendGain,
      wetSendGain,
      worldPos: new THREE.Vector3(safeX, safeY, safeZ),
      registry: emitterReg,
      state: colossal ? colossal.getState() : 'roaming',
      lastDistance: 140,
      lastLpfHz: initLpf,
      lastFocusGain: 1.0,
      lastFocused: false,
      lastState: colossal ? colossal.getState() : 'roaming',
      nextCallSec: this.rng.range(INITIAL_CALL_DELAY_MIN_SEC, INITIAL_CALL_DELAY_MAX_SEC),
      cooldownUntilSimSec: this.elapsedSimSec + INITIAL_CALL_DELAY_MIN_SEC,
      activeVoices: 0
    };

    if (initialPos) {
      this.updateEmitterSpatialization(
        emitter,
        this.lastListenerPos,
        this.lastListenerForward,
        this.lastListenerUp,
        now,
        0.025
      );
    }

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
      surgeGain.connect(voiceInput);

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
    // Galene (Calma): deep, grounding earth-and-moss resonance with slow breathing formants
    const now = this.ctx.currentTime;
    const totalDur = this.rng.range(15.2, 18.2);
    const f0 = this.rng.range(46.0, 55.0);
    const reg = emitter.registry;

    const fund = reg.trackSource(this.ctx.createOscillator());
    this.parentRegistry.trackSource(fund);
    fund.type = 'sine';
    initParam(fund.frequency, f0, now);
    linearRampSafe(fund.frequency, f0 - 1.8, now + totalDur, f0 - 1.0);

    const hFifth = reg.trackSource(this.ctx.createOscillator());
    this.parentRegistry.trackSource(hFifth);
    hFifth.type = 'triangle';
    initParam(hFifth.frequency, f0 * 1.5, now);
    linearRampSafe(hFifth.frequency, (f0 - 1.8) * 1.5, now + totalDur, f0 * 1.48);
    const hFifthGain = reg.trackNode(this.ctx.createGain());
    this.parentRegistry.trackNode(hFifthGain);
    initParam(hFifthGain.gain, 0.24, now);

    const hOct = reg.trackSource(this.ctx.createOscillator());
    this.parentRegistry.trackSource(hOct);
    hOct.type = 'triangle';
    initParam(hOct.frequency, f0 * 2.0, now);
    linearRampSafe(hOct.frequency, (f0 - 1.8) * 2.0, now + totalDur, f0 * 1.96);
    const hOctGain = reg.trackNode(this.ctx.createGain());
    this.parentRegistry.trackNode(hOctGain);
    initParam(hOctGain.gain, 0.28, now);

    const hThird = reg.trackSource(this.ctx.createOscillator());
    this.parentRegistry.trackSource(hThird);
    hThird.type = 'sine';
    initParam(hThird.frequency, f0 * 3.0, now);
    const hThirdGain = reg.trackNode(this.ctx.createGain());
    this.parentRegistry.trackNode(hThirdGain);
    initParam(hThirdGain.gain, 0.08, now);

    const vibrato = reg.trackSource(this.ctx.createOscillator());
    this.parentRegistry.trackSource(vibrato);
    vibrato.type = 'sine';
    initParam(vibrato.frequency, 0.18, now);
    const vibDepth = reg.trackNode(this.ctx.createGain());
    this.parentRegistry.trackNode(vibDepth);
    initParam(vibDepth.gain, 0.45, now);
    vibrato.connect(vibDepth);
    vibDepth.connect(fund.frequency);

    const subLpf = reg.trackNode(this.ctx.createBiquadFilter());
    this.parentRegistry.trackNode(subLpf);
    subLpf.type = 'lowpass';
    initParam(subLpf.frequency, 115.0, now);
    initParam(subLpf.Q, 0.65, now);
    const subGain = reg.trackNode(this.ctx.createGain());
    this.parentRegistry.trackNode(subGain);
    initParam(subGain.gain, 0.32, now);

    const formant1 = reg.trackNode(this.ctx.createBiquadFilter());
    this.parentRegistry.trackNode(formant1);
    formant1.type = 'bandpass';
    initParam(formant1.frequency, 130.0, now);
    initParam(formant1.Q, 1.9, now);
    linearRampSafe(formant1.frequency, 195.0, now + 5.5, 165.0);
    linearRampSafe(formant1.frequency, 125.0, now + totalDur, 130.0);

    const formant2 = reg.trackNode(this.ctx.createBiquadFilter());
    this.parentRegistry.trackNode(formant2);
    formant2.type = 'bandpass';
    initParam(formant2.frequency, 310.0, now);
    initParam(formant2.Q, 2.2, now);
    linearRampSafe(formant2.frequency, 410.0, now + 6.5, 360.0);
    linearRampSafe(formant2.frequency, 285.0, now + totalDur, 300.0);

    const rumbleNoise = reg.trackSource(this.ctx.createBufferSource());
    this.parentRegistry.trackSource(rumbleNoise);
    rumbleNoise.buffer = this.brownNoiseBuffer;
    rumbleNoise.loop = true;
    const rumbleLpf = reg.trackNode(this.ctx.createBiquadFilter());
    this.parentRegistry.trackNode(rumbleLpf);
    rumbleLpf.type = 'lowpass';
    initParam(rumbleLpf.frequency, 78.0, now);
    initParam(rumbleLpf.Q, 0.65, now);
    const rumbleGain = reg.trackNode(this.ctx.createGain());
    this.parentRegistry.trackNode(rumbleGain);
    initParam(rumbleGain.gain, 0.12, now);

    const env = reg.trackNode(this.ctx.createGain());
    this.parentRegistry.trackNode(env);
    initParam(env.gain, 0.0001, now);
    linearRampSafe(env.gain, 0.36, now + 3.2, 0.32);
    linearRampSafe(env.gain, 0.31, now + totalDur - 5.0, 0.28);
    expRampSafe(env.gain, 0.0001, now + totalDur, 0.0001);

    fund.connect(subLpf);
    subLpf.connect(subGain);
    subGain.connect(env);

    fund.connect(formant1);
    fund.connect(formant2);
    hFifth.connect(hFifthGain);
    hFifthGain.connect(formant1);
    hFifthGain.connect(formant2);
    hOct.connect(hOctGain);
    hOctGain.connect(formant1);
    hOctGain.connect(formant2);
    hThird.connect(hThirdGain);
    hThirdGain.connect(formant2);
    formant1.connect(env);
    formant2.connect(env);

    rumbleNoise.connect(rumbleLpf);
    rumbleLpf.connect(rumbleGain);
    rumbleGain.connect(env);
    env.connect(emitter.voiceInput);

    emitter.activeVoices++;
    let cleaned = false;
    fund.onended = (): void => {
      if (cleaned) return;
      cleaned = true;
      emitter.activeVoices = Math.max(0, emitter.activeVoices - 1);
      const nodes: AudioNode[] = [
        fund,
        hFifth,
        hFifthGain,
        hOct,
        hOctGain,
        hThird,
        hThirdGain,
        vibrato,
        vibDepth,
        subLpf,
        subGain,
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
      const sources: AudioScheduledSourceNode[] = [
        fund,
        hFifth,
        hOct,
        hThird,
        vibrato,
        rumbleNoise
      ];
      for (const s of sources) {
        reg.untrackSource(s);
        this.parentRegistry.untrackSource(s);
      }
    };

    const offset = this.rng.range(0, Math.max(0.2, this.brownNoiseBuffer.duration - 0.5));
    fund.start(now);
    hFifth.start(now);
    hOct.start(now);
    hThird.start(now);
    vibrato.start(now);
    rumbleNoise.start(now, offset);

    hFifth.stop(now + totalDur + 0.04);
    hOct.stop(now + totalDur + 0.04);
    hThird.stop(now + totalDur + 0.04);
    vibrato.stop(now + totalDur + 0.04);
    rumbleNoise.stop(now + totalDur + 0.04);
    fund.stop(now + totalDur + 0.06);

    return totalDur;
  }

  private playSkyRayVoice(emitter: ColossalEmitter, radialVel: number): number {
    // Nephele (Leveza): weightless skyborne serenity with wind-flute, F-Lydian choir & chimes
    const now = this.ctx.currentTime;
    const totalDur = this.rng.range(17.4, 21.6);
    const reg = emitter.registry;
    const doppler = clampFinite(1.0 - radialVel / 340.0, 0.96, 1.04, 1.0);
    const chord = [174.61, 261.63, 392.0, 493.88, 659.25];

    const choirLpf = reg.trackNode(this.ctx.createBiquadFilter());
    this.parentRegistry.trackNode(choirLpf);
    choirLpf.type = 'lowpass';
    initParam(choirLpf.frequency, 1650.0, now);
    initParam(choirLpf.Q, 0.65, now);

    const windNoise = reg.trackSource(this.ctx.createBufferSource());
    this.parentRegistry.trackSource(windNoise);
    windNoise.buffer = this.pinkNoiseBuffer;
    windNoise.loop = true;

    const windBpf = reg.trackNode(this.ctx.createBiquadFilter());
    this.parentRegistry.trackNode(windBpf);
    windBpf.type = 'bandpass';
    initParam(windBpf.frequency, 940.0 * doppler, now);
    initParam(windBpf.Q, 2.4, now);

    const windLpf = reg.trackNode(this.ctx.createBiquadFilter());
    this.parentRegistry.trackNode(windLpf);
    windLpf.type = 'lowpass';
    initParam(windLpf.frequency, 1850.0, now);
    initParam(windLpf.Q, 0.7, now);

    const windGain = reg.trackNode(this.ctx.createGain());
    this.parentRegistry.trackNode(windGain);
    initParam(windGain.gain, 0.045, now);

    const env = reg.trackNode(this.ctx.createGain());
    this.parentRegistry.trackNode(env);
    initParam(env.gain, 0.0001, now);
    linearRampSafe(env.gain, 0.28, now + 3.8, 0.24);
    linearRampSafe(env.gain, 0.23, now + totalDur - 6.0, 0.20);
    expRampSafe(env.gain, 0.0001, now + totalDur, 0.0001);

    choirLpf.connect(env);
    windNoise.connect(windBpf);
    windBpf.connect(windLpf);
    windLpf.connect(windGain);
    windGain.connect(env);
    env.connect(emitter.voiceInput);

    const createdNodes: AudioNode[] = [
      choirLpf,
      windNoise,
      windBpf,
      windLpf,
      windGain,
      env
    ];
    const createdSources: AudioScheduledSourceNode[] = [windNoise];

    for (let i = 0; i < chord.length; i++) {
      const f = chord[i] * doppler;
      const oscA = reg.trackSource(this.ctx.createOscillator());
      this.parentRegistry.trackSource(oscA);
      oscA.type = 'sine';
      initParam(oscA.frequency, f, now);
      initParam(oscA.detune, -5.5, now);
      linearRampSafe(oscA.detune, -5.5 + this.rng.range(-2.5, 2.5), now + totalDur, -5.5);

      const oscB = reg.trackSource(this.ctx.createOscillator());
      this.parentRegistry.trackSource(oscB);
      oscB.type = 'sine';
      initParam(oscB.frequency, f, now);
      initParam(oscB.detune, 5.5, now);
      linearRampSafe(oscB.detune, 5.5 + this.rng.range(-2.5, 2.5), now + totalDur, 5.5);

      const voiceGain = reg.trackNode(this.ctx.createGain());
      this.parentRegistry.trackNode(voiceGain);
      initParam(voiceGain.gain, 0.15, now);

      oscA.connect(voiceGain);
      oscB.connect(voiceGain);
      voiceGain.connect(choirLpf);

      createdNodes.push(oscA, oscB, voiceGain);
      createdSources.push(oscA, oscB);

      oscA.start(now);
      oscB.start(now);
      oscA.stop(now + totalDur + 0.04);
      oscB.stop(now + totalDur + 0.04);
    }

    // Gossamer high-altitude wind-flute
    const fluteOsc = reg.trackSource(this.ctx.createOscillator());
    this.parentRegistry.trackSource(fluteOsc);
    fluteOsc.type = 'sine';
    initParam(fluteOsc.frequency, 523.25 * doppler, now);
    linearRampSafe(fluteOsc.frequency, 659.25 * doppler, now + 6.5, 600.0);
    linearRampSafe(fluteOsc.frequency, 587.33 * doppler, now + totalDur, 580.0);

    const fluteVib = reg.trackSource(this.ctx.createOscillator());
    this.parentRegistry.trackSource(fluteVib);
    fluteVib.type = 'sine';
    initParam(fluteVib.frequency, 0.28, now);
    const fluteVibDepth = reg.trackNode(this.ctx.createGain());
    this.parentRegistry.trackNode(fluteVibDepth);
    initParam(fluteVibDepth.gain, 1.6, now);
    fluteVib.connect(fluteVibDepth);
    fluteVibDepth.connect(fluteOsc.frequency);

    const fluteGain = reg.trackNode(this.ctx.createGain());
    this.parentRegistry.trackNode(fluteGain);
    initParam(fluteGain.gain, 0.13, now);
    fluteOsc.connect(fluteGain);
    fluteGain.connect(choirLpf);

    createdNodes.push(fluteOsc, fluteVib, fluteVibDepth, fluteGain);
    createdSources.push(fluteOsc, fluteVib);
    fluteOsc.start(now);
    fluteVib.start(now);
    fluteOsc.stop(now + totalDur + 0.04);
    fluteVib.stop(now + totalDur + 0.04);

    // Delicate crystalline wind-chime overtones
    const chimeNotes = [
      { offset: 4.5, hz: 783.99 },
      { offset: 8.0, hz: 987.77 },
      { offset: 11.2, hz: 1318.51 }
    ];
    for (const c of chimeNotes) {
      const t0 = now + c.offset;
      const tEnd = Math.min(now + totalDur, t0 + 5.2);
      if (tEnd <= t0 + 0.6) {
        continue;
      }
      const chimeFreq = clampFinite(c.hz * doppler, 400.0, 1450.0, 880.0);
      const chimeOsc = reg.trackSource(this.ctx.createOscillator());
      this.parentRegistry.trackSource(chimeOsc);
      chimeOsc.type = 'sine';
      initParam(chimeOsc.frequency, chimeFreq, t0);

      const chimeEnv = reg.trackNode(this.ctx.createGain());
      this.parentRegistry.trackNode(chimeEnv);
      initParam(chimeEnv.gain, 0.0001, t0);
      linearRampSafe(chimeEnv.gain, 0.032, t0 + 0.45, 0.025);
      expRampSafe(chimeEnv.gain, 0.0001, tEnd, 0.0001);

      chimeOsc.connect(chimeEnv);
      chimeEnv.connect(choirLpf);

      createdNodes.push(chimeOsc, chimeEnv);
      createdSources.push(chimeOsc);
      chimeOsc.start(t0);
      chimeOsc.stop(Math.min(now + totalDur + 0.04, tEnd + 0.03));
    }

    const offset = this.rng.range(0, Math.max(0.2, this.pinkNoiseBuffer.duration - 0.5));
    windNoise.start(now, offset);
    windNoise.stop(now + totalDur + 0.06);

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
    // Penthos (Tristeza, luto): tender bittersweet pastoral cello / reed-horn sigh (ZERO horror)
    const now = this.ctx.currentTime;
    const totalDur = this.rng.range(14.5, 17.2);
    const reg = emitter.registry;
    const fBase = this.rng.pick([130.81, 146.83, 164.81, 174.61]);

    const applyMelodicContour = (param: AudioParam, mult: number): void => {
      initParam(param, fBase * mult, now);
      linearRampSafe(param, fBase * 1.18921 * mult, now + 3.4, fBase * 1.18 * mult);
      linearRampSafe(param, fBase * 1.12246 * mult, now + 7.2, fBase * 1.12 * mult);
      expRampSafe(param, fBase * 0.8909 * mult, now + totalDur, 70.0);
    };

    const celloBody = reg.trackSource(this.ctx.createOscillator());
    this.parentRegistry.trackSource(celloBody);
    celloBody.type = 'triangle';
    applyMelodicContour(celloBody.frequency, 1.0);

    const celloFund = reg.trackSource(this.ctx.createOscillator());
    this.parentRegistry.trackSource(celloFund);
    celloFund.type = 'sine';
    applyMelodicContour(celloFund.frequency, 1.0);
    const celloFundGain = reg.trackNode(this.ctx.createGain());
    this.parentRegistry.trackNode(celloFundGain);
    initParam(celloFundGain.gain, 0.62, now);

    const celloOvertone = reg.trackSource(this.ctx.createOscillator());
    this.parentRegistry.trackSource(celloOvertone);
    celloOvertone.type = 'sine';
    applyMelodicContour(celloOvertone.frequency, 2.0);
    const celloOvertoneGain = reg.trackNode(this.ctx.createGain());
    this.parentRegistry.trackNode(celloOvertoneGain);
    initParam(celloOvertoneGain.gain, 0.15, now);
    linearRampSafe(celloOvertoneGain.gain, 0.04, now + totalDur - 2.0, 0.05);

    const celloSubDrone = reg.trackSource(this.ctx.createOscillator());
    this.parentRegistry.trackSource(celloSubDrone);
    celloSubDrone.type = 'sine';
    initParam(celloSubDrone.frequency, fBase * 0.5, now);
    const celloSubGain = reg.trackNode(this.ctx.createGain());
    this.parentRegistry.trackNode(celloSubGain);
    initParam(celloSubGain.gain, 0.16, now);

    const vibrato = reg.trackSource(this.ctx.createOscillator());
    this.parentRegistry.trackSource(vibrato);
    vibrato.type = 'sine';
    initParam(vibrato.frequency, 0.38, now);
    const vibDepth = reg.trackNode(this.ctx.createGain());
    this.parentRegistry.trackNode(vibDepth);
    initParam(vibDepth.gain, 0.0001, now);
    linearRampSafe(vibDepth.gain, 1.1, now + 3.5, 0.8);
    vibrato.connect(vibDepth);
    vibDepth.connect(celloBody.frequency);
    vibDepth.connect(celloFund.frequency);

    const hornLpf = reg.trackNode(this.ctx.createBiquadFilter());
    this.parentRegistry.trackNode(hornLpf);
    hornLpf.type = 'lowpass';
    initParam(hornLpf.frequency, 620.0, now);
    initParam(hornLpf.Q, 0.85, now);
    linearRampSafe(hornLpf.frequency, 920.0, now + 3.8, 760.0);
    linearRampSafe(hornLpf.frequency, 420.0, now + totalDur, 460.0);

    const breathNoise = reg.trackSource(this.ctx.createBufferSource());
    this.parentRegistry.trackSource(breathNoise);
    breathNoise.buffer = this.pinkNoiseBuffer;
    breathNoise.loop = true;
    const breathBpf = reg.trackNode(this.ctx.createBiquadFilter());
    this.parentRegistry.trackNode(breathBpf);
    breathBpf.type = 'bandpass';
    initParam(breathBpf.frequency, 460.0, now);
    initParam(breathBpf.Q, 2.4, now);
    const breathLpf = reg.trackNode(this.ctx.createBiquadFilter());
    this.parentRegistry.trackNode(breathLpf);
    breathLpf.type = 'lowpass';
    initParam(breathLpf.frequency, 880.0, now);
    initParam(breathLpf.Q, 0.7, now);
    const breathGain = reg.trackNode(this.ctx.createGain());
    this.parentRegistry.trackNode(breathGain);
    initParam(breathGain.gain, 0.048, now);

    const env = reg.trackNode(this.ctx.createGain());
    this.parentRegistry.trackNode(env);
    initParam(env.gain, 0.0001, now);
    linearRampSafe(env.gain, 0.32, now + 2.8, 0.28);
    linearRampSafe(env.gain, 0.27, now + totalDur - 5.2, 0.24);
    expRampSafe(env.gain, 0.0001, now + totalDur, 0.0001);

    celloBody.connect(hornLpf);
    celloFund.connect(celloFundGain);
    celloFundGain.connect(hornLpf);
    celloOvertone.connect(celloOvertoneGain);
    celloOvertoneGain.connect(hornLpf);
    celloSubDrone.connect(celloSubGain);
    celloSubGain.connect(hornLpf);
    hornLpf.connect(env);

    breathNoise.connect(breathBpf);
    breathBpf.connect(breathLpf);
    breathLpf.connect(breathGain);
    breathGain.connect(env);
    env.connect(emitter.voiceInput);

    emitter.activeVoices++;
    let cleaned = false;
    celloBody.onended = (): void => {
      if (cleaned) return;
      cleaned = true;
      emitter.activeVoices = Math.max(0, emitter.activeVoices - 1);
      const nodes: AudioNode[] = [
        celloBody,
        celloFund,
        celloFundGain,
        celloOvertone,
        celloOvertoneGain,
        celloSubDrone,
        celloSubGain,
        vibrato,
        vibDepth,
        hornLpf,
        breathNoise,
        breathBpf,
        breathLpf,
        breathGain,
        env
      ];
      for (const n of nodes) {
        safeDisconnect(n);
        reg.untrackNode(n);
        this.parentRegistry.untrackNode(n);
      }
      const sources: AudioScheduledSourceNode[] = [
        celloBody,
        celloFund,
        celloOvertone,
        celloSubDrone,
        vibrato,
        breathNoise
      ];
      for (const s of sources) {
        reg.untrackSource(s);
        this.parentRegistry.untrackSource(s);
      }
    };

    const offset = this.rng.range(0, Math.max(0.2, this.pinkNoiseBuffer.duration - 0.5));
    celloBody.start(now);
    celloFund.start(now);
    celloOvertone.start(now);
    celloSubDrone.start(now);
    vibrato.start(now);
    breathNoise.start(now, offset);

    celloFund.stop(now + totalDur + 0.04);
    celloOvertone.stop(now + totalDur + 0.04);
    celloSubDrone.stop(now + totalDur + 0.04);
    vibrato.stop(now + totalDur + 0.04);
    breathNoise.stop(now + totalDur + 0.04);
    celloBody.stop(now + totalDur + 0.06);

    return totalDur;
  }

  private playDeepLeviathanVoice(emitter: ColossalEmitter): number {
    // Thaumas (Espanto): vast oceanic whale-song with sub-resonance bloom & cathedral harmonics
    const now = this.ctx.currentTime;
    const totalDur = this.rng.range(16.8, 20.6);
    const reg = emitter.registry;
    const fStart = this.rng.pick([87.31, 98.0, 110.0, 130.81]);

    const applyWhaleContour = (param: AudioParam): void => {
      initParam(param, fStart, now);
      linearRampSafe(param, fStart * 1.4983, now + 4.2, fStart * 1.45);
      linearRampSafe(param, fStart * 1.3348, now + 9.2, fStart * 1.3);
      linearRampSafe(param, fStart * 1.1225, now + 13.5, fStart * 1.1);
      expRampSafe(param, fStart * 0.9439, now + totalDur, 55.0);
    };

    const carrierA = reg.trackSource(this.ctx.createOscillator());
    this.parentRegistry.trackSource(carrierA);
    carrierA.type = 'sine';
    applyWhaleContour(carrierA.frequency);

    const carrierB = reg.trackSource(this.ctx.createOscillator());
    this.parentRegistry.trackSource(carrierB);
    carrierB.type = 'sine';
    applyWhaleContour(carrierB.frequency);
    initParam(carrierB.detune, 6.5, now);
    const carrierBGain = reg.trackNode(this.ctx.createGain());
    this.parentRegistry.trackNode(carrierBGain);
    initParam(carrierBGain.gain, 0.72, now);

    const vibrato = reg.trackSource(this.ctx.createOscillator());
    this.parentRegistry.trackSource(vibrato);
    vibrato.type = 'sine';
    initParam(vibrato.frequency, 0.34, now);
    const vibGain = reg.trackNode(this.ctx.createGain());
    this.parentRegistry.trackNode(vibGain);
    initParam(vibGain.gain, 2.1, now);
    vibrato.connect(vibGain);
    vibGain.connect(carrierA.frequency);
    vibGain.connect(carrierB.frequency);

    const songLpf = reg.trackNode(this.ctx.createBiquadFilter());
    this.parentRegistry.trackNode(songLpf);
    songLpf.type = 'lowpass';
    initParam(songLpf.frequency, 720.0, now);
    initParam(songLpf.Q, 0.85, now);
    linearRampSafe(songLpf.frequency, 1080.0, now + 4.8, 920.0);
    linearRampSafe(songLpf.frequency, 520.0, now + totalDur, 560.0);

    const env = reg.trackNode(this.ctx.createGain());
    this.parentRegistry.trackNode(env);
    initParam(env.gain, 0.0001, now);
    linearRampSafe(env.gain, 0.35, now + 3.0, 0.31);
    linearRampSafe(env.gain, 0.28, now + totalDur - 5.5, 0.25);
    expRampSafe(env.gain, 0.0001, now + totalDur, 0.0001);

    // Cavernous sub-resonance bloom
    const subBloom = reg.trackSource(this.ctx.createOscillator());
    this.parentRegistry.trackSource(subBloom);
    subBloom.type = 'sine';
    initParam(subBloom.frequency, fStart * 0.5, now);
    const subEnv = reg.trackNode(this.ctx.createGain());
    this.parentRegistry.trackNode(subEnv);
    initParam(subEnv.gain, 0.0001, now);
    linearRampSafe(subEnv.gain, 0.24, now + 4.5, 0.20);
    linearRampSafe(subEnv.gain, 0.18, now + totalDur - 5.5, 0.16);
    expRampSafe(subEnv.gain, 0.0001, now + totalDur, 0.0001);

    // Shimmering cathedral upper harmonics
    const haloOsc1 = reg.trackSource(this.ctx.createOscillator());
    this.parentRegistry.trackSource(haloOsc1);
    haloOsc1.type = 'sine';
    initParam(haloOsc1.frequency, fStart * 3.0, now);

    const haloOsc2 = reg.trackSource(this.ctx.createOscillator());
    this.parentRegistry.trackSource(haloOsc2);
    haloOsc2.type = 'sine';
    initParam(haloOsc2.frequency, fStart * 4.0, now);
    initParam(haloOsc2.detune, 4.0, now);

    const haloLpf = reg.trackNode(this.ctx.createBiquadFilter());
    this.parentRegistry.trackNode(haloLpf);
    haloLpf.type = 'lowpass';
    initParam(haloLpf.frequency, 1950.0, now);
    initParam(haloLpf.Q, 0.65, now);

    const haloEnv = reg.trackNode(this.ctx.createGain());
    this.parentRegistry.trackNode(haloEnv);
    initParam(haloEnv.gain, 0.0001, now);
    linearRampSafe(haloEnv.gain, 0.095, now + 5.2, 0.08);
    linearRampSafe(haloEnv.gain, 0.07, now + totalDur - 5.5, 0.06);
    expRampSafe(haloEnv.gain, 0.0001, now + totalDur, 0.0001);

    carrierA.connect(songLpf);
    carrierB.connect(carrierBGain);
    carrierBGain.connect(songLpf);
    songLpf.connect(env);
    env.connect(emitter.voiceInput);

    subBloom.connect(subEnv);
    subEnv.connect(emitter.voiceInput);

    haloOsc1.connect(haloLpf);
    haloOsc2.connect(haloLpf);
    haloLpf.connect(haloEnv);
    haloEnv.connect(emitter.voiceInput);

    emitter.activeVoices++;
    let cleaned = false;
    carrierA.onended = (): void => {
      if (cleaned) return;
      cleaned = true;
      emitter.activeVoices = Math.max(0, emitter.activeVoices - 1);
      const nodes: AudioNode[] = [
        carrierA,
        carrierB,
        carrierBGain,
        vibrato,
        vibGain,
        songLpf,
        env,
        subBloom,
        subEnv,
        haloOsc1,
        haloOsc2,
        haloLpf,
        haloEnv
      ];
      for (const n of nodes) {
        safeDisconnect(n);
        reg.untrackNode(n);
        this.parentRegistry.untrackNode(n);
      }
      const sources: AudioScheduledSourceNode[] = [
        carrierA,
        carrierB,
        vibrato,
        subBloom,
        haloOsc1,
        haloOsc2
      ];
      for (const s of sources) {
        reg.untrackSource(s);
        this.parentRegistry.untrackSource(s);
      }
    };

    carrierA.start(now);
    carrierB.start(now);
    vibrato.start(now);
    subBloom.start(now);
    haloOsc1.start(now);
    haloOsc2.start(now);

    carrierB.stop(now + totalDur + 0.04);
    vibrato.stop(now + totalDur + 0.04);
    subBloom.stop(now + totalDur + 0.04);
    haloOsc1.stop(now + totalDur + 0.04);
    haloOsc2.stop(now + totalDur + 0.04);
    carrierA.stop(now + totalDur + 0.06);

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
    this.elapsedSimSec = 0.0;
    this.lastGlobalAutonomousCallSimSec = -Infinity;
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
