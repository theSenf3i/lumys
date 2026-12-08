import * as THREE from 'three';
import terrainVertGlsl from '../shaders/terrain.vert.glsl';
import terrainFragGlsl from '../shaders/terrain.frag.glsl';
import type { QualityPresetConfig } from '../core/QualityPresets';
import type { SharedUniformsContext, SharedUniformsMap } from '../core/SharedUniforms';
import { TERRAIN_GRID_SIZE, WORLD_SIZE } from '../core/WorldConstants';
import type { TerrainData } from '../core/TerrainData';

const CHUNK_GRID = 8;
const CHUNK_SIZE = WORLD_SIZE / CHUNK_GRID;
const LOD0_SWITCH_DISTANCE = 320.0;
const LOD1_SWITCH_DISTANCE = 680.0;
const SKIRT_DEPTH = -4.0;
const HORIZON_FOG_DIST = 815.0;
const HORIZON_MAX_RAY_Y = 0.045;
const FAR_TERRAIN_CUTOFF = 1120.0;

class BoundedTerrainMesh extends THREE.Mesh {
  public boundingBox: THREE.Box3;
  public boundingSphere: THREE.Sphere;

  constructor(
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    localBox: THREE.Box3,
    localSphere: THREE.Sphere
  ) {
    super(geometry, material);
    this.boundingBox = localBox;
    this.boundingSphere = localSphere;
  }
}

interface TerrainChunkEntry {
  readonly mesh: BoundedTerrainMesh;
  readonly worldBox: THREE.Box3;
  readonly centerX: number;
  readonly centerZ: number;
  readonly maxY: number;
  lod: 0 | 1 | 2;
}

interface TerrainUniforms extends SharedUniformsMap {
  uHeightMap: THREE.IUniform<THREE.DataTexture>;
  uSlopeMap: THREE.IUniform<THREE.DataTexture>;
  uMoistureMap: THREE.IUniform<THREE.DataTexture>;
  uWaterDepthMap: THREE.IUniform<THREE.DataTexture>;
}

