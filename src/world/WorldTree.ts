import * as THREE from 'three';
import worldTreeVertGlsl from '../shaders/worldTree.vert.glsl';
import worldTreeFragGlsl from '../shaders/worldTree.frag.glsl';
import worldTreeStreamVertGlsl from '../shaders/worldTreeStream.vert.glsl';
import worldTreeStreamFragGlsl from '../shaders/worldTreeStream.frag.glsl';
import type { QualityPresetConfig } from '../core/QualityPresets';
import type { SeedRNG } from '../core/SeedRNG';
import type { SharedUniformsContext, SharedUniformsMap } from '../core/SharedUniforms';
import type { TerrainData } from '../core/TerrainData';
import { WATER_LEVEL, WORLD_SIZE } from '../core/WorldConstants';

export interface WorldTreeRootSegment {
  readonly startX: number;
  readonly startZ: number;
  readonly endX: number;
  readonly endZ: number;
  readonly fullEndX: number;
  readonly fullEndZ: number;
  readonly radius: number;
  readonly azimuth: number;
  readonly length: number;
}

export interface WorldTreeAnchor {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly baseRadius: number;
  readonly trunkCollisionRadius: number;
  readonly clearingRadius: number;
  readonly sanctuaryInnerRadius: number;
  readonly sanctuaryOuterRadius: number;
  readonly colossalAvoidRadius: number;
  readonly height: number;
  readonly boughSpan: number;
  readonly roots: readonly WorldTreeRootSegment[];
}

export interface WorldTreeDiagnostics {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly baseRadius: number;
  readonly trunkCollisionRadius: number;
  readonly height: number;
  readonly boughSpan: number;
  readonly rootCount: number;
  readonly maxRootTipDeltaY: number;
}

interface WorldTreeUniforms extends SharedUniformsMap {
  uTreeBaseY: THREE.IUniform<number>;
}

const TWO_PI = Math.PI * 2.0;
const HALF_WORLD = WORLD_SIZE * 0.5;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1.0 : 0.0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

function deterministicNoise3D(x: number, y: number, z: number, seed: number): number {
  const hash = (ix: number, iy: number, iz: number): number => {
    const n = Math.sin(ix * 12.9898 + iy * 78.233 + iz * 37.719 + seed * 19.13) * 43758.5453;
    return n - Math.floor(n);
  };
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fy = y - iy;
  const fz = z - iz;
  const ux = fx * fx * (3.0 - 2.0 * fx);
  const uy = fy * fy * (3.0 - 2.0 * fy);
  const uz = fz * fz * (3.0 - 2.0 * fz);

  const n000 = hash(ix, iy, iz);
  const n100 = hash(ix + 1, iy, iz);
  const n010 = hash(ix, iy + 1, iz);
  const n110 = hash(ix + 1, iy + 1, iz);
  const n001 = hash(ix, iy, iz + 1);
  const n101 = hash(ix + 1, iy, iz + 1);
  const n011 = hash(ix, iy + 1, iz + 1);
  const n111 = hash(ix + 1, iy + 1, iz + 1);

  const nx00 = n000 + (n100 - n000) * ux;
  const nx10 = n010 + (n110 - n010) * ux;
  const nx01 = n001 + (n101 - n001) * ux;
  const nx11 = n011 + (n111 - n011) * ux;
  const nxy0 = nx00 + (nx10 - nx00) * uy;
  const nxy1 = nx01 + (nx11 - nx01) * uy;
  return nxy0 + (nxy1 - nxy0) * uz;
}

interface TubePointSample {
  x: number;
  y: number;
  z: number;
  radius: number;
  twist: number;
  fluteAmp: number;
  fluteFreq: number;
  veinStrength: number;
  veinCount: number;
  veinPhase: number;
  treeProgress: number;
  ao: number;
  windWeight: number;
}

interface WoodMeshBuilder {
  positions: number[];
  normals: number[];
  uvs: number[];
  veinMasks: number[];
  treeProgress: number[];
  treeMeta: number[];
  indices: number[];
  seamPairs: Array<[number, number]>;
}

function appendOrthonormalTube(
  buf: WoodMeshBuilder,
  rings: number,
  radialSegs: number,
  sampleFn: (t: number) => TubePointSample,
  seedVal: number
): void {
  const samples: TubePointSample[] = [];
  for (let r = 0; r <= rings; r++) {
    samples.push(sampleFn(r / rings));
  }

  const baseVertex = buf.positions.length / 3;
  const ringStride = radialSegs + 1;
  const tangent = new THREE.Vector3();
  const prevUp = new THREE.Vector3(0, 0, 1);
  const side = new THREE.Vector3();
  const binormal = new THREE.Vector3();

  for (let r = 0; r <= rings; r++) {
    const t = r / rings;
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
      prevUp.set(Math.abs(tangent.x) < 0.85 ? 1 : 0, 0, Math.abs(tangent.x) < 0.85 ? 0 : 1);
    }

    side.crossVectors(prevUp, tangent);
    if (side.lengthSq() < 1e-8) {
      side.set(1, 0, 0);
    } else {
      side.normalize();
    }
    binormal.crossVectors(tangent, side).normalize();
    prevUp.copy(binormal);

    buf.seamPairs.push([baseVertex + r * ringStride, baseVertex + r * ringStride + radialSegs]);

    for (let s = 0; s <= radialSegs; s++) {
      const u = s / radialSegs;
      const theta = u * TWO_PI;
      const flute = 1.0 + sCurr.fluteAmp * Math.cos(theta * sCurr.fluteFreq + sCurr.twist);
      const rad = Math.max(0.08, sCurr.radius * flute);
      const nxLocal = Math.cos(theta);
      const nyLocal = Math.sin(theta);

      const dirX = side.x * nxLocal + binormal.x * nyLocal;
      const dirY = side.y * nxLocal + binormal.y * nyLocal;
      const dirZ = side.z * nxLocal + binormal.z * nyLocal;

      buf.positions.push(
        sCurr.x + dirX * rad,
        sCurr.y + dirY * rad,
        sCurr.z + dirZ * rad
      );
      buf.normals.push(dirX, dirY, dirZ);
      buf.uvs.push(u, t);

      const veinWave = Math.cos(theta * sCurr.veinCount + sCurr.twist + sCurr.veinPhase);
      const veinRidge = smoothstep(0.70, 0.97, veinWave);
      buf.veinMasks.push(clamp(veinRidge * sCurr.veinStrength, 0.0, 1.0));
      buf.treeProgress.push(sCurr.treeProgress);
      buf.treeMeta.push(0.0, sCurr.ao, sCurr.windWeight, seedVal);
    }
  }

  for (let r = 0; r < rings; r++) {
    for (let s = 0; s < radialSegs; s++) {
      const i0 = baseVertex + r * ringStride + s;
      const i1 = i0 + 1;
      const i2 = i0 + ringStride;
      const i3 = i2 + 1;
      buf.indices.push(i0, i1, i2);
      buf.indices.push(i1, i3, i2);
    }
  }
}

