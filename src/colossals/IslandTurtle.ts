import * as THREE from 'three';
import {
  ColossalBase,
  ColossalMeshBuilder,
  clampNum,
  createColossalMaterial,
  createColossalMistMaterial,
  lerpAngleRad,
  smoothstepNum,
  solveTwoBoneIK,
  type ColossalMistUniforms,
  type ColossalSpawnContext,
  type ColossalUniforms
} from './ColossalBase';

interface TurtleLeg {
  readonly name: string;
  readonly sideSign: number;
  readonly foreSign: number;
  readonly phaseOffset: number;
  readonly hipLocal: THREE.Vector3;
  readonly hipPivot: THREE.Group;
  readonly kneePivot: THREE.Group;
  readonly plantWorld: THREE.Vector3;
  readonly nextWorld: THREE.Vector3;
  wasSwinging: boolean;
  initialized: boolean;
}

const TURTLE_UPPER_LEN = 9.8;
const TURTLE_LOWER_LEN = 9.0;
const TURTLE_BELLY_CLEARANCE = 10.2;
const TURTLE_STRIDE_PERIOD = 14.0;
const TURTLE_STRIDE_LEN = 14.0;
const TURTLE_SPEED = 1.75;

function evalCarapaceHeight(lx: number, lz: number): number {
  const rx = lx / 34.0;
  const rz = lz / 44.0;
  const r = Math.min(1.0, Math.hypot(rx, rz));
  const dome = 26.0 * Math.pow(Math.max(0.0, 1.0 - r * r), 0.62);
  const terrace = dome - 1.55 * Math.sin(dome * 0.72) * smoothstepNum(0.08, 0.85, r);
  const cragPeak =
    10.5 *
    Math.exp(-(((lx - 4.5) * (lx - 4.5)) / 145.0 + ((lz + 6.0) * (lz + 6.0)) / 185.0));
  const theta = Math.atan2(lz, lx);
  const scute = 1.15 * Math.cos(theta * 10.0) * smoothstepNum(0.25, 0.88, r);
  const rimTuck = (1.0 - smoothstepNum(0.88, 1.0, r)) * 1.0;
  return Math.max(-0.5, (terrace + cragPeak + scute) * rimTuck + (1.0 - rimTuck) * 0.4);
}

export class IslandTurtle extends ColossalBase {
  private readonly uniforms: ColossalUniforms;
  private readonly mistUniforms: ColossalMistUniforms;
  private readonly bodyPivot: THREE.Group;
  private readonly neckBasePivot: THREE.Group;
  private readonly neckMidPivot: THREE.Group;
  private readonly headPivot: THREE.Group;
  private readonly tailPivot: THREE.Group;
  private readonly legs: TurtleLeg[] = [];

  private readonly routeCurve: THREE.CatmullRomCurve3;
  private readonly routeLength: number;
  private routeDistance = 0;
  private readonly enterEndDistance: number;
  private readonly departStartDistance: number;

  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpNextPos = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpHeadWorld = new THREE.Vector3();
  private readonly tmpHipWorld = new THREE.Vector3();
  private readonly tmpFootWorld = new THREE.Vector3();
  private readonly tmpKneeWorld = new THREE.Vector3();
  private readonly tmpBendDir = new THREE.Vector3();
  private readonly tmpTargetDir = new THREE.Vector3();
  private readonly tmpLocalKnee = new THREE.Vector3();
  private readonly tmpLocalFoot = new THREE.Vector3();
  private readonly tmpParentInvQuat = new THREE.Quaternion();
  private readonly tmpRotQuat = new THREE.Quaternion();
  private readonly downVec = new THREE.Vector3(0, -1, 0);

  private currentYaw = 0;
  private currentPitch = 0;
  private currentRoll = 0;
  private currentBodyY = 0;
  private strideClock = 0;

