import * as THREE from 'three';
import type { SharedUniformsContext } from './SharedUniforms';

export const CYCLE_DURATION_SECONDS = 1200.0;
export const DEFAULT_TIME_OF_DAY = 0.275;

interface TimeKeyframe {
  readonly t: number;
  readonly sunColor: THREE.Color;
  readonly skyZenithColor: THREE.Color;
  readonly ambientSkyColor: THREE.Color;
  readonly shadowTintColor: THREE.Color;
  readonly fogColor: THREE.Color;
  readonly sunIntensity: number;
  readonly fogDensity: number;
  readonly heightFogDensity: number;
  readonly bioluminescence: number;
}

function linearColor(hex: string): THREE.Color {
  return new THREE.Color().setStyle(hex, THREE.SRGBColorSpace);
}

const KEYFRAMES: readonly TimeKeyframe[] = [
  {
    t: 0.0,
    sunColor: linearColor('#3A547A'),
    skyZenithColor: linearColor('#080D1F'),
    ambientSkyColor: linearColor('#162244'),
    shadowTintColor: linearColor('#101730'),
    fogColor: linearColor('#121B36'),
    sunIntensity: 0.22,
    fogDensity: 0.00110,
    heightFogDensity: 0.022,
    bioluminescence: 1.0
  },
  {
    t: 0.22,
    sunColor: linearColor('#5E5B8C'),
    skyZenithColor: linearColor('#161E3D'),
    ambientSkyColor: linearColor('#2D355C'),
    shadowTintColor: linearColor('#1D244A'),
    fogColor: linearColor('#3A3D63'),
    sunIntensity: 0.38,
    fogDensity: 0.00155,
    heightFogDensity: 0.036,
    bioluminescence: 0.75
  },
  {
    t: 0.26,
    sunColor: linearColor('#FFD09C'),
    skyZenithColor: linearColor('#3C63A3'),
    ambientSkyColor: linearColor('#768EC0'),
    shadowTintColor: linearColor('#2E457E'),
    fogColor: linearColor('#DFC6B8'),
    sunIntensity: 1.84,
    fogDensity: 0.00175,
    heightFogDensity: 0.044,
    bioluminescence: 0.22
  },
  {
    t: 0.35,
    sunColor: linearColor('#FFE8BE'),
    skyZenithColor: linearColor('#3B76BE'),
    ambientSkyColor: linearColor('#7EA9D6'),
    shadowTintColor: linearColor('#35548C'),
    fogColor: linearColor('#BBD1E8'),
    sunIntensity: 2.55,
    fogDensity: 0.00115,
    heightFogDensity: 0.024,
    bioluminescence: 0.0
  },
  {
    t: 0.5,
    sunColor: linearColor('#FFF4DC'),
    skyZenithColor: linearColor('#2F68B5'),
    ambientSkyColor: linearColor('#86B2DC'),
    shadowTintColor: linearColor('#335288'),
    fogColor: linearColor('#AECAE6'),
    sunIntensity: 2.90,
    fogDensity: 0.00095,
    heightFogDensity: 0.015,
    bioluminescence: 0.0
  },
  {
    t: 0.68,
    sunColor: linearColor('#FFC266'),
    skyZenithColor: linearColor('#365EA0'),
    ambientSkyColor: linearColor('#7D88B2'),
    shadowTintColor: linearColor('#30417A'),
    fogColor: linearColor('#EBB882'),
    sunIntensity: 2.32,
    fogDensity: 0.00120,
    heightFogDensity: 0.025,
    bioluminescence: 0.05
  },
  {
    t: 0.73,
    sunColor: linearColor('#FF9B42'),
    skyZenithColor: linearColor('#2B427A'),
    ambientSkyColor: linearColor('#8E6C7C'),
    shadowTintColor: linearColor('#322E6A'),
    fogColor: linearColor('#F08B52'),
    sunIntensity: 2.04,
    fogDensity: 0.00132,
    heightFogDensity: 0.028,
    bioluminescence: 0.28
  },
  {
    t: 0.77,
    sunColor: linearColor('#FF6D48'),
    skyZenithColor: linearColor('#222E64'),
    ambientSkyColor: linearColor('#785274'),
    shadowTintColor: linearColor('#27265A'),
    fogColor: linearColor('#DC6652'),
    sunIntensity: 1.52,
    fogDensity: 0.00142,
    heightFogDensity: 0.031,
    bioluminescence: 0.60
  },
  {
    t: 0.82,
    sunColor: linearColor('#886194'),
    skyZenithColor: linearColor('#131B3B'),
    ambientSkyColor: linearColor('#282E54'),
    shadowTintColor: linearColor('#1B2045'),
    fogColor: linearColor('#433D66'),
    sunIntensity: 0.42,
    fogDensity: 0.00130,
    heightFogDensity: 0.028,
    bioluminescence: 0.95
  },
  {
    t: 0.9,
    sunColor: linearColor('#3A547A'),
    skyZenithColor: linearColor('#080D1F'),
    ambientSkyColor: linearColor('#162244'),
    shadowTintColor: linearColor('#101730'),
    fogColor: linearColor('#121B36'),
    sunIntensity: 0.22,
    fogDensity: 0.00110,
    heightFogDensity: 0.022,
    bioluminescence: 1.0
  }
];

export function wrapNormalizedTime(value: number): number {
  if (!Number.isFinite(value)) {
    return DEFAULT_TIME_OF_DAY;
  }
  const mod = value % 1.0;
  const wrapped = mod < 0 ? mod + 1.0 : mod;
  if (wrapped >= 1.0 || wrapped === 0) {
    return 0.0;
  }
  return wrapped;
}