function createTerrainDataTexture(
  data: Float32Array,
  format: THREE.PixelFormat
): THREE.DataTexture {
  const tex = new THREE.DataTexture(
    data,
    TERRAIN_GRID_SIZE,
    TERRAIN_GRID_SIZE,
    format,
    THREE.FloatType
  );
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.flipY = false;
  tex.unpackAlignment = 1;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function buildChunkGeometry(segments: number): THREE.BufferGeometry {
  const segs = Math.max(4, Math.floor(segments));
  const stride = segs + 1;
  const surfaceVertCount = stride * stride;
  const skirtVertCount = stride * 4;
  const totalVerts = surfaceVertCount + skirtVertCount;

  const positions = new Float32Array(totalVerts * 3);
  const half = CHUNK_SIZE * 0.5;
  const step = CHUNK_SIZE / segs;

  let vOffset = 0;
  for (let iz = 0; iz <= segs; iz++) {
    const z = -half + iz * step;
    for (let ix = 0; ix <= segs; ix++) {
      const x = -half + ix * step;
      positions[vOffset] = x;
      positions[vOffset + 1] = 0.0;
      positions[vOffset + 2] = z;
      vOffset += 3;
    }
  }

  const surfaceTriIndices = segs * segs * 6;
  const skirtTriIndices = segs * 4 * 6;
  const indices: number[] = new Array<number>(surfaceTriIndices + skirtTriIndices);
  let iPtr = 0;

  for (let iz = 0; iz < segs; iz++) {
    const row0 = iz * stride;
    const row1 = row0 + stride;
    for (let ix = 0; ix < segs; ix++) {
      const a = row0 + ix;
      const b = a + 1;
      const c = row1 + ix;
      const d = c + 1;

      indices[iPtr++] = a;
      indices[iPtr++] = c;
      indices[iPtr++] = b;

      indices[iPtr++] = b;
      indices[iPtr++] = c;
      indices[iPtr++] = d;
    }
  }

  let nextSkirtVert = surfaceVertCount;
  const appendSkirtEdge = (
    topIndices: number[],
    flipWinding: boolean
  ): void => {
    const skirtStart = nextSkirtVert;
    for (let i = 0; i < topIndices.length; i++) {
      const src = topIndices[i] * 3;
      const dst = nextSkirtVert * 3;
      positions[dst] = positions[src];
      positions[dst + 1] = SKIRT_DEPTH;
      positions[dst + 2] = positions[src + 2];
      nextSkirtVert++;
    }

    for (let i = 0; i < topIndices.length - 1; i++) {
      const t0 = topIndices[i];
      const t1 = topIndices[i + 1];
      const s0 = skirtStart + i;
      const s1 = skirtStart + i + 1;

      if (flipWinding) {
        indices[iPtr++] = t0;
        indices[iPtr++] = s0;
        indices[iPtr++] = t1;

        indices[iPtr++] = t1;
        indices[iPtr++] = s0;
        indices[iPtr++] = s1;
      } else {
        indices[iPtr++] = t0;
        indices[iPtr++] = t1;
        indices[iPtr++] = s0;

        indices[iPtr++] = t1;
        indices[iPtr++] = s1;
        indices[iPtr++] = s0;
      }
    }
  };

  const northEdge: number[] = [];
  const southEdge: number[] = [];
  const westEdge: number[] = [];
  const eastEdge: number[] = [];
  for (let i = 0; i <= segs; i++) {
    northEdge.push(i);
    southEdge.push(segs * stride + i);
    westEdge.push(i * stride);
    eastEdge.push(i * stride + segs);
  }

  appendSkirtEdge(northEdge, false);
  appendSkirtEdge(southEdge, true);
  appendSkirtEdge(westEdge, true);
  appendSkirtEdge(eastEdge, false);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setIndex(indices);

  // Expand bounds across full possible valley relief [-20m..+290m] so vertex displacement never false-culls
  geometry.boundingBox = new THREE.Box3(
    new THREE.Vector3(-half, -20.0, -half),
    new THREE.Vector3(half, 290.0, half)
  );
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 135.0, 0), 240.0);

  return geometry;
}

export class Terrain {
  public readonly group: THREE.Group;

  private readonly heightTex: THREE.DataTexture;
  private readonly slopeTex: THREE.DataTexture;
  private readonly moistureTex: THREE.DataTexture;
  private readonly waterDepthTex: THREE.DataTexture;
  private readonly riverFlowTex: THREE.DataTexture;

  private readonly material: THREE.ShaderMaterial;
  private lod0Geometry: THREE.BufferGeometry;
  private lod1Geometry: THREE.BufferGeometry;
  private lod2Geometry: THREE.BufferGeometry;
  private readonly chunks: TerrainChunkEntry[] = [];
  private visibleChunkCount = 0;
  private disposed = false;

