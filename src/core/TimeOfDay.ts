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
    sunColor: linearColor('#3D5B8C'),
    skyZenithColor: linearColor('#090E26'),
    ambientSkyColor: linearColor('#14204A'),
    shadowTintColor: linearColor('#0D1633'),
    fogColor: linearColor('#131E42'),
    sunIntensity: 0.24,
    fogDensity: 0.00110,
    heightFogDensity: 0.022,
    bioluminescence: 1.0
  },
  {
    t: 0.22,
    sunColor: linearColor('#6E63A6'),
    skyZenithColor: linearColor('#1B2252'),
    ambientSkyColor: linearColor('#2E356B'),
    shadowTintColor: linearColor('#151B42'),
    fogColor: linearColor('#4A437A'),
    sunIntensity: 0.45,
    fogDensity: 0.00155,
    heightFogDensity: 0.036,
    bioluminescence: 0.75
  },
  {
    t: 0.26,
    sunColor: linearColor('#FFD066'),
    skyZenithColor: linearColor('#4B68C8'),
    ambientSkyColor: linearColor('#6E76BA'),
    shadowTintColor: linearColor('#18234A'),
    fogColor: linearColor('#F2A8AE'),
    sunIntensity: 2.45,
    fogDensity: 0.00175,
    heightFogDensity: 0.044,
    bioluminescence: 0.22
  },
  {
    t: 0.35,
    sunColor: linearColor('#FFE88E'),
    skyZenithColor: linearColor('#2D6FD8'),
    ambientSkyColor: linearColor('#679BE0'),
    shadowTintColor: linearColor('#142B52'),
    fogColor: linearColor('#A8CFF2'),
    sunIntensity: 2.95,
    fogDensity: 0.00115,
    heightFogDensity: 0.024,
    bioluminescence: 0.0
  },
  {
    t: 0.5,
    sunColor: linearColor('#FFF3B8'),
    skyZenithColor: linearColor('#2162CC'),
    ambientSkyColor: linearColor('#6EA4E8'),
    shadowTintColor: linearColor('#12284E'),
    fogColor: linearColor('#9BC7F0'),
    sunIntensity: 3.15,
    fogDensity: 0.00095,
    heightFogDensity: 0.015,
    bioluminescence: 0.0
  },
  {
    t: 0.68,
    sunColor: linearColor('#FFBC4A'),
    skyZenithColor: linearColor('#455EC0'),
    ambientSkyColor: linearColor('#7E6EA8'),
    shadowTintColor: linearColor('#1A214A'),
    fogColor: linearColor('#F5B484'),
    sunIntensity: 2.75,
    fogDensity: 0.00120,
    heightFogDensity: 0.025,
    bioluminescence: 0.05
  },
  {
    t: 0.73,
    sunColor: linearColor('#FF943D'),
    skyZenithColor: linearColor('#3B49A6'),
    ambientSkyColor: linearColor('#8D5D88'),
    shadowTintColor: linearColor('#1C1B45'),
    fogColor: linearColor('#F58F94'),
    sunIntensity: 2.50,
    fogDensity: 0.00132,
    heightFogDensity: 0.028,
    bioluminescence: 0.28
  },
  {
    t: 0.77,
    sunColor: linearColor('#FF6B52'),
    skyZenithColor: linearColor('#2E3484'),
    ambientSkyColor: linearColor('#75477A'),
    shadowTintColor: linearColor('#191840'),
    fogColor: linearColor('#E87482'),
    sunIntensity: 1.95,
    fogDensity: 0.00142,
    heightFogDensity: 0.031,
    bioluminescence: 0.60
  },
  {
    t: 0.82,
    sunColor: linearColor('#9C6BC2'),
    skyZenithColor: linearColor('#171B4A'),
    ambientSkyColor: linearColor('#2B2E66'),
    shadowTintColor: linearColor('#111538'),
    fogColor: linearColor('#4E427A'),
    sunIntensity: 0.52,
    fogDensity: 0.00130,
    heightFogDensity: 0.028,
    bioluminescence: 0.95
  },
  {
    t: 0.9,
    sunColor: linearColor('#3D5B8C'),
    skyZenithColor: linearColor('#090E26'),
    ambientSkyColor: linearColor('#14204A'),
    shadowTintColor: linearColor('#0D1633'),
    fogColor: linearColor('#131E42'),
    sunIntensity: 0.24,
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
