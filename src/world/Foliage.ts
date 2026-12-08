import * as THREE from 'three';
import grassVertGlsl from '../shaders/grass.vert.glsl';
import grassFragGlsl from '../shaders/grass.frag.glsl';
import foliageVertGlsl from '../shaders/foliage.vert.glsl';
import foliageFragGlsl from '../shaders/foliage.frag.glsl';
import type { QualityPresetConfig } from '../core/QualityPresets';
import type { SeedRNG } from '../core/SeedRNG';
import type { SharedUniformsContext, SharedUniformsMap } from '../core/SharedUniforms';
import type { TerrainData } from '../core/TerrainData';
import { WORLD_SIZE } from '../core/WorldConstants';
import {
  applySpatialChunkDensity,
  buildSpatialInstancedChunks,
  updateSpatialChunkVisibility,
  type SpatialChunkEntry
} from './SpatialChunking';
import type { WorldTreeAnchor } from './WorldTree';

export interface TreeVariantProfile {
  readonly treeHeight: number;
  readonly baseRadius: number;
  readonly leanX: number;
  readonly leanZ: number;
  readonly twistSign: number;
  readonly trunkSpanRatio: number;
}

export interface TreeAnchor {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly trunkRadius: number;
  readonly height: number;
  readonly leanX: number;
  readonly leanZ: number;
  readonly variant: number;
  readonly matrix: THREE.Matrix4;
  readonly trunkProfile: TreeVariantProfile;
}

export interface BoulderAnchor {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly radius: number;
}

interface GrassUniforms extends SharedUniformsMap {
  uGrassFadeStart: THREE.IUniform<number>;
  uGrassFadeEnd: THREE.IUniform<number>;
}

interface FoliageUniforms extends SharedUniformsMap {
  uSurfaceKind: THREE.IUniform<number>;
  uArchetype: THREE.IUniform<number>;
  uFoliageFadeStart: THREE.IUniform<number>;
  uFoliageFadeEnd: THREE.IUniform<number>;
}

interface GrassChunkSlot {
  readonly mesh: THREE.InstancedMesh;
  readonly metaAttr: THREE.InstancedBufferAttribute;
  readonly metaArray: Float32Array;
  chunkKey: string | null;
  cx: number;
  cz: number;
  centerX: number;
  centerZ: number;
  fullCount: number;
}

const GRASS_CHUNK_SIZE = 64.0;
const GRASS_GRID_COUNT = Math.floor(WORLD_SIZE / GRASS_CHUNK_SIZE); // 32
const HALF_WORLD = WORLD_SIZE * 0.5;
const POOL_SIZE = 42;
const MAX_GRASS_INSTANCES_PER_CHUNK = 22000;
const MAX_GRASS_ATTEMPTS_PER_CHUNK = 28000;
const CHUNKS_PER_FRAME_BUDGET = 4;
const TREE_BOULDER_CHUNK_GRID = 6;
const FERN_CHUNK_GRID = 8;
const SHRUB_CHUNK_GRID = 8;

const TREE_VARIANT_COUNT = 4;
const FERN_VARIANT_COUNT = 3;
const SHRUB_VARIANT_COUNT = 2;
const BOULDER_VARIANT_COUNT = 3;
const _tmpWorldSphere = new THREE.Sphere();

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function deterministicHash3(x: number, y: number, z: number, seed: number): number {
  const n = Math.sin(x * 12.9898 + y * 78.233 + z * 37.719 + seed * 19.13) * 43758.5453;
  return n - Math.floor(n);
}

function deterministicNoise3D(x: number, y: number, z: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fy = y - iy;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const uz = fz * fz * (3 - 2 * fz);

  const n000 = deterministicHash3(ix, iy, iz, seed);
  const n100 = deterministicHash3(ix + 1, iy, iz, seed);
  const n010 = deterministicHash3(ix, iy + 1, iz, seed);
  const n110 = deterministicHash3(ix + 1, iy + 1, iz, seed);
  const n001 = deterministicHash3(ix, iy, iz + 1, seed);
  const n101 = deterministicHash3(ix + 1, iy, iz + 1, seed);
  const n011 = deterministicHash3(ix, iy + 1, iz + 1, seed);
  const n111 = deterministicHash3(ix + 1, iy + 1, iz + 1, seed);

  const nx00 = n000 + (n100 - n000) * ux;
  const nx10 = n010 + (n110 - n010) * ux;
  const nx01 = n001 + (n101 - n001) * ux;
  const nx11 = n011 + (n111 - n011) * ux;
  const nxy0 = nx00 + (nx10 - nx00) * uy;
  const nxy1 = nx01 + (nx11 - nx01) * uy;
  return nxy0 + (nxy1 - nxy0) * uz;
}

function buildBladeGeometry(): THREE.BufferGeometry {
  const positions = new Float32Array([
    // Blade A: Primary center sweeping blade (7 verts, 3 segments)
    -0.092, 0.0,   0.0,
     0.092, 0.0,   0.0,
    -0.072, 0.34, -0.012,
     0.072, 0.34, -0.012,
    -0.044, 0.68, -0.038,
     0.044, 0.68, -0.038,
     0.0,   1.0,  -0.085,
    // Blade B: Secondary angled companion (~+60 deg yaw)
     0.0725, 0.0,  0.135,
     0.1475, 0.0,  0.005,
     0.134,  0.42, 0.145,
     0.186,  0.42, 0.055,
     0.210,  0.84, 0.130,
    // Blade C: Tertiary angled companion (~-58 deg yaw)
    -0.143,  0.0, -0.001,
    -0.067,  0.0,  0.121,
    -0.175,  0.36, 0.047,
    -0.125,  0.36, 0.129,
    -0.195,  0.72, 0.115
  ]);

  const normals = new Float32Array([
     0.0,   0.26, 0.966,
     0.0,   0.26, 0.966,
     0.0,   0.34, 0.940,
     0.0,   0.34, 0.940,
     0.0,   0.43, 0.903,
     0.0,   0.43, 0.903,
     0.0,   0.54, 0.842,
     0.830, 0.28, 0.480,
     0.830, 0.28, 0.480,
     0.790, 0.38, 0.476,
     0.790, 0.38, 0.476,
     0.735, 0.50, 0.458,
    -0.810, 0.28, 0.515,
    -0.810, 0.28, 0.515,
    -0.770, 0.38, 0.512,
    -0.770, 0.38, 0.512,
    -0.715, 0.50, 0.489
  ]);

  const uvs = new Float32Array([
    0.0,  0.0,  1.0,  0.0,  0.1,  0.34, 0.9,  0.34, 0.25, 0.68, 0.75, 0.68, 0.5,  1.0,
    0.0,  0.0,  1.0,  0.0,  0.18, 0.42, 0.82, 0.42, 0.5,  0.84,
    0.0,  0.0,  1.0,  0.0,  0.18, 0.36, 0.82, 0.36, 0.5,  0.72
  ]);

  const indices = [
    0, 1, 2,  1, 3, 2,  2, 3, 4,  3, 5, 4,  4, 5, 6,
    7, 8, 9,  8, 10, 9, 9, 10, 11,
    12, 13, 14, 13, 15, 14, 14, 15, 16
  ];

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  return geom;
}

export function sampleTreeTrunkSpine(
  profile: TreeVariantProfile,
  t: number
): {
  x: number;
  y: number;
  z: number;
  radius: number;
  twist: number;
  ao: number;
  wind: number;
  fluteAmp: number;
} {
  const flare = Math.exp(-t * 5.2) * 0.72;
  let radius = profile.baseRadius * (1.0 - t * 0.72 + flare);
  let y = t * profile.treeHeight * profile.trunkSpanRatio;
  if (t > 0.65) {
    const tipT = clamp((t - 0.65) / 0.35, 0, 1);
    radius *= 1.0 - 0.80 * tipT * tipT;
    y = profile.treeHeight * (t * profile.trunkSpanRatio - 0.05 * tipT * tipT);
  }
  const twist = t * 2.4 * profile.twistSign;
  const bend = Math.sin(t * Math.PI) * 0.42;
  return {
    x: profile.leanX * t * t + Math.cos(twist) * bend * 0.35,
    y,
    z: profile.leanZ * t * t + Math.sin(twist) * bend * 0.35,
    radius,
    twist,
    ao: 0.58 + 0.40 * clamp(t * 1.25, 0, 1),
    wind: t * t * 0.12,
    fluteAmp: Math.exp(-t * 4.5) * 0.28
  };
}

export function sampleTreeTrunkSurface(
  profile: TreeVariantProfile,
  t: number,
  azimuth: number,
  embedFactor = 0.86
): { localPos: THREE.Vector3; localOutward: THREE.Vector3 } {
  const sp = sampleTreeTrunkSpine(profile, t);
  const flute = 1.0 + sp.fluteAmp * Math.cos(azimuth * 5.0 + sp.twist);
  const rad = sp.radius * flute * embedFactor;
  const nx = Math.cos(azimuth);
  const nz = Math.sin(azimuth);
  return {
    localPos: new THREE.Vector3(sp.x + nx * rad, sp.y, sp.z + nz * rad),
    localOutward: new THREE.Vector3(nx, 0.0, nz)
  };
}

function appendTubeSegment(
  positions: number[],
  normals: number[],
  indices: number[],
  clusterCenters: number[],
  windWeights: number[],
  aos: number[],
  edgeMasks: number[],
  seamPairs: Array<[number, number]>,
  rings: number,
  radialSegs: number,
  sampleSpine: (t: number) => {
    x: number;
    y: number;
    z: number;
    radius: number;
    twist: number;
    ao: number;
    wind: number;
    fluteAmp: number;
  }
): void {
  const baseVertex = positions.length / 3;
  const ringVerts = radialSegs + 1;

  for (let r = 0; r <= rings; r++) {
    const t = r / rings;
    const sp = sampleSpine(t);
    seamPairs.push([baseVertex + r * ringVerts, baseVertex + r * ringVerts + radialSegs]);
    for (let s = 0; s <= radialSegs; s++) {
      const a = (s / radialSegs) * Math.PI * 2.0;
      const flute = 1.0 + sp.fluteAmp * Math.cos(a * 5.0 + sp.twist);
      const rad = sp.radius * flute;
      const nx = Math.cos(a);
      const nz = Math.sin(a);
      positions.push(sp.x + nx * rad, sp.y, sp.z + nz * rad);
      normals.push(nx, 0.15, nz);
      clusterCenters.push(0, 0, 0);
      windWeights.push(sp.wind);
      aos.push(sp.ao);
      edgeMasks.push(0);
    }
  }

  for (let r = 0; r < rings; r++) {
    for (let s = 0; s < radialSegs; s++) {
      const i0 = baseVertex + r * ringVerts + s;
      const i1 = i0 + 1;
      const i2 = i0 + ringVerts;
      const i3 = i2 + 1;
      indices.push(i0, i2, i1);
      indices.push(i1, i2, i3);
    }
  }
}

