import * as THREE from 'three';
import type { ColossalSpecies } from '../colossals/ColossalBase';
import { SeedRNG } from '../core/SeedRNG';
import { Ambience3D } from './Ambience3D';
import {
  type AudioBusGainsSnapshot,
  type AudioNodeTopologySnapshot,
  AudioResourceRegistry,
  type AudioStateSnapshot,
  type AudioUpdateParams,
  type AudioVolumes,
  type FootstepSurface,
  type ShimmerMode,
  clampFinite,
  createSeamlessBrownNoiseBuffer,
  createSeamlessPinkNoiseBuffer,
  createSoftClipCurve,
  finiteOr,
  initParam,
  safeDisconnect,
  safeStopSource,
  setTargetSafe,
  smoothstep
} from './audioUtils';
import { ColossalVoices } from './ColossalVoices';
import { EtherealMusic } from './EtherealMusic';
import { Footsteps } from './Footsteps';

const SHIMMER_WORKLET_PROCESSOR_NAME = 'lumyns-shimmer-pitch-shifter';
const SHIMMER_FEEDBACK_MAX = 0.42;
const SHIMMER_FEEDBACK_DEFAULT = 0.34;
const FOCUS_MUSIC_DUCK_GAIN = Math.pow(10.0, -2.5 / 20.0); // -2.5 dB (~0.749894)
const AIR_LPF_HZ = 20000.0;
const UNDERWATER_LPF_SHALLOW_HZ = 680.0;
const UNDERWATER_LPF_DEEP_HZ = 480.0;

const SHIMMER_WORKLET_CODE = `
class LumynsShimmerPitchShifter extends AudioWorkletProcessor {
  constructor() {
    super();
    this.alive = true;
    this.bufSize = 16384;
    this.mask = 16383;
    this.grainLen = 4096;
    this.writeIdx = 0;
    this.bufL = new Float32Array(this.bufSize);
    this.bufR = new Float32Array(this.bufSize);
    this.phaseOct = 0.0;
    this.phaseFifth = 0.25;
    this.port.onmessage = (event) => {
      if (event && event.data && event.data.type === 'dispose') {
        this.alive = false;
      }
    };
  }

  readTap(buf, writePos, phaseNorm) {
    const delay = phaseNorm * this.grainLen;
    let readPos = writePos - delay;
    if (readPos < 0) readPos += this.bufSize;
    const i0 = Math.floor(readPos) & this.mask;
    const i1 = (i0 + 1) & this.mask;
    const frac = readPos - Math.floor(readPos);
    const s0 = buf[i0];
    const s1 = buf[i1];
    return s0 + (s1 - s0) * frac;
  }

  process(inputs, outputs) {
    if (!this.alive) {
      return false;
    }
    const input = inputs[0];
    const output = outputs[0];
    if (!output || output.length === 0) {
      return true;
    }

    const inL = input && input[0] ? input[0] : null;
    const inR = input && input[1] ? input[1] : inL;
    const outL = output[0];
    const outR = output[1] || output[0];
    const frames = outL.length;

    const stepOct = 1.0 / this.grainLen;
    const stepFifth = 0.498307 / this.grainLen;

    for (let i = 0; i < frames; i++) {
      const xl = inL ? inL[i] : 0.0;
      const xr = inR ? inR[i] : 0.0;
      this.bufL[this.writeIdx] = Number.isFinite(xl) ? xl : 0.0;
      this.bufR[this.writeIdx] = Number.isFinite(xr) ? xr : 0.0;

      // Octave (+12st) dual-tap COLA
      const pOct0 = this.phaseOct;
      const pOct1 = (pOct0 + 0.5) % 1.0;
      const wOct0 = Math.sin(Math.PI * pOct0);
      const wOct1 = Math.sin(Math.PI * pOct1);
      const gOct0 = wOct0 * wOct0;
      const gOct1 = wOct1 * wOct1;

      const octL =
        this.readTap(this.bufL, this.writeIdx, pOct0) * gOct0 +
        this.readTap(this.bufL, this.writeIdx, pOct1) * gOct1;
      const octR =
        this.readTap(this.bufR, this.writeIdx, pOct0) * gOct0 +
        this.readTap(this.bufR, this.writeIdx, pOct1) * gOct1;

      // Fifth (+7st) dual-tap COLA with stereo phase spread
      const pF0L = this.phaseFifth;
      const pF1L = (pF0L + 0.5) % 1.0;
      const pF0R = (pF0L + 0.25) % 1.0;
      const pF1R = (pF0R + 0.5) % 1.0;

      const wFL0 = Math.sin(Math.PI * pF0L);
      const wFL1 = Math.sin(Math.PI * pF1L);
      const wFR0 = Math.sin(Math.PI * pF0R);
      const wFR1 = Math.sin(Math.PI * pF1R);

      const fifthL =
        this.readTap(this.bufL, this.writeIdx, pF0L) * (wFL0 * wFL0) +
        this.readTap(this.bufL, this.writeIdx, pF1L) * (wFL1 * wFL1);
      const fifthR =
        this.readTap(this.bufR, this.writeIdx, pF0R) * (wFR0 * wFR0) +
        this.readTap(this.bufR, this.writeIdx, pF1R) * (wFR1 * wFR1);

      let yL = octL * 0.56 + fifthL * 0.44;
      let yR = octR * 0.56 + fifthR * 0.44;
      if (Math.abs(yL) < 1e-12) yL = 0.0;
      if (Math.abs(yR) < 1e-12) yR = 0.0;

      outL[i] = Number.isFinite(yL) ? Math.max(-2.0, Math.min(2.0, yL)) : 0.0;
      outR[i] = Number.isFinite(yR) ? Math.max(-2.0, Math.min(2.0, yR)) : 0.0;

      this.writeIdx = (this.writeIdx + 1) & this.mask;
      this.phaseOct -= stepOct;
      if (this.phaseOct < 0.0) this.phaseOct += 1.0;
      this.phaseFifth -= stepFifth;
      if (this.phaseFifth < 0.0) this.phaseFifth += 1.0;
    }

    return true;
  }
}

registerProcessor('${SHIMMER_WORKLET_PROCESSOR_NAME}', LumynsShimmerPitchShifter);
`;

