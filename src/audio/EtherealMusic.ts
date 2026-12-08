import type { SeedRNG } from '../core/SeedRNG';
import {
  AudioResourceRegistry,
  clampFinite,
  expRampSafe,
  initParam,
  linearRampSafe,
  midiToHz,
  safeDisconnect,
  safeStopSource,
  setTargetSafe
} from './audioUtils';

interface MusicTimeProfile {
  readonly t: number;
  readonly lydianWeight: number;
  readonly padCutoffHz: number;
  readonly padGain: number;
  readonly harpWeight: number;
  readonly pianoWeight: number;
  readonly bellWeight: number;
  readonly minNotes: number;
  readonly maxNotes: number;
  readonly minBreathSec: number;
  readonly maxBreathSec: number;
}

const TIME_PROFILES: readonly MusicTimeProfile[] = [
  {
    t: 0.0,
    lydianWeight: 0.35,
    padCutoffHz: 340,
    padGain: 0.25,
    harpWeight: 0.22,
    pianoWeight: 0.26,
    bellWeight: 0.52,
    minNotes: 2,
    maxNotes: 4,
    minBreathSec: 17.0,
    maxBreathSec: 29.0
  },
  {
    t: 0.26,
    lydianWeight: 0.78,
    padCutoffHz: 740,
    padGain: 0.31,
    harpWeight: 0.46,
    pianoWeight: 0.34,
    bellWeight: 0.20,
    minNotes: 3,
    maxNotes: 6,
    minBreathSec: 12.0,
    maxBreathSec: 22.0
  },
  {
    t: 0.48,
    lydianWeight: 0.55,
    padCutoffHz: 1080,
    padGain: 0.26,
    harpWeight: 0.54,
    pianoWeight: 0.22,
    bellWeight: 0.24,
    minNotes: 4,
    maxNotes: 7,
    minBreathSec: 9.8,
    maxBreathSec: 17.2
  },
  {
    t: 0.73,
    lydianWeight: 0.88,
    padCutoffHz: 920,
    padGain: 0.33,
    harpWeight: 0.34,
    pianoWeight: 0.46,
    bellWeight: 0.20,
    minNotes: 3,
    maxNotes: 6,
    minBreathSec: 11.0,
    maxBreathSec: 20.8
  },
  {
    t: 0.85,
    lydianWeight: 0.45,
    padCutoffHz: 430,
    padGain: 0.26,
    harpWeight: 0.24,
    pianoWeight: 0.34,
    bellWeight: 0.42,
    minNotes: 2,
    maxNotes: 5,
    minBreathSec: 14.5,
    maxBreathSec: 26.8
  }
];

// F Lydian & F Major Pentatonic intervals (root F)
const F_LYDIAN_SEMITONES = [0, 2, 4, 6, 7, 9, 11] as const;
const F_PENTATONIC_SEMITONES = [0, 2, 4, 7, 9] as const;

// Open voicings avoiding muddy low intervals
const CHORD_VOICINGS: readonly (readonly number[])[] = [
  [41, 53, 60, 64, 67, 71], // Fmaj9#11
  [41, 55, 62, 67, 71], // G/F (Lydian II)
  [50, 57, 60, 64, 69], // Dm9
  [48, 55, 62, 64, 71], // Cmaj9
  [41, 48, 55, 60, 69] // Fadd9 (Pentatonic)
];

function hermiteSmooth(x: number): number {
  const c = Math.max(0.0, Math.min(1.0, x));
  return c * c * (3.0 - 2.0 * c);
}

interface InterpolatedProfile {
  lydianWeight: number;
  padCutoffHz: number;
  padGain: number;
  harpWeight: number;
  pianoWeight: number;
  bellWeight: number;
  minNotes: number;
  maxNotes: number;
  minBreathSec: number;
  maxBreathSec: number;
}

