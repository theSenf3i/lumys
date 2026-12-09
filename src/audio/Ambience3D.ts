import * as THREE from 'three';
import type { SeedRNG } from '../core/SeedRNG';
import type { TerrainData } from '../core/TerrainData';
import { WATER_LEVEL } from '../core/WorldConstants';
import {
  AudioResourceRegistry,
  clampFinite,
  computeSpatialCues,
  expRampSafe,
  initParam,
  linearRampSafe,
  safeDisconnect,
  setTargetSafe,
  smoothstep
} from './audioUtils';

interface TransientBatch {
  readonly gainNode: GainNode;
  readonly registry: AudioResourceRegistry;
  activeVoices: number;
  retireAt: number;
}

export class Ambience3D {
  private readonly ctx: AudioContext;
  private readonly outputBus: AudioNode;
  private readonly pinkNoiseBuffer: AudioBuffer;
  private readonly brownNoiseBuffer: AudioBuffer;
  private readonly parentRegistry: AudioResourceRegistry;

  private rng: SeedRNG;
  private readonly persistentRegistry = new AudioResourceRegistry();
  private currentBatch: TransientBatch;
  private readonly retiringBatches: TransientBatch[] = [];

  private readonly subMasterGain: GainNode;

  // Nearest-water HRTF emitter
  private readonly waterNoiseSource: AudioBufferSourceNode;
  private readonly waterDeepFilter: BiquadFilterNode;
  private readonly waterDeepGain: GainNode;
  private readonly waterBabbleFilter: BiquadFilterNode;
  private readonly waterBabbleGain: GainNode;
  private readonly waterDistLpf: BiquadFilterNode;
  private readonly waterMasterGain: GainNode;
  private readonly waterPanner: PannerNode;
  private readonly waterSplitter: ChannelSplitterNode;
  private readonly waterEarGainL: GainNode;
  private readonly waterEarGainR: GainNode;
  private readonly waterMerger: ChannelMergerNode;
  private readonly waterLfoFlow: OscillatorNode;
  private readonly waterLfoFlowDepth: GainNode;
  private readonly waterLfoDeep: OscillatorNode;
  private readonly waterLfoDeepDepth: GainNode;

  // Altitude & gust wind layers
  private readonly windLowSource: AudioBufferSourceNode;
  private readonly windLowFilter: BiquadFilterNode;
  private readonly windLowGain: GainNode;
  private readonly windAirSource: AudioBufferSourceNode;
  private readonly windAirFilter: BiquadFilterNode;
  private readonly windAirGain: GainNode;

  // Nocturnal insects layer
  private readonly insectNoiseSource: AudioBufferSourceNode;
  private readonly insectBpfA: BiquadFilterNode;
  private readonly insectBpfB: BiquadFilterNode;
  private readonly insectAmGain: GainNode;
  private readonly insectAmOsc: OscillatorNode;
  private readonly insectAmDepth: GainNode;
  private readonly insectOutGain: GainNode;

  private nearestWaterDistance: number | null = null;
  private readonly smoothedWaterPos = new THREE.Vector3(0, WATER_LEVEL + 0.35, 0);
  private readonly listenerForward = new THREE.Vector3(0, 0, -1);
  private readonly listenerUp = new THREE.Vector3(0, 1, 0);
  private hasWaterPos = false;
  private readonly lastWaterCoords = { x: 0, z: 0 };

  private birdCountdownSec = 4.2;
  private owlCountdownSec = 11.5;
  private frogCountdownSec = 4.0;
  private disposed = false;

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

    const now = ctx.currentTime;

    this.subMasterGain = this.trackPersistent(ctx.createGain());
    initParam(this.subMasterGain.gain, 0.0001, now);
    this.trackPersistentParam(this.subMasterGain.gain);
    this.subMasterGain.connect(this.outputBus);
    setTargetSafe(this.subMasterGain.gain, 1.0, now, 0.25, 1.0);
    this.currentBatch = this.createTransientBatch(now);

    // 1. 3D HRTF River/Lake Water Emitter
    this.waterNoiseSource = this.trackPersistentSource(ctx.createBufferSource());
    this.waterNoiseSource.buffer = this.pinkNoiseBuffer;
    this.waterNoiseSource.loop = true;

    this.waterDeepFilter = this.trackPersistent(ctx.createBiquadFilter());
    this.waterDeepFilter.type = 'bandpass';
    initParam(this.waterDeepFilter.frequency, 220, now);
    initParam(this.waterDeepFilter.Q, 0.60, now);

    this.waterDeepGain = this.trackPersistent(ctx.createGain());
    initParam(this.waterDeepGain.gain, 0.62, now);