  constructor(
    terrainData: TerrainData,
    shared: SharedUniformsContext,
    preset: QualityPresetConfig
  ) {
    const heightMap = terrainData.getHeightMap();
    const slopeMap = terrainData.getSlopeMap();
    const moistureMap = terrainData.getMoistureMap();
    const waterDepthMap = terrainData.getWaterDepthMap();
    const riverFlowMap = terrainData.getRiverFlowMap();

    if (!heightMap || !slopeMap || !moistureMap || !waterDepthMap || !riverFlowMap) {
      throw new Error('Cannot initialize Terrain from disposed TerrainData');
    }

    this.heightTex = createTerrainDataTexture(heightMap, THREE.RedFormat);
    this.slopeTex = createTerrainDataTexture(slopeMap, THREE.RedFormat);
    this.moistureTex = createTerrainDataTexture(moistureMap, THREE.RedFormat);
    this.waterDepthTex = createTerrainDataTexture(waterDepthMap, THREE.RedFormat);
    this.riverFlowTex = createTerrainDataTexture(riverFlowMap, THREE.RGFormat);

    const uniforms: TerrainUniforms = {
      ...shared.uniforms,
      uHeightMap: { value: this.heightTex },
      uSlopeMap: { value: this.slopeTex },
      uMoistureMap: { value: this.moistureTex },
      uWaterDepthMap: { value: this.waterDepthTex }
    };

    this.material = new THREE.ShaderMaterial({
      uniforms,
      vertexShader: terrainVertGlsl,
      fragmentShader: terrainFragGlsl,
      side: THREE.FrontSide
    });

    const lod0Segs = Math.max(8, Math.floor(preset.terrainSegments / CHUNK_GRID));
    const lod1Segs = Math.max(4, Math.floor(lod0Segs / 2));
    const lod2Segs = Math.max(4, Math.floor(lod1Segs / 2));
    this.lod0Geometry = buildChunkGeometry(lod0Segs);
    this.lod1Geometry = buildChunkGeometry(lod1Segs);
    this.lod2Geometry = buildChunkGeometry(lod2Segs);

    this.group = new THREE.Group();
    this.group.name = 'LumynsTerrain';

    const halfWorld = WORLD_SIZE * 0.5;
    const halfChunk = CHUNK_SIZE * 0.5;
    const texelsPerChunk = Math.floor((TERRAIN_GRID_SIZE - 1) / CHUNK_GRID);

    for (let gz = 0; gz < CHUNK_GRID; gz++) {
      const centerZ = -halfWorld + (gz + 0.5) * CHUNK_SIZE;
      const izStart = Math.max(0, gz * texelsPerChunk - 1);
      const izEnd = Math.min(
        TERRAIN_GRID_SIZE - 1,
        gz === CHUNK_GRID - 1 ? TERRAIN_GRID_SIZE - 1 : (gz + 1) * texelsPerChunk + 1
      );

      for (let gx = 0; gx < CHUNK_GRID; gx++) {
        const centerX = -halfWorld + (gx + 0.5) * CHUNK_SIZE;
        const ixStart = Math.max(0, gx * texelsPerChunk - 1);
        const ixEnd = Math.min(
          TERRAIN_GRID_SIZE - 1,
          gx === CHUNK_GRID - 1 ? TERRAIN_GRID_SIZE - 1 : (gx + 1) * texelsPerChunk + 1
        );

        let minH = Number.POSITIVE_INFINITY;
        let maxH = Number.NEGATIVE_INFINITY;
        for (let iz = izStart; iz <= izEnd; iz++) {
          const rowOffset = iz * TERRAIN_GRID_SIZE;
          for (let ix = ixStart; ix <= ixEnd; ix++) {
            const h = heightMap[rowOffset + ix];
            if (Number.isFinite(h)) {
              if (h < minH) minH = h;
              if (h > maxH) maxH = h;
            }
          }
        }
        if (!Number.isFinite(minH) || !Number.isFinite(maxH)) {
          minH = -20.0;
          maxH = 290.0;
        }

        const chunkMinY = minH + SKIRT_DEPTH - 2.0;
        const chunkMaxY = maxH + 3.0;
        const localBox = new THREE.Box3(
          new THREE.Vector3(-halfChunk, chunkMinY, -halfChunk),
          new THREE.Vector3(halfChunk, chunkMaxY, halfChunk)
        );
        const localSphere = localBox.getBoundingSphere(new THREE.Sphere());
        const worldBox = new THREE.Box3(
          new THREE.Vector3(centerX - halfChunk, chunkMinY, centerZ - halfChunk),
          new THREE.Vector3(centerX + halfChunk, chunkMaxY, centerZ + halfChunk)
        );

        const mesh = new BoundedTerrainMesh(this.lod0Geometry, this.material, localBox, localSphere);
        mesh.layers.set(0);
        mesh.frustumCulled = true;
        mesh.position.set(centerX, 0, centerZ);
        mesh.matrixAutoUpdate = true;
        this.group.add(mesh);
        this.chunks.push({ mesh, worldBox, centerX, centerZ, maxY: chunkMaxY, lod: 0 });
      }
    }
  }

  public getHeightTexture(): THREE.DataTexture {
    return this.heightTex;
  }

  public getSlopeTexture(): THREE.DataTexture {
    return this.slopeTex;
  }