function sampleMusicProfile(timeOfDay: number): InterpolatedProfile {
  const wrapped = ((timeOfDay % 1.0) + 1.0) % 1.0;
  const count = TIME_PROFILES.length;
  let a = TIME_PROFILES[count - 1];
  let b = TIME_PROFILES[0];
  let alpha = 0.0;

  let matched = false;
  for (let i = 0; i < count - 1; i++) {
    const curr = TIME_PROFILES[i];
    const next = TIME_PROFILES[i + 1];
    if (wrapped >= curr.t && wrapped <= next.t) {
      a = curr;
      b = next;
      alpha = (wrapped - curr.t) / Math.max(1e-5, next.t - curr.t);
      matched = true;
      break;
    }
  }
  if (!matched) {
    const last = TIME_PROFILES[count - 1];
    const first = TIME_PROFILES[0];
    const wrapSpan = 1.0 - last.t + first.t;
    alpha = (wrapped - last.t) / Math.max(1e-5, wrapSpan);
  }

  const s = hermiteSmooth(alpha);
  const lerp = (x: number, y: number): number => x + (y - x) * s;

  return {
    lydianWeight: lerp(a.lydianWeight, b.lydianWeight),
    padCutoffHz: lerp(a.padCutoffHz, b.padCutoffHz),
    padGain: lerp(a.padGain, b.padGain),
    harpWeight: lerp(a.harpWeight, b.harpWeight),
    pianoWeight: lerp(a.pianoWeight, b.pianoWeight),
    bellWeight: lerp(a.bellWeight, b.bellWeight),
    minNotes: Math.round(lerp(a.minNotes, b.minNotes)),
    maxNotes: Math.round(lerp(a.maxNotes, b.maxNotes)),
    minBreathSec: clampFinite(lerp(a.minBreathSec, b.minBreathSec), 9.0, 32.0, 14.0),
    maxBreathSec: clampFinite(lerp(a.maxBreathSec, b.maxBreathSec), 9.0, 32.0, 24.0)
  };
}

interface MusicVoiceBatch {
  readonly voiceBusGain: GainNode;
  readonly padGainL: GainNode;
  readonly padGainR: GainNode;
  readonly registry: AudioResourceRegistry;
  activeVoices: number;
  retireAt: number;
}

export class EtherealMusic {
  private readonly ctx: AudioContext;
  private readonly outputBus: AudioNode;
  private readonly pinkNoiseBuffer: AudioBuffer;
  private readonly brownNoiseBuffer: AudioBuffer;
  private readonly parentRegistry: AudioResourceRegistry;

  private rng: SeedRNG;
  private readonly persistentRegistry = new AudioResourceRegistry();
  private currentBatch: MusicVoiceBatch;
  private readonly retiringBatches: MusicVoiceBatch[] = [];

  private readonly subMasterGain: GainNode;
  private readonly padLpfL: BiquadFilterNode;
  private readonly padLpfR: BiquadFilterNode;
  private readonly padMerger: ChannelMergerNode;
  private readonly padWarmShelf: BiquadFilterNode;
  private readonly padBusGain: GainNode;
  private readonly padLfoL: OscillatorNode;
  private readonly padLfoR: OscillatorNode;
  private readonly padLfoDepthL: GainNode;
  private readonly padLfoDepthR: GainNode;

  private padCountdownSec = 0.25;
  private lastChordIndex = -1;

  private inBreathOfSilence = false;
  private melodyCountdownSec = 2.4;
  private notesRemainingInPhrase = 4;
  private lastMidiNote = 69;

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
    this.persistentRegistry.trackParam(this.subMasterGain.gain);
    this.parentRegistry.trackParam(this.subMasterGain.gain);
    this.subMasterGain.connect(this.outputBus);
    setTargetSafe(this.subMasterGain.gain, 1.0, now, 0.22, 1.0);

    // Stereo LFO-modulated filter pair for evolving harmonic pads
    this.padBusGain = this.trackPersistent(ctx.createGain());
    initParam(this.padBusGain.gain, 0.28, now);
    this.persistentRegistry.trackParam(this.padBusGain.gain);
    this.parentRegistry.trackParam(this.padBusGain.gain);

    this.padLpfL = this.trackPersistent(ctx.createBiquadFilter());
    this.padLpfL.type = 'lowpass';
    initParam(this.padLpfL.frequency, 660, now);
    initParam(this.padLpfL.Q, 0.95, now);
    this.persistentRegistry.trackParam(this.padLpfL.frequency);
    this.parentRegistry.trackParam(this.padLpfL.frequency);

    this.padLpfR = this.trackPersistent(ctx.createBiquadFilter());
    this.padLpfR.type = 'lowpass';
    initParam(this.padLpfR.frequency, 680, now);
    initParam(this.padLpfR.Q, 0.95, now);
    this.persistentRegistry.trackParam(this.padLpfR.frequency);
    this.parentRegistry.trackParam(this.padLpfR.frequency);

