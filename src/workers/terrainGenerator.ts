import { SeedRNG, normalizeSeed } from '../core/SeedRNG.ts';
import {
  PLAYER_EYE_HEIGHT,
  TERRAIN_GRID_SIZE,
  WATER_LEVEL,
  WORLD_SIZE,
  type DeepWaterZone,
  type RiverPathNode,
  type TerrainMapsTransfer,
  type TerrainSpawnPoint
} from '../core/TerrainData.ts';

const GRID = TERRAIN_GRID_SIZE;
const WORLD = WORLD_SIZE;
const HALF = WORLD * 0.5;
const CELL = WORLD / (GRID - 1);
const TWO_PI = Math.PI * 2.0;

const EROSION_DROPLETS = 140000;
const EROSION_MAX_LIFETIME = 42;
const EROSION_INERTIA = 0.06;
const EROSION_SEDIMENT_CAPACITY_FACTOR = 4.0;
const EROSION_MIN_SEDIMENT_CAPACITY = 0.01;
const EROSION_SPEED = 0.28;
const EROSION_DEPOSIT_SPEED = 0.30;
const EROSION_EVAPORATE_SPEED = 0.012;
const EROSION_GRAVITY = 4.0;
const EROSION_RADIUS = 4;

interface NoiseTable {
  perm: Uint8Array;
  vals: Float32Array;
}

interface RiverSegment {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  dx: number;
  dz: number;
  lenSq: number;
  tx: number;
  tz: number;
  halfWidthA: number;
  halfWidthB: number;
  depthA: number;
  depthB: number;
}

interface SegmentChunk {
  start: number;
  end: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

function smin(a: number, b: number, k: number): number {
  const h = clamp(0.5 + (0.5 * (b - a)) / k, 0.0, 1.0);
  return b * (1.0 - h) + a * h - k * h * (1.0 - h);
}

function createNoiseTable(rng: SeedRNG): NoiseTable {
  const p = new Uint8Array(256);
  const vals = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    p[i] = i;
    vals[i] = rng.range(-1.0, 1.0);
  }
  for (let i = 255; i > 0; i--) {
    const j = rng.int(0, i);
    const tmp = p[i];
    p[i] = p[j];
    p[j] = tmp;
  }
  const perm = new Uint8Array(512);
  for (let i = 0; i < 512; i++) {
    perm[i] = p[i & 255];
  }
  return { perm, vals };
}

function iqNoised(
  x: number,
  y: number,
  table: NoiseTable,
  out: Float64Array
): void {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;

  const ux = fx * fx * fx * (fx * (fx * 6.0 - 15.0) + 10.0);
  const uy = fy * fy * fy * (fy * (fy * 6.0 - 15.0) + 10.0);
  const dux = 30.0 * fx * fx * (fx * (fx - 2.0) + 1.0);
  const duy = 30.0 * fy * fy * (fy * (fy - 2.0) + 1.0);

  const px0 = ix & 255;
  const py0 = iy & 255;
  const px1 = (px0 + 1) & 255;
  const py1 = (py0 + 1) & 255;

  const { perm, vals } = table;
  const a = vals[perm[perm[px0] + py0]];
  const b = vals[perm[perm[px1] + py0]];
  const c = vals[perm[perm[px0] + py1]];
  const d = vals[perm[perm[px1] + py1]];

  const k0 = a;
  const k1 = b - a;
  const k2 = c - a;
  const k3 = a - b - c + d;

  out[0] = k0 + k1 * ux + k2 * uy + k3 * ux * uy;
  out[1] = dux * (k1 + k3 * uy);
  out[2] = duy * (k2 + k3 * ux);
}

function iqFbmd(
  x: number,
  y: number,
  octaves: number,
  lacunarity: number,
  gain: number,
  table: NoiseTable,
  scratch: Float64Array
): number {
  let px = x;
  let py = y;
  let sum = 0.0;
  let amp = 0.5;
  let dx = 0.0;
  let dy = 0.0;

  let m00 = 1.0;
  let m01 = 0.0;
  let m10 = 0.0;
  let m11 = 1.0;

  for (let i = 0; i < octaves; i++) {
    iqNoised(px, py, table, scratch);
    const n = scratch[0];
    const ndx = m00 * scratch[1] + m10 * scratch[2];
    const ndy = m01 * scratch[1] + m11 * scratch[2];
    dx += ndx;
    dy += ndy;

    sum += (amp * n) / (1.0 + 0.35 * (dx * dx + dy * dy));
    amp *= gain;

    const nx = lacunarity * (0.8 * px - 0.6 * py);
    const ny = lacunarity * (0.6 * px + 0.8 * py);
    px = nx;
    py = ny;

    const nm00 = 0.8 * m00 - 0.6 * m10;
    const nm01 = 0.8 * m01 - 0.6 * m11;
    const nm10 = 0.6 * m00 + 0.8 * m10;
    const nm11 = 0.6 * m01 + 0.8 * m11;
    m00 = nm00;
    m01 = nm01;
    m10 = nm10;
    m11 = nm11;
  }
  return sum;
}

function iqRidgedFbm(
  x: number,
  y: number,
  octaves: number,
  table: NoiseTable,
  scratch: Float64Array
): number {
  let px = x;
  let py = y;
  let sum = 0.0;
  let amp = 0.5;
  let norm = 0.0;
  for (let i = 0; i < octaves; i++) {
    iqNoised(px, py, table, scratch);
    const ridge = 1.0 - Math.abs(scratch[0]);
    sum += amp * ridge * ridge;
    norm += amp;
    amp *= 0.5;
    const nx = 2.02 * (0.8 * px - 0.6 * py);
    const ny = 2.02 * (0.6 * px + 0.8 * py);
    px = nx;
    py = ny;
  }
  return norm > 0.0 ? sum / norm : 0.0;
}