  constructor(context: ColossalSpawnContext) {
    super(context, 'island_turtle', 52.0);
    this.maxGazeYaw = 0.65;
    this.maxGazePitch = 0.25;
    this.roamingTimeRemaining = context.debugMode
      ? 260.0
      : this.rng.range(165.0, 230.0);

    const matBundle = createColossalMaterial(context.shared, {
      speciesIndex: 0.0,
      glowHueMix: 0.35,
      side: THREE.FrontSide,
      transparent: false,
      depthWrite: true
    });
    const material = this.trackMaterial(matBundle.material);
    this.uniforms = matBundle.uniforms;

    const fernMatBundle = createColossalMaterial(context.shared, {
      speciesIndex: 0.0,
      glowHueMix: 0.35,
      side: THREE.DoubleSide,
      transparent: false,
      depthWrite: true
    });
    const fernMaterial = this.trackMaterial(fernMatBundle.material);

    const mistBundle = createColossalMistMaterial(context.shared);
    const mistMaterial = this.trackMaterial(mistBundle.material);
    this.mistUniforms = mistBundle.uniforms;

    this.bodyPivot = new THREE.Group();
    this.bodyPivot.position.y = TURTLE_BELLY_CLEARANCE;
    this.root.add(this.bodyPivot);

    // 1. Build Carapace + Plastron + Miniature Trees
    const carapaceMesh = new THREE.Mesh(
      this.trackGeometry(this.buildCarapaceAndFloraGeometry()),
      material
    );
    carapaceMesh.frustumCulled = false;
    this.bodyPivot.add(carapaceMesh);

    // 1b. Cliff Ferns (DoubleSide for crisp silhouette from every angle)
    const fernMesh = new THREE.Mesh(
      this.trackGeometry(this.buildCliffFernsGeometry()),
      fernMaterial
    );
    fernMesh.frustumCulled = false;
    this.bodyPivot.add(fernMesh);

    // 2. Trailing Mist Wisps along carapace flanks
    const mistMesh = new THREE.Mesh(
      this.trackGeometry(this.buildMistWispsGeometry()),
      mistMaterial
    );
    mistMesh.renderOrder = 0;
    mistMesh.frustumCulled = false;
    this.bodyPivot.add(mistMesh);

    // 3. Neck & Ancient Head
    this.neckBasePivot = new THREE.Group();
    this.neckBasePivot.position.set(0, 3.2, 36.5);
    this.bodyPivot.add(this.neckBasePivot);

    const neckBaseMesh = new THREE.Mesh(
      this.trackGeometry(this.buildNeckSegmentGeometry(10.0, 5.1, 4.1)),
      material
    );
    this.neckBasePivot.add(neckBaseMesh);

    this.neckMidPivot = new THREE.Group();
    this.neckMidPivot.position.set(0, 1.4, 9.2);
    this.neckBasePivot.add(this.neckMidPivot);

    const neckMidMesh = new THREE.Mesh(
      this.trackGeometry(this.buildNeckSegmentGeometry(9.2, 4.1, 3.3)),
      material
    );
    this.neckMidPivot.add(neckMidMesh);

    this.headPivot = new THREE.Group();
    this.headPivot.position.set(0, 1.2, 8.6);
    this.neckMidPivot.add(this.headPivot);

    const headMesh = new THREE.Mesh(
      this.trackGeometry(this.buildHeadGeometry()),
      material
    );
    this.headPivot.add(headMesh);

    // 4. Tail
    this.tailPivot = new THREE.Group();
    this.tailPivot.position.set(0, 1.8, -38.0);
    this.bodyPivot.add(this.tailPivot);

    const tailMesh = new THREE.Mesh(
      this.trackGeometry(this.buildTailGeometry()),
      material
    );
    this.tailPivot.add(tailMesh);

    // 5. Four Articulated Limbs
    const legSpecs: Array<{
      name: string;
      sideSign: number;
      foreSign: number;
      phaseOffset: number;
      x: number;
      z: number;
    }> = [
      { name: 'FL', sideSign: -1, foreSign: 1, phaseOffset: 0.0, x: -18.5, z: 20.5 },
      { name: 'FR', sideSign: 1, foreSign: 1, phaseOffset: 0.5, x: 18.5, z: 20.5 },
      { name: 'BL', sideSign: -1, foreSign: -1, phaseOffset: 0.75, x: -18.5, z: -20.5 },
      { name: 'BR', sideSign: 1, foreSign: -1, phaseOffset: 0.25, x: 18.5, z: -20.5 }
    ];

    const upperLegGeom = this.trackGeometry(this.buildUpperLegGeometry());
    const lowerLegGeom = this.trackGeometry(this.buildLowerLegAndFootGeometry());

    for (const spec of legSpecs) {
      const hipPivot = new THREE.Group();
      hipPivot.position.set(spec.x, 2.0, spec.z);
      this.bodyPivot.add(hipPivot);

      const upperMesh = new THREE.Mesh(upperLegGeom, material);
      hipPivot.add(upperMesh);

      const kneePivot = new THREE.Group();
      kneePivot.position.set(0, -TURTLE_UPPER_LEN, 0);
      hipPivot.add(kneePivot);

      const lowerMesh = new THREE.Mesh(lowerLegGeom, material);
      kneePivot.add(lowerMesh);

      this.legs.push({
        name: spec.name,
        sideSign: spec.sideSign,
        foreSign: spec.foreSign,
        phaseOffset: spec.phaseOffset,
        hipLocal: new THREE.Vector3(spec.x, 2.0, spec.z),
        hipPivot,
        kneePivot,
        plantWorld: new THREE.Vector3(),
        nextWorld: new THREE.Vector3(),
        wasSwinging: false,
        initialized: false
      });
    }

    // 6. Select Outer Mountain Ridge Route
    const route = this.buildRidgeRoute(context.playerPos);
    this.routeCurve = route.curve;
    this.routeLength = Math.max(200.0, this.routeCurve.getLength());
    this.enterEndDistance = route.enterDist;
    this.departStartDistance = route.departDist;

    if (this.debugMode) {
      this.state = 'roaming';
      this.routeDistance = route.debugStartDist;
    } else {
      this.state = 'entering';
      this.routeDistance = 0.0;
    }

    this.initializePoseAtDistance(this.routeDistance);
  }

