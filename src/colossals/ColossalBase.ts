import * as THREE from 'three';
import colossalVertGlsl from '../shaders/colossal.vert.glsl';
import colossalFragGlsl from '../shaders/colossal.frag.glsl';
import colossalMistVertGlsl from '../shaders/colossalMist.vert.glsl';
import colossalMistFragGlsl from '../shaders/colossalMist.frag.glsl';
import type { SeedRNG } from '../core/SeedRNG';
import type { SharedUniformsContext, SharedUniformsMap } from '../core/SharedUniforms';
import type { TerrainData } from '../core/TerrainData';
import { WATER_LEVEL } from '../core/WorldConstants';

export type ColossalSpecies =
  | 'island_turtle'
  | 'sky_ray'
  | 'tall_strider'
  | 'deep_leviathan';

export const ALL_COLOSSAL_SPECIES: readonly ColossalSpecies[] = [
  'island_turtle',
  'sky_ray',
  'tall_strider',
  'deep_leviathan'
] as const;

export interface ColossalMetadata {
  readonly displayName: string;
  readonly emotionPtBr: string;
  readonly emotionEn: string;
}

export const COLOSSAL_METADATA: Record<ColossalSpecies, ColossalMetadata> = {
  island_turtle: {
    displayName: 'Galene',
    emotionPtBr: 'Calma',
    emotionEn: 'Calm'
  },
  sky_ray: {
    displayName: 'Nephele',
    emotionPtBr: 'Leveza',
    emotionEn: 'Lightness'
  },
  deep_leviathan: {
    displayName: 'Thaumas',
    emotionPtBr: 'Espanto',
    emotionEn: 'Awe'
  },
  tall_strider: {
    displayName: 'Penthos',
    emotionPtBr: 'Tristeza, luto',
    emotionEn: 'Serene sorrow and mourning'
  }
};

export type ColossalState =
  | 'entering'
  | 'roaming'
  | 'gazing'
  | 'departing'
  | 'disposed';

export interface WorldTreeExclusion {
  readonly x: number;
  readonly z: number;
  readonly radius: number;
}

export interface ColossalSpawnContext {
  id: string;
  terrainData: TerrainData;
  shared: SharedUniformsContext;
  rng: SeedRNG;
  playerPos: THREE.Vector3;
  onRipple?: (x: number, z: number, strength: number) => void;
  worldTreeExclusion?: WorldTreeExclusion | null;
  debugMode?: boolean;
}

export interface ColossalUniforms extends SharedUniformsMap {
  uSpecies: THREE.IUniform<number>;
  uAnimPhase: THREE.IUniform<number>;
  uFadeAlpha: THREE.IUniform<number>;
  uMistVeil: THREE.IUniform<number>;
  uGlowHueMix: THREE.IUniform<number>;
  uNeckGaze: THREE.IUniform<THREE.Vector4>;
  uEyeState: THREE.IUniform<THREE.Vector4>;
  uShaderMaskA: THREE.IUniform<THREE.Vector4>;
  uShaderMaskB: THREE.IUniform<THREE.Vector4>;
  uUseSpineSkin: THREE.IUniform<number>;
  uSpinePos: THREE.IUniform<THREE.Vector3[]>;
  uSpineQuat: THREE.IUniform<THREE.Vector4[]>;
}

export interface ColossalMistUniforms extends SharedUniformsMap {
  uFadeAlpha: THREE.IUniform<number>;
}

export interface ColossalMaterialConfig {
  speciesIndex: number;
  glowHueMix?: number;
  transparent?: boolean;
  depthWrite?: boolean;
  side?: THREE.Side;
  renderOrder?: number;
}