function buildHydrologyLayout(rng: SeedRNG): {
  riverPath: RiverPathNode[];
  deepWaterZone: DeepWaterZone;
  lakeOuterRx: number;
  lakeOuterRz: number;
  segments: RiverSegment[];
  chunks: SegmentChunk[];
  globalMinX: number;
  globalMaxX: number;
  globalMinZ: number;
  globalMaxZ: number;
} {
  const thetaLake = rng.range(0.0, TWO_PI);
  const rLake = rng.range(165.0, 305.0);
  const lakeCx = Math.cos(thetaLake) * rLake;
  const lakeCz = Math.sin(thetaLake) * rLake;

  const lakeOuterRx = rng.range(108.0, 144.0);
  const lakeOuterRz = rng.range(98.0, 134.0);

  const deepWaterZone: DeepWaterZone = {
    centerX: lakeCx,
    centerZ: lakeCz,
    radiusX: lakeOuterRx * 0.60,
    radiusZ: lakeOuterRz * 0.60,
    minDepth: 3.5
  };

  const rStart = rng.range(540.0, 650.0);
  const thetaStart = thetaLake + Math.PI + rng.range(-0.68, 0.68);
  const startX = Math.cos(thetaStart) * rStart;
  const startZ = Math.sin(thetaStart) * rStart;

  const totalDx = lakeCx - startX;
  const totalDz = lakeCz - startZ;
  const totalLen = Math.max(1.0, Math.hypot(totalDx, totalDz));
  const perpX = -totalDz / totalLen;
  const perpZ = totalDx / totalLen;

  const amp1 = rng.range(68.0, 118.0) * (rng.chance(0.5) ? 1.0 : -1.0);
  const amp2 = rng.range(24.0, 48.0) * (rng.chance(0.5) ? 1.0 : -1.0);
  const freq1 = rng.range(1.65, 2.45);
  const freq2 = rng.range(3.2, 4.4);
  const phase1 = rng.range(0.0, TWO_PI);
  const phase2 = rng.range(0.0, TWO_PI);

  const wStart = rng.range(46.0, 56.0);
  const wEnd = rng.range(80.0, 94.0);
  const dStart = 1.85;
  const dEnd = 4.25;

  const nodeCount = 96;
  const riverPath: RiverPathNode[] = [];
  for (let i = 0; i < nodeCount; i++) {
    const s = i / (nodeCount - 1);
    const envelope = Math.sin(Math.PI * s) * (1.0 - 0.35 * s);
    const lateral =
      envelope *
      (amp1 * Math.sin(s * Math.PI * freq1 + phase1) +
        amp2 * Math.sin(s * Math.PI * freq2 + phase2));
    const nx = startX + totalDx * s + perpX * lateral;
    const nz = startZ + totalDz * s + perpZ * lateral;
    const tW = smoothstep(0.0, 1.0, s);
    riverPath.push({
      x: nx,
      z: nz,
      width: wStart + (wEnd - wStart) * tW,
      depth: dStart + (dEnd - dStart) * tW
    });
  }

  const segments: RiverSegment[] = [];
  for (let i = 0; i < riverPath.length - 1; i++) {
    const a = riverPath[i];
    const b = riverPath[i + 1];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const lenSq = dx * dx + dz * dz;
    const len = Math.max(1e-5, Math.sqrt(lenSq));
    segments.push({
      ax: a.x,
      az: a.z,
      bx: b.x,
      bz: b.z,
      dx,
      dz,
      lenSq: Math.max(1e-5, lenSq),
      tx: dx / len,
      tz: dz / len,
      halfWidthA: a.width * 0.5,
      halfWidthB: b.width * 0.5,
      depthA: a.depth,
      depthB: b.depth
    });
  }

  const chunks: SegmentChunk[] = [];
  const pad = wEnd * 0.5 * 3.1;
  const chunkSize = 8;
  let globalMinX = Number.POSITIVE_INFINITY;
  let globalMaxX = Number.NEGATIVE_INFINITY;
  let globalMinZ = Number.POSITIVE_INFINITY;
  let globalMaxZ = Number.NEGATIVE_INFINITY;

  for (let start = 0; start < segments.length; start += chunkSize) {
    const end = Math.min(segments.length, start + chunkSize);
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minZ = Number.POSITIVE_INFINITY;
    let maxZ = Number.NEGATIVE_INFINITY;
    for (let i = start; i < end; i++) {
      const seg = segments[i];
      minX = Math.min(minX, seg.ax, seg.bx);
      maxX = Math.max(maxX, seg.ax, seg.bx);
      minZ = Math.min(minZ, seg.az, seg.bz);
      maxZ = Math.max(maxZ, seg.az, seg.bz);
    }
    minX -= pad;
    maxX += pad;
    minZ -= pad;
    maxZ += pad;
    chunks.push({ start, end, minX, maxX, minZ, maxZ });
    globalMinX = Math.min(globalMinX, minX);
    globalMaxX = Math.max(globalMaxX, maxX);
    globalMinZ = Math.min(globalMinZ, minZ);
    globalMaxZ = Math.max(globalMaxZ, maxZ);
  }

  return {
    riverPath,
    deepWaterZone,
    lakeOuterRx,
    lakeOuterRz,
    segments,
    chunks,
    globalMinX,
    globalMaxX,
    globalMinZ,
    globalMaxZ
  };
}

function queryRiverAt(
  wx: number,
  wz: number,
  segments: readonly RiverSegment[],
  chunks: readonly SegmentChunk[],
  globalMinX: number,
  globalMaxX: number,
  globalMinZ: number,
  globalMaxZ: number
): { dist: number; halfWidth: number; depth: number; tx: number; tz: number } {
  if (wx < globalMinX || wx > globalMaxX || wz < globalMinZ || wz > globalMaxZ) {
    return { dist: 1e6, halfWidth: 30, depth: 0, tx: 0, tz: 0 };
  }

  let bestDistSq = Number.POSITIVE_INFINITY;
  let bestT = 0.0;
  let bestSegIdx = -1;

  for (let c = 0; c < chunks.length; c++) {
    const ch = chunks[c];
    if (wx < ch.minX || wx > ch.maxX || wz < ch.minZ || wz > ch.maxZ) {
      continue;
    }
    for (let i = ch.start; i < ch.end; i++) {
      const s = segments[i];
      const apx = wx - s.ax;
      const apz = wz - s.az;
      const t = clamp((apx * s.dx + apz * s.dz) / s.lenSq, 0.0, 1.0);
      const cx = s.ax + s.dx * t;
      const cz = s.az + s.dz * t;
      const dSq = (wx - cx) * (wx - cx) + (wz - cz) * (wz - cz);
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestT = t;
        bestSegIdx = i;
      }
    }
  }

  if (bestSegIdx < 0) {
    return { dist: 1e6, halfWidth: 30, depth: 0, tx: 0, tz: 0 };
  }

  const seg = segments[bestSegIdx];
  return {
    dist: Math.sqrt(bestDistSq),
    halfWidth: seg.halfWidthA + (seg.halfWidthB - seg.halfWidthA) * bestT,
    depth: seg.depthA + (seg.depthB - seg.depthA) * bestT,
    tx: seg.tx,
    tz: seg.tz
  };
}

function riverBedElevation(u: number, segDepth: number): number {
  const shelfDepth = Math.min(0.72, segDepth * 0.42);
  if (u <= 0.62) {
    const k = u / 0.62;
    return -segDepth + (segDepth - shelfDepth) * Math.pow(k, 2.2);
  }
  const k = (u - 0.62) / 0.38;
  if (u <= 1.0) {
    return -shelfDepth * (1.0 - k);
  }
  const over = u - 1.0;
  const slopeAtShore = shelfDepth / 0.38;
  return (slopeAtShore * over) / (1.0 + 0.35 * over);
}