function weldSeamNormals(geom: THREE.BufferGeometry, seamPairs: Array<[number, number]>): void {
  const normAttr = geom.getAttribute('normal');
  for (let i = 0; i < seamPairs.length; i++) {
    const [a, b] = seamPairs[i];
    const nx = normAttr.getX(a) + normAttr.getX(b);
    const ny = normAttr.getY(a) + normAttr.getY(b);
    const nz = normAttr.getZ(a) + normAttr.getZ(b);
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-6) {
      const inv = 1.0 / len;
      normAttr.setXYZ(a, nx * inv, ny * inv, nz * inv);
      normAttr.setXYZ(b, nx * inv, ny * inv, nz * inv);
    }
  }
  normAttr.needsUpdate = true;
}

function resolveWorldTreeAnchorCoords(terrainData: TerrainData): { x: number; y: number; z: number } {
  const sp = terrainData.spawnPoint;
  const lake = terrainData.deepWaterZone;

  const isDrySite = (cx: number, cz: number): boolean => {
    if (Math.abs(cx) > HALF_WORLD - 240 || Math.abs(cz) > HALF_WORLD - 240) return false;
    const dSpawn = Math.hypot(cx - sp.x, cz - sp.z);
    if (dSpawn < 92.0) return false;
    const lakeNorm = Math.hypot(
      (cx - lake.centerX) / Math.max(1.0, lake.radiusX),
      (cz - lake.centerZ) / Math.max(1.0, lake.radiusZ)
    );
    if (lakeNorm < 1.38) return false;

    if (terrainData.sampleWaterDepth(cx, cz) > 0.0) return false;
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * TWO_PI;
      if (terrainData.sampleWaterDepth(cx + Math.cos(a) * 26.0, cz + Math.sin(a) * 26.0) > 0.0) {
        return false;
      }
    }
    const slope = terrainData.sampleSlope(cx, cz);
    const h = terrainData.sampleHeight(cx, cz);
    return slope <= 0.36 && h >= 1.0 && h <= 65.0;
  };

  if (isDrySite(0.0, 0.0)) {
    return { x: 0.0, y: terrainData.sampleHeight(0.0, 0.0), z: 0.0 };
  }

  // Nudge onto nearest dry earth only if a river or steep basin crosses (0, 0)
  for (let r = 16.0; r <= 240.0; r += 16.0) {
    let bestX = 0.0;
    let bestZ = 0.0;
    let bestScore = -Infinity;
    for (let s = 0; s < 16; s++) {
      const a = (s / 16) * TWO_PI;
      const cx = Math.cos(a) * r;
      const cz = Math.sin(a) * r;
      if (!isDrySite(cx, cz)) continue;
      const h = terrainData.sampleHeight(cx, cz);
      const slope = terrainData.sampleSlope(cx, cz);
      const score = -slope * 18.0 - Math.abs(h - 10.0) * 0.15;
      if (score > bestScore) {
        bestScore = score;
        bestX = cx;
        bestZ = cz;
      }
    }
    if (bestScore > -Infinity) {
      return { x: bestX, y: terrainData.sampleHeight(bestX, bestZ), z: bestZ };
    }
  }

  // Absolute fallback near valley center
  return { x: 0.0, y: Math.max(WATER_LEVEL + 1.0, terrainData.sampleHeight(0.0, 0.0)), z: 0.0 };
}

export class WorldTree {
  public readonly group: THREE.Group;

  private readonly anchor: WorldTreeAnchor;
  private readonly diagnostics: WorldTreeDiagnostics;
  private readonly woodMaterial: THREE.ShaderMaterial;
  private readonly canopyMaterial: THREE.ShaderMaterial;
  private readonly streamMaterial: THREE.ShaderMaterial;
  private readonly sporeMaterial: THREE.ShaderMaterial;
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly sporeGeom: THREE.InstancedBufferGeometry;
  private readonly sporeFullCount: number;
  private readonly sporeMesh: THREE.Mesh;
  private disposed = false;