    this.waterBabbleFilter = this.trackPersistent(ctx.createBiquadFilter());
    this.waterBabbleFilter.type = 'bandpass';
    initParam(this.waterBabbleFilter.frequency, 980, now);
    initParam(this.waterBabbleFilter.Q, 0.85, now);

    this.waterBabbleGain = this.trackPersistent(ctx.createGain());
    initParam(this.waterBabbleGain.gain, 0.34, now);

    this.waterDistLpf = this.trackPersistent(ctx.createBiquadFilter());
    this.waterDistLpf.type = 'lowpass';
    initParam(this.waterDistLpf.frequency, 1100, now);
    initParam(this.waterDistLpf.Q, 0.65, now);
    this.trackPersistentParam(this.waterDistLpf.frequency);

    this.waterMasterGain = this.trackPersistent(ctx.createGain());
    initParam(this.waterMasterGain.gain, 0.0001, now);
    this.trackPersistentParam(this.waterMasterGain.gain);

    this.waterPanner = this.trackPersistentPanner(ctx.createPanner());
    this.waterPanner.panningModel = 'HRTF';
    this.waterPanner.distanceModel = 'inverse';
    this.waterPanner.refDistance = 8.0;
    this.waterPanner.maxDistance = 420.0;
    this.waterPanner.rolloffFactor = 1.2;
    this.waterPanner.coneInnerAngle = 360;
    this.waterPanner.coneOuterAngle = 360;
    initParam(this.waterPanner.positionX, 0, now);
    initParam(this.waterPanner.positionY, WATER_LEVEL + 0.35, now);
    initParam(this.waterPanner.positionZ, 0, now);
    this.trackPersistentParam(this.waterPanner.positionX);
    this.trackPersistentParam(this.waterPanner.positionY);
    this.trackPersistentParam(this.waterPanner.positionZ);

    this.waterLfoFlow = this.trackPersistentSource(ctx.createOscillator());
    this.waterLfoFlow.type = 'sine';
    initParam(this.waterLfoFlow.frequency, 0.17, now);
    this.waterLfoFlowDepth = this.trackPersistent(ctx.createGain());
    initParam(this.waterLfoFlowDepth.gain, 210, now);
    this.waterLfoFlow.connect(this.waterLfoFlowDepth);
    this.waterLfoFlowDepth.connect(this.waterBabbleFilter.frequency);

    this.waterLfoDeep = this.trackPersistentSource(ctx.createOscillator());
    this.waterLfoDeep.type = 'sine';
    initParam(this.waterLfoDeep.frequency, 0.11, now);
    this.waterLfoDeepDepth = this.trackPersistent(ctx.createGain());
    initParam(this.waterLfoDeepDepth.gain, 0.12, now);
    this.waterLfoDeep.connect(this.waterLfoDeepDepth);
    this.waterLfoDeepDepth.connect(this.waterDeepGain.gain);

    this.waterSplitter = this.trackPersistent(ctx.createChannelSplitter(2));
    this.waterEarGainL = this.trackPersistent(ctx.createGain());
    initParam(this.waterEarGainL.gain, 1.0, now);
    this.trackPersistentParam(this.waterEarGainL.gain);
    this.waterEarGainR = this.trackPersistent(ctx.createGain());
    initParam(this.waterEarGainR.gain, 1.0, now);
    this.trackPersistentParam(this.waterEarGainR.gain);
    this.waterMerger = this.trackPersistent(ctx.createChannelMerger(2));

    this.waterNoiseSource.connect(this.waterDeepFilter);
    this.waterNoiseSource.connect(this.waterBabbleFilter);
    this.waterDeepFilter.connect(this.waterDeepGain);
    this.waterBabbleFilter.connect(this.waterBabbleGain);
    this.waterDeepGain.connect(this.waterDistLpf);
    this.waterBabbleGain.connect(this.waterDistLpf);
    this.waterDistLpf.connect(this.waterMasterGain);
    this.waterMasterGain.connect(this.waterPanner);
    this.waterPanner.connect(this.waterSplitter);
    this.waterSplitter.connect(this.waterEarGainL, 0);
    this.waterSplitter.connect(this.waterEarGainR, 1);
    this.waterEarGainL.connect(this.waterMerger, 0, 0);
    this.waterEarGainR.connect(this.waterMerger, 0, 1);
    this.waterMerger.connect(this.subMasterGain);

    this.waterNoiseSource.start(now, this.rng.range(0, 2.0));
    this.waterLfoFlow.start(now);
    this.waterLfoDeep.start(now);

    // 2. Procedural Altitude & Gust Wind
    this.windLowSource = this.trackPersistentSource(ctx.createBufferSource());
    this.windLowSource.buffer = this.brownNoiseBuffer;
    this.windLowSource.loop = true;