  private buildCarapaceAndFloraGeometry(): THREE.BufferGeometry {
    const builder = new ColossalMeshBuilder();
    const angSegs = 48;
    const radSegs = 24;
    const baseVert = builder.positions.length / 3;
    const stride = angSegs + 1;

    // Carapace dome (polar grid) + curled marginal shell bridge wall sealing cleanly into plastron
    const bridgeRings = 3;
    const totalRings = radSegs + bridgeRings;
    for (let rIdx = 0; rIdx <= totalRings; rIdx++) {
      const isBridge = rIdx > radSegs;
      const rNorm = isBridge ? 1.0 : rIdx / radSegs;
      let scaleR = rNorm;
      let bridgeY = 0.0;
      if (rIdx === radSegs + 1) {
        scaleR = 1.015;
        bridgeY = -1.45;
      } else if (rIdx === radSegs + 2) {
        scaleR = 0.945;
        bridgeY = -3.85;
      } else if (rIdx === radSegs + 3) {
        scaleR = 0.70;
        bridgeY = -4.60;
      }

      for (let aIdx = 0; aIdx <= angSegs; aIdx++) {
        const u = aIdx / angSegs;
        const theta = u * Math.PI * 2.0;
        const lx = Math.cos(theta) * 34.0 * scaleR;
        const lz = Math.sin(theta) * 44.0 * scaleR;
        const scuteGroove = Math.abs(Math.sin(theta * 5.0));
        const ly = isBridge
          ? bridgeY + (rIdx === radSegs + 1 ? 0.35 * scuteGroove : 0.0)
          : evalCarapaceHeight(lx, lz);
        const ao = isBridge
          ? clampNum(0.42 + 0.18 * (totalRings - rIdx) / bridgeRings, 0.38, 0.68)
          : clampNum(0.62 + 0.34 * (1.0 - rNorm * 0.65) + 0.08 * scuteGroove, 0.45, 1.0);
        // Smooth rock-to-moss gradient via evalTurtleAlbedo without hard radial wedges
        const matZone = 0.0;
        const bio = isBridge ? 0.0 : smoothstepNum(0.16, 0.86, rNorm) * 0.55;
        const vUvCoord = isBridge ? 1.0 : rNorm;
        builder.addVertex(lx, ly, lz, u, vUvCoord, matZone, bio, ao, 0.0);
      }
    }

    for (let rIdx = 0; rIdx < totalRings; rIdx++) {
      for (let aIdx = 0; aIdx < angSegs; aIdx++) {
        const i0 = baseVert + rIdx * stride + aIdx;
        const i1 = i0 + 1;
        const i2 = i0 + stride;
        const i3 = i2 + 1;
        if (rIdx > 0) {
          builder.addTriangle(i0, i1, i2);
        }
        builder.addTriangle(i1, i3, i2);
      }
    }

    // Broad sculpted plastron (ventral shell plate sealed snugly inside marginal bridge wall)
    builder.appendSculptedEllipsoid(0, -2.2, 0, 32.0, 5.4, 41.5, 14, 28, (nx, ny, nz, px, py, pz) => {
      const topFlatten = ny > 0.15 ? -2.2 + (py + 2.2) * 0.45 : py;
      const ridge = Math.sin(nx * 4.5 + nz * 3.0) * 0.40;
      return {
        x: px,
        y: topFlatten + ridge * 0.30,
        z: pz,
        zone: 0.0,
        bio: 0.0,
        ao: clampNum(0.42 + 0.45 * (ny * 0.5 + 0.5), 0.38, 0.92),
        wave: 0.0
      };
    });

    // 6 Miniature Gnarled Living Trees anchored flush into carapace surface
    const treePlacements: Array<[number, number, number]> = [
      [-6.5, 4.0, 9.8],
      [7.2, -5.5, 10.6],
      [-14.5, -12.0, 8.2],
      [13.0, 11.5, 8.8],
      [1.5, -19.0, 7.6],
      [-3.5, 18.5, 7.2]
    ];

    for (let tIdx = 0; tIdx < treePlacements.length; tIdx++) {
      const [tx, tz, tHeight] = treePlacements[tIdx];
      const baseH = evalCarapaceHeight(tx, tz) - 0.55;
      const leanX = Math.cos(tIdx * 2.1 + 0.5) * 1.15;
      const leanZ = Math.sin(tIdx * 1.7 + 1.1) * 1.15;
      const baseRad = tHeight * 0.072;

      builder.appendLoftedTube(8, 8, (t) => {
        const flare = Math.exp(-t * 4.5) * 0.55;
        return {
          x: tx + leanX * t * t,
          y: baseH + t * tHeight * 0.72,
          z: tz + leanZ * t * t,
          rx: baseRad * (1.0 - t * 0.68 + flare),
          zone: 0.0,
          bio: 0.0,
          ao: 0.58 + 0.35 * t,
          wave: 0.0,
          ridgeAmp: 0.16,
          ridgeFreq: 4.0,
          twist: t * 1.8
        };
      });

      // 3 overlapping organic foliage crown clusters per miniature tree
      const crownBaseX = tx + leanX;
      const crownBaseY = baseH + tHeight * 0.72;
      const crownBaseZ = tz + leanZ;
      for (let c = 0; c < 3; c++) {
        const ang = c * 2.094 + tIdx * 0.9;
        const offR = c === 0 ? 0.0 : tHeight * 0.18;
        const cx = crownBaseX + Math.cos(ang) * offR;
        const cy = crownBaseY + (c === 0 ? tHeight * 0.18 : tHeight * 0.08);
        const cz = crownBaseZ + Math.sin(ang) * offR;
        const rx = tHeight * (c === 0 ? 0.34 : 0.27);
        const ry = tHeight * (c === 0 ? 0.22 : 0.17);
        builder.appendSculptedEllipsoid(cx, cy, cz, rx, ry, rx, 7, 10, (nx, ny, nz, px, py, pz) => {
          const tuft = 1.0 + 0.18 * Math.sin(nx * 5.0 + nz * 4.0);
          return {
            x: cx + (px - cx) * tuft,
            y: cy + (py - cy) * tuft,
            z: cz + (pz - cz) * tuft,
            zone: 1.0,
            bio: ny > 0.2 ? 0.12 : 0.0,
            ao: clampNum(0.55 + 0.42 * (ny * 0.5 + 0.5), 0.42, 1.0),
            wave: clampNum(0.35 + 0.50 * (ny * 0.5 + 0.5), 0.15, 0.95)
          };
        });
      }
    }

    return builder.toBufferGeometry();
  }