  constructor(
    terrainData: TerrainData,
    seedRng: SeedRNG,
    shared: SharedUniformsContext,
    preset: QualityPresetConfig
  ) {
    const rng = seedRng.fork('world-tree');
    this.group = new THREE.Group();
    this.group.name = 'LumynsWorldTree';

    const site = resolveWorldTreeAnchorCoords(terrainData);
    const treeHeight = rng.range(345.0, 395.0);
    const baseRadius = rng.range(30.0, 36.0);
    const trunkCollisionRadius = baseRadius + 2.2;
    const baseY = site.y;

    const treeUniforms: WorldTreeUniforms = {
      ...shared.uniforms,
      uTreeBaseY: { value: baseY }
    };

    this.woodMaterial = new THREE.ShaderMaterial({
      uniforms: treeUniforms,
      vertexShader: worldTreeVertGlsl,
      fragmentShader: worldTreeFragGlsl,
      side: THREE.FrontSide,
      transparent: false,
      depthWrite: true
    });

    this.canopyMaterial = new THREE.ShaderMaterial({
      uniforms: treeUniforms,
      vertexShader: worldTreeVertGlsl,
      fragmentShader: worldTreeFragGlsl,
      side: THREE.DoubleSide,
      transparent: false,
      depthWrite: true
    });

    this.streamMaterial = new THREE.ShaderMaterial({
      uniforms: { ...shared.uniforms },
      vertexShader: worldTreeStreamVertGlsl,
      fragmentShader: worldTreeStreamFragGlsl,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide
    });

    this.sporeMaterial = new THREE.ShaderMaterial({
      uniforms: { ...shared.uniforms },
      vertexShader: worldTreeStreamVertGlsl,
      fragmentShader: worldTreeStreamFragGlsl,
      defines: { WORLD_TREE_SPORES: 1 },
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide
    });

    // 1. Build Monumental Trunk, Buried Buttress Roots & Sweeping Sky-Boughs
    const woodBuf: WoodMeshBuilder = {
      positions: [],
      normals: [],
      uvs: [],
      veinMasks: [],
      treeProgress: [],
      treeMeta: [],
      indices: [],
      seamPairs: []
    };

    const trunkTwistSign = rng.chance(0.5) ? 1.0 : -1.0;
    const trunkLeanX = rng.range(-10.5, 10.5);
    const trunkLeanZ = rng.range(-10.5, 10.5);
    const sampleTrunkCenter = (t: number): { x: number; y: number; z: number; r: number; twist: number } => {
      const y = baseY - 8.0 + t * (treeHeight + 8.0);
      const flare = Math.exp(-t * 6.5) * 0.42;
      const waist = 1.0 - 0.42 * Math.pow(clamp(t, 0.0, 1.0), 0.72);
      const crownFlare = 1.0 + 0.16 * Math.exp(-Math.pow((t - 0.78) / 0.13, 2.0));
      const r = baseRadius * (waist + flare) * crownFlare;
      const spiralR = Math.sin(t * Math.PI * 1.15) * 7.5;
      const twist = t * 1.38 * TWO_PI * trunkTwistSign;
      return {
        x: site.x + trunkLeanX * t * t + Math.cos(twist * 0.6) * spiralR,
        y,
        z: site.z + trunkLeanZ * t * t + Math.sin(twist * 0.6) * spiralR,
        r,
        twist
      };
    };

    appendOrthonormalTube(
      woodBuf,
      48,
      28,
      (t) => {
        const c = sampleTrunkCenter(t);
        return {
          x: c.x,
          y: c.y,
          z: c.z,
          radius: c.r,
          twist: c.twist,
          fluteAmp: 0.15 * (1.0 - t * 0.5) + 0.05,
          fluteFreq: 7.0,
          veinStrength: 0.76 + 0.24 * Math.sin(t * Math.PI),
          veinCount: 9.0,
          veinPhase: 0.4,
          treeProgress: t * 0.62,
          ao: 0.52 + 0.44 * smoothstep(0.0, 0.72, t),
          windWeight: Math.max(0.0, t - 0.48) * 0.65
        };
      },
      0.21
    );

    // 12 Titanic Flared Buttress Roots + 6 secondary root forks buried cleanly below real ground height
    const rootCount = 12;
    const rootSegments: WorldTreeRootSegment[] = [];
    const rootTips: Array<{ x: number; y: number; z: number; azimuth: number }> = [];
    let maxRootTipDeltaY = -999.0;

    for (let rIdx = 0; rIdx < rootCount; rIdx++) {
      const azimuth = (rIdx / rootCount) * TWO_PI + rng.range(-0.14, 0.14);
      const length = rng.range(95.0, 165.0);
      const startY = baseY + rng.range(18.0, 28.0);
      const rootRad = baseRadius * rng.range(0.30, 0.40);
      const meanderAmp = rng.range(6.0, 16.0) * (rIdx % 2 === 0 ? 1.0 : -1.0);
      const dirX = Math.cos(azimuth);
      const dirZ = Math.sin(azimuth);
      const perpX = -dirZ;
      const perpZ = dirX;

      const startDist = baseRadius * 0.48;
      const sampleRootAt = (t: number): { wx: number; wz: number; wy: number; rad: number } => {
        const dist = startDist + t * length;
        const curve = Math.sin(t * Math.PI * 1.15) * meanderAmp;
        const wx = site.x + dirX * dist + perpX * curve;
        const wz = site.z + dirZ * dist + perpZ * curve;
        const groundY = terrainData.sampleHeight(wx, wz);
        const rad = rootRad * (1.0 - t * 0.86);

        // Smooth transition from trunk shoulder -> terrain contour hug -> buried underground tip
        const shoulderWeight = Math.pow(1.0 - smoothstep(0.0, 0.34, t), 1.8);
        const shoulderY = startY * shoulderWeight + (groundY + rad * 0.32) * (1.0 - shoulderWeight);
        const tipBury = smoothstep(0.74, 1.0, t) * (rad * 2.1 + 3.2);
        const wy = shoulderY - tipBury;
        return { wx, wz, wy, rad };
      };

      appendOrthonormalTube(
        woodBuf,
        24,
        12,
        (t) => {
          const p = sampleRootAt(t);
          return {
            x: p.wx,
            y: p.wy,
            z: p.wz,
            radius: p.rad,
            twist: t * 1.4 * trunkTwistSign,
            fluteAmp: 0.14 * (1.0 - t * 0.5),
            fluteFreq: 4.0,
            veinStrength: 0.88 * (1.0 - smoothstep(0.84, 1.0, t)),
            veinCount: 3.0,
            veinPhase: rIdx * 0.7,
            treeProgress: 0.08 + (1.0 - t) * 0.14,
            ao: 0.48 + 0.32 * (1.0 - t * 0.65),
            windWeight: 0.0
          };
        },
        (rIdx + 1) / rootCount
      );

      const tipSample = sampleRootAt(1.0);
      const tipGroundY = terrainData.sampleHeight(tipSample.wx, tipSample.wz);
      const tipDelta = tipSample.wy - tipGroundY;
      if (tipDelta > maxRootTipDeltaY) {
        maxRootTipDeltaY = tipDelta;
      }

      const shoulderSample = sampleRootAt(0.42);
      rootSegments.push({
        startX: site.x + dirX * (baseRadius * 0.78),
        startZ: site.z + dirZ * (baseRadius * 0.78),
        endX: shoulderSample.wx,
        endZ: shoulderSample.wz,
        fullEndX: tipSample.wx,
        fullEndZ: tipSample.wz,
        radius: rootRad * 0.78,
        azimuth,
        length
      });

      const surfacePortion = sampleRootAt(0.74);
      rootTips.push({
        x: surfacePortion.wx,
        y: Math.max(terrainData.sampleHeight(surfacePortion.wx, surfacePortion.wz), WATER_LEVEL),
        z: surfacePortion.wz,
        azimuth
      });

      // Secondary branching root fork on alternating primary roots
      if (rIdx % 2 === 0) {
        const forkBase = sampleRootAt(0.46);
        const forkAngle = azimuth + (rIdx % 4 === 0 ? 0.46 : -0.46);
        const forkLen = rng.range(42.0, 68.0);
        const fDirX = Math.cos(forkAngle);
        const fDirZ = Math.sin(forkAngle);
        const forkRad = forkBase.rad * 0.72;
        appendOrthonormalTube(
          woodBuf,
          12,
          8,
          (t) => {
            const fx = forkBase.wx + fDirX * t * forkLen;
            const fz = forkBase.wz + fDirZ * t * forkLen;
            const fg = terrainData.sampleHeight(fx, fz);
            const rHere = forkRad * (1.0 - t * 0.85);
            const fy =
              forkBase.wy * (1.0 - smoothstep(0.0, 0.35, t)) +
              (fg + rHere * 0.20) * smoothstep(0.0, 0.35, t) -
              smoothstep(0.68, 1.0, t) * (rHere * 2.1 + 3.0);
            return {
              x: fx,
              y: fy,
              z: fz,
              radius: rHere,
              twist: t * 0.8,
              fluteAmp: 0.10,
              fluteFreq: 3.0,
              veinStrength: 0.72 * (1.0 - smoothstep(0.80, 1.0, t)),
              veinCount: 2.0,
              veinPhase: rIdx * 1.1,
              treeProgress: 0.05 + (1.0 - t) * 0.10,
              ao: 0.50,
              windWeight: 0.0
            };
          },
          0.35 + rIdx * 0.05
        );
      }
    }

    // 7 Gigantic Arching Primary Sky-Boughs + 14 Secondary Sub-Boughs (Yggdrasil Sky Vault)
    const boughCount = 7;
    const crownClusters: Array<{ x: number; y: number; z: number; rx: number; ry: number; rz: number; isBlossom: boolean; seed: number }> = [];
    const curtainAnchors: Array<{ x: number; y: number; z: number; len: number; halfW: number; seed: number }> = [];
    const skyStreamStarts: Array<{ x: number; y: number; z: number; angle: number }> = [];
    let maxBoughReach = 0.0;

    for (let b = 0; b < boughCount; b++) {
      const launchT = 0.63 + (b % 3) * 0.11;
      const launchCenter = sampleTrunkCenter(launchT);
      const bAngle = (b / boughCount) * TWO_PI + rng.range(-0.16, 0.16);
      const bSpan = rng.range(245.0, 330.0);
      if (bSpan > maxBoughReach) maxBoughReach = bSpan;

      const archApex = rng.range(58.0, 96.0);
      const endDrop = rng.range(-12.0, 22.0);
      const sweepCurve = rng.range(-38.0, 38.0);
      const dirX = Math.cos(bAngle);
      const dirZ = Math.sin(bAngle);
      const perpX = -dirZ;
      const perpZ = dirX;
      const bBaseRad = launchCenter.r * rng.range(0.56, 0.70);

      const sampleBoughAt = (t: number): { x: number; y: number; z: number; r: number } => {
        const dist = t * bSpan;
        const lat = Math.sin(t * Math.PI) * sweepCurve;
        const rise = Math.sin(Math.pow(t, 0.72) * Math.PI * 0.88) * archApex + t * endDrop;
        return {
          x: launchCenter.x + dirX * dist + perpX * lat,
          y: launchCenter.y + rise,
          z: launchCenter.z + dirZ * dist + perpZ * lat,
          r: bBaseRad * (1.0 - t * 0.84)
        };
      };

      appendOrthonormalTube(
        woodBuf,
        28,
        12,
        (t) => {
          const p = sampleBoughAt(t);
          return {
            x: p.x,
            y: p.y,
            z: p.z,
            radius: p.r,
            twist: t * 2.2 * trunkTwistSign,
            fluteAmp: 0.10,
            fluteFreq: 4.0,
            veinStrength: 0.86 * (1.0 - t * 0.25),
            veinCount: 4.0,
            veinPhase: b * 0.9,
            treeProgress: 0.56 + t * 0.44,
            ao: 0.60 + 0.36 * t,
            windWeight: 0.28 + t * 1.45
          };
        },
        b / boughCount
      );

      // Foliage clouds, canopy blossoms & hanging Pandoran curtains along primary sky-bough
      for (let k = 0; k < 6; k++) {
        const kt = 0.18 + k * 0.155;
        const bp = sampleBoughAt(kt);
        const spread = 22.0 + k * 3.8;
        crownClusters.push({
          x: bp.x + rng.range(-9.0, 9.0),
          y: bp.y + rng.range(6.0, 15.0),
          z: bp.z + rng.range(-9.0, 9.0),
          rx: spread * rng.range(1.05, 1.42),
          ry: spread * rng.range(0.42, 0.58),
          rz: spread * rng.range(1.05, 1.42),
          isBlossom: false,
          seed: rng.next()
        });
        // Overlapping flanking sub-cloud for painterly layered silhouette
        const sideAng = bAngle + (k % 2 === 0 ? 1.2 : -1.2);
        crownClusters.push({
          x: bp.x + Math.cos(sideAng) * spread * 0.68,
          y: bp.y + rng.range(3.0, 10.0),
          z: bp.z + Math.sin(sideAng) * spread * 0.68,
          rx: spread * rng.range(0.70, 0.94),
          ry: spread * rng.range(0.36, 0.50),
          rz: spread * rng.range(0.70, 0.94),
          isBlossom: false,
          seed: rng.next()
        });
        if (k >= 1) {
          crownClusters.push({
            x: bp.x + rng.range(-14.0, 14.0),
            y: bp.y + rng.range(1.0, 9.0),
            z: bp.z + rng.range(-14.0, 14.0),
            rx: rng.range(8.5, 13.5),
            ry: rng.range(5.0, 7.8),
            rz: rng.range(8.5, 13.5),
            isBlossom: true,
            seed: rng.next()
          });
        }
        const curtainsHere = k >= 2 ? 4 : 3;
        for (let c = 0; c < curtainsHere; c++) {
          curtainAnchors.push({
            x: bp.x + rng.range(-spread * 0.65, spread * 0.65),
            y: bp.y - rng.range(0.5, 4.5),
            z: bp.z + rng.range(-spread * 0.65, spread * 0.65),
            len: rng.range(28.0, 66.0),
            halfW: rng.range(1.15, 2.2),
            seed: rng.next()
          });
        }
      }

      const tipPt = sampleBoughAt(0.78);
      skyStreamStarts.push({ x: tipPt.x, y: tipPt.y + 2.5, z: tipPt.z, angle: bAngle });
      const midPt = sampleBoughAt(0.42);
      skyStreamStarts.push({ x: midPt.x, y: midPt.y + 5.0, z: midPt.z, angle: bAngle + 0.35 });

      // 2 Secondary Sub-Boughs per Primary Bough
      for (let sub = 0; sub < 2; sub++) {
        const subT = 0.32 + sub * 0.32;
        const subOrigin = sampleBoughAt(subT);
        const subAngle = bAngle + (sub === 0 ? 0.58 : -0.58) + rng.range(-0.14, 0.14);
        const subLen = rng.range(88.0, 136.0);
        const sDirX = Math.cos(subAngle);
        const sDirZ = Math.sin(subAngle);
        const subRad = subOrigin.r * 0.68;

        const sampleSubAt = (t: number): { x: number; y: number; z: number; r: number } => ({
          x: subOrigin.x + sDirX * t * subLen,
          y: subOrigin.y + Math.sin(t * Math.PI * 0.85) * 38.0 + t * 18.0,
          z: subOrigin.z + sDirZ * t * subLen,
          r: subRad * (1.0 - t * 0.86)
        });

        appendOrthonormalTube(
          woodBuf,
          16,
          8,
          (t) => {
            const p = sampleSubAt(t);
            return {
              x: p.x,
              y: p.y,
              z: p.z,
              radius: p.r,
              twist: t * 1.5,
              fluteAmp: 0.08,
              fluteFreq: 3.0,
              veinStrength: 0.78 * (1.0 - t * 0.3),
              veinCount: 3.0,
              veinPhase: b * 0.5 + sub,
              treeProgress: 0.74 + t * 0.26,
              ao: 0.68 + 0.28 * t,
              windWeight: 0.65 + t * 1.35
            };
          },
          (b * 2 + sub) / 14
        );

        for (let sk = 1; sk <= 2; sk++) {
          const spPt = sampleSubAt(sk * 0.46);
          crownClusters.push({
            x: spPt.x + rng.range(-6.0, 6.0),
            y: spPt.y + rng.range(5.0, 12.0),
            z: spPt.z + rng.range(-6.0, 6.0),
            rx: rng.range(20.0, 30.0),
            ry: rng.range(11.0, 16.5),
            rz: rng.range(20.0, 30.0),
            isBlossom: false,
            seed: rng.next()
          });
          crownClusters.push({
            x: spPt.x + rng.range(-9.0, 9.0),
            y: spPt.y + rng.range(1.0, 7.5),
            z: spPt.z + rng.range(-9.0, 9.0),
            rx: rng.range(7.0, 11.0),
            ry: rng.range(4.8, 7.2),
            rz: rng.range(7.0, 11.0),
            isBlossom: true,
            seed: rng.next()
          });
          curtainAnchors.push({
            x: spPt.x + rng.range(-7.5, 7.5),
            y: spPt.y - 1.5,
            z: spPt.z + rng.range(-7.5, 7.5),
            len: rng.range(24.0, 52.0),
            halfW: rng.range(1.1, 2.0),
            seed: rng.next()
          });
        }
      }
    }

    // Central Crown Apex Clusters above trunk top
    const apexCenter = sampleTrunkCenter(0.98);
    for (let a = 0; a < 12; a++) {
      const ang = (a / 12) * TWO_PI;
      const rad = a === 0 ? 0.0 : rng.range(24.0, 48.0);
      crownClusters.push({
        x: apexCenter.x + Math.cos(ang) * rad,
        y: apexCenter.y + rng.range(12.0, 42.0),
        z: apexCenter.z + Math.sin(ang) * rad,
        rx: rng.range(28.0, 42.0),
        ry: rng.range(15.0, 24.0),
        rz: rng.range(28.0, 42.0),
        isBlossom: false,
        seed: rng.next()
      });
      if (a % 3 === 0) {
        crownClusters.push({
          x: apexCenter.x + Math.cos(ang) * (rad * 0.72),
          y: apexCenter.y + rng.range(6.0, 26.0),
          z: apexCenter.z + Math.sin(ang) * (rad * 0.72),
          rx: rng.range(10.0, 16.0),
          ry: rng.range(6.0, 10.0),
          rz: rng.range(10.0, 16.0),
          isBlossom: true,
          seed: rng.next()
        });
      }
    }

    const woodGeom = new THREE.BufferGeometry();
    woodGeom.setAttribute('position', new THREE.Float32BufferAttribute(woodBuf.positions, 3));
    woodGeom.setAttribute('normal', new THREE.Float32BufferAttribute(woodBuf.normals, 3));
    woodGeom.setAttribute('uv', new THREE.Float32BufferAttribute(woodBuf.uvs, 2));
    woodGeom.setAttribute('aVeinMask', new THREE.Float32BufferAttribute(woodBuf.veinMasks, 1));
    woodGeom.setAttribute('aTreeProgress', new THREE.Float32BufferAttribute(woodBuf.treeProgress, 1));
    woodGeom.setAttribute('aTreeMeta', new THREE.Float32BufferAttribute(woodBuf.treeMeta, 4));
    woodGeom.setIndex(woodBuf.indices);
    woodGeom.computeVertexNormals();
    weldSeamNormals(woodGeom, woodBuf.seamPairs);
    woodGeom.computeBoundingBox();
    woodGeom.computeBoundingSphere();
    this.geometries.push(woodGeom);

    const woodMesh = new THREE.Mesh(woodGeom, this.woodMaterial);
    woodMesh.name = 'WorldTreeWood';
    woodMesh.layers.set(0);
    woodMesh.frustumCulled = false;
    this.group.add(woodMesh);

    // 2. Build Canopy Leaf Clouds, Blossoms & Hanging Pandoran Curtains
    const canopyGeom = this.buildCanopyAndCurtainsGeometry(crownClusters, curtainAnchors);
    this.geometries.push(canopyGeom);
    const canopyMesh = new THREE.Mesh(canopyGeom, this.canopyMaterial);
    canopyMesh.name = 'WorldTreeCanopy';
    canopyMesh.layers.set(0);
    canopyMesh.frustumCulled = false;
    this.group.add(canopyMesh);

    // 3. Build World-Feeding Energy Streams (Crown Sky Streams + Ground Root Ley-Streams)
    const streamGeom = this.buildEnergyStreamsGeometry(
      terrainData,
      rng,
      site,
      skyStreamStarts,
      rootTips
    );
    this.geometries.push(streamGeom);
    const streamMesh = new THREE.Mesh(streamGeom, this.streamMaterial);
    streamMesh.name = 'WorldTreeEnergyStreams';
    streamMesh.layers.set(0);
    streamMesh.renderOrder = 4;
    streamMesh.frustumCulled = false;
    this.group.add(streamMesh);

    // 4. Build Rising Spirit Spores / Seed-Wisps
    const sporeBuild = this.buildSpiritSporesGeometry(
      terrainData,
      rng,
      site,
      baseRadius,
      treeHeight,
      crownClusters,
      rootTips
    );
    this.sporeGeom = sporeBuild.geom;
    this.sporeFullCount = sporeBuild.fullCount;
    this.sporeGeom.instanceCount = Math.floor(this.sporeFullCount * preset.worldTreeSporeScale);
    this.geometries.push(this.sporeGeom);

    this.sporeMesh = new THREE.Mesh(this.sporeGeom, this.sporeMaterial);
    this.sporeMesh.name = 'WorldTreeSpores';
    this.sporeMesh.layers.set(1);
    this.sporeMesh.renderOrder = 5;
    this.sporeMesh.frustumCulled = false;
    this.group.add(this.sporeMesh);

    const boughSpan = Math.round(maxBoughReach * 2.0);
    this.anchor = {
      x: site.x,
      y: site.y,
      z: site.z,
      baseRadius,
      trunkCollisionRadius,
      clearingRadius: Math.max(72.0, baseRadius + 40.0),
      sanctuaryInnerRadius: trunkCollisionRadius + 3.0,
      sanctuaryOuterRadius: 118.0,
      colossalAvoidRadius: 128.0,
      height: treeHeight,
      boughSpan,
      roots: rootSegments
    };

    this.diagnostics = {
      x: site.x,
      y: site.y,
      z: site.z,
      baseRadius,
      trunkCollisionRadius,
      height: treeHeight,
      boughSpan,
      rootCount: rootSegments.length,
      maxRootTipDeltaY
    };
  }