export interface AudioEngineOptions {
  seedRng: SeedRNG;
}

export class AudioEngine {
  private rng: SeedRNG;
  private ctx: AudioContext | null = null;
  private unlocked = false;
  private unlockInFlight: Promise<boolean> | null = null;
  private shimmerMode: ShimmerMode = 'uninitialized';
  private disposed = false;

  private readonly volumes: AudioVolumes = {
    master: 0.85,
    music: 0.78,
    ambience: 0.82,
    colossals: 0.88
  };

  private focusTargetId: string | null = null;
  private focused = false;

  private readonly registry = new AudioResourceRegistry();
  private readonly activeBlobUrls = new Set<string>();
  private readonly shimmerPitchNodes: AudioNode[] = [];
  private readonly shimmerPitchSources: AudioScheduledSourceNode[] = [];
  private workletNode: AudioWorkletNode | null = null;

  // Buses & FX Nodes
  private musicInputGain: GainNode | null = null;
  private musicDuckGain: GainNode | null = null;
  private musicBusGain: GainNode | null = null;
  private musicDryGain: GainNode | null = null;
  private musicValleySendGain: GainNode | null = null;
  private musicShimmerSendGain: GainNode | null = null;

  private ambienceInputGain: GainNode | null = null;
  private ambienceBusGain: GainNode | null = null;
  private ambienceDryGain: GainNode | null = null;
  private ambienceValleySendGain: GainNode | null = null;

  private colossalInputGain: GainNode | null = null;
  private colossalWetInputGain: GainNode | null = null;
  private colossalBusGain: GainNode | null = null;
  private colossalWetBusGain: GainNode | null = null;
  private colossalDryGain: GainNode | null = null;
  private colossalPreDelay: DelayNode | null = null;
  private colossalValleySendGain: GainNode | null = null;
  private colossalShimmerSendGain: GainNode | null = null;

  private valleyConvolver: ConvolverNode | null = null;
  private valleyWarmLpf: BiquadFilterNode | null = null;
  private valleyReturnGain: GainNode | null = null;

  private shimmerInputGain: GainNode | null = null;
  private shimmerHpf: BiquadFilterNode | null = null;
  private shimmerLpf: BiquadFilterNode | null = null;
  private shimmerShaper: WaveShaperNode | null = null;
  private shimmerPreDelay: DelayNode | null = null;
  private shimmerDampLpf: BiquadFilterNode | null = null;
  private shimmerFeedbackGain: GainNode | null = null;
  private shimmerToValleyGain: GainNode | null = null;

  private preMasterSumGain: GainNode | null = null;
  private masterHpf: BiquadFilterNode | null = null;
  private underwaterLpf: BiquadFilterNode | null = null;
  private glueCompressor: DynamicsCompressorNode | null = null;
  private brickwallLimiter: DynamicsCompressorNode | null = null;
  private masterCeilingShaper: WaveShaperNode | null = null;
  private masterGain: GainNode | null = null;
  private lastUnderwaterCutoffHz = AIR_LPF_HZ;

  // Shared Noise Buffers
  private pinkNoiseBuffer: AudioBuffer | null = null;
  private brownNoiseBuffer: AudioBuffer | null = null;

  // Subsystems
  private etherealMusic: EtherealMusic | null = null;
  private ambience3D: Ambience3D | null = null;
  private footsteps: Footsteps | null = null;
  private colossalVoices: ColossalVoices | null = null;

  private readonly lastListenerPos = new THREE.Vector3(0, 1.7, 0);
  private readonly lastListenerForward = new THREE.Vector3(0, 0, -1);
  private readonly lastListenerUp = new THREE.Vector3(0, 1, 0);
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpForward = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3();

  constructor(options: AudioEngineOptions) {
    this.rng = options.seedRng;
  }

  public isUnlocked(): boolean {
    return this.unlocked && this.ctx !== null && this.ctx.state === 'running';
  }

  public getVolumes(): AudioVolumes {
    return { ...this.volumes };
  }

  public setVolumes(partial: Partial<AudioVolumes>): AudioVolumes {
    if (partial.master !== undefined && Number.isFinite(partial.master)) {
      this.volumes.master = clampFinite(partial.master, 0, 1, this.volumes.master);
    }
    if (partial.music !== undefined && Number.isFinite(partial.music)) {
      this.volumes.music = clampFinite(partial.music, 0, 1, this.volumes.music);
    }
    if (partial.ambience !== undefined && Number.isFinite(partial.ambience)) {
      this.volumes.ambience = clampFinite(partial.ambience, 0, 1, this.volumes.ambience);
    }
    if (partial.colossals !== undefined && Number.isFinite(partial.colossals)) {
      this.volumes.colossals = clampFinite(partial.colossals, 0, 1, this.volumes.colossals);
    }

    this.applyVolumeGains();
    return this.getVolumes();
  }

  private rampBusGain(param: AudioParam, target: number, now: number): void {
    const safeTarget = finiteOr(target, 0.0);
    const safeNow = Math.max(0.0, finiteOr(now, 0.0));
    const current = finiteOr(param.value, safeTarget);
    param.cancelScheduledValues(safeNow);
    if (!this.ctx || this.ctx.state !== 'running') {
      param.setValueAtTime(safeTarget, safeNow);
    } else {
      param.setValueAtTime(current, safeNow);
      param.linearRampToValueAtTime(safeTarget, safeNow + 0.03);
    }
  }

  private applyVolumeGains(): void {
    if (!this.ctx) {
      return;
    }
    const now = this.ctx.currentTime;
    const m = this.volumes.master * this.volumes.master;
    const mu = this.volumes.music * this.volumes.music;
    const am = this.volumes.ambience * this.volumes.ambience;
    const co = this.volumes.colossals * this.volumes.colossals;

    if (this.masterGain) {
      this.rampBusGain(this.masterGain.gain, this.unlocked ? m : 0.0, now);
    }
    if (this.musicBusGain) {
      this.rampBusGain(this.musicBusGain.gain, mu, now);
    }
    if (this.ambienceBusGain) {
      this.rampBusGain(this.ambienceBusGain.gain, am, now);
    }
    if (this.colossalBusGain) {
      this.rampBusGain(this.colossalBusGain.gain, co, now);
    }
    if (this.colossalWetBusGain) {
      this.rampBusGain(this.colossalWetBusGain.gain, co, now);
    }
  }