    this.windLowFilter = this.trackPersistent(ctx.createBiquadFilter());
    this.windLowFilter.type = 'lowpass';
    initParam(this.windLowFilter.frequency, 195, now);
    initParam(this.windLowFilter.Q, 0.65, now);
    this.trackPersistentParam(this.windLowFilter.frequency);

    this.windLowGain = this.trackPersistent(ctx.createGain());
    initParam(this.windLowGain.gain, 0.05, now);
    this.trackPersistentParam(this.windLowGain.gain);

    this.windLowSource.connect(this.windLowFilter);
    this.windLowFilter.connect(this.windLowGain);
    this.windLowGain.connect(this.subMasterGain);
    this.windLowSource.start(now, this.rng.range(0, 2.5));

    this.windAirSource = this.trackPersistentSource(ctx.createBufferSource());
    this.windAirSource.buffer = this.pinkNoiseBuffer;
    this.windAirSource.loop = true;

    this.windAirFilter = this.trackPersistent(ctx.createBiquadFilter());
    this.windAirFilter.type = 'bandpass';
    initParam(this.windAirFilter.frequency, 540, now);
    initParam(this.windAirFilter.Q, 1.45, now);
    this.trackPersistentParam(this.windAirFilter.frequency);

    this.windAirGain = this.trackPersistent(ctx.createGain());
    initParam(this.windAirGain.gain, 0.02, now);
    this.trackPersistentParam(this.windAirGain.gain);

    this.windAirSource.connect(this.windAirFilter);
    this.windAirFilter.connect(this.windAirGain);
    this.windAirGain.connect(this.subMasterGain);
    this.windAirSource.start(now, this.rng.range(0, 3.5));

    // 3. Soft Nocturnal Insect Layer
    this.insectNoiseSource = this.trackPersistentSource(ctx.createBufferSource());
    this.insectNoiseSource.buffer = this.pinkNoiseBuffer;
    this.insectNoiseSource.loop = true;

    this.insectBpfA = this.trackPersistent(ctx.createBiquadFilter());
    this.insectBpfA.type = 'bandpass';
    initParam(this.insectBpfA.frequency, 3250, now);
    initParam(this.insectBpfA.Q, 12.0, now);

    this.insectBpfB = this.trackPersistent(ctx.createBiquadFilter());
    this.insectBpfB.type = 'bandpass';
    initParam(this.insectBpfB.frequency, 3820, now);
    initParam(this.insectBpfB.Q, 14.0, now);

    this.insectAmGain = this.trackPersistent(ctx.createGain());
    initParam(this.insectAmGain.gain, 0.55, now);

    this.insectAmOsc = this.trackPersistentSource(ctx.createOscillator());
    this.insectAmOsc.type = 'sine';
    initParam(this.insectAmOsc.frequency, 16.5, now);
    this.insectAmDepth = this.trackPersistent(ctx.createGain());
    initParam(this.insectAmDepth.gain, 0.42, now);
    this.insectAmOsc.connect(this.insectAmDepth);
    this.insectAmDepth.connect(this.insectAmGain.gain);

    this.insectOutGain = this.trackPersistent(ctx.createGain());
    initParam(this.insectOutGain.gain, 0.0001, now);
    this.trackPersistentParam(this.insectOutGain.gain);

    this.insectNoiseSource.connect(this.insectBpfA);
    this.insectNoiseSource.connect(this.insectBpfB);
    this.insectBpfA.connect(this.insectAmGain);
    this.insectBpfB.connect(this.insectAmGain);
    this.insectAmGain.connect(this.insectOutGain);
    this.insectOutGain.connect(this.subMasterGain);