function weldTubeSeamNormals(geom: THREE.BufferGeometry, seamPairs: Array<[number, number]>): void {
  const normAttr = geom.getAttribute('normal');
  for (let i = 0; i < seamPairs.length; i++) {
    const [a, b] = seamPairs[i];
    const nx = normAttr.getX(a) + normAttr.getX(b);
    const ny = normAttr.getY(a) + normAttr.getY(b);
    const nz = normAttr.getZ(a) + normAttr.getZ(b);
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-6) {
      const ux = nx / len;
      const uy = ny / len;
      const uz = nz / len;
      normAttr.setXYZ(a, ux, uy, uz);
      normAttr.setXYZ(b, ux, uy, uz);
    }
  }
  normAttr.needsUpdate = true;
}

function computeWeldedSmoothNormals(
  posArray: ArrayLike<number>,
  startVert: number,
  vertCount: number,
  normOut: Float32Array | number[],
  normStartIdx: number
): void {
  const accum = new Map<string, [number, number, number]>();
  const vertKeys = new Array<string>(vertCount);

  for (let i = 0; i < vertCount; i++) {
    const pIdx = (startVert + i) * 3;
    const x = posArray[pIdx];
    const y = posArray[pIdx + 1];
    const z = posArray[pIdx + 2];
    const key = `${Math.round(x * 1000)}:${Math.round(y * 1000)}:${Math.round(z * 1000)}`;
    vertKeys[i] = key;
    if (!accum.has(key)) {
      accum.set(key, [0, 0, 0]);
    }
  }

  for (let i = 0; i + 2 < vertCount; i += 3) {
    const p0 = (startVert + i) * 3;
    const p1 = (startVert + i + 1) * 3;
    const p2 = (startVert + i + 2) * 3;

    const e1x = posArray[p1] - posArray[p0];
    const e1y = posArray[p1 + 1] - posArray[p0 + 1];
    const e1z = posArray[p1 + 2] - posArray[p0 + 2];

    const e2x = posArray[p2] - posArray[p0];
    const e2y = posArray[p2 + 1] - posArray[p0 + 1];
    const e2z = posArray[p2 + 2] - posArray[p0 + 2];

    const fx = e1y * e2z - e1z * e2y;
    const fy = e1z * e2x - e1x * e2z;
    const fz = e1x * e2y - e1y * e2x;

    for (let k = 0; k < 3; k++) {
      const bucket = accum.get(vertKeys[i + k]);
      if (bucket) {
        bucket[0] += fx;
        bucket[1] += fy;
        bucket[2] += fz;
      }
    }
  }

  for (let i = 0; i < vertCount; i++) {
    const bucket = accum.get(vertKeys[i])!;
    const len = Math.hypot(bucket[0], bucket[1], bucket[2]);
    const nx = len > 1e-6 ? bucket[0] / len : 0.0;
    const ny = len > 1e-6 ? bucket[1] / len : 1.0;
    const nz = len > 1e-6 ? bucket[2] / len : 0.0;
    const outIdx = normStartIdx + i * 3;
    normOut[outIdx] = nx;
    normOut[outIdx + 1] = ny;
    normOut[outIdx + 2] = nz;
  }
}

interface CanopyBlobAnchor {
  x: number;
  y: number;
  z: number;
  rx: number;
  ry: number;
  rz: number;
  isTuft: boolean;
  edgeVal?: number;
}

function appendCanopyBlobs(
  anchors: readonly CanopyBlobAnchor[],
  seedBase: number,
  treeHeight: number,
  canopyPos: number[],
  canopyNorm: number[],
  canopyClusters: number[],
  canopyWind: number[],
  canopyAO: number[],
  canopyEdge: number[],
  detailPrimary: THREE.BufferGeometry,
  detailTuft: THREE.BufferGeometry
): void {
  for (let c = 0; c < anchors.length; c++) {
    const cl = anchors[c];
    const srcGeom = cl.isTuft ? detailTuft : detailPrimary;
    const icoPosAttr = srcGeom.getAttribute('position');
    const seed = seedBase + c * 5.7;
    const clusterStartVert = canopyPos.length / 3;

    for (let i = 0; i < icoPosAttr.count; i++) {
      const vx = icoPosAttr.getX(i);
      const vy = icoPosAttr.getY(i);
      const vz = icoPosAttr.getZ(i);
      const nCoarse = deterministicNoise3D(vx * 2.1 + c, vy * 2.1, vz * 2.1, seed);
      const nFine = deterministicNoise3D(vx * 4.2 - c, vy * 4.2, vz * 4.2, seed + 9.3);
      const disp = 0.78 + 0.34 * nCoarse + 0.12 * nFine;
      const px = cl.x + vx * cl.rx * disp;
      const py = cl.y + vy * cl.ry * disp;
      const pz = cl.z + vz * cl.rz * disp;

      canopyPos.push(px, py, pz);
      canopyNorm.push(vx, vy, vz);
      canopyClusters.push(cl.x, cl.y, cl.z);

      const heightRatio = clamp((py - treeHeight * 0.38) / Math.max(1.0, treeHeight * 0.62), 0, 1);
      canopyWind.push(0.24 + 0.54 * heightRatio);
      const vertAO = clamp(0.48 + 0.32 * (vy * 0.5 + 0.5) + 0.20 * heightRatio, 0.44, 1.0);
      canopyAO.push(vertAO);
      canopyEdge.push(cl.edgeVal !== undefined ? cl.edgeVal : clamp((disp - 0.78) / 0.46, 0, 1));
    }

    computeWeldedSmoothNormals(canopyPos, clusterStartVert, icoPosAttr.count, canopyNorm, clusterStartVert * 3);
  }
}