  private buildCanopyAndCurtainsGeometry(
    clusters: ReadonlyArray<{ x: number; y: number; z: number; rx: number; ry: number; rz: number; isBlossom: boolean; seed: number }>,
    curtains: ReadonlyArray<{ x: number; y: number; z: number; len: number; halfW: number; seed: number }>
  ): THREE.BufferGeometry {
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const veinMasks: number[] = [];
    const treeProgress: number[] = [];
    const treeMeta: number[] = [];
    const indices: number[] = [];

    const rawLeafIco = new THREE.IcosahedronGeometry(1.0, 2);
    const rawBlossomIco = new THREE.IcosahedronGeometry(1.0, 1);
    const leafPos = rawLeafIco.getAttribute('position');
    const leafIdx = rawLeafIco.getIndex();
    const blosPos = rawBlossomIco.getAttribute('position');
    const blosIdx = rawBlossomIco.getIndex();

    for (let c = 0; c < clusters.length; c++) {
      const cl = clusters[c];
      const posAttr = cl.isBlossom ? blosPos : leafPos;
      const idxAttr = cl.isBlossom ? blosIdx : leafIdx;
      const baseV = positions.length / 3;
      const partKind = cl.isBlossom ? 2.0 : 1.0;

      for (let i = 0; i < posAttr.count; i++) {
        const vx = posAttr.getX(i);
        const vy = posAttr.getY(i);
        const vz = posAttr.getZ(i);
        const n1 = deterministicNoise3D(vx * 2.1 + c * 0.7, vy * 2.1, vz * 2.1, cl.seed * 31.7);
        const n2 = deterministicNoise3D(vx * 4.3 - c * 0.4, vy * 4.3, vz * 4.3, cl.seed * 17.3);
        const disp = 0.68 + 0.44 * n1 + 0.22 * n2;
        const flatBottom = vy < -0.18 ? vy * 0.64 : vy;

        const px = cl.x + vx * cl.rx * disp;
        const py = cl.y + flatBottom * cl.ry * disp;
        const pz = cl.z + vz * cl.rz * disp;

        const nLen = Math.hypot(vx, vy, vz) || 1.0;
        positions.push(px, py, pz);
        normals.push(vx / nLen, vy / nLen, vz / nLen);
        uvs.push(vx * 0.5 + 0.5, vy * 0.5 + 0.5);
        veinMasks.push(cl.isBlossom ? 0.65 : 0.15);
        treeProgress.push(0.85);
        const ao = clamp(0.46 + 0.52 * (vy * 0.5 + 0.5), 0.42, 1.0);
        const wind = cl.isBlossom ? 1.15 : 1.35;
        treeMeta.push(partKind, ao, wind, cl.seed);
      }

      if (idxAttr) {
        for (let i = 0; i < idxAttr.count; i++) {
          indices.push(baseV + idxAttr.getX(i));
        }
      } else {
        for (let i = 0; i < posAttr.count; i++) {
          indices.push(baseV + i);
        }
      }
    }

    rawLeafIco.dispose();
    rawBlossomIco.dispose();

    // Hanging Pandoran curtains/tendrils draping beneath sky-boughs (partKind = 3.0)
    const curtainSegs = 8;
    for (let c = 0; c < curtains.length; c++) {
      const ct = curtains[c];
      const yaw = ct.seed * TWO_PI;
      const sx = Math.cos(yaw);
      const sz = Math.sin(yaw);
      const nx = -sz;
      const nz = sx;
      const baseV = positions.length / 3;

      for (let s = 0; s <= curtainSegs; s++) {
        const t = s / curtainSegs;
        const taper = 1.0 - smoothstep(0.55, 1.0, t) * 0.88;
        const scallop = 0.72 + 0.28 * Math.sin(t * Math.PI * 3.5);
        const hw = ct.halfW * taper * scallop;
        const cy = ct.y - t * ct.len;
        const cx = ct.x + Math.sin(t * Math.PI + ct.seed * 6.0) * 1.25;
        const cz = ct.z + Math.cos(t * Math.PI + ct.seed * 4.0) * 1.25;

        positions.push(cx - sx * hw, cy, cz - sz * hw);
        positions.push(cx + sx * hw, cy, cz + sz * hw);
        normals.push(nx, 0.18, nz, nx, 0.18, nz);
        uvs.push(0.0, t, 1.0, t);
        veinMasks.push(t, t);
        treeProgress.push(0.88 + t * 0.12, 0.88 + t * 0.12);
        const ao = clamp(0.76 - 0.16 * (1.0 - t), 0.54, 0.94);
        const wind = 0.18 + t * t * 2.4;
        treeMeta.push(3.0, ao, wind, ct.seed, 3.0, ao, wind, ct.seed);
      }

      for (let s = 0; s < curtainSegs; s++) {
        const i0 = baseV + s * 2;
        indices.push(i0, i0 + 1, i0 + 2);
        indices.push(i0 + 1, i0 + 3, i0 + 2);
      }
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geom.setAttribute('aVeinMask', new THREE.Float32BufferAttribute(veinMasks, 1));
    geom.setAttribute('aTreeProgress', new THREE.Float32BufferAttribute(treeProgress, 1));
    geom.setAttribute('aTreeMeta', new THREE.Float32BufferAttribute(treeMeta, 4));
    geom.setIndex(indices);
    geom.computeBoundingBox();
    geom.computeBoundingSphere();
    return geom;
  }

  private buildEnergyStreamsGeometry(
    terrainData: TerrainData,
    rng: SeedRNG,
    site: { x: number; y: number; z: number },
    skyStarts: ReadonlyArray<{ x: number; y: number; z: number; angle: number }>,
    rootTips: ReadonlyArray<{ x: number; y: number; z: number; azimuth: number }>
  ): THREE.BufferGeometry {
    const positions: number[] = [];
    const streamMeta: number[] = [];
    const indices: number[] = [];

    const appendCrossedRibbon = (
      pts: THREE.Vector3[],
      widthStart: number,
      widthEnd: number,
      streamKind: number,
      phaseSeed: number
    ): void => {
      const segs = pts.length - 1;
      for (let plane = 0; plane < 2; plane++) {
        const baseV = positions.length / 3;
        for (let i = 0; i <= segs; i++) {
          const t = i / segs;
          const pCurr = pts[i];
          const pPrev = pts[Math.max(0, i - 1)];
          const pNext = pts[Math.min(segs, i + 1)];
          const tx = pNext.x - pPrev.x;
          const ty = pNext.y - pPrev.y;
          const tz = pNext.z - pPrev.z;
          const tLen = Math.hypot(tx, ty, tz) || 1.0;
          const ux = tx / tLen;
          const uy = ty / tLen;
          const uz = tz / tLen;

          let ox: number;
          let oy: number;
          let oz: number;
          if (plane === 0) {
            // Horizontal lateral ribbon normal
            const sx = -uz;
            const sz = ux;
            const sLen = Math.hypot(sx, sz) || 1.0;
            ox = sx / sLen;
            oy = 0.0;
            oz = sz / sLen;
          } else {
            // Orthogonal vertical-ish ribbon cross plane
            const cx = -uz;
            const cz = ux;
            const cLen = Math.hypot(cx, cz) || 1.0;
            const rx = cx / cLen;
            const rz = cz / cLen;
            ox = uy * rz;
            oy = uz * rx - ux * rz;
            oz = -uy * rx;
            const oLen = Math.hypot(ox, oy, oz) || 1.0;
            ox /= oLen;
            oy /= oLen;
            oz /= oLen;
          }

          const env = 0.65 + 0.55 * Math.sin(t * Math.PI);
          const halfW = (widthStart + (widthEnd - widthStart) * t) * env;
          positions.push(
            pCurr.x - ox * halfW,
            pCurr.y - oy * halfW,
            pCurr.z - oz * halfW,
            pCurr.x + ox * halfW,
            pCurr.y + oy * halfW,
            pCurr.z + oz * halfW
          );
          streamMeta.push(t, streamKind, phaseSeed, -1.0, t, streamKind, phaseSeed, 1.0);
        }

        for (let i = 0; i < segs; i++) {
          const i0 = baseV + i * 2;
          indices.push(i0, i0 + 1, i0 + 2, i0 + 1, i0 + 3, i0 + 2);
        }
      }
    };

    // 1. Crown & Sky Energy Streams sweeping outward across valleys, hills & lake
    const lake = terrainData.deepWaterZone;
    const lakeAngle = Math.atan2(lake.centerZ - site.z, lake.centerX - site.x);
    for (let i = 0; i < skyStarts.length; i++) {
      const st = skyStarts[i];
      const outAngle = i === 0 ? lakeAngle : st.angle + rng.range(-0.22, 0.22);
      const reach = rng.range(280.0, 460.0);
      const endGroundY = Math.max(
        terrainData.sampleHeight(st.x + Math.cos(outAngle) * reach, st.z + Math.sin(outAngle) * reach),
        WATER_LEVEL
      );
      const pts: THREE.Vector3[] = [];
      const steps = 64;
      const latSign = i % 2 === 0 ? 1.0 : -1.0;
      const dirX = Math.cos(outAngle);
      const dirZ = Math.sin(outAngle);
      const perpX = -dirZ;
      const perpZ = dirX;

      const targetY = endGroundY + rng.range(24.0, 58.0);
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        const sweep = Math.sin(t * Math.PI * 1.15) * 48.0 * latSign;
        const wx = clamp(st.x + dirX * reach * t + perpX * sweep, -HALF_WORLD + 24.0, HALF_WORLD - 24.0);
        const wz = clamp(st.z + dirZ * reach * t + perpZ * sweep, -HALF_WORLD + 24.0, HALF_WORLD - 24.0);
        const wy = st.y + (targetY - st.y) * Math.pow(t, 1.25) + Math.sin(t * Math.PI) * 44.0;
        pts.push(new THREE.Vector3(wx, wy, wz));
      }
      appendCrossedRibbon(pts, 3.2, 6.8, 0.0, rng.next());
    }

    // 2. Ground-hugging Root Ley-Streams fanning out toward groves, hills & riverbanks
    for (let i = 0; i < rootTips.length; i++) {
      const rt = rootTips[i];
      const outAngle = rt.azimuth + rng.range(-0.24, 0.24);
      const reach = rng.range(105.0, 200.0);
      const dirX = Math.cos(outAngle);
      const dirZ = Math.sin(outAngle);
      const perpX = -dirZ;
      const perpZ = dirX;
      const waveSign = i % 2 === 0 ? 1.0 : -1.0;
      const pts: THREE.Vector3[] = [];
      const steps = 36;
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        const meander = Math.sin(t * Math.PI * 1.6) * 16.0 * waveSign;
        const wx = clamp(rt.x + dirX * reach * t + perpX * meander, -HALF_WORLD + 24.0, HALF_WORLD - 24.0);
        const wz = clamp(rt.z + dirZ * reach * t + perpZ * meander, -HALF_WORLD + 24.0, HALF_WORLD - 24.0);
        const gY = Math.max(terrainData.sampleHeight(wx, wz), WATER_LEVEL);
        pts.push(new THREE.Vector3(wx, gY + 0.85 + Math.sin(t * Math.PI) * 0.95, wz));
      }
      appendCrossedRibbon(pts, 2.0, 4.2, 1.0, rng.next());
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geom.setAttribute('aStreamMeta', new THREE.Float32BufferAttribute(streamMeta, 4));
    geom.setIndex(indices);
    geom.computeBoundingBox();
    geom.computeBoundingSphere();
    return geom;
  }

