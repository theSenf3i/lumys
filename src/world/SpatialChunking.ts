import * as THREE from 'three';
import { WORLD_SIZE } from '../core/WorldConstants';

export interface SpatialChunkEntry {
  readonly mesh: THREE.InstancedMesh;
  readonly worldBox: THREE.Box3;
  readonly maxDistanceSq: number;
  readonly fullCount: number;
  readonly scaleByDensity: boolean;
}

export interface SpatialChunkBuildOptions {
  readonly gridCount: number;
  readonly maxDistance: number;
  readonly layer: number;
  readonly densityScale: number;
  readonly scaleByDensity: boolean;
  readonly windPadding: number;
  readonly group: THREE.Group;
}

const _tmpLocalBox = new THREE.Box3();
const _tmpInstanceBox = new THREE.Box3();

export function buildSpatialInstancedChunks(
  baseGeom: THREE.BufferGeometry,
  material: THREE.ShaderMaterial,
  matrices: readonly THREE.Matrix4[],
  options: SpatialChunkBuildOptions
): SpatialChunkEntry[] {
  if (matrices.length === 0) {
    return [];
  }

  if (!baseGeom.boundingBox) {
    baseGeom.computeBoundingBox();
  }
  if (!baseGeom.boundingBox) {
    return [];
  }
  _tmpLocalBox.copy(baseGeom.boundingBox);

  const gridCount = Math.max(1, Math.floor(options.gridCount));
  const halfWorld = WORLD_SIZE * 0.5;
  const cellSize = WORLD_SIZE / gridCount;
  const buckets = new Map<number, THREE.Matrix4[]>();

  for (let i = 0; i < matrices.length; i++) {
    const m = matrices[i];
    const wx = m.elements[12];
    const wz = m.elements[14];
    const gx = Math.max(0, Math.min(gridCount - 1, Math.floor((wx + halfWorld) / cellSize)));
    const gz = Math.max(0, Math.min(gridCount - 1, Math.floor((wz + halfWorld) / cellSize)));
    const key = gz * gridCount + gx;
    let list = buckets.get(key);
    if (!list) {
      list = [];
      buckets.set(key, list);
    }
    list.push(m);
  }

  const maxDistanceSq = options.maxDistance * options.maxDistance;
  const entries: SpatialChunkEntry[] = [];

  for (const cellMatrices of buckets.values()) {
    const fullCount = cellMatrices.length;
    if (fullCount === 0) continue;

    const mesh = new THREE.InstancedMesh(baseGeom, material, fullCount);
    mesh.layers.set(options.layer);
    mesh.frustumCulled = true;

    const worldBox = new THREE.Box3();
    for (let i = 0; i < fullCount; i++) {
      const m = cellMatrices[i];
      mesh.setMatrixAt(i, m);
      _tmpInstanceBox.copy(_tmpLocalBox).applyMatrix4(m);
      worldBox.union(_tmpInstanceBox);
    }

    if (options.windPadding > 0.0) {
      worldBox.expandByScalar(options.windPadding);
    }

    mesh.boundingBox = worldBox.clone();
    mesh.boundingSphere = worldBox.getBoundingSphere(new THREE.Sphere());
    mesh.instanceMatrix.needsUpdate = true;
    mesh.count = options.scaleByDensity
      ? Math.floor(fullCount * options.densityScale)
      : fullCount;
    mesh.visible = mesh.count > 0;

    options.group.add(mesh);
    entries.push({
      mesh,
      worldBox,
      maxDistanceSq,
      fullCount,
      scaleByDensity: options.scaleByDensity
    });
  }

  return entries;
}

export function updateSpatialChunkVisibility(
  chunks: readonly SpatialChunkEntry[],
  cameraPosition: THREE.Vector3,
  mainFrustum?: THREE.Frustum
): number {
  const camX = cameraPosition.x;
  const camZ = cameraPosition.z;
  let visibleInFrustum = 0;

  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    const b = chunk.worldBox;
    const nearX = camX < b.min.x ? b.min.x : camX > b.max.x ? b.max.x : camX;
    const nearZ = camZ < b.min.z ? b.min.z : camZ > b.max.z ? b.max.z : camZ;
    const dx = camX - nearX;
    const dz = camZ - nearZ;
    const withinDistance = dx * dx + dz * dz <= chunk.maxDistanceSq;
    const active = withinDistance && chunk.mesh.count > 0;
    chunk.mesh.visible = active;

    if (active && (!mainFrustum || mainFrustum.intersectsBox(b))) {
      visibleInFrustum++;
    }
  }

  return visibleInFrustum;
}

export function applySpatialChunkDensity(
  chunks: readonly SpatialChunkEntry[],
  densityScale: number
): void {
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    if (chunk.scaleByDensity) {
      chunk.mesh.count = Math.floor(chunk.fullCount * densityScale);
      chunk.mesh.visible = chunk.mesh.count > 0;
    }
  }
}
