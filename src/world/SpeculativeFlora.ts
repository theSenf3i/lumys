import * as THREE from 'three';
import speculativeVertGlsl from '../shaders/speculativeFlora.vert.glsl';
import speculativeFragGlsl from '../shaders/speculativeFlora.frag.glsl';
import particlesVertGlsl from '../shaders/particles.vert.glsl';
import particlesFragGlsl from '../shaders/particles.frag.glsl';
import type { QualityPresetConfig } from '../core/QualityPresets';
import type { SeedRNG } from '../core/SeedRNG';
import type { SharedUniformsContext, SharedUniformsMap } from '../core/SharedUniforms';
import type { TerrainData } from '../core/TerrainData';
import { WORLD_SIZE } from '../core/WorldConstants';
import { sampleTreeTrunkSurface, type TreeAnchor } from './Foliage';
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

export class SpeculativeFlora {
  public readonly group: THREE.Group;

  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.ShaderMaterial[] = [];
  private readonly meshes: THREE.Mesh[] = [];
  private readonly scalableInstancedMeshes: Array<{ mesh: THREE.InstancedMesh; fullCount: number }> = [];
  private readonly particleGeometry: THREE.InstancedBufferGeometry;

  private disposed = false;

  constructor(
    terrainData: TerrainData,
    terrain: Terrain,
    treeAnchors: readonly TreeAnchor[],
    seedRng: SeedRNG,
    shared: SharedUniformsContext,
    preset: QualityPresetConfig
  ) {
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

    // GPU Atmospheric Particles (borrowed read-only height & waterDepth textures from Terrain)
    this.particleGeometry = buildParticleGeometry();
    this.buildAtmosphericParticles(terrainData, terrain, seedRng.fork('particles'), shared, preset);
  }

  private createSpecInstancedMesh(
    baseGeom: THREE.BufferGeometry,
    material: THREE.ShaderMaterial,
    matrices: THREE.Matrix4[],
    preset: QualityPresetConfig,
    scaleByDensity: boolean
  ): void {
    if (matrices.length === 0) {
      baseGeom.dispose();
      return;
    }

    const mesh = new THREE.InstancedMesh(baseGeom, material, matrices.length);
    mesh.frustumCulled = false;
    for (let i = 0; i < matrices.length; i++) {
      mesh.setMatrixAt(i, matrices[i]);
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.count = scaleByDensity ? Math.floor(matrices.length * preset.grassDensityScale) : matrices.length;

    this.geometries.push(baseGeom);
    this.group.add(mesh);
    this.meshes.push(mesh);
    if (scaleByDensity) {
      this.scalableInstancedMeshes.push({ mesh, fullCount: matrices.length });
    }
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

    this.createSpecInstancedMesh(baseGeom, material, matrices, preset, false);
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

    this.createSpecInstancedMesh(baseGeom, material, matrices, preset, true);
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

    this.createSpecInstancedMesh(baseGeom, material, matrices, preset, true);
  }

  private buildAtmosphericParticles(
    terrainData: TerrainData,
    terrain: Terrain,
    rng: SeedRNG,
    shared: SharedUniformsContext,
    preset: QualityPresetConfig
  ): void {
    const pData = new Float32Array(TOTAL_PARTICLE_CAPACITY * 4);
    const pParams = new Float32Array(TOTAL_PARTICLE_CAPACITY * 4);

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

    // Interleave 9 pollen (45%), 6 fireflies (30%), 5 water spores (25%) per 20-particle block
    for (let i = 0; i < TOTAL_PARTICLE_CAPACITY; i++) {
      const slotMod = i % 20;
      let kind = 0.0;
      if (slotMod >= 9 && slotMod < 15) {
        kind = 1.0;
      } else if (slotMod >= 15) {
        kind = 2.0;
      }

      const off = i * 4;
      if (kind === 0.0) {
        pData[off] = rng.range(0.0, 96.0);
        pData[off + 1] = rng.range(0.0, 96.0);
        pData[off + 2] = rng.next();
        pData[off + 3] = 0.0;

        pParams[off] = rng.range(0.052, 0.092);
        pParams[off + 1] = rng.range(0.65, 1.35);
        pParams[off + 2] = rng.next();
        pParams[off + 3] = rng.next();
      } else if (kind === 1.0) {
        pData[off] = rng.range(0.0, 104.0);
        pData[off + 1] = rng.range(0.0, 104.0);
        pData[off + 2] = rng.next();
        pData[off + 3] = 1.0;

        pParams[off] = rng.range(0.044, 0.086);
        pParams[off + 1] = rng.range(0.70, 1.45);
        pParams[off + 2] = rng.next();
        pParams[off + 3] = rng.next();
      } else {
        const anchor =
          shoreAnchors.length > 0
            ? shoreAnchors[i % shoreAnchors.length]
            : { x: terrainData.deepWaterZone.centerX, z: terrainData.deepWaterZone.centerZ };
        pData[off] = anchor.x + rng.range(-3.5, 3.5);
        pData[off + 1] = anchor.z + rng.range(-3.5, 3.5);
        pData[off + 2] = rng.next();
        pData[off + 3] = 2.0;

        pParams[off] = rng.range(0.036, 0.072);
        pParams[off + 1] = rng.range(0.75, 1.35);
        pParams[off + 2] = rng.next();
        pParams[off + 3] = rng.next();
      }
    }

    this.particleGeometry.setAttribute('aParticleData', new THREE.InstancedBufferAttribute(pData, 4));
    this.particleGeometry.setAttribute('aParticleParams', new THREE.InstancedBufferAttribute(pParams, 4));
    this.particleGeometry.instanceCount = Math.floor(TOTAL_PARTICLE_CAPACITY * preset.grassDensityScale);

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

    const particleMesh = new THREE.Mesh(this.particleGeometry, particleMat);
    particleMesh.layers.set(1);
    particleMesh.frustumCulled = false;
    particleMesh.renderOrder = 5;
    this.group.add(particleMesh);
    this.meshes.push(particleMesh);
  }

  public setQualityPreset(preset: QualityPresetConfig): void {
    if (this.disposed) return;
    for (let i = 0; i < this.scalableInstancedMeshes.length; i++) {
      const entry = this.scalableInstancedMeshes[i];
      entry.mesh.count = Math.floor(entry.fullCount * preset.grassDensityScale);
    }
    this.particleGeometry.instanceCount = Math.floor(TOTAL_PARTICLE_CAPACITY * preset.grassDensityScale);
  }

  public update(_cameraPosition: THREE.Vector3): void {
    // GPU particles wrap around uPlayerPos and fade by cameraPosition in shaders
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.group.parent) {
      this.group.parent.remove(this.group);
    }
    this.group.clear();

    for (let i = 0; i < this.meshes.length; i++) {
      const m = this.meshes[i];
      if (m instanceof THREE.InstancedMesh) {
        m.dispose();
      }
    }
    this.meshes.length = 0;
    this.scalableInstancedMeshes.length = 0;

    for (let i = 0; i < this.geometries.length; i++) {
      this.geometries[i].dispose();
    }
    this.geometries.length = 0;

    this.particleGeometry.dispose();

    // Note: Do NOT dispose borrowed Terrain heightTex / waterDepthTex
    for (let i = 0; i < this.materials.length; i++) {
      this.materials[i].dispose();
    }
    this.materials.length = 0;
  }
}