    this.padMerger = this.trackPersistent(ctx.createChannelMerger(2));
    this.padWarmShelf = this.trackPersistent(ctx.createBiquadFilter());
    this.padWarmShelf.type = 'lowshelf';
    initParam(this.padWarmShelf.frequency, 240, now);
    initParam(this.padWarmShelf.gain, 2.6, now);

    this.padLpfL.connect(this.padMerger, 0, 0);
    this.padLpfR.connect(this.padMerger, 0, 1);
    this.padMerger.connect(this.padWarmShelf);
    this.padWarmShelf.connect(this.padBusGain);
    this.padBusGain.connect(this.subMasterGain);

    this.padLfoL = this.trackPersistentSource(ctx.createOscillator());
    this.padLfoL.type = 'sine';
    initParam(this.padLfoL.frequency, 0.043, now);
    this.padLfoDepthL = this.trackPersistent(ctx.createGain());
    initParam(this.padLfoDepthL.gain, 155, now);
    this.padLfoL.connect(this.padLfoDepthL);
    this.padLfoDepthL.connect(this.padLpfL.frequency);
    this.padLfoL.start(now);

    this.padLfoR = this.trackPersistentSource(ctx.createOscillator());
    this.padLfoR.type = 'sine';
    initParam(this.padLfoR.frequency, 0.061, now);
    this.padLfoDepthR = this.trackPersistent(ctx.createGain());
    initParam(this.padLfoDepthR.gain, 175, now);
    this.padLfoR.connect(this.padLfoDepthR);
    this.padLfoDepthR.connect(this.padLpfR.frequency);
    this.padLfoR.start(now);