  public setFocusTarget(colossalId: string | null, focused: boolean): void {
    this.focusTargetId = colossalId;
    this.focused = focused && colossalId !== null;

    if (this.ctx && this.musicDuckGain) {
      const now = this.ctx.currentTime;
      const targetDuck = this.focused ? FOCUS_MUSIC_DUCK_GAIN : 1.0;
      setTargetSafe(this.musicDuckGain.gain, targetDuck, now, 0.16, 1.0);
    }

    this.colossalVoices?.setFocusTarget(this.focusTargetId, this.focused);
  }

  public async unlock(): Promise<boolean> {
    if (this.disposed) {
      return false;
    }
    if (this.ctx && this.ctx.state === 'running' && this.unlocked) {
      return true;
    }
    if (this.unlockInFlight) {
      return this.unlockInFlight;
    }

    const promise = this.performUnlock().finally(() => {
      if (this.unlockInFlight === promise) {
        this.unlockInFlight = null;
      }
    });
    this.unlockInFlight = promise;
    return promise;
  }

  private async performUnlock(): Promise<boolean> {
    try {
      if (!this.ctx) {
        const AudioCtxCtor =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext })
            .webkitAudioContext;
        if (!AudioCtxCtor) {
          return false;
        }
        this.ctx = new AudioCtxCtor({ latencyHint: 'playback' });
      }

      if (this.disposed || !this.ctx) {
        return false;
      }

      if (!this.masterGain) {
        this.buildStaticGraph(this.ctx);
      }

      if (this.ctx.state === 'suspended') {
        await this.ctx.resume().catch(() => undefined);
      }

      if (this.disposed || !this.ctx) {
        return false;
      }

      if (this.shimmerMode === 'uninitialized') {
        await this.setupShimmerPitchShifter(this.ctx);
      }

      if (this.disposed || !this.ctx) {
        return false;
      }

      this.ensureSubsystems(this.ctx);

      const running = (this.ctx.state as string) === 'running';
      this.unlocked = running;
      this.applyVolumeGains();
      this.setFocusTarget(this.focusTargetId, this.focused);
      this.applyListenerValues(
        this.lastListenerPos,
        this.lastListenerForward,
        this.lastListenerUp
      );

