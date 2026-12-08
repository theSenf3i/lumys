import * as THREE from 'three';
import speculativeVertGlsl from '../shaders/speculativeFlora.vert.glsl';
import speculativeFragGlsl from '../shaders/speculativeFlora.frag.glsl';
import particlesVertGlsl from '../shaders/particles.vert.glsl';
import particlesFragGlsl from '../shaders/particles.frag.glsl';
import type { QualityPresetConfig } from '../core/QualityPresets';
import type { SeedRNG } from '../core/SeedRNG';
import type { SharedUniformsContext, SharedUniformsMap } from '../core/SharedUniforms';
import type { TerrainData } from '../core/TerrainData';
import { WATER_LEVEL, WORLD_SIZE } from '../core/WorldConstants';
import { sampleTreeTrunkSurface, type TreeAnchor } from './Foliage';
import {
  applySpatialChunkDensity,
  buildSpatialInstancedChunks,
  updateSpatialChunkVisibility,
  type SpatialChunkEntry
} from './SpatialChunking';
import type { Terrain } from './Terrain';

interface SpeculativeUniforms extends SharedUniformsMap {
  uSpecKind: THREE.IUniform<number>;
  uSpecFadeStart: THREE.IUniform<number>;
  uSpecFadeEnd: THREE.IUniform<number>;
  uSpecBendable: THREE.IUniform<number>;
}

interface ParticleUniforms extends SharedUniformsMap {
  uHeightMap: THREE.IUniform<THREE.DataTexture>;
  uWaterDepthMap: THREE.IUniform<THREE.DataTexture>;
}

const HALF_WORLD = WORLD_SIZE * 0.5;
const TOTAL_PARTICLE_CAPACITY = 3400;
const SPEC_CHUNK_GRID = 6;
const SPEC_FOG_CULL_CUTOFF = 460.0;
const WATER_SPORE_MAX_DIST_SQ = 360.0 * 360.0;

interface LocalParticleBatch {
  readonly geom: THREE.InstancedBufferGeometry;
  readonly mesh: THREE.Mesh;
  readonly fullCount: number;
}