function lakeBedElevation(dNorm: number): number {
  if (dNorm <= 0.72) {
    const inner = clamp(1.0 - dNorm / 0.72, 0.0, 1.0);
    return -3.55 - 8.45 * Math.pow(inner, 1.35);
  }
  const t = (dNorm - 0.72) / 0.28;
  if (t <= 0.45) {
    const s = smoothstep(0.0, 0.45, t);
    return -3.55 + (-0.72 - -3.55) * s;
  }
  if (dNorm <= 1.0) {
    const s = (t - 0.45) / 0.55;
    return -0.72 * (1.0 - s);
  }
  const over = dNorm - 1.0;
  const slopeAtShore = 0.72 / (0.28 * 0.55);
  return (slopeAtShore * over) / (1.0 + 1.25 * over);
}

function runHydraulicErosion(
  heightMap: Float32Array,
  rng: SeedRNG,
  onProgress?: (progress: number, stage: string) => void
): void {
  const brushRadius = EROSION_RADIUS;
  const maxBrush = (brushRadius * 2 + 1) * (brushRadius * 2 + 1);
  const brushDx = new Int32Array(maxBrush);
  const brushDz = new Int32Array(maxBrush);
  const brushWeight = new Float32Array(maxBrush);
  let brushCount = 0;
  let weightSum = 0.0;

  for (let dz = -brushRadius; dz <= brushRadius; dz++) {
    for (let dx = -brushRadius; dx <= brushRadius; dx++) {
      const dist = Math.hypot(dx, dz);
      if (dist < brushRadius) {
        const w = brushRadius - dist;
        brushDx[brushCount] = dx;
        brushDz[brushCount] = dz;
        brushWeight[brushCount] = w;
        weightSum += w;
        brushCount++;
      }
    }
  }
  if (weightSum > 0.0) {
    for (let i = 0; i < brushCount; i++) {
      brushWeight[i] /= weightSum;
    }
  }

  const minCoord = brushRadius + 1;
  const maxCoord = GRID - 2 - brushRadius;
  const progressStep = Math.floor(EROSION_DROPLETS / 5);

  for (let droplet = 0; droplet < EROSION_DROPLETS; droplet++) {
    if (onProgress && droplet > 0 && droplet % progressStep === 0) {
      const frac = droplet / EROSION_DROPLETS;
      onProgress(0.55 + frac * 0.30, 'Aplicando erosão hídrica...');
    }

    let posX = rng.range(minCoord, maxCoord);
    let posZ = rng.range(minCoord, maxCoord);
    let dirX = 0.0;
    let dirZ = 0.0;
    let speed = 1.0;
    let water = 1.0;
    let sediment = 0.0;

    for (let step = 0; step < EROSION_MAX_LIFETIME; step++) {
      if (posX < 1.0 || posX >= GRID - 2 || posZ < 1.0 || posZ >= GRID - 2) {
        break;
      }

      const coordX = Math.floor(posX);
      const coordZ = Math.floor(posZ);
      const fx = posX - coordX;
      const fz = posZ - coordZ;
      const nodeIdx = coordZ * GRID + coordX;

      const hNW = heightMap[nodeIdx];
      const hNE = heightMap[nodeIdx + 1];
      const hSW = heightMap[nodeIdx + GRID];
      const hSE = heightMap[nodeIdx + GRID + 1];

      const gradX = (hNE - hNW) * (1.0 - fz) + (hSE - hSW) * fz;
      const gradZ = (hSW - hNW) * (1.0 - fx) + (hSE - hNE) * fx;
      const oldHeight =
        hNW * (1.0 - fx) * (1.0 - fz) +
        hNE * fx * (1.0 - fz) +
        hSW * (1.0 - fx) * fz +
        hSE * fx * fz;

      dirX = dirX * EROSION_INERTIA - gradX * (1.0 - EROSION_INERTIA);
      dirZ = dirZ * EROSION_INERTIA - gradZ * (1.0 - EROSION_INERTIA);

      const dirLenSq = dirX * dirX + dirZ * dirZ;
      if (!Number.isFinite(dirLenSq) || dirLenSq < 1e-10) {
        break;
      }
      const invLen = 1.0 / Math.sqrt(dirLenSq);
      dirX *= invLen;
      dirZ *= invLen;

      const newPosX = posX + dirX;
      const newPosZ = posZ + dirZ;
      if (newPosX < 1.0 || newPosX >= GRID - 2 || newPosZ < 1.0 || newPosZ >= GRID - 2) {
        break;
      }

      const nCoordX = Math.floor(newPosX);
      const nCoordZ = Math.floor(newPosZ);
      const nfx = newPosX - nCoordX;
      const nfz = newPosZ - nCoordZ;
      const nIdx = nCoordZ * GRID + nCoordX;

      const nhNW = heightMap[nIdx];
      const nhNE = heightMap[nIdx + 1];
      const nhSW = heightMap[nIdx + GRID];
      const nhSE = heightMap[nIdx + GRID + 1];
      const newHeight =
        nhNW * (1.0 - nfx) * (1.0 - nfz) +
        nhNE * nfx * (1.0 - nfz) +
        nhSW * (1.0 - nfx) * nfz +
        nhSE * nfx * nfz;

      const deltaHeight = newHeight - oldHeight;
      if (!Number.isFinite(deltaHeight)) {
        break;
      }

      const sedimentCapacity = Math.max(
        -deltaHeight * speed * water * EROSION_SEDIMENT_CAPACITY_FACTOR,
        EROSION_MIN_SEDIMENT_CAPACITY
      );

      if (sediment > sedimentCapacity || deltaHeight > 0.0) {
        const amountToDeposit =
          deltaHeight > 0.0
            ? Math.min(deltaHeight, sediment)
            : (sediment - sedimentCapacity) * EROSION_DEPOSIT_SPEED;
        if (Number.isFinite(amountToDeposit) && amountToDeposit > 0.0) {
          sediment -= amountToDeposit;
          heightMap[nodeIdx] += amountToDeposit * (1.0 - fx) * (1.0 - fz);
          heightMap[nodeIdx + 1] += amountToDeposit * fx * (1.0 - fz);
          heightMap[nodeIdx + GRID] += amountToDeposit * (1.0 - fx) * fz;
          heightMap[nodeIdx + GRID + 1] += amountToDeposit * fx * fz;
        }
      } else {
        const erodeAmount = Math.min(
          (sedimentCapacity - sediment) * EROSION_SPEED,
          -deltaHeight
        );
        if (Number.isFinite(erodeAmount) && erodeAmount > 0.0) {
          for (let b = 0; b < brushCount; b++) {
            const bx = coordX + brushDx[b];
            const bz = coordZ + brushDz[b];
            if (bx < 0 || bx >= GRID || bz < 0 || bz >= GRID) {
              continue;
            }
            const bIdx = bz * GRID + bx;
            const weightedErode = erodeAmount * brushWeight[b];
            const deltaErode =
              heightMap[bIdx] - weightedErode < -20.0
                ? Math.max(0.0, heightMap[bIdx] + 20.0)
                : weightedErode;
            heightMap[bIdx] -= deltaErode;
            sediment += deltaErode;
          }
        }
      }

      const speedSq = speed * speed - deltaHeight * EROSION_GRAVITY;
      speed = Number.isFinite(speedSq) && speedSq > 0.0 ? Math.sqrt(speedSq) : 0.0;
      water *= 1.0 - EROSION_EVAPORATE_SPEED;
      posX = newPosX;
      posZ = newPosZ;
    }
  }
}