export function clampNum(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function smoothstepNum(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) {
    return x >= edge1 ? 1.0 : 0.0;
  }
  const t = clampNum((x - edge0) / (edge1 - edge0), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

export function wrapAngleRad(angle: number): number {
  let a = angle;
  while (a > Math.PI) a -= Math.PI * 2.0;
  while (a < -Math.PI) a += Math.PI * 2.0;
  return a;
}

export function lerpAngleRad(from: number, to: number, alpha: number): number {
  return from + wrapAngleRad(to - from) * alpha;
}

export function evaluateNaturalBlink(
  timeSeconds: number,
  phaseOffset: number,
  basePeriod = 7.6,
  blinkDuration = 0.42
): number {
  if (!Number.isFinite(timeSeconds) || !Number.isFinite(phaseOffset)) {
    return 0.0;
  }
  const safePeriod = Math.max(2.0, basePeriod);
  const safeDuration = clampNum(blinkDuration, 0.16, safePeriod * 0.4);
  const tWarp = timeSeconds + phaseOffset + Math.sin(timeSeconds * 0.23 + phaseOffset) * 1.15;
  const p = ((tWarp % safePeriod) + safePeriod) % safePeriod;

  let blink = 0.0;
  if (p >= 0.0 && p <= safeDuration) {
    blink = Math.pow(Math.sin((p / safeDuration) * Math.PI), 1.4);
  } else {
    const cycleIdx = Math.floor(tWarp / safePeriod);
    const doubleTrigger = Math.sin(cycleIdx * 2.17 + phaseOffset);
    const secondStart = safeDuration + 0.22;
    const secondEnd = secondStart + safeDuration;
    if (doubleTrigger > 0.72 && p >= secondStart && p <= secondEnd) {
      blink = Math.pow(Math.sin(((p - secondStart) / safeDuration) * Math.PI), 1.4) * 0.92;
    }
  }
  return clampNum(blink, 0.0, 1.0);
}

export interface ExpressiveEyeOptions {
  cx: number;
  cy: number;
  cz: number;
  gazeDirX: number;
  gazeDirY: number;
  gazeDirZ: number;
  upHintX?: number;
  upHintY?: number;
  upHintZ?: number;
  radiusX: number;
  radiusY: number;
  depth: number;
  lidZone: number;
  upperLidCover: number;
  lowerLidCover: number;
  browTilt: number;
  lidThickness: number;
  socketRimScale?: number;
  bioMask?: number;
  waveCoord?: number;
}

export interface TubeSample {
  x: number;
  y: number;
  z: number;
  rx: number;
  rz?: number;
  zone?: number;
  bio?: number;
  ao?: number;
  wave?: number;
  ridgeAmp?: number;
  ridgeFreq?: number;
  twist?: number;
}

export class ColossalMeshBuilder {
  public readonly positions: number[] = [];
  public readonly uvs: number[] = [];
  public readonly colossalData: number[] = [];
  public readonly indices: number[] = [];

  public addVertex(
    x: number,
    y: number,
    z: number,
    u: number,
    v: number,
    materialZone: number,
    bioMask: number,
    ao: number,
    waveCoord: number
  ): number {
    const idx = this.positions.length / 3;
    this.positions.push(x, y, z);
    this.uvs.push(u, v);
    this.colossalData.push(materialZone, bioMask, ao, waveCoord);
    return idx;
  }

  public addTriangle(a: number, b: number, c: number): void {
    this.indices.push(a, b, c);
  }

  public appendLoftedTube(
    rings: number,
    radialSegs: number,
    sampleFn: (t: number) => TubeSample,
    capStart = true,
    capEnd = true
  ): void {
    const samples: TubeSample[] = [];
    for (let r = 0; r <= rings; r++) {
      samples.push(sampleFn(r / rings));
    }

    const baseVert = this.positions.length / 3;
    const ringStride = radialSegs + 1;
    const tangent = new THREE.Vector3();
    const prevUp = new THREE.Vector3(0, 1, 0);
    const side = new THREE.Vector3();
    const binormal = new THREE.Vector3();

    for (let r = 0; r <= rings; r++) {
      const sCurr = samples[r];
      const sPrev = samples[Math.max(0, r - 1)];
      const sNext = samples[Math.min(rings, r + 1)];
      tangent.set(sNext.x - sPrev.x, sNext.y - sPrev.y, sNext.z - sPrev.z);
      if (tangent.lengthSq() < 1e-8) {
        tangent.set(0, 1, 0);
      } else {
        tangent.normalize();
      }

      if (Math.abs(tangent.dot(prevUp)) > 0.96) {
        prevUp.set(0, 0, Math.abs(tangent.z) < 0.9 ? 1 : 0);
        if (prevUp.lengthSq() < 0.5) prevUp.set(1, 0, 0);
      }

      side.crossVectors(prevUp, tangent);
      if (side.lengthSq() < 1e-8) {
        side.set(1, 0, 0);
      } else {
        side.normalize();
      }
      binormal.crossVectors(tangent, side).normalize();
      prevUp.copy(binormal);

      const rx = Math.max(0.01, sCurr.rx);
      const rz = Math.max(0.01, sCurr.rz ?? sCurr.rx);
      const zone = sCurr.zone ?? 0.0;
      const bio = sCurr.bio ?? 0.0;
      const ao = sCurr.ao ?? 0.8;
      const wave = sCurr.wave ?? 0.0;
      const ridgeAmp = sCurr.ridgeAmp ?? 0.0;
      const ridgeFreq = sCurr.ridgeFreq ?? 4.0;
      const twist = sCurr.twist ?? 0.0;
      const vCoord = r / rings;

      for (let s = 0; s <= radialSegs; s++) {
        const uCoord = s / radialSegs;
        const theta = uCoord * Math.PI * 2.0;
        const mod = 1.0 + ridgeAmp * Math.cos(theta * ridgeFreq + twist);
        const cx = Math.cos(theta) * rx * mod;
        const cy = Math.sin(theta) * rz * mod;

        const vx = sCurr.x + side.x * cx + binormal.x * cy;
        const vy = sCurr.y + side.y * cx + binormal.y * cy;
        const vz = sCurr.z + side.z * cx + binormal.z * cy;
        this.addVertex(vx, vy, vz, uCoord, vCoord, zone, bio, ao, wave);
      }
    }

    for (let r = 0; r < rings; r++) {
      for (let s = 0; s < radialSegs; s++) {
        const i0 = baseVert + r * ringStride + s;
        const i1 = i0 + 1;
        const i2 = i0 + ringStride;
        const i3 = i2 + 1;
        this.addTriangle(i0, i1, i2);
        this.addTriangle(i1, i3, i2);
      }
    }

    if (capStart) {
      const s0 = samples[0];
      const centerIdx = this.addVertex(
        s0.x,
        s0.y,
        s0.z,
        0.5,
        0.0,
        s0.zone ?? 0.0,
        s0.bio ?? 0.0,
        (s0.ao ?? 0.8) * 0.9,
        s0.wave ?? 0.0
      );
      for (let s = 0; s < radialSegs; s++) {
        const i0 = baseVert + s;
        const i1 = i0 + 1;
        this.addTriangle(centerIdx, i1, i0);
      }
    }

    if (capEnd) {
      const sEnd = samples[rings];
      const endBase = baseVert + rings * ringStride;
      const centerIdx = this.addVertex(
        sEnd.x,
        sEnd.y,
        sEnd.z,
        0.5,
        1.0,
        sEnd.zone ?? 0.0,
        sEnd.bio ?? 0.0,
        sEnd.ao ?? 0.8,
        sEnd.wave ?? 0.0
      );
      for (let s = 0; s < radialSegs; s++) {
        const i0 = endBase + s;
        const i1 = i0 + 1;
        this.addTriangle(centerIdx, i0, i1);
      }
    }
  }

  public appendSculptedEllipsoid(
    cx: number,
    cy: number,
    cz: number,
    rx: number,
    ry: number,
    rz: number,
    latSegs: number,
    lonSegs: number,
    deformFn?: (
      nx: number,
      ny: number,
      nz: number,
      px: number,
      py: number,
      pz: number
    ) => {
      x: number;
      y: number;
      z: number;
      zone?: number;
      bio?: number;
      ao?: number;
      wave?: number;
    }
  ): void {
    const baseVert = this.positions.length / 3;
    const stride = lonSegs + 1;

    for (let lat = 0; lat <= latSegs; lat++) {
      const v = lat / latSegs;
      const phi = v * Math.PI;
      const sinPhi = Math.sin(phi);
      const cosPhi = Math.cos(phi);

      for (let lon = 0; lon <= lonSegs; lon++) {
        const u = lon / lonSegs;
        const theta = u * Math.PI * 2.0;
        const nx = sinPhi * Math.cos(theta);
        const ny = cosPhi;
        const nz = sinPhi * Math.sin(theta);

        let px = cx + nx * rx;
        let py = cy + ny * ry;
        let pz = cz + nz * rz;
        let zone = 0.0;
        let bio = 0.0;
        let ao = 0.72 + 0.28 * clampNum(ny * 0.5 + 0.5, 0.0, 1.0);
        let wave = 0.0;

        if (deformFn) {
          const d = deformFn(nx, ny, nz, px, py, pz);
          px = d.x;
          py = d.y;
          pz = d.z;
          if (d.zone !== undefined) zone = d.zone;
          if (d.bio !== undefined) bio = d.bio;
          if (d.ao !== undefined) ao = d.ao;
          if (d.wave !== undefined) wave = d.wave;
        }

        this.addVertex(px, py, pz, u, v, zone, bio, ao, wave);
      }
    }

    for (let lat = 0; lat < latSegs; lat++) {
      for (let lon = 0; lon < lonSegs; lon++) {
        const i0 = baseVert + lat * stride + lon;
        const i1 = i0 + 1;
        const i2 = i0 + stride;
        const i3 = i2 + 1;
        if (lat > 0) {
          this.addTriangle(i0, i1, i2);
        }
        if (lat < latSegs - 1) {
          this.addTriangle(i1, i3, i2);
        }
      }
    }
  }

  public appendExpressiveEye(opts: ExpressiveEyeOptions): void {
    const fwd = new THREE.Vector3(opts.gazeDirX, opts.gazeDirY, opts.gazeDirZ);
    if (fwd.lengthSq() < 1e-6) {
      fwd.set(1, 0, 0);
    } else {
      fwd.normalize();
    }

    const upHint = new THREE.Vector3(
      opts.upHintX ?? 0.0,
      opts.upHintY ?? 1.0,
      opts.upHintZ ?? 0.0
    );
    if (upHint.lengthSq() < 1e-6) {
      upHint.set(0, 1, 0);
    } else {
      upHint.normalize();
    }
    if (Math.abs(fwd.dot(upHint)) > 0.96) {
      upHint.set(Math.abs(fwd.z) < 0.9 ? 0 : 1, 0, Math.abs(fwd.z) < 0.9 ? 1 : 0);
    }

    const rawRight = new THREE.Vector3().crossVectors(upHint, fwd).normalize();
    const rawUp = new THREE.Vector3().crossVectors(fwd, rawRight).normalize();

    const cosT = Math.cos(opts.browTilt);
    const sinT = Math.sin(opts.browTilt);
    const rightAxis = new THREE.Vector3()
      .addScaledVector(rawRight, cosT)
      .addScaledVector(rawUp, sinT)
      .normalize();
    const upAxis = new THREE.Vector3()
      .addScaledVector(rawUp, cosT)
      .addScaledVector(rawRight, -sinT)
      .normalize();

    const rx = Math.max(0.08, opts.radiusX);
    const ry = Math.max(0.08, opts.radiusY);
    const depth = Math.max(0.08, opts.depth);
    const lidThick = Math.max(0.06, opts.lidThickness);
    const bioMask = clampNum(opts.bioMask ?? 0.95, 0.0, 1.0);
    const waveCoord = opts.waveCoord ?? 0.0;
    const upperCover = clampNum(opts.upperLidCover, 0.12, 0.60);
    const lowerCover = clampNum(opts.lowerLidCover, 0.08, 0.42);
    const socketScale = clampNum(opts.socketRimScale ?? 1.28, 1.08, 1.65);

    const emitEyePoint = (
      lx: number,
      ly: number,
      lz: number,
      u: number,
      v: number,
      zone: number,
      bio: number,
      ao: number
    ): number => {
      const px = opts.cx + rightAxis.x * lx + upAxis.x * ly + fwd.x * lz;
      const py = opts.cy + rightAxis.y * lx + upAxis.y * ly + fwd.y * lz;
      const pz = opts.cz + rightAxis.z * lx + upAxis.z * ly + fwd.z * lz;
      return this.addVertex(px, py, pz, u, v, zone, bio, ao, waveCoord);
    };

    // 1. Corneal eyeball dome (matZone = 3.2, planar corneal UVs centered at (0.5, 0.5))
    const latSegs = 10;
    const lonSegs = 12;
    const eyeBase = this.positions.length / 3;
    const eyeStride = lonSegs + 1;
    const maxPhi = Math.PI * 0.58;

    for (let lat = 0; lat <= latSegs; lat++) {
      const phi = (lat / latSegs) * maxPhi;
      const sinPhi = Math.sin(phi);
      const cosPhi = Math.cos(phi);

      for (let lon = 0; lon <= lonSegs; lon++) {
        const theta = (lon / lonSegs) * Math.PI * 2.0;
        const nxEye = sinPhi * Math.cos(theta);
        const nyEye = sinPhi * Math.sin(theta);
        const nzEye = cosPhi;

        const u = clampNum(0.5 + nxEye * 0.5, 0.0, 1.0);
        const v = clampNum(0.5 + nyEye * 0.5, 0.0, 1.0);
        const ao = clampNum(0.76 + 0.24 * Math.max(0.0, nzEye), 0.70, 1.0);
        emitEyePoint(nxEye * rx, nyEye * ry, nzEye * depth, u, v, 3.2, bioMask, ao);
      }
    }

    for (let lat = 0; lat < latSegs; lat++) {
      for (let lon = 0; lon < lonSegs; lon++) {
        const i0 = eyeBase + lat * eyeStride + lon;
        const i1 = i0 + 1;
        const i2 = i0 + eyeStride;
        const i3 = i2 + 1;
        if (lat > 0) {
          this.addTriangle(i0, i2, i1);
        }
        this.addTriangle(i1, i2, i3);
      }
    }

    // 2. Sculpted 3D Upper Eyelid Hood (radial gap >= 0.075 prevents normal-welding bleed with cornea)
    const upperArcSegs = 12;
    const upperProfRings = 4;
    const upperBase = this.positions.length / 3;
    const upperStride = upperArcSegs + 1;
    const radialGap = Math.max(0.075, lidThick * 0.55);
    const upperZProfile = [0.14, 0.34, 0.22, -0.02, -0.34];
    const upperExpand = [0.0, 0.68, 1.15, 1.48, 1.72];
    const upperAO = [0.22, 0.86, 0.88, 0.68, 0.44];

    for (let pIdx = 0; pIdx <= upperProfRings; pIdx++) {
      const pFrac = pIdx / upperProfRings;
      const lidOffsetZ = upperZProfile[pIdx] * depth;
      const rimExpand = radialGap + lidThick * upperExpand[pIdx];
      const ao = upperAO[pIdx];

      for (let aIdx = 0; aIdx <= upperArcSegs; aIdx++) {
        const aFrac = aIdx / upperArcSegs;
        const ang = -0.14 + aFrac * (Math.PI + 0.28);
        const cosA = Math.cos(ang);
        const sinA = Math.sin(ang);
        const archDrop = upperCover * 1.28 * (1.0 - 0.62 * cosA * cosA);
        const yEdge = Math.max(-0.26 * ry, sinA * ry - archDrop * ry);
        const yOuter = sinA * (ry + rimExpand) + (1.0 - Math.abs(cosA)) * rimExpand * 0.35;
        const lx = cosA * (rx + pFrac * rimExpand);
        const ly = yEdge + (yOuter - yEdge) * pFrac;
        const domeZ = Math.sqrt(Math.max(0.02, 1.0 - clampNum(cosA * cosA * 0.55 + (ly / (ry + rimExpand)) * (ly / (ry + rimExpand)) * 0.45, 0.0, 0.96))) * depth;
        const lz = domeZ + lidOffsetZ * (0.45 + 0.55 * Math.sin(aFrac * Math.PI));
        emitEyePoint(lx, ly, lz, aFrac, pFrac, opts.lidZone, 0.0, ao);
      }
    }

    for (let pIdx = 0; pIdx < upperProfRings; pIdx++) {
      for (let aIdx = 0; aIdx < upperArcSegs; aIdx++) {
        const i0 = upperBase + pIdx * upperStride + aIdx;
        const i1 = i0 + 1;
        const i2 = i0 + upperStride;
        const i3 = i2 + 1;
        this.addTriangle(i0, i2, i1);
        this.addTriangle(i1, i2, i3);
      }
    }

    // 3. Sculpted 3D Lower Eyelid Cushion
    const lowerArcSegs = 10;
    const lowerProfRings = 3;
    const lowerBase = this.positions.length / 3;
    const lowerStride = lowerArcSegs + 1;
    const lowerZProfile = [0.08, 0.20, 0.04, -0.26];
    const lowerExpand = [0.0, 0.56, 0.96, 1.28];
    const lowerAO = [0.28, 0.78, 0.66, 0.42];

    for (let pIdx = 0; pIdx <= lowerProfRings; pIdx++) {
      const pFrac = pIdx / lowerProfRings;
      const lidOffsetZ = lowerZProfile[pIdx] * depth;
      const rimExpand = radialGap + lidThick * lowerExpand[pIdx];
      const ao = lowerAO[pIdx];

      for (let aIdx = 0; aIdx <= lowerArcSegs; aIdx++) {
        const aFrac = aIdx / lowerArcSegs;
        const ang = Math.PI - 0.12 + aFrac * (Math.PI + 0.24);
        const cosA = Math.cos(ang);
        const sinA = Math.sin(ang);
        const gentleLift = lowerCover * (1.0 - 0.50 * cosA * cosA);
        const yEdge = Math.min(0.18 * ry, sinA * ry + gentleLift * ry);
        const yOuter = sinA * (ry + rimExpand) - (1.0 - Math.abs(cosA)) * rimExpand * 0.25;
        const lx = cosA * (rx + pFrac * rimExpand);
        const ly = yEdge + (yOuter - yEdge) * pFrac;
        const domeZ = Math.sqrt(Math.max(0.02, 1.0 - clampNum(cosA * cosA * 0.55 + (ly / (ry + rimExpand)) * (ly / (ry + rimExpand)) * 0.45, 0.0, 0.96))) * depth;
        const lz = domeZ + lidOffsetZ * (0.45 + 0.55 * Math.sin(aFrac * Math.PI));
        emitEyePoint(lx, ly, lz, aFrac, pFrac, opts.lidZone, 0.0, ao);
      }
    }

    for (let pIdx = 0; pIdx < lowerProfRings; pIdx++) {
      for (let aIdx = 0; aIdx < lowerArcSegs; aIdx++) {
        const i0 = lowerBase + pIdx * lowerStride + aIdx;
        const i1 = i0 + 1;
        const i2 = i0 + lowerStride;
        const i3 = i2 + 1;
        this.addTriangle(i0, i2, i1);
        this.addTriangle(i1, i2, i3);
      }
    }

    // 4. Orbital Socket Collar Rim
    const rimSegs = 14;
    const rimRings = 2;
    const rimBase = this.positions.length / 3;
    const rimStride = rimSegs + 1;

    for (let rIdx = 0; rIdx <= rimRings; rIdx++) {
      const rFrac = rIdx / rimRings;
      const scaleMul = 1.06 + rFrac * (socketScale - 1.06);
      const lz = rIdx === 0 ? -0.14 * depth : rIdx === 1 ? 0.06 * depth : -0.30 * depth;
      const ao = rIdx === 0 ? 0.30 : rIdx === 1 ? 0.76 : 0.62;

      for (let sIdx = 0; sIdx <= rimSegs; sIdx++) {
        const u = sIdx / rimSegs;
        const theta = u * Math.PI * 2.0;
        const lx = Math.cos(theta) * (rx + radialGap) * scaleMul;
        const ly = Math.sin(theta) * (ry + radialGap) * scaleMul;
        emitEyePoint(lx, ly, lz, u, rFrac, opts.lidZone, 0.0, ao);
      }
    }

    for (let rIdx = 0; rIdx < rimRings; rIdx++) {
      for (let sIdx = 0; sIdx < rimSegs; sIdx++) {
        const i0 = rimBase + rIdx * rimStride + sIdx;
        const i1 = i0 + 1;
        const i2 = i0 + rimStride;
        const i3 = i2 + 1;
        this.addTriangle(i0, i2, i1);
        this.addTriangle(i1, i2, i3);
      }
    }
  }

  public toBufferGeometry(): THREE.BufferGeometry {
    const vertCount = this.positions.length / 3;
    const posArr = new Float32Array(this.positions);
    const uvArr = new Float32Array(this.uvs);
    const metaArr = new Float32Array(this.colossalData);
    const normArr = new Float32Array(vertCount * 3);

    // Compute smooth welded normals across coincident vertices (seam-free organic shading)
    const accum = new Map<string, [number, number, number]>();
    const keys = new Array<string>(vertCount);
    for (let i = 0; i < vertCount; i++) {
      const p3 = i * 3;
      const key = `${Math.round(posArr[p3] * 250)}:${Math.round(posArr[p3 + 1] * 250)}:${Math.round(posArr[p3 + 2] * 250)}`;
      keys[i] = key;
      if (!accum.has(key)) {
        accum.set(key, [0, 0, 0]);
      }
    }

    for (let i = 0; i + 2 < this.indices.length; i += 3) {
      const a = this.indices[i];
      const b = this.indices[i + 1];
      const c = this.indices[i + 2];

      const ax = posArr[a * 3];
      const ay = posArr[a * 3 + 1];
      const az = posArr[a * 3 + 2];

      const e1x = posArr[b * 3] - ax;
      const e1y = posArr[b * 3 + 1] - ay;
      const e1z = posArr[b * 3 + 2] - az;

      const e2x = posArr[c * 3] - ax;
      const e2y = posArr[c * 3 + 1] - ay;
      const e2z = posArr[c * 3 + 2] - az;

      const fx = e1y * e2z - e1z * e2y;
      const fy = e1z * e2x - e1x * e2z;
      const fz = e1x * e2y - e1y * e2x;

      const ba = accum.get(keys[a]);
      if (ba) {
        ba[0] += fx;
        ba[1] += fy;
        ba[2] += fz;
      }
      const bb = accum.get(keys[b]);
      if (bb) {
        bb[0] += fx;
        bb[1] += fy;
        bb[2] += fz;
      }
      const bc = accum.get(keys[c]);
      if (bc) {
        bc[0] += fx;
        bc[1] += fy;
        bc[2] += fz;
      }
    }

    for (let i = 0; i < vertCount; i++) {
      const bucket = accum.get(keys[i]);
      if (bucket) {
        const len = Math.hypot(bucket[0], bucket[1], bucket[2]);
        if (len > 1e-6) {
          normArr[i * 3] = bucket[0] / len;
          normArr[i * 3 + 1] = bucket[1] / len;
          normArr[i * 3 + 2] = bucket[2] / len;
          continue;
        }
      }
      normArr[i * 3] = 0;
      normArr[i * 3 + 1] = 1;
      normArr[i * 3 + 2] = 0;
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
    geom.setAttribute('normal', new THREE.BufferAttribute(normArr, 3));
    geom.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));
    geom.setAttribute('aColossalData', new THREE.BufferAttribute(metaArr, 4));
    geom.setIndex(this.indices);
    geom.computeBoundingBox();
    geom.computeBoundingSphere();
    return geom;
  }
}

const _ikDelta = new THREE.Vector3();
const _ikDir = new THREE.Vector3();
const _ikBend = new THREE.Vector3();
const _orthoX = new THREE.Vector3();
const _orthoY = new THREE.Vector3();
const _orthoZ = new THREE.Vector3();
const _orthoMat = new THREE.Matrix4();

/**
 * Builds a twist-free orthonormal quaternion in parent-local space whose local -Y axis
 * aligns with boneDirLocal and whose local +Z axis tracks forwardHintLocal cleanly.
 */
export function alignBoneDownOrthonormal(
  boneDirLocal: THREE.Vector3,
  forwardHintLocal: THREE.Vector3,
  outQuat: THREE.Quaternion
): THREE.Quaternion {
  const dirLen = boneDirLocal.length();
  if (dirLen < 1e-6) {
    return outQuat.identity();
  }
  _orthoY.copy(boneDirLocal).divideScalar(-dirLen);

  // Project forwardHintLocal orthogonal to _orthoY
  const proj = forwardHintLocal.dot(_orthoY);
  _orthoZ.copy(forwardHintLocal).addScaledVector(_orthoY, -proj);
  const zLen = _orthoZ.length();
  if (zLen > 1e-5) {
    _orthoZ.divideScalar(zLen);
  } else {
    // Fallback perpendicular axis
    if (Math.abs(_orthoY.z) < 0.9) {
      _orthoZ.set(0, 0, 1);
    } else {
      _orthoZ.set(1, 0, 0);
    }
    _orthoZ.addScaledVector(_orthoY, -_orthoZ.dot(_orthoY)).normalize();
  }

  _orthoX.crossVectors(_orthoY, _orthoZ).normalize();
  _orthoZ.crossVectors(_orthoX, _orthoY).normalize();
  _orthoMat.makeBasis(_orthoX, _orthoY, _orthoZ);
  return outQuat.setFromRotationMatrix(_orthoMat);
}

/**
 * Closed-form two-bone IK solver computing world-space knee joint position
 * with zero NaN guards and knee bend hint.
 */
export function solveTwoBoneIK(
  hipWorld: THREE.Vector3,
  footWorld: THREE.Vector3,
  l1: number,
  l2: number,
  bendHintDir: THREE.Vector3,
  outKnee: THREE.Vector3
): THREE.Vector3 {
  _ikDelta.subVectors(footWorld, hipWorld);
  const rawDist = _ikDelta.length();
  const minDist = Math.max(0.25, Math.abs(l1 - l2) + 0.15);
  const maxDist = Math.max(minDist + 0.1, l1 + l2 - 0.12);
  const d = clampNum(rawDist, minDist, maxDist);

  if (rawDist > 1e-5) {
    _ikDir.copy(_ikDelta).divideScalar(rawDist);
  } else {
    _ikDir.set(0, -1, 0);
  }

  const cosAlpha = clampNum(
    (l1 * l1 + d * d - l2 * l2) / (2.0 * l1 * d),
    -0.995,
    0.995
  );
  const sinAlpha = Math.sqrt(Math.max(0.0, 1.0 - cosAlpha * cosAlpha));

  // Orthogonalize bendHintDir against _ikDir
  const proj = bendHintDir.dot(_ikDir);
  _ikBend.copy(bendHintDir).addScaledVector(_ikDir, -proj);
  const bendLen = _ikBend.length();
  if (bendLen > 1e-5) {
    _ikBend.divideScalar(bendLen);
  } else {
    _ikBend.set(0, 0, 1);
  }

  outKnee
    .copy(hipWorld)
    .addScaledVector(_ikDir, l1 * cosAlpha)
    .addScaledVector(_ikBend, l1 * sinAlpha);
  return outKnee;
}

export function createColossalMaterial(
  shared: SharedUniformsContext,
  config: ColossalMaterialConfig
): { material: THREE.ShaderMaterial; uniforms: ColossalUniforms } {
  const defaultSpinePos: THREE.Vector3[] = [];
  const defaultSpineQuat: THREE.Vector4[] = [];
  for (let i = 0; i < 8; i++) {
    defaultSpinePos.push(new THREE.Vector3(0, 0, 0));
    defaultSpineQuat.push(new THREE.Vector4(0, 0, 0, 1));
  }

  const uniforms: ColossalUniforms = {
    ...shared.uniforms,
    uSpecies: { value: config.speciesIndex },
    uAnimPhase: { value: 0.0 },
    uFadeAlpha: { value: 1.0 },
    uMistVeil: { value: 0.0 },
    uGlowHueMix: { value: config.glowHueMix ?? 0.0 },
    uNeckGaze: { value: new THREE.Vector4(0, 0, 0, 0) },
    uEyeState: { value: new THREE.Vector4(0.0, 0.0, 0.5, 0.28) },
    uShaderMaskA: { value: new THREE.Vector4(1.0, 1.0, 1.0, 1.0) },
    uShaderMaskB: { value: new THREE.Vector4(1.0, 1.0, 1.0, 1.0) },
    uUseSpineSkin: { value: 0.0 },
    uSpinePos: { value: defaultSpinePos },
    uSpineQuat: { value: defaultSpineQuat }
  };

  const material = new THREE.ShaderMaterial({
    vertexShader: colossalVertGlsl,
    fragmentShader: colossalFragGlsl,
    uniforms,
    side: config.side ?? THREE.FrontSide,
    transparent: config.transparent ?? false,
    depthWrite: config.depthWrite ?? true
  });

  return { material, uniforms };
}

export function createColossalMistMaterial(
  shared: SharedUniformsContext
): { material: THREE.ShaderMaterial; uniforms: ColossalMistUniforms } {
  const uniforms: ColossalMistUniforms = {
    ...shared.uniforms,
    uFadeAlpha: { value: 1.0 }
  };

  const material = new THREE.ShaderMaterial({
    vertexShader: colossalMistVertGlsl,
    fragmentShader: colossalMistFragGlsl,
    uniforms,
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: false
  });

  return { material, uniforms };
}

export const COLOSSAL_GROUND_FOG_CULL_DIST = 480.0;
export const COLOSSAL_SKY_OVERHEAD_CULL_DIST = 820.0;

export abstract class ColossalBase {
  public readonly id: string;
  public readonly species: ColossalSpecies;
  public readonly displayName: string;
  public readonly metadata: ColossalMetadata;
  public readonly root: THREE.Group;
  public readonly boundingRadius: number;

  protected readonly terrainData: TerrainData;
  protected readonly shared: SharedUniformsContext;
  protected readonly rng: SeedRNG;
  protected readonly onRipple?: (x: number, z: number, strength: number) => void;
  protected readonly worldTreeExclusion: WorldTreeExclusion | null;
  protected readonly debugMode: boolean;

  protected state: ColossalState = 'entering';
  protected focused = false;
  protected focusedDwellTime = 0;

  protected canGaze = true;
  protected canGazeUnderwater = false;
  protected underwaterGazeRange = 220.0;
  protected underwaterSubmersionMargin = 0.25;
  protected gazeWeight = 0;
  protected gazeYawOffset = 0;
  protected gazePitchOffset = 0;
  protected gazeHoldTimer = 0;
  protected gazeReturning = false;
  protected gazeCooldown = 14.0;
  protected maxGazeYaw = 1.92;
  protected maxGazePitch = 0.56;
  protected hasCompletedVisitGaze = false;
  protected scheduledGazeProgress = 0.40;

  protected totalRoamingDuration = 60.0;
  protected roamingTimeRemaining = 60.0;
  protected ageSeconds = 0.0;

  protected readonly velocityVec = new THREE.Vector3();
  private readonly prevWorldPos = new THREE.Vector3();
  private hasPrevPos = false;

  private readonly trackedGeometries = new Set<THREE.BufferGeometry>();
  private readonly trackedMaterials = new Set<THREE.Material>();
  private readonly trackedTextures = new Set<THREE.Texture>();

  private readonly tmpHeadPos = new THREE.Vector3();
  private readonly tmpFocusPos = new THREE.Vector3();
  private readonly tmpToPlayer = new THREE.Vector3();
  protected readonly cullingSphere = new THREE.Sphere();

  constructor(
    context: ColossalSpawnContext,
    species: ColossalSpecies,
    boundingRadius: number
  ) {
    this.id = context.id;
    this.species = species;
    this.metadata = COLOSSAL_METADATA[species];
    this.displayName = this.metadata.displayName;
    this.boundingRadius = boundingRadius;
    this.terrainData = context.terrainData;
    this.shared = context.shared;
    this.rng = context.rng;
    this.onRipple = context.onRipple;
    this.worldTreeExclusion = context.worldTreeExclusion ?? null;
    this.debugMode = Boolean(context.debugMode);

    this.root = new THREE.Group();
    this.root.name = `colossal-${species}-${context.id}`;
    this.gazeCooldown = this.rng.range(8.0, 16.0);
    this.scheduledGazeProgress = this.rng.range(0.28, 0.54);
  }

  protected setRoamingDuration(seconds: number): void {
    const safe = Math.max(10.0, seconds);
    this.totalRoamingDuration = safe;
    this.roamingTimeRemaining = safe;
  }

  public isGazeSupported(): boolean {
    return this.canGaze;
  }

  public isUnderwaterGazeSupported(): boolean {
    return this.canGazeUnderwater;
  }

  protected isPlayerSubmergedInRange(playerPos: THREE.Vector3): boolean {
    if (
      !this.canGazeUnderwater ||
      !Number.isFinite(playerPos.y) ||
      playerPos.y >= WATER_LEVEL - this.underwaterSubmersionMargin
    ) {
      return false;
    }
    this.getHeadPosition(this.tmpHeadPos);
    return this.tmpHeadPos.distanceTo(playerPos) <= this.underwaterGazeRange;
  }

  protected canGazeAtPlayer(playerPos: THREE.Vector3): boolean {
    return this.canGaze || this.isPlayerSubmergedInRange(playerPos);
  }

  protected trackGeometry<T extends THREE.BufferGeometry>(geom: T): T {
    this.trackedGeometries.add(geom);
    return geom;
  }

  protected trackMaterial<T extends THREE.Material>(mat: T): T {
    this.trackedMaterials.add(mat);
    return mat;
  }

  protected trackTexture<T extends THREE.Texture>(tex: T): T {
    this.trackedTextures.add(tex);
    return tex;
  }

  public getState(): ColossalState {
    return this.state;
  }

  public isDisposed(): boolean {
    return this.state === 'disposed';
  }

  public isFocused(): boolean {
    return this.focused;
  }

  public setFocused(focused: boolean): void {
    if (this.focused !== focused) {
      this.focused = focused;
      if (!focused) {
        this.focusedDwellTime = 0;
      }
    }
  }

  public getPosition(out = new THREE.Vector3()): THREE.Vector3 {
    return out.copy(this.root.position);
  }

  public abstract getHeadPosition(out?: THREE.Vector3): THREE.Vector3;

  public getFocusTargetPosition(out = new THREE.Vector3()): THREE.Vector3 {
    return this.getHeadPosition(out);
  }

  public getWorldCullingSphere(out = this.cullingSphere): THREE.Sphere {
    out.center.copy(this.root.position);
    out.radius = this.boundingRadius * 1.25;
    return out;
  }

  public isWithinFogVisibility(
    cameraPosition: THREE.Vector3,
    sphere = this.getWorldCullingSphere(this.cullingSphere)
  ): boolean {
    const centerDist = sphere.center.distanceTo(cameraPosition);
    const nearestDist = centerDist - sphere.radius;
    if (this.species === 'sky_ray') {
      const rayY =
        (sphere.center.y + sphere.radius * 0.5 - cameraPosition.y) /
        Math.max(1.0, centerDist);
      const skyCutoff =
        rayY > 0.22 ? COLOSSAL_SKY_OVERHEAD_CULL_DIST : COLOSSAL_GROUND_FOG_CULL_DIST;
      return nearestDist <= skyCutoff;
    }
    return nearestDist <= COLOSSAL_GROUND_FOG_CULL_DIST;
  }

  public getVelocity(out = new THREE.Vector3()): THREE.Vector3 {
    return out.copy(this.velocityVec);
  }

  public getSurfaceActivity(): number {
    return 0.0;
  }

  protected getBodyForwardYaw(): number {
    return this.root.rotation.y;
  }

  protected getBodyForwardPitch(): number {
    return 0.0;
  }

  protected updateEyeStateUniform(
    uniforms: ColossalUniforms,
    elapsedTime: number,
    opts: {
      phaseOffset: number;
      blinkPeriod?: number;
      blinkDuration?: number;
      upperLidRest: number;
      pulseRate?: number;
    }
  ): void {
    const blink = evaluateNaturalBlink(
      elapsedTime,
      opts.phaseOffset,
      opts.blinkPeriod ?? 7.6,
      opts.blinkDuration ?? 0.42
    );
    const gazeActive =
      this.canGaze || this.canGazeUnderwater ? clampNum(this.gazeWeight, 0.0, 1.0) : 0.0;
    const pulseRate = opts.pulseRate ?? 0.85;
    const safeTime = Number.isFinite(elapsedTime) ? elapsedTime : 0.0;
    const lifePulse = 0.5 + 0.5 * Math.sin(safeTime * pulseRate + opts.phaseOffset);
    const upperLidRest = clampNum(opts.upperLidRest, 0.0, 1.0);
    uniforms.uEyeState.value.set(blink, gazeActive, lifePulse, upperLidRest);
  }

  public triggerGaze(playerPos: THREE.Vector3, holdSeconds?: number): boolean {
    if (
      !this.canGazeAtPlayer(playerPos) ||
      this.state === 'disposed' ||
      this.state === 'departing' ||
      this.state === 'entering'
    ) {
      return false;
    }
    this.state = 'gazing';
    this.gazeReturning = false;
    this.gazeHoldTimer =
      holdSeconds !== undefined && Number.isFinite(holdSeconds)
        ? clampNum(holdSeconds, 2.0, 14.0)
        : this.rng.range(6.6, 7.4);
    this.updateGazeTargets(playerPos, 0.016);
    return true;
  }

  public beginDeparture(): void {
    if (this.state === 'disposed' || this.state === 'departing') {
      return;
    }
    this.state = 'departing';
    this.gazeReturning = true;
    this.onBeginDeparture();
  }

  protected avoidWorldTreePoint(
    x: number,
    z: number,
    extraMargin = 0.0
  ): { x: number; z: number } {
    if (!this.worldTreeExclusion) {
      return { x, z };
    }
    const minR = this.worldTreeExclusion.radius + extraMargin;
    const dx = x - this.worldTreeExclusion.x;
    const dz = z - this.worldTreeExclusion.z;
    const dist = Math.hypot(dx, dz);
    if (dist >= minR) {
      return { x, z };
    }
    const ux = dist > 1e-4 ? dx / dist : 1.0;
    const uz = dist > 1e-4 ? dz / dist : 0.0;
    return {
      x: this.worldTreeExclusion.x + ux * minR,
      z: this.worldTreeExclusion.z + uz * minR
    };
  }

  protected applyWorldTreeSteering(pos: THREE.Vector3, extraMargin = 0.0): void {
    if (!this.worldTreeExclusion) {
      return;
    }
    const minR = this.worldTreeExclusion.radius + extraMargin;
    const bufferR = minR + 45.0;
    const dx = pos.x - this.worldTreeExclusion.x;
    const dz = pos.z - this.worldTreeExclusion.z;
    const dist = Math.hypot(dx, dz);
    if (dist >= bufferR) {
      return;
    }
    const ux = dist > 1e-4 ? dx / dist : 1.0;
    const uz = dist > 1e-4 ? dz / dist : 0.0;
    if (dist < minR) {
      pos.x = this.worldTreeExclusion.x + ux * minR;
      pos.z = this.worldTreeExclusion.z + uz * minR;
    } else {
      const t = 1.0 - smoothstepNum(minR, bufferR, dist);
      const targetDist = dist + (minR - dist + 14.0) * t * 0.55;
      if (targetDist > dist) {
        pos.x = this.worldTreeExclusion.x + ux * targetDist;
        pos.z = this.worldTreeExclusion.z + uz * targetDist;
      }
    }
  }

  protected onBeginDeparture(): void {
    // Optional subclass hook
  }

  protected abstract onUpdateSpecies(
    dt: number,
    elapsedTime: number,
    playerPos: THREE.Vector3
  ): void;

  public update(dt: number, elapsedTime: number, playerPos: THREE.Vector3): void {
    if (this.state === 'disposed') {
      return;
    }
    const safeDt = Number.isFinite(dt) ? clampNum(dt, 0.0, 0.1) : 1 / 60;
    this.ageSeconds += safeDt;

    this.updateGazeStateMachine(safeDt, playerPos);
    this.onUpdateSpecies(safeDt, elapsedTime, playerPos);

    if (this.hasPrevPos && safeDt > 1e-5) {
      this.velocityVec
        .subVectors(this.root.position, this.prevWorldPos)
        .divideScalar(safeDt);
    } else {
      this.velocityVec.set(0, 0, 0);
      this.hasPrevPos = true;
    }
    this.prevWorldPos.copy(this.root.position);
  }

  private updateGazeStateMachine(dt: number, playerPos: THREE.Vector3): void {
    if (!this.canGaze && !this.canGazeUnderwater) {
      this.gazeWeight = 0;
      this.gazeYawOffset = 0;
      this.gazePitchOffset = 0;
      this.gazeHoldTimer = 0;
      this.gazeReturning = false;
      return;
    }

    if (this.state === 'roaming') {
      if (!this.canGaze) {
        this.gazeCooldown = Math.max(0, this.gazeCooldown - dt);
        const submergedNear = this.isPlayerSubmergedInRange(playerPos);
        if (submergedNear) {
          this.focusedDwellTime += dt;
          if (
            this.focusedDwellTime >= 1.0 &&
            (!this.hasCompletedVisitGaze || this.gazeCooldown <= 0)
          ) {
            this.triggerGaze(playerPos, this.rng.range(6.6, 7.4));
            return;
          }
        } else {
          this.focusedDwellTime = Math.max(0, this.focusedDwellTime - dt * 0.8);
        }

        const decay = 1.0 - Math.exp(-dt * 0.85);
        this.gazeWeight += (0.0 - this.gazeWeight) * decay;
        this.gazeYawOffset += (0.0 - this.gazeYawOffset) * decay;
        this.gazePitchOffset += (0.0 - this.gazePitchOffset) * decay;
        return;
      }

      if (this.focused) {
        this.focusedDwellTime += dt;
      } else {
        this.focusedDwellTime = Math.max(0, this.focusedDwellTime - dt * 0.6);
      }

      this.gazeCooldown = Math.max(0, this.gazeCooldown - dt);

      const roamProgress = clampNum(
        1.0 - this.roamingTimeRemaining / Math.max(1.0, this.totalRoamingDuration),
        0.0,
        1.0
      );
      if (
        !this.hasCompletedVisitGaze &&
        !this.debugMode &&
        roamProgress >= this.scheduledGazeProgress
      ) {
        this.triggerGaze(playerPos, this.rng.range(6.6, 7.4));
        return;
      }

      if (
        this.focused &&
        this.focusedDwellTime >= 1.2 &&
        (!this.hasCompletedVisitGaze || this.gazeCooldown <= 0)
      ) {
        this.triggerGaze(playerPos, this.rng.range(6.6, 7.4));
        return;
      }

      const decay = 1.0 - Math.exp(-dt * 0.85);
      this.gazeWeight += (0.0 - this.gazeWeight) * decay;
      this.gazeYawOffset += (0.0 - this.gazeYawOffset) * decay;
      this.gazePitchOffset += (0.0 - this.gazePitchOffset) * decay;
      return;
    }

    if (this.state === 'gazing') {
      if (!this.canGaze && !this.isPlayerSubmergedInRange(playerPos)) {
        this.gazeReturning = true;
      }
      if (!this.gazeReturning) {
        this.updateGazeTargets(playerPos, dt);
        const blendIn = 1.0 - Math.exp(-dt * 0.95);
        this.gazeWeight += (1.0 - this.gazeWeight) * blendIn;
        if (this.gazeWeight > 0.85) {
          this.gazeHoldTimer -= dt;
          if (this.gazeHoldTimer <= 0) {
            this.gazeReturning = true;
            this.hasCompletedVisitGaze = true;
          }
        }
      } else {
        const blendOut = 1.0 - Math.exp(-dt * 0.78);
        this.gazeWeight += (0.0 - this.gazeWeight) * blendOut;
        this.gazeYawOffset += (0.0 - this.gazeYawOffset) * blendOut;
        this.gazePitchOffset += (0.0 - this.gazePitchOffset) * blendOut;
        if (this.gazeWeight < 0.02) {
          this.gazeWeight = 0;
          this.gazeYawOffset = 0;
          this.gazePitchOffset = 0;
          this.gazeReturning = false;
          this.gazeCooldown = this.rng.range(45.0, 75.0);
          this.state = 'roaming';
        }
      }
      return;
    }

    if (this.state === 'departing') {
      const decay = 1.0 - Math.exp(-dt * 0.95);
      this.gazeWeight += (0.0 - this.gazeWeight) * decay;
      this.gazeYawOffset += (0.0 - this.gazeYawOffset) * decay;
      this.gazePitchOffset += (0.0 - this.gazePitchOffset) * decay;
    }
  }

  private updateGazeTargets(playerPos: THREE.Vector3, dt: number): void {
    this.getHeadPosition(this.tmpHeadPos);
    this.tmpToPlayer.subVectors(playerPos, this.tmpHeadPos);
    const horizDist = Math.hypot(this.tmpToPlayer.x, this.tmpToPlayer.z);
    if (horizDist < 1e-3) {
      return;
    }

    const worldYawToPlayer = Math.atan2(this.tmpToPlayer.x, this.tmpToPlayer.z);
    const desiredYaw = clampNum(
      wrapAngleRad(worldYawToPlayer - this.getBodyForwardYaw()),
      -this.maxGazeYaw,
      this.maxGazeYaw
    );
    const worldPitchToPlayer = Math.atan2(this.tmpToPlayer.y, horizDist);
    const desiredPitch = clampNum(
      worldPitchToPlayer - this.getBodyForwardPitch(),
      -this.maxGazePitch,
      this.maxGazePitch
    );

    const alpha = 1.0 - Math.exp(-dt * 1.45);
    this.gazeYawOffset = lerpAngleRad(this.gazeYawOffset, desiredYaw, alpha);
    this.gazePitchOffset += (desiredPitch - this.gazePitchOffset) * alpha;
  }

  protected markDisposed(): void {
    this.dispose();
  }

  protected getFocusCenterFallback(out = new THREE.Vector3()): THREE.Vector3 {
    return out.copy(this.tmpFocusPos.copy(this.root.position));
  }

  public dispose(): void {
    if (this.state === 'disposed') {
      return;
    }
    this.state = 'disposed';
    this.focused = false;

    this.root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        if (obj.geometry) {
          this.trackedGeometries.add(obj.geometry);
        }
        if (Array.isArray(obj.material)) {
          for (let i = 0; i < obj.material.length; i++) {
            this.trackedMaterials.add(obj.material[i]);
          }
        } else if (obj.material) {
          this.trackedMaterials.add(obj.material);
        }
      }
    });

    for (const geom of this.trackedGeometries) {
      geom.dispose();
    }
    this.trackedGeometries.clear();

    for (const mat of this.trackedMaterials) {
      mat.dispose();
    }
    this.trackedMaterials.clear();

    for (const tex of this.trackedTextures) {
      tex.dispose();
    }
    this.trackedTextures.clear();

    if (this.root.parent) {
      this.root.parent.remove(this.root);
    }
  }
}
