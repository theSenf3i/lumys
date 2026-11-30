import {
  PLAYER_EYE_HEIGHT,
  TERRAIN_GRID_SIZE,
  WALKABLE_WATER_MAX_DEPTH,
  WATER_LEVEL,
  WORLD_SIZE
} from './WorldConstants.ts';

export {
  PLAYER_EYE_HEIGHT,
  TERRAIN_GRID_SIZE,
  WALKABLE_WATER_MAX_DEPTH,
  WATER_LEVEL,
  WORLD_SIZE
};

export interface RiverPathNode {
  x: number;
  z: number;
  width: number;
  depth: number;
}

export interface DeepWaterZone {
  centerX: number;
  centerZ: number;
  radiusX: number;
  radiusZ: number;
  minDepth: number;
}

export interface TerrainSpawnPoint {
  x: number;
  y: number;
  z: number;
  lookAtX: number;
  lookAtY: number;
  lookAtZ: number;
}

export interface TerrainMapsTransfer {
  seed: string;
  gridSize: number;
  worldSize: number;
  waterLevel: number;
  heightMap: Float32Array;
  slopeMap: Float32Array;
  moistureMap: Float32Array;
  waterDepthMap: Float32Array;
  riverFlowMap: Float32Array;
  riverPath: RiverPathNode[];
  deepWaterZone: DeepWaterZone;
  spawnPoint: TerrainSpawnPoint;
  waterCoverageRatio: number;
}

export type TerrainWorkerRequest = {
  type: 'generate';
  requestId: number;
  seed: string;
};

export type TerrainWorkerResponse =
  | {
      type: 'progress';
      requestId: number;
      progress: number;
      stage: string;
    }
  | {
      type: 'complete';
      requestId: number;
      data: TerrainMapsTransfer;
    }
  | {
      type: 'error';
      requestId: number;
      message: string;
    };

export interface NearestWaterResult {
  x: number;
  z: number;
  distance: number;
  depth: number;
}

export interface RiverFlowSample {
  x: number;
  z: number;
}

const EDT_GRID_SIZE = 128;
const EDT_INF = 30000;

export class TerrainData {
  public readonly seed: string;
  public readonly gridSize: number;
  public readonly worldSize: number;
  public readonly halfWorldSize: number;
  public readonly waterLevel: number;
  public readonly riverPath: readonly RiverPathNode[];
  public readonly deepWaterZone: DeepWaterZone;
  public readonly spawnPoint: TerrainSpawnPoint;
  public readonly waterCoverageRatio: number;

  private heightMap: Float32Array | null;
  private slopeMap: Float32Array | null;
  private moistureMap: Float32Array | null;
  private waterDepthMap: Float32Array | null;
  private riverFlowMap: Float32Array | null;
  private nearestWetCellIndex: Int32Array | null;
  private disposed = false;

  constructor(maps: TerrainMapsTransfer) {
    this.seed = maps.seed;
    this.gridSize = maps.gridSize;
    this.worldSize = maps.worldSize;
    this.halfWorldSize = maps.worldSize * 0.5;
    this.waterLevel = maps.waterLevel;
    this.riverPath = maps.riverPath;
    this.deepWaterZone = maps.deepWaterZone;
    this.spawnPoint = maps.spawnPoint;
    this.waterCoverageRatio = maps.waterCoverageRatio;

    this.heightMap = maps.heightMap;
    this.slopeMap = maps.slopeMap;
    this.moistureMap = maps.moistureMap;
    this.waterDepthMap = maps.waterDepthMap;
    this.riverFlowMap = maps.riverFlowMap;
    this.nearestWetCellIndex = this.buildWaterDistanceLookup();
  }

  public isDisposed(): boolean {
    return this.disposed;
  }

  public getHeightMap(): Float32Array | null {
    return this.heightMap;
  }

  public getSlopeMap(): Float32Array | null {
    return this.slopeMap;
  }

  public getMoistureMap(): Float32Array | null {
    return this.moistureMap;
  }

  public getWaterDepthMap(): Float32Array | null {
    return this.waterDepthMap;
  }