  private buildSpiritSporesGeometry(
    terrainData: TerrainData,
    rng: SeedRNG,
    site: { x: number; y: number; z: number },
    baseRadius: number,
    treeHeight: number,
    clusters: ReadonlyArray<{ x: number; y: number; z: number; rx: number; ry: number; rz: number }>,
    rootTips: ReadonlyArray<{ x: number; y: number; z: number; azimuth: number }>
  ): { geom: THREE.InstancedBufferGeometry; fullCount: number } {
    const fullCount = 820;
    const sporeData = new Float32Array(fullCount * 4);
    const sporeParams = new Float32Array(fullCount * 4);

    for (let i = 0; i < fullCount; i++) {
      const mode = i % 10;
      let ax = site.x;
      let ay = site.y;
      let az = site.z;
      let orbitRad = 12.0;
      let riseH = 26.0;
      let sizeM = rng.range(0.22, 0.44);

      if (mode < 4 && clusters.length > 0) {
        // High sky-bough seed-wisps drifting softly off canopy clusters
        const cl = clusters[i % clusters.length];
        ax = cl.x + rng.range(-cl.rx * 0.65, cl.rx * 0.65);
        ay = cl.y - rng.range(3.0, 22.0);
        az = cl.z + rng.range(-cl.rz * 0.65, cl.rz * 0.65);
        orbitRad = rng.range(6.0, 20.0);
        riseH = rng.range(18.0, 44.0);
        sizeM = rng.range(0.65, 1.25);
      } else if (mode < 7 && rootTips.length > 0) {
        // Sanctuary root-ring spores rising around buttresses & ley-streams
        const rt = rootTips[i % rootTips.length];
        const ang = rng.range(0.0, TWO_PI);
        const r = rng.range(2.5, 28.0);
        ax = rt.x + Math.cos(ang) * r;
        az = rt.z + Math.sin(ang) * r;
        ay = Math.max(terrainData.sampleHeight(ax, az), WATER_LEVEL) + 0.35;
        orbitRad = rng.range(1.6, 5.2);
        riseH = rng.range(6.0, 16.0);
        sizeM = rng.range(0.10, 0.22);
      } else {
        // Trunk spiraling wisps hugging the sacred trunk
        const ang = rng.range(0.0, TWO_PI);
        const r = baseRadius + rng.range(1.5, 9.5);
        ax = site.x + Math.cos(ang) * r;
        az = site.z + Math.sin(ang) * r;
        ay = site.y + rng.range(2.0, treeHeight * 0.72);
        orbitRad = rng.range(2.5, 7.5);
        riseH = rng.range(12.0, 26.0);
        sizeM = rng.range(0.16, 0.36);
      }

      const o = i * 4;
      sporeData[o] = ax;
      sporeData[o + 1] = ay;
      sporeData[o + 2] = az;
      sporeData[o + 3] = rng.next();

      sporeParams[o] = orbitRad;
      sporeParams[o + 1] = riseH;
      sporeParams[o + 2] = sizeM;
      sporeParams[o + 3] = rng.next();
    }

    const geom = new THREE.InstancedBufferGeometry();
    geom.setAttribute(
      'position',
      new THREE.BufferAttribute(
        new Float32Array([-0.5, -0.5, 0.0, 0.5, -0.5, 0.0, 0.5, 0.5, 0.0, -0.5, 0.5, 0.0]),
        3
      )
    );
    geom.setAttribute(
      'uv',
      new THREE.BufferAttribute(new Float32Array([-1.0, -1.0, 1.0, -1.0, 1.0, 1.0, -1.0, 1.0]), 2)
    );
    geom.setIndex([0, 1, 2, 0, 2, 3]);
    geom.setAttribute('aSporeData', new THREE.InstancedBufferAttribute(sporeData, 4));
    geom.setAttribute('aSporeParams', new THREE.InstancedBufferAttribute(sporeParams, 4));
    geom.boundingSphere = new THREE.Sphere(
      new THREE.Vector3(site.x, site.y + treeHeight * 0.55, site.z),
      treeHeight * 1.4
    );
    return { geom, fullCount };
  }

  public getAnchor(): WorldTreeAnchor {
    return this.anchor;
  }

  public getDiagnostics(): WorldTreeDiagnostics {
    return this.diagnostics;
  }

  public setQualityPreset(preset: QualityPresetConfig): void {
    if (this.disposed) return;
    this.sporeGeom.instanceCount = Math.floor(this.sporeFullCount * preset.worldTreeSporeScale);
    this.sporeMesh.visible = this.sporeGeom.instanceCount > 0;
  }

  public update(_cameraPosition: THREE.Vector3, _mainFrustum?: THREE.Frustum): void {
    if (this.disposed) return;
    // GPU-driven vertex/fragment animation; monument stays visible across valley & sky reflections
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.group.parent) {
      this.group.parent.remove(this.group);
    }
    this.group.clear();

    for (let i = 0; i < this.geometries.length; i++) {
      this.geometries[i].dispose();
    }
    this.geometries.length = 0;

    this.woodMaterial.dispose();
    this.canopyMaterial.dispose();
    this.streamMaterial.dispose();
    this.sporeMaterial.dispose();
  }
}
