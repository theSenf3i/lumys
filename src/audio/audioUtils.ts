import type { ColossalSpecies, ColossalState } from '../colossals/ColossalBase';
import type { ColossalDirector } from '../colossals/ColossalDirector';
import type * as THREE from 'three';
import type { SeedRNG } from '../core/SeedRNG';
import type { SharedUniformsContext } from '../core/SharedUniforms';
import type { TerrainData } from '../core/TerrainData';
import type { TimeOfDayController } from '../core/TimeOfDay';

export interface AudioVolumes {
  master: number;
  music: number;
  ambience: number;
  colossals: number;
}

export type FootstepSurface = 'grass' | 'earth' | 'rock' | 'water' | 'swim';

export type ShimmerMode = 'uninitialized' | 'worklet' | 'quadrature-fallback';

export interface AudioUpdateParams {
  dt: number;
  camera: THREE.PerspectiveCamera;
  timeOfDay: TimeOfDayController;
  shared: SharedUniformsContext;
  terrainData: TerrainData | null;
  colossalDirector: ColossalDirector | null;
}

export interface AudioBusGainsSnapshot {
  master: number;
  music: number;
  ambience: number;
  colossals: number;
  musicDuck: number;
  shimmerFeedback: number;
}

export interface AudioNodeTopologySnapshot {
  preMasterSum: boolean;
  masterHpf: boolean;
  glueCompressor: boolean;
  brickwallLimiter: boolean;
  valleyConvolver: boolean;
  shimmerFeedbackLoop: boolean;
  pannerCount: number;
  totalNodes: number;
  activeVoices: number;
  activeColossalEmitters: number;
  activeTimers: number;
}

export interface AudioColossalEmitterSnapshot {
  id: string;
  species: ColossalSpecies;
  state: ColossalState;
  distance: number;
  lpfCutoffHz: number;
  focusGain: number;
  focused: boolean;
}

export interface AudioStateSnapshot {
  contextState: AudioContextState | 'uninitialized';
  unlocked: boolean;
  sampleRate: number;
  shimmerMode: ShimmerMode;
  volumes: AudioVolumes;
  busGains: AudioBusGainsSnapshot;
  nodeTopology: AudioNodeTopologySnapshot;
  finiteParamsValid: boolean;
  listenerPosition: { x: number; y: number; z: number };
  nearestWaterDistance: number | null;
  underwaterFilterHz: number;
  focusTargetId: string | null;
  focused: boolean;
  musicInBreathOfSilence: boolean;
  activeEmitters: AudioColossalEmitterSnapshot[];
}

export function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

export function clampFinite(
  value: number,
  min: number,
  max: number,
  fallback: number
): number {
  if (!Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, value));
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  if (!Number.isFinite(x) || !Number.isFinite(edge0) || !Number.isFinite(edge1)) {
    return 0.0;
  }
  const span = edge1 - edge0;
  if (Math.abs(span) < 1e-8) {
    return x >= edge1 ? 1.0 : 0.0;
  }
  const t = Math.max(0.0, Math.min(1.0, (x - edge0) / span));
  return t * t * (3.0 - 2.0 * t);
}

export interface SpatialCues {
  panLat: number;
  frontDot: number;
  rearFactor: number;
  earGainL: number;
  earGainR: number;
}

export function computeSpatialCues(
  dx: number,
  dy: number,
  dz: number,
  fwdX: number,
  fwdY: number,
  fwdZ: number,
  upX: number,
  upY: number,
  upZ: number,
  maxFarAttenuation = 0.815
): SpatialCues {
  const dist = Math.hypot(dx, dy, dz);
  if (!Number.isFinite(dist) || dist < 1e-4) {
    return {
      panLat: 0.0,
      frontDot: 1.0,
      rearFactor: 0.0,
      earGainL: 1.0,
      earGainR: 1.0
    };
  }

  const invD = 1.0 / dist;
  const ux = dx * invD;
  const uy = dy * invD;
  const uz = dz * invD;

  const fLen = Math.hypot(fwdX, fwdY, fwdZ);
  const fx = fLen > 1e-5 ? fwdX / fLen : 0.0;
  const fy = fLen > 1e-5 ? fwdY / fLen : 0.0;
  const fz = fLen > 1e-5 ? fwdZ / fLen : -1.0;

  const uLen = Math.hypot(upX, upY, upZ);
  const vx = uLen > 1e-5 ? upX / uLen : 0.0;
  const vy = uLen > 1e-5 ? upY / uLen : 1.0;
  const vz = uLen > 1e-5 ? upZ / uLen : 0.0;

  // Listener right = normalize(forward x up) in right-handed coordinates
  let rx = fy * vz - fz * vy;
  let ry = fz * vx - fx * vz;
  let rz = fx * vy - fy * vx;
  const rLen = Math.hypot(rx, ry, rz);
  if (rLen > 1e-5) {
    rx /= rLen;
    ry /= rLen;
    rz /= rLen;
  } else {
    rx = 1.0;
    ry = 0.0;
    rz = 0.0;
  }

  const panLat = clampFinite(ux * rx + uy * ry + uz * rz, -1.0, 1.0, 0.0);
  const frontDot = clampFinite(ux * fx + uy * fy + uz * fz, -1.0, 1.0, 1.0);
  const rearFactor = smoothstep(0.0, 0.85, -frontDot);

  const latAbs = Math.abs(panLat);
  const bias = Math.pow(latAbs, 0.92);
  const farRatio = Math.max(
    0.08,
    1.0 - bias * clampFinite(maxFarAttenuation, 0.0, 0.92, 0.815)
  );
  const norm = Math.sqrt(2.0 / (1.0 + farRatio * farRatio));
  const nearGain = norm;
  const farGain = norm * farRatio;

  return {
    panLat,
    frontDot,
    rearFactor,
    earGainL: panLat >= 0.0 ? farGain : nearGain,
    earGainR: panLat >= 0.0 ? nearGain : farGain
  };
}