function hermiteSmooth(x: number): number {
  const c = Math.max(0.0, Math.min(1.0, x));
  return c * c * (3.0 - 2.0 * c);
}

export class TimeOfDayController {
  private timeOfDay: number;
  private paused = false;
  private cycleDurationSeconds = CYCLE_DURATION_SECONDS;
  private readonly skyZenithColor = new THREE.Color();

  constructor(initialTimeOfDay = DEFAULT_TIME_OF_DAY) {
    this.timeOfDay = wrapNormalizedTime(initialTimeOfDay);
    this.syncSkyZenithColor(this.timeOfDay);
  }

  public getTimeOfDay(): number {
    return this.timeOfDay;
  }

  public setTimeOfDay(value: number): void {
    this.timeOfDay = wrapNormalizedTime(value);
    this.syncSkyZenithColor(this.timeOfDay);
  }

  public isPaused(): boolean {
    return this.paused;
  }

  public setPaused(paused: boolean): void {
    this.paused = paused;
  }

  public pause(): void {
    this.paused = true;
  }

  public resume(): void {
    this.paused = false;
  }

  public togglePause(): boolean {
    this.paused = !this.paused;
    return this.paused;
  }

  public getCycleDuration(): number {
    return this.cycleDurationSeconds;
  }

  public getSkyZenithColor(target?: THREE.Color): THREE.Color {
    if (target) {
      return target.copy(this.skyZenithColor);
    }
    return this.skyZenithColor.clone();
  }

  public getFormattedTime(): string {
    const totalMinutes = Math.floor(this.timeOfDay * 24 * 60) % (24 * 60);
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}`;
  }

  public update(deltaTime: number, shared: SharedUniformsContext): void {
    if (!this.paused && Number.isFinite(deltaTime) && deltaTime > 0) {
      this.timeOfDay = wrapNormalizedTime(
        this.timeOfDay + deltaTime / this.cycleDurationSeconds
      );
    }

    const t = this.timeOfDay;
    const u = shared.uniforms;
    u.uTimeOfDay.value = t;

    // Smooth C1 asymmetric daylight arc (sunrise t=0.235, sunset t=0.785) so Sunset [0.73..0.78]
    // retains warm low-sun rim illumination above the horizon while Night [0.90..0.08] stays deep nocturnal
    const sunriseT = 0.235;
    const sunsetT = 0.785;
    const daySpan = sunsetT - sunriseT; // 0.55
    const nightSpan = 1.0 - daySpan;    // 0.45
    let sunAngle: number;
    let syScale = 1.0;
    if (t >= sunriseT && t <= sunsetT) {
      sunAngle = ((t - sunriseT) / daySpan) * Math.PI;
    } else {
      const nightProgress = ((t - sunsetT + 1.0) % 1.0) / nightSpan;
      sunAngle = Math.PI + nightProgress * Math.PI;
      syScale = nightSpan / daySpan;
    }
    const sx = Math.cos(sunAngle) * 0.92;
    const sy = Math.sin(sunAngle) * syScale;
    const sz = 0.34;
    u.uSunDir.value.set(sx, sy, sz).normalize();

    const sunDir = u.uSunDir.value;
    u.uMoonDir.value
      .set(-sunDir.x * 0.85, -sunDir.y * 0.9 + 0.12, -sunDir.z)
      .normalize();

    const { a, b, alpha } = this.sampleKeyframeBracket(t);
    const s = hermiteSmooth(alpha);

    this.skyZenithColor.copy(a.skyZenithColor).lerp(b.skyZenithColor, s);

    u.uSunColor.value.copy(a.sunColor).lerp(b.sunColor, s);
    u.uAmbientSkyColor.value.copy(a.ambientSkyColor).lerp(b.ambientSkyColor, s);
    u.uShadowTintColor.value.copy(a.shadowTintColor).lerp(b.shadowTintColor, s);
    u.uFogColor.value.copy(a.fogColor).lerp(b.fogColor, s);

    u.uSunIntensity.value = a.sunIntensity + (b.sunIntensity - a.sunIntensity) * s;
    u.uFogDensity.value = a.fogDensity + (b.fogDensity - a.fogDensity) * s;
    u.uHeightFogDensity.value =
      a.heightFogDensity + (b.heightFogDensity - a.heightFogDensity) * s;
    u.uHeightFogBase.value = 18.0;
    u.uBioluminescence.value =
      a.bioluminescence + (b.bioluminescence - a.bioluminescence) * s;
  }

  private syncSkyZenithColor(t: number): void {
    const { a, b, alpha } = this.sampleKeyframeBracket(t);
    const s = hermiteSmooth(alpha);
    this.skyZenithColor.copy(a.skyZenithColor).lerp(b.skyZenithColor, s);
  }

  private sampleKeyframeBracket(t: number): {
    a: TimeKeyframe;
    b: TimeKeyframe;
    alpha: number;
  } {
    const count = KEYFRAMES.length;
    for (let i = 0; i < count - 1; i++) {
      const curr = KEYFRAMES[i];
      const next = KEYFRAMES[i + 1];
      if (t >= curr.t && t <= next.t) {
        const span = Math.max(1e-5, next.t - curr.t);
        return { a: curr, b: next, alpha: (t - curr.t) / span };
      }
    }
    const last = KEYFRAMES[count - 1];
    const first = KEYFRAMES[0];
    const wrapSpan = 1.0 - last.t + first.t;
    const alpha = (t - last.t) / Math.max(1e-5, wrapSpan);
    return { a: last, b: first, alpha };
  }
}