  private buildCliffFernsGeometry(): THREE.BufferGeometry {
    const builder = new ColossalMeshBuilder();
    // 16 Cliff Ferns anchored on mossy ledges
    for (let f = 0; f < 16; f++) {
      const ang = (f / 16) * Math.PI * 2.0 + 0.37;
      const distNorm = 0.34 + ((f * 7) % 11) * 0.042;
      const fx = Math.cos(ang) * 34.0 * distNorm;
      const fz = Math.sin(ang) * 44.0 * distNorm;
      const fy = evalCarapaceHeight(fx, fz) - 0.18;
      const fernRadius = 2.6 + (f % 3) * 0.65;

      for (let frond = 0; frond < 5; frond++) {
        const fa = ang + (frond / 5) * Math.PI * 2.0;
        const dx = Math.cos(fa);
        const dz = Math.sin(fa);
        const sx = -dz;
        const sz = dx;
        const segs = 4;
        const fBase = builder.positions.length / 3;
        for (let s = 0; s <= segs; s++) {
          const ft = s / segs;
          const reach = ft * fernRadius;
          const archY = Math.sin(ft * Math.PI * 0.78) * 1.45 - ft * ft * 0.45;
          const halfW = (1.0 - ft * 0.85) * 0.62;
          const cx = fx + dx * reach;
          const cy = fy + archY;
          const cz = fz + dz * reach;
          builder.addVertex(cx - sx * halfW, cy, cz - sz * halfW, 0, ft, 1.0, 0.0, 0.78, ft * 0.55);
          builder.addVertex(cx + sx * halfW, cy, cz + sz * halfW, 1, ft, 1.0, 0.0, 0.78, ft * 0.55);
        }
        for (let s = 0; s < segs; s++) {
          const i0 = fBase + s * 2;
          builder.addTriangle(i0, i0 + 1, i0 + 2);
          builder.addTriangle(i0 + 1, i0 + 3, i0 + 2);
        }
      }
    }

    return builder.toBufferGeometry();
  }