export function midiToHz(midi: number): number {
  const safeMidi = clampFinite(midi, 12, 120, 60);
  return 440.0 * Math.pow(2.0, (safeMidi - 69.0) / 12.0);
}

export function initParam(
  param: AudioParam,
  value: number,
  time: number,
  fallback = 0.0
): void {
  const safeVal = finiteOr(value, fallback);
  const safeTime = Math.max(0.0, finiteOr(time, 0.0));
  param.setValueAtTime(safeVal, safeTime);
}

export function setTargetSafe(
  param: AudioParam,
  value: number,
  now: number,
  tau = 0.08,
  fallback = 0.0
): void {
  const safeVal = finiteOr(value, fallback);
  const safeNow = Math.max(0.0, finiteOr(now, 0.0));
  const safeTau = clampFinite(tau, 0.025, 2.0, 0.08);
  param.setTargetAtTime(safeVal, safeNow, safeTau);
}

export function linearRampSafe(
  param: AudioParam,
  value: number,
  endTime: number,
  fallback = 0.0
): void {
  const safeVal = finiteOr(value, fallback);
  const safeEnd = Math.max(0.0, finiteOr(endTime, 0.0));
  param.linearRampToValueAtTime(safeVal, safeEnd);
}

export function expRampSafe(
  param: AudioParam,
  value: number,
  endTime: number,
  floor = 0.0001
): void {
  const safeFloor = Math.max(1e-5, finiteOr(floor, 0.0001));
  const safeVal = Math.max(safeFloor, finiteOr(value, safeFloor));
  const safeEnd = Math.max(0.0, finiteOr(endTime, 0.0));
  param.exponentialRampToValueAtTime(safeVal, safeEnd);
}

export function safeDisconnect(node: AudioNode | null | undefined): void {
  if (!node) {
    return;
  }
  try {
    node.disconnect();
  } catch {
    // Node may already be disconnected
  }
}

export function safeStopSource(source: AudioScheduledSourceNode | null | undefined): void {
  if (!source) {
    return;
  }
  try {
    source.onended = null;
    source.stop();
  } catch {
    // Source may not have started or already stopped
  }
}

export function createSeamlessPinkNoiseBuffer(
  ctx: AudioContext,
  rng: SeedRNG,
  durationSec = 6.0,
  channels = 2
): AudioBuffer {
  const sr = Math.max(22050, finiteOr(ctx.sampleRate, 48000));
  const length = Math.max(1024, Math.floor(sr * clampFinite(durationSec, 1.0, 12.0, 6.0)));
  const overlap = Math.min(Math.floor(sr * 0.25), Math.floor(length * 0.2));
  const totalGen = length + overlap;
  const chCount = Math.max(1, Math.min(2, channels));
  const buffer = ctx.createBuffer(chCount, length, sr);

  for (let ch = 0; ch < chCount; ch++) {
    const temp = new Float32Array(totalGen);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    let b4 = 0;
    let b5 = 0;
    let b6 = 0;
    let peak = 1e-6;

    for (let i = 0; i < totalGen; i++) {
      const white = rng.range(-1.0, 1.0);
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      const pink = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
      b6 = white * 0.115926;
      temp[i] = pink;
      const abs = Math.abs(pink);
      if (abs > peak) {
        peak = abs;
      }
    }

    const scale = Math.min(1.0, 0.82 / peak);
    const out = buffer.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      let sample = temp[i] * scale;
      if (i < overlap) {
        const phase = (i / Math.max(1, overlap)) * (Math.PI * 0.5);
        const wIn = Math.sin(phase);
        const wOut = Math.cos(phase);
        const tailSample = temp[length + i] * scale;
        sample = sample * wIn + tailSample * wOut;
      }
      out[i] = Number.isFinite(sample) ? sample : 0.0;
    }
  }

  return buffer;
}