  public getRiverFlowMap(): Float32Array | null {
    return this.riverFlowMap;
  }

  public sampleHeight(x: number, z: number): number {
    return this.sampleBilinear(this.heightMap, x, z, 0.0);
  }

  public sampleSlope(x: number, z: number): number {
    return this.sampleBilinear(this.slopeMap, x, z, 0.0);
  }

  public sampleMoisture(x: number, z: number): number {
    return this.sampleBilinear(this.moistureMap, x, z, 0.0);
  }

  public sampleWaterDepth(x: number, z: number): number {
    return this.sampleBilinear(this.waterDepthMap, x, z, 0.0);
  }

  public sampleRiverFlow(
    x: number,
    z: number,
    out: RiverFlowSample = { x: 0, z: 0 }
  ): RiverFlowSample {
    const map = this.riverFlowMap;
    if (this.disposed || !map || !Number.isFinite(x) || !Number.isFinite(z)) {
      out.x = 0;
      out.z = 0;
      return out;
    }

    const maxIdx = this.gridSize - 1;
    const gx = Math.max(0, Math.min(maxIdx, ((x + this.halfWorldSize) / this.worldSize) * maxIdx));
    const gz = Math.max(0, Math.min(maxIdx, ((z + this.halfWorldSize) / this.worldSize) * maxIdx));
    const x0 = Math.min(Math.floor(gx), maxIdx - 1);
    const z0 = Math.min(Math.floor(gz), maxIdx - 1);
    const tx = gx - x0;
    const tz = gz - z0;

    const row0 = z0 * this.gridSize;
    const row1 = row0 + this.gridSize;
    const i00 = (row0 + x0) * 2;
    const i10 = (row0 + x0 + 1) * 2;
    const i01 = (row1 + x0) * 2;
    const i11 = (row1 + x0 + 1) * 2;

    const fx0 = map[i00] + (map[i10] - map[i00]) * tx;
    const fx1 = map[i01] + (map[i11] - map[i01]) * tx;
    const fz0 = map[i00 + 1] + (map[i10 + 1] - map[i00 + 1]) * tx;
    const fz1 = map[i01 + 1] + (map[i11 + 1] - map[i01 + 1]) * tx;

    const rx = fx0 + (fx1 - fx0) * tz;
    const rz = fz0 + (fz1 - fz0) * tz;
    out.x = Number.isFinite(rx) ? rx : 0;
    out.z = Number.isFinite(rz) ? rz : 0;
    return out;
  }

  public isWalkableWater(x: number, z: number): boolean {
    const depth = this.sampleWaterDepth(x, z);
    return depth > 0.0 && depth <= WALKABLE_WATER_MAX_DEPTH;
  }

  public findNearestWater(x: number, z: number): NearestWaterResult {
    if (
      this.disposed ||
      !this.waterDepthMap ||
      !this.nearestWetCellIndex ||
      !Number.isFinite(x) ||
      !Number.isFinite(z)
    ) {
      return { x: 0, z: 0, distance: 0, depth: 0 };
    }

    const clampedX = Math.max(-this.halfWorldSize, Math.min(this.halfWorldSize, x));
    const clampedZ = Math.max(-this.halfWorldSize, Math.min(this.halfWorldSize, z));
    const currentDepth = this.sampleWaterDepth(clampedX, clampedZ);
    if (currentDepth > 0.0) {
      return { x: clampedX, z: clampedZ, distance: 0, depth: currentDepth };
    }

    const exCenter = Math.max(
      0,
      Math.min(
        EDT_GRID_SIZE - 1,
        Math.floor(((clampedX + this.halfWorldSize) / this.worldSize) * EDT_GRID_SIZE)
      )
    );
    const ezCenter = Math.max(
      0,
      Math.min(
        EDT_GRID_SIZE - 1,
        Math.floor(((clampedZ + this.halfWorldSize) / this.worldSize) * EDT_GRID_SIZE)
      )
    );

    const cellStep = this.worldSize / (this.gridSize - 1);
    let bestWx = 0;
    let bestWz = 0;
    let bestDistSq = Number.POSITIVE_INFINITY;

    for (let dz = -1; dz <= 1; dz++) {
      const ez = ezCenter + dz;
      if (ez < 0 || ez >= EDT_GRID_SIZE) continue;
      for (let dx = -1; dx <= 1; dx++) {
        const ex = exCenter + dx;
        if (ex < 0 || ex >= EDT_GRID_SIZE) continue;
        const wetIdx = this.nearestWetCellIndex[ez * EDT_GRID_SIZE + ex];
        if (wetIdx < 0) continue;
        const ix = wetIdx % this.gridSize;
        const iz = Math.floor(wetIdx / this.gridSize);
        const wx = -this.halfWorldSize + ix * cellStep;
        const wz = -this.halfWorldSize + iz * cellStep;
        const dSq = (wx - clampedX) * (wx - clampedX) + (wz - clampedZ) * (wz - clampedZ);
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestWx = wx;
          bestWz = wz;
        }
      }
    }