    this.insectNoiseSource.start(now, this.rng.range(0, 2.0));
    this.insectAmOsc.start(now);
  }

  private trackPersistent<T extends AudioNode>(node: T): T {
    this.persistentRegistry.trackNode(node);
    this.parentRegistry.trackNode(node);
    return node;
  }

  private trackPersistentPanner(panner: PannerNode): PannerNode {
    this.persistentRegistry.trackPanner(panner);
    this.parentRegistry.trackPanner(panner);
    return panner;
  }

  private trackPersistentSource<T extends AudioScheduledSourceNode>(src: T): T {
    this.persistentRegistry.trackSource(src);
    this.parentRegistry.trackSource(src);
    return src;
  }

  private trackPersistentParam(param: AudioParam): AudioParam {
    this.persistentRegistry.trackParam(param);
    this.parentRegistry.trackParam(param);
    return param;
  }

  private createTransientBatch(now: number): TransientBatch {
    const registry = new AudioResourceRegistry();
    const gainNode = this.ctx.createGain();
    initParam(gainNode.gain, 1.0, now);
    registry.trackNode(gainNode);
    this.parentRegistry.trackNode(gainNode);
    registry.trackParam(gainNode.gain);
    this.parentRegistry.trackParam(gainNode.gain);
    gainNode.connect(this.subMasterGain);
    return {
      gainNode,
      registry,
      activeVoices: 0,
      retireAt: 0
    };
  }

  private sweepRetiringBatches(now: number): void {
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

  private trackTransient<T extends AudioNode>(batch: TransientBatch, node: T): T {
    batch.registry.trackNode(node);
    this.parentRegistry.trackNode(node);
    return node;
  }

  private trackTransientPanner(batch: TransientBatch, panner: PannerNode): PannerNode {
    batch.registry.trackPanner(panner);
    this.parentRegistry.trackPanner(panner);
    return panner;
  }

  private trackTransientSource<T extends AudioScheduledSourceNode>(
    batch: TransientBatch,
    src: T
  ): T {
    batch.registry.trackSource(src);
    this.parentRegistry.trackSource(src);
    return src;
  }

  private untrackTransient(batch: TransientBatch, node: AudioNode): void {
    batch.registry.untrackNode(node);
    this.parentRegistry.untrackNode(node);
  }

  private untrackTransientPanner(batch: TransientBatch, panner: PannerNode): void {
    batch.registry.untrackPanner(panner);
    this.parentRegistry.untrackPanner(panner);
  }

  private untrackTransientSource(
    batch: TransientBatch,
    src: AudioScheduledSourceNode
  ): void {
    batch.registry.untrackSource(src);
    this.parentRegistry.untrackSource(src);
  }

  public getNearestWaterDistance(): number | null {
    return this.nearestWaterDistance;
  }

  public getActiveVoiceCount(): number {
    return 3 + this.currentBatch.activeVoices;
  }

  public update(
    dt: number,
    playerPos: THREE.Vector3,
    windStrength: number,
    sunElevationY: number,
    terrainData: TerrainData | null,
    listenerForward?: THREE.Vector3,
    listenerUp?: THREE.Vector3,
    submersionDepth = 0.0
  ): void {
    if (this.disposed) {
      return;
    }

    const safeDt = clampFinite(dt, 0.0, 0.1, 1 / 60);
    const safeSubmersion = clampFinite(submersionDepth, 0.0, 128.0, 0.0);
    const isSubmerged = safeSubmersion > 1e-3;
    const now = this.ctx.currentTime;
    this.sweepRetiringBatches(now);
    const px = clampFinite(playerPos.x, -4096, 4096, 0);
    const py = clampFinite(playerPos.y, -256, 2048, 2);
    const pz = clampFinite(playerPos.z, -4096, 4096, 0);

    if (listenerForward) {
      this.listenerForward.set(
        clampFinite(listenerForward.x, -1, 1, 0),
        clampFinite(listenerForward.y, -1, 1, 0),
        clampFinite(listenerForward.z, -1, 1, -1)
      );
    }
    if (listenerUp) {
      this.listenerUp.set(
        clampFinite(listenerUp.x, -1, 1, 0),
        clampFinite(listenerUp.y, -1, 1, 1),
        clampFinite(listenerUp.z, -1, 1, 0)
      );
    }

    // 1. Update Nearest-Water HRTF Emitter
    if (terrainData && !terrainData.isDisposed()) {
      const nearest = terrainData.findNearestWater(px, pz);
      const dist = clampFinite(nearest.distance, 0, 2048, 400);
      this.nearestWaterDistance = dist;
      this.lastWaterCoords.x = clampFinite(nearest.x, -2048, 2048, px);
      this.lastWaterCoords.z = clampFinite(nearest.z, -2048, 2048, pz);

      const targetX = this.lastWaterCoords.x;
      const targetY = WATER_LEVEL + 0.35;
      const targetZ = this.lastWaterCoords.z;

      if (!this.hasWaterPos) {
        this.smoothedWaterPos.set(targetX, targetY, targetZ);
        this.hasWaterPos = true;
      } else {
        const smoothAlpha = 1.0 - Math.exp(-safeDt * 6.0);
        this.smoothedWaterPos.x += (targetX - this.smoothedWaterPos.x) * smoothAlpha;
        this.smoothedWaterPos.y = targetY;
        this.smoothedWaterPos.z += (targetZ - this.smoothedWaterPos.z) * smoothAlpha;
      }

      setTargetSafe(this.waterPanner.positionX, this.smoothedWaterPos.x, now, 0.04, 0);
      setTargetSafe(this.waterPanner.positionY, this.smoothedWaterPos.y, now, 0.04, 0.35);
      setTargetSafe(this.waterPanner.positionZ, this.smoothedWaterPos.z, now, 0.04, 0);

      const waterCues = computeSpatialCues(
        this.smoothedWaterPos.x - px,
        this.smoothedWaterPos.y - py,
        this.smoothedWaterPos.z - pz,
        this.listenerForward.x,
        this.listenerForward.y,
        this.listenerForward.z,
        this.listenerUp.x,
        this.listenerUp.y,
        this.listenerUp.z,
        0.78
      );
      const waterRearMult = 1.0 - 0.14 * waterCues.rearFactor;
      const targetEarL = isSubmerged ? 1.0 : waterCues.earGainL * waterRearMult;
      const targetEarR = isSubmerged ? 1.0 : waterCues.earGainR * waterRearMult;
      setTargetSafe(this.waterEarGainL.gain, targetEarL, now, 0.05, 1.0);
      setTargetSafe(this.waterEarGainR.gain, targetEarR, now, 0.05, 1.0);

      const flow = terrainData.sampleRiverFlow(targetX, targetZ);
      const flowSpeed = clampFinite(Math.hypot(flow.x, flow.z), 0.0, 1.6, 0.35);

      const baseLpf = clampFinite(
        2450.0 * Math.exp(-dist / 85.0) + 240.0,
        240,
        2650,
        960
      );
      const lpfCutoff = isSubmerged
        ? clampFinite(560.0 - 90.0 * smoothstep(0.0, 5.0, safeSubmersion), 420, 640, 520)
        : clampFinite(
            baseLpf * (1.0 - 0.38 * waterCues.rearFactor),
            220,
            2650,
            960
          );
      setTargetSafe(this.waterDistLpf.frequency, lpfCutoff, now, 0.10, 960);

      const proximity = 1.0 / (1.0 + Math.pow(dist / 34.0, 1.38));
      const targetWaterGain = isSubmerged
        ? 0.19
        : clampFinite(
            proximity * (0.65 + 0.35 * flowSpeed) * 0.21,
            0.0001,
            0.30,
            0.02
          );
      setTargetSafe(this.waterMasterGain.gain, targetWaterGain, now, 0.18, 0.02);
    } else {
      this.nearestWaterDistance = null;
      setTargetSafe(this.waterMasterGain.gain, 0.0001, now, 0.2, 0.0001);
    }

    // 2. Update Altitude & Gust Wind (quietly damped into warm stillness when submerged)
    const safeWind = clampFinite(windStrength, 0.15, 1.4, 0.52);
    const gustNorm = clampFinite((safeWind - 0.15) / 1.25, 0.0, 1.0, 0.3);
    const altitude = Math.max(0.0, py - WATER_LEVEL);
    const altNorm = clampFinite((altitude - 4.0) / 140.0, 0.0, 1.0, 0.0);
    const airOpenScale = isSubmerged ? 0.18 : 1.0;

    const lowGain = clampFinite(
      (0.034 + 0.11 * gustNorm + 0.055 * altNorm) * (isSubmerged ? 0.55 : 1.0),
      0.01,
      0.26,
      0.06
    );
    const lowFreq = clampFinite(
      isSubmerged ? 120 : 145 + 175 * gustNorm + 75 * altNorm,
      100,
      480,
      195
    );
    setTargetSafe(this.windLowGain.gain, lowGain, now, 0.24, 0.06);
    setTargetSafe(this.windLowFilter.frequency, lowFreq, now, 0.24, 195);

    const airGain = clampFinite(
      (0.010 + 0.055 * gustNorm * (0.45 + 0.55 * altNorm)) * airOpenScale,
      0.0005,
      0.15,
      0.022
    );
    const airFreq = clampFinite(390 + 460 * gustNorm + 190 * altNorm, 280, 1280, 540);
    setTargetSafe(this.windAirGain.gain, airGain, now, 0.24, 0.022);
    setTargetSafe(this.windAirFilter.frequency, airFreq, now, 0.24, 540);

    // 3. Time-of-Day Wildlife (paused quietly while underwater)
    const dayFactor = smoothstep(-0.08, 0.16, sunElevationY);
    const nightFactor = 1.0 - dayFactor;

    // Continuous nocturnal insects swell
    const insectTarget = isSubmerged
      ? 0.0001
      : clampFinite(nightFactor * nightFactor * 0.022, 0.0001, 0.032, 0.0001);
    setTargetSafe(this.insectOutGain.gain, insectTarget, now, 0.25, 0.0001);

    if (isSubmerged) {
      return;
    }

    // Day birdsong
    if (dayFactor > 0.18) {
      this.birdCountdownSec -= safeDt;
      if (this.birdCountdownSec <= 0) {
        this.triggerBirdsong(px, py, pz, dayFactor);
        const density = 0.45 + 0.55 * dayFactor;
        this.birdCountdownSec = this.rng.range(5.8, 15.5) / density;
      }
    }

    // Night owls & riverbank amphibians
    if (nightFactor > 0.18) {
      this.owlCountdownSec -= safeDt;
      if (this.owlCountdownSec <= 0) {
        this.triggerOwlCall(px, py, pz, nightFactor);
        this.owlCountdownSec = this.rng.range(12.0, 25.0);
      }

      if (this.nearestWaterDistance !== null && this.nearestWaterDistance < 115.0) {
        this.frogCountdownSec -= safeDt;
        if (this.frogCountdownSec <= 0) {
          const proximity = clampFinite(1.0 - this.nearestWaterDistance / 115.0, 0.1, 1.0, 0.4);
          this.triggerFrogChorus(nightFactor * proximity, px, py, pz);
          this.frogCountdownSec = this.rng.range(3.6, 8.8);
        }
      }
    }
  }

  private attachTransientSpatializer(
    batch: TransientBatch,
    panner: PannerNode,
    dx: number,
    dy: number,
    dz: number,
    now: number
  ): () => void {
    const cues = computeSpatialCues(
      dx,
      dy,
      dz,
      this.listenerForward.x,
      this.listenerForward.y,
      this.listenerForward.z,
      this.listenerUp.x,
      this.listenerUp.y,
      this.listenerUp.z,
      0.78
    );
    const rearMult = 1.0 - 0.14 * cues.rearFactor;

    const splitter = this.trackTransient(batch, this.ctx.createChannelSplitter(2));
    const gainL = this.trackTransient(batch, this.ctx.createGain());
    initParam(gainL.gain, cues.earGainL * rearMult, now);
    const gainR = this.trackTransient(batch, this.ctx.createGain());
    initParam(gainR.gain, cues.earGainR * rearMult, now);
    const merger = this.trackTransient(batch, this.ctx.createChannelMerger(2));

    panner.connect(splitter);
    splitter.connect(gainL, 0);
    splitter.connect(gainR, 1);
    gainL.connect(merger, 0, 0);
    gainR.connect(merger, 0, 1);
    merger.connect(batch.gainNode);

    return (): void => {
      safeDisconnect(splitter);
      safeDisconnect(gainL);
      safeDisconnect(gainR);
      safeDisconnect(merger);
      this.untrackTransient(batch, splitter);
      this.untrackTransient(batch, gainL);
      this.untrackTransient(batch, gainR);
      this.untrackTransient(batch, merger);
    };
  }

  private triggerBirdsong(px: number, py: number, pz: number, dayFactor: number): void {
    const now = this.ctx.currentTime;
    const batch = this.currentBatch;
    const angle = this.rng.range(0, Math.PI * 2.0);
    const radius = this.rng.range(28, 86);
    const bx = clampFinite(px + Math.cos(angle) * radius, -2048, 2048, px);
    const by = clampFinite(py + this.rng.range(3.0, 18.0), 2.0, 500, py + 6.0);
    const bz = clampFinite(pz + Math.sin(angle) * radius, -2048, 2048, pz);

    const panner = this.trackTransientPanner(batch, this.ctx.createPanner());
    panner.panningModel = 'HRTF';
    panner.distanceModel = 'inverse';
    panner.refDistance = 12.0;
    panner.maxDistance = 260.0;
    panner.rolloffFactor = 1.0;
    initParam(panner.positionX, bx, now);
    initParam(panner.positionY, by, now);
    initParam(panner.positionZ, bz, now);
    const cleanupSpatial = this.attachTransientSpatializer(
      batch,
      panner,
      bx - px,
      by - py,
      bz - pz,
      now
    );

    const chirpCount = this.rng.int(1, 4);
    let cursor = now + 0.02;
    const baseFreq = this.rng.range(1550, 2950);
    const amp = clampFinite(dayFactor * this.rng.range(0.026, 0.048), 0.004, 0.07, 0.032);

    for (let i = 0; i < chirpCount; i++) {
      const chirpDur = this.rng.range(0.08, 0.21);
      const startTime = cursor;
      const endTime = startTime + chirpDur;
      const chirpFreq = clampFinite(baseFreq * this.rng.range(0.88, 1.18), 1200, 3400, 2100);
      const targetFreq = clampFinite(
        chirpFreq * (this.rng.chance(0.55) ? 1.18 : 0.82),
        1150,
        3600,
        2000
      );

      const carrier = this.trackTransientSource(batch, this.ctx.createOscillator());
      carrier.type = 'sine';
      initParam(carrier.frequency, chirpFreq, startTime);
      expRampSafe(carrier.frequency, targetFreq, endTime, 800);

      const mod = this.trackTransientSource(batch, this.ctx.createOscillator());
      mod.type = 'sine';
      initParam(mod.frequency, chirpFreq * 2.0, startTime);
      const modGain = this.trackTransient(batch, this.ctx.createGain());
      initParam(modGain.gain, chirpFreq * 0.14, startTime);

      const env = this.trackTransient(batch, this.ctx.createGain());
      initParam(env.gain, 0.0001, startTime);
      linearRampSafe(env.gain, amp, startTime + chirpDur * 0.25, amp);
      expRampSafe(env.gain, 0.0001, endTime, 0.0001);

      mod.connect(modGain);
      modGain.connect(carrier.frequency);
      carrier.connect(env);
      env.connect(panner);

      batch.activeVoices++;
      const isLast = i === chirpCount - 1;
      let cleaned = false;
      const cleanup = (): void => {
        if (cleaned) return;
        cleaned = true;
        batch.activeVoices = Math.max(0, batch.activeVoices - 1);
        safeDisconnect(mod);
        safeDisconnect(modGain);
        safeDisconnect(carrier);
        safeDisconnect(env);
        this.untrackTransientSource(batch, mod);
        this.untrackTransientSource(batch, carrier);
        this.untrackTransient(batch, modGain);
        this.untrackTransient(batch, env);
        if (isLast) {
          cleanupSpatial();
          safeDisconnect(panner);
          this.untrackTransientPanner(batch, panner);
        }
      };

      carrier.onended = cleanup;
      carrier.start(startTime);
      mod.start(startTime);
      carrier.stop(endTime + 0.02);
      mod.stop(endTime + 0.02);

      cursor = endTime + this.rng.range(0.07, 0.19);
    }
  }

  private triggerOwlCall(px: number, py: number, pz: number, nightFactor: number): void {
    const now = this.ctx.currentTime;
    const batch = this.currentBatch;
    const angle = this.rng.range(0, Math.PI * 2.0);
    const radius = this.rng.range(52, 125);
    const ox = clampFinite(px + Math.cos(angle) * radius, -2048, 2048, px);
    const oy = clampFinite(py + this.rng.range(5.0, 22.0), 3.0, 500, py + 8.0);
    const oz = clampFinite(pz + Math.sin(angle) * radius, -2048, 2048, pz);

    const panner = this.trackTransientPanner(batch, this.ctx.createPanner());
    panner.panningModel = 'HRTF';
    panner.distanceModel = 'inverse';
    panner.refDistance = 18.0;
    panner.maxDistance = 320.0;
    panner.rolloffFactor = 0.95;
    initParam(panner.positionX, ox, now);
    initParam(panner.positionY, oy, now);
    initParam(panner.positionZ, oz, now);

    const lpf = this.trackTransient(batch, this.ctx.createBiquadFilter());
    lpf.type = 'lowpass';
    initParam(lpf.frequency, 640, now);
    lpf.connect(panner);
    const cleanupSpatial = this.attachTransientSpatializer(
      batch,
      panner,
      ox - px,
      oy - py,
      oz - pz,
      now
    );

    const baseHz = this.rng.range(360, 465);
    const amp = clampFinite(nightFactor * 0.068, 0.008, 0.10, 0.042);
    const notes = [
      { offset: 0.02, dur: 0.34 },
      { offset: 0.56, dur: 0.78 }
    ];

    for (let i = 0; i < notes.length; i++) {
      const n = notes[i];
      const t0 = now + n.offset;
      const t1 = t0 + n.dur;

      const osc1 = this.trackTransientSource(batch, this.ctx.createOscillator());
      osc1.type = 'sine';
      initParam(osc1.frequency, baseHz, t0);
      expRampSafe(osc1.frequency, baseHz * 0.91, t1, 200);

      const osc2 = this.trackTransientSource(batch, this.ctx.createOscillator());
      osc2.type = 'sine';
      initParam(osc2.frequency, baseHz * 2.0, t0);
      const osc2Gain = this.trackTransient(batch, this.ctx.createGain());
      initParam(osc2Gain.gain, 0.16, t0);

      const env = this.trackTransient(batch, this.ctx.createGain());
      initParam(env.gain, 0.0001, t0);
      linearRampSafe(env.gain, amp, t0 + 0.11, amp);
      expRampSafe(env.gain, 0.0001, t1, 0.0001);

      osc1.connect(env);
      osc2.connect(osc2Gain);
      osc2Gain.connect(env);
      env.connect(lpf);

      batch.activeVoices++;
      const isLast = i === notes.length - 1;
      let cleaned = false;
      const cleanup = (): void => {
        if (cleaned) return;
        cleaned = true;
        batch.activeVoices = Math.max(0, batch.activeVoices - 1);
        safeDisconnect(osc1);
        safeDisconnect(osc2);
        safeDisconnect(osc2Gain);
        safeDisconnect(env);
        this.untrackTransientSource(batch, osc1);
        this.untrackTransientSource(batch, osc2);
        this.untrackTransient(batch, osc2Gain);
        this.untrackTransient(batch, env);
        if (isLast) {
          cleanupSpatial();
          safeDisconnect(lpf);
          safeDisconnect(panner);
          this.untrackTransient(batch, lpf);
          this.untrackTransientPanner(batch, panner);
        }
      };

      osc1.onended = cleanup;
      osc1.start(t0);
      osc2.start(t0);
      osc1.stop(t1 + 0.03);
      osc2.stop(t1 + 0.03);
    }
  }

  private triggerFrogChorus(weight: number, px: number, py: number, pz: number): void {
    const now = this.ctx.currentTime;
    const batch = this.currentBatch;
    const fx = clampFinite(this.lastWaterCoords.x + this.rng.range(-12, 12), -2048, 2048, 0);
    const fy = WATER_LEVEL + 0.2;
    const fz = clampFinite(this.lastWaterCoords.z + this.rng.range(-12, 12), -2048, 2048, 0);

    const panner = this.trackTransientPanner(batch, this.ctx.createPanner());
    panner.panningModel = 'HRTF';
    panner.distanceModel = 'inverse';
    panner.refDistance = 8.0;
    panner.maxDistance = 180.0;
    panner.rolloffFactor = 1.1;
    initParam(panner.positionX, fx, now);
    initParam(panner.positionY, fy, now);
    initParam(panner.positionZ, fz, now);

    const formant = this.trackTransient(batch, this.ctx.createBiquadFilter());
    formant.type = 'bandpass';
    initParam(formant.frequency, this.rng.range(390, 500), now);
    initParam(formant.Q, 3.2, now);
    formant.connect(panner);
    const cleanupSpatial = this.attachTransientSpatializer(
      batch,
      panner,
      fx - px,
      fy - py,
      fz - pz,
      now
    );

    const pulses = this.rng.int(2, 3);
    const amp = clampFinite(weight * 0.055, 0.004, 0.08, 0.03);

    for (let i = 0; i < pulses; i++) {
      const t0 = now + 0.02 + i * 0.18;
      const t1 = t0 + 0.11;

      const osc = this.trackTransientSource(batch, this.ctx.createOscillator());
      osc.type = 'triangle';
      const startPitch = this.rng.range(165, 205);
      initParam(osc.frequency, startPitch, t0);
      linearRampSafe(osc.frequency, startPitch * 1.45, t1, startPitch * 1.3);

      const env = this.trackTransient(batch, this.ctx.createGain());
      initParam(env.gain, 0.0001, t0);
      linearRampSafe(env.gain, amp, t0 + 0.02, amp);
      expRampSafe(env.gain, 0.0001, t1, 0.0001);

      osc.connect(env);
      env.connect(formant);

      batch.activeVoices++;
      const isLast = i === pulses - 1;
      let cleaned = false;
      const cleanup = (): void => {
        if (cleaned) return;
        cleaned = true;
        batch.activeVoices = Math.max(0, batch.activeVoices - 1);
        safeDisconnect(osc);
        safeDisconnect(env);
        this.untrackTransientSource(batch, osc);
        this.untrackTransient(batch, env);
        if (isLast) {
          cleanupSpatial();
          safeDisconnect(formant);
          safeDisconnect(panner);
          this.untrackTransient(batch, formant);
          this.untrackTransientPanner(batch, panner);
        }
      };

      osc.onended = cleanup;
      osc.start(t0);
      osc.stop(t1 + 0.02);
    }
  }

  public reset(nextRng: SeedRNG): void {
    if (this.disposed) {
      return;
    }
    this.rng = nextRng;
    const now = this.ctx.currentTime;
    this.sweepRetiringBatches(now);

    const retiring = this.currentBatch;
    setTargetSafe(retiring.gainNode.gain, 0.0001, now, 0.03, 0.0001);
    retiring.retireAt = now + 0.20;
    this.retiringBatches.push(retiring);
    this.currentBatch = this.createTransientBatch(now);

    this.nearestWaterDistance = null;
    this.hasWaterPos = false;
    this.birdCountdownSec = this.rng.range(3.0, 6.5);
    this.owlCountdownSec = this.rng.range(9.0, 16.0);
    this.frogCountdownSec = this.rng.range(3.0, 6.0);

    this.subMasterGain.gain.cancelScheduledValues(now);
    setTargetSafe(this.subMasterGain.gain, 0.12, now, 0.035, 0.12);
    setTargetSafe(this.subMasterGain.gain, 1.0, now + 0.12, 0.22, 1.0);

    setTargetSafe(this.waterMasterGain.gain, 0.0001, now, 0.06, 0.0001);
    setTargetSafe(this.windLowGain.gain, 0.01, now, 0.06, 0.01);
    setTargetSafe(this.windAirGain.gain, 0.005, now, 0.06, 0.005);
    setTargetSafe(this.insectOutGain.gain, 0.0001, now, 0.06, 0.0001);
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
    this.persistentRegistry.disposeWithParent(this.parentRegistry);
    safeDisconnect(this.subMasterGain);
  }
}