export function createSeamlessBrownNoiseBuffer(
  ctx: AudioContext,
  rng: SeedRNG,
  durationSec = 6.0,
  channels = 1
): AudioBuffer {
  const sr = Math.max(22050, finiteOr(ctx.sampleRate, 48000));
  const length = Math.max(1024, Math.floor(sr * clampFinite(durationSec, 1.0, 12.0, 6.0)));
  const overlap = Math.min(Math.floor(sr * 0.25), Math.floor(length * 0.2));
  const totalGen = length + overlap;
  const chCount = Math.max(1, Math.min(2, channels));
  const buffer = ctx.createBuffer(chCount, length, sr);

  const dcCoeff = Math.exp((-2.0 * Math.PI * 18.0) / sr);

  for (let ch = 0; ch < chCount; ch++) {
    const temp = new Float32Array(totalGen);
    let integ = 0.0;
    let prevIn = 0.0;
    let prevOut = 0.0;
    let peak = 1e-6;

    for (let i = 0; i < totalGen; i++) {
      const white = rng.range(-1.0, 1.0);
      integ = (integ + 0.024 * white) / 1.024;
      const hp = integ - prevIn + dcCoeff * prevOut;
      prevIn = integ;
      prevOut = hp;
      temp[i] = hp;
      const abs = Math.abs(hp);
      if (abs > peak) {
        peak = abs;
      }
    }

    const scale = Math.min(1.8, 0.8 / peak);
    const out = buffer.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      let sample = temp[i] * scale;
      if (i < overlap) {
        const phase = (i / Math.max(1, overlap)) * (Math.PI * 0.5);
        const wIn = Math.sin(phase);
        const wOut = Math.cos(phase);
        const tailSample = temp[length + i] * scale;
        sample = sample * wIn + tailSample * wOut;
      }
      out[i] = Number.isFinite(sample) ? sample : 0.0;
    }
  }

  return buffer;
}

export function createSoftClipCurve(
  samples = 2049,
  drive = 1.55
): Float32Array<ArrayBuffer> {
  const count = Math.max(257, samples);
  const curve = new Float32Array(new ArrayBuffer(count * 4));
  const norm = Math.tanh(drive);
  const safeNorm = Math.abs(norm) > 1e-6 ? norm : 1.0;

  for (let i = 0; i < count; i++) {
    const x = (i / (count - 1)) * 2.0 - 1.0;
    curve[i] = Math.tanh(x * drive) / safeNorm;
  }
  return curve;
}

export class AudioResourceRegistry {
  private readonly nodes = new Set<AudioNode>();
  private readonly panners = new Set<PannerNode>();
  private readonly sources = new Set<AudioScheduledSourceNode>();
  private readonly params = new Set<AudioParam>();
  private readonly timers = new Set<number>();

  public trackNode<T extends AudioNode>(node: T): T {
    this.nodes.add(node);
    return node;
  }

  public untrackNode(node: AudioNode): void {
    this.nodes.delete(node);
  }

  public trackPanner(panner: PannerNode): PannerNode {
    this.nodes.add(panner);
    this.panners.add(panner);
    return panner;
  }

  public untrackPanner(panner: PannerNode): void {
    this.panners.delete(panner);
    this.nodes.delete(panner);
  }

  public trackSource<T extends AudioScheduledSourceNode>(source: T): T {
    this.nodes.add(source);
    this.sources.add(source);
    return source;
  }

  public untrackSource(source: AudioScheduledSourceNode): void {
    this.sources.delete(source);
    this.nodes.delete(source);
  }

  public trackParam(param: AudioParam): AudioParam {
    this.params.add(param);
    return param;
  }

  public untrackParam(param: AudioParam): void {
    this.params.delete(param);
  }

  public setTimeoutSafe(fn: () => void, delayMs: number): number {
    const id = window.setTimeout(() => {
      this.timers.delete(id);
      fn();
    }, Math.max(0, finiteOr(delayMs, 0)));
    this.timers.add(id);
    return id;
  }

  public clearTimeoutSafe(id: number | null | undefined): void {
    if (id === null || id === undefined) {
      return;
    }
    if (this.timers.has(id)) {
      window.clearTimeout(id);
      this.timers.delete(id);
    }
  }

  public areAllParamsFinite(): boolean {
    for (const p of this.params) {
      if (!Number.isFinite(p.value)) {
        return false;
      }
    }
    return true;
  }

  public getNodeCount(): number {
    return this.nodes.size;
  }

  public getPannerCount(): number {
    return this.panners.size;
  }

  public getTimerCount(): number {
    return this.timers.size;
  }

  public clearTimersOnly(): void {
    for (const id of this.timers) {
      window.clearTimeout(id);
    }
    this.timers.clear();
  }

  public disposeAll(): void {
    this.clearTimersOnly();
    for (const src of this.sources) {
      safeStopSource(src);
    }
    this.sources.clear();
    for (const node of this.nodes) {
      safeDisconnect(node);
    }
    this.panners.clear();
    this.nodes.clear();
    this.params.clear();
  }

  public disposeWithParent(parent: AudioResourceRegistry): void {
    this.clearTimersOnly();
    for (const src of this.sources) {
      safeStopSource(src);
      parent.untrackSource(src);
    }
    this.sources.clear();
    for (const node of this.nodes) {
      safeDisconnect(node);
      parent.untrackNode(node);
    }
    for (const p of this.panners) {
      parent.untrackPanner(p);
    }
    for (const param of this.params) {
      parent.untrackParam(param);
    }
    this.panners.clear();
    this.nodes.clear();
    this.params.clear();
  }
}