    this.currentBatch = this.createVoiceBatch(now);
    this.notesRemainingInPhrase = this.rng.int(3, 5);
  }

  private trackPersistent<T extends AudioNode>(node: T): T {
    this.persistentRegistry.trackNode(node);
    this.parentRegistry.trackNode(node);
    return node;
  }

  private trackPersistentSource<T extends AudioScheduledSourceNode>(src: T): T {
    this.persistentRegistry.trackSource(src);
    this.parentRegistry.trackSource(src);
    return src;
  }

  private createVoiceBatch(now: number): MusicVoiceBatch {
    const registry = new AudioResourceRegistry();

    const voiceBusGain = this.ctx.createGain();
    initParam(voiceBusGain.gain, 1.0, now);
    registry.trackNode(voiceBusGain);
    this.parentRegistry.trackNode(voiceBusGain);
    registry.trackParam(voiceBusGain.gain);
    this.parentRegistry.trackParam(voiceBusGain.gain);
    voiceBusGain.connect(this.subMasterGain);

    const padGainL = this.ctx.createGain();
    initParam(padGainL.gain, 1.0, now);
    registry.trackNode(padGainL);
    this.parentRegistry.trackNode(padGainL);
    registry.trackParam(padGainL.gain);
    this.parentRegistry.trackParam(padGainL.gain);
    padGainL.connect(this.padLpfL);

    const padGainR = this.ctx.createGain();
    initParam(padGainR.gain, 1.0, now);
    registry.trackNode(padGainR);
    this.parentRegistry.trackNode(padGainR);
    registry.trackParam(padGainR.gain);
    this.parentRegistry.trackParam(padGainR.gain);
    padGainR.connect(this.padLpfR);

    return {
      voiceBusGain,
      padGainL,
      padGainR,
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
        safeDisconnect(batch.voiceBusGain);
        safeDisconnect(batch.padGainL);
        safeDisconnect(batch.padGainR);
        batch.activeVoices = 0;
        this.retiringBatches.splice(i, 1);
      }
    }
  }

  private trackVoiceNode<T extends AudioNode>(batch: MusicVoiceBatch, node: T): T {
    batch.registry.trackNode(node);
    this.parentRegistry.trackNode(node);
    return node;
  }

  private trackVoiceSource<T extends AudioScheduledSourceNode>(
    batch: MusicVoiceBatch,
    src: T
  ): T {
    batch.registry.trackSource(src);
    this.parentRegistry.trackSource(src);
    return src;
  }

  private untrackVoiceNode(batch: MusicVoiceBatch, node: AudioNode): void {
    batch.registry.untrackNode(node);
    this.parentRegistry.untrackNode(node);
  }

  private untrackVoiceSource(batch: MusicVoiceBatch, src: AudioScheduledSourceNode): void {
    batch.registry.untrackSource(src);
    this.parentRegistry.untrackSource(src);
  }

  public getInBreathOfSilence(): boolean {
    return this.inBreathOfSilence;
  }

  public getActiveVoiceCount(): number {
    return this.currentBatch.activeVoices;
  }

  public update(dt: number, timeOfDay: number, bioluminescence: number): void {
    if (this.disposed) {
      return;
    }

    const safeDt = clampFinite(dt, 0.0, 0.1, 1 / 60);
    const now = this.ctx.currentTime;
    this.sweepRetiringBatches(now);
    const profile = sampleMusicProfile(timeOfDay);
    const bio = clampFinite(bioluminescence, 0.0, 1.0, 0.2);

    // Smoothly adapt evolving pad filters & level to TimeOfDay
    const targetCutoff = clampFinite(
      profile.padCutoffHz * (1.0 - 0.12 * bio),
      260,
      2400,
      640
    );
    setTargetSafe(this.padLpfL.frequency, targetCutoff, now, 0.55, 640);
    setTargetSafe(this.padLpfR.frequency, targetCutoff * 1.04, now, 0.55, 665);
    setTargetSafe(this.padBusGain.gain, profile.padGain, now, 0.55, 0.25);

    // Pad scheduling (overlapping slow chords)
    this.padCountdownSec -= safeDt;
    if (this.padCountdownSec <= 0) {
      this.triggerPadChord(profile);
      this.padCountdownSec = this.rng.range(15.0, 21.5);
    }

    // Melodic phrase vs 9..32s breath-of-silence state machine
    this.melodyCountdownSec -= safeDt;
    if (this.melodyCountdownSec <= 0) {
      if (this.inBreathOfSilence) {
        this.inBreathOfSilence = false;
        this.notesRemainingInPhrase = this.rng.int(profile.minNotes, profile.maxNotes);
      }

      if (this.notesRemainingInPhrase > 0) {
        this.triggerMelodyNote(profile, bio);
        this.notesRemainingInPhrase--;
        if (this.notesRemainingInPhrase > 0) {
          this.melodyCountdownSec = this.rng.range(0.95, 2.95);
        } else {
          this.inBreathOfSilence = true;
          const minB = Math.max(9.0, Math.min(profile.minBreathSec, profile.maxBreathSec));
          const maxB = Math.min(32.0, Math.max(minB + 0.5, profile.maxBreathSec));
          this.melodyCountdownSec = this.rng.range(minB, maxB);
        }
      }
    }
  }

  private triggerPadChord(profile: InterpolatedProfile): void {
    const now = this.ctx.currentTime;
    const batch = this.currentBatch;
    let chordIdx = this.rng.int(0, CHORD_VOICINGS.length - 1);
    if (chordIdx === this.lastChordIndex) {
      chordIdx = (chordIdx + 1) % CHORD_VOICINGS.length;
    }
    this.lastChordIndex = chordIdx;

    const voicing = CHORD_VOICINGS[chordIdx];
    const maxVoices = profile.padCutoffHz < 520 ? 4 : Math.min(5, voicing.length);
    const attackSec = this.rng.range(4.8, 6.2);
    const holdSec = this.rng.range(7.5, 11.5);
    const releaseSec = this.rng.range(6.2, 8.2);
    const totalSec = attackSec + holdSec + releaseSec;

    for (let i = 0; i < maxVoices; i++) {
      const midi = voicing[i];
      const baseHz = midiToHz(midi);
      const voiceGain = this.trackVoiceNode(batch, this.ctx.createGain());
      const panL = clampFinite(0.5 + (i % 2 === 0 ? -0.25 : 0.25) + this.rng.range(-0.15, 0.15), 0.1, 0.9, 0.5);
      const gainL = this.trackVoiceNode(batch, this.ctx.createGain());
      const gainR = this.trackVoiceNode(batch, this.ctx.createGain());

      initParam(voiceGain.gain, 0.0001, now);
      initParam(gainL.gain, Math.cos(panL * Math.PI * 0.5), now);
      initParam(gainR.gain, Math.sin(panL * Math.PI * 0.5), now);

      const pDet = this.rng.range(-4.5, 4.5);
      const oscPrimary = this.trackVoiceSource(batch, this.ctx.createOscillator());
      oscPrimary.type = 'sine';
      initParam(oscPrimary.frequency, baseHz, now);
      initParam(oscPrimary.detune, pDet, now);
      linearRampSafe(oscPrimary.detune, pDet + this.rng.range(-3.5, 3.5), now + totalSec, pDet);

      const wDet = this.rng.range(3.5, 7.5);
      const oscWarmth = this.trackVoiceSource(batch, this.ctx.createOscillator());
      oscWarmth.type = i === 0 ? 'sine' : 'triangle';
      const warmthFreq = i === 0 ? baseHz * 0.5 : baseHz;
      initParam(oscWarmth.frequency, warmthFreq, now);
      initParam(oscWarmth.detune, wDet, now);
      linearRampSafe(oscWarmth.detune, wDet + this.rng.range(-4.5, 4.5), now + totalSec, wDet);

      const warmthGain = this.trackVoiceNode(batch, this.ctx.createGain());
      initParam(warmthGain.gain, i === 0 ? 0.34 : 0.22, now);

      oscPrimary.connect(voiceGain);
      oscWarmth.connect(warmthGain);
      warmthGain.connect(voiceGain);

      voiceGain.connect(gainL);
      voiceGain.connect(gainR);
      gainL.connect(batch.padGainL);
      gainR.connect(batch.padGainR);

      const noteAmp = clampFinite(0.16 / Math.sqrt(maxVoices), 0.03, 0.11, 0.07);
      linearRampSafe(voiceGain.gain, noteAmp, now + attackSec, 0.05);
      linearRampSafe(voiceGain.gain, noteAmp * 0.85, now + attackSec + holdSec, 0.04);
      linearRampSafe(voiceGain.gain, 0.0001, now + totalSec, 0.0001);

      batch.activeVoices++;
      let cleaned = false;
      const cleanup = (): void => {
        if (cleaned) return;
        cleaned = true;
        batch.activeVoices = Math.max(0, batch.activeVoices - 1);
        safeDisconnect(oscPrimary);
        safeDisconnect(oscWarmth);
        safeDisconnect(warmthGain);
        safeDisconnect(voiceGain);
        safeDisconnect(gainL);
        safeDisconnect(gainR);
        this.untrackVoiceSource(batch, oscPrimary);
        this.untrackVoiceSource(batch, oscWarmth);
        this.untrackVoiceNode(batch, warmthGain);
        this.untrackVoiceNode(batch, voiceGain);
        this.untrackVoiceNode(batch, gainL);
        this.untrackVoiceNode(batch, gainR);
      };

      oscPrimary.onended = cleanup;
      oscPrimary.start(now);
      oscWarmth.start(now);
      oscPrimary.stop(now + totalSec + 0.05);
      oscWarmth.stop(now + totalSec + 0.05);
    }
  }

  private pickMelodyMidi(profile: InterpolatedProfile): number {
    const useLydian = this.rng.chance(profile.lydianWeight);
    const scale = useLydian ? F_LYDIAN_SEMITONES : F_PENTATONIC_SEMITONES;
    const octaves = [53, 65, 77]; // F3, F4, F5
    const candidates: number[] = [];
    for (const base of octaves) {
      for (const semi of scale) {
        const note = base + semi;
        if (note >= 57 && note <= 88) {
          candidates.push(note);
        }
      }
    }

    // Prefer lyrical stepwise or 4th/5th motion from previous note
    let chosen = this.rng.pick(candidates);
    for (let attempt = 0; attempt < 4; attempt++) {
      const candidate = this.rng.pick(candidates);
      const dist = Math.abs(candidate - this.lastMidiNote);
      if (dist > 0 && dist <= 9) {
        chosen = candidate;
        break;
      }
    }
    this.lastMidiNote = chosen;
    return chosen;
  }

  private triggerMelodyNote(profile: InterpolatedProfile, bioluminescence: number): void {
    const midi = this.pickMelodyMidi(profile);
    const freq = midiToHz(midi);
    const totalWeight = Math.max(
      0.001,
      profile.harpWeight + profile.pianoWeight + profile.bellWeight
    );
    const roll = this.rng.range(0, totalWeight);

    if (roll < profile.harpWeight) {
      this.playEtherealHarp(freq);
    } else if (roll < profile.harpWeight + profile.pianoWeight) {
      this.playFeltPiano(freq);
    } else {
      this.playGlassBell(freq, bioluminescence);
    }
  }

  private playEtherealHarp(freq: number): void {
    const now = this.ctx.currentTime;
    const batch = this.currentBatch;
    const decaySec = this.rng.range(3.5, 5.2);
    const pan = this.rng.range(-0.55, 0.55);

    const carrier = this.trackVoiceSource(batch, this.ctx.createOscillator());
    carrier.type = 'triangle';
    initParam(carrier.frequency, freq, now);

    const overtone = this.trackVoiceSource(batch, this.ctx.createOscillator());
    overtone.type = 'sine';
    initParam(overtone.frequency, freq * 2.0, now);
    const overtoneGain = this.trackVoiceNode(batch, this.ctx.createGain());
    initParam(overtoneGain.gain, 0.22, now);

    const pluckNoise = this.trackVoiceSource(batch, this.ctx.createBufferSource());
    pluckNoise.buffer = this.pinkNoiseBuffer;
    const pluckFilter = this.trackVoiceNode(batch, this.ctx.createBiquadFilter());
    pluckFilter.type = 'lowpass';
    pluckFilter.channelCount = 1;
    pluckFilter.channelCountMode = 'explicit';
    initParam(pluckFilter.frequency, clampFinite(freq * 4.5, 900, 3000, 1900), now);
    initParam(pluckFilter.Q, 0.72, now);
    const pluckGain = this.trackVoiceNode(batch, this.ctx.createGain());
    initParam(pluckGain.gain, 0.0001, now);
    linearRampSafe(pluckGain.gain, 0.032, now + 0.010, 0.03);
    expRampSafe(pluckGain.gain, 0.0001, now + 0.048, 0.0001);

    const filter = this.trackVoiceNode(batch, this.ctx.createBiquadFilter());
    filter.type = 'lowpass';
    initParam(filter.frequency, clampFinite(freq * 4.8, 950, 3200, 2100), now);
    initParam(filter.Q, 0.72, now);
    expRampSafe(filter.frequency, clampFinite(freq * 1.45, 320, 1150, 560), now + 1.9, 180);

    const env = this.trackVoiceNode(batch, this.ctx.createGain());
    initParam(env.gain, 0.0001, now);
    linearRampSafe(env.gain, 0.125, now + 0.022, 0.11);
    expRampSafe(env.gain, 0.0001, now + decaySec, 0.0001);

    const panner = this.trackVoiceNode(batch, this.ctx.createStereoPanner());
    initParam(panner.pan, pan, now);

    carrier.connect(filter);
    overtone.connect(overtoneGain);
    overtoneGain.connect(filter);
    filter.connect(env);
    pluckNoise.connect(pluckFilter);
    pluckFilter.connect(pluckGain);
    pluckGain.connect(env);
    env.connect(panner);
    panner.connect(batch.voiceBusGain);

    batch.activeVoices++;
    let cleaned = false;
    const cleanup = (): void => {
      if (cleaned) return;
      cleaned = true;
      batch.activeVoices = Math.max(0, batch.activeVoices - 1);
      safeDisconnect(carrier);
      safeDisconnect(overtone);
      safeDisconnect(overtoneGain);
      safeDisconnect(pluckNoise);
      safeDisconnect(pluckFilter);
      safeDisconnect(pluckGain);
      safeDisconnect(filter);
      safeDisconnect(env);
      safeDisconnect(panner);
      this.untrackVoiceSource(batch, carrier);
      this.untrackVoiceSource(batch, overtone);
      this.untrackVoiceSource(batch, pluckNoise);
      this.untrackVoiceNode(batch, overtoneGain);
      this.untrackVoiceNode(batch, pluckFilter);
      this.untrackVoiceNode(batch, pluckGain);
      this.untrackVoiceNode(batch, filter);
      this.untrackVoiceNode(batch, env);
      this.untrackVoiceNode(batch, panner);
    };

    carrier.onended = cleanup;
    const offset = this.rng.range(0, Math.max(0.1, this.pinkNoiseBuffer.duration - 0.1));
    carrier.start(now);
    overtone.start(now);
    pluckNoise.start(now, offset, 0.04);
    carrier.stop(now + decaySec + 0.05);
    overtone.stop(now + decaySec + 0.05);
  }

  private playFeltPiano(freq: number): void {
    const now = this.ctx.currentTime;
    const batch = this.currentBatch;
    const decaySec = this.rng.range(4.0, 5.8);
    const pan = this.rng.range(-0.35, 0.35);

    const fund = this.trackVoiceSource(batch, this.ctx.createOscillator());
    fund.type = 'sine';
    initParam(fund.frequency, freq, now);

    const body = this.trackVoiceSource(batch, this.ctx.createOscillator());
    body.type = 'triangle';
    initParam(body.frequency, freq, now);
    initParam(body.detune, 3.2, now);
    const bodyGain = this.trackVoiceNode(batch, this.ctx.createGain());
    initParam(bodyGain.gain, 0.28, now);

    const hammerNoise = this.trackVoiceSource(batch, this.ctx.createBufferSource());
    hammerNoise.buffer = this.brownNoiseBuffer;
    const hammerLpf = this.trackVoiceNode(batch, this.ctx.createBiquadFilter());
    hammerLpf.type = 'lowpass';
    initParam(hammerLpf.frequency, 280, now);
    const hammerGain = this.trackVoiceNode(batch, this.ctx.createGain());
    initParam(hammerGain.gain, 0.0001, now);
    linearRampSafe(hammerGain.gain, 0.045, now + 0.012, 0.04);
    expRampSafe(hammerGain.gain, 0.0001, now + 0.055, 0.0001);

    const warmLpf = this.trackVoiceNode(batch, this.ctx.createBiquadFilter());
    warmLpf.type = 'lowpass';
    initParam(warmLpf.frequency, clampFinite(freq * 2.3, 460, 1180, 820), now);
    initParam(warmLpf.Q, 0.65, now);

    const env = this.trackVoiceNode(batch, this.ctx.createGain());
    initParam(env.gain, 0.0001, now);
    linearRampSafe(env.gain, 0.15, now + 0.036, 0.13);
    expRampSafe(env.gain, 0.0001, now + decaySec, 0.0001);

    const panner = this.trackVoiceNode(batch, this.ctx.createStereoPanner());
    initParam(panner.pan, pan, now);

    fund.connect(warmLpf);
    body.connect(bodyGain);
    bodyGain.connect(warmLpf);
    hammerNoise.connect(hammerLpf);
    hammerLpf.connect(hammerGain);
    hammerGain.connect(warmLpf);
    warmLpf.connect(env);
    env.connect(panner);
    panner.connect(batch.voiceBusGain);

    batch.activeVoices++;
    let cleaned = false;
    const cleanup = (): void => {
      if (cleaned) return;
      cleaned = true;
      batch.activeVoices = Math.max(0, batch.activeVoices - 1);
      safeDisconnect(fund);
      safeDisconnect(body);
      safeDisconnect(bodyGain);
      safeDisconnect(hammerNoise);
      safeDisconnect(hammerLpf);
      safeDisconnect(hammerGain);
      safeDisconnect(warmLpf);
      safeDisconnect(env);
      safeDisconnect(panner);
      this.untrackVoiceSource(batch, fund);
      this.untrackVoiceSource(batch, body);
      this.untrackVoiceSource(batch, hammerNoise);
      this.untrackVoiceNode(batch, bodyGain);
      this.untrackVoiceNode(batch, hammerLpf);
      this.untrackVoiceNode(batch, hammerGain);
      this.untrackVoiceNode(batch, warmLpf);
      this.untrackVoiceNode(batch, env);
      this.untrackVoiceNode(batch, panner);
    };

    fund.onended = cleanup;
    const offset = this.rng.range(0, Math.max(0.1, this.brownNoiseBuffer.duration - 0.1));
    fund.start(now);
    body.start(now);
    hammerNoise.start(now, offset, 0.05);
    fund.stop(now + decaySec + 0.05);
    body.stop(now + decaySec + 0.05);
  }

  private playGlassBell(freq: number, bioluminescence: number): void {
    const now = this.ctx.currentTime;
    const batch = this.currentBatch;
    const decaySec = this.rng.range(4.8, 6.8);
    const pan = this.rng.range(-0.68, 0.68);
    const bellFreq = clampFinite(freq * (this.rng.chance(0.35) ? 2.0 : 1.0), 220, 1850, 620);

    const carrier = this.trackVoiceSource(batch, this.ctx.createOscillator());
    carrier.type = 'sine';
    initParam(carrier.frequency, bellFreq, now);

    const modulator = this.trackVoiceSource(batch, this.ctx.createOscillator());
    modulator.type = 'sine';
    const ratio = this.rng.chance(0.6) ? 2.0 : 3.0;
    initParam(modulator.frequency, bellFreq * ratio, now);

    const modGain = this.trackVoiceNode(batch, this.ctx.createGain());
    const initMod = bellFreq * (0.45 + 0.20 * bioluminescence);
    initParam(modGain.gain, initMod, now);
    expRampSafe(modGain.gain, Math.max(1.0, bellFreq * 0.02), now + 0.45, 0.5);

    const bellLpf = this.trackVoiceNode(batch, this.ctx.createBiquadFilter());
    bellLpf.type = 'lowpass';
    initParam(bellLpf.frequency, 2800, now);
    initParam(bellLpf.Q, 0.65, now);

    const env = this.trackVoiceNode(batch, this.ctx.createGain());
    initParam(env.gain, 0.0001, now);
    linearRampSafe(env.gain, 0.088, now + 0.028, 0.08);
    expRampSafe(env.gain, 0.0001, now + decaySec, 0.0001);

    const panner = this.trackVoiceNode(batch, this.ctx.createStereoPanner());
    initParam(panner.pan, pan, now);

    modulator.connect(modGain);
    modGain.connect(carrier.frequency);
    carrier.connect(bellLpf);
    bellLpf.connect(env);
    env.connect(panner);
    panner.connect(batch.voiceBusGain);

    batch.activeVoices++;
    let cleaned = false;
    const cleanup = (): void => {
      if (cleaned) return;
      cleaned = true;
      batch.activeVoices = Math.max(0, batch.activeVoices - 1);
      safeDisconnect(modulator);
      safeDisconnect(modGain);
      safeDisconnect(carrier);
      safeDisconnect(bellLpf);
      safeDisconnect(env);
      safeDisconnect(panner);
      this.untrackVoiceSource(batch, modulator);
      this.untrackVoiceSource(batch, carrier);
      this.untrackVoiceNode(batch, modGain);
      this.untrackVoiceNode(batch, bellLpf);
      this.untrackVoiceNode(batch, env);
      this.untrackVoiceNode(batch, panner);
    };

    carrier.onended = cleanup;
    carrier.start(now);
    modulator.start(now);
    carrier.stop(now + decaySec + 0.05);
    modulator.stop(now + decaySec + 0.05);
  }

  public reset(nextRng: SeedRNG): void {
    if (this.disposed) {
      return;
    }
    this.rng = nextRng;
    const now = this.ctx.currentTime;
    this.sweepRetiringBatches(now);

    const retiring = this.currentBatch;
    setTargetSafe(retiring.voiceBusGain.gain, 0.0001, now, 0.03, 0.0001);
    setTargetSafe(retiring.padGainL.gain, 0.0001, now, 0.03, 0.0001);
    setTargetSafe(retiring.padGainR.gain, 0.0001, now, 0.03, 0.0001);
    retiring.retireAt = now + 0.20;
    this.retiringBatches.push(retiring);
    this.currentBatch = this.createVoiceBatch(now);

    this.lastChordIndex = -1;
    this.padCountdownSec = 0.25;
    this.inBreathOfSilence = false;
    this.notesRemainingInPhrase = this.rng.int(3, 5);
    this.melodyCountdownSec = 2.0;
    this.lastMidiNote = 69;

    setTargetSafe(this.subMasterGain.gain, 1.0, now, 0.2, 1.0);
  }

  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    for (const batch of this.retiringBatches) {
      batch.registry.disposeWithParent(this.parentRegistry);
      safeDisconnect(batch.voiceBusGain);
      safeDisconnect(batch.padGainL);
      safeDisconnect(batch.padGainR);
      batch.activeVoices = 0;
    }
    this.retiringBatches.length = 0;
    this.currentBatch.registry.disposeWithParent(this.parentRegistry);
    safeDisconnect(this.currentBatch.voiceBusGain);
    safeDisconnect(this.currentBatch.padGainL);
    safeDisconnect(this.currentBatch.padGainR);
    this.currentBatch.activeVoices = 0;
    this.persistentRegistry.disposeWithParent(this.parentRegistry);
    safeStopSource(this.padLfoL);
    safeStopSource(this.padLfoR);
    safeDisconnect(this.subMasterGain);
  }
}
