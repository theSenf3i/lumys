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

export interface TreeVariantProfile {
  readonly treeHeight: number;
  readonly baseRadius: number;
  readonly leanX: number;
  readonly leanZ: number;
  readonly twistSign: number;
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

interface GrassUniforms extends SharedUniformsMap {
  uGrassFadeStart: THREE.IUniform<number>;
  uGrassFadeEnd: THREE.IUniform<number>;
}

interface FoliageUniforms extends SharedUniformsMap {
  uSurfaceKind: THREE.IUniform<number>;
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
const MAX_GRASS_INSTANCES_PER_CHUNK = 14800;
const MAX_GRASS_ATTEMPTS_PER_CHUNK = 19800;
const CHUNKS_PER_FRAME_BUDGET = 4;
const TREE_BOULDER_CHUNK_GRID = 4;
const FERN_CHUNK_GRID = 6;

const TREE_VARIANT_COUNT = 2;
const FERN_VARIANT_COUNT = 2;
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
  // 3-blade natural tuft clump (17 vertices, 11 triangles, height normalized [0..1]):
  // Primary sweeping center blade + twin fanned companion blades (~+60 / -58 deg yaw) for thick Kappa meadows.
  const positions = new Float32Array([
    // Blade A: Primary center sweeping blade (7 verts, 3 segments)
    -0.092, 0.0,   0.0,
     0.092, 0.0,   0.0,
    -0.072, 0.34, -0.012,
     0.072, 0.34, -0.012,
    -0.044, 0.68, -0.038,
     0.044, 0.68, -0.038,
     0.0,   1.0,  -0.085,
    // Blade B: Secondary angled companion (5 verts, 2 segments, ~+60 deg yaw)
     0.0725, 0.0,  0.135,
     0.1475, 0.0,  0.005,
     0.134,  0.42, 0.145,
     0.186,  0.42, 0.055,
     0.210,  0.84, 0.130,
    // Blade C: Tertiary angled companion (5 verts, 2 segments, ~-58 deg yaw)
    -0.143,  0.0, -0.001,
    -0.067,  0.0,  0.121,
    -0.175,  0.36, 0.047,
    -0.125,  0.36, 0.129,
    -0.195,  0.72, 0.115
  ]);

  const normals = new Float32Array([
    // Blade A
     0.0,   0.26, 0.966,
     0.0,   0.26, 0.966,
     0.0,   0.34, 0.940,
     0.0,   0.34, 0.940,
     0.0,   0.43, 0.903,
     0.0,   0.43, 0.903,
     0.0,   0.54, 0.842,
    // Blade B
     0.830, 0.28, 0.480,
     0.830, 0.28, 0.480,
     0.790, 0.38, 0.476,
     0.790, 0.38, 0.476,
     0.735, 0.50, 0.458,
    // Blade C
    -0.810, 0.28, 0.515,
    -0.810, 0.28, 0.515,
    -0.770, 0.38, 0.512,
    -0.770, 0.38, 0.512,
    -0.715, 0.50, 0.489
  ]);

  const uvs = new Float32Array([
    0.0,  0.0,
    1.0,  0.0,
    0.1,  0.34,
    0.9,  0.34,
    0.25, 0.68,
    0.75, 0.68,
    0.5,  1.0,
    0.0,  0.0,
    1.0,  0.0,
    0.18, 0.42,
    0.82, 0.42,
    0.5,  0.84,
    0.0,  0.0,
    1.0,  0.0,
    0.18, 0.36,
    0.82, 0.36,
    0.5,  0.72
  ]);