function sampleGridBilinear(map: Float32Array, wx: number, wz: number): number {
  const maxIdx = GRID - 1;
  const gx = clamp(((wx + HALF) / WORLD) * maxIdx, 0.0, maxIdx);
  const gz = clamp(((wz + HALF) / WORLD) * maxIdx, 0.0, maxIdx);
  const x0 = Math.min(Math.floor(gx), maxIdx - 1);
  const z0 = Math.min(Math.floor(gz), maxIdx - 1);
  const tx = gx - x0;
  const tz = gz - z0;
  const row0 = z0 * GRID;
  const row1 = row0 + GRID;
  const a = map[row0 + x0] + (map[row0 + x0 + 1] - map[row0 + x0]) * tx;
  const b = map[row1 + x0] + (map[row1 + x0 + 1] - map[row1 + x0]) * tx;
  return a + (b - a) * tz;
}

function selectScenicSpawnPoint(
  heightMap: Float32Array,
  slopeMap: Float32Array,
  waterDepthMap: Float32Array,
  riverPath: readonly RiverPathNode[],
  deepWaterZone: DeepWaterZone
): TerrainSpawnPoint {
  const mouthRiver = riverPath[Math.floor(riverPath.length * 0.74)];
  let lookAtX = deepWaterZone.centerX * 0.68 + mouthRiver.x * 0.32;
  let lookAtZ = deepWaterZone.centerZ * 0.68 + mouthRiver.z * 0.32;
  if (sampleGridBilinear(waterDepthMap, lookAtX, lookAtZ) < 0.75) {
    lookAtX = deepWaterZone.centerX;
    lookAtZ = deepWaterZone.centerZ;
  }
  const lookAtY = WATER_LEVEL + 1.25;

  const isDryRingClear = (cx: number, cz: number, radius: number): boolean => {
    if (sampleGridBilinear(waterDepthMap, cx, cz) > 0.0) return false;
    for (let i = 0; i < 8; i++) {
      const ang = (i / 8) * TWO_PI;
      const sx = cx + Math.cos(ang) * radius;
      const sz = cz + Math.sin(ang) * radius;
      if (Math.abs(sx) > HALF - 40 || Math.abs(sz) > HALF - 40) return false;
      if (sampleGridBilinear(waterDepthMap, sx, sz) > 0.0) return false;
    }
    return true;
  };

  const nearSteps = [2.0, 3.5, 6.0, 8.0, 11.0, 14.0, 18.0, 22.0, 27.0, 32.0, 38.0, 45.0, 52.0, 59.0, 65.0];

  const evaluateCandidate = (
    cx: number,
    cz: number
  ): { score: number; h: number; strictOk: boolean } | null => {
    if (Math.abs(cx) > HALF - 180 || Math.abs(cz) > HALF - 180) return null;
    if (!isDryRingClear(cx, cz, 15.0)) return null;

    const h = sampleGridBilinear(heightMap, cx, cz);
    const slope = sampleGridBilinear(slopeMap, cx, cz);
    if (h < 4.5 || h > 36.0 || slope > 0.24) return null;

    let localMin = h;
    let localMax = h;
    for (let k = 0; k < 4; k++) {
      const ka = (k / 4) * TWO_PI;
      const kh = sampleGridBilinear(heightMap, cx + Math.cos(ka) * 5.0, cz + Math.sin(ka) * 5.0);
      localMin = Math.min(localMin, kh);
      localMax = Math.max(localMax, kh);
    }
    if (localMax - localMin > 2.65) return null;

    const dx = lookAtX - cx;
    const dz = lookAtZ - cz;
    const dist = Math.hypot(dx, dz);
    if (dist < 95.0 || dist > 520.0) return null;

    const fx = dx / dist;
    const fz = dz / dist;
    const eyeY = h + PLAYER_EYE_HEIGHT;

    // 1. Penalize any crest bump in 3.5m..65m rising toward/above the eye-to-lake sightline
    let crestPenalty = 0.0;
    let minEffClearance = Number.POSITIVE_INFINITY;
    let hasCrestBump = false;

    for (let i = 0; i < nearSteps.length; i++) {
      const d = nearSteps[i];
      if (d >= dist * 0.85) break;
      const rayWaterY = eyeY + (WATER_LEVEL - eyeY) * (d / dist);
      const th = sampleGridBilinear(heightMap, cx + fx * d, cz + fz * d);
      const grassAllowance = d <= 6.0 ? 0.28 : d <= 14.0 ? 0.56 : 1.02;
      const rawClearance = rayWaterY - th;
      const effClearance = rawClearance - grassAllowance;
      if (d >= 8.0) {
        minEffClearance = Math.min(minEffClearance, effClearance);
      }
      if (rawClearance <= 0.0) {
        hasCrestBump = true;
        crestPenalty += 34.0 + -rawClearance * 42.0;
      } else if (effClearance < 0.0) {
        hasCrestBump = true;
        crestPenalty += -effClearance * 20.0;
      }
    }
    if (!Number.isFinite(minEffClearance)) {
      minEffClearance = 1.0;
    }

    // 2. Verify mid-to-far valley sightline (70m..0.92*dist) to water vista AND lake center
    let farBlocked = false;
    const farSteps = 18;
    const farStart = Math.min(70.0, dist * 0.45);
    const farEnd = dist * 0.92;
    for (let s = 0; s <= farSteps; s++) {
      const d = farStart + ((farEnd - farStart) * s) / farSteps;
      const rayY = eyeY + (WATER_LEVEL + 0.25 - eyeY) * (d / dist);
      const th = sampleGridBilinear(heightMap, cx + fx * d, cz + fz * d);
      if (th >= rayY - 0.35) {
        farBlocked = true;
        crestPenalty += 28.0 + (th - (rayY - 0.35)) * 18.0;
      }
    }

    const ldx = deepWaterZone.centerX - cx;
    const ldz = deepWaterZone.centerZ - cz;
    const distLake = Math.hypot(ldx, ldz);
    if (distLake > 60.0) {
      const lfx = ldx / distLake;
      const lfz = ldz / distLake;
      for (let s = 1; s <= 16; s++) {
        const d = (distLake * 0.90 * s) / 16;
        const rayLakeY = eyeY + (WATER_LEVEL + 0.35 - eyeY) * (d / distLake);
        const th = sampleGridBilinear(heightMap, cx + lfx * d, cz + lfz * d);
        if (th >= rayLakeY - 0.45) {
          farBlocked = true;
          crestPenalty += 16.0;
          break;
        }
      }
    }

    // 3. Score standing right on the downhill brow/crest of the overlook hill
    const hFwd6 = sampleGridBilinear(heightMap, cx + fx * 6.0, cz + fz * 6.0);
    const hFwd14 = sampleGridBilinear(heightMap, cx + fx * 14.0, cz + fz * 14.0);
    const hFwd28 = sampleGridBilinear(heightMap, cx + fx * 28.0, cz + fz * 28.0);
    const hBack10 = sampleGridBilinear(heightMap, cx - fx * 10.0, cz - fz * 10.0);

    const drop6 = h - hFwd6;
    const drop14 = h - hFwd14;
    const drop28 = h - hFwd28;

    const browDropScore =
      clamp(drop6 / 0.75, -1.8, 1.25) * 1.25 +
      clamp(drop14 / 1.75, -1.8, 1.45) * 1.55 +
      clamp(drop28 / 3.2, -1.2, 1.5) * 1.25;
    const crestBackScore = hBack10 >= h - 1.2 ? 0.55 : -0.35;

    let visibleWaterSpan = 0;
    for (let w = 0; w < 5; w++) {
      const wd = dist * (0.72 + w * 0.08);
      if (sampleGridBilinear(waterDepthMap, cx + fx * wd, cz + fz * wd) > 0.25) {
        visibleWaterSpan++;
      }
    }

    const elevScore = 1.0 - Math.min(1.0, Math.abs(h - 16.0) / 18.0);
    const standScore = 1.0 - Math.abs(slope - 0.11) / 0.20;
    const distScore = 1.0 - Math.min(1.0, Math.abs(distLake - 230.0) / 155.0);
    const clearanceScore = clamp(minEffClearance, -2.0, 3.2) * 1.2;

    const score =
      elevScore * 2.2 +
      standScore * 1.1 +
      distScore * 1.6 +
      browDropScore +
      crestBackScore +
      clearanceScore +
      visibleWaterSpan * 0.45 -
      crestPenalty;

    const strictOk =
      !hasCrestBump &&
      !farBlocked &&
      drop6 >= 0.0 &&
      drop14 >= 0.28 &&
      minEffClearance >= 0.25;

    return { score, h, strictOk };
  };

  let bestScore = Number.NEGATIVE_INFINITY;
  let bestX = 0;
  let bestY = 10;
  let bestZ = 0;
  let foundStrict = false;

  let relaxedBestScore = Number.NEGATIVE_INFINITY;
  let relaxedBestX = 0;
  let relaxedBestY = 10;
  let relaxedBestZ = 0;

  const rings = [150, 185, 220, 260, 305, 355, 405];
  const advanceSteps = [0.0, 6.0, 12.0, 18.0, 24.0, 30.0];

  for (let rIdx = 0; rIdx < rings.length; rIdx++) {
    const radius = rings[rIdx];
    const angleSteps = 48;
    for (let aIdx = 0; aIdx < angleSteps; aIdx++) {
      const angle = (aIdx / angleSteps) * TWO_PI;
      const baseX = deepWaterZone.centerX + Math.cos(angle) * radius;
      const baseZ = deepWaterZone.centerZ + Math.sin(angle) * radius;

      const bdx = lookAtX - baseX;
      const bdz = lookAtZ - baseZ;
      const bLen = Math.hypot(bdx, bdz);
      if (bLen < 95.0) continue;
      const bfx = bdx / bLen;
      const bfz = bdz / bLen;

      for (let sIdx = 0; sIdx < advanceSteps.length; sIdx++) {
        const adv = advanceSteps[sIdx];
        const cx = baseX + bfx * adv;
        const cz = baseZ + bfz * adv;
        const res = evaluateCandidate(cx, cz);
        if (!res) continue;

        if (res.strictOk && res.score > bestScore) {
          bestScore = res.score;
          bestX = cx;
          bestY = res.h;
          bestZ = cz;
          foundStrict = true;
        }
        if (res.score > relaxedBestScore) {
          relaxedBestScore = res.score;
          relaxedBestX = cx;
          relaxedBestY = res.h;
          relaxedBestZ = cz;
        }
      }
    }
  }

  if (!foundStrict && Number.isFinite(relaxedBestScore)) {
    bestScore = relaxedBestScore;
    bestX = relaxedBestX;
    bestY = relaxedBestY;
    bestZ = relaxedBestZ;
    foundStrict = true;
  }

  if (!foundStrict) {
    // Progressive dry fallback across the central valley
    for (let r = 120; r <= 500; r += 40) {
      for (let aIdx = 0; aIdx < 36; aIdx++) {
        const angle = (aIdx / 36) * TWO_PI;
        const cx = Math.cos(angle) * r;
        const cz = Math.sin(angle) * r;
        if (!isDryRingClear(cx, cz, 8.0)) continue;
        const h = sampleGridBilinear(heightMap, cx, cz);
        const slope = sampleGridBilinear(slopeMap, cx, cz);
        if (h < 1.6 || h > 56.0 || slope > 0.35) continue;
        const score = -slope * 4.0 - Math.abs(h - 12.0) * 0.05;
        if (score > bestScore) {
          bestScore = score;
          bestX = cx;
          bestY = h;
          bestZ = cz;
        }
      }
    }
  }

  if (!Number.isFinite(bestScore)) {
    // Deterministic absolute dry guarantee
    for (let iz = 64; iz < GRID - 64; iz += 16) {
      for (let ix = 64; ix < GRID - 64; ix += 16) {
        const idx = iz * GRID + ix;
        if (waterDepthMap[idx] === 0.0 && heightMap[idx] > 1.5 && Number.isFinite(heightMap[idx])) {
          bestX = -HALF + ix * CELL;
          bestZ = -HALF + iz * CELL;
          bestY = heightMap[idx];
          bestScore = 0;
          break;
        }
      }
      if (Number.isFinite(bestScore)) break;
    }
  }

  return {
    x: bestX,
    y: bestY,
    z: bestZ,
    lookAtX,
    lookAtY,
    lookAtZ
  };
}