  private buildMistWispsGeometry(): THREE.BufferGeometry {
    const positions: number[] = [];
    const uvs: number[] = [];
    const seeds: number[] = [];
    const indices: number[] = [];

    const specs: Array<{ x: number; y: number; z: number; len: number; h: number; seed: number }> = [
      { x: -30.5, y: 9.5, z: 10.0, len: 22.0, h: 6.5, seed: 0.13 },
      { x: -29.0, y: 14.0, z: -8.0, len: 24.0, h: 7.2, seed: 0.37 },
      { x: -24.0, y: 11.0, z: -24.0, len: 19.0, h: 5.8, seed: 0.61 },
      { x: 30.5, y: 10.5, z: 8.0, len: 22.0, h: 6.5, seed: 0.24 },
      { x: 28.5, y: 15.0, z: -10.0, len: 23.0, h: 7.0, seed: 0.52 },
      { x: 23.0, y: 11.5, z: -25.0, len: 18.0, h: 5.5, seed: 0.84 }
    ];

    const segs = 10;
    for (const sp of specs) {
      const base = positions.length / 3;
      const sideSign = sp.x < 0 ? -1 : 1;
      for (let i = 0; i <= segs; i++) {
        const u = i / segs;
        const z = sp.z - u * sp.len;
        const flare = Math.sin(u * Math.PI) * 2.4 * sideSign;
        const x = sp.x + flare;
        const yBot = sp.y - sp.h * 0.4;
        const yTop = sp.y + sp.h * 0.6;

        positions.push(x, yBot, z, x, yTop, z);
        uvs.push(u, 0.0, u, 1.0);
        seeds.push(sp.seed, sp.seed);
      }
      for (let i = 0; i < segs; i++) {
        const i0 = base + i * 2;
        indices.push(i0, i0 + 1, i0 + 2, i0 + 1, i0 + 3, i0 + 2);
      }
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geom.setAttribute('aMistSeed', new THREE.Float32BufferAttribute(seeds, 1));
    geom.setIndex(indices);
    geom.computeBoundingBox();
    geom.computeBoundingSphere();
    return geom;
  }

  private buildNeckSegmentGeometry(length: number, rStart: number, rEnd: number): THREE.BufferGeometry {
    const builder = new ColossalMeshBuilder();
    builder.appendLoftedTube(10, 14, (t) => ({
      x: 0,
      y: Math.sin(t * Math.PI) * 0.55 + t * 1.1,
      z: t * length,
      rx: rStart + (rEnd - rStart) * t,
      rz: (rStart + (rEnd - rStart) * t) * 0.88,
      zone: 0.0,
      bio: 0.0,
      ao: 0.68 + 0.22 * t,
      ridgeAmp: 0.08,
      ridgeFreq: 6.0
    }));
    // Smooth joint collar sphere at base
    builder.appendSculptedEllipsoid(0, 0, 0, rStart * 1.04, rStart * 0.94, rStart * 1.04, 8, 12);
    return builder.toBufferGeometry();
  }

  private buildHeadGeometry(): THREE.BufferGeometry {
    const builder = new ColossalMeshBuilder();
    // Broad ancient tortoise cranium with layered brow plates and serene rounded beak
    builder.appendSculptedEllipsoid(0, 0.4, 3.8, 3.4, 2.85, 4.75, 14, 18, (nx, ny, nz, px, py, pz) => {
      const brow = ny > 0.2 && nz > 0.1 ? 0.55 * Math.cos(nx * 2.2) : 0.0;
      const jawTaper = nz > 0.55 ? 1.0 - 0.24 * (nz - 0.55) : 1.0;
      return {
        x: px * jawTaper,
        y: py + brow,
        z: pz,
        zone: ny > 0.35 ? 1.0 : 0.0,
        bio: 0.0,
        ao: clampNum(0.58 + 0.36 * (ny * 0.5 + 0.5), 0.45, 0.98),
        wave: 0.0
      };
    });
    // Calm lower jaw plate
    builder.appendSculptedEllipsoid(0, -1.3, 3.5, 2.65, 1.25, 3.85, 10, 14);
    // Gentle deep-set eyes (warm amber glowMask)
    for (const side of [-1, 1]) {
      builder.appendSculptedEllipsoid(
        side * 2.75,
        0.65,
        5.15,
        0.65,
        0.55,
        0.72,
        8,
        10,
        (_nx, _ny, _nz, px, py, pz) => ({
          x: px,
          y: py,
          z: pz,
          zone: 3.0,
          bio: 0.92,
          ao: 0.95,
          wave: 0.0
        })
      );
    }
    return builder.toBufferGeometry();
  }

  private buildTailGeometry(): THREE.BufferGeometry {
    const builder = new ColossalMeshBuilder();
    builder.appendLoftedTube(12, 12, (t) => ({
      x: 0,
      y: -t * 3.8,
      z: -t * 18.0,
      rx: 3.8 * (1.0 - t * 0.85),
      rz: 3.2 * (1.0 - t * 0.85),
      zone: t < 0.45 ? 1.0 : 0.0,
      bio: 0.0,
      ao: 0.60 + 0.28 * (1.0 - t),
      ridgeAmp: 0.14,
      ridgeFreq: 5.0
    }));
    return builder.toBufferGeometry();
  }

  private buildUpperLegGeometry(): THREE.BufferGeometry {
    const builder = new ColossalMeshBuilder();
    // Shoulder collar nestled cleanly under carapace marginal overhang
    builder.appendSculptedEllipsoid(0, 0, 0, 5.1, 4.4, 5.1, 10, 14);
    builder.appendLoftedTube(10, 14, (t) => ({
      x: 0,
      y: -t * TURTLE_UPPER_LEN,
      z: 0,
      rx: 5.0 - 0.8 * t,
      rz: 5.0 - 0.8 * t,
      zone: 0.0,
      bio: 0.0,
      ao: 0.65 + 0.20 * (1.0 - t),
      ridgeAmp: 0.08,
      ridgeFreq: 6.0
    }));
    return builder.toBufferGeometry();
  }

  private buildLowerLegAndFootGeometry(): THREE.BufferGeometry {
    const builder = new ColossalMeshBuilder();
    // Rounded knee joint collar
    builder.appendSculptedEllipsoid(0, 0, 0, 4.7, 4.2, 4.7, 10, 14);
    builder.appendLoftedTube(10, 14, (t) => {
      const flare = smoothstepNum(0.65, 1.0, t) * 1.45;
      return {
        x: 0,
        y: -t * TURTLE_LOWER_LEN,
        z: 0,
        rx: 4.4 - 0.6 * t + flare,
        rz: 4.4 - 0.6 * t + flare,
        zone: 0.0,
        bio: 0.0,
        ao: 0.56 + 0.25 * (1.0 - t),
        ridgeAmp: 0.10,
        ridgeFreq: 5.0
      };
    });
    // 4 blunt stone-keratin toes around the cushioned footpad
    for (let toe = 0; toe < 4; toe++) {
      const a = -0.75 + (toe / 3) * 1.5;
      builder.appendSculptedEllipsoid(
        Math.sin(a) * 4.4,
        -TURTLE_LOWER_LEN + 1.05,
        Math.cos(a) * 4.6,
        1.45,
        1.15,
        2.15,
        6,
        8
      );
    }
    return builder.toBufferGeometry();
  }

  private buildRidgeRoute(playerPos: THREE.Vector3): {
    curve: THREE.CatmullRomCurve3;
    enterDist: number;
    departDist: number;
    debugStartDist: number;
  } {
    const spawn = this.terrainData.spawnPoint;
    if (this.debugMode) {
      const fwdX = spawn.lookAtX - spawn.x;
      const fwdZ = spawn.lookAtZ - spawn.z;
      const fwdLen = Math.max(1e-4, Math.hypot(fwdX, fwdZ));
      const fx = fwdX / fwdLen;
      const fz = fwdZ / fwdLen;
      const baseAngle = Math.atan2(fz, fx) + 0.42;

      // Sweep angular fan around right-background to avoid rimCorridorClear and guarantee clear ridge sightline
      let bestAngle = baseAngle;
      let bestScore = -Infinity;
      for (let i = 0; i < 19; i++) {
        const candA = baseAngle + (i - 9) * 0.085;
        let minClear = 0;
        let crestH = 0;
        let hitWater = false;
        const rSample = 585.0;
        const cx = Math.cos(candA) * rSample;
        const cz = Math.sin(candA) * rSample;
        if (this.terrainData.sampleWaterDepth(cx, cz) > 0.05) {
          hitWater = true;
        }
        crestH = this.terrainData.sampleHeight(cx, cz);

        // Sightline clearance vs foreground hills from spawn
        const dx = cx - spawn.x;
        const dz = cz - spawn.z;
        const totalD = Math.hypot(dx, dz);
        let occluded = 0;
        for (let step = 1; step <= 8; step++) {
          const frac = step / 9;
          const sx = spawn.x + dx * frac;
          const sz = spawn.z + dz * frac;
          const sh = this.terrainData.sampleHeight(sx, sz);
          const lineH = (spawn.y + 1.7) + (crestH + 22.0 - (spawn.y + 1.7)) * frac;
          if (sh > lineH) {
            occluded += sh - lineH;
          }
        }
        minClear = crestH - occluded * 4.0 - (hitWater ? 500 : 0);
        if (totalD < 340) minClear -= 200;
        if (minClear > bestScore) {
          bestScore = minClear;
          bestAngle = candA;
        }
      }

      const arcSpan = 1.15;
      const points: THREE.Vector3[] = [];
      for (let i = 0; i <= 14; i++) {
        const t = i / 14;
        const a = bestAngle - arcSpan * 0.45 + t * arcSpan;
        let bestR = 585.0;
        let bestH = -Infinity;
        for (let r = 460; r <= 700; r += 30) {
          const wx = Math.cos(a) * r;
          const wz = Math.sin(a) * r;
          if (this.terrainData.sampleWaterDepth(wx, wz) > 0.05) continue;
          const h = this.terrainData.sampleHeight(wx, wz);
          if (h > bestH) {
            bestH = h;
            bestR = r;
          }
        }
        if (i === 0 || i === 14) {
          bestR = 860.0;
        }
        const px = Math.cos(a) * bestR;
        const pz = Math.sin(a) * bestR;
        points.push(new THREE.Vector3(px, this.terrainData.sampleHeight(px, pz), pz));
      }
      const curve = new THREE.CatmullRomCurve3(points, false, 'catmullrom', 0.5);
      const len = curve.getLength();
      return {
        curve,
        enterDist: len * 0.14,
        departDist: len * 0.86,
        debugStartDist: len * 0.36
      };
    }

    // Default randomized mode: score 16 outer mountain ridge sectors (r in [440, 680]m)
    let bestSectorAngle = this.rng.range(0, Math.PI * 2.0);
    let bestScore = -Infinity;
    const arcSpan = this.rng.range(1.35, 1.85);
    const baseOffset = this.rng.range(0, Math.PI * 2.0);

    for (let s = 0; s < 16; s++) {
      const centerAngle = baseOffset + (s / 16) * Math.PI * 2.0;
      let sumH = 0;
      let valid = true;
      for (let k = -2; k <= 2; k++) {
        const a = centerAngle + k * 0.25;
        const r = 570.0;
        const wx = Math.cos(a) * r;
        const wz = Math.sin(a) * r;
        if (this.terrainData.sampleWaterDepth(wx, wz) > 0.05) {
          valid = false;
          break;
        }
        const dPlayer = Math.hypot(wx - playerPos.x, wz - playerPos.z);
        if (dPlayer < 320.0) {
          valid = false;
          break;
        }
        sumH += this.terrainData.sampleHeight(wx, wz);
      }
      const score = valid ? sumH + this.rng.range(-18, 18) : -9999;
      if (score > bestScore) {
        bestScore = score;
        bestSectorAngle = centerAngle;
      }
    }

    const dirSign = this.rng.chance(0.5) ? 1.0 : -1.0;
    const points: THREE.Vector3[] = [];
    for (let i = 0; i <= 16; i++) {
      const t = i / 16;
      const a = bestSectorAngle + dirSign * (-arcSpan * 0.5 + t * arcSpan);
      let chosenR = 570.0;
      let bestH = -Infinity;
      for (let r = 440; r <= 680; r += 30) {
        const wx = Math.cos(a) * r;
        const wz = Math.sin(a) * r;
        if (this.terrainData.sampleWaterDepth(wx, wz) > 0.05) continue;
        if (Math.hypot(wx - playerPos.x, wz - playerPos.z) < 310.0) continue;
        const h = this.terrainData.sampleHeight(wx, wz);
        if (h > bestH) {
          bestH = h;
          chosenR = r;
        }
      }
      if (i === 0 || i === 16) {
        chosenR = 880.0;
      } else if (i === 1 || i === 15) {
        chosenR = 760.0;
      }
      const px = Math.cos(a) * chosenR;
      const pz = Math.sin(a) * chosenR;
      points.push(new THREE.Vector3(px, this.terrainData.sampleHeight(px, pz), pz));
    }

    const curve = new THREE.CatmullRomCurve3(points, false, 'catmullrom', 0.5);
    const len = curve.getLength();
    return {
      curve,
      enterDist: len * 0.16,
      departDist: len * 0.84,
      debugStartDist: len * 0.35
    };
  }

  private initializePoseAtDistance(dist: number): void {
    const u = clampNum(dist / this.routeLength, 0.0, 1.0);
    const uNext = clampNum((dist + 8.0) / this.routeLength, 0.0, 1.0);
    this.routeCurve.getPointAt(u, this.tmpPos);
    this.routeCurve.getPointAt(uNext, this.tmpNextPos);
    this.tmpDir.subVectors(this.tmpNextPos, this.tmpPos);
    this.currentYaw = Math.atan2(this.tmpDir.x, this.tmpDir.z);

    const ground = this.sampleGroundBodyFrame(this.tmpPos.x, this.tmpPos.z, this.currentYaw);
    this.currentBodyY = ground.bodyY;
    this.currentPitch = ground.pitch;
    this.currentRoll = ground.roll;

    this.root.position.set(this.tmpPos.x, this.currentBodyY, this.tmpPos.z);
    this.root.rotation.set(this.currentPitch, this.currentYaw, this.currentRoll, 'YXZ');
    this.root.updateMatrixWorld(true);

    // Initialize foot pins in world space
    for (const leg of this.legs) {
      const footXZ = this.computeTargetFootXZ(leg, 0.5 * TURTLE_STRIDE_LEN);
      const fy = this.terrainData.sampleHeight(footXZ.x, footXZ.z);
      leg.plantWorld.set(footXZ.x, fy, footXZ.z);
      leg.nextWorld.copy(leg.plantWorld);
      leg.initialized = true;
    }
    this.solveAllLegsIK(0);
  }

  private sampleGroundBodyFrame(
    cx: number,
    cz: number,
    yaw: number
  ): { bodyY: number; maxBodyY: number; pitch: number; roll: number } {
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    const sampleCorner = (lx: number, lz: number): number => {
      const wx = cx + lx * cosY + lz * sinY;
      const wz = cz - lx * sinY + lz * cosY;
      return this.terrainData.sampleHeight(wx, wz);
    };
    const hC = this.terrainData.sampleHeight(cx, cz);
    const hFL = sampleCorner(-18.5, 20.5);
    const hFR = sampleCorner(18.5, 20.5);
    const hBL = sampleCorner(-18.5, -20.5);
    const hBR = sampleCorner(18.5, -20.5);

    const pitch = clampNum(
      -Math.atan2((hFL + hFR) * 0.5 - (hBL + hBR) * 0.5, 41.0),
      -0.32,
      0.32
    );
    const roll = clampNum(
      Math.atan2((hFR + hBR) * 0.5 - (hFL + hBL) * 0.5, 37.0),
      -0.28,
      0.28
    );

    // Compute strict downhill leg-reach ceiling so all 4 stance feet stay grounded
    const cosP = Math.cos(pitch);
    const sinP = Math.sin(pitch);
    const cosR = Math.cos(roll);
    const sinR = Math.sin(roll);
    const hipY = TURTLE_BELLY_CLEARANCE + 2.0;
    const maxVertBudget = 15.25;
    const cornerMaxBodyY = (lx: number, lz: number, h: number): number => {
      const hipOffset = (lx * sinR + hipY * cosR) * cosP - lz * sinP;
      return h + maxVertBudget - hipOffset;
    };

    const maxBodyY = Math.min(
      cornerMaxBodyY(-18.5, 20.5, hFL),
      cornerMaxBodyY(18.5, 20.5, hFR),
      cornerMaxBodyY(-18.5, -20.5, hBL),
      cornerMaxBodyY(18.5, -20.5, hBR)
    );

    const avgBodyY = 0.35 * hC + 0.1625 * (hFL + hFR + hBL + hBR);
    const bodyY = Math.min(avgBodyY, maxBodyY);
    return { bodyY, maxBodyY, pitch, roll };
  }

  private computeTargetFootXZ(
    leg: TurtleLeg,
    forwardLead: number
  ): { x: number; z: number } {
    const cosY = Math.cos(this.currentYaw);
    const sinY = Math.sin(this.currentYaw);
    const lx = leg.hipLocal.x + leg.sideSign * 1.4;
    const lz = leg.hipLocal.z + forwardLead;
    return {
      x: this.root.position.x + lx * cosY + lz * sinY,
      z: this.root.position.z - lx * sinY + lz * cosY
    };
  }

  protected onUpdateSpecies(
    dt: number,
    _elapsedTime: number,
    _playerPos: THREE.Vector3
  ): void {
    this.strideClock += dt;
    this.uniforms.uAnimPhase.value = this.strideClock;

    const speedFactor = this.state === 'gazing' ? 0.35 : 1.0;
    this.routeDistance += TURTLE_SPEED * speedFactor * dt;

    if (this.state === 'entering' && this.routeDistance >= this.enterEndDistance) {
      this.state = 'roaming';
    } else if (this.state === 'roaming') {
      this.roamingTimeRemaining -= dt;
      if (this.roamingTimeRemaining <= 0 || this.routeDistance >= this.departStartDistance) {
        this.beginDeparture();
      }
    }

    const u = clampNum(this.routeDistance / this.routeLength, 0.0, 1.0);
    const uAhead = clampNum((this.routeDistance + 12.0) / this.routeLength, 0.0, 1.0);
    this.routeCurve.getPointAt(u, this.tmpPos);
    this.routeCurve.getPointAt(uAhead, this.tmpNextPos);
    this.tmpDir.subVectors(this.tmpNextPos, this.tmpPos);

    if (Math.hypot(this.tmpDir.x, this.tmpDir.z) > 1e-4) {
      const targetYaw = Math.atan2(this.tmpDir.x, this.tmpDir.z);
      this.currentYaw = lerpAngleRad(
        this.currentYaw,
        targetYaw,
        1.0 - Math.exp(-dt * 1.4)
      );
    }

    const ground = this.sampleGroundBodyFrame(
      this.tmpPos.x,
      this.tmpPos.z,
      this.currentYaw
    );
    const smoothPos = 1.0 - Math.exp(-dt * 2.4);
    this.currentBodyY += (ground.bodyY - this.currentBodyY) * smoothPos;
    this.currentBodyY = Math.min(this.currentBodyY, ground.maxBodyY);
    this.currentPitch += (ground.pitch - this.currentPitch) * smoothPos;
    this.currentRoll += (ground.roll - this.currentRoll) * smoothPos;

    this.root.position.set(this.tmpPos.x, this.currentBodyY, this.tmpPos.z);
    this.root.rotation.set(this.currentPitch, this.currentYaw, this.currentRoll, 'YXZ');

    // Subtle slow breathing & amble sway on carapace
    const breathPhase = this.strideClock * 0.65;
    this.bodyPivot.position.y = TURTLE_BELLY_CLEARANCE + Math.sin(breathPhase) * 0.32;
    this.bodyPivot.rotation.z = Math.sin(this.strideClock * (Math.PI * 2.0 / TURTLE_STRIDE_PERIOD)) * 0.020;

    // Ancient head/neck gentle scan + gaze turning
    const idleYaw = Math.sin(this.strideClock * 0.22) * 0.09 * (1.0 - this.gazeWeight);
    const idlePitch = Math.sin(this.strideClock * 0.34) * 0.04 * (1.0 - this.gazeWeight);
    const totalYaw = idleYaw + this.gazeYawOffset * this.gazeWeight;
    const totalPitch = idlePitch + this.gazePitchOffset * this.gazeWeight;

    this.neckBasePivot.rotation.set(-totalPitch * 0.28, totalYaw * 0.32, 0);
    this.neckMidPivot.rotation.set(-totalPitch * 0.36, totalYaw * 0.36, 0);
    this.headPivot.rotation.set(-totalPitch * 0.36, totalYaw * 0.32, 0);

    this.tailPivot.rotation.y = Math.sin(this.strideClock * 0.45) * 0.08;
    this.tailPivot.rotation.x = Math.cos(this.strideClock * 0.35) * 0.03;

    this.root.updateMatrixWorld(true);
    this.solveAllLegsIK(dt);

    // Check departure completion beyond outer ridge & atmospheric fog
    if (this.state === 'departing') {
      const rFromCenter = Math.hypot(this.root.position.x, this.root.position.z);
      if (rFromCenter > 800.0) {
        this.mistUniforms.uFadeAlpha.value =
          1.0 - smoothstepNum(800.0, 845.0, rFromCenter);
      }
      if (this.routeDistance >= this.routeLength * 0.995 || rFromCenter > 845.0) {
        this.mistUniforms.uFadeAlpha.value = 0.0;
        this.markDisposed();
      }
    }
  }

  private solveAllLegsIK(dt: number): void {
    const swingFrac = 0.28;
    const cycleProgress = (this.strideClock / TURTLE_STRIDE_PERIOD) * 1.0;
    const maxSafeReach = (TURTLE_UPPER_LEN + TURTLE_LOWER_LEN - 0.12) * 0.96;

    // Pass 1: update foot targets and ensure bodyPivot height keeps all stance legs within 0.96 * maxReach
    let requiredDrop = 0.0;
    for (const leg of this.legs) {
      const phase = (cycleProgress + leg.phaseOffset) % 1.0;
      const isSwing = phase < swingFrac;

      if (isSwing && !leg.wasSwinging) {
        const targetXZ = this.computeTargetFootXZ(leg, TURTLE_STRIDE_LEN * 0.55);
        const ty = this.terrainData.sampleHeight(targetXZ.x, targetXZ.z);
        leg.nextWorld.set(targetXZ.x, ty, targetXZ.z);
      } else if (!isSwing && leg.wasSwinging) {
        leg.plantWorld.copy(leg.nextWorld);
      }
      leg.wasSwinging = isSwing;

      if (!leg.initialized || dt === 0) {
        leg.initialized = true;
      }

      if (!isSwing) {
        leg.hipPivot.getWorldPosition(this.tmpHipWorld);
        const dx = leg.plantWorld.x - this.tmpHipWorld.x;
        const dz = leg.plantWorld.z - this.tmpHipWorld.z;
        const horizSq = dx * dx + dz * dz;
        const dy = this.tmpHipWorld.y - leg.plantWorld.y;
        const maxDy = Math.sqrt(Math.max(1.0, maxSafeReach * maxSafeReach - horizSq));
        if (dy > maxDy) {
          requiredDrop = Math.max(requiredDrop, dy - maxDy);
        }
      }
    }

    if (requiredDrop > 0.0) {
      this.bodyPivot.position.y = Math.max(
        6.2,
        this.bodyPivot.position.y - Math.min(requiredDrop, 4.5)
      );
      this.root.updateMatrixWorld(true);
    }

    // Pass 2: solve 2-bone IK for all 4 legs
    for (const leg of this.legs) {
      const phase = (cycleProgress + leg.phaseOffset) % 1.0;
      const isSwing = phase < swingFrac;

      if (isSwing) {
        const s = smoothstepNum(0.0, 1.0, phase / swingFrac);
        const lift = Math.pow(Math.sin(s * Math.PI), 1.2) * 4.2;
        this.tmpFootWorld.lerpVectors(leg.plantWorld, leg.nextWorld, s);
        this.tmpFootWorld.y += lift;
      } else {
        // World-space pinned stance: zero ground sliding
        this.tmpFootWorld.copy(leg.plantWorld);
      }

      // Compute hip world position & solve 2-bone IK
      leg.hipPivot.getWorldPosition(this.tmpHipWorld);
      this.tmpBendDir
        .set(leg.sideSign * 0.65, 0.15, leg.foreSign * 0.75)
        .applyQuaternion(this.root.quaternion)
        .normalize();

      solveTwoBoneIK(
        this.tmpHipWorld,
        this.tmpFootWorld,
        TURTLE_UPPER_LEN,
        TURTLE_LOWER_LEN,
        this.tmpBendDir,
        this.tmpKneeWorld
      );

      // Orient hipPivot -> kneeWorld in bodyPivot local space
      this.bodyPivot.getWorldQuaternion(this.tmpParentInvQuat).invert();
      this.tmpTargetDir
        .subVectors(this.tmpKneeWorld, this.tmpHipWorld)
        .normalize()
        .applyQuaternion(this.tmpParentInvQuat);
      this.tmpRotQuat.setFromUnitVectors(this.downVec, this.tmpTargetDir);
      leg.hipPivot.quaternion.copy(this.tmpRotQuat);
      leg.hipPivot.updateMatrixWorld(true);

      // Orient kneePivot -> footWorld in hipPivot local space
      leg.hipPivot.getWorldQuaternion(this.tmpParentInvQuat).invert();
      this.tmpLocalKnee.copy(this.tmpKneeWorld);
      this.tmpLocalFoot.copy(this.tmpFootWorld);
      this.tmpTargetDir
        .subVectors(this.tmpLocalFoot, this.tmpLocalKnee)
        .normalize()
        .applyQuaternion(this.tmpParentInvQuat);
      this.tmpRotQuat.setFromUnitVectors(this.downVec, this.tmpTargetDir);
      leg.kneePivot.quaternion.copy(this.tmpRotQuat);
    }
  }

  public getHeadPosition(out = new THREE.Vector3()): THREE.Vector3 {
    this.headPivot.getWorldPosition(this.tmpHeadWorld);
    return out.copy(this.tmpHeadWorld);
  }

  public getFocusTargetPosition(out = new THREE.Vector3()): THREE.Vector3 {
    this.bodyPivot.getWorldPosition(out);
    out.y += 12.0;
    return out;
  }
}