  const indices = [
    0, 1, 2,
    1, 3, 2,
    2, 3, 4,
    3, 5, 4,
    4, 5, 6,
    7, 8, 9,
    8, 10, 9,
    9, 10, 11,
    12, 13, 14,
    13, 15, 14,
    14, 15, 16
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
  let y = t * profile.treeHeight * 0.78;
  if (t > 0.65) {
    const tipT = clamp((t - 0.65) / 0.35, 0, 1);
    radius *= 1.0 - 0.80 * tipT * tipT;
    y = profile.treeHeight * (t * 0.78 - 0.05 * tipT * tipT);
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

function buildTreeGeometries(
  variant: number,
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

  const treeHeight = variant === 0 ? 10.6 : 12.2;
  const baseRadius = variant === 0 ? 0.54 : 0.62;
  const leanX = rng.range(-0.85, 0.85);
  const leanZ = rng.range(-0.85, 0.85);
  const twistSign = variant === 0 ? 1.0 : -1.0;
  const trunkProfile: TreeVariantProfile = {
    treeHeight,
    baseRadius,
    leanX,
    leanZ,
    twistSign
  };

  // Main twisted trunk with 5-lobe flared roots (15 radialSegs = multiple of 5 for symmetry)
  appendTubeSegment(
    trunkPos,
    trunkNorm,
    trunkIdx,
    trunkClusters,
    trunkWind,
    trunkAO,
    trunkEdge,
    seamPairs,
    13,
    15,
    (t) => sampleTreeTrunkSpine(trunkProfile, t)
  );

  // 3 gnarled main limbs branching outward to hold canopy clusters
  const branchTips: Array<{ x: number; y: number; z: number }> = [];
  const limbAngles = [0.25, 2.35, 4.45];
  for (let b = 0; b < limbAngles.length; b++) {
    const startT = 0.56 + b * 0.11;
    const baseAngle = limbAngles[b] + variant * 0.85 + rng.range(-0.25, 0.25);
    const limbLen = rng.range(2.15, 3.05);
    const spStart = sampleTreeTrunkSpine(trunkProfile, startT);
    const startX = spStart.x;
    const startY = spStart.y;
    const startZ = spStart.z;
    const dirX = Math.cos(baseAngle);
    const dirZ = Math.sin(baseAngle);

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
        x: startX + dirX * limbLen * t,
        y: startY + t * (1.85 + b * 0.25) + Math.sin(t * Math.PI) * 0.35,
        z: startZ + dirZ * limbLen * t,
        radius: baseRadius * 0.34 * (1.0 - t * 0.65),
        twist: t * 1.2,
        ao: 0.72 + 0.24 * t,
        wind: 0.08 + t * 0.18,
        fluteAmp: 0.05
      })
    );

    branchTips.push({
      x: startX + dirX * limbLen,
      y: startY + 1.85 + b * 0.25,
      z: startZ + dirZ * limbLen
    });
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

  // Multi-cluster organic canopy: 5 broad crown lobes (detail 2) + 8 peripheral leaf tufts (detail 1)
  const canopyPos: number[] = [];
  const canopyNorm: number[] = [];
  const canopyClusters: number[] = [];
  const canopyWind: number[] = [];
  const canopyAO: number[] = [];
  const canopyEdge: number[] = [];

  const clusterAnchors: Array<{
    x: number;
    y: number;
    z: number;
    rx: number;
    ry: number;
    rz: number;
    isTuft: boolean;
  }> = [
    { x: leanX * 0.9, y: treeHeight * 0.77, z: leanZ * 0.9, rx: 2.75, ry: 1.72, rz: 2.65, isTuft: false },
    { x: leanX * 0.8 + 0.85, y: treeHeight * 0.87, z: leanZ * 0.8 - 0.65, rx: 2.25, ry: 1.38, rz: 2.2, isTuft: false }
  ];

  for (let b = 0; b < branchTips.length; b++) {
    const tip = branchTips[b];
    clusterAnchors.push({
      x: tip.x,
      y: tip.y + 0.42,
      z: tip.z,
      rx: rng.range(2.05, 2.55),
      ry: rng.range(1.18, 1.48),
      rz: rng.range(2.05, 2.55),
      isTuft: false
    });
    clusterAnchors.push({
      x: tip.x * 0.78 + rng.range(-0.7, 0.7),
      y: tip.y + rng.range(0.92, 1.35),
      z: tip.z * 0.78 + rng.range(-0.7, 0.7),
      rx: rng.range(1.45, 1.90),
      ry: rng.range(0.95, 1.25),
      rz: rng.range(1.45, 1.90),
      isTuft: true
    });
    clusterAnchors.push({
      x: tip.x * 1.12 + rng.range(-0.55, 0.55),
      y: tip.y + rng.range(0.15, 0.65),
      z: tip.z * 1.12 + rng.range(-0.55, 0.55),
      rx: rng.range(1.25, 1.65),
      ry: rng.range(0.85, 1.12),
      rz: rng.range(1.25, 1.65),
      isTuft: true
    });
  }
  // 2 extra high crown sub-tufts for asymmetrical organic canopy breakup
  clusterAnchors.push(
    { x: leanX * 0.75 - 1.05, y: treeHeight * 0.93, z: leanZ * 0.75 + 0.75, rx: 1.55, ry: 1.02, rz: 1.55, isTuft: true },
    { x: leanX * 0.85 + 0.2, y: treeHeight * 0.97, z: leanZ * 0.85 + 0.15, rx: 1.40, ry: 0.96, rz: 1.40, isTuft: true }
  );

  const rawPrimary = new THREE.IcosahedronGeometry(1.0, 2);
  const rawTuft = new THREE.IcosahedronGeometry(1.0, 1);
  const primaryIco = rawPrimary.index ? rawPrimary.toNonIndexed() : rawPrimary;
  const tuftIco = rawTuft.index ? rawTuft.toNonIndexed() : rawTuft;

  for (let c = 0; c < clusterAnchors.length; c++) {
    const cl = clusterAnchors[c];
    const srcGeom = cl.isTuft ? tuftIco : primaryIco;
    const icoPosAttr = srcGeom.getAttribute('position');
    const seed = variant * 17.3 + c * 5.7;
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

      const heightRatio = clamp((py - treeHeight * 0.45) / (treeHeight * 0.55), 0, 1);
      canopyWind.push(0.28 + 0.56 * heightRatio);
      const vertAO = clamp(0.48 + 0.32 * (vy * 0.5 + 0.5) + 0.20 * heightRatio, 0.44, 1.0);
      canopyAO.push(vertAO);
      canopyEdge.push(clamp((disp - 0.78) / 0.46, 0, 1));
    }

    computeWeldedSmoothNormals(canopyPos, clusterStartVert, icoPosAttr.count, canopyNorm, clusterStartVert * 3);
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

  const frondCount = variant === 0 ? 10 : 12;
  const segs = 11;

  for (let f = 0; f < frondCount; f++) {
    const isInner = f % 2 === 1;
    const yaw = (f / frondCount) * Math.PI * 2.0 + (isInner ? 0.24 : 0.0);
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    const tierScale = isInner ? 0.84 : 1.0;
    const frondLen = (variant === 0 ? 2.15 : 2.45) * tierScale;
    const archHeight = (variant === 0 ? 1.52 : 1.78) * (isInner ? 1.06 : 0.92);
    const baseWidth = 0.36 * tierScale;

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

      // Left edge (-1), midrib (0), right edge (+1) forming V-trough frond
      const vEdges = [-1.0, 0.0, 1.0];
      for (let e = 0; e < 3; e++) {
        const u = vEdges[e];
        const lift = Math.abs(u) * 0.055;
        positions.push(cx + px * halfW * u, y + lift, cz + pz * halfW * u);
        normals.push(px * u * 0.28, 0.92, pz * u * 0.28);
        // Pass normalized frond progression t in aClusterCenter.x for smooth organic pinna shaping
        clusterCenters.push(t, 0.4, 0.0);
        windWeights.push(t * t * 0.60);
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
    // Angular cleavage flattening on 2 planes for sculptural primordial stone silhouettes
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
  private preset: QualityPresetConfig;

  private readonly bladeGeometry: THREE.BufferGeometry;
  private readonly grassMaterial: THREE.ShaderMaterial;
  private readonly grassSlots: GrassChunkSlot[] = [];

  private readonly trunkMaterials: THREE.ShaderMaterial[] = [];
  private readonly canopyMaterials: THREE.ShaderMaterial[] = [];
  private readonly fernMaterial: THREE.ShaderMaterial;
  private readonly boulderMaterial: THREE.ShaderMaterial;

  private readonly staticGeometries: THREE.BufferGeometry[] = [];
  private readonly spatialChunks: SpatialChunkEntry[] = [];
  private readonly treeAnchors: TreeAnchor[] = [];
  private readonly boulderFootprintsByChunk = new Map<number, Array<{ x: number; z: number; radiusSq: number }>>();
  private visibleChunkCount = 0;

  private disposed = false;

  constructor(
    terrainData: TerrainData,
    seedRng: SeedRNG,
    shared: SharedUniformsContext,
    preset: QualityPresetConfig
  ) {
    this.terrainData = terrainData;
    this.grassRng = seedRng.fork('grass');
    this.preset = preset;

    this.group = new THREE.Group();
    this.group.name = 'LumynsFoliage';

    // 1. Mass Instanced Grass & Riverbank Reeds (Chunk Slot Pool)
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

    // 2. Shared Foliage ShaderMaterials (Bark=0, Canopy=1, Fern=2, Boulder=3)
    const makeFoliageMaterial = (
      surfaceKind: number,
      fadeS: number,
      fadeE: number,
      side: THREE.Side,
      alphaCutout = false
    ): THREE.ShaderMaterial => {
      const uniforms: FoliageUniforms = {
        ...shared.uniforms,
        uSurfaceKind: { value: surfaceKind },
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

    const trunkMat = makeFoliageMaterial(0.0, 9000.0, 10000.0, THREE.FrontSide);
    const canopyMat = makeFoliageMaterial(1.0, 9000.0, 10000.0, THREE.DoubleSide);
    this.trunkMaterials.push(trunkMat);
    this.canopyMaterials.push(canopyMat);
    this.fernMaterial = makeFoliageMaterial(2.0, 175.0, 240.0, THREE.DoubleSide, true);
    this.boulderMaterial = makeFoliageMaterial(3.0, 9000.0, 10000.0, THREE.FrontSide);

    // 3. Populate Trees, Giant Ferns & Mossy Boulders deterministically
    this.buildTrees(seedRng.fork('trees'), trunkMat, canopyMat);
    this.buildFerns(seedRng.fork('ferns'));
    this.buildBoulders(seedRng.fork('boulders'));
  }

  public getTreeAnchors(): readonly TreeAnchor[] {
    return this.treeAnchors;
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

    applySpatialChunkDensity(this.spatialChunks, preset.grassDensityScale);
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

    // Evict out-of-range slots first & update spatial LOD instance count for active chunks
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
        const lodFactor = distSq < 6400.0 ? 1.0 : distSq < 14400.0 ? 0.56 : 0.24;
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
        if (clump <= -0.25 || !chunkRng.chance(0.75)) {
          continue;
        }
        bladeType = 1.0;
        heightMeters = chunkRng.range(1.25, 2.35) * (0.35 + 0.65 * spawnSmooth);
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
        const isTallTuft = spawnSmooth >= 0.98 && moisture > 0.50 && chunkRng.chance(0.45);
        bladeType = isTallTuft ? 0.4 : 0.0;
        const rawHeight = isTallTuft ? chunkRng.range(1.05, 1.45) : chunkRng.range(0.68, 1.15);
        heightMeters = rawHeight * (0.28 + 0.72 * spawnSmooth);
        widthScale = isTallTuft ? chunkRng.range(0.95, 1.35) : chunkRng.range(0.80, 1.25);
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

    const lodFactor = distSq < 6400.0 ? 1.0 : distSq < 14400.0 ? 0.56 : 0.24;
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

  private buildTrees(
    treeRng: SeedRNG,
    trunkMat: THREE.ShaderMaterial,
    canopyMat: THREE.ShaderMaterial
  ): void {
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
    const minSpacingSq = 10.5 * 10.5;
    const targetTrees = 340;
    const maxAttempts = 15000;
    const dummy = new THREE.Object3D();

    for (let a = 0; a < maxAttempts && this.treeAnchors.length < targetTrees; a++) {
      const wx = treeRng.range(-HALF_WORLD + 36.0, HALF_WORLD - 36.0);
      const wz = treeRng.range(-HALF_WORLD + 36.0, HALF_WORLD - 36.0);
      if (this.isInsideSpawnOrVista(wx, wz, 14.0, 88.0, 12.0)) continue;

      const waterDepth = this.terrainData.sampleWaterDepth(wx, wz);
      if (waterDepth > 0.0) continue;

      const slope = this.terrainData.sampleSlope(wx, wz);
      if (slope > 0.38) continue;

      const h = this.terrainData.sampleHeight(wx, wz);
      if (h < 1.2 || h > 72.0) continue;

      const moisture = this.terrainData.sampleMoisture(wx, wz);
      if (moisture < 0.34) continue;

      const groveScore =
        moisture * 0.78 +
        0.18 * (Math.sin(wx * 0.018 + wz * 0.013) * Math.cos(wx * 0.025 - wz * 0.019));
      if (groveScore < 0.34 && !treeRng.chance(0.18)) continue;

      const gx = clamp(Math.floor((wx + HALF_WORLD) / cellSize), 0, gridCount - 1);
      const gz = clamp(Math.floor((wz + HALF_WORLD) / cellSize), 0, gridCount - 1);
      let tooClose = false;
      for (let dz = -1; dz <= 1 && !tooClose; dz++) {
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
            if (ddx * ddx + ddz * ddz < minSpacingSq) {
              tooClose = true;
              break;
            }
          }
        }
      }
      if (tooClose) continue;

      const cellKey = gz * gridCount + gx;
      let cellList = occupied.get(cellKey);
      if (!cellList) {
        cellList = [];
        occupied.set(cellKey, cellList);
      }
      cellList.push({ x: wx, z: wz });

      const vIdx = treeRng.int(0, TREE_VARIANT_COUNT - 1);
      const scaleXZ = treeRng.range(0.88, 1.15);
      const scaleY = treeRng.range(0.88, 1.16);
      const leanX = treeRng.range(-0.04, 0.04);
      const leanZ = treeRng.range(-0.04, 0.04);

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
    }

    for (let v = 0; v < variants.length; v++) {
      const entry = variants[v];
      if (entry.matrices.length === 0) continue;

      this.spatialChunks.push(
        ...buildSpatialInstancedChunks(entry.trunkGeom, trunkMat, entry.matrices, {
          gridCount: TREE_BOULDER_CHUNK_GRID,
          maxDistance: 820.0,
          layer: 0,
          densityScale: 1.0,
          scaleByDensity: false,
          windPadding: 2.5,
          group: this.group
        }),
        ...buildSpatialInstancedChunks(entry.canopyGeom, canopyMat, entry.matrices, {
          gridCount: TREE_BOULDER_CHUNK_GRID,
          maxDistance: 820.0,
          layer: 0,
          densityScale: 1.0,
          scaleByDensity: false,
          windPadding: 2.5,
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

    const totalTarget = 4200;
    const maxAttempts = 42000;
    let totalPlaced = 0;
    const dummy = new THREE.Object3D();

    for (let a = 0; a < maxAttempts && totalPlaced < totalTarget; a++) {
      const wx = fernRng.range(-HALF_WORLD + 24.0, HALF_WORLD - 24.0);
      const wz = fernRng.range(-HALF_WORLD + 24.0, HALF_WORLD - 24.0);
      if (this.isInsideSpawnOrVista(wx, wz, 10.0, 32.0, 6.0)) continue;

      const moisture = this.terrainData.sampleMoisture(wx, wz);
      if (moisture <= 0.50) continue;

      const waterDepth = this.terrainData.sampleWaterDepth(wx, wz);
      if (waterDepth > 0.05) continue;

      const slope = this.terrainData.sampleSlope(wx, wz);
      if (slope > 0.52) continue;

      const h = this.terrainData.sampleHeight(wx, wz);
      if (h > 65.0) continue;

      const vIdx = fernRng.int(0, FERN_VARIANT_COUNT - 1);
      const sc = fernRng.range(1.05, 1.48);

      dummy.position.set(wx, h - 0.12, wz);
      dummy.rotation.set(fernRng.range(-0.08, 0.08), fernRng.range(0.0, Math.PI * 2.0), fernRng.range(-0.08, 0.08));
      dummy.scale.set(sc, sc * fernRng.range(0.9, 1.1), sc);
      dummy.updateMatrix();

      matricesPerVariant[vIdx].push(dummy.matrix.clone());
      totalPlaced++;
    }

    for (let v = 0; v < FERN_VARIANT_COUNT; v++) {
      const mats = matricesPerVariant[v];
      if (mats.length === 0) continue;
      this.spatialChunks.push(
        ...buildSpatialInstancedChunks(geoms[v], this.fernMaterial, mats, {
          gridCount: FERN_CHUNK_GRID,
          maxDistance: 250.0,
          layer: 1,
          densityScale: this.preset.grassDensityScale,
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

    for (let a = 0; a < maxAttempts && (riverbankCount < riverbankTarget || ridgeCount < ridgeTarget); a++) {
      const wx = boulderRng.range(-HALF_WORLD + 28.0, HALF_WORLD - 28.0);
      const wz = boulderRng.range(-HALF_WORLD + 28.0, HALF_WORLD - 28.0);
      if (this.isInsideSpawnOrVista(wx, wz, 14.0, 88.0, 12.0)) continue;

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
          maxDistance: 680.0,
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
    this.boulderMaterial.dispose();
    this.treeAnchors.length = 0;
    this.boulderFootprintsByChunk.clear();
  }
}