    if (!Number.isFinite(bestDistSq)) {
      return { x: 0, z: 0, distance: this.worldSize, depth: 0 };
    }

    // Refine shoreline crossing between dry query point and nearest submerged texel
    let lo = 0.0;
    let hi = 1.0;
    for (let iter = 0; iter < 6; iter++) {
      const mid = (lo + hi) * 0.5;
      const mx = clampedX + (bestWx - clampedX) * mid;
      const mz = clampedZ + (bestWz - clampedZ) * mid;
      if (this.sampleWaterDepth(mx, mz) > 0.0) {
        hi = mid;
      } else {
        lo = mid;
      }
    }

    const shoreX = clampedX + (bestWx - clampedX) * hi;
    const shoreZ = clampedZ + (bestWz - clampedZ) * hi;
    const shoreDepth = this.sampleWaterDepth(shoreX, shoreZ);
    const distance = Math.hypot(shoreX - clampedX, shoreZ - clampedZ);

    return {
      x: shoreX,
      z: shoreZ,
      distance: Number.isFinite(distance) ? distance : 0,
      depth: Number.isFinite(shoreDepth) ? shoreDepth : 0
    };
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.heightMap = null;
    this.slopeMap = null;
    this.moistureMap = null;
    this.waterDepthMap = null;
    this.riverFlowMap = null;
    this.nearestWetCellIndex = null;
  }

  private sampleBilinear(
    map: Float32Array | null,
    x: number,
    z: number,
    fallback: number
  ): number {
    if (this.disposed || !map || !Number.isFinite(x) || !Number.isFinite(z)) {
      return fallback;
    }

    const maxIdx = this.gridSize - 1;
    const gx = Math.max(0, Math.min(maxIdx, ((x + this.halfWorldSize) / this.worldSize) * maxIdx));
    const gz = Math.max(0, Math.min(maxIdx, ((z + this.halfWorldSize) / this.worldSize) * maxIdx));
    const x0 = Math.min(Math.floor(gx), maxIdx - 1);
    const z0 = Math.min(Math.floor(gz), maxIdx - 1);
    const tx = gx - x0;
    const tz = gz - z0;

    const row0 = z0 * this.gridSize;
    const row1 = row0 + this.gridSize;
    const v00 = map[row0 + x0];
    const v10 = map[row0 + x0 + 1];
    const v01 = map[row1 + x0];
    const v11 = map[row1 + x0 + 1];

    const a = v00 + (v10 - v00) * tx;
    const b = v01 + (v11 - v01) * tx;
    const result = a + (b - a) * tz;
    return Number.isFinite(result) ? result : fallback;
  }

  private buildWaterDistanceLookup(): Int32Array {
    const waterDepth = this.waterDepthMap;
    const edtCount = EDT_GRID_SIZE * EDT_GRID_SIZE;
    const dxArr = new Int16Array(edtCount);
    const dyArr = new Int16Array(edtCount);
    const distSqArr = new Int32Array(edtCount);
    const seedTexelIdx = new Int32Array(edtCount);

    dxArr.fill(EDT_INF);
    dyArr.fill(EDT_INF);
    distSqArr.fill(EDT_INF * EDT_INF);
    seedTexelIdx.fill(-1);

    if (!waterDepth) {
      return seedTexelIdx;
    }

    const grid = this.gridSize;
    const block = Math.max(1, Math.floor(grid / EDT_GRID_SIZE));

    for (let ez = 0; ez < EDT_GRID_SIZE; ez++) {
      const zStart = ez * block;
      const zEnd = ez === EDT_GRID_SIZE - 1 ? grid : zStart + block;
      const zCenter = (zStart + zEnd - 1) * 0.5;
      for (let ex = 0; ex < EDT_GRID_SIZE; ex++) {
        const xStart = ex * block;
        const xEnd = ex === EDT_GRID_SIZE - 1 ? grid : xStart + block;
        const xCenter = (xStart + xEnd - 1) * 0.5;

        let bestIdx = -1;
        let bestLocalDistSq = Number.POSITIVE_INFINITY;
        for (let iz = zStart; iz < zEnd; iz++) {
          const row = iz * grid;
          for (let ix = xStart; ix < xEnd; ix++) {
            const idx = row + ix;
            if (waterDepth[idx] > 0.0) {
              const dSq = (ix - xCenter) * (ix - xCenter) + (iz - zCenter) * (iz - zCenter);
              if (dSq < bestLocalDistSq) {
                bestLocalDistSq = dSq;
                bestIdx = idx;
              }
            }
          }
        }

        if (bestIdx >= 0) {
          const eIdx = ez * EDT_GRID_SIZE + ex;
          dxArr[eIdx] = 0;
          dyArr[eIdx] = 0;
          distSqArr[eIdx] = 0;
          seedTexelIdx[eIdx] = bestIdx;
        }
      }
    }

    const compareAndRelax = (
      currIdx: number,
      nbrX: number,
      nbrY: number,
      stepX: number,
      stepY: number
    ): void => {
      if (nbrX < 0 || nbrX >= EDT_GRID_SIZE || nbrY < 0 || nbrY >= EDT_GRID_SIZE) {
        return;
      }
      const nbrIdx = nbrY * EDT_GRID_SIZE + nbrX;
      const nbrSeed = seedTexelIdx[nbrIdx];
      if (nbrSeed < 0) return;

      const candDx = dxArr[nbrIdx] + stepX;
      const candDy = dyArr[nbrIdx] + stepY;
      const candDistSq = candDx * candDx + candDy * candDy;
      if (candDistSq < distSqArr[currIdx]) {
        dxArr[currIdx] = candDx;
        dyArr[currIdx] = candDy;
        distSqArr[currIdx] = candDistSq;
        seedTexelIdx[currIdx] = nbrSeed;
      }
    };

    // Pass 1: top-left to bottom-right
    for (let ez = 0; ez < EDT_GRID_SIZE; ez++) {
      for (let ex = 0; ex < EDT_GRID_SIZE; ex++) {
        const currIdx = ez * EDT_GRID_SIZE + ex;
        compareAndRelax(currIdx, ex - 1, ez, 1, 0);
        compareAndRelax(currIdx, ex, ez - 1, 0, 1);
        compareAndRelax(currIdx, ex - 1, ez - 1, 1, 1);
        compareAndRelax(currIdx, ex + 1, ez - 1, -1, 1);
      }
    }

    // Pass 2: bottom-right to top-left
    for (let ez = EDT_GRID_SIZE - 1; ez >= 0; ez--) {
      for (let ex = EDT_GRID_SIZE - 1; ex >= 0; ex--) {
        const currIdx = ez * EDT_GRID_SIZE + ex;
        compareAndRelax(currIdx, ex + 1, ez, -1, 0);
        compareAndRelax(currIdx, ex, ez + 1, 0, -1);
        compareAndRelax(currIdx, ex + 1, ez + 1, -1, -1);
        compareAndRelax(currIdx, ex - 1, ez + 1, 1, -1);
      }
    }

    return seedTexelIdx;
  }
}