function buildTreeGeometries(
  archetype: number,
  rng: SeedRNG
): {
  trunkGeom: THREE.BufferGeometry;
  canopyGeom: THREE.BufferGeometry;
  baseRadius: number;
  height: number;
  trunkProfile: TreeVariantProfile;
} {
  const trunkPos: number[] = [];
  const trunkNorm: number[] = [];
  const trunkIdx: number[] = [];
  const trunkClusters: number[] = [];
  const trunkWind: number[] = [];
  const trunkAO: number[] = [];
  const trunkEdge: number[] = [];
  const seamPairs: Array<[number, number]> = [];

  // Archetype dimensions:
  // 0: Broad Hearthwood Oak | 1: Graceful Weeping Willow | 2: Tall Alpine Spire | 3: Blossom Grove
  const treeHeight =
    archetype === 0 ? 12.0 : archetype === 1 ? 10.8 : archetype === 2 ? 19.2 : 10.6;
  const baseRadius =
    archetype === 0 ? 0.64 : archetype === 1 ? 0.54 : archetype === 2 ? 0.52 : 0.46;
  const trunkSpanRatio =
    archetype === 2 ? 0.90 : archetype === 1 ? 0.68 : 0.76;
  const leanX =
    archetype === 1 ? rng.range(-1.45, 1.45) : archetype === 2 ? rng.range(-0.35, 0.35) : rng.range(-0.9, 0.9);
  const leanZ =
    archetype === 1 ? rng.range(-1.45, 1.45) : archetype === 2 ? rng.range(-0.35, 0.35) : rng.range(-0.9, 0.9);
  const twistSign = archetype % 2 === 0 ? 1.0 : -1.0;

  const trunkProfile: TreeVariantProfile = {
    treeHeight,
    baseRadius,
    leanX,
    leanZ,
    twistSign,
    trunkSpanRatio
  };

  appendTubeSegment(
    trunkPos,
    trunkNorm,
    trunkIdx,
    trunkClusters,
    trunkWind,
    trunkAO,
    trunkEdge,
    seamPairs,
    14,
    15,
    (t) => sampleTreeTrunkSpine(trunkProfile, t)
  );

  const branchTips: Array<{ x: number; y: number; z: number; angle: number }> = [];
  if (archetype !== 2) {
    const limbCount = archetype === 0 ? 4 : archetype === 1 ? 4 : 3;
    for (let b = 0; b < limbCount; b++) {
      const startT = 0.54 + (b / limbCount) * 0.24;
      const baseAngle = (b / limbCount) * Math.PI * 2.0 + archetype * 0.7 + rng.range(-0.22, 0.22);
      const limbLen =
        archetype === 1 ? rng.range(3.0, 4.1) : archetype === 3 ? rng.range(2.4, 3.2) : rng.range(2.2, 3.2);
      const spStart = sampleTreeTrunkSpine(trunkProfile, startT);
      const dirX = Math.cos(baseAngle);
      const dirZ = Math.sin(baseAngle);
      const limbLift = archetype === 1 ? 1.45 : 2.15;

      appendTubeSegment(
        trunkPos,
        trunkNorm,
        trunkIdx,
        trunkClusters,
        trunkWind,
        trunkAO,
        trunkEdge,
        seamPairs,
        7,
        8,
        (t) => ({
          x: spStart.x + dirX * limbLen * t,
          y: spStart.y + Math.sin(t * Math.PI * (archetype === 1 ? 0.72 : 0.85)) * limbLift + t * 0.85,
          z: spStart.z + dirZ * limbLen * t,
          radius: baseRadius * 0.34 * (1.0 - t * 0.66),
          twist: t * 1.1,
          ao: 0.72 + 0.24 * t,
          wind: 0.08 + t * 0.18,
          fluteAmp: 0.05
        })
      );

      branchTips.push({
        x: spStart.x + dirX * limbLen,
        y: spStart.y + limbLift * 0.85 + 0.85,
        z: spStart.z + dirZ * limbLen,
        angle: baseAngle
      });
    }
  }

  const trunkGeom = new THREE.BufferGeometry();
  trunkGeom.setAttribute('position', new THREE.Float32BufferAttribute(trunkPos, 3));
  trunkGeom.setAttribute('normal', new THREE.Float32BufferAttribute(trunkNorm, 3));
  trunkGeom.setAttribute('aClusterCenter', new THREE.Float32BufferAttribute(trunkClusters, 3));
  trunkGeom.setAttribute('aWindWeight', new THREE.Float32BufferAttribute(trunkWind, 1));
  trunkGeom.setAttribute('aAO', new THREE.Float32BufferAttribute(trunkAO, 1));
  trunkGeom.setAttribute('aEdgeMask', new THREE.Float32BufferAttribute(trunkEdge, 1));
  trunkGeom.setIndex(trunkIdx);
  trunkGeom.computeVertexNormals();
  weldTubeSeamNormals(trunkGeom, seamPairs);

  const canopyPos: number[] = [];
  const canopyNorm: number[] = [];
  const canopyClusters: number[] = [];
  const canopyWind: number[] = [];
  const canopyAO: number[] = [];
  const canopyEdge: number[] = [];

  const rawPrimary = new THREE.IcosahedronGeometry(1.0, 2);
  const rawTuft = new THREE.IcosahedronGeometry(1.0, 1);
  const primaryIco = rawPrimary.index ? rawPrimary.toNonIndexed() : rawPrimary;
  const tuftIco = rawTuft.index ? rawTuft.toNonIndexed() : rawTuft;

  const clusterAnchors: CanopyBlobAnchor[] = [];

  if (archetype === 0) {
    // Broad Ancient Hearthwood / Oak
    clusterAnchors.push(
      { x: leanX * 0.9, y: treeHeight * 0.78, z: leanZ * 0.9, rx: 3.1, ry: 1.85, rz: 3.0, isTuft: false },
      { x: leanX * 0.8 + 0.9, y: treeHeight * 0.89, z: leanZ * 0.8 - 0.7, rx: 2.5, ry: 1.48, rz: 2.4, isTuft: false }
    );
    for (let b = 0; b < branchTips.length; b++) {
      const tip = branchTips[b];
      clusterAnchors.push(
        { x: tip.x, y: tip.y + 0.45, z: tip.z, rx: 2.35, ry: 1.35, rz: 2.35, isTuft: false },
        { x: tip.x * 0.78 + rng.range(-0.6, 0.6), y: tip.y + 1.15, z: tip.z * 0.78 + rng.range(-0.6, 0.6), rx: 1.75, ry: 1.08, rz: 1.75, isTuft: true },
        { x: tip.x * 1.15 + rng.range(-0.5, 0.5), y: tip.y + 0.25, z: tip.z * 1.15 + rng.range(-0.5, 0.5), rx: 1.55, ry: 0.96, rz: 1.55, isTuft: true }
      );
    }
    clusterAnchors.push({ x: leanX * 0.85, y: treeHeight * 0.98, z: leanZ * 0.85, rx: 1.6, ry: 1.05, rz: 1.6, isTuft: true });
  } else if (archetype === 1) {
    // Graceful Weeping Willow: broad airy crown + swaying hanging curtain triangles appended directly
    clusterAnchors.push(
      { x: leanX * 0.85, y: treeHeight * 0.78, z: leanZ * 0.85, rx: 3.3, ry: 1.55, rz: 3.3, isTuft: false },
      { x: leanX * 0.85, y: treeHeight * 0.88, z: leanZ * 0.85, rx: 2.45, ry: 1.25, rz: 2.45, isTuft: false }
    );
    for (let b = 0; b < branchTips.length; b++) {
      const tip = branchTips[b];
      clusterAnchors.push(
        { x: tip.x, y: tip.y + 0.55, z: tip.z, rx: 2.4, ry: 1.15, rz: 2.4, isTuft: false },
        { x: tip.x * 1.1, y: tip.y + 0.15, z: tip.z * 1.1, rx: 1.85, ry: 0.95, rz: 1.85, isTuft: true }
      );
    }
  } else if (archetype === 2) {
    // Tall Alpine Spire / Cypress-Pine: 7 stacked conical bough tiers tapering cleanly toward summit
    const tierCount = 7;
    for (let tIdx = 0; tIdx < tierCount; tIdx++) {
      const f = tIdx / (tierCount - 1);
      const yBase = treeHeight * (0.34 + f * 0.58);
      const tierRad = (1.0 - f * 0.72) * 3.15;
      const tierH = (1.0 - f * 0.52) * 1.65;
      const lobeCount = f > 0.78 ? 1 : 4;
      if (lobeCount === 1) {
        clusterAnchors.push({ x: leanX * 0.8, y: yBase + 0.8, z: leanZ * 0.8, rx: 1.15, ry: 1.75, rz: 1.15, isTuft: false });
      } else {
        clusterAnchors.push({ x: leanX * f, y: yBase + 0.45, z: leanZ * f, rx: tierRad * 0.72, ry: tierH * 0.95, rz: tierRad * 0.72, isTuft: false });
        for (let k = 0; k < lobeCount; k++) {
          const ang = (k / lobeCount) * Math.PI * 2.0 + tIdx * 0.85;
          clusterAnchors.push({
            x: leanX * f + Math.cos(ang) * tierRad * 0.62,
            y: yBase,
            z: leanZ * f + Math.sin(ang) * tierRad * 0.62,
            rx: tierRad * 0.58,
            ry: tierH * 0.72,
            rz: tierRad * 0.58,
            isTuft: true
          });
        }
      }
    }
  } else {
    // Flowering Blossom Grove Tree: wide horizontal sculptural blossom clouds
    clusterAnchors.push(
      { x: leanX * 0.9, y: treeHeight * 0.80, z: leanZ * 0.9, rx: 3.15, ry: 1.38, rz: 3.15, isTuft: false },
      { x: leanX * 0.8 - 0.65, y: treeHeight * 0.90, z: leanZ * 0.8 + 0.55, rx: 2.35, ry: 1.08, rz: 2.35, isTuft: false }
    );
    for (let b = 0; b < branchTips.length; b++) {
      const tip = branchTips[b];
      clusterAnchors.push(
        { x: tip.x, y: tip.y + 0.55, z: tip.z, rx: 2.45, ry: 1.02, rz: 2.45, isTuft: false },
        { x: tip.x * 1.18, y: tip.y + 0.22, z: tip.z * 1.18, rx: 1.85, ry: 0.82, rz: 1.85, isTuft: true }
      );
    }
  }

  appendCanopyBlobs(
    clusterAnchors,
    archetype * 23.7,
    treeHeight,
    canopyPos,
    canopyNorm,
    canopyClusters,
    canopyWind,
    canopyAO,
    canopyEdge,
    primaryIco,
    tuftIco
  );

  // Append swaying hanging leaf curtains for Archetype 1 (Weeping Willow)
  if (archetype === 1) {
    const curtainCount = 30;
    const curtainSegs = 6;
    for (let c = 0; c < curtainCount; c++) {
      const ring = c < 18 ? 0 : 1;
      const ang = (c / (ring === 0 ? 18 : 12)) * Math.PI * 2.0 + ring * 0.35;
      const rad = ring === 0 ? rng.range(3.1, 4.4) : rng.range(1.9, 3.0);
      const ax = leanX * 0.85 + Math.cos(ang) * rad;
      const az = leanZ * 0.85 + Math.sin(ang) * rad;
      const topY = treeHeight * (ring === 0 ? 0.72 : 0.83) + rng.range(-0.35, 0.35);
      const dropLen = rng.range(3.8, 6.2);
      const halfWBase = rng.range(0.24, 0.38);
      const sx = -Math.sin(ang);
      const sz = Math.cos(ang);
      const nx = Math.cos(ang);
      const nz = Math.sin(ang);

      const vertsX: number[] = [];
      const vertsY: number[] = [];
      const vertsZ: number[] = [];
      const vertsT: number[] = [];

      for (let s = 0; s <= curtainSegs; s++) {
        const t = s / curtainSegs;
        const hw = halfWBase * (1.0 - t * 0.72) * (0.78 + 0.22 * Math.sin(t * Math.PI * 3.0));
        const cy = topY - t * dropLen;
        const cx = ax + nx * Math.sin(t * Math.PI * 0.8) * 0.22;
        const cz = az + nz * Math.sin(t * Math.PI * 0.8) * 0.22;
        vertsX.push(cx - sx * hw, cx + sx * hw);
        vertsY.push(cy, cy);
        vertsZ.push(cz - sz * hw, cz + sz * hw);
        vertsT.push(t, t);
      }

      for (let s = 0; s < curtainSegs; s++) {
        const r0 = s * 2;
        const r1 = r0 + 2;
        const triVerts = [r0, r0 + 1, r1, r0 + 1, r1 + 1, r1];
        for (let k = 0; k < triVerts.length; k++) {
          const vi = triVerts[k];
          const tVal = vertsT[vi];
          canopyPos.push(vertsX[vi], vertsY[vi], vertsZ[vi]);
          canopyNorm.push(nx, 0.25, nz);
          canopyClusters.push(ax, topY, az);
          canopyWind.push(0.25 + tVal * 0.75);
          canopyAO.push(0.62 + 0.28 * (1.0 - tVal));
          canopyEdge.push(0.88);
        }
      }
    }
  }

  rawPrimary.dispose();
  if (primaryIco !== rawPrimary) primaryIco.dispose();
  rawTuft.dispose();
  if (tuftIco !== rawTuft) tuftIco.dispose();

  const canopyGeom = new THREE.BufferGeometry();
  canopyGeom.setAttribute('position', new THREE.Float32BufferAttribute(canopyPos, 3));
  canopyGeom.setAttribute('normal', new THREE.Float32BufferAttribute(canopyNorm, 3));
  canopyGeom.setAttribute('aClusterCenter', new THREE.Float32BufferAttribute(canopyClusters, 3));
  canopyGeom.setAttribute('aWindWeight', new THREE.Float32BufferAttribute(canopyWind, 1));
  canopyGeom.setAttribute('aAO', new THREE.Float32BufferAttribute(canopyAO, 1));
  canopyGeom.setAttribute('aEdgeMask', new THREE.Float32BufferAttribute(canopyEdge, 1));

  return { trunkGeom, canopyGeom, baseRadius, height: treeHeight, trunkProfile };
}