interface SporeChunkEntry {
  readonly geom: THREE.InstancedBufferGeometry;
  readonly mesh: THREE.Mesh;
  readonly worldBox: THREE.Box3;
  readonly fullCount: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function buildShelfFungusGeometry(): THREE.BufferGeometry {
  // 3 overlapping scalloped semicircular shelves protruding outward (+Z)
  const positions: number[] = [];
  const normals: number[] = [];
  const specMeta: number[] = [];
  const indices: number[] = [];

  const shelves = [
    { y: 0.0, radius: 0.24, thickness: 0.044, yaw: 0.0 },
    { y: 0.08, radius: 0.19, thickness: 0.038, yaw: 0.28 },
    { y: -0.07, radius: 0.16, thickness: 0.034, yaw: -0.26 }
  ];

  const radialSegs = 10;
  for (let s = 0; s < shelves.length; s++) {
    const sh = shelves[s];
    const cosY = Math.cos(sh.yaw);
    const sinY = Math.sin(sh.yaw);
    const baseVertex = positions.length / 3;

    // Center top & bottom vertices (aSpecMeta.x = partMask: 0.0 top cap, 1.0 bottom gills)
    positions.push(0.0, sh.y + sh.thickness * 0.5, -0.02);
    normals.push(0.0, 1.0, 0.0);
    specMeta.push(0.0, 0.15, 0.0, 0.0);

    positions.push(0.0, sh.y - sh.thickness * 0.5, -0.02);
    normals.push(0.0, -1.0, 0.0);
    specMeta.push(1.0, 0.72, 0.0, 0.0);

    // Arc vertices (-PI/2 to +PI/2 pointing +Z)
    for (let i = 0; i <= radialSegs; i++) {
      const t = i / radialSegs;
      const angle = (t - 0.5) * Math.PI;
      const scallop = 1.0 + 0.12 * Math.sin(t * Math.PI * 5.0);
      const lx = Math.sin(angle) * sh.radius * scallop;
      const lz = Math.cos(angle) * sh.radius * scallop - 0.02;
      const rx = lx * cosY + lz * sinY;
      const rz = -lx * sinY + lz * cosY;

      // Top rim
      positions.push(rx, sh.y + sh.thickness * 0.14, rz);
      normals.push(rx, 0.65, rz);
      specMeta.push(0.15, 0.42, 0.0, 0.0);

      // Bottom gill rim (high glowMask)
      positions.push(rx, sh.y - sh.thickness * 0.24, rz);
      normals.push(rx, -0.75, rz);
      specMeta.push(1.0, 1.0, 0.0, 0.0);
    }

    const topCenter = baseVertex;
    const botCenter = baseVertex + 1;
    for (let i = 0; i < radialSegs; i++) {
      const r0 = baseVertex + 2 + i * 2;
      const r1 = r0 + 2;
      // Top cap
      indices.push(topCenter, r0, r1);
      // Bottom gills
      indices.push(botCenter, r1 + 1, r0 + 1);
      // Outer rim
      indices.push(r0, r0 + 1, r1);
      indices.push(r1, r0 + 1, r1 + 1);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geom.setAttribute('aSpecMeta', new THREE.Float32BufferAttribute(specMeta, 4));
  geom.setIndex(indices);
  geom.computeVertexNormals();
  return geom;
}

function buildLuminousReedGeometry(): THREE.BufferGeometry {
  // Curved slender stalk + smooth terminal glowing lantern pod (10 radial segments)
  const positions: number[] = [];
  const normals: number[] = [];
  const specMeta: number[] = [];
  const indices: number[] = [];

  const rings = 11;
  const radialSegs = 10;
  const ringVerts = radialSegs + 1;
  const seamPairs: Array<[number, number]> = [];

  for (let r = 0; r <= rings; r++) {
    const t = r / rings;
    const y = t * 1.68;
    const archZ = t * t * 0.18;

    // Stalk tapers up to t=0.68, then swells into terminal lantern pod [0.70..1.0]
    let radius = 0.028 * (1.0 - t * 0.45);
    let glow = 0.0;
    if (t >= 0.66) {
      const podT = clamp((t - 0.66) / 0.34, 0.0, 1.0);
      const bulge = Math.sin(podT * Math.PI);
      radius = 0.022 + bulge * 0.092;
      glow = bulge * 0.96 + podT * 0.04;
    }

    const partMask = glow > 0.05 ? 0.6 : 0.0;
    seamPairs.push([r * ringVerts, r * ringVerts + radialSegs]);
    for (let s = 0; s <= radialSegs; s++) {
      const a = (s / radialSegs) * Math.PI * 2.0;
      const nx = Math.cos(a);
      const nz = Math.sin(a);
      positions.push(nx * radius, y, archZ + nz * radius);
      normals.push(nx, 0.15, nz);
      specMeta.push(partMask, glow, t * t, 0.0);
    }
  }

  for (let r = 0; r < rings; r++) {
    for (let s = 0; s < radialSegs; s++) {
      const i0 = r * ringVerts + s;
      const i1 = i0 + 1;
      const i2 = i0 + ringVerts;
      const i3 = i2 + 1;
      indices.push(i0, i2, i1);
      indices.push(i1, i2, i3);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geom.setAttribute('aSpecMeta', new THREE.Float32BufferAttribute(specMeta, 4));
  geom.setIndex(indices);
  geom.computeVertexNormals();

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
  return geom;
}

function buildSporeBlossomGeometry(): THREE.BufferGeometry {
  // Curved organic basal rosette leaves + 5 upward-facing fluted chalice petals + glowing central stamen orb
  const positions: number[] = [];
  const normals: number[] = [];
  const specMeta: number[] = [];
  const indices: number[] = [];

  // 1. Central stamen orb (partMask = 1.0)
  const orb = new THREE.IcosahedronGeometry(0.155, 1);
  const orbPos = orb.getAttribute('position');
  const orbNorm = orb.getAttribute('normal');
  const orbIdx = orb.getIndex();
  const orbBase = positions.length / 3;
  for (let i = 0; i < orbPos.count; i++) {
    positions.push(orbPos.getX(i), orbPos.getY(i) + 0.44, orbPos.getZ(i));
    normals.push(orbNorm.getX(i), orbNorm.getY(i), orbNorm.getZ(i));
    specMeta.push(1.0, 1.0, 0.16, 0.0);
  }
  if (orbIdx) {
    for (let i = 0; i < orbIdx.count; i++) {
      indices.push(orbBase + orbIdx.getX(i));
    }
  } else {
    for (let i = 0; i < orbPos.count; i++) {
      indices.push(orbBase + i);
    }
  }
  orb.dispose();

  // 2. 5 chalice petals around stamen (partMask = 0.5, upward-facing winding)
  const petalCount = 5;
  for (let p = 0; p < petalCount; p++) {
    const yaw = (p / petalCount) * Math.PI * 2.0;
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    const baseV = positions.length / 3;

    const rows = 5;
    for (let r = 0; r <= rows; r++) {
      const t = r / rows;
      const dist = 0.05 + t * 0.40;
      const y = 0.22 + Math.sin(t * Math.PI * 0.68) * 0.38;
      const halfW = 0.14 * Math.sin(clamp(t * 0.88 + 0.12, 0, 1) * Math.PI);
      const glow = 0.22 + 0.56 * (1.0 - t) + 0.32 * t * t;

      for (let edge = -1; edge <= 1; edge++) {
        const lx = edge * halfW;
        const lz = dist;
        const rx = lx * cosY + lz * sinY;
        const rz = -lx * sinY + lz * cosY;
        positions.push(rx, y + Math.abs(edge) * 0.028, rz);
        normals.push(-sinY * 0.35, 0.88, -cosY * 0.35);
        specMeta.push(0.5, glow, t * 0.28, 0.0);
      }
    }

    for (let r = 0; r < rows; r++) {
      const row0 = baseV + r * 3;
      const row1 = row0 + 3;
      indices.push(row0, row1, row0 + 1);
      indices.push(row0 + 1, row1, row1 + 1);
      indices.push(row0 + 1, row1 + 1, row0 + 2);
      indices.push(row0 + 2, row1 + 1, row1 + 2);
    }
  }

  // 3. 5 curved multi-segment basal rosette leaves (partMask = 0.0)
  for (let l = 0; l < 5; l++) {
    const yaw = ((l + 0.5) / 5) * Math.PI * 2.0;
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    const baseV = positions.length / 3;

    const leafRows = 4;
    for (let r = 0; r <= leafRows; r++) {
      const t = r / leafRows;
      const dist = 0.04 + t * 0.50;
      const y = 0.04 + Math.sin(t * Math.PI * 0.82) * 0.15 - t * t * 0.03;
      const halfW = 0.125 * Math.sin(Math.pow(clamp(t * 0.88 + 0.12, 0, 1), 0.58) * Math.PI);

      for (let edge = -1; edge <= 1; edge++) {
        const lx = edge * halfW;
        const lz = dist;
        const rx = lx * cosY + lz * sinY;
        const rz = -lx * sinY + lz * cosY;
        positions.push(rx, y + Math.abs(edge) * 0.024, rz);
        normals.push(0.0, 1.0, 0.0);
        specMeta.push(0.0, 0.0, t * 0.18, 0.0);
      }
    }

    for (let r = 0; r < leafRows; r++) {
      const row0 = baseV + r * 3;
      const row1 = row0 + 3;
      indices.push(row0, row1, row0 + 1);
      indices.push(row0 + 1, row1, row1 + 1);
      indices.push(row0 + 1, row1 + 1, row0 + 2);
      indices.push(row0 + 2, row1 + 1, row1 + 2);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geom.setAttribute('aSpecMeta', new THREE.Float32BufferAttribute(specMeta, 4));
  geom.setIndex(indices);
  geom.computeVertexNormals();
  return geom;
}

function buildWildflowerClusterGeometry(): THREE.BufferGeometry {
  // Multi-stem vibrant Kappa wildflower cluster (5 blooms per instance rising cleanly above grass)
  const positions: number[] = [];
  const normals: number[] = [];
  const specMeta: number[] = [];
  const indices: number[] = [];

  const blooms = [
    { ox: 0.0, oz: 0.0, h: 0.78, tiltX: 0.06, tiltZ: -0.04, r: 0.16 },
    { ox: 0.20, oz: 0.14, h: 0.64, tiltX: 0.16, tiltZ: 0.11, r: 0.135 },
    { ox: -0.19, oz: 0.12, h: 0.68, tiltX: -0.15, tiltZ: 0.09, r: 0.145 },
    { ox: 0.11, oz: -0.21, h: 0.56, tiltX: 0.08, tiltZ: -0.17, r: 0.125 },
    { ox: -0.14, oz: -0.16, h: 0.72, tiltX: -0.10, tiltZ: -0.12, r: 0.14 }
  ];

  for (let b = 0; b < blooms.length; b++) {
    const fl = blooms[b];
    const tipX = fl.ox + fl.tiltX;
    const tipZ = fl.oz + fl.tiltZ;
    const tipY = fl.h;

    // Slender emerald stem ribbon (crossed 2 quads, partMask = 0.0)
    const stemW = 0.022;
    for (let q = 0; q < 2; q++) {
      const ang = q * Math.PI * 0.5;
      const sx = Math.cos(ang) * stemW;
      const sz = Math.sin(ang) * stemW;
      const baseV = positions.length / 3;
      positions.push(
        fl.ox - sx, 0.0, fl.oz - sz,
        fl.ox + sx, 0.0, fl.oz + sz,
        tipX - sx * 0.65, tipY, tipZ - sz * 0.65,
        tipX + sx * 0.65, tipY, tipZ + sz * 0.65
      );
      for (let v = 0; v < 4; v++) {
        normals.push(-Math.sin(ang), 0.35, Math.cos(ang));
      }
      specMeta.push(
        0.0, 0.0, 0.0, 0.0,
        0.0, 0.0, 0.0, 0.0,
        0.0, 0.0, 0.85, 0.0,
        0.0, 0.0, 0.85, 0.0
      );
      indices.push(baseV, baseV + 1, baseV + 2, baseV + 1, baseV + 3, baseV + 2);
    }

    // 5 sculptural cupped petals around flower head (partMask = 0.55)
    const petalCount = 5;
    for (let p = 0; p < petalCount; p++) {
      const yaw = (p / petalCount) * Math.PI * 2.0 + b * 0.7;
      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);
      const pBase = positions.length / 3;
      const pxMid = tipX + cosY * fl.r * 0.55;
      const pzMid = tipZ + sinY * fl.r * 0.55;
      const pxTip = tipX + cosY * fl.r;
      const pzTip = tipZ + sinY * fl.r;
      const perpX = -sinY * fl.r * 0.36;
      const perpZ = cosY * fl.r * 0.36;

      positions.push(
        tipX, tipY - 0.01, tipZ,
        pxMid - perpX, tipY + 0.045, pzMid - perpZ,
        pxMid + perpX, tipY + 0.045, pzMid + perpZ,
        pxTip, tipY + 0.085, pzTip
      );
      normals.push(
        0.0, 1.0, 0.0,
        cosY * 0.25, 0.96, sinY * 0.25,
        cosY * 0.25, 0.96, sinY * 0.25,
        cosY * 0.35, 0.92, sinY * 0.35
      );
      specMeta.push(
        0.95, 0.45, 0.90, 0.0,
        0.55, 0.80, 0.95, 0.0,
        0.55, 0.80, 0.95, 0.0,
        0.55, 1.00, 1.00, 0.0
      );
      indices.push(pBase, pBase + 1, pBase + 2, pBase + 1, pBase + 3, pBase + 2);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geom.setAttribute('aSpecMeta', new THREE.Float32BufferAttribute(specMeta, 4));
  geom.setIndex(indices);
  geom.computeVertexNormals();
  return geom;
}

function buildWaterLilyGeometry(): THREE.BufferGeometry {
  // Vivid emerald floating lily pads + pale-pink/white Kappa pointed lotus flower (extra_t382s)
  const positions: number[] = [];
  const normals: number[] = [];
  const specMeta: number[] = [];
  const indices: number[] = [];

  const pads = [
    { ox: 0.0, oz: 0.0, r: 0.46, notchAngle: 0.4, y: 0.016 },
    { ox: 0.56, oz: 0.28, r: 0.34, notchAngle: 2.3, y: 0.012 },
    { ox: -0.44, oz: 0.38, r: 0.29, notchAngle: 4.5, y: 0.014 }
  ];

  // 1. Notched emerald lily pads (partMask = 0.0)
  const padSegs = 12;
  for (let p = 0; p < pads.length; p++) {
    const pad = pads[p];
    const centerIdx = positions.length / 3;
    positions.push(pad.ox, pad.y, pad.oz);
    normals.push(0.0, 1.0, 0.0);
    specMeta.push(0.0, 0.2, 0.05, 0.0);

    const span = Math.PI * 1.84;
    for (let i = 0; i <= padSegs; i++) {
      const a = pad.notchAngle + (i / padSegs) * span;
      const rad = pad.r * (0.96 + 0.05 * Math.sin(a * 3.0));
      positions.push(pad.ox + Math.cos(a) * rad, pad.y + 0.012, pad.oz + Math.sin(a) * rad);
      normals.push(0.0, 1.0, 0.0);
      specMeta.push(0.0, 0.85, 0.08, 0.0);
    }
    for (let i = 0; i < padSegs; i++) {
      indices.push(centerIdx, centerIdx + 1 + i + 1, centerIdx + 1 + i);
    }
  }

  // 2. Two-tier pointed Kappa lotus blossom resting on the main pad (partMask = 0.65 petals, 1.0 golden core)
  const tiers = [
    { count: 8, rad: 0.26, lift: 0.13, phase: 0.0 },
    { count: 6, rad: 0.17, lift: 0.21, phase: 0.32 }
  ];
  for (let t = 0; t < tiers.length; t++) {
    const tier = tiers[t];
    for (let i = 0; i < tier.count; i++) {
      const yaw = (i / tier.count) * Math.PI * 2.0 + tier.phase;
      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);
      const perpX = -sinY * tier.rad * 0.28;
      const perpZ = cosY * tier.rad * 0.28;
      const bV = positions.length / 3;
      const midR = tier.rad * 0.52;

      positions.push(
        0.0, 0.04, 0.0,
        cosY * midR - perpX, 0.05 + tier.lift * 0.45, sinY * midR - perpZ,
        cosY * midR + perpX, 0.05 + tier.lift * 0.45, sinY * midR + perpZ,
        cosY * tier.rad, 0.05 + tier.lift, sinY * tier.rad
      );
      normals.push(
        0.0, 1.0, 0.0,
        cosY * 0.35, 0.92, sinY * 0.35,
        cosY * 0.35, 0.92, sinY * 0.35,
        cosY * 0.45, 0.88, sinY * 0.45
      );
      specMeta.push(
        1.0, 0.35, 0.10, 0.0,
        0.65, 0.72, 0.14, 0.0,
        0.65, 0.72, 0.14, 0.0,
        0.65, 1.00, 0.18, 0.0
      );
      indices.push(bV, bV + 2, bV + 1, bV + 1, bV + 2, bV + 3);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geom.setAttribute('aSpecMeta', new THREE.Float32BufferAttribute(specMeta, 4));
  geom.setIndex(indices);
  geom.computeVertexNormals();
  return geom;
}

function buildParticleGeometry(): THREE.InstancedBufferGeometry {
  const geom = new THREE.InstancedBufferGeometry();
  const quadPositions = new Float32Array([
    -0.5, -0.5, 0.0,
     0.5, -0.5, 0.0,
     0.5,  0.5, 0.0,
    -0.5,  0.5, 0.0
  ]);
  const quadUVs = new Float32Array([
    -1.0, -1.0,
     1.0, -1.0,
     1.0,  1.0,
    -1.0,  1.0
  ]);
  geom.setAttribute('position', new THREE.BufferAttribute(quadPositions, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(quadUVs, 2));
  geom.setIndex([0, 1, 2, 0, 2, 3]);
  return geom;
}

function createParticleQuadGeometry(
  pData: Float32Array,
  pParams: Float32Array,
  boundingSphere: THREE.Sphere
): THREE.InstancedBufferGeometry {
  const geom = buildParticleGeometry();
  geom.setAttribute('aParticleData', new THREE.InstancedBufferAttribute(pData, 4));
  geom.setAttribute('aParticleParams', new THREE.InstancedBufferAttribute(pParams, 4));
  geom.boundingSphere = boundingSphere;
  return geom;
}

export class SpeculativeFlora {
  public readonly group: THREE.Group;

  private readonly shared: SharedUniformsContext;
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.ShaderMaterial[] = [];
  private readonly spatialChunks: SpatialChunkEntry[] = [];
  private readonly particleGeometries: THREE.InstancedBufferGeometry[] = [];
  private pollenBatch: LocalParticleBatch | null = null;
  private fireflyBatch: LocalParticleBatch | null = null;
  private readonly sporeChunks: SporeChunkEntry[] = [];
  private visibleChunkCount = 0;

  private disposed = false;

  constructor(
    terrainData: TerrainData,
    terrain: Terrain,
    treeAnchors: readonly TreeAnchor[],
    seedRng: SeedRNG,
    shared: SharedUniformsContext,
    preset: QualityPresetConfig
  ) {
    this.shared = shared;
    this.group = new THREE.Group();
    this.group.name = 'LumynsSpeculativeFlora';

    const makeSpecMat = (
      kind: number,
      fadeStart: number,
      fadeEnd: number,
      bendable: boolean,
      side: THREE.Side
    ): THREE.ShaderMaterial => {
      const uniforms: SpeculativeUniforms = {
        ...shared.uniforms,
        uSpecKind: { value: kind },
        uSpecFadeStart: { value: fadeStart },
        uSpecFadeEnd: { value: fadeEnd },
        uSpecBendable: { value: bendable ? 1.0 : 0.0 }
      };
      const mat = new THREE.ShaderMaterial({
        uniforms,
        vertexShader: speculativeVertGlsl,
        fragmentShader: speculativeFragGlsl,
        side,
        transparent: false,
        depthWrite: true
      });
      this.materials.push(mat);
      return mat;
    };

    this.buildTreeFungi(treeAnchors, seedRng.fork('fungi'), makeSpecMat(0.0, 240.0, 340.0, false, THREE.DoubleSide), preset);
    this.buildLuminousReeds(terrainData, seedRng.fork('reeds'), makeSpecMat(1.0, 290.0, 410.0, true, THREE.FrontSide), preset);
    this.buildSporeBlossoms(terrainData, seedRng.fork('blossoms'), makeSpecMat(2.0, 270.0, 385.0, false, THREE.DoubleSide), preset);
    this.buildWildflowerClusters(terrainData, seedRng.fork('wildflowers'), makeSpecMat(3.0, 175.0, 275.0, true, THREE.DoubleSide), preset);
    this.buildWaterLilies(terrainData, seedRng.fork('water-lilies'), makeSpecMat(4.0, 195.0, 310.0, false, THREE.DoubleSide), preset);

    // GPU Atmospheric Particles (borrowed read-only height & waterDepth textures from Terrain)
    this.buildAtmosphericParticles(terrainData, terrain, seedRng.fork('particles'), shared, preset);
  }

  private createSpecInstancedMesh(
    baseGeom: THREE.BufferGeometry,
    material: THREE.ShaderMaterial,
    matrices: THREE.Matrix4[],
    preset: QualityPresetConfig,
    scaleByDensity: boolean,
    maxDistance: number,
    windPadding: number
  ): void {
    if (matrices.length === 0) {
      baseGeom.dispose();
      return;
    }

    this.geometries.push(baseGeom);
    this.spatialChunks.push(
      ...buildSpatialInstancedChunks(baseGeom, material, matrices, {
        gridCount: SPEC_CHUNK_GRID,
        maxDistance: Math.min(maxDistance, SPEC_FOG_CULL_CUTOFF),
        layer: 1,
        densityScale: preset.grassDensityScale,
        scaleByDensity,
        windPadding,
        group: this.group
      })
    );
  }

  private buildTreeFungi(
    treeAnchors: readonly TreeAnchor[],
    rng: SeedRNG,
    material: THREE.ShaderMaterial,
    preset: QualityPresetConfig
  ): void {
    const baseGeom = buildShelfFungusGeometry();
    const matrices: THREE.Matrix4[] = [];
    const dummy = new THREE.Object3D();
    const worldPos = new THREE.Vector3();
    const worldOutward = new THREE.Vector3();
    const normalMat = new THREE.Matrix3();

    for (let i = 0; i < treeAnchors.length; i++) {
      const anchor = treeAnchors[i];
      if (!rng.chance(0.58)) continue;

      const count = rng.int(2, 5);
      for (let k = 0; k < count; k++) {
        const t = rng.range(0.14, 0.60);
        const azimuth = rng.range(0.0, Math.PI * 2.0);
        const { localPos, localOutward } = sampleTreeTrunkSurface(anchor.trunkProfile, t, azimuth, 0.86);

        worldPos.copy(localPos).applyMatrix4(anchor.matrix);
        normalMat.getNormalMatrix(anchor.matrix);
        worldOutward.copy(localOutward).applyMatrix3(normalMat).normalize();

        const outwardYaw = Math.atan2(worldOutward.x, worldOutward.z);
        dummy.position.copy(worldPos);
        dummy.rotation.set(rng.range(-0.06, 0.06), outwardYaw, rng.range(-0.06, 0.06));
        const sc = rng.range(0.75, 1.35);
        dummy.scale.set(sc, sc, sc);
        dummy.updateMatrix();

        matrices.push(dummy.matrix.clone());
      }
    }

    this.createSpecInstancedMesh(baseGeom, material, matrices, preset, false, 350.0, 0.5);
  }

  private buildLuminousReeds(
    terrainData: TerrainData,
    rng: SeedRNG,
    material: THREE.ShaderMaterial,
    preset: QualityPresetConfig
  ): void {
    const baseGeom = buildLuminousReedGeometry();
    const matrices: THREE.Matrix4[] = [];
    const target = 1550;
    const sp = terrainData.spawnPoint;
    const dummy = new THREE.Object3D();
    const riverNodes = terrainData.riverPath;
    const lake = terrainData.deepWaterZone;

    const vDx = sp.lookAtX - sp.x;
    const vDz = sp.lookAtZ - sp.z;
    const vLen = Math.max(1e-4, Math.hypot(vDx, vDz));
    const vistaDirX = vDx / vLen;
    const vistaDirZ = vDz / vLen;

    const tryPlaceReed = (wx: number, wz: number, scMin = 0.90, scMax = 1.42): boolean => {
      if (Math.abs(wx) > HALF_WORLD - 28.0 || Math.abs(wz) > HALF_WORLD - 28.0) return false;
      const dx = wx - sp.x;
      const dz = wz - sp.z;
      if (dx * dx + dz * dz < 64.0) return false;
      const slope = terrainData.sampleSlope(wx, wz);
      if (slope > 0.42) return false;
      const waterDepth = terrainData.sampleWaterDepth(wx, wz);
      const moisture = terrainData.sampleMoisture(wx, wz);
      const valid =
        (waterDepth >= 0.01 && waterDepth <= 0.50) ||
        (waterDepth >= 0.0 && waterDepth <= 0.50 && moisture > 0.72);
      if (!valid) return false;
      const h = terrainData.sampleHeight(wx, wz);
      const sc = rng.range(scMin, scMax);
      dummy.position.set(wx, h - 0.05, wz);
      dummy.rotation.set(rng.range(0.02, 0.12), rng.range(0.0, Math.PI * 2.0), 0.0);
      dummy.scale.set(sc, sc * rng.range(0.94, 1.22), sc);
      dummy.updateMatrix();
      matrices.push(dummy.matrix.clone());
      return true;
    };

    // Pass 0: Organic shoreline reed colonies along mid-distance river/lake segments visible from spawn overlook
    const vistaQuota = Math.floor(target * 0.36);
    for (let c = 0; c < 420 && matrices.length < vistaQuota; c++) {
      let cx = 0.0;
      let cz = 0.0;
      if (riverNodes.length > 0 && rng.chance(0.78)) {
        const node = rng.pick(riverNodes);
        const angle = rng.range(0.0, Math.PI * 2.0);
        const offset = node.width * rng.range(0.30, 0.64);
        cx = node.x + Math.cos(angle) * offset;
        cz = node.z + Math.sin(angle) * offset;
      } else {
        const angle = rng.range(0.0, Math.PI * 2.0);
        const radial = rng.range(0.74, 1.05);
        cx = lake.centerX + Math.cos(angle) * lake.radiusX * radial;
        cz = lake.centerZ + Math.sin(angle) * lake.radiusZ * radial;
      }
      const dx = cx - sp.x;
      const dz = cz - sp.z;
      const dist = Math.hypot(dx, dz);
      const along = dx * vistaDirX + dz * vistaDirZ;
      if (dist < 42.0 || dist > 365.0 || along < 24.0) continue;

      const colonyCount = rng.int(5, 11);
      for (let k = 0; k < colonyCount && matrices.length < vistaQuota; k++) {
        const a = rng.range(0.0, Math.PI * 2.0);
        const r = rng.range(0.4, 4.8);
        tryPlaceReed(cx + Math.cos(a) * r, cz + Math.sin(a) * r, 0.96, 1.48);
      }
    }

    // Pass 1: Strongly bias toward actual shallow water & shoreline margins along river + lake
    const shoreAttempts = 28000;
    for (let a = 0; a < shoreAttempts && matrices.length < target; a++) {
      let wx = 0.0;
      let wz = 0.0;
      if (riverNodes.length > 0 && rng.chance(0.76)) {
        const node = rng.pick(riverNodes);
        const angle = rng.range(0.0, Math.PI * 2.0);
        const offset = node.width * rng.range(0.28, 0.62);
        wx = node.x + Math.cos(angle) * offset;
        wz = node.z + Math.sin(angle) * offset;
      } else {
        const angle = rng.range(0.0, Math.PI * 2.0);
        const radial = rng.range(0.74, 1.06);
        wx = lake.centerX + Math.cos(angle) * lake.radiusX * radial;
        wz = lake.centerZ + Math.sin(angle) * lake.radiusZ * radial;
      }
      tryPlaceReed(wx, wz, 0.85, 1.35);
    }

    // Pass 2: Fill any remaining quota across shallow water or immediate wet riverbank (moisture > 0.72)
    const fallbackAttempts = 18000;
    for (let a = 0; a < fallbackAttempts && matrices.length < target; a++) {
      const wx = rng.range(-HALF_WORLD + 28.0, HALF_WORLD - 28.0);
      const wz = rng.range(-HALF_WORLD + 28.0, HALF_WORLD - 28.0);
      tryPlaceReed(wx, wz, 0.85, 1.35);
    }

    this.createSpecInstancedMesh(baseGeom, material, matrices, preset, true, 445.0, 1.0);
  }

  private buildSporeBlossoms(
    terrainData: TerrainData,
    rng: SeedRNG,
    material: THREE.ShaderMaterial,
    preset: QualityPresetConfig
  ): void {
    const baseGeom = buildSporeBlossomGeometry();
    const matrices: THREE.Matrix4[] = [];
    const target = 1150;
    const sp = terrainData.spawnPoint;
    const dummy = new THREE.Object3D();

    const vDx = sp.lookAtX - sp.x;
    const vDz = sp.lookAtZ - sp.z;
    const vLen = Math.max(1e-4, Math.hypot(vDx, vDz));
    const vistaDirX = vDx / vLen;
    const vistaDirZ = vDz / vLen;
    const vistaPerpX = -vistaDirZ;
    const vistaPerpZ = vistaDirX;

    const tryPlaceBlossom = (
      wx: number,
      wz: number,
      minMoisture: number,
      maxHeight: number,
      scMin = 0.82,
      scMax = 1.38
    ): boolean => {
      if (Math.abs(wx) > HALF_WORLD - 28.0 || Math.abs(wz) > HALF_WORLD - 28.0) return false;
      const dx = wx - sp.x;
      const dz = wz - sp.z;
      if (dx * dx + dz * dz < 64.0) return false;
      const waterDepth = terrainData.sampleWaterDepth(wx, wz);
      if (waterDepth > 0.02) return false;
      const slope = terrainData.sampleSlope(wx, wz);
      if (slope > 0.36) return false;
      const moisture = terrainData.sampleMoisture(wx, wz);
      if (moisture <= minMoisture) return false;
      const h = terrainData.sampleHeight(wx, wz);
      if (h > maxHeight) return false;

      const sc = rng.range(scMin, scMax);
      dummy.position.set(wx, h - 0.04, wz);
      dummy.rotation.set(
        rng.range(-0.08, 0.08),
        rng.range(0.0, Math.PI * 2.0),
        rng.range(-0.08, 0.08)
      );
      dummy.scale.set(sc, sc, sc);
      dummy.updateMatrix();
      matrices.push(dummy.matrix.clone());
      return true;
    };

    // Pass 0: Clustered meadow & riverbank spore-blossom colonies along mid-distance overlook vista
    const vistaBlossomQuota = Math.floor(target * 0.34);
    for (let c = 0; c < 380 && matrices.length < vistaBlossomQuota; c++) {
      const fwdDist = rng.range(30.0, 320.0);
      const latSpread = 22.0 + fwdDist * 0.58;
      const latOffset = rng.range(-latSpread, latSpread);
      const cx = sp.x + vistaDirX * fwdDist + vistaPerpX * latOffset;
      const cz = sp.z + vistaDirZ * fwdDist + vistaPerpZ * latOffset;

      if (Math.abs(cx) > HALF_WORLD - 32.0 || Math.abs(cz) > HALF_WORLD - 32.0) continue;
      if (terrainData.sampleWaterDepth(cx, cz) > 0.02) continue;
      if (terrainData.sampleSlope(cx, cz) > 0.34) continue;
      if (terrainData.sampleMoisture(cx, cz) <= 0.38) continue;
      if (terrainData.sampleHeight(cx, cz) > 64.0) continue;

      const clusterCount = rng.int(6, 13);
      for (let k = 0; k < clusterCount && matrices.length < vistaBlossomQuota; k++) {
        const a = rng.range(0.0, Math.PI * 2.0);
        const r = rng.range(0.6, 7.5);
        tryPlaceBlossom(cx + Math.cos(a) * r, cz + Math.sin(a) * r, 0.36, 65.0, 0.92, 1.48);
      }
    }

    // Pass 1: Valley-wide meadow/riverbank clusters + scattered blossoms
    const maxAttempts = 34000;
    for (let a = 0; a < maxAttempts && matrices.length < target; a++) {
      const wx = rng.range(-HALF_WORLD + 28.0, HALF_WORLD - 28.0);
      const wz = rng.range(-HALF_WORLD + 28.0, HALF_WORLD - 28.0);
      if (tryPlaceBlossom(wx, wz, 0.48, 56.0, 0.82, 1.38) && rng.chance(0.45)) {
        const neighbors = rng.int(2, 5);
        for (let n = 0; n < neighbors && matrices.length < target; n++) {
          const ang = rng.range(0.0, Math.PI * 2.0);
          const rad = rng.range(1.0, 5.5);
          tryPlaceBlossom(wx + Math.cos(ang) * rad, wz + Math.sin(ang) * rad, 0.44, 58.0, 0.82, 1.40);
        }
      }
    }

    this.createSpecInstancedMesh(baseGeom, material, matrices, preset, true, 395.0, 0.6);
  }

  private buildWildflowerClusters(
    terrainData: TerrainData,
    rng: SeedRNG,
    material: THREE.ShaderMaterial,
    preset: QualityPresetConfig
  ): void {
    const baseGeom = buildWildflowerClusterGeometry();
    const matrices: THREE.Matrix4[] = [];
    const target = 2400;
    const sp = terrainData.spawnPoint;
    const dummy = new THREE.Object3D();

    const vDx = sp.lookAtX - sp.x;
    const vDz = sp.lookAtZ - sp.z;
    const vLen = Math.max(1e-4, Math.hypot(vDx, vDz));
    const vistaDirX = vDx / vLen;
    const vistaDirZ = vDz / vLen;
    const vistaPerpX = -vistaDirZ;
    const vistaPerpZ = vistaDirX;

    const tryPlaceFlower = (wx: number, wz: number, scMin = 0.85, scMax = 1.42): boolean => {
      if (Math.abs(wx) > HALF_WORLD - 40.0 || Math.abs(wz) > HALF_WORLD - 40.0) return false;
      const dx = wx - sp.x;
      const dz = wz - sp.z;
      // Keep immediate spawn underfoot clear while framing foreground/midground meadows richly
      if (dx * dx + dz * dz < 28.0) return false;
      if (terrainData.sampleWaterDepth(wx, wz) > 0.01) return false;
      if (terrainData.sampleSlope(wx, wz) > 0.30) return false;
      const h = terrainData.sampleHeight(wx, wz);
      if (h < 0.35 || h > 64.0) return false;

      const sc = rng.range(scMin, scMax);
      dummy.position.set(wx, h - 0.03, wz);
      dummy.rotation.set(rng.range(-0.08, 0.08), rng.range(0.0, Math.PI * 2.0), rng.range(-0.08, 0.08));
      dummy.scale.set(sc, sc * rng.range(0.92, 1.15), sc);
      dummy.updateMatrix();
      matrices.push(dummy.matrix.clone());
      return true;
    };

    // Pass 0: Rich wildflower clusters weaving across foreground-to-midground overlook meadows & banks
    const vistaQuota = Math.floor(target * 0.42);
    for (let c = 0; c < 460 && matrices.length < vistaQuota; c++) {
      const fwdDist = rng.range(7.0, 210.0);
      const latSpread = 12.0 + fwdDist * 0.65;
      const latOffset = rng.range(-latSpread, latSpread);
      const cx = sp.x + vistaDirX * fwdDist + vistaPerpX * latOffset;
      const cz = sp.z + vistaDirZ * fwdDist + vistaPerpZ * latOffset;

      if (terrainData.sampleWaterDepth(cx, cz) > 0.01) continue;
      if (terrainData.sampleSlope(cx, cz) > 0.28) continue;
      if (terrainData.sampleHeight(cx, cz) > 58.0) continue;

      const count = rng.int(5, 11);
      for (let k = 0; k < count && matrices.length < vistaQuota; k++) {
        const a = rng.range(0.0, Math.PI * 2.0);
        const r = rng.range(0.4, 5.2);
        tryPlaceFlower(cx + Math.cos(a) * r, cz + Math.sin(a) * r, 0.90, 1.48);
      }
    }

    // Pass 1: Valley-wide meadow and riverbank flower clusters
    const riverNodes = terrainData.riverPath;
    for (let a = 0; a < 24000 && matrices.length < target; a++) {
      let wx = 0.0;
      let wz = 0.0;
      if (riverNodes.length > 0 && rng.chance(0.48)) {
        const node = rng.pick(riverNodes);
        const ang = rng.range(0.0, Math.PI * 2.0);
        const off = node.width * rng.range(0.55, 1.45);
        wx = node.x + Math.cos(ang) * off;
        wz = node.z + Math.sin(ang) * off;
      } else {
        wx = rng.range(-740.0, 740.0);
        wz = rng.range(-740.0, 740.0);
      }
      if (tryPlaceFlower(wx, wz) && rng.chance(0.58)) {
        const cluster = rng.int(3, 7);
        for (let n = 0; n < cluster && matrices.length < target; n++) {
          const ang = rng.range(0.0, Math.PI * 2.0);
          const rad = rng.range(0.5, 4.4);
          tryPlaceFlower(wx + Math.cos(ang) * rad, wz + Math.sin(ang) * rad);
        }
      }
    }

    this.createSpecInstancedMesh(baseGeom, material, matrices, preset, true, 285.0, 0.8);
  }

  private buildWaterLilies(
    terrainData: TerrainData,
    rng: SeedRNG,
    material: THREE.ShaderMaterial,
    preset: QualityPresetConfig
  ): void {
    const baseGeom = buildWaterLilyGeometry();
    const matrices: THREE.Matrix4[] = [];
    const target = 1150;
    const dummy = new THREE.Object3D();
    const lake = terrainData.deepWaterZone;
    const riverNodes = terrainData.riverPath;

    const tryPlaceLily = (wx: number, wz: number): boolean => {
      if (Math.abs(wx) > 760.0 || Math.abs(wz) > 760.0) return false;
      const depth = terrainData.sampleWaterDepth(wx, wz);
      // Calm shallow margins only (0.12..1.10m), strictly avoiding deep Thaumas lake center
      if (depth < 0.12 || depth > 1.10) return false;
      const ldx = (wx - lake.centerX) / Math.max(1.0, lake.radiusX);
      const ldz = (wz - lake.centerZ) / Math.max(1.0, lake.radiusZ);
      if (Math.hypot(ldx, ldz) < 0.72) return false;

      const sc = rng.range(0.95, 1.65);
      dummy.position.set(wx, WATER_LEVEL + 0.015, wz);
      dummy.rotation.set(0.0, rng.range(0.0, Math.PI * 2.0), 0.0);
      dummy.scale.set(sc, sc, sc);
      dummy.updateMatrix();
      matrices.push(dummy.matrix.clone());
      return true;
    };

    // Pass 0: Dedicated serene lake-margin lily colonies ringing calm shallow lake edges
    const lakeQuota = Math.floor(target * 0.55);
    for (let attempt = 0; attempt < 18000 && matrices.length < lakeQuota; attempt++) {
      const ang = rng.range(0.0, Math.PI * 2.0);
      const rad = rng.range(0.84, 1.52);
      const wx = lake.centerX + Math.cos(ang) * lake.radiusX * rad;
      const wz = lake.centerZ + Math.sin(ang) * lake.radiusZ * rad;
      if (tryPlaceLily(wx, wz)) {
        const clump = rng.int(3, 7);
        for (let k = 0; k < clump && matrices.length < lakeQuota; k++) {
          const a = rng.range(0.0, Math.PI * 2.0);
          const r = rng.range(0.8, 3.8);
          tryPlaceLily(wx + Math.cos(a) * r, wz + Math.sin(a) * r);
        }
      }
    }

    // Pass 1: Calm shallow river-margin lily colonies
    for (let attempt = 0; attempt < 22000 && matrices.length < target; attempt++) {
      let wx = 0.0;
      let wz = 0.0;
      if (riverNodes.length > 0 && rng.chance(0.75)) {
        const node = rng.pick(riverNodes);
        const ang = rng.range(0.0, Math.PI * 2.0);
        const off = node.width * rng.range(0.32, 0.56);
        wx = node.x + Math.cos(ang) * off;
        wz = node.z + Math.sin(ang) * off;
      } else {
        const ang = rng.range(0.0, Math.PI * 2.0);
        const rad = rng.range(0.84, 1.50);
        wx = lake.centerX + Math.cos(ang) * lake.radiusX * rad;
        wz = lake.centerZ + Math.sin(ang) * lake.radiusZ * rad;
      }
      if (tryPlaceLily(wx, wz) && rng.chance(0.56)) {
        const clump = rng.int(2, 5);
        for (let k = 0; k < clump && matrices.length < target; k++) {
          const a = rng.range(0.0, Math.PI * 2.0);
          const r = rng.range(0.9, 3.6);
          tryPlaceLily(wx + Math.cos(a) * r, wz + Math.sin(a) * r);
        }
      }
    }

    this.createSpecInstancedMesh(baseGeom, material, matrices, preset, true, 320.0, 0.6);
  }

  private buildAtmosphericParticles(
    terrainData: TerrainData,
    terrain: Terrain,
    rng: SeedRNG,
    shared: SharedUniformsContext,
    preset: QualityPresetConfig
  ): void {
    // Pre-collect shoreline positions for Kind 2 (rising nocturnal luminescent spores near water)
    const shoreAnchors: Array<{ x: number; z: number }> = [];
    const riverNodes = terrainData.riverPath;
    for (let attempt = 0; attempt < 9000 && shoreAnchors.length < 900; attempt++) {
      let wx = 0.0;
      let wz = 0.0;
      if (riverNodes.length > 0 && rng.chance(0.72)) {
        const node = rng.pick(riverNodes);
        const side = rng.chance(0.5) ? 1.0 : -1.0;
        const angle = rng.range(0.0, Math.PI * 2.0);
        const offset = node.width * rng.range(0.32, 0.65);
        wx = node.x + Math.cos(angle) * offset * side;
        wz = node.z + Math.sin(angle) * offset * side;
      } else {
        const lake = terrainData.deepWaterZone;
        const angle = rng.range(0.0, Math.PI * 2.0);
        wx = lake.centerX + Math.cos(angle) * lake.radiusX * rng.range(0.78, 1.08);
        wz = lake.centerZ + Math.sin(angle) * lake.radiusZ * rng.range(0.78, 1.08);
      }

      if (Math.abs(wx) > HALF_WORLD - 16.0 || Math.abs(wz) > HALF_WORLD - 16.0) continue;
      const wDepth = terrainData.sampleWaterDepth(wx, wz);
      const moisture = terrainData.sampleMoisture(wx, wz);
      if (wDepth <= 0.65 && (wDepth > 0.0 || moisture > 0.65)) {
        shoreAnchors.push({ x: wx, z: wz });
      }
    }

    const pollenData: number[] = [];
    const pollenParams: number[] = [];
    const fireflyData: number[] = [];
    const fireflyParams: number[] = [];
    const sporeBuckets = new Map<
      number,
      {
        data: number[];
        params: number[];
        minX: number;
        maxX: number;
        minY: number;
        maxY: number;
        minZ: number;
        maxZ: number;
      }
    >();
    const cellSize = WORLD_SIZE / SPEC_CHUNK_GRID;

    // Interleave 9 pollen (45%), 6 fireflies (30%), 5 water spores (25%) per 20-particle block
    for (let i = 0; i < TOTAL_PARTICLE_CAPACITY; i++) {
      const slotMod = i % 20;
      let kind = 0.0;
      if (slotMod >= 9 && slotMod < 15) {
        kind = 1.0;
      } else if (slotMod >= 15) {
        kind = 2.0;
      }

      if (kind === 0.0) {
        pollenData.push(rng.range(0.0, 96.0), rng.range(0.0, 96.0), rng.next(), 0.0);
        pollenParams.push(rng.range(0.052, 0.092), rng.range(0.65, 1.35), rng.next(), rng.next());
      } else if (kind === 1.0) {
        fireflyData.push(rng.range(0.0, 104.0), rng.range(0.0, 104.0), rng.next(), 1.0);
        fireflyParams.push(rng.range(0.044, 0.086), rng.range(0.70, 1.45), rng.next(), rng.next());
      } else {
        const anchor =
          shoreAnchors.length > 0
            ? shoreAnchors[i % shoreAnchors.length]
            : { x: terrainData.deepWaterZone.centerX, z: terrainData.deepWaterZone.centerZ };
        const sx = anchor.x + rng.range(-3.5, 3.5);
        const sz = anchor.z + rng.range(-3.5, 3.5);
        const phase = rng.next();
        const sizeM = rng.range(0.036, 0.072);
        const speed = rng.range(0.75, 1.35);
        const hueMix = rng.next();
        const heightSeed = rng.next();

        const gx = Math.max(0, Math.min(SPEC_CHUNK_GRID - 1, Math.floor((sx + HALF_WORLD) / cellSize)));
        const gz = Math.max(0, Math.min(SPEC_CHUNK_GRID - 1, Math.floor((sz + HALF_WORLD) / cellSize)));
        const key = gz * SPEC_CHUNK_GRID + gx;
        let bucket = sporeBuckets.get(key);
        if (!bucket) {
          bucket = {
            data: [],
            params: [],
            minX: sx,
            maxX: sx,
            minY: Number.POSITIVE_INFINITY,
            maxY: Number.NEGATIVE_INFINITY,
            minZ: sz,
            maxZ: sz
          };
          sporeBuckets.set(key, bucket);
        }
        const groundY = Math.max(terrainData.sampleHeight(sx, sz), WATER_LEVEL);
        bucket.data.push(sx, sz, phase, 2.0);
        bucket.params.push(sizeM, speed, hueMix, heightSeed);
        if (sx < bucket.minX) bucket.minX = sx;
        if (sx > bucket.maxX) bucket.maxX = sx;
        if (sz < bucket.minZ) bucket.minZ = sz;
        if (sz > bucket.maxZ) bucket.maxZ = sz;
        if (groundY < bucket.minY) bucket.minY = groundY;
        if (groundY + 7.5 > bucket.maxY) bucket.maxY = groundY + 7.5;
      }
    }

    const uniforms: ParticleUniforms = {
      ...shared.uniforms,
      uHeightMap: { value: terrain.getHeightTexture() },
      uWaterDepthMap: { value: terrain.getWaterDepthTexture() }
    };

    const particleMat = new THREE.ShaderMaterial({
      uniforms,
      vertexShader: particlesVertGlsl,
      fragmentShader: particlesFragGlsl,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide
    });
    this.materials.push(particleMat);

    const sp = terrainData.spawnPoint;
    if (pollenData.length > 0) {
      const fullCount = pollenData.length / 4;
      const geom = createParticleQuadGeometry(
        new Float32Array(pollenData),
        new Float32Array(pollenParams),
        new THREE.Sphere(new THREE.Vector3(sp.x, sp.y + 4.0, sp.z), 85.0)
      );
      geom.instanceCount = Math.floor(fullCount * preset.grassDensityScale);
      this.particleGeometries.push(geom);

      const mesh = new THREE.Mesh(geom, particleMat);
      mesh.layers.set(1);
      mesh.frustumCulled = true;
      mesh.renderOrder = 5;
      this.group.add(mesh);
      this.pollenBatch = { geom, mesh, fullCount };
    }

    if (fireflyData.length > 0) {
      const fullCount = fireflyData.length / 4;
      const geom = createParticleQuadGeometry(
        new Float32Array(fireflyData),
        new Float32Array(fireflyParams),
        new THREE.Sphere(new THREE.Vector3(sp.x, sp.y + 4.0, sp.z), 92.0)
      );
      geom.instanceCount = Math.floor(fullCount * preset.grassDensityScale);
      this.particleGeometries.push(geom);

      const mesh = new THREE.Mesh(geom, particleMat);
      mesh.layers.set(1);
      mesh.frustumCulled = true;
      mesh.renderOrder = 5;
      this.group.add(mesh);
      this.fireflyBatch = { geom, mesh, fullCount };
    }

    for (const bucket of sporeBuckets.values()) {
      const fullCount = bucket.data.length / 4;
      if (fullCount === 0) continue;
      const worldBox = new THREE.Box3(
        new THREE.Vector3(bucket.minX - 5.0, bucket.minY - 1.0, bucket.minZ - 5.0),
        new THREE.Vector3(bucket.maxX + 5.0, bucket.maxY + 1.0, bucket.maxZ + 5.0)
      );
      const geom = createParticleQuadGeometry(
        new Float32Array(bucket.data),
        new Float32Array(bucket.params),
        worldBox.getBoundingSphere(new THREE.Sphere())
      );
      geom.boundingBox = worldBox.clone();
      geom.instanceCount = Math.floor(fullCount * preset.grassDensityScale);
      this.particleGeometries.push(geom);

      const mesh = new THREE.Mesh(geom, particleMat);
      mesh.layers.set(1);
      mesh.frustumCulled = true;
      mesh.renderOrder = 5;
      this.group.add(mesh);
      this.sporeChunks.push({ geom, mesh, worldBox, fullCount });
    }
  }

  public getVisibleChunkCount(): number {
    return this.visibleChunkCount;
  }

  public setQualityPreset(preset: QualityPresetConfig): void {
    if (this.disposed) return;
    applySpatialChunkDensity(this.spatialChunks, preset.grassDensityScale);
    if (this.pollenBatch) {
      this.pollenBatch.geom.instanceCount = Math.floor(this.pollenBatch.fullCount * preset.grassDensityScale);
    }
    if (this.fireflyBatch) {
      this.fireflyBatch.geom.instanceCount = Math.floor(this.fireflyBatch.fullCount * preset.grassDensityScale);
    }
    for (let i = 0; i < this.sporeChunks.length; i++) {
      const entry = this.sporeChunks[i];
      entry.geom.instanceCount = Math.floor(entry.fullCount * preset.grassDensityScale);
    }
  }

  public update(cameraPosition: THREE.Vector3, mainFrustum?: THREE.Frustum): void {
    if (this.disposed) return;

    let visible = updateSpatialChunkVisibility(this.spatialChunks, cameraPosition, mainFrustum);

    const u = this.shared.uniforms;
    const bio = u.uBioluminescence.value;
    const sunY = u.uSunDir.value.y;

    if (this.pollenBatch) {
      if (this.pollenBatch.geom.boundingSphere) {
        this.pollenBatch.geom.boundingSphere.center.copy(cameraPosition);
      }
      const pollenActive = bio < 0.60 && sunY > -0.025 && this.pollenBatch.geom.instanceCount > 0;
      this.pollenBatch.mesh.visible = pollenActive;
      if (pollenActive) visible++;
    }

    const nightSporesActive = bio > 0.17;
    if (this.fireflyBatch) {
      if (this.fireflyBatch.geom.boundingSphere) {
        this.fireflyBatch.geom.boundingSphere.center.copy(cameraPosition);
      }
      const fireflyActive = nightSporesActive && this.fireflyBatch.geom.instanceCount > 0;
      this.fireflyBatch.mesh.visible = fireflyActive;
      if (fireflyActive) visible++;
    }

    const camX = cameraPosition.x;
    const camZ = cameraPosition.z;
    for (let i = 0; i < this.sporeChunks.length; i++) {
      const chunk = this.sporeChunks[i];
      if (!nightSporesActive || chunk.geom.instanceCount <= 0) {
        chunk.mesh.visible = false;
        continue;
      }
      const b = chunk.worldBox;
      const nearX = camX < b.min.x ? b.min.x : camX > b.max.x ? b.max.x : camX;
      const nearZ = camZ < b.min.z ? b.min.z : camZ > b.max.z ? b.max.z : camZ;
      const dx = camX - nearX;
      const dz = camZ - nearZ;
      const active = dx * dx + dz * dz <= WATER_SPORE_MAX_DIST_SQ;
      chunk.mesh.visible = active;
      if (active && (!mainFrustum || mainFrustum.intersectsBox(b))) {
        visible++;
      }
    }

    this.visibleChunkCount = visible;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.group.parent) {
      this.group.parent.remove(this.group);
    }
    this.group.clear();

    for (let i = 0; i < this.spatialChunks.length; i++) {
      this.spatialChunks[i].mesh.dispose();
    }
    this.spatialChunks.length = 0;
    this.sporeChunks.length = 0;
    this.pollenBatch = null;
    this.fireflyBatch = null;

    for (let i = 0; i < this.geometries.length; i++) {
      this.geometries[i].dispose();
    }
    this.geometries.length = 0;

    for (let i = 0; i < this.particleGeometries.length; i++) {
      this.particleGeometries[i].dispose();
    }
    this.particleGeometries.length = 0;

    // Note: Do NOT dispose borrowed Terrain heightTex / waterDepthTex
    for (let i = 0; i < this.materials.length; i++) {
      this.materials[i].dispose();
    }
    this.materials.length = 0;
  }
}