function angularDist(a: number, b: number): number {
  let d = a - b;
  while (d > Math.PI) d -= TWO_PI;
  while (d < -Math.PI) d += TWO_PI;
  return Math.abs(d);
}

export function generateValleyTerrain(
  seedInput: string,
  onProgress?: (progress: number, stage: string) => void
): TerrainMapsTransfer {
  const seed = normalizeSeed(seedInput);
  const rng = new SeedRNG(seed);

  onProgress?.(0.05, 'Preparando o vale...');

  const baseTable = createNoiseTable(rng.fork('iq-base'));
  const warpTable = createNoiseTable(rng.fork('iq-warp'));
  const ridgeTable = createNoiseTable(rng.fork('iq-ridge'));
  const moistureTable = createNoiseTable(rng.fork('iq-moisture'));

  const warpRng = rng.fork('warp-offsets');
  const qOffX1 = warpRng.range(-40, 40);
  const qOffZ1 = warpRng.range(-40, 40);
  const qOffX2 = warpRng.range(-40, 40);
  const qOffZ2 = warpRng.range(-40, 40);
  const rOffX1 = warpRng.range(-40, 40);
  const rOffZ1 = warpRng.range(-40, 40);
  const rOffX2 = warpRng.range(-40, 40);
  const rOffZ2 = warpRng.range(-40, 40);
  const rimOffX = warpRng.range(-40, 40);
  const rimOffZ = warpRng.range(-40, 40);

  const hydrology = buildHydrologyLayout(rng.fork('hydrology'));
  const {
    riverPath,
    deepWaterZone,
    lakeOuterRx,
    lakeOuterRz,
    segments,
    chunks,
    globalMinX,
    globalMaxX,
    globalMinZ,
    globalMaxZ
  } = hydrology;

  // Deterministic asymmetric mountain massifs (no 360-degree enclosing stadium bowl):
  // Anchor the primary range near the river headwaters and place a secondary range on one flank,
  // leaving ~60-68% of the compass open into sweeping rolling meadows and distant horizons.
  const massifRng = rng.fork('mountain-massifs');
  const headwaterAngle = Math.atan2(riverPath[0].z, riverPath[0].x);
  const massifCenterA = headwaterAngle + massifRng.range(-0.24, 0.24);
  const massifHalfSpanA = massifRng.range(0.50, 0.64);
  const massifInnerRA = massifRng.range(0.36, 0.44);
  const massifPeakRA = massifRng.range(0.62, 0.72);
  const massifAmpA = massifRng.range(138.0, 174.0);

  const flankSign = massifRng.chance(0.5) ? 1.0 : -1.0;
  const massifCenterB = massifCenterA + flankSign * massifRng.range(1.65, 2.25);
  const massifHalfSpanB = massifRng.range(0.40, 0.54);
  const massifInnerRB = massifRng.range(0.40, 0.48);
  const massifPeakRB = massifRng.range(0.64, 0.74);
  const massifAmpB = massifRng.range(108.0, 146.0);

  // Localized interior highland spur / ridge landmark (kept inside the valley, never walling the border)
  const spurAngle = massifCenterA - flankSign * massifRng.range(0.88, 1.38);
  const spurDist = massifRng.range(360.0, 490.0);
  const spurCx = Math.cos(spurAngle) * spurDist;
  const spurCz = Math.sin(spurAngle) * spurDist;
  const spurRot = spurAngle + massifRng.range(-0.65, 0.65);
  const spurCos = Math.cos(spurRot);
  const spurSin = Math.sin(spurRot);
  const spurRx = massifRng.range(170.0, 225.0);
  const spurRz = massifRng.range(95.0, 135.0);
  const spurAmp = massifRng.range(68.0, 102.0);

  const count = GRID * GRID;
  const heightMap = new Float32Array(count);
  const slopeMap = new Float32Array(count);
  const moistureMap = new Float32Array(count);
  const waterDepthMap = new Float32Array(count);
  const riverFlowMap = new Float32Array(count * 2);

  // Store cached hydrology distances so Pass 2 avoids redundant noise/segment searches
  const riverDistArr = new Float32Array(count);
  const riverHalfWidthArr = new Float32Array(count);
  const riverDepthArr = new Float32Array(count);
  const riverTxArr = new Float32Array(count);
  const riverTzArr = new Float32Array(count);
  const lakeNormArr = new Float32Array(count);

  const scratch = new Float64Array(3);

  onProgress?.(0.15, 'Esculpindo o vale...');

  for (let iz = 0; iz < GRID; iz++) {
    if (iz === 340) {
      onProgress?.(0.26, 'Esculpindo o vale...');
    } else if (iz === 680) {
      onProgress?.(0.36, 'Esculpindo o vale...');
    }

    const wz = -HALF + iz * CELL;
    const rowOffset = iz * GRID;

    for (let ix = 0; ix < GRID; ix++) {
      const wx = -HALF + ix * CELL;
      const idx = rowOffset + ix;

      // Two-stage domain warping
      const qx = iqFbmd(wx * 0.0014 + qOffX1, wz * 0.0014 + qOffZ1, 3, 2.0, 0.5, warpTable, scratch);
      const qz = iqFbmd(wx * 0.0014 + qOffX2, wz * 0.0014 + qOffZ2, 3, 2.0, 0.5, warpTable, scratch);
      const rx = iqFbmd(
        wx * 0.0022 + 2.3 * qx + rOffX1,
        wz * 0.0022 + 2.3 * qz + rOffZ1,
        3,
        2.0,
        0.5,
        warpTable,
        scratch
      );
      const rz = iqFbmd(
        wx * 0.0022 + 2.3 * qx + rOffX2,
        wz * 0.0022 + 2.3 * qz + rOffZ2,
        3,
        2.0,
        0.5,
        warpTable,
        scratch
      );

      const warpedX = wx + 84.0 * rx;
      const warpedZ = wz + 84.0 * rz;

      // Rolling primordial meadows + sculpted hills (gently tapering near outer border)
      const distWorld = Math.hypot(wx, wz);
      const rRaw = distWorld / HALF;
      const borderMetric = Math.max(distWorld, Math.max(Math.abs(wx), Math.abs(wz)));
      const outerTaper = 1.0 - smoothstep(940.0, 1016.0, borderMetric);

      const broadNoise = iqFbmd(warpedX * 0.0017, warpedZ * 0.0017, 4, 2.04, 0.5, baseTable, scratch);
      const detailNoise = iqFbmd(warpedX * 0.0052, warpedZ * 0.0052, 3, 2.08, 0.48, baseTable, scratch);
      const rawMeadowH = 5.2 + 6.4 * broadNoise + 2.5 * detailNoise;
      const gentleOuterPlain = 4.6 + 2.6 * broadNoise;
      const meadowH = gentleOuterPlain + (rawMeadowH - gentleOuterPlain) * outerTaper;

      const hillMask = smoothstep(0.18, 0.62, rRaw) * (1.0 - smoothstep(0.76, 0.94, rRaw));
      const hillH = Math.max(0.0, broadNoise * 0.5 + 0.5) * (13.0 + 24.0 * hillMask) * outerTaper;

      // Asymmetric organic mountain massifs + interior highland spur (open vistas across ~60-68% of compass)
      const rimWarp = iqFbmd(wx * 0.0016 + rimOffX, wz * 0.0016 + rimOffZ, 3, 2.0, 0.5, warpTable, scratch);
      const rWarped = rRaw + 0.085 * rimWarp;
      const angleWarped = Math.atan2(wz, wx) + 0.14 * rimWarp;

      const dAngA = angularDist(angleWarped, massifCenterA);
      const angMaskA = 1.0 - smoothstep(massifHalfSpanA * 0.36, massifHalfSpanA, dAngA);
      const radMaskA =
        smoothstep(massifInnerRA, massifPeakRA, rWarped) *
        (1.0 - smoothstep(massifPeakRA + 0.08, 0.91, rRaw));
      const arcEnvA = Math.pow(angMaskA * radMaskA, 1.25);

      const dAngB = angularDist(angleWarped, massifCenterB);
      const angMaskB = 1.0 - smoothstep(massifHalfSpanB * 0.36, massifHalfSpanB, dAngB);
      const radMaskB =
        smoothstep(massifInnerRB, massifPeakRB, rWarped) *
        (1.0 - smoothstep(massifPeakRB + 0.08, 0.91, rRaw));
      const arcEnvB = Math.pow(angMaskB * radMaskB, 1.25);

      // Localized interior ridge spur
      const sdx = warpedX - spurCx;
      const sdz = warpedZ - spurCz;
      const slx = (sdx * spurCos + sdz * spurSin) / spurRx;
      const slz = (-sdx * spurSin + sdz * spurCos) / spurRz;
      const spurDistNorm = Math.hypot(slx, slz);
      const spurEnv = Math.pow(1.0 - smoothstep(0.18, 1.0, spurDistNorm), 1.35);

      const ridgeFactor = iqRidgedFbm(warpedX * 0.0024 + rimOffX, warpedZ * 0.0024 + rimOffZ, 4, ridgeTable, scratch);
      const secondaryRidge = iqRidgedFbm(warpedX * 0.0051 - rimOffZ, warpedZ * 0.0051 + rimOffX, 3, ridgeTable, scratch);
      const ridgeSculpt = 0.56 + 0.72 * ridgeFactor + 0.16 * secondaryRidge;
      const mountainHeight =
        ((arcEnvA * massifAmpA + arcEnvB * massifAmpB) * ridgeSculpt +
          spurEnv * spurAmp * (0.52 + 0.68 * ridgeFactor)) *
        outerTaper;

      // River & lake geometry distances
      const rInfo = queryRiverAt(
        wx,
        wz,
        segments,
        chunks,
        globalMinX,
        globalMaxX,
        globalMinZ,
        globalMaxZ
      );
      riverDistArr[idx] = rInfo.dist;
      riverHalfWidthArr[idx] = rInfo.halfWidth;
      riverDepthArr[idx] = rInfo.depth;
      riverTxArr[idx] = rInfo.tx;
      riverTzArr[idx] = rInfo.tz;

      const ldx = (wx - deepWaterZone.centerX) / lakeOuterRx;
      const ldz = (wz - deepWaterZone.centerZ) / lakeOuterRz;
      const rawLakeDist = Math.hypot(ldx, ldz);
      const edgeNoiseAmp = smoothstep(0.45, 0.90, rawLakeDist) * 0.075;
      const edgeWarp = iqFbmd(wx * 0.009 + qOffX1, wz * 0.009 + qOffZ2, 2, 2.0, 0.5, warpTable, scratch);
      const dLakeNorm = Math.max(0.0, rawLakeDist + edgeNoiseAmp * edgeWarp);
      lakeNormArr[idx] = dLakeNorm;

      // Suppress tall hills and rim encroachments near river/lake corridor so river flows naturally through valley floor
      const riverRatio = rInfo.dist / Math.max(1.0, rInfo.halfWidth);
      const corridorClear = Math.min(
        smoothstep(1.1, 3.0, riverRatio),
        smoothstep(1.0, 2.35, dLakeNorm)
      );
      const rimCorridorClear = Math.min(
        smoothstep(0.95, 2.5, riverRatio),
        smoothstep(0.95, 2.1, dLakeNorm)
      );

      let h = meadowH + hillH * corridorClear + mountainHeight * rimCorridorClear;
      h = Math.max(1.35, Math.min(280.0, h));

      // Pass 1: smooth pre-erosion valley floodplain depression so banks slope gently and gullies drain into water
      const preBlend = Math.max(
        1.0 - smoothstep(0.95, 1.95, riverRatio),
        1.0 - smoothstep(0.95, 1.75, dLakeNorm)
      );
      if (preBlend > 0.0) {
        let targetCarve = 999.0;
        if (riverRatio <= 1.95) {
          targetCarve = Math.min(targetCarve, riverBedElevation(riverRatio, rInfo.depth));
        }
        if (dLakeNorm <= 1.75) {
          targetCarve = Math.min(targetCarve, lakeBedElevation(dLakeNorm));
        }
        const gentleFloodplain =
          targetCarve < 0.0
            ? Math.max(-0.8, targetCarve * 0.35)
            : Math.min(2.6, 0.45 + targetCarve * 1.15);
        h = h * (1.0 - preBlend * 0.78) + gentleFloodplain * (preBlend * 0.78);
      }

      heightMap[idx] = h;
    }
  }

  onProgress?.(0.40, 'Traçando o leito do rio...');
  onProgress?.(0.55, 'Aplicando erosão hídrica...');

  runHydraulicErosion(heightMap, rng.fork('erosion'), onProgress);

  onProgress?.(0.90, 'Finalizando o terreno...');

  // Pass 2: Authoritative river/lake carving + dry upland clamp + outer border taper + water depth + flow
  let submergedCount = 0;
  for (let iz = 0; iz < GRID; iz++) {
    const wz = -HALF + iz * CELL;
    const rowOffset = iz * GRID;
    for (let ix = 0; ix < GRID; ix++) {
      const wx = -HALF + ix * CELL;
      const idx = rowOffset + ix;
      let h = heightMap[idx];
      if (!Number.isFinite(h)) {
        h = 2.0;
      }

      // Smooth outer border relief taper (r > 940m) post-erosion so nothing jagged peeks through horizon fog
      const borderDist = Math.max(Math.hypot(wx, wz), Math.max(Math.abs(wx), Math.abs(wz)));
      if (borderDist > 940.0) {
        const skirtBlend = smoothstep(940.0, 1018.0, borderDist);
        const calmBorderH = clamp(h, 2.4, 9.5);
        h = h * (1.0 - skirtBlend) + calmBorderH * skirtBlend;
      }

      const rDist = riverDistArr[idx];
      const rHalf = Math.max(1.0, riverHalfWidthArr[idx]);
      const rDepth = riverDepthArr[idx];
      const uRiver = rDist / rHalf;
      const dLake = lakeNormArr[idx];

      const inRiverZone = uRiver <= 1.85;
      const inLakeZone = dLake <= 1.65;

      if (inRiverZone || inLakeZone) {
        let bedElev = 999.0;
        let carveWeight = 0.0;

        if (inRiverZone) {
          const rElev = riverBedElevation(uRiver, rDepth);
          const rWeight = 1.0 - smoothstep(1.0, 1.85, uRiver);
          bedElev = rElev;
          carveWeight = rWeight;
        }
        if (inLakeZone) {
          const lElev = lakeBedElevation(dLake);
          const lWeight = 1.0 - smoothstep(1.0, 1.65, dLake);
          if (bedElev < 900.0) {
            const smoothK = 0.85 * smoothstep(0.0, -1.2, Math.max(bedElev, lElev));
            bedElev = smoothK > 1e-5 ? smin(bedElev, lElev, smoothK) : Math.min(bedElev, lElev);
          } else {
            bedElev = lElev;
          }
          carveWeight = Math.max(carveWeight, lWeight);
        }

        if (uRiver <= 1.0 || dLake <= 1.0) {
          // Inside shoreline: carveWeight === 1.0, cleanly submerged below WATER_LEVEL (0.0 at boundary)
          h = bedElev;
        } else {
          // Smooth C1 shoreline transition bank (carveWeight tapers 1.0 -> 0.0)
          const bankH = Math.max(0.55, h);
          h = bankH * (1.0 - carveWeight) + bedElev * carveWeight;
        }
      } else {
        // Guarantee dry upland never forms stray puddles from erosion pits
        if (h < 0.55) {
          h = 0.55;
        }
      }

      h = clamp(h, -14.0, 280.0);
      heightMap[idx] = h;

      if (h < WATER_LEVEL) {
        waterDepthMap[idx] = WATER_LEVEL - h;
        submergedCount++;
      } else {
        waterDepthMap[idx] = 0.0;
      }

      // River downstream flow vector
      const fIdx = idx * 2;
      if (uRiver <= 1.35) {
        const riverFlowMask = 1.0 - smoothstep(0.85, 1.35, uRiver);
        const lakeDamp = dLake < 1.0 ? smoothstep(0.35, 1.0, dLake) : 1.0;
        const mag = riverFlowMask * lakeDamp;
        riverFlowMap[fIdx] = riverTxArr[idx] * mag;
        riverFlowMap[fIdx + 1] = riverTzArr[idx] * mag;
      } else {
        riverFlowMap[fIdx] = 0.0;
        riverFlowMap[fIdx + 1] = 0.0;
      }
    }
  }

  // Compute slopeMap and moistureMap
  const twoCell = 2.0 * CELL;
  for (let iz = 0; iz < GRID; iz++) {
    const izPrev = Math.max(0, iz - 1);
    const izNext = Math.min(GRID - 1, iz + 1);
    const wz = -HALF + iz * CELL;
    const rowOffset = iz * GRID;

    for (let ix = 0; ix < GRID; ix++) {
      const ixPrev = Math.max(0, ix - 1);
      const ixNext = Math.min(GRID - 1, ix + 1);
      const wx = -HALF + ix * CELL;
      const idx = rowOffset + ix;

      const hL = heightMap[rowOffset + ixPrev];
      const hR = heightMap[rowOffset + ixNext];
      const hD = heightMap[izPrev * GRID + ix];
      const hU = heightMap[izNext * GRID + ix];

      const dhdx = (hR - hL) / twoCell;
      const dhdz = (hU - hD) / twoCell;
      const gradMag = Math.hypot(dhdx, dhdz);
      const slope = Number.isFinite(gradMag) ? gradMag / Math.sqrt(1.0 + gradMag * gradMag) : 0.0;
      slopeMap[idx] = clamp(slope, 0.0, 1.0);

      const distToRiverEdge = Math.max(0.0, riverDistArr[idx] - riverHalfWidthArr[idx]);
      const distToLakeEdge = Math.max(0.0, (lakeNormArr[idx] - 1.0) * 115.0);
      const distToWater = Math.min(distToRiverEdge, distToLakeEdge);
      const waterProximity = Math.exp(-distToWater / 72.0);
      const elevDryness = 1.0 - smoothstep(14.0, 105.0, heightMap[idx]);
      const mNoise =
        0.5 + 0.5 * iqFbmd(wx * 0.0032, wz * 0.0032, 3, 2.0, 0.5, moistureTable, scratch);

      const moisture = clamp(
        0.18 + waterProximity * 0.55 + elevDryness * 0.14 + mNoise * 0.22 - slope * 0.28,
        0.0,
        1.0
      );
      moistureMap[idx] = moisture;
    }
  }

  // Final finite sweep across all 5 output buffers
  for (let i = 0; i < count; i++) {
    if (!Number.isFinite(heightMap[i])) heightMap[i] = 2.0;
    if (!Number.isFinite(slopeMap[i])) slopeMap[i] = 0.0;
    if (!Number.isFinite(moistureMap[i])) moistureMap[i] = 0.35;
    if (!Number.isFinite(waterDepthMap[i])) waterDepthMap[i] = 0.0;
  }
  for (let i = 0; i < count * 2; i++) {
    if (!Number.isFinite(riverFlowMap[i])) riverFlowMap[i] = 0.0;
  }

  const waterCoverageRatio = submergedCount / count;
  const spawnPoint = selectScenicSpawnPoint(
    heightMap,
    slopeMap,
    waterDepthMap,
    riverPath,
    deepWaterZone
  );

  onProgress?.(1.0, 'Vale pronto');

  return {
    seed,
    gridSize: GRID,
    worldSize: WORLD,
    waterLevel: WATER_LEVEL,
    heightMap,
    slopeMap,
    moistureMap,
    waterDepthMap,
    riverFlowMap,
    riverPath,
    deepWaterZone,
    spawnPoint,
    waterCoverageRatio
  };
}