function buildFernGeometry(variant: number): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const clusterCenters: number[] = [];
  const windWeights: number[] = [];
  const aos: number[] = [];
  const edgeMasks: number[] = [];

  const isRosette = variant === 2;
  const frondCount = variant === 0 ? 10 : variant === 1 ? 12 : 14;
  const segs = isRosette ? 8 : 11;

  for (let f = 0; f < frondCount; f++) {
    const isInner = f % 2 === 1;
    const yaw = (f / frondCount) * Math.PI * 2.0 + (isInner ? 0.24 : 0.0);
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    const tierScale = isInner ? 0.84 : 1.0;
    const frondLen = (isRosette ? 1.55 : variant === 0 ? 2.15 : 2.45) * tierScale;
    const archHeight = (isRosette ? 0.72 : variant === 0 ? 1.52 : 1.78) * (isInner ? 1.06 : 0.92);
    const baseWidth = (isRosette ? 0.44 : 0.36) * tierScale;

    const baseVertex = positions.length / 3;
    for (let s = 0; s <= segs; s++) {
      const t = s / segs;
      const r = t * frondLen * (isInner ? 0.84 : 1.0);
      const y = Math.sin(t * Math.PI * (isInner ? 0.72 : 0.82)) * archHeight + 0.05;
      const halfW = baseWidth * Math.sin(Math.pow(clamp(t * 0.92 + 0.08, 0, 1), 0.62) * Math.PI) * (1.0 - t * 0.20);

      const cx = cosY * r;
      const cz = sinY * r;
      const px = -sinY;
      const pz = cosY;

      const vEdges = [-1.0, 0.0, 1.0];
      for (let e = 0; e < 3; e++) {
        const u = vEdges[e];
        const lift = Math.abs(u) * 0.055;
        positions.push(cx + px * halfW * u, y + lift, cz + pz * halfW * u);
        normals.push(px * u * 0.28, 0.92, pz * u * 0.28);
        clusterCenters.push(t, 0.4, 0.0);
        windWeights.push(t * t * (isRosette ? 0.35 : 0.60));
        aos.push(0.46 + 0.54 * t);
        edgeMasks.push(Math.abs(u));
      }
    }

    for (let s = 0; s < segs; s++) {
      const row0 = baseVertex + s * 3;
      const row1 = row0 + 3;
      indices.push(row0, row0 + 1, row1);
      indices.push(row0 + 1, row1 + 1, row1);
      indices.push(row0 + 1, row0 + 2, row1 + 1);
      indices.push(row0 + 2, row1 + 2, row1 + 1);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geom.setAttribute('aClusterCenter', new THREE.Float32BufferAttribute(clusterCenters, 3));
  geom.setAttribute('aWindWeight', new THREE.Float32BufferAttribute(windWeights, 1));
  geom.setAttribute('aAO', new THREE.Float32BufferAttribute(aos, 1));
  geom.setAttribute('aEdgeMask', new THREE.Float32BufferAttribute(edgeMasks, 1));
  geom.setIndex(indices);
  geom.computeVertexNormals();
  return geom;
}

function buildShrubGeometry(variant: number): THREE.BufferGeometry {
  const pos: number[] = [];
  const norm: number[] = [];
  const clusters: number[] = [];
  const wind: number[] = [];
  const aos: number[] = [];
  const edge: number[] = [];

  const rawPrimary = new THREE.IcosahedronGeometry(1.0, 1);
  const rawTuft = new THREE.IcosahedronGeometry(1.0, 1);
  const primaryIco = rawPrimary.index ? rawPrimary.toNonIndexed() : rawPrimary;
  const tuftIco = rawTuft.index ? rawTuft.toNonIndexed() : rawTuft;

  const anchors: CanopyBlobAnchor[] = [
    { x: 0.0, y: 0.52, z: 0.0, rx: 0.92, ry: 0.68, rz: 0.92, isTuft: false, edgeVal: 0.25 },
    { x: 0.56, y: 0.42, z: 0.28, rx: 0.65, ry: 0.52, rz: 0.65, isTuft: false, edgeVal: 0.22 },
    { x: -0.52, y: 0.44, z: 0.34, rx: 0.68, ry: 0.54, rz: 0.64, isTuft: false, edgeVal: 0.22 },
    { x: 0.12, y: 0.40, z: -0.56, rx: 0.66, ry: 0.50, rz: 0.66, isTuft: false, edgeVal: 0.22 },
    { x: -0.18, y: 0.84, z: -0.08, rx: 0.58, ry: 0.46, rz: 0.58, isTuft: false, edgeVal: 0.30 }
  ];

  if (variant === 1) {
    // Flowering woodland shrub with colorful petal puffs on top/sides (edgeVal > 0.8)
    for (let f = 0; f < 7; f++) {
      const ang = (f / 7) * Math.PI * 2.0 + 0.4;
      const r = f === 0 ? 0.15 : 0.62;
      const fy = f === 0 ? 1.12 : 0.68 + (f % 2) * 0.18;
      anchors.push({
        x: Math.cos(ang) * r,
        y: fy,
        z: Math.sin(ang) * r,
        rx: 0.24,
        ry: 0.20,
        rz: 0.24,
        isTuft: true,
        edgeVal: 0.92
      });
    }
  }

  appendCanopyBlobs(
    anchors,
    41.3 + variant * 11.1,
    1.5,
    pos,
    norm,
    clusters,
    wind,
    aos,
    edge,
    primaryIco,
    tuftIco
  );

  rawPrimary.dispose();
  if (primaryIco !== rawPrimary) primaryIco.dispose();
  rawTuft.dispose();
  if (tuftIco !== rawTuft) tuftIco.dispose();

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  geom.setAttribute('aClusterCenter', new THREE.Float32BufferAttribute(clusters, 3));
  geom.setAttribute('aWindWeight', new THREE.Float32BufferAttribute(wind, 1));
  geom.setAttribute('aAO', new THREE.Float32BufferAttribute(aos, 1));
  geom.setAttribute('aEdgeMask', new THREE.Float32BufferAttribute(edge, 1));
  geom.computeBoundingBox();
  geom.computeBoundingSphere();
  return geom;
}

function buildBoulderGeometry(variant: number): THREE.BufferGeometry {
  const ico = new THREE.IcosahedronGeometry(1.0, 2);
  const geom = ico.index ? ico.toNonIndexed() : ico;
  if (geom !== ico) {
    ico.dispose();
  }

  const posAttr = geom.getAttribute('position');
  const vertCount = posAttr.count;
  const clusterCenters = new Float32Array(vertCount * 3);
  const windWeights = new Float32Array(vertCount);
  const aos = new Float32Array(vertCount);
  const edgeMasks = new Float32Array(vertCount);

  const seed = 31.7 + variant * 13.9;
  const squashY = variant === 0 ? 0.72 : variant === 1 ? 0.90 : 0.66;
  const stretchX = variant === 2 ? 1.28 : variant === 1 ? 0.96 : 1.08;
  const strataTiltX = variant === 0 ? 0.35 : variant === 1 ? -0.28 : 0.18;
  const strataTiltZ = variant === 0 ? -0.22 : variant === 1 ? 0.32 : -0.40;

  for (let i = 0; i < vertCount; i++) {
    const vx = posAttr.getX(i);
    const vy = posAttr.getY(i);
    const vz = posAttr.getZ(i);

    const n1 = deterministicNoise3D(vx * 1.45, vy * 1.45, vz * 1.45, seed);
    const n2 = deterministicNoise3D(vx * 3.1 + 4.2, vy * 3.1, vz * 3.1, seed + 7.1);
    const ridge = 1.0 - Math.abs(n1 * 2.0 - 1.0);
    const strataCoord = vx * strataTiltX + vy * 1.0 + vz * strataTiltZ + (n2 - 0.5) * 0.45;
    const strataLedge = Math.sin(strataCoord * 7.5) * 0.055;
    const planeA = Math.abs(vx * 0.72 + vy * 0.58 + vz * 0.38);
    const planeB = Math.abs(-vx * 0.44 + vy * 0.68 + vz * 0.58);
    const bevelCut = Math.max(0.0, Math.max(planeA, planeB) - 0.72) * 0.42;
    const disp = 0.76 + ridge * 0.28 + n2 * 0.14 + strataLedge - bevelCut;

    const px = (vx * stretchX + vy * 0.15 * (variant - 1)) * disp;
    const py = Math.max(vy * squashY * disp, -0.50);
    const pz = vz * disp;
    posAttr.setXYZ(i, px, py, pz);

    aos[i] = clamp(0.46 + 0.54 * clamp((py + 0.4) / 0.9, 0, 1), 0.44, 1.0);
  }

  const posArray = posAttr.array as Float32Array;
  const normArray = new Float32Array(vertCount * 3);
  computeWeldedSmoothNormals(posArray, 0, vertCount, normArray, 0);
  geom.setAttribute('normal', new THREE.BufferAttribute(normArray, 3));
  geom.setAttribute('aClusterCenter', new THREE.BufferAttribute(clusterCenters, 3));
  geom.setAttribute('aWindWeight', new THREE.BufferAttribute(windWeights, 1));
  geom.setAttribute('aAO', new THREE.BufferAttribute(aos, 1));
  geom.setAttribute('aEdgeMask', new THREE.BufferAttribute(edgeMasks, 1));
  return geom;
}

export class Foliage {
  public readonly group: THREE.Group;

  private readonly terrainData: TerrainData;
  private readonly grassRng: SeedRNG;
  private readonly worldTreeAnchor: WorldTreeAnchor | null;
  private preset: QualityPresetConfig;

  private readonly bladeGeometry: THREE.BufferGeometry;
  private readonly grassMaterial: THREE.ShaderMaterial;
  private readonly grassSlots: GrassChunkSlot[] = [];

  private readonly trunkMaterials: THREE.ShaderMaterial[] = [];
  private readonly canopyMaterials: THREE.ShaderMaterial[] = [];
  private readonly fernMaterial: THREE.ShaderMaterial;
  private readonly shrubMaterial: THREE.ShaderMaterial;
  private readonly boulderMaterial: THREE.ShaderMaterial;

  private readonly staticGeometries: THREE.BufferGeometry[] = [];
  private readonly spatialChunks: SpatialChunkEntry[] = [];
  private readonly treeAnchors: TreeAnchor[] = [];
  private readonly boulderAnchors: BoulderAnchor[] = [];
  private readonly boulderFootprintsByChunk = new Map<number, Array<{ x: number; z: number; radiusSq: number }>>();
  private visibleChunkCount = 0;

  private disposed = false;

  constructor(
    terrainData: TerrainData,
    seedRng: SeedRNG,
    shared: SharedUniformsContext,
    preset: QualityPresetConfig,
    worldTreeAnchor?: WorldTreeAnchor | null
  ) {
    this.terrainData = terrainData;
    this.grassRng = seedRng.fork('grass');
    this.worldTreeAnchor = worldTreeAnchor ?? null;
    this.preset = preset;

    this.group = new THREE.Group();
    this.group.name = 'LumynsFoliage';

    // 1. Mass Instanced Grass, Clover, Moss Tufts & Feather-Reeds (Chunk Slot Pool)
    this.bladeGeometry = buildBladeGeometry();
    const fadeStart = Math.max(24.0, preset.grassChunkRadius * 0.62);
    const fadeEnd = Math.max(fadeStart + 16.0, preset.grassChunkRadius * 0.96);
    const grassUniforms: GrassUniforms = {
      ...shared.uniforms,
      uGrassFadeStart: { value: fadeStart },
      uGrassFadeEnd: { value: fadeEnd }
    };
    this.grassMaterial = new THREE.ShaderMaterial({
      uniforms: grassUniforms,
      vertexShader: grassVertGlsl,
      fragmentShader: grassFragGlsl,
      side: THREE.DoubleSide,
      transparent: false,
      depthWrite: true
    });

    for (let i = 0; i < POOL_SIZE; i++) {
      const slotGeom = this.bladeGeometry.clone();
      const metaArray = new Float32Array(MAX_GRASS_INSTANCES_PER_CHUNK * 4);
      const metaAttr = new THREE.InstancedBufferAttribute(metaArray, 4);
      metaAttr.setUsage(THREE.DynamicDrawUsage);
      slotGeom.setAttribute('aBladeMeta', metaAttr);

      const mesh = new THREE.InstancedMesh(slotGeom, this.grassMaterial, MAX_GRASS_INSTANCES_PER_CHUNK);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.layers.set(1);
      mesh.frustumCulled = true;
      mesh.visible = false;
      mesh.count = 0;
      this.group.add(mesh);

      this.grassSlots.push({
        mesh,
        metaAttr,
        metaArray,
        chunkKey: null,
        cx: -1,
        cz: -1,
        centerX: 0,
        centerZ: 0,
        fullCount: 0
      });
    }

    // 2. Shared Foliage ShaderMaterials (Bark=0, Canopy=1, Fern=2, Boulder=3, Shrub=4)
    const makeFoliageMaterial = (
      surfaceKind: number,
      fadeS: number,
      fadeE: number,
      side: THREE.Side,
      alphaCutout = false,
      archetype = 0.0
    ): THREE.ShaderMaterial => {
      const uniforms: FoliageUniforms = {
        ...shared.uniforms,
        uSurfaceKind: { value: surfaceKind },
        uArchetype: { value: archetype },
        uFoliageFadeStart: { value: fadeS },
        uFoliageFadeEnd: { value: fadeE }
      };
      return new THREE.ShaderMaterial({
        uniforms,
        vertexShader: foliageVertGlsl,
        fragmentShader: foliageFragGlsl,
        ...(alphaCutout ? { defines: { FOLIAGE_ALPHA_CUTOUT: 1 } } : {}),
        side,
        transparent: false,
        depthWrite: true
      });
    };

    for (let a = 0; a < TREE_VARIANT_COUNT; a++) {
      this.trunkMaterials.push(makeFoliageMaterial(0.0, 9000.0, 10000.0, THREE.FrontSide, false, a));
      this.canopyMaterials.push(makeFoliageMaterial(1.0, 9000.0, 10000.0, THREE.DoubleSide, false, a));
    }
    this.fernMaterial = makeFoliageMaterial(2.0, 175.0, 245.0, THREE.DoubleSide, true, 0.0);
    this.shrubMaterial = makeFoliageMaterial(4.0, 170.0, 240.0, THREE.DoubleSide, false, 0.0);
    this.boulderMaterial = makeFoliageMaterial(3.0, 9000.0, 10000.0, THREE.FrontSide, false, 0.0);

    // 3. Populate 4 Tree Archetypes, Mossy Boulders, Ferns & Flowering Shrubs deterministically
    this.buildTrees(seedRng.fork('trees'));
    this.buildBoulders(seedRng.fork('boulders'));
    this.buildFerns(seedRng.fork('ferns'));
    this.buildShrubs(seedRng.fork('shrubs'));
  }

  public getTreeAnchors(): readonly TreeAnchor[] {
    return this.treeAnchors;
  }

  public getBoulderAnchors(): readonly BoulderAnchor[] {
    return this.boulderAnchors;
  }

  public getVisibleGrassInstanceCount(): number {
    let total = 0;
    for (let i = 0; i < this.grassSlots.length; i++) {
      const slot = this.grassSlots[i];
      if (slot.mesh.visible) {
        total += slot.mesh.count;
      }
    }
    return total;
  }

  public getVisibleChunkCount(): number {
    return this.visibleChunkCount;
  }

  public setQualityPreset(preset: QualityPresetConfig): void {
    if (this.disposed) return;
    this.preset = preset;

    const fadeStart = Math.max(24.0, preset.grassChunkRadius * 0.62);
    const fadeEnd = Math.max(fadeStart + 16.0, preset.grassChunkRadius * 0.96);
    const uniforms = this.grassMaterial.uniforms as unknown as GrassUniforms;
    uniforms.uGrassFadeStart.value = fadeStart;
    uniforms.uGrassFadeEnd.value = fadeEnd;

    for (let i = 0; i < this.grassSlots.length; i++) {
      const slot = this.grassSlots[i];
      if (slot.chunkKey !== null) {
        slot.mesh.count = Math.floor(slot.fullCount * preset.grassDensityScale);
        slot.mesh.visible = slot.mesh.count > 0;
      }
    }

    applySpatialChunkDensity(this.spatialChunks, preset.foliageDensityScale);
  }

  public update(
    cameraPosition: THREE.Vector3,
    immediate = false,
    mainFrustum?: THREE.Frustum
  ): void {
    if (this.disposed) return;

    const chunkRadius = this.preset.grassChunkRadius;
    const activeRadius = chunkRadius + 46.0;
    const evictRadius = chunkRadius + 58.0;
    const activeRadiusSq = activeRadius * activeRadius;
    const evictRadiusSq = evictRadius * evictRadius;
    const camX = cameraPosition.x;
    const camZ = cameraPosition.z;

    const activeKeys = new Set<string>();

    for (let i = 0; i < this.grassSlots.length; i++) {
      const slot = this.grassSlots[i];
      if (slot.chunkKey === null) continue;
      const dx = slot.centerX - camX;
      const dz = slot.centerZ - camZ;
      const distSq = dx * dx + dz * dz;
      if (distSq > evictRadiusSq) {
        slot.chunkKey = null;
        slot.mesh.visible = false;
        slot.mesh.count = 0;
        slot.fullCount = 0;
      } else {
        activeKeys.add(slot.chunkKey);
        const lodFactor = distSq < 7200.0 ? 1.0 : distSq < 15600.0 ? 0.74 : 0.42;
        slot.mesh.count = Math.floor(slot.fullCount * this.preset.grassDensityScale * lodFactor);
        slot.mesh.visible = slot.mesh.count > 0;
      }
    }

    const minCx = Math.max(0, Math.floor((camX - activeRadius + HALF_WORLD) / GRASS_CHUNK_SIZE));
    const maxCx = Math.min(GRASS_GRID_COUNT - 1, Math.floor((camX + activeRadius + HALF_WORLD) / GRASS_CHUNK_SIZE));
    const minCz = Math.max(0, Math.floor((camZ - activeRadius + HALF_WORLD) / GRASS_CHUNK_SIZE));
    const maxCz = Math.min(GRASS_GRID_COUNT - 1, Math.floor((camZ + activeRadius + HALF_WORLD) / GRASS_CHUNK_SIZE));

    const missing: Array<{ cx: number; cz: number; centerX: number; centerZ: number; distSq: number; key: string }> = [];
    for (let cz = minCz; cz <= maxCz; cz++) {
      const centerZ = -HALF_WORLD + (cz + 0.5) * GRASS_CHUNK_SIZE;
      for (let cx = minCx; cx <= maxCx; cx++) {
        const centerX = -HALF_WORLD + (cx + 0.5) * GRASS_CHUNK_SIZE;
        const dx = centerX - camX;
        const dz = centerZ - camZ;
        const distSq = dx * dx + dz * dz;
        if (distSq > activeRadiusSq) continue;
        const key = `${cx}:${cz}`;
        if (!activeKeys.has(key)) {
          missing.push({ cx, cz, centerX, centerZ, distSq, key });
        }
      }
    }

    if (missing.length > 0) {
      missing.sort((a, b) => a.distSq - b.distSq);

      const budget = immediate ? missing.length : Math.min(missing.length, CHUNKS_PER_FRAME_BUDGET);
      let built = 0;
      for (let i = 0; i < this.grassSlots.length && built < budget; i++) {
        const slot = this.grassSlots[i];
        if (slot.chunkKey !== null) continue;
        const target = missing[built++];
        this.populateGrassSlot(slot, target.cx, target.cz, target.centerX, target.centerZ, target.key, target.distSq);
      }
    }

    let visibleGrass = 0;
    for (let i = 0; i < this.grassSlots.length; i++) {
      const slot = this.grassSlots[i];
      if (!slot.mesh.visible) continue;
      if (!mainFrustum || !slot.mesh.boundingSphere) {
        visibleGrass++;
        continue;
      }
      _tmpWorldSphere.copy(slot.mesh.boundingSphere).applyMatrix4(slot.mesh.matrixWorld);
      if (mainFrustum.intersectsSphere(_tmpWorldSphere)) {
        visibleGrass++;
      }
    }

    const visibleSpatial = updateSpatialChunkVisibility(this.spatialChunks, cameraPosition, mainFrustum);
    this.visibleChunkCount = visibleGrass + visibleSpatial;
  }

  private isInsideWorldTreeRadius(wx: number, wz: number, radius: number): boolean {
    if (!this.worldTreeAnchor) return false;
    const dx = wx - this.worldTreeAnchor.x;
    const dz = wz - this.worldTreeAnchor.z;
    return dx * dx + dz * dz < radius * radius;
  }

  private populateGrassSlot(
    slot: GrassChunkSlot,
    cx: number,
    cz: number,
    centerX: number,
    centerZ: number,
    key: string,
    distSq = 0.0
  ): void {
    const chunkRng = this.grassRng.fork(`g:${cx}:${cz}`);
    const dummy = new THREE.Object3D();
    const chunkBoulders = this.boulderFootprintsByChunk.get(cz * GRASS_GRID_COUNT + cx);
    const sp = this.terrainData.spawnPoint;
    const spawnTaperRadius = 6.5;
    const spawnTaperRadiusSq = spawnTaperRadius * spawnTaperRadius;
    const spLookDx = sp.lookAtX - sp.x;
    const spLookDz = sp.lookAtZ - sp.z;
    const spLookLen = Math.hypot(spLookDx, spLookDz);
    const spFwdX = spLookLen > 1e-4 ? spLookDx / spLookLen : 0.0;
    const spFwdZ = spLookLen > 1e-4 ? spLookDz / spLookLen : -1.0;
    const vistaTaperLength = 14.5;
    const maxVistaCheckSq = 21.0 * 21.0;
    const wt = this.worldTreeAnchor;
    const wtExcludeR = wt ? wt.trunkCollisionRadius - 0.8 : 0.0;

    let count = 0;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;

    for (let a = 0; a < MAX_GRASS_ATTEMPTS_PER_CHUNK && count < MAX_GRASS_INSTANCES_PER_CHUNK; a++) {
      const lx = chunkRng.range(-32.0, 32.0);
      const lz = chunkRng.range(-32.0, 32.0);
      const wx = centerX + lx;
      const wz = centerZ + lz;
      if (Math.abs(wx) > HALF_WORLD - 2.0 || Math.abs(wz) > HALF_WORLD - 2.0) {
        continue;
      }
      if (wt && this.isInsideWorldTreeRadius(wx, wz, wtExcludeR)) {
        continue;
      }

      const slope = this.terrainData.sampleSlope(wx, wz);
      const waterDepth = this.terrainData.sampleWaterDepth(wx, wz);

      if (chunkBoulders) {
        let insideBoulder = false;
        for (let b = 0; b < chunkBoulders.length; b++) {
          const bf = chunkBoulders[b];
          const bdx = wx - bf.x;
          const bdz = wz - bf.z;
          if (bdx * bdx + bdz * bdz < bf.radiusSq) {
            insideBoulder = true;
            break;
          }
        }
        if (insideBoulder) {
          continue;
        }
      }

      const spDx = wx - sp.x;
      const spDz = wz - sp.z;
      const spDistSq = spDx * spDx + spDz * spDz;
      let spawnSmooth = 1.0;
      if (spDistSq < maxVistaCheckSq) {
        if (spDistSq < spawnTaperRadiusSq) {
          const tSp = clamp(Math.sqrt(spDistSq) / spawnTaperRadius, 0.0, 1.0);
          spawnSmooth = tSp * tSp * (3.0 - 2.0 * tSp);
          if (!chunkRng.chance(0.42 + 0.58 * spawnSmooth)) {
            continue;
          }
        }
        const along = spDx * spFwdX + spDz * spFwdZ;
        if (along > -1.5 && along < vistaTaperLength) {
          const halfWidth = 6.2 + Math.max(0.0, along) * 0.52;
          const perp = Math.abs(-spDx * spFwdZ + spDz * spFwdX);
          if (perp < halfWidth) {
            const tAlong = clamp(Math.max(0.0, along) / vistaTaperLength, 0.0, 1.0);
            const sAlong = tAlong * tAlong * (3.0 - 2.0 * tAlong);
            const tPerp = clamp(perp / halfWidth, 0.0, 1.0);
            const sPerp = tPerp * tPerp * (3.0 - 2.0 * tPerp);
            const vistaSmooth = sAlong + (1.0 - sAlong) * (sPerp * 0.85);
            spawnSmooth = Math.min(spawnSmooth, vistaSmooth);
          }
        }
      }

      let bladeType = 0.0;
      let heightMeters = 0.9;
      let widthScale = 1.0;

      if (waterDepth >= 0.05 && waterDepth <= 0.65 && slope <= 0.45) {
        const clump = Math.sin(wx * 0.17 + wz * 0.13) * Math.cos(wx * 0.09 - wz * 0.19);
        if (clump <= -0.25 || !chunkRng.chance(0.78)) {
          continue;
        }
        bladeType = 1.0; // Tall riverbank feather-reed
        heightMeters = chunkRng.range(1.35, 2.50) * (0.35 + 0.65 * spawnSmooth);
        widthScale = chunkRng.range(1.20, 1.80);
      } else if (waterDepth <= 0.25 && slope <= 0.55) {
        const hCheck = this.terrainData.sampleHeight(wx, wz);
        if (hCheck > 135.0) {
          const alpineProb = 1.0 - Math.min(1.0, (hCheck - 135.0) / 40.0);
          if (!chunkRng.chance(alpineProb)) {
            continue;
          }
        }
        const moisture = this.terrainData.sampleMoisture(wx, wz);
        const nearSanctuary = wt ? Math.hypot(wx - wt.x, wz - wt.z) < wt.sanctuaryOuterRadius : false;
        const roll = chunkRng.next();

        if ((nearSanctuary || moisture > 0.62) && roll < 0.20 && spawnSmooth >= 0.72) {
          bladeType = 0.75; // Low velvety mossy forest tuft
          heightMeters = chunkRng.range(0.38, 0.62) * (0.40 + 0.60 * spawnSmooth);
          widthScale = chunkRng.range(1.15, 1.55);
        } else if (roll < 0.42 && moisture > 0.36 && slope < 0.34) {
          bladeType = 0.25; // Broadleaf clover / herb rosette
          heightMeters = chunkRng.range(0.32, 0.55) * (0.35 + 0.65 * spawnSmooth);
          widthScale = chunkRng.range(1.10, 1.55);
        } else if (spawnSmooth >= 0.96 && moisture > 0.48 && roll > 0.72) {
          bladeType = 0.50; // Tall meadow plume grass
          heightMeters = chunkRng.range(1.08, 1.52) * (0.28 + 0.72 * spawnSmooth);
          widthScale = chunkRng.range(0.95, 1.35);
        } else {
          bladeType = 0.0; // Standard meadow blade tuft
          heightMeters = chunkRng.range(0.68, 1.18) * (0.28 + 0.72 * spawnSmooth);
          widthScale = chunkRng.range(0.80, 1.25);
        }
      } else {
        continue;
      }

      const h = this.terrainData.sampleHeight(wx, wz);
      const y = h - 0.03;

      dummy.position.set(lx, y, lz);
      dummy.rotation.set(chunkRng.range(0.04, 0.16), chunkRng.range(0.0, Math.PI * 2.0), 0.0);
      dummy.scale.set(1.0, 1.0, 1.0);
      dummy.updateMatrix();
      slot.mesh.setMatrixAt(count, dummy.matrix);

      const mOffset = count * 4;
      slot.metaArray[mOffset] = chunkRng.next();
      slot.metaArray[mOffset + 1] = heightMeters;
      slot.metaArray[mOffset + 2] = widthScale;
      slot.metaArray[mOffset + 3] = bladeType;

      if (y < minY) minY = y;
      if (y + heightMeters > maxY) maxY = y + heightMeters;
      count++;
    }

    slot.chunkKey = key;
    slot.cx = cx;
    slot.cz = cz;
    slot.centerX = centerX;
    slot.centerZ = centerZ;
    slot.fullCount = count;

    const lodFactor = distSq < 7200.0 ? 1.0 : distSq < 15600.0 ? 0.74 : 0.42;
    slot.mesh.position.set(centerX, 0.0, centerZ);
    slot.mesh.updateMatrixWorld(true);
    slot.mesh.count = Math.floor(count * this.preset.grassDensityScale * lodFactor);
    slot.mesh.visible = slot.mesh.count > 0;
    slot.mesh.instanceMatrix.needsUpdate = true;
    slot.metaAttr.needsUpdate = true;

    if (count > 0) {
      const midY = (minY + maxY) * 0.5;
      const halfY = Math.max(6.0, (maxY - minY) * 0.5 + 4.0);
      slot.mesh.boundingSphere = new THREE.Sphere(
        new THREE.Vector3(0.0, midY, 0.0),
        Math.hypot(32.0, halfY, 32.0)
      );
    } else {
      slot.mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(0.0, 0.0, 0.0), 1.0);
    }
  }

  private isInsideSpawnOrVista(
    x: number,
    z: number,
    spawnRadius: number,
    corridorLen: number,
    corridorHalfWidth: number
  ): boolean {
    const sp = this.terrainData.spawnPoint;
    const dx = x - sp.x;
    const dz = z - sp.z;
    if (dx * dx + dz * dz < spawnRadius * spawnRadius) {
      return true;
    }
    const vx = sp.lookAtX - sp.x;
    const vz = sp.lookAtZ - sp.z;
    const vLen = Math.hypot(vx, vz);
    if (vLen < 1e-4) return false;
    const dirX = vx / vLen;
    const dirZ = vz / vLen;
    const along = dx * dirX + dz * dirZ;
    const perp = Math.abs(dx * -dirZ + dz * dirX);
    return along >= 0.0 && along <= corridorLen && perp < corridorHalfWidth;
  }

  private buildTrees(treeRng: SeedRNG): void {
    const variants: Array<{
      trunkGeom: THREE.BufferGeometry;
      canopyGeom: THREE.BufferGeometry;
      baseRadius: number;
      height: number;
      trunkProfile: TreeVariantProfile;
      matrices: THREE.Matrix4[];
    }> = [];

    for (let v = 0; v < TREE_VARIANT_COUNT; v++) {
      const built = buildTreeGeometries(v, treeRng.fork(`tv:${v}`));
      this.staticGeometries.push(built.trunkGeom, built.canopyGeom);
      variants.push({
        trunkGeom: built.trunkGeom,
        canopyGeom: built.canopyGeom,
        baseRadius: built.baseRadius,
        height: built.height,
        trunkProfile: built.trunkProfile,
        matrices: []
      });
    }

    const cellSize = 12.0;
    const gridCount = Math.ceil(WORLD_SIZE / cellSize);
    const occupied = new Map<number, Array<{ x: number; z: number }>>();
    const dummy = new THREE.Object3D();
    const clearingRadius = this.worldTreeAnchor ? this.worldTreeAnchor.clearingRadius : 0.0;

    const tryRegisterTree = (wx: number, wz: number, vIdx: number, minSpacing: number, scaleMin: number, scaleMax: number): boolean => {
      if (Math.abs(wx) > HALF_WORLD - 36.0 || Math.abs(wz) > HALF_WORLD - 36.0) return false;
      if (this.isInsideSpawnOrVista(wx, wz, 14.0, 88.0, 12.0)) return false;
      if (clearingRadius > 0.0 && this.isInsideWorldTreeRadius(wx, wz, clearingRadius)) return false;

      const gx = clamp(Math.floor((wx + HALF_WORLD) / cellSize), 0, gridCount - 1);
      const gz = clamp(Math.floor((wz + HALF_WORLD) / cellSize), 0, gridCount - 1);
      const minSpacingSq = minSpacing * minSpacing;
      for (let dz = -1; dz <= 1; dz++) {
        const nz = gz + dz;
        if (nz < 0 || nz >= gridCount) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = gx + dx;
          if (nx < 0 || nx >= gridCount) continue;
          const bucket = occupied.get(nz * gridCount + nx);
          if (!bucket) continue;
          for (let k = 0; k < bucket.length; k++) {
            const p = bucket[k];
            const ddx = wx - p.x;
            const ddz = wz - p.z;
            if (ddx * ddx + ddz * ddz < minSpacingSq) return false;
          }
        }
      }

      const cellKey = gz * gridCount + gx;
      let cellList = occupied.get(cellKey);
      if (!cellList) {
        cellList = [];
        occupied.set(cellKey, cellList);
      }
      cellList.push({ x: wx, z: wz });

      const scaleXZ = treeRng.range(scaleMin, scaleMax);
      const scaleY = treeRng.range(scaleMin, scaleMax);
      const leanX = treeRng.range(-0.04, 0.04);
      const leanZ = treeRng.range(-0.04, 0.04);
      const h = this.terrainData.sampleHeight(wx, wz);

      dummy.position.set(wx, h - 0.45, wz);
      dummy.rotation.set(leanX, treeRng.range(0.0, Math.PI * 2.0), leanZ);
      dummy.scale.set(scaleXZ, scaleY, scaleXZ);
      dummy.updateMatrix();

      const instanceMatrix = dummy.matrix.clone();
      variants[vIdx].matrices.push(instanceMatrix);
      this.treeAnchors.push({
        x: wx,
        y: h - 0.45,
        z: wz,
        trunkRadius: variants[vIdx].baseRadius * scaleXZ,
        height: variants[vIdx].height * scaleY,
        leanX,
        leanZ,
        variant: vIdx,
        matrix: instanceMatrix,
        trunkProfile: variants[vIdx].trunkProfile
      });
      return true;
    };

    // Pass 1: Archetype 1 — Graceful Weeping Willows along riverbanks & lakeshores
    const riverNodes = this.terrainData.riverPath;
    const lake = this.terrainData.deepWaterZone;
    const willowTarget = 420;
    const canPlaceWillow = (x: number, z: number): boolean => {
      if (this.terrainData.sampleWaterDepth(x, z) > 0.02) return false;
      if (this.terrainData.sampleSlope(x, z) > 0.36) return false;
      const h = this.terrainData.sampleHeight(x, z);
      return h >= 0.22 && h <= 16.0;
    };
    for (let a = 0; a < 32000 && variants[1].matrices.length < willowTarget; a++) {
      let wx = 0.0;
      let wz = 0.0;
      if (riverNodes.length > 0 && treeRng.chance(0.72)) {
        const node = treeRng.pick(riverNodes);
        const ang = treeRng.range(0.0, Math.PI * 2.0);
        const off = node.width * treeRng.range(0.56, 0.96);
        wx = node.x + Math.cos(ang) * off;
        wz = node.z + Math.sin(ang) * off;
      } else {
        const ang = treeRng.range(0.0, Math.PI * 2.0);
        const rad = treeRng.range(1.06, 1.44);
        wx = lake.centerX + Math.cos(ang) * lake.radiusX * rad;
        wz = lake.centerZ + Math.sin(ang) * lake.radiusZ * rad;
      }
      if (!canPlaceWillow(wx, wz)) continue;
      if (tryRegisterTree(wx, wz, 1, 6.8, 0.95, 1.34) && variants[1].matrices.length < willowTarget) {
        const sibs = treeRng.int(1, 2);
        for (let s = 0; s < sibs && variants[1].matrices.length < willowTarget; s++) {
          const sa = treeRng.range(0.0, Math.PI * 2.0);
          const sr = treeRng.range(7.2, 15.0);
          const sx = wx + Math.cos(sa) * sr;
          const sz = wz + Math.sin(sa) * sr;
          if (canPlaceWillow(sx, sz)) {
            tryRegisterTree(sx, sz, 1, 6.8, 0.95, 1.34);
          }
        }
      }
    }

    // Pass 2: Archetype 2 — Tall Alpine Spires / Cypress-Pines in dense hillside & ridge woods
    const alpineTarget = 1200;
    const canPlaceAlpine = (x: number, z: number): boolean => {
      if (this.terrainData.sampleWaterDepth(x, z) > 0.0) return false;
      const h = this.terrainData.sampleHeight(x, z);
      if (h < 12.0 || h > 122.0) return false;
      if (this.terrainData.sampleSlope(x, z) > 0.50) return false;
      return this.terrainData.sampleMoisture(x, z) >= 0.22;
    };
    for (let a = 0; a < 55000 && variants[2].matrices.length < alpineTarget; a++) {
      const span = treeRng.chance(0.84) ? 680.0 : HALF_WORLD - 42.0;
      const wx = treeRng.range(-span, span);
      const wz = treeRng.range(-span, span);
      if (!canPlaceAlpine(wx, wz)) continue;
      if (tryRegisterTree(wx, wz, 2, 5.6, 0.92, 1.38) && variants[2].matrices.length < alpineTarget) {
        const sibs = treeRng.int(2, 4);
        for (let s = 0; s < sibs && variants[2].matrices.length < alpineTarget; s++) {
          const sa = treeRng.range(0.0, Math.PI * 2.0);
          const sr = treeRng.range(6.5, 16.5);
          const sx = wx + Math.cos(sa) * sr;
          const sz = wz + Math.sin(sa) * sr;
          if (canPlaceAlpine(sx, sz)) {
            tryRegisterTree(sx, sz, 2, 5.6, 0.92, 1.38);
          }
        }
      }
    }

    // Pass 3: Archetypes 0 (Hearthwood Oak) & 3 (Flowering Blossom Grove) in lush valley groves & sanctuary ring
    const oakTarget = 1100;
    const blossomTarget = 650;
    const canPlaceOak = (x: number, z: number): boolean => {
      if (this.terrainData.sampleWaterDepth(x, z) > 0.0) return false;
      if (this.terrainData.sampleSlope(x, z) > 0.38) return false;
      const h = this.terrainData.sampleHeight(x, z);
      if (h < 1.0 || h > 68.0) return false;
      return this.terrainData.sampleMoisture(x, z) >= 0.24;
    };
    const canPlaceBlossom = (x: number, z: number): boolean => {
      if (this.terrainData.sampleWaterDepth(x, z) > 0.0) return false;
      if (this.terrainData.sampleSlope(x, z) > 0.34) return false;
      const h = this.terrainData.sampleHeight(x, z);
      if (h < 1.0 || h > 52.0) return false;
      return this.terrainData.sampleMoisture(x, z) >= 0.24;
    };
    for (
      let a = 0;
      a < 68000 && (variants[0].matrices.length < oakTarget || variants[3].matrices.length < blossomTarget);
      a++
    ) {
      let wx = 0.0;
      let wz = 0.0;
      const isBlossomBias = variants[3].matrices.length < blossomTarget && treeRng.chance(0.40);
      if (isBlossomBias && this.worldTreeAnchor && treeRng.chance(0.22)) {
        const ang = treeRng.range(0.0, Math.PI * 2.0);
        const r = treeRng.range(this.worldTreeAnchor.clearingRadius + 4.0, this.worldTreeAnchor.sanctuaryOuterRadius + 48.0);
        wx = this.worldTreeAnchor.x + Math.cos(ang) * r;
        wz = this.worldTreeAnchor.z + Math.sin(ang) * r;
      } else {
        const span = treeRng.chance(0.84) ? 680.0 : HALF_WORLD - 36.0;
        wx = treeRng.range(-span, span);
        wz = treeRng.range(-span, span);
      }

      if (isBlossomBias) {
        if (!canPlaceBlossom(wx, wz)) continue;
        if (tryRegisterTree(wx, wz, 3, 6.4, 0.94, 1.32) && variants[3].matrices.length < blossomTarget) {
          const sibs = treeRng.int(2, 4);
          for (let s = 0; s < sibs && variants[3].matrices.length < blossomTarget; s++) {
            const sa = treeRng.range(0.0, Math.PI * 2.0);
            const sr = treeRng.range(6.8, 17.0);
            const sx = wx + Math.cos(sa) * sr;
            const sz = wz + Math.sin(sa) * sr;
            if (canPlaceBlossom(sx, sz)) {
              tryRegisterTree(sx, sz, 3, 6.4, 0.94, 1.32);
            }
          }
        }
      } else if (variants[0].matrices.length < oakTarget) {
        if (!canPlaceOak(wx, wz)) continue;
        const moisture = this.terrainData.sampleMoisture(wx, wz);
        const groveScore =
          moisture * 0.78 +
          0.18 * (Math.sin(wx * 0.018 + wz * 0.013) * Math.cos(wx * 0.025 - wz * 0.019));
        if (groveScore < 0.24 && !treeRng.chance(0.32)) continue;
        if (tryRegisterTree(wx, wz, 0, 6.2, 0.94, 1.36) && variants[0].matrices.length < oakTarget) {
          const sibs = treeRng.int(2, 4);
          for (let s = 0; s < sibs && variants[0].matrices.length < oakTarget; s++) {
            const sa = treeRng.range(0.0, Math.PI * 2.0);
            const sr = treeRng.range(6.6, 17.0);
            const sx = wx + Math.cos(sa) * sr;
            const sz = wz + Math.sin(sa) * sr;
            if (canPlaceOak(sx, sz)) {
              tryRegisterTree(sx, sz, 0, 6.2, 0.94, 1.36);
            }
          }
        }
      }
    }

    for (let v = 0; v < variants.length; v++) {
      const entry = variants[v];
      if (entry.matrices.length === 0) continue;

      this.spatialChunks.push(
        ...buildSpatialInstancedChunks(entry.trunkGeom, this.trunkMaterials[v], entry.matrices, {
          gridCount: TREE_BOULDER_CHUNK_GRID,
          maxDistance: 465.0,
          layer: 0,
          densityScale: 1.0,
          scaleByDensity: false,
          windPadding: 2.5,
          group: this.group
        }),
        ...buildSpatialInstancedChunks(entry.canopyGeom, this.canopyMaterials[v], entry.matrices, {
          gridCount: TREE_BOULDER_CHUNK_GRID,
          maxDistance: 465.0,
          layer: 0,
          densityScale: 1.0,
          scaleByDensity: false,
          windPadding: 2.8,
          group: this.group
        })
      );
    }
  }

  private buildFerns(fernRng: SeedRNG): void {
    const matricesPerVariant: THREE.Matrix4[][] = [];
    const geoms: THREE.BufferGeometry[] = [];
    for (let v = 0; v < FERN_VARIANT_COUNT; v++) {
      const geom = buildFernGeometry(v);
      this.staticGeometries.push(geom);
      geoms.push(geom);
      matricesPerVariant.push([]);
    }

    const totalTarget = 18000;
    const maxAttempts = 120000;
    let totalPlaced = 0;
    const dummy = new THREE.Object3D();
    const wt = this.worldTreeAnchor;
    const trunkMinR = wt ? wt.trunkCollisionRadius + 0.6 : 0.0;

    const tryPlaceFern = (wx: number, wz: number, minMoisture: number): boolean => {
      if (Math.abs(wx) > HALF_WORLD - 24.0 || Math.abs(wz) > HALF_WORLD - 24.0) return false;
      if (this.isInsideSpawnOrVista(wx, wz, 10.0, 32.0, 6.0)) return false;
      if (wt && this.isInsideWorldTreeRadius(wx, wz, trunkMinR)) return false;
      if (this.terrainData.sampleMoisture(wx, wz) <= minMoisture) return false;
      if (this.terrainData.sampleWaterDepth(wx, wz) > 0.05) return false;
      if (this.terrainData.sampleSlope(wx, wz) > 0.52) return false;
      const h = this.terrainData.sampleHeight(wx, wz);
      if (h > 65.0) return false;

      const vIdx = fernRng.int(0, FERN_VARIANT_COUNT - 1);
      const sc = fernRng.range(1.12, 1.72);
      dummy.position.set(wx, h - 0.12, wz);
      dummy.rotation.set(fernRng.range(-0.08, 0.08), fernRng.range(0.0, Math.PI * 2.0), fernRng.range(-0.08, 0.08));
      dummy.scale.set(sc, sc * fernRng.range(0.92, 1.16), sc);
      dummy.updateMatrix();
      matricesPerVariant[vIdx].push(dummy.matrix.clone());
      totalPlaced++;
      return true;
    };

    // Sanctuary ring ferns around World Tree roots
    if (wt) {
      const wtTarget = 1400;
      for (let a = 0; a < 6400 && totalPlaced < wtTarget; a++) {
        const ang = fernRng.range(0.0, Math.PI * 2.0);
        const r = fernRng.range(trunkMinR, wt.sanctuaryOuterRadius + 18.0);
        tryPlaceFern(wt.x + Math.cos(ang) * r, wt.z + Math.sin(ang) * r, 0.16);
      }
    }

    for (let a = 0; a < maxAttempts && totalPlaced < totalTarget; a++) {
      let wx = 0.0;
      let wz = 0.0;
      if (this.treeAnchors.length > 0 && fernRng.chance(0.52)) {
        const tree = fernRng.pick(this.treeAnchors);
        const ang = fernRng.range(0.0, Math.PI * 2.0);
        const r = fernRng.range(1.6, 11.0);
        wx = tree.x + Math.cos(ang) * r;
        wz = tree.z + Math.sin(ang) * r;
        tryPlaceFern(wx, wz, 0.24);
      } else {
        const span = fernRng.chance(0.85) ? 680.0 : HALF_WORLD - 24.0;
        wx = fernRng.range(-span, span);
        wz = fernRng.range(-span, span);
        tryPlaceFern(wx, wz, 0.30);
      }
    }

    for (let v = 0; v < FERN_VARIANT_COUNT; v++) {
      const mats = matricesPerVariant[v];
      if (mats.length === 0) continue;
      this.spatialChunks.push(
        ...buildSpatialInstancedChunks(geoms[v], this.fernMaterial, mats, {
          gridCount: FERN_CHUNK_GRID,
          maxDistance: 275.0,
          layer: 1,
          densityScale: this.preset.foliageDensityScale,
          scaleByDensity: true,
          windPadding: 1.0,
          group: this.group
        })
      );
    }
  }

  private buildShrubs(shrubRng: SeedRNG): void {
    const matricesPerVariant: THREE.Matrix4[][] = [];
    const geoms: THREE.BufferGeometry[] = [];
    for (let v = 0; v < SHRUB_VARIANT_COUNT; v++) {
      const geom = buildShrubGeometry(v);
      this.staticGeometries.push(geom);
      geoms.push(geom);
      matricesPerVariant.push([]);
    }

    const totalTarget = 11500;
    let placed = 0;
    const dummy = new THREE.Object3D();
    const wt = this.worldTreeAnchor;
    const trunkMinR = wt ? wt.trunkCollisionRadius + 1.5 : 0.0;

    const tryPlaceShrub = (wx: number, wz: number): boolean => {
      if (Math.abs(wx) > HALF_WORLD - 26.0 || Math.abs(wz) > HALF_WORLD - 26.0) return false;
      if (this.isInsideSpawnOrVista(wx, wz, 11.0, 42.0, 8.0)) return false;
      if (wt && this.isInsideWorldTreeRadius(wx, wz, trunkMinR)) return false;
      if (this.terrainData.sampleWaterDepth(wx, wz) > 0.02) return false;
      if (this.terrainData.sampleSlope(wx, wz) > 0.44) return false;
      const h = this.terrainData.sampleHeight(wx, wz);
      if (h < 0.8 || h > 68.0) return false;
      if (this.terrainData.sampleMoisture(wx, wz) < 0.24) return false;

      const vIdx = shrubRng.chance(0.54) ? 1 : 0;
      const sc = shrubRng.range(0.92, 1.72);
      dummy.position.set(wx, h - 0.14, wz);
      dummy.rotation.set(shrubRng.range(-0.07, 0.07), shrubRng.range(0.0, Math.PI * 2.0), shrubRng.range(-0.07, 0.07));
      dummy.scale.set(sc, sc * shrubRng.range(0.88, 1.18), sc);
      dummy.updateMatrix();
      matricesPerVariant[vIdx].push(dummy.matrix.clone());
      placed++;
      return true;
    };

    if (wt) {
      for (let a = 0; a < 4200 && placed < 900; a++) {
        const ang = shrubRng.range(0.0, Math.PI * 2.0);
        const r = shrubRng.range(trunkMinR, wt.sanctuaryOuterRadius + 20.0);
        tryPlaceShrub(wt.x + Math.cos(ang) * r, wt.z + Math.sin(ang) * r);
      }
    }

    for (let a = 0; a < 95000 && placed < totalTarget; a++) {
      let wx = 0.0;
      let wz = 0.0;
      if (this.treeAnchors.length > 0 && shrubRng.chance(0.55)) {
        const tree = shrubRng.pick(this.treeAnchors);
        const ang = shrubRng.range(0.0, Math.PI * 2.0);
        const r = shrubRng.range(2.0, 12.0);
        wx = tree.x + Math.cos(ang) * r;
        wz = tree.z + Math.sin(ang) * r;
      } else {
        const span = shrubRng.chance(0.85) ? 680.0 : HALF_WORLD - 26.0;
        wx = shrubRng.range(-span, span);
        wz = shrubRng.range(-span, span);
      }
      tryPlaceShrub(wx, wz);
    }

    for (let v = 0; v < SHRUB_VARIANT_COUNT; v++) {
      const mats = matricesPerVariant[v];
      if (mats.length === 0) continue;
      this.spatialChunks.push(
        ...buildSpatialInstancedChunks(geoms[v], this.shrubMaterial, mats, {
          gridCount: SHRUB_CHUNK_GRID,
          maxDistance: 285.0,
          layer: 1,
          densityScale: this.preset.foliageDensityScale,
          scaleByDensity: true,
          windPadding: 1.0,
          group: this.group
        })
      );
    }
  }

  private buildBoulders(boulderRng: SeedRNG): void {
    const matricesPerVariant: THREE.Matrix4[][] = [];
    const geoms: THREE.BufferGeometry[] = [];
    for (let v = 0; v < BOULDER_VARIANT_COUNT; v++) {
      const geom = buildBoulderGeometry(v);
      this.staticGeometries.push(geom);
      geoms.push(geom);
      matricesPerVariant.push([]);
    }

    const riverbankTarget = 320;
    const ridgeTarget = 220;
    let riverbankCount = 0;
    let ridgeCount = 0;
    const maxAttempts = 28000;
    const dummy = new THREE.Object3D();
    const wtMinR = this.worldTreeAnchor ? this.worldTreeAnchor.trunkCollisionRadius + 4.0 : 0.0;

    for (let a = 0; a < maxAttempts && (riverbankCount < riverbankTarget || ridgeCount < ridgeTarget); a++) {
      const wx = boulderRng.range(-HALF_WORLD + 28.0, HALF_WORLD - 28.0);
      const wz = boulderRng.range(-HALF_WORLD + 28.0, HALF_WORLD - 28.0);
      if (this.isInsideSpawnOrVista(wx, wz, 14.0, 88.0, 12.0)) continue;
      if (wtMinR > 0.0 && this.isInsideWorldTreeRadius(wx, wz, wtMinR)) continue;

      const waterDepth = this.terrainData.sampleWaterDepth(wx, wz);
      const slope = this.terrainData.sampleSlope(wx, wz);
      const h = this.terrainData.sampleHeight(wx, wz);
      const moisture = this.terrainData.sampleMoisture(wx, wz);

      const isRiverbank =
        riverbankCount < riverbankTarget &&
        slope < 0.48 &&
        ((waterDepth >= 0.0 && waterDepth <= 0.32 && h < 2.2 && moisture > 0.54) ||
          (waterDepth > 0.0 && waterDepth <= 0.32));

      const isRidge =
        !isRiverbank &&
        ridgeCount < ridgeTarget &&
        waterDepth <= 0.0 &&
        slope >= 0.22 &&
        slope <= 0.68 &&
        h >= 12.0 &&
        h <= 125.0;

      if (!isRiverbank && !isRidge) continue;

      const radius = isRiverbank ? boulderRng.range(0.75, 2.3) : boulderRng.range(1.05, 3.35);
      const sink = isRiverbank ? 0.24 * radius : 0.30 * radius;
      const vIdx = boulderRng.int(0, BOULDER_VARIANT_COUNT - 1);

      const scaleX = radius * boulderRng.range(0.90, 1.12);
      const scaleY = isRiverbank ? radius * boulderRng.range(0.86, 1.08) : radius * boulderRng.range(0.98, 1.22);
      const scaleZ = radius * boulderRng.range(0.90, 1.12);

      dummy.position.set(wx, h - sink, wz);
      dummy.rotation.set(boulderRng.range(-0.18, 0.18), boulderRng.range(0.0, Math.PI * 2.0), boulderRng.range(-0.18, 0.18));
      dummy.scale.set(scaleX, scaleY, scaleZ);
      dummy.updateMatrix();

      matricesPerVariant[vIdx].push(dummy.matrix.clone());
      this.boulderAnchors.push({ x: wx, y: h, z: wz, radius });

      const excludeRadius = radius * 0.88;
      const radiusSq = excludeRadius * excludeRadius;
      const minCx = clamp(Math.floor((wx - excludeRadius + HALF_WORLD) / GRASS_CHUNK_SIZE), 0, GRASS_GRID_COUNT - 1);
      const maxCx = clamp(Math.floor((wx + excludeRadius + HALF_WORLD) / GRASS_CHUNK_SIZE), 0, GRASS_GRID_COUNT - 1);
      const minCz = clamp(Math.floor((wz - excludeRadius + HALF_WORLD) / GRASS_CHUNK_SIZE), 0, GRASS_GRID_COUNT - 1);
      const maxCz = clamp(Math.floor((wz + excludeRadius + HALF_WORLD) / GRASS_CHUNK_SIZE), 0, GRASS_GRID_COUNT - 1);
      for (let bcz = minCz; bcz <= maxCz; bcz++) {
        for (let bcx = minCx; bcx <= maxCx; bcx++) {
          const chunkIdx = bcz * GRASS_GRID_COUNT + bcx;
          let list = this.boulderFootprintsByChunk.get(chunkIdx);
          if (!list) {
            list = [];
            this.boulderFootprintsByChunk.set(chunkIdx, list);
          }
          list.push({ x: wx, z: wz, radiusSq });
        }
      }

      if (isRiverbank) {
        riverbankCount++;
      } else {
        ridgeCount++;
      }
    }

    for (let v = 0; v < BOULDER_VARIANT_COUNT; v++) {
      const mats = matricesPerVariant[v];
      if (mats.length === 0) continue;
      this.spatialChunks.push(
        ...buildSpatialInstancedChunks(geoms[v], this.boulderMaterial, mats, {
          gridCount: TREE_BOULDER_CHUNK_GRID,
          maxDistance: 465.0,
          layer: 0,
          densityScale: 1.0,
          scaleByDensity: false,
          windPadding: 0.5,
          group: this.group
        })
      );
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.group.parent) {
      this.group.parent.remove(this.group);
    }
    this.group.clear();

    for (let i = 0; i < this.grassSlots.length; i++) {
      const slot = this.grassSlots[i];
      slot.mesh.geometry.dispose();
      slot.mesh.dispose();
    }
    this.grassSlots.length = 0;
    this.bladeGeometry.dispose();
    this.grassMaterial.dispose();

    for (let i = 0; i < this.spatialChunks.length; i++) {
      this.spatialChunks[i].mesh.dispose();
    }
    this.spatialChunks.length = 0;

    for (let i = 0; i < this.staticGeometries.length; i++) {
      this.staticGeometries[i].dispose();
    }
    this.staticGeometries.length = 0;

    for (let i = 0; i < this.trunkMaterials.length; i++) {
      this.trunkMaterials[i].dispose();
    }
    this.trunkMaterials.length = 0;
    for (let i = 0; i < this.canopyMaterials.length; i++) {
      this.canopyMaterials[i].dispose();
    }
    this.canopyMaterials.length = 0;
    this.fernMaterial.dispose();
    this.shrubMaterial.dispose();
    this.boulderMaterial.dispose();
    this.treeAnchors.length = 0;
    this.boulderAnchors.length = 0;
    this.boulderFootprintsByChunk.clear();
  }
}