  public getMoistureTexture(): THREE.DataTexture {
    return this.moistureTex;
  }

  public getWaterDepthTexture(): THREE.DataTexture {
    return this.waterDepthTex;
  }

  public getRiverFlowTexture(): THREE.DataTexture {
    return this.riverFlowTex;
  }

  public getVisibleChunkCount(): number {
    return this.visibleChunkCount;
  }

  public update(cameraPosition: THREE.Vector3, mainFrustum?: THREE.Frustum): void {
    if (this.disposed) return;
    const camX = cameraPosition.x;
    const camY = cameraPosition.y;
    const camZ = cameraPosition.z;
    const lod0Sq = LOD0_SWITCH_DISTANCE * LOD0_SWITCH_DISTANCE;
    const lod1Sq = LOD1_SWITCH_DISTANCE * LOD1_SWITCH_DISTANCE;
    let visibleCount = 0;

    for (let i = 0; i < this.chunks.length; i++) {
      const chunk = this.chunks[i];
      const b = chunk.worldBox;
      const nearX = camX < b.min.x ? b.min.x : camX > b.max.x ? b.max.x : camX;
      const nearZ = camZ < b.min.z ? b.min.z : camZ > b.max.z ? b.max.z : camZ;
      const nearestHorizDist = Math.hypot(camX - nearX, camZ - nearZ);
      const maxRayY = (chunk.maxY - camY) / Math.max(1.0, nearestHorizDist);

      const hiddenByFog =
        (nearestHorizDist > HORIZON_FOG_DIST && maxRayY < HORIZON_MAX_RAY_Y) ||
        nearestHorizDist > FAR_TERRAIN_CUTOFF;

      chunk.mesh.visible = !hiddenByFog;
      if (hiddenByFog) {
        continue;
      }

      if (!mainFrustum || mainFrustum.intersectsBox(b)) {
        visibleCount++;
      }

      const dx = camX - chunk.centerX;
      const dz = camZ - chunk.centerZ;
      const distSq = dx * dx + dz * dz;
      const nextLod: 0 | 1 | 2 = distSq < lod0Sq ? 0 : distSq < lod1Sq ? 1 : 2;
      if (chunk.lod !== nextLod) {
        chunk.lod = nextLod;
        chunk.mesh.geometry =
          nextLod === 0
            ? this.lod0Geometry
            : nextLod === 1
              ? this.lod1Geometry
              : this.lod2Geometry;
      }
    }

    this.visibleChunkCount = visibleCount;
  }

  public setQualityPreset(preset: QualityPresetConfig): void {
    if (this.disposed) return;
    const lod0Segs = Math.max(8, Math.floor(preset.terrainSegments / CHUNK_GRID));
    const lod1Segs = Math.max(4, Math.floor(lod0Segs / 2));
    const lod2Segs = Math.max(4, Math.floor(lod1Segs / 2));

    const prevLod0 = this.lod0Geometry;
    const prevLod1 = this.lod1Geometry;
    const prevLod2 = this.lod2Geometry;
    this.lod0Geometry = buildChunkGeometry(lod0Segs);
    this.lod1Geometry = buildChunkGeometry(lod1Segs);
    this.lod2Geometry = buildChunkGeometry(lod2Segs);

    for (let i = 0; i < this.chunks.length; i++) {
      const chunk = this.chunks[i];
      chunk.mesh.geometry =
        chunk.lod === 0
          ? this.lod0Geometry
          : chunk.lod === 1
            ? this.lod1Geometry
            : this.lod2Geometry;
    }

    prevLod0.dispose();
    prevLod1.dispose();
    prevLod2.dispose();
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.group.parent) {
      this.group.parent.remove(this.group);
    }
    this.group.clear();
    this.chunks.length = 0;

    this.lod0Geometry.dispose();
    this.lod1Geometry.dispose();
    this.lod2Geometry.dispose();
    this.material.dispose();

    this.heightTex.dispose();
    this.slopeTex.dispose();
    this.moistureTex.dispose();
    this.waterDepthTex.dispose();
    this.riverFlowTex.dispose();
  }
}