      return running;
    } catch {
      return false;
    }
  }

  private buildStaticGraph(ctx: AudioContext): void {
    const now = ctx.currentTime;

    this.pinkNoiseBuffer = createSeamlessPinkNoiseBuffer(
      ctx,
      this.rng.fork('pink-noise'),
      6.0,
      2
    );
    this.brownNoiseBuffer = createSeamlessBrownNoiseBuffer(
      ctx,
      this.rng.fork('brown-noise'),
      6.0,
      1
    );

    // Master Chain
    this.preMasterSumGain = this.registry.trackNode(ctx.createGain());
    initParam(this.preMasterSumGain.gain, 0.70, now);
    this.registry.trackParam(this.preMasterSumGain.gain);

    this.masterHpf = this.registry.trackNode(ctx.createBiquadFilter());
    this.masterHpf.type = 'highpass';
    initParam(this.masterHpf.frequency, 24.0, now);
    initParam(this.masterHpf.Q, 0.707, now);
    this.registry.trackParam(this.masterHpf.frequency);

    this.underwaterLpf = this.registry.trackNode(ctx.createBiquadFilter());
    this.underwaterLpf.type = 'lowpass';
    initParam(this.underwaterLpf.frequency, AIR_LPF_HZ, now);
    initParam(this.underwaterLpf.Q, 0.72, now);
    this.registry.trackParam(this.underwaterLpf.frequency);
    this.lastUnderwaterCutoffHz = AIR_LPF_HZ;

    this.glueCompressor = this.registry.trackNode(ctx.createDynamicsCompressor());
    initParam(this.glueCompressor.threshold, -16.0, now);
    initParam(this.glueCompressor.knee, 22.0, now);
    initParam(this.glueCompressor.ratio, 2.0, now);
    initParam(this.glueCompressor.attack, 0.03, now);
    initParam(this.glueCompressor.release, 0.30, now);

    this.brickwallLimiter = this.registry.trackNode(ctx.createDynamicsCompressor());
    initParam(this.brickwallLimiter.threshold, -2.0, now);
    initParam(this.brickwallLimiter.knee, 1.0, now);
    initParam(this.brickwallLimiter.ratio, 20.0, now);
    initParam(this.brickwallLimiter.attack, 0.001, now);
    initParam(this.brickwallLimiter.release, 0.085, now);

    this.masterCeilingShaper = this.registry.trackNode(ctx.createWaveShaper());
    this.masterCeilingShaper.curve = this.createTransparentCeilingCurve(2049, 0.885, 0.80);
    this.masterCeilingShaper.oversample = '2x';

    this.masterGain = this.registry.trackNode(ctx.createGain());
    initParam(this.masterGain.gain, 0.0, now);
    this.registry.trackParam(this.masterGain.gain);

    this.preMasterSumGain.connect(this.masterHpf);
    this.masterHpf.connect(this.underwaterLpf);
    this.underwaterLpf.connect(this.glueCompressor);
    this.glueCompressor.connect(this.brickwallLimiter);
    this.brickwallLimiter.connect(this.masterCeilingShaper);
    this.masterCeilingShaper.connect(this.masterGain);
    this.masterGain.connect(ctx.destination);

    // Valley Convolver (4.6s deterministic stereo amphitheater IR with velvet warmth LPF)
    this.valleyConvolver = this.registry.trackNode(ctx.createConvolver());
    this.valleyConvolver.normalize = true;
    this.valleyConvolver.buffer = this.createValleyImpulseResponse(
      ctx,
      this.rng.fork('valley-ir')
    );

    this.valleyWarmLpf = this.registry.trackNode(ctx.createBiquadFilter());
    this.valleyWarmLpf.type = 'lowpass';
    initParam(this.valleyWarmLpf.frequency, 3400.0, now);
    initParam(this.valleyWarmLpf.Q, 0.60, now);
    this.registry.trackParam(this.valleyWarmLpf.frequency);

    this.valleyReturnGain = this.registry.trackNode(ctx.createGain());
    initParam(this.valleyReturnGain.gain, 0.85, now);
    this.registry.trackParam(this.valleyReturnGain.gain);

    this.valleyConvolver.connect(this.valleyWarmLpf);
    this.valleyWarmLpf.connect(this.valleyReturnGain);
    this.valleyReturnGain.connect(this.preMasterSumGain);

    // Shimmer Feedback Loop (pitch shifter connected asynchronously/synchronously right after)
    this.shimmerInputGain = this.registry.trackNode(ctx.createGain());
    initParam(this.shimmerInputGain.gain, 1.0, now);

    this.shimmerHpf = this.registry.trackNode(ctx.createBiquadFilter());
    this.shimmerHpf.type = 'highpass';
    initParam(this.shimmerHpf.frequency, 260.0, now);
    initParam(this.shimmerHpf.Q, 0.707, now);

    this.shimmerLpf = this.registry.trackNode(ctx.createBiquadFilter());
    this.shimmerLpf.type = 'lowpass';
    initParam(this.shimmerLpf.frequency, 2600.0, now);
    initParam(this.shimmerLpf.Q, 0.65, now);

    this.shimmerShaper = this.registry.trackNode(ctx.createWaveShaper());
    this.shimmerShaper.curve = createSoftClipCurve(2049, 1.25);
    this.shimmerShaper.oversample = '2x';

    this.shimmerPreDelay = this.registry.trackNode(ctx.createDelay(0.2));
    initParam(this.shimmerPreDelay.delayTime, 0.035, now);

    this.shimmerDampLpf = this.registry.trackNode(ctx.createBiquadFilter());
    this.shimmerDampLpf.type = 'lowpass';
    initParam(this.shimmerDampLpf.frequency, 2350.0, now);
    initParam(this.shimmerDampLpf.Q, 0.65, now);
    this.registry.trackParam(this.shimmerDampLpf.frequency);

    this.shimmerFeedbackGain = this.registry.trackNode(ctx.createGain());
    initParam(
      this.shimmerFeedbackGain.gain,
      Math.min(SHIMMER_FEEDBACK_MAX, SHIMMER_FEEDBACK_DEFAULT),
      now
    );
    this.registry.trackParam(this.shimmerFeedbackGain.gain);

    this.shimmerToValleyGain = this.registry.trackNode(ctx.createGain());
    initParam(this.shimmerToValleyGain.gain, 0.68, now);

    this.shimmerInputGain.connect(this.shimmerHpf);
    this.shimmerHpf.connect(this.shimmerLpf);
    this.shimmerLpf.connect(this.shimmerShaper);
    this.shimmerShaper.connect(this.shimmerPreDelay);
    this.shimmerDampLpf.connect(this.shimmerFeedbackGain);

    // Feedback return & send to ValleyConvolverNode
    this.shimmerFeedbackGain.connect(this.shimmerInputGain);
    this.shimmerFeedbackGain.connect(this.shimmerToValleyGain);
    this.shimmerToValleyGain.connect(this.valleyConvolver);

    // Sub-buses
    // 1. MusicBus
    this.musicInputGain = this.registry.trackNode(ctx.createGain());
    initParam(this.musicInputGain.gain, 1.0, now);

    this.musicDuckGain = this.registry.trackNode(ctx.createGain());
    initParam(this.musicDuckGain.gain, 1.0, now);
    this.registry.trackParam(this.musicDuckGain.gain);

    this.musicBusGain = this.registry.trackNode(ctx.createGain());
    initParam(this.musicBusGain.gain, this.volumes.music * this.volumes.music, now);
    this.registry.trackParam(this.musicBusGain.gain);

    this.musicDryGain = this.registry.trackNode(ctx.createGain());
    initParam(this.musicDryGain.gain, 1.0, now);

    this.musicValleySendGain = this.registry.trackNode(ctx.createGain());
    initParam(this.musicValleySendGain.gain, 0.50, now);

    this.musicShimmerSendGain = this.registry.trackNode(ctx.createGain());
    initParam(this.musicShimmerSendGain.gain, 0.30, now);

    this.musicInputGain.connect(this.musicDuckGain);
    this.musicDuckGain.connect(this.musicBusGain);
    this.musicBusGain.connect(this.musicDryGain);
    this.musicBusGain.connect(this.musicValleySendGain);
    this.musicBusGain.connect(this.musicShimmerSendGain);
    this.musicDryGain.connect(this.preMasterSumGain);
    this.musicValleySendGain.connect(this.valleyConvolver);
    this.musicShimmerSendGain.connect(this.shimmerInputGain);

    // 2. AmbienceBus
    this.ambienceInputGain = this.registry.trackNode(ctx.createGain());
    initParam(this.ambienceInputGain.gain, 1.0, now);

    this.ambienceBusGain = this.registry.trackNode(ctx.createGain());
    initParam(
      this.ambienceBusGain.gain,
      this.volumes.ambience * this.volumes.ambience,
      now
    );
    this.registry.trackParam(this.ambienceBusGain.gain);

    this.ambienceDryGain = this.registry.trackNode(ctx.createGain());
    initParam(this.ambienceDryGain.gain, 1.0, now);

    this.ambienceValleySendGain = this.registry.trackNode(ctx.createGain());
    initParam(this.ambienceValleySendGain.gain, 0.22, now);

    this.ambienceInputGain.connect(this.ambienceBusGain);
    this.ambienceBusGain.connect(this.ambienceDryGain);
    this.ambienceBusGain.connect(this.ambienceValleySendGain);
    this.ambienceDryGain.connect(this.preMasterSumGain);
    this.ambienceValleySendGain.connect(this.valleyConvolver);

    // 3. ColossalBus (separated directional Dry vs 75ms Haas pre-delayed Valley Wet)
    this.colossalInputGain = this.registry.trackNode(ctx.createGain());
    initParam(this.colossalInputGain.gain, 1.0, now);

    this.colossalWetInputGain = this.registry.trackNode(ctx.createGain());
    initParam(this.colossalWetInputGain.gain, 1.0, now);

    this.colossalBusGain = this.registry.trackNode(ctx.createGain());
    initParam(
      this.colossalBusGain.gain,
      this.volumes.colossals * this.volumes.colossals,
      now
    );
    this.registry.trackParam(this.colossalBusGain.gain);

    this.colossalWetBusGain = this.registry.trackNode(ctx.createGain());
    initParam(
      this.colossalWetBusGain.gain,
      this.volumes.colossals * this.volumes.colossals,
      now
    );
    this.registry.trackParam(this.colossalWetBusGain.gain);

    this.colossalDryGain = this.registry.trackNode(ctx.createGain());
    initParam(this.colossalDryGain.gain, 1.0, now);

    this.colossalPreDelay = this.registry.trackNode(ctx.createDelay(0.25));
    initParam(this.colossalPreDelay.delayTime, 0.075, now);

    this.colossalValleySendGain = this.registry.trackNode(ctx.createGain());
    initParam(this.colossalValleySendGain.gain, 0.58, now);

    this.colossalShimmerSendGain = this.registry.trackNode(ctx.createGain());
    initParam(this.colossalShimmerSendGain.gain, 0.20, now);

    this.colossalInputGain.connect(this.colossalBusGain);
    this.colossalBusGain.connect(this.colossalDryGain);
    this.colossalDryGain.connect(this.preMasterSumGain);

    this.colossalWetInputGain.connect(this.colossalWetBusGain);
    this.colossalWetBusGain.connect(this.colossalPreDelay);
    this.colossalPreDelay.connect(this.colossalValleySendGain);
    this.colossalPreDelay.connect(this.colossalShimmerSendGain);
    this.colossalValleySendGain.connect(this.valleyConvolver);
    this.colossalShimmerSendGain.connect(this.shimmerInputGain);
  }

  private createTransparentCeilingCurve(
    samples = 2049,
    ceiling = 0.885,
    kneeStart = 0.80
  ): Float32Array<ArrayBuffer> {
    const count = Math.max(257, samples);
    const curve = new Float32Array(new ArrayBuffer(count * 4));
    const head = Math.max(1e-4, ceiling - kneeStart);
    for (let i = 0; i < count; i++) {
      const x = (i / (count - 1)) * 2.0 - 1.0;
      const absX = Math.abs(x);
      if (absX <= kneeStart) {
        curve[i] = x;
      } else {
        const sign = x < 0 ? -1.0 : 1.0;
        curve[i] = sign * (kneeStart + head * Math.tanh((absX - kneeStart) / head));
      }
    }
    return curve;
  }

  private createValleyImpulseResponse(ctx: AudioContext, irRng: SeedRNG): AudioBuffer {
    const sr = Math.max(22050, Math.min(192000, ctx.sampleRate || 48000));
    const durationSec = 4.6;
    const length = Math.floor(sr * durationSec);
    const buffer = ctx.createBuffer(2, length, sr);
    const chL = buffer.getChannelData(0);
    const chR = buffer.getChannelData(1);

    // 1. Amphitheater early reflections (18 deterministic stereo taps, 10..112ms)
    const tapCount = 18;
    for (let k = 0; k < tapCount; k++) {
      const frac = k / (tapCount - 1);
      const tSec = 0.011 + 0.102 * Math.pow(frac, 1.35) + irRng.range(-0.002, 0.002);
      const idx = Math.max(1, Math.min(length - 2, Math.floor(tSec * sr)));
      const pan = (k % 2 === 0 ? -1 : 1) * irRng.range(0.25, 0.88);
      const angle = (pan + 1.0) * 0.25 * Math.PI;
      const amp = 0.42 * Math.exp(-tSec / 0.078) * (irRng.chance(0.5) ? 1 : -1);
      chL[idx] += amp * Math.cos(angle);
      chR[idx] += amp * Math.sin(angle);
    }

    // 2. Frequency-damped diffuse amphitheater tail
    let lpL = 0.0;
    let lpR = 0.0;
    let energySq = 0.0;

    const gaussian = (): number => {
      const u1 = Math.max(1e-7, irRng.next());
      const u2 = irRng.next();
      return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
    };

    for (let i = 0; i < length; i++) {
      const t = i / sr;
      const onset = smoothstep(0.018, 0.085, t);
      const tailFade = 1.0 - smoothstep(4.15, durationSec, t);
      const decay = 0.62 * Math.exp(-t / 1.48) + 0.38 * Math.exp(-t / 2.65);
      const cutoffHz = 4100.0 * Math.exp(-t / 1.25) + 320.0;
      const alpha = 1.0 - Math.exp((-2.0 * Math.PI * cutoffHz) / sr);

      const nL = gaussian();
      const nR = gaussian();
      lpL += alpha * (nL - lpL);
      lpR += alpha * (nR - lpR);

      const env = onset * decay * tailFade;
      chL[i] += lpL * env * 0.45;
      chR[i] += lpR * env * 0.45;

      energySq += chL[i] * chL[i] + chR[i] * chR[i];
    }

    // Ensure exact zero endpoints & consistent RMS across sample rates
    const rms = Math.sqrt(energySq / Math.max(1, length * 2));
    const normScale = rms > 1e-6 ? 0.14 / rms : 1.0;
    for (let i = 0; i < length; i++) {
      chL[i] = Number.isFinite(chL[i] * normScale) ? chL[i] * normScale : 0.0;
      chR[i] = Number.isFinite(chR[i] * normScale) ? chR[i] * normScale : 0.0;
    }
    chL[length - 1] = 0.0;
    chR[length - 1] = 0.0;

    return buffer;
  }

  private async setupShimmerPitchShifter(ctx: AudioContext): Promise<void> {
    if (!this.shimmerPreDelay || !this.shimmerDampLpf || !this.shimmerFeedbackGain) {
      return;
    }

    if (
      typeof AudioWorkletNode !== 'undefined' &&
      ctx.audioWorklet &&
      typeof ctx.audioWorklet.addModule === 'function'
    ) {
      let blobUrl: string | null = null;
      try {
        const blob = new Blob([SHIMMER_WORKLET_CODE], {
          type: 'application/javascript'
        });
        blobUrl = URL.createObjectURL(blob);
        this.activeBlobUrls.add(blobUrl);

        await ctx.audioWorklet.addModule(blobUrl);

        if (this.disposed || this.ctx !== ctx) {
          return;
        }

        const worklet = new AudioWorkletNode(ctx, SHIMMER_WORKLET_PROCESSOR_NAME, {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [2]
        });
        this.workletNode = worklet;
        this.registry.trackNode(worklet);
        this.shimmerPitchNodes.push(worklet);

        this.shimmerPreDelay.connect(worklet);
        worklet.connect(this.shimmerDampLpf);
        this.shimmerMode = 'worklet';
        return;
      } catch {
        // Silently fall through to dual-DelayNode quadrature fallback
      } finally {
        if (blobUrl) {
          URL.revokeObjectURL(blobUrl);
          this.activeBlobUrls.delete(blobUrl);
        }
      }
    }

    if (!this.disposed && this.ctx === ctx) {
      this.setupQuadraturePitchShifterFallback(ctx);
    }
  }

  private setupQuadraturePitchShifterFallback(ctx: AudioContext): void {
    if (!this.shimmerPreDelay || !this.shimmerDampLpf || !this.shimmerFeedbackGain) {
      return;
    }

    const now = ctx.currentTime;
    const sumGain = this.registry.trackNode(ctx.createGain());
    initParam(sumGain.gain, 1.0, now);
    sumGain.connect(this.shimmerDampLpf);
    this.shimmerPitchNodes.push(sumGain);

    // +12st (ratio 2.0, weight 0.56) and +5th (ratio 1.498307, weight 0.44)
    this.buildQuadratureVoicePair(ctx, 2.0, 0.56, sumGain, now);
    this.buildQuadratureVoicePair(ctx, 1.498307, 0.44, sumGain, now);
    this.shimmerMode = 'quadrature-fallback';
  }

  private buildQuadratureVoicePair(
    ctx: AudioContext,
    pitchRatio: number,
    voiceWeight: number,
    dest: AudioNode,
    now: number
  ): void {
    if (!this.shimmerPreDelay) {
      return;
    }
    const sr = Math.max(22050, ctx.sampleRate || 48000);
    const windowSec = 0.08;
    const cycleSec = windowSec / Math.max(0.05, pitchRatio - 1.0);
    const len = Math.max(256, Math.round(sr * cycleSec));

    const rampBufA = ctx.createBuffer(1, len, sr);
    const rampBufB = ctx.createBuffer(1, len, sr);
    const winBufA = ctx.createBuffer(1, len, sr);
    const winBufB = ctx.createBuffer(1, len, sr);

    const rA = rampBufA.getChannelData(0);
    const rB = rampBufB.getChannelData(0);
    const wA = winBufA.getChannelData(0);
    const wB = winBufB.getChannelData(0);

    for (let i = 0; i < len; i++) {
      const pA = i / len;
      const pB = (pA + 0.5) % 1.0;

      // Downward sawtooth ramp so playback rate = 1 - d(delay)/dt = pitchRatio
      rA[i] = (1.0 - pA) * windowSec;
      rB[i] = (1.0 - pB) * windowSec;

      const sA = Math.sin(Math.PI * pA);
      const sB = Math.sin(Math.PI * pB);
      wA[i] = sA * sA * voiceWeight;
      wB[i] = sB * sB * voiceWeight;
    }

    const buildBranch = (rampBuf: AudioBuffer, winBuf: AudioBuffer): void => {
      if (!this.shimmerPreDelay) return;
      const delay = this.registry.trackNode(ctx.createDelay(0.2));
      initParam(delay.delayTime, 0.002, now);

      const tapGain = this.registry.trackNode(ctx.createGain());
      initParam(tapGain.gain, 0.0, now);

      const rampSrc = this.registry.trackSource(ctx.createBufferSource());
      rampSrc.buffer = rampBuf;
      rampSrc.loop = true;

      const winSrc = this.registry.trackSource(ctx.createBufferSource());
      winSrc.buffer = winBuf;
      winSrc.loop = true;

      this.shimmerPreDelay.connect(delay);
      delay.connect(tapGain);
      tapGain.connect(dest);

      rampSrc.connect(delay.delayTime);
      winSrc.connect(tapGain.gain);

      rampSrc.start(now);
      winSrc.start(now);

      this.shimmerPitchNodes.push(delay, tapGain, rampSrc, winSrc);
      this.shimmerPitchSources.push(rampSrc, winSrc);
    };

    buildBranch(rampBufA, winBufA);
    buildBranch(rampBufB, winBufB);
  }

  private ensureSubsystems(ctx: AudioContext): void {
    if (!this.pinkNoiseBuffer || !this.brownNoiseBuffer) {
      return;
    }

    if (!this.etherealMusic && this.musicInputGain) {
      this.etherealMusic = new EtherealMusic(
        ctx,
        this.musicInputGain,
        this.rng.fork('music'),
        this.pinkNoiseBuffer,
        this.brownNoiseBuffer,
        this.registry
      );
    }

    if (!this.ambience3D && this.ambienceInputGain) {
      this.ambience3D = new Ambience3D(
        ctx,
        this.ambienceInputGain,
        this.rng.fork('ambience'),
        this.pinkNoiseBuffer,
        this.brownNoiseBuffer,
        this.registry
      );
    }

    if (!this.footsteps && this.ambienceInputGain) {
      this.footsteps = new Footsteps(
        ctx,
        this.ambienceInputGain,
        this.rng.fork('footsteps'),
        this.pinkNoiseBuffer,
        this.registry
      );
    }

    if (!this.colossalVoices && this.colossalInputGain && this.colossalWetInputGain) {
      this.colossalVoices = new ColossalVoices(
        ctx,
        this.colossalInputGain,
        this.rng.fork('colossals'),
        this.pinkNoiseBuffer,
        this.brownNoiseBuffer,
        this.registry,
        this.colossalWetInputGain
      );
      this.colossalVoices.setFocusTarget(this.focusTargetId, this.focused);
    }
  }

  public syncListener(camera: THREE.PerspectiveCamera): void {
    if (this.disposed) {
      return;
    }
    camera.updateMatrixWorld();
    camera.getWorldPosition(this.tmpPos);
    camera.getWorldDirection(this.tmpForward);
    this.tmpUp.set(0, 1, 0).transformDirection(camera.matrixWorld).normalize();

    if (
      !Number.isFinite(this.tmpPos.x) ||
      !Number.isFinite(this.tmpPos.y) ||
      !Number.isFinite(this.tmpPos.z) ||
      !Number.isFinite(this.tmpForward.x) ||
      !Number.isFinite(this.tmpForward.y) ||
      !Number.isFinite(this.tmpForward.z) ||
      !Number.isFinite(this.tmpUp.x) ||
      !Number.isFinite(this.tmpUp.y) ||
      !Number.isFinite(this.tmpUp.z)
    ) {
      return;
    }

    this.lastListenerPos.copy(this.tmpPos);
    this.lastListenerForward.copy(this.tmpForward);
    this.lastListenerUp.copy(this.tmpUp);

    this.applyListenerValues(this.tmpPos, this.tmpForward, this.tmpUp);
  }

  private applyListenerValues(
    pos: THREE.Vector3,
    fwd: THREE.Vector3,
    up: THREE.Vector3
  ): void {
    if (!this.ctx) {
      return;
    }
    const listener = this.ctx.listener;
    const now = this.ctx.currentTime;

    if (
      'positionX' in listener &&
      listener.positionX !== undefined &&
      listener.forwardX !== undefined &&
      listener.upX !== undefined
    ) {
      setTargetSafe(listener.positionX, pos.x, now, 0.025, pos.x);
      setTargetSafe(listener.positionY, pos.y, now, 0.025, pos.y);
      setTargetSafe(listener.positionZ, pos.z, now, 0.025, pos.z);

      setTargetSafe(listener.forwardX, fwd.x, now, 0.025, 0);
      setTargetSafe(listener.forwardY, fwd.y, now, 0.025, 0);
      setTargetSafe(listener.forwardZ, fwd.z, now, 0.025, -1);

      setTargetSafe(listener.upX, up.x, now, 0.025, 0);
      setTargetSafe(listener.upY, up.y, now, 0.025, 1);
      setTargetSafe(listener.upZ, up.z, now, 0.025, 0);
    } else {
      const legacy = listener as unknown as {
        setPosition?: (x: number, y: number, z: number) => void;
        setOrientation?: (
          fx: number,
          fy: number,
          fz: number,
          ux: number,
          uy: number,
          uz: number
        ) => void;
      };
      legacy.setPosition?.(pos.x, pos.y, pos.z);
      legacy.setOrientation?.(fwd.x, fwd.y, fwd.z, up.x, up.y, up.z);
    }
  }

  public update(params: AudioUpdateParams): void {
    if (this.disposed) {
      return;
    }

    this.syncListener(params.camera);

    if (!this.ctx || !this.unlocked || this.ctx.state !== 'running') {
      return;
    }

    const u = params.shared.uniforms;
    const dt = clampFinite(params.dt, 0.0, 0.1, 1 / 60);
    const tod = params.timeOfDay.getTimeOfDay();
    const bio = u.uBioluminescence.value;
    const windStrength = u.uWindStrength.value;
    const sunElevY = u.uSunDir.value.y;
    const submersionDepth = clampFinite(u.uSubmersionDepth.value, 0.0, 128.0, 0.0);
    const isSubmerged = u.uUnderwater.value > 0.5 || submersionDepth > 1e-3;

    if (this.underwaterLpf) {
      const now = this.ctx.currentTime;
      const depthT = smoothstep(0.0, 4.5, submersionDepth);
      const targetHz = isSubmerged
        ? UNDERWATER_LPF_SHALLOW_HZ -
          (UNDERWATER_LPF_SHALLOW_HZ - UNDERWATER_LPF_DEEP_HZ) * depthT
        : AIR_LPF_HZ;
      const tau = isSubmerged ? 0.14 : 0.055;
      setTargetSafe(this.underwaterLpf.frequency, targetHz, now, tau, AIR_LPF_HZ);
      this.lastUnderwaterCutoffHz = targetHz;
    }

    this.etherealMusic?.update(dt, tod, bio);
    this.ambience3D?.update(
      dt,
      this.lastListenerPos,
      windStrength,
      sunElevY,
      params.terrainData,
      this.lastListenerForward,
      this.lastListenerUp,
      isSubmerged ? Math.max(0.01, submersionDepth) : 0.0
    );
    this.footsteps?.sweepRetiring();
    const colossals = params.colossalDirector?.getActiveColossals() ?? [];
    if (
      this.focused &&
      this.focusTargetId !== null &&
      params.colossalDirector &&
      !colossals.some(
        (c) =>
          !c.isDisposed() &&
          c.getState() !== 'departing' &&
          c.id === this.focusTargetId
      )
    ) {
      this.setFocusTarget(null, false);
    }
    this.colossalVoices?.update(
      dt,
      this.lastListenerPos,
      colossals,
      this.lastListenerForward,
      this.lastListenerUp
    );
  }

  public triggerFootstep(
    surface: FootstepSurface,
    speedNorm = 0.65,
    waterDepth = 0.0
  ): boolean {
    if (this.disposed || !this.isUnlocked() || !this.footsteps) {
      return false;
    }
    return this.footsteps.trigger(surface, speedNorm, waterDepth);
  }

  public triggerColossalVoice(species: ColossalSpecies): boolean {
    if (this.disposed || !this.isUnlocked() || !this.colossalVoices) {
      return false;
    }
    return this.colossalVoices.triggerPhrase(
      species,
      this.lastListenerPos,
      this.lastListenerForward
    );
  }

  public resetForNewWorld(seed: string): void {
    if (this.disposed) {
      return;
    }
    this.rng = new SeedRNG(seed).fork('audio');
    this.setFocusTarget(null, false);

    this.etherealMusic?.reset(this.rng.fork('music'));
    this.ambience3D?.reset(this.rng.fork('ambience'));
    this.footsteps?.reset(this.rng.fork('footsteps'));
    this.colossalVoices?.reset(this.rng.fork('colossals'));
  }

  public getState(): AudioStateSnapshot {
    const busGains: AudioBusGainsSnapshot = {
      master: this.masterGain ? this.masterGain.gain.value : 0.0,
      music: this.musicBusGain ? this.musicBusGain.gain.value : 0.0,
      ambience: this.ambienceBusGain ? this.ambienceBusGain.gain.value : 0.0,
      colossals: this.colossalBusGain ? this.colossalBusGain.gain.value : 0.0,
      musicDuck: this.musicDuckGain ? this.musicDuckGain.gain.value : 1.0,
      shimmerFeedback: this.shimmerFeedbackGain
        ? this.shimmerFeedbackGain.gain.value
        : 0.0
    };

    const busFinite =
      Number.isFinite(busGains.master) &&
      Number.isFinite(busGains.music) &&
      Number.isFinite(busGains.ambience) &&
      Number.isFinite(busGains.colossals) &&
      Number.isFinite(busGains.musicDuck) &&
      Number.isFinite(busGains.shimmerFeedback);

    const activeVoices =
      (this.etherealMusic?.getActiveVoiceCount() ?? 0) +
      (this.ambience3D?.getActiveVoiceCount() ?? 0) +
      (this.footsteps?.getActiveVoiceCount() ?? 0) +
      (this.colossalVoices?.getActiveVoiceCount() ?? 0);

    const activeTimers =
      this.registry.getTimerCount() + (this.colossalVoices?.getTimerCount() ?? 0);

    const nodeTopology: AudioNodeTopologySnapshot = {
      preMasterSum: this.preMasterSumGain !== null,
      masterHpf: this.masterHpf !== null,
      glueCompressor: this.glueCompressor !== null,
      brickwallLimiter: this.brickwallLimiter !== null,
      valleyConvolver: this.valleyConvolver !== null,
      shimmerFeedbackLoop:
        this.shimmerInputGain !== null &&
        this.shimmerFeedbackGain !== null &&
        this.shimmerMode !== 'uninitialized',
      pannerCount: this.registry.getPannerCount(),
      totalNodes: this.registry.getNodeCount(),
      activeVoices,
      activeColossalEmitters: this.colossalVoices?.getEmitterCount() ?? 0,
      activeTimers
    };

    return {
      contextState: this.ctx ? this.ctx.state : 'uninitialized',
      unlocked: this.unlocked,
      sampleRate: this.ctx ? this.ctx.sampleRate : 0,
      shimmerMode: this.shimmerMode,
      volumes: this.getVolumes(),
      busGains,
      nodeTopology,
      finiteParamsValid: busFinite && this.registry.areAllParamsFinite(),
      listenerPosition: {
        x: this.lastListenerPos.x,
        y: this.lastListenerPos.y,
        z: this.lastListenerPos.z
      },
      nearestWaterDistance: this.ambience3D?.getNearestWaterDistance() ?? null,
      underwaterFilterHz: this.underwaterLpf
        ? finiteOr(this.underwaterLpf.frequency.value, this.lastUnderwaterCutoffHz)
        : this.lastUnderwaterCutoffHz,
      focusTargetId: this.focusTargetId,
      focused: this.focused,
      musicInBreathOfSilence: this.etherealMusic?.getInBreathOfSilence() ?? false,
      activeEmitters: this.colossalVoices?.getSnapshots() ?? []
    };
  }

  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.unlocked = false;

    this.etherealMusic?.dispose();
    this.etherealMusic = null;

    this.ambience3D?.dispose();
    this.ambience3D = null;

    this.footsteps?.dispose();
    this.footsteps = null;

    this.colossalVoices?.dispose();
    this.colossalVoices = null;

    if (this.workletNode) {
      try {
        this.workletNode.port.postMessage({ type: 'dispose' });
      } catch {
        // Port may already be closed
      }
      this.workletNode = null;
    }

    for (const src of this.shimmerPitchSources) {
      safeStopSource(src);
    }
    this.shimmerPitchSources.length = 0;

    for (const node of this.shimmerPitchNodes) {
      safeDisconnect(node);
    }
    this.shimmerPitchNodes.length = 0;

    for (const blobUrl of this.activeBlobUrls) {
      URL.revokeObjectURL(blobUrl);
    }
    this.activeBlobUrls.clear();

    this.registry.disposeAll();

    this.musicInputGain = null;
    this.musicDuckGain = null;
    this.musicBusGain = null;
    this.musicDryGain = null;
    this.musicValleySendGain = null;
    this.musicShimmerSendGain = null;

    this.ambienceInputGain = null;
    this.ambienceBusGain = null;
    this.ambienceDryGain = null;
    this.ambienceValleySendGain = null;

    this.colossalInputGain = null;
    this.colossalWetInputGain = null;
    this.colossalBusGain = null;
    this.colossalWetBusGain = null;
    this.colossalDryGain = null;
    this.colossalPreDelay = null;
    this.colossalValleySendGain = null;
    this.colossalShimmerSendGain = null;

    this.valleyConvolver = null;
    this.valleyWarmLpf = null;
    this.valleyReturnGain = null;

    this.shimmerInputGain = null;
    this.shimmerHpf = null;
    this.shimmerLpf = null;
    this.shimmerShaper = null;
    this.shimmerPreDelay = null;
    this.shimmerDampLpf = null;
    this.shimmerFeedbackGain = null;
    this.shimmerToValleyGain = null;

    this.preMasterSumGain = null;
    this.masterHpf = null;
    this.underwaterLpf = null;
    this.lastUnderwaterCutoffHz = AIR_LPF_HZ;
    this.glueCompressor = null;
    this.brickwallLimiter = null;
    this.masterCeilingShaper = null;
    this.masterGain = null;

    this.pinkNoiseBuffer = null;
    this.brownNoiseBuffer = null;
    this.shimmerMode = 'uninitialized';

    if (this.ctx) {
      const closing = this.ctx;
      this.ctx = null;
      void closing.close().catch(() => undefined);
    }
  }
}
