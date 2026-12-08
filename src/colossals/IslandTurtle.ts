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

const CARAPACE_RX = 35.0;
const CARAPACE_RZ = 46.0;

const TURTLE_UPPER_LEN = 13.5;
const TURTLE_LOWER_LEN = 12.6;
const TURTLE_BELLY_CLEARANCE = 16.6;
const TURTLE_STRIDE_PERIOD = 15.0;
const TURTLE_STRIDE_LEN = 15.5;
const TURTLE_SPEED = 1.72;

const NECK_NODE_COUNT = 8;
const NECK_SEG_LEN = 10.5;

function evalCarapaceHeight(lx: number, lz: number): number {
  const rx = lx / CARAPACE_RX;
  const rz = lz / CARAPACE_RZ;
  const r = Math.min(1.0, Math.hypot(rx, rz));
  const theta = Math.atan2(lz, lx);

  // Low-slung monumental rocky island plateau rather than a bloated sphere
  const basePlateau = 18.2 * Math.pow(Math.max(0.0, 1.0 - r * r), 0.54);

  // Stepped geological terraces across mid-slopes
  const stepWave = Math.sin(basePlateau * 0.62 + Math.cos(theta * 3.0) * 0.55);
  const terraced = basePlateau - 1.45 * stepWave * smoothstepNum(0.10, 0.84, r);

  // Asymmetric weathered mountain crag spire & secondary mossy saddle ridge
  const mainPeak =
    9.8 *
    Math.exp(-(((lx - 5.5) * (lx - 5.5)) / 165.0 + ((lz + 5.0) * (lz + 5.0)) / 215.0));
  const foreShoulder =
    5.4 *
    Math.exp(-(((lx + 9.0) * (lx + 9.0)) / 155.0 + ((lz - 12.5) * (lz - 12.5)) / 185.0));
  const aftCrag =
    4.6 *
    Math.exp(-(((lx - 3.0) * (lx - 3.0)) / 140.0 + ((lz + 24.0) * (lz + 24.0)) / 150.0));

  // Chiseled 12-plate marginal scutes around outer rim
  const scute = 1.35 * Math.cos(theta * 12.0) * smoothstepNum(0.32, 0.92, r);
  const rimTuck = 1.0 - smoothstepNum(0.89, 1.0, r) * 0.82;

  // Upturned anterior nuchal eave flaring proudly above the elongated neck socket (turtle_t400s / turtle_t428s)
  const foreAlign = smoothstepNum(0.48, 0.98, rz) * (1.0 - smoothstepNum(0.0, 0.60, Math.abs(rx)));
  const nuchalFlare = foreAlign * smoothstepNum(0.66, 1.0, r) * 8.8;

  // Cantilevered posterior pygal shelf
  const aftAlign = smoothstepNum(0.52, 0.98, -rz) * (1.0 - smoothstepNum(0.0, 0.66, Math.abs(rx)));
  const pygalFlare = aftAlign * smoothstepNum(0.70, 1.0, r) * 3.4;

  return Math.max(
    -0.4,
    (terraced + mainPeak + foreShoulder + aftCrag + scute) * rimTuck + nuchalFlare + pygalFlare
  );
}

export class IslandTurtle extends ColossalBase {
  private readonly bodyUniforms: ColossalUniforms;
  private readonly neckUniforms: ColossalUniforms;
  private readonly floraUniforms: ColossalUniforms;
  private readonly mistUniforms: ColossalMistUniforms;

  private readonly bodyPivot: THREE.Group;
  private readonly neckSocketPivot: THREE.Group;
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
  private readonly tmpHeadLocal = new THREE.Vector3();
  private readonly tmpHeadWorld = new THREE.Vector3();
  private readonly tmpBodyWorld = new THREE.Vector3();
  private readonly tmpHipWorld = new THREE.Vector3();
  private readonly tmpFootWorld = new THREE.Vector3();
  private readonly tmpKneeWorld = new THREE.Vector3();
  private readonly tmpBendDir = new THREE.Vector3();
  private readonly tmpTargetDir = new THREE.Vector3();
  private readonly tmpLocalKnee = new THREE.Vector3();
  private readonly tmpLocalFoot = new THREE.Vector3();
  private readonly tmpParentInvQuat = new THREE.Quaternion();
  private readonly tmpRotQuat = new THREE.Quaternion();
  private readonly tmpSpineEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly tmpSpineQuat = new THREE.Quaternion();
  private readonly tmpSpineStep = new THREE.Vector3();
  private readonly tmpSpineCursor = new THREE.Vector3();
  private readonly downVec = new THREE.Vector3(0, -1, 0);

  private currentYaw = 0;
  private currentPitch = 0;
  private currentRoll = 0;
  private currentBodyY = 0;
  private strideClock = 0;

  constructor(context: ColossalSpawnContext) {
    super(context, 'island_turtle', 74.0);
    this.maxGazeYaw = 1.02;
    this.maxGazePitch = 0.36;
    this.roamingTimeRemaining = context.debugMode
      ? 260.0
      : this.rng.range(165.0, 230.0);

    // 1. Opaque body/carapace/limbs material
    const bodyMatBundle = createColossalMaterial(context.shared, {
      speciesIndex: 0.0,
      glowHueMix: 0.35,
      side: THREE.FrontSide,
      transparent: false,
      depthWrite: true
    });
    const bodyMaterial = this.trackMaterial(bodyMatBundle.material);
    this.bodyUniforms = bodyMatBundle.uniforms;

    // 2. Continuous 8-node spine-skinned elongated neck + ancient head material
    const neckMatBundle = createColossalMaterial(context.shared, {
      speciesIndex: 0.0,
      glowHueMix: 0.35,
      side: THREE.FrontSide,
      transparent: false,
      depthWrite: true
    });
    neckMatBundle.uniforms.uUseSpineSkin.value = 1.0;
    const neckMaterial = this.trackMaterial(neckMatBundle.material);
    this.neckUniforms = neckMatBundle.uniforms;

    // 3. DoubleSide flora material for cliff ferns, meadow tufts, wildflowers & hanging rim vines
    const floraMatBundle = createColossalMaterial(context.shared, {
      speciesIndex: 0.0,
      glowHueMix: 0.35,
      side: THREE.DoubleSide,
      transparent: false,
      depthWrite: true
    });
    const floraMaterial = this.trackMaterial(floraMatBundle.material);
    this.floraUniforms = floraMatBundle.uniforms;

    // 4. Atmospheric mist wisp material
    const mistBundle = createColossalMistMaterial(context.shared);
    const mistMaterial = this.trackMaterial(mistBundle.material);
    this.mistUniforms = mistBundle.uniforms;

    this.bodyPivot = new THREE.Group();
    this.bodyPivot.position.y = TURTLE_BELLY_CLEARANCE;
    this.root.add(this.bodyPivot);

    // Build Terraced Carapace + Plastron + Primordial Grove Trees
    const carapaceMesh = new THREE.Mesh(
      this.trackGeometry(this.buildCarapaceAndTreesGeometry()),
      bodyMaterial
    );
    carapaceMesh.frustumCulled = false;
    this.bodyPivot.add(carapaceMesh);

    // Build Crown Meadow Tufts, Wildflower Accents, Cliff Ferns & Hanging Marginal Vines
    const floraMesh = new THREE.Mesh(
      this.trackGeometry(this.buildFoliageAndRimVinesGeometry()),
      floraMaterial
    );
    floraMesh.frustumCulled = false;
    this.bodyPivot.add(floraMesh);

    // Build Layered Mist Wisps curling along carapace cliffs & summit
    const mistMesh = new THREE.Mesh(
      this.trackGeometry(this.buildMistWispsGeometry()),
      mistMaterial
    );
    mistMesh.renderOrder = 0;
    mistMesh.frustumCulled = false;
    this.bodyPivot.add(mistMesh);

    // Build Sinuous Elongated Multi-Vertebra Neck + Expressive Ancient Head
    this.neckSocketPivot = new THREE.Group();
    this.neckSocketPivot.position.set(0, 2.4, 34.0);
    this.bodyPivot.add(this.neckSocketPivot);

    const neckAndHeadMesh = new THREE.Mesh(
      this.trackGeometry(this.buildNeckAndHeadGeometry()),
      neckMaterial
    );
    neckAndHeadMesh.frustumCulled = false;
    this.neckSocketPivot.add(neckAndHeadMesh);

    // Build Sculpted Ancient Tail
    this.tailPivot = new THREE.Group();
    this.tailPivot.position.set(0, 2.6, -40.5);
    this.bodyPivot.add(this.tailPivot);

    const tailMesh = new THREE.Mesh(
      this.trackGeometry(this.buildTailGeometry()),
      bodyMaterial
    );
    tailMesh.frustumCulled = false;
    this.tailPivot.add(tailMesh);

    // Build Four Weighty Plated Pillar Limbs with 2-Bone IK
    const legSpecs: Array<{
      name: string;
      sideSign: number;
      foreSign: number;
      phaseOffset: number;
      x: number;
      z: number;
    }> = [
      { name: 'FL', sideSign: -1, foreSign: 1, phaseOffset: 0.0, x: -20.5, z: 22.0 },
      { name: 'FR', sideSign: 1, foreSign: 1, phaseOffset: 0.5, x: 20.5, z: 22.0 },
      { name: 'BL', sideSign: -1, foreSign: -1, phaseOffset: 0.75, x: -20.0, z: -21.5 },
      { name: 'BR', sideSign: 1, foreSign: -1, phaseOffset: 0.25, x: 20.0, z: -21.5 }
    ];

    const upperLegGeom = this.trackGeometry(this.buildUpperLegGeometry());
    const lowerLegGeom = this.trackGeometry(this.buildLowerLegAndFootGeometry());

    for (const spec of legSpecs) {
      const hipPivot = new THREE.Group();
      hipPivot.position.set(spec.x, 2.2, spec.z);
      this.bodyPivot.add(hipPivot);

      const upperMesh = new THREE.Mesh(upperLegGeom, bodyMaterial);
      upperMesh.frustumCulled = false;
      hipPivot.add(upperMesh);

      const kneePivot = new THREE.Group();
      kneePivot.position.set(0, -TURTLE_UPPER_LEN, 0);
      hipPivot.add(kneePivot);

      const lowerMesh = new THREE.Mesh(lowerLegGeom, bodyMaterial);
      lowerMesh.frustumCulled = false;
      kneePivot.add(lowerMesh);

      this.legs.push({
        name: spec.name,
        sideSign: spec.sideSign,
        foreSign: spec.foreSign,
        phaseOffset: spec.phaseOffset,
        hipLocal: new THREE.Vector3(spec.x, 2.2, spec.z),
        hipPivot,
        kneePivot,
        plantWorld: new THREE.Vector3(),
        nextWorld: new THREE.Vector3(),
        wasSwinging: false,
        initialized: false
      });
    }

    // Select Outer Mountain Ridge Route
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

  private buildCarapaceAndTreesGeometry(): THREE.BufferGeometry {
    const builder = new ColossalMeshBuilder();
    const angSegs = 56;
    const radSegs = 26;
    const baseVert = builder.positions.length / 3;
    const stride = angSegs + 1;

    // Terraced rocky carapace + chiseled marginal bridge tucked cleanly into high-clearance plastron
    const bridgeRings = 3;
    const totalRings = radSegs + bridgeRings;
    for (let rIdx = 0; rIdx <= totalRings; rIdx++) {
      const isBridge = rIdx > radSegs;
      const rNorm = isBridge ? 1.0 : rIdx / radSegs;
      let scaleR = rNorm;
      let bridgeY = 0.0;
      if (rIdx === radSegs + 1) {
        scaleR = 1.028;
        bridgeY = -1.15;
      } else if (rIdx === radSegs + 2) {
        scaleR = 0.94;
        bridgeY = -2.65;
      } else if (rIdx === radSegs + 3) {
        scaleR = 0.72;
        bridgeY = -3.20;
      }

      for (let aIdx = 0; aIdx <= angSegs; aIdx++) {
        const u = aIdx / angSegs;
        const theta = u * Math.PI * 2.0;
        const scallop = 1.0 + 0.032 * Math.cos(theta * 12.0) * smoothstepNum(0.62, 1.0, rNorm);
        const lx = Math.cos(theta) * CARAPACE_RX * scaleR * scallop;
        const lz = Math.sin(theta) * CARAPACE_RZ * scaleR * scallop;
        const scuteGroove = Math.abs(Math.sin(theta * 6.0));

        let ly: number;
        if (isBridge) {
          const archHeight =
            rIdx === radSegs + 1 ? 7.4 : rIdx === radSegs + 2 ? 9.2 : 12.6;
          const foreArch =
            smoothstepNum(0.55, 0.98, Math.sin(theta)) *
            (1.0 - smoothstepNum(0.0, 0.52, Math.abs(Math.cos(theta)))) *
            archHeight;
          ly = bridgeY + foreArch + (rIdx === radSegs + 1 ? 0.42 * scuteGroove : 0.0);
        } else {
          ly = evalCarapaceHeight(lx, lz);
        }

        const ao = isBridge
          ? clampNum(0.40 + (0.20 * (totalRings - rIdx)) / bridgeRings, 0.36, 0.68)
          : clampNum(0.60 + 0.36 * (1.0 - rNorm * 0.58) + 0.07 * scuteGroove, 0.44, 1.0);
        const bio = isBridge ? 0.0 : smoothstepNum(0.14, 0.88, rNorm) * 0.58;
        const vUvCoord = isBridge ? 1.0 : rNorm;
        builder.addVertex(lx, ly, lz, u, vUvCoord, 0.0, bio, ao, 0.0);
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

    // Compact sculpted plastron leaving generous ground clearance so pillar limbs read cleanly
    builder.appendSculptedEllipsoid(
      0,
      -1.35,
      0,
      CARAPACE_RX * 0.86,
      3.1,
      CARAPACE_RZ * 0.86,
      12,
      24,
      (nx, ny, nz, px, py, pz) => {
        const flatBelly = ny < -0.25 ? -1.35 + (py + 1.35) * 0.68 : py;
        const plateSeam = Math.sin(nx * 5.0) * Math.cos(nz * 4.0) * 0.25;
        return {
          x: px,
          y: flatBelly + plateSeam,
          z: pz,
          zone: 0.30,
          bio: 0.0,
          ao: clampNum(0.40 + 0.42 * (ny * 0.5 + 0.5), 0.36, 0.88),
          wave: 0.0
        };
      }
    );

    // Craggy boulder outcrops jutting along carapace ridge shoulders
    const cragSpecs: Array<[number, number, number, number, number]> = [
      [6.0, -4.5, 6.2, 4.8, 5.6],
      [-9.5, 11.5, 5.4, 3.8, 4.9],
      [15.5, 8.0, 4.6, 3.2, 4.4],
      [-14.0, -14.5, 5.2, 3.5, 4.8],
      [3.5, -24.5, 4.8, 3.4, 4.2],
      [-4.0, 25.0, 4.4, 2.8, 3.8]
    ];
    for (let cIdx = 0; cIdx < cragSpecs.length; cIdx++) {
      const [cx, cz, rx, ry, rz] = cragSpecs[cIdx];
      const cy = evalCarapaceHeight(cx, cz) - ry * 0.35;
      builder.appendSculptedEllipsoid(cx, cy, cz, rx, ry, rz, 7, 9, (nx, ny, nz, px, py, pz) => {
        const facet = 1.0 + 0.18 * Math.cos(nx * 4.2 + cIdx) * Math.sin(nz * 3.7);
        return {
          x: cx + (px - cx) * facet,
          y: cy + (py - cy) * (ny > 0 ? facet : 0.85),
          z: cz + (pz - cz) * facet,
          zone: 0.0,
          bio: ny > 0.25 ? 0.30 : 0.0,
          ao: clampNum(0.52 + 0.44 * (ny * 0.5 + 0.5), 0.42, 0.98),
          wave: 0.0
        };
      });
    }

    // 13 Primordial Gnarled Windswept Trees with full overlapping multi-tiered painterly crowns
    const treePlacements: Array<[number, number, number, number, number]> = [
      [4.2, -3.5, 13.8, 1.3, -0.8],
      [-7.8, 4.8, 12.6, -1.5, 1.0],
      [8.8, -10.5, 11.4, 1.6, -1.1],
      [-11.2, 12.8, 10.8, -1.7, 1.3],
      [13.8, 10.2, 10.2, 1.9, 0.8],
      [-15.6, -11.8, 9.8, -1.9, -1.2],
      [1.8, 19.5, 9.2, 0.6, 1.8],
      [-5.2, 23.5, 8.2, -1.2, 1.9],
      [2.8, -22.5, 9.0, 0.8, -1.7],
      [19.5, -3.5, 8.4, 2.2, -0.4],
      [-20.2, 1.5, 8.0, -2.1, 0.5],
      [-1.5, -14.2, 11.2, -0.5, -1.1],
      [11.2, 2.4, 10.4, 1.4, 0.4]
    ];

    for (let tIdx = 0; tIdx < treePlacements.length; tIdx++) {
      const [tx, tz, tHeight, leanX, leanZ] = treePlacements[tIdx];
      const baseH = evalCarapaceHeight(tx, tz) - 0.85;
      const baseRad = tHeight * 0.105;

      // Shorter exposed gnarled trunk nestled deep inside lush overlapping foliage
      builder.appendLoftedTube(7, 7, (t) => {
        const flare = Math.exp(-t * 4.2) * 0.78;
        const crook = Math.sin(t * Math.PI) * 0.48;
        return {
          x: tx + leanX * t * t + Math.cos(tIdx * 1.9) * crook,
          y: baseH + t * tHeight * 0.54,
          z: tz + leanZ * t * t + Math.sin(tIdx * 2.3) * crook,
          rx: baseRad * (1.0 - t * 0.62 + flare),
          zone: 0.60,
          bio: 0.0,
          ao: 0.50 + 0.36 * t,
          wave: t * t * 0.14,
          ridgeAmp: 0.20,
          ridgeFreq: 5.0,
          twist: t * 2.1
        };
      });

      // Full overlapping 6-lobe painterly crown masses cascading from mid-trunk to summit
      const crownBaseX = tx + leanX * 0.85;
      const crownBaseY = baseH + tHeight * 0.50;
      const crownBaseZ = tz + leanZ * 0.85;
      for (let c = 0; c < 6; c++) {
        const ang = c * 1.18 + tIdx * 1.15;
        const tier = c === 0 ? 1.0 : c < 4 ? 0.52 : 0.18;
        const offR = c === 0 ? 0.0 : tHeight * (c < 4 ? 0.26 : 0.34);
        const cx = crownBaseX + Math.cos(ang) * offR;
        const cy = crownBaseY + tHeight * (0.06 + tier * 0.28);
        const cz = crownBaseZ + Math.sin(ang) * offR;
        const rx = tHeight * (c === 0 ? 0.50 : c < 4 ? 0.40 : 0.35);
        const ry = tHeight * (c === 0 ? 0.27 : c < 4 ? 0.22 : 0.19);
        builder.appendSculptedEllipsoid(cx, cy, cz, rx, ry, rx * 0.95, 6, 9, (nx, ny, nz, px, py, pz) => {
          const lobe = 1.0 + 0.22 * Math.sin(nx * 4.2 + nz * 3.6 + c);
          const flatBottom = ny < -0.22 ? cy + (py - cy) * 0.70 : py;
          return {
            x: cx + (px - cx) * lobe,
            y: cy + (flatBottom - cy) * lobe,
            z: cz + (pz - cz) * lobe,
            zone: 1.0,
            bio: ny > 0.15 ? 0.20 : 0.0,
            ao: clampNum(0.44 + 0.54 * (ny * 0.5 + 0.5), 0.36, 1.0),
            wave: clampNum(0.28 + 0.62 * (ny * 0.5 + 0.5), 0.14, 0.98)
          };
        });
      }
    }

    // 22 Lush Overlapping Understory Shrub & Mossy Cushion Mounds uniting the living-island canopy
    for (let bIdx = 0; bIdx < 22; bIdx++) {
      const bAng = bIdx * 2.39996 + 0.42;
      const bRad = 0.18 + Math.sqrt((bIdx + 0.5) / 22.0) * 0.70;
      const bx = Math.cos(bAng) * CARAPACE_RX * bRad;
      const bz = Math.sin(bAng) * CARAPACE_RZ * bRad;
      const rx = 3.8 + (bIdx % 4) * 0.95;
      const ry = 2.2 + (bIdx % 3) * 0.68;
      const by = evalCarapaceHeight(bx, bz) + ry * 0.32;
      builder.appendSculptedEllipsoid(bx, by, bz, rx, ry, rx * 0.92, 5, 8, (nx, ny, nz, px, py, pz) => {
        const puff = 1.0 + 0.20 * Math.cos(nx * 3.8 + bIdx) * Math.sin(nz * 4.1);
        return {
          x: bx + (px - bx) * puff,
          y: ny < -0.15 ? by + (py - by) * 0.55 : by + (py - by) * puff,
          z: bz + (pz - bz) * puff,
          zone: 1.0,
          bio: ny > 0.25 ? 0.22 : 0.0,
          ao: clampNum(0.42 + 0.54 * (ny * 0.5 + 0.5), 0.36, 0.98),
          wave: clampNum(0.18 + 0.48 * Math.max(0.0, ny), 0.08, 0.72)
        };
      });
    }

    return builder.toBufferGeometry();
  }

  private buildFoliageAndRimVinesGeometry(): THREE.BufferGeometry {
    const builder = new ColossalMeshBuilder();

    // 1. 68 Dense Swept Crown Sword-Grass, Sedge & Giant Fern Clusters (turtle_t400s / turtle_t388s)
    for (let f = 0; f < 68; f++) {
      const ang = f * 2.39996 + 0.18;
      const distNorm = f < 24
        ? 0.74 + ((f * 5) % 11) * 0.020
        : 0.14 + Math.sqrt((f - 23) / 45.0) * 0.74;
      const fx = Math.cos(ang) * CARAPACE_RX * distNorm;
      const fz = Math.sin(ang) * CARAPACE_RZ * distNorm;
      const fy = evalCarapaceHeight(fx, fz) - 0.22;
      const bladeCount = 6;
      const bladeHeight = 3.8 + (f % 4) * 0.92;
      const bladeReach = 2.6 + (f % 3) * 0.75;

      for (let frond = 0; frond < bladeCount; frond++) {
        const fa = ang + (frond / bladeCount) * Math.PI * 2.0 + 0.35;
        const dx = Math.cos(fa) * 0.78;
        const dz = Math.sin(fa) * 0.78 - 0.34; // gentle windswept aft bias like turtle_t400s
        const dLen = Math.max(1e-4, Math.hypot(dx, dz));
        const ux = dx / dLen;
        const uz = dz / dLen;
        const sx = -uz;
        const sz = ux;
        const segs = 4;
        const fBase = builder.positions.length / 3;
        for (let s = 0; s <= segs; s++) {
          const ft = s / segs;
          const reach = ft * ft * bladeReach;
          const archY = ft * bladeHeight * (1.0 - 0.24 * ft);
          const halfW = (1.0 - ft * 0.88) * 0.76;
          const cx = fx + ux * reach;
          const cy = fy + archY;
          const cz = fz + uz * reach;
          const ao = clampNum(0.46 + 0.52 * ft, 0.42, 0.98);
          builder.addVertex(cx - sx * halfW, cy, cz - sz * halfW, 0, ft, 1.0, ft * 0.16, ao, ft * 0.78);
          builder.addVertex(cx + sx * halfW, cy, cz + sz * halfW, 1, ft, 1.0, ft * 0.16, ao, ft * 0.78);
        }
        for (let s = 0; s < segs; s++) {
          const i0 = fBase + s * 2;
          builder.addTriangle(i0, i0 + 1, i0 + 2);
          builder.addTriangle(i0 + 1, i0 + 3, i0 + 2);
        }
      }
    }

    // 2. 18 Prominent Kappa Wildflower Raceme Spires & Rim Blossoms (Cobalt, Warm-Gold & Coral-Orchid)
    // Placed faithfully along anterior nuchal crest, upper shoulders & aft meadow rim (turtle_t400s / turtle_t388s)
    const flowerClusters: Array<[number, number, number, number]> = [
      // Anterior nuchal & fore-shoulder golden + cobalt sprays
      [0.0, 39.5, 1.48, 6.4],
      [6.5, 36.0, 1.48, 5.8],
      [-8.5, 33.5, 1.26, 6.8],
      [14.5, 25.5, 1.26, 7.2],
      [-16.0, 22.0, 1.48, 5.6],
      // Upper crown & lateral rim cobalt-ultramarine spires
      [4.5, 14.5, 1.26, 7.6],
      [-6.5, 12.0, 1.26, 7.4],
      [22.5, 6.5, 1.26, 6.6],
      [-23.5, 4.0, 1.37, 5.8],
      [18.5, -14.0, 1.26, 7.0],
      [-19.5, -16.5, 1.26, 7.2],
      [9.5, -20.5, 1.48, 6.0],
      [-8.0, -24.0, 1.37, 5.8],
      // Aft pygal shelf cobalt spires & coral-peach rim blossoms (turtle_t400s left rim)
      [-4.5, -34.5, 1.26, 7.8],
      [6.0, -33.5, 1.26, 7.4],
      [-13.5, -30.0, 1.37, 5.4],
      [13.0, -29.5, 1.37, 5.4],
      [0.5, -38.0, 1.48, 6.2]
    ];

    for (let fc = 0; fc < flowerClusters.length; fc++) {
      const [wx, wz, flowerZone, spireH] = flowerClusters[fc];
      const wy = evalCarapaceHeight(wx, wz) - 0.20;
      const rLen = Math.max(1e-4, Math.hypot(wx, wz));
      const outX = wx / rLen;
      const outZ = wz / rLen;

      // 4 arched botanical flower stalks + sculpted raceme petal puffs per cluster
      for (let st = 0; st < 4; st++) {
        const sAng = fc * 1.7 + st * 1.57;
        const dx = outX * 0.55 + Math.cos(sAng) * 0.55;
        const dz = outZ * 0.55 + Math.sin(sAng) * 0.55;
        const sx = -dz;
        const sz = dx;
        const stalkH = spireH * (0.78 + (st % 2) * 0.22);
        const segs = 4;
        const sBase = builder.positions.length / 3;
        for (let s = 0; s <= segs; s++) {
          const ft = s / segs;
          const cx = wx + dx * ft * ft * 2.4;
          const cy = wy + ft * stalkH;
          const cz = wz + dz * ft * ft * 2.4;
          const isBlossom = ft >= 0.42;
          const blossomSwell = isBlossom ? Math.sin(((ft - 0.35) / 0.65) * Math.PI) * 1.15 : 0.36 * (1.0 - ft);
          const halfW = Math.max(0.22, blossomSwell);
          const zVal = isBlossom ? flowerZone : 1.0;
          const bioVal = isBlossom ? 0.52 : 0.0;
          builder.addVertex(cx - sx * halfW, cy, cz - sz * halfW, 0, ft, zVal, bioVal, 0.90, 0.35 + ft * 0.60);
          builder.addVertex(cx + sx * halfW, cy, cz + sz * halfW, 1, ft, zVal, bioVal, 0.90, 0.35 + ft * 0.60);
        }
        for (let s = 0; s < segs; s++) {
          const i0 = sBase + s * 2;
          builder.addTriangle(i0, i0 + 1, i0 + 2);
          builder.addTriangle(i0 + 1, i0 + 3, i0 + 2);
        }

        // 3D blossom crown puff so wildflowers read richly from every camera angle
        const tipX = wx + dx * 2.15;
        const tipY = wy + stalkH * 0.86;
        const tipZ = wz + dz * 2.15;
        const puffR = flowerZone > 1.32 && flowerZone < 1.42 ? 1.05 : 1.25;
        const puffY = flowerZone < 1.32 ? 1.85 : 1.10;
        builder.appendSculptedEllipsoid(tipX, tipY, tipZ, puffR, puffY, puffR, 4, 6, (_nx, ny, _nz, px, py, pz) => ({
          x: px,
          y: py,
          z: pz,
          zone: flowerZone,
          bio: 0.56,
          ao: clampNum(0.72 + 0.26 * (ny * 0.5 + 0.5), 0.65, 1.0),
          wave: 0.82
        }));
      }
    }

    // 3. 32 Multi-Strand Hanging Mossy Vine Draperies (~6.8m-11.6m) beneath side & aft marginal eaves (turtle_t400s / turtle_t412s)
    // Anchored at the outer marginal lip (scaleR = 1.01, y = -0.88m in bodyPivot space) with matZone = 0.82
    // so they sway gently in wind while shading as deep cool viridian/indigo moss drapes.
    for (let v = 0; v < 32; v++) {
      const rawU = (v + 0.5) / 32;
      const theta = rawU * Math.PI * 2.0;
      const sinT = Math.sin(theta);
      const cosT = Math.cos(theta);
      // Keep anterior neck arch clear
      if (sinT > 0.70 && Math.abs(cosT) < 0.68) {
        continue;
      }
      const vx = cosT * CARAPACE_RX * 1.008;
      const vz = sinT * CARAPACE_RZ * 1.008;
      // Keep immediate fore/hind limb swing sockets clear so legs never clip vine curtains
      const nearForeLeg = Math.abs(Math.abs(vx) - 21.0) < 6.5 && Math.abs(vz - 22.0) < 8.5;
      const nearHindLeg = Math.abs(Math.abs(vx) - 20.5) < 6.5 && Math.abs(vz + 21.5) < 8.5;
      const maxLenCap = nearForeLeg || nearHindLeg ? 5.6 : 11.6;

      const vy = -0.88 + 0.35 * Math.cos(theta * 12.0);
      const tx = -sinT;
      const tz = cosT;

      for (let strand = -1; strand <= 1; strand++) {
        const strandOff = strand * 1.35;
        const rawLen = 6.8 + ((v * 5 + strand + 3) % 6) * 0.95;
        const vineLen = Math.min(maxLenCap, rawLen * (strand === 0 ? 1.0 : 0.82));
        const segs = 6;
        const vBase = builder.positions.length / 3;
        // Cross-angled tangent so hanging leaf curtains read thickly from both side and 3/4 views
        const yawTwist = strand * 0.55 + (v % 2 === 0 ? 0.32 : -0.32);
        const rxDir = tx * Math.cos(yawTwist) + cosT * Math.sin(yawTwist);
        const rzDir = tz * Math.cos(yawTwist) + sinT * Math.sin(yawTwist);

        for (let s = 0; s <= segs; s++) {
          const vt = s / segs;
          const dropY = vy - vt * vineLen;
          const swayOut = Math.sin(vt * Math.PI * 0.85) * 0.35;
          const cx = vx + tx * strandOff + cosT * swayOut;
          const cz = vz + tz * strandOff + sinT * swayOut;
          // Periodic epiphyte leaf-pad silhouette along hanging stem (turtle_t400s / turtle_t412s)
          const leafLobe = 0.36 + 0.64 * Math.abs(Math.sin(vt * Math.PI * 4.5 + strand));
          const taper = 1.0 - smoothstepNum(0.75, 1.0, vt) * 0.72;
          const halfW = (0.34 + 0.62 * leafLobe) * taper;
          const ao = clampNum(0.56 - vt * 0.14, 0.36, 0.62);
          const wave = 0.18 + vt * 0.76;
          builder.addVertex(cx - rxDir * halfW, dropY, cz - rzDir * halfW, 0, vt, 0.82, vt * 0.24, ao, wave);
          builder.addVertex(cx + rxDir * halfW, dropY, cz + rzDir * halfW, 1, vt, 0.82, vt * 0.24, ao, wave);
        }
        for (let s = 0; s < segs; s++) {
          const i0 = vBase + s * 2;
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
      { x: -32.0, y: 8.5, z: 14.0, len: 26.0, h: 6.8, seed: 0.13 },
      { x: -30.5, y: 13.5, z: -6.0, len: 28.0, h: 7.4, seed: 0.37 },
      { x: -24.5, y: 10.0, z: -25.0, len: 22.0, h: 6.0, seed: 0.61 },
      { x: 32.0, y: 9.5, z: 12.0, len: 26.0, h: 6.8, seed: 0.24 },
      { x: 29.5, y: 14.5, z: -8.0, len: 27.0, h: 7.2, seed: 0.52 },
      { x: 23.5, y: 10.5, z: -26.0, len: 21.0, h: 5.8, seed: 0.84 },
      { x: -8.0, y: 20.5, z: 6.0, len: 24.0, h: 6.2, seed: 0.44 },
      { x: 9.5, y: 22.0, z: -2.0, len: 25.0, h: 6.5, seed: 0.73 }
    ];

    const segs = 10;
    for (const sp of specs) {
      const base = positions.length / 3;
      const sideSign = sp.x < 0 ? -1 : 1;
      for (let i = 0; i <= segs; i++) {
        const u = i / segs;
        const z = sp.z - u * sp.len;
        const flare = Math.sin(u * Math.PI) * 2.6 * sideSign;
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

  private buildNeckAndHeadGeometry(): THREE.BufferGeometry {
    const builder = new ColossalMeshBuilder();

    // Unified C2-continuous 78-ring loft from thick muscular cervical socket (z = -3.0m) through
    // mosaic-armored neck (z = 0..68.0m) into a solid, blunt-snouted Kappa chelonian cranium,
    // supraorbital brow & cheek shields, and closed hooked beak over a tucked lower jaw (z = 68.0..85.0m).
    const totalRings = 78;
    const radSegs = 28;
    const baseVert = builder.positions.length / 3;
    const stride = radSegs + 1;
    const zStart = -3.0;
    const zNeckEnd = 68.0;
    const zEnd = 85.0;

    for (let r = 0; r <= totalRings; r++) {
      const uRing = r / totalRings;
      const z =
        uRing < 0.64
          ? zStart + (uRing / 0.64) * (zNeckEnd - zStart)
          : zNeckEnd + ((uRing - 0.64) / 0.36) * (zEnd - zNeckEnd);

      const neckT = clampNum((z - zStart) / (zNeckEnd - zStart), 0.0, 1.0);
      const headT = clampNum((z - zNeckEnd) / (zEnd - zNeckEnd), 0.0, 1.0);

      // Thick, weighty dorsoventral neck mass matching Nohu in turtle_t400s / turtle_t428s
      const baseFlare = Math.exp(-neckT * 4.6) * 1.65;
      let rx = 5.65 * (1.0 - 0.24 * Math.pow(neckT, 0.82)) + baseFlare;
      let ry = 5.35 * (1.0 - 0.24 * Math.pow(neckT, 0.82)) + baseFlare * 0.88;
      let centerY = 0.0;

      if (headT > 0.0) {
        // Swell across temporal roof & jugal cheek armor, then keep broad noble blunt chelonian snout
        // height and width all the way to the steep rostral beak front (zero needle/spear cone).
        const skullSwellX = 0.84 * Math.sin(Math.min(1.0, headT / 0.62) * Math.PI);
        const skullSwellY = 0.70 * Math.sin(Math.min(1.0, headT / 0.64) * Math.PI);

        const snoutMidT = clampNum((headT - 0.40) / 0.48, 0.0, 1.0);
        const snoutWidthEnv = 1.0 - 0.24 * Math.pow(snoutMidT, 1.15);
        const snoutHeightEnv = 1.0 - 0.14 * Math.pow(snoutMidT, 1.15);

        const capT = headT > 0.84 ? (headT - 0.84) / 0.16 : 0.0;
        const rostralCap = headT > 0.84 ? Math.sqrt(Math.max(0.0, 1.0 - capT * capT)) : 1.0;

        rx = (rx + skullSwellX) * snoutWidthEnv * (0.04 + 0.96 * rostralCap);
        ry = (ry + skullSwellY) * snoutHeightEnv * (0.04 + 0.96 * rostralCap);

        // Smoothly sweep anterior rostrum centerline down into a hooked chelonian beak apex
        centerY +=
          0.36 * smoothstepNum(0.0, 0.45, headT) -
          0.95 * smoothstepNum(0.72, 1.0, headT);
      }

      rx = Math.max(0.08, rx);
      ry = Math.max(0.08, ry);

      // Chunky transverse & staggered mosaic dermal scute bands along neck (15 rows across 71m, synced with shader)
      const bandPhase = neckT * Math.PI * 15.0;
      const bandCrown = smoothstepNum(0.22, 0.56, Math.abs(Math.sin(bandPhase)));
      const bandRowIdx = Math.floor(neckT * 15.0);
      const neckArmorEnv = 1.0 - smoothstepNum(0.04, 0.28, headT);

      const mouthNy =
        -0.18 +
        0.10 * Math.sin(clampNum((headT - 0.34) / 0.48, 0.0, 1.0) * Math.PI) -
        0.22 * smoothstepNum(0.76, 1.0, headT);

      for (let s = 0; s <= radSegs; s++) {
        const u = s / radSegs;
        const theta = u * Math.PI * 2.0;
        const nx = Math.sin(theta);
        const ny = Math.cos(theta);
        const absNx = Math.abs(nx);

        // Chiseled hexagonal/boxy chelonian cranium & dorsal neck arch
        const dorsalMask = smoothstepNum(-0.22, 0.48, ny);
        const skullFacet =
          smoothstepNum(0.08, 0.36, headT) *
          (1.0 - smoothstepNum(0.68, 0.84, headT)) *
          0.11 *
          Math.cos(theta * 4.0);

        const colPhase = theta * 3.5 + (bandRowIdx % 2) * 1.5707963;
        const plateTile = smoothstepNum(0.20, 0.54, Math.abs(Math.cos(colPhase)));
        const scutePlate = dorsalMask * neckArmorEnv * bandCrown * (0.45 + 0.55 * plateTile);
        const scuteRelief = scutePlate * (0.46 - 0.10 * neckT);
        const scuteGrooveAO = dorsalMask * neckArmorEnv * (1.0 - bandCrown * plateTile) * 0.24;

        const throatFold =
          (1.0 - dorsalMask) *
          neckArmorEnv *
          Math.cos(nx * 5.0) *
          0.14 *
          (1.0 - 0.35 * neckT);

        // Angular supraorbital brow shields overhanging calm recessed orbital sockets (overview_t215s)
        const browRidge =
          headT > 0.28 && headT < 0.74 && ny > 0.16
            ? 0.92 *
              Math.exp(-Math.pow((headT - 0.50) / 0.17, 2.0)) *
              smoothstepNum(0.28, 0.78, absNx) *
              smoothstepNum(0.16, 0.48, ny)
            : 0.0;

        const eyeSocketIndent =
          headT > 0.36 && headT < 0.68 && absNx > 0.62 && ny > -0.18 && ny < 0.32
            ? 0.62 *
              Math.exp(-Math.pow((headT - 0.52) / 0.11, 2.0)) *
              Math.exp(-Math.pow((ny - 0.10) / 0.16, 2.0))
            : 0.0;

        // Stepped jugal/cheek dermal scutes framing rear jaw (kept clear of orbital hollow)
        const cheekStepWave = 0.55 + 0.45 * Math.abs(Math.sin(((headT - 0.08) / 0.48) * Math.PI * 3.0));
        const cheekScute =
          headT > 0.08 && headT < 0.56 && ny < 0.02 && ny > -0.64
            ? 0.68 *
              absNx *
              Math.sin(((headT - 0.08) / 0.48) * Math.PI) *
              smoothstepNum(0.02, -0.14, ny) *
              cheekStepWave
            : 0.0;

        // Blunt dorsal snout bridge + closed overlapping chelonian hooked upper beak over tucked lower mandible
        const nasalCrest =
          headT > 0.58 && ny > 0.28
            ? 0.36 *
              smoothstepNum(0.58, 0.90, headT) *
              (1.0 - smoothstepNum(0.86, 0.98, headT)) *
              smoothstepNum(0.28, 0.86, ny) *
              (1.0 - 0.35 * absNx)
            : 0.0;

        const jawActive = smoothstepNum(0.34, 0.46, headT);
        const capFade = 1.0 - smoothstepNum(0.80, 0.92, headT);
        const upperBeakMask = smoothstepNum(mouthNy - 0.03, mouthNy + 0.05, ny);
        const lowerJawMask = 1.0 - upperBeakMask;
        const lowerJawInset = 1.0 - jawActive * lowerJawMask * capFade * 0.125;
        const tomiumOverhang =
          jawActive *
          upperBeakMask *
          (1.0 - smoothstepNum(mouthNy + 0.04, mouthNy + 0.38, ny)) *
          capFade *
          0.32;
        const mouthCrease =
          jawActive * capFade * Math.exp(-Math.pow((ny - mouthNy) / 0.125, 2.0));

        // Gentle upper beak arch & tucked lower mandible fading smoothly before terminal cap (zero starburst facets)
        const beakArchEnv = smoothstepNum(0.66, 0.84, headT) * capFade;
        const upperBeakLipBand =
          upperBeakMask * (1.0 - smoothstepNum(mouthNy + 0.40, mouthNy + 0.82, ny));
        const beakHookDrop = -0.32 * beakArchEnv * upperBeakLipBand;
        const beakForwardPull =
          0.52 * beakArchEnv * upperBeakLipBand -
          0.48 * beakArchEnv * lowerJawMask;
        const solidChinDepth =
          headT > 0.32 && headT < 0.84 && ny < -0.25
            ? -0.44 *
              Math.sin(((headT - 0.32) / 0.52) * Math.PI) *
              smoothstepNum(-0.25, -0.88, ny)
            : 0.0;

        const radScale = (1.0 + skullFacet - 0.075 * mouthCrease) * lowerJawInset;
        const vx =
          nx * (rx * radScale + scuteRelief * 0.68 + throatFold + tomiumOverhang - eyeSocketIndent) +
          Math.sign(nx) * (cheekScute + browRidge * 0.38);
        const vy =
          centerY +
          ny * (ry * (1.0 + skullFacet * 0.7 - 0.05 * mouthCrease) + scuteRelief) +
          browRidge * 0.65 +
          nasalCrest +
          beakHookDrop +
          solidChinDepth -
          (1.0 - dorsalMask) * 0.24 * neckArmorEnv;
        const vz = z + tomiumOverhang * 0.42 * smoothstepNum(0.70, 0.88, headT) + beakForwardPull;

        let ao = clampNum(
          0.54 +
            0.40 * (ny * 0.5 + 0.5) +
            (scuteRelief + browRidge) * 0.16 -
            scuteGrooveAO -
            eyeSocketIndent * 0.62,
          0.16,
          0.98
        );
        ao = clampNum(ao * (1.0 - 0.78 * mouthCrease), 0.16, 0.98);

        const isBeakShield = headT > 0.48 && ny < 0.38;
        const zone = isBeakShield ? 0.38 : headT > 0.08 ? 0.32 : 0.28;
        const bio = dorsalMask * smoothstepNum(0.12, 0.82, uRing) * (1.0 - headT * 0.45) * 0.32;

        builder.addVertex(vx, vy, vz, u, uRing, zone, bio, ao, 0.0);
      }
    }

    for (let r = 0; r < totalRings; r++) {
      for (let s = 0; s < radSegs; s++) {
        const i0 = baseVert + r * stride + s;
        const i1 = i0 + 1;
        const i2 = i0 + stride;
        const i3 = i2 + 1;
        builder.addTriangle(i0, i2, i1);
        builder.addTriangle(i1, i2, i3);
      }
    }

    // Solid outward-facing (+Z) rostral hooked beak apex closing the tiny 0.04m cap with zero starburst
    const tipCenterIdx = builder.addVertex(0, -0.59, zEnd + 0.05, 0.5, 1.0, 0.38, 0.10, 0.84, 0.0);
    const lastRingBase = baseVert + totalRings * stride;
    for (let s = 0; s < radSegs; s++) {
      builder.addTriangle(lastRingBase + s, tipCenterIdx, lastRingBase + s + 1);
    }

    // Serene recessed lateral-forward amber-gold eyes nestled cleanly inside orbital socket under brow ridge
    for (const side of [-1, 1]) {
      builder.appendSculptedEllipsoid(
        side * 4.08,
        1.12,
        76.90,
        0.58,
        0.52,
        0.88,
        8,
        10,
        (_nx, _ny, _nz, px, py, pz) => ({
          x: px,
          y: py,
          z: pz,
          zone: 3.0,
          bio: 0.94,
          ao: 0.96,
          wave: 0.0
        })
      );
    }

    const geom = builder.toBufferGeometry();
    geom.boundingBox = new THREE.Box3(
      new THREE.Vector3(-85.0, -38.0, -10.0),
      new THREE.Vector3(85.0, 50.0, 105.0)
    );
    geom.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 4.0, 44.0), 96.0);
    return geom;
  }

  private buildTailGeometry(): THREE.BufferGeometry {
    const builder = new ColossalMeshBuilder();
    builder.appendLoftedTube(14, 12, (t) => ({
      x: 0,
      y: -Math.pow(t, 0.85) * 4.4 + Math.sin(t * Math.PI) * 0.65,
      z: -t * 22.0,
      rx: 4.4 * (1.0 - t * 0.85),
      rz: 3.7 * (1.0 - t * 0.85),
      zone: 0.22,
      bio: 0.15 * (1.0 - t),
      ao: 0.58 + 0.30 * (1.0 - t),
      ridgeAmp: 0.18,
      ridgeFreq: 5.0
    }));
    return builder.toBufferGeometry();
  }

  private buildUpperLegGeometry(): THREE.BufferGeometry {
    const builder = new ColossalMeshBuilder();
    // Broad armored shoulder/hip collar nestled beneath marginal overhang
    builder.appendSculptedEllipsoid(0, 0, 0, 6.0, 5.2, 6.0, 10, 14, (_nx, ny, _nz, px, py, pz) => ({
      x: px,
      y: py,
      z: pz,
      zone: 0.22,
      bio: 0.0,
      ao: clampNum(0.55 + 0.32 * (ny * 0.5 + 0.5), 0.42, 0.90),
      wave: 0.0
    }));
    builder.appendLoftedTube(10, 14, (t) => ({
      x: 0,
      y: -t * TURTLE_UPPER_LEN,
      z: 0,
      rx: 5.9 - 0.82 * t,
      rz: 5.6 - 0.68 * t,
      zone: 0.22,
      bio: 0.0,
      ao: 0.64 + 0.22 * (1.0 - t),
      ridgeAmp: 0.14,
      ridgeFreq: 6.0
    }));
    return builder.toBufferGeometry();
  }

  private buildLowerLegAndFootGeometry(): THREE.BufferGeometry {
    const builder = new ColossalMeshBuilder();
    // Plated knee/elbow joint shield
    builder.appendSculptedEllipsoid(0, 0, 0, 5.4, 4.7, 5.3, 10, 14, (_nx, ny, _nz, px, py, pz) => ({
      x: px,
      y: py,
      z: pz,
      zone: 0.22,
      bio: 0.0,
      ao: clampNum(0.56 + 0.30 * (ny * 0.5 + 0.5), 0.44, 0.88),
      wave: 0.0
    }));
    builder.appendLoftedTube(12, 14, (t) => {
      const flare = smoothstepNum(0.62, 1.0, t) * 1.95;
      return {
        x: 0,
        y: -t * TURTLE_LOWER_LEN,
        z: 0,
        rx: 5.1 - 0.62 * t + flare,
        rz: 4.9 - 0.52 * t + flare * 1.08,
        zone: 0.22,
        bio: 0.0,
        ao: 0.54 + 0.28 * (1.0 - t),
        ridgeAmp: 0.16,
        ridgeFreq: 5.0
      };
    });
    // 4 broad stone-keratin toes anchored around the weighty pillar footpad
    for (let toe = 0; toe < 4; toe++) {
      const a = -0.78 + (toe / 3) * 1.56;
      builder.appendSculptedEllipsoid(
        Math.sin(a) * 5.2,
        -TURTLE_LOWER_LEN + 1.15,
        Math.cos(a) * 5.5,
        1.72,
        1.28,
        2.65,
        6,
        8,
        (_nx, ny, _nz, px, py, pz) => ({
          x: px,
          y: py,
          z: pz,
          zone: 0.38,
          bio: 0.0,
          ao: clampNum(0.46 + 0.34 * (ny * 0.5 + 0.5), 0.38, 0.84),
          wave: 0.0
        })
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

        const dx = cx - spawn.x;
        const dz = cz - spawn.z;
        const totalD = Math.hypot(dx, dz);
        let occluded = 0;
        for (let step = 1; step <= 8; step++) {
          const frac = step / 9;
          const sx = spawn.x + dx * frac;
          const sz = spawn.z + dz * frac;
          const sh = this.terrainData.sampleHeight(sx, sz);
          const lineH = spawn.y + 1.7 + (crestH + 24.0 - (spawn.y + 1.7)) * frac;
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
          let endR = bestR;
          for (let r = 770; r >= 540; r -= 25) {
            const ex = Math.cos(a) * r;
            const ez = Math.sin(a) * r;
            if (this.terrainData.sampleWaterDepth(ex, ez) <= 0.05) {
              endR = r;
              break;
            }
          }
          bestR = endR;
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
        let endR = chosenR;
        for (let r = 770; r >= 540; r -= 25) {
          const ex = Math.cos(a) * r;
          const ez = Math.sin(a) * r;
          if (this.terrainData.sampleWaterDepth(ex, ez) <= 0.05) {
            endR = r;
            break;
          }
        }
        chosenR = endR;
      } else if (i === 1 || i === 15) {
        let midEndR = chosenR;
        for (let r = 720; r >= 520; r -= 25) {
          const ex = Math.cos(a) * r;
          const ez = Math.sin(a) * r;
          if (this.terrainData.sampleWaterDepth(ex, ez) <= 0.05) {
            midEndR = r;
            break;
          }
        }
        chosenR = midEndR;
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
    this.updateNeckSpine();
    this.root.updateMatrixWorld(true);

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
    const hFL = sampleCorner(-20.5, 22.0);
    const hFR = sampleCorner(20.5, 22.0);
    const hBL = sampleCorner(-20.0, -21.5);
    const hBR = sampleCorner(20.0, -21.5);

    const pitch = clampNum(
      -Math.atan2((hFL + hFR) * 0.5 - (hBL + hBR) * 0.5, 43.5),
      -0.30,
      0.30
    );
    const roll = clampNum(
      Math.atan2((hFR + hBR) * 0.5 - (hFL + hBL) * 0.5, 40.5),
      -0.26,
      0.26
    );

    const cosP = Math.cos(pitch);
    const sinP = Math.sin(pitch);
    const cosR = Math.cos(roll);
    const sinR = Math.sin(roll);
    const hipY = TURTLE_BELLY_CLEARANCE + 2.2;
    const maxVertBudget = 22.4;
    const cornerMaxBodyY = (lx: number, lz: number, h: number): number => {
      const hipOffset = (lx * sinR + hipY * cosR) * cosP - lz * sinP;
      return h + maxVertBudget - hipOffset;
    };

    const maxBodyY = Math.min(
      cornerMaxBodyY(-20.5, 22.0, hFL),
      cornerMaxBodyY(20.5, 22.0, hFR),
      cornerMaxBodyY(-20.0, -21.5, hBL),
      cornerMaxBodyY(20.0, -21.5, hBR)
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
    const lx = leg.hipLocal.x + leg.sideSign * 2.2;
    const lz = leg.hipLocal.z + forwardLead;
    return {
      x: this.root.position.x + lx * cosY + lz * sinY,
      z: this.root.position.z - lx * sinY + lz * cosY
    };
  }

  /**
   * Computes continuous 8-node sinuous neck & cranial posture directly matching
   * the graceful catenary S-arch of Nohu in Kappa (turtle_t400s / turtle_t428s),
   * layered with subtle breathing, gait counterbalance, and multi-vertebra gaze turning.
   */
  private updateNeckSpine(): void {
    const spinePos = this.neckUniforms.uSpinePos.value;
    const spineQuat = this.neckUniforms.uSpineQuat.value;

    const strideOmega = (Math.PI * 2.0) / TURTLE_STRIDE_PERIOD;
    const stridePhase = this.strideClock * strideOmega;
    const breathPhase = this.strideClock * 0.58;
    const idleSuppress = 1.0 - this.gazeWeight * 0.85;

    const gazeYaw = this.gazeYawOffset * this.gazeWeight;
    const gazePitch = this.gazePitchOffset * this.gazeWeight;

    this.tmpSpineCursor.set(0, 0, 0);

    for (let k = 0; k < NECK_NODE_COUNT; k++) {
      const t = k / (NECK_NODE_COUNT - 1);

      // Canonical Kappa S-arch: proximal downward sweep (-0.24 rad) -> mid hammock -> graceful distal lift (+0.30 rad)
      const baseElev =
        -0.24 * (1.0 - smoothstepNum(0.0, 0.46, t)) +
        0.30 * smoothstepNum(0.28, 0.96, t);

      const breathElev =
        Math.sin(breathPhase - t * 1.35) * 0.036 * (0.28 + 0.72 * t);
      const strideNod =
        Math.cos(stridePhase * 2.0 - t * 1.45) * 0.022 * t * idleSuppress;

      const idleScanYaw =
        Math.sin(this.strideClock * 0.19 - t * 0.95) * 0.13 * Math.pow(t, 0.85) * idleSuppress;
      const strideSwayYaw =
        Math.sin(stridePhase - t * 1.65) * 0.038 * t * idleSuppress;

      // Progressive multi-vertebra gaze curve sweeping smoothly from cervical base to full cranial alignment
      const gazeCurveWeight = smoothstepNum(0.02, 0.86, t) * (0.55 + 0.58 * t);
      const nodeYaw = clampNum(
        idleScanYaw + strideSwayYaw + gazeYaw * gazeCurveWeight,
        -1.22,
        1.22
      );
      const nodeElev = clampNum(
        baseElev + breathElev + strideNod + gazePitch * gazeCurveWeight,
        -0.52,
        0.62
      );
      const nodeRoll = -nodeYaw * 0.18 * t;

      // Positive elevation lifts +Z toward +Y via negative X Euler rotation
      this.tmpSpineEuler.set(-nodeElev, nodeYaw, nodeRoll, 'YXZ');
      this.tmpSpineQuat.setFromEuler(this.tmpSpineEuler);

      spinePos[k].copy(this.tmpSpineCursor);
      spineQuat[k].set(
        this.tmpSpineQuat.x,
        this.tmpSpineQuat.y,
        this.tmpSpineQuat.z,
        this.tmpSpineQuat.w
      );

      if (k < NECK_NODE_COUNT - 1) {
        this.tmpSpineStep
          .set(0, 0, NECK_SEG_LEN)
          .applyQuaternion(this.tmpSpineQuat);
        this.tmpSpineCursor.add(this.tmpSpineStep);
      }
    }
  }

  protected onUpdateSpecies(
    dt: number,
    _elapsedTime: number,
    _playerPos: THREE.Vector3
  ): void {
    this.strideClock += dt;
    this.bodyUniforms.uAnimPhase.value = this.strideClock;
    this.neckUniforms.uAnimPhase.value = this.strideClock;
    this.floraUniforms.uAnimPhase.value = this.strideClock;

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
        1.0 - Math.exp(-dt * 1.35)
      );
    }

    const ground = this.sampleGroundBodyFrame(
      this.tmpPos.x,
      this.tmpPos.z,
      this.currentYaw
    );
    const smoothPos = 1.0 - Math.exp(-dt * 2.3);
    this.currentBodyY += (ground.bodyY - this.currentBodyY) * smoothPos;
    this.currentBodyY = Math.min(this.currentBodyY, ground.maxBodyY);
    this.currentPitch += (ground.pitch - this.currentPitch) * smoothPos;
    this.currentRoll += (ground.roll - this.currentRoll) * smoothPos;

    this.root.position.set(this.tmpPos.x, this.currentBodyY, this.tmpPos.z);
    this.root.rotation.set(this.currentPitch, this.currentYaw, this.currentRoll, 'YXZ');

    // Monumental slow breathing & weighty gait sway
    const breathPhase = this.strideClock * 0.58;
    this.bodyPivot.position.y = TURTLE_BELLY_CLEARANCE + Math.sin(breathPhase) * 0.36;
    this.bodyPivot.rotation.z =
      Math.sin(this.strideClock * ((Math.PI * 2.0) / TURTLE_STRIDE_PERIOD)) * 0.022;

    this.updateNeckSpine();

    this.tailPivot.rotation.y = Math.sin(this.strideClock * 0.42) * 0.09;
    this.tailPivot.rotation.x = Math.cos(this.strideClock * 0.32) * 0.035;

    this.root.updateMatrixWorld(true);
    this.solveAllLegsIK(dt);

    // Departure fade beyond outer mountain ridge & atmospheric fog
    if (this.state === 'departing') {
      const rFromCenter = Math.hypot(this.root.position.x, this.root.position.z);
      if (rFromCenter > 800.0) {
        const fade = 1.0 - smoothstepNum(800.0, 845.0, rFromCenter);
        this.mistUniforms.uFadeAlpha.value = fade;
        this.bodyUniforms.uFadeAlpha.value = fade;
        this.neckUniforms.uFadeAlpha.value = fade;
        this.floraUniforms.uFadeAlpha.value = fade;
      }
      if (this.routeDistance >= this.routeLength * 0.995 || rFromCenter > 845.0) {
        this.mistUniforms.uFadeAlpha.value = 0.0;
        this.markDisposed();
      }
    }
  }

  private solveAllLegsIK(dt: number): void {
    const swingFrac = 0.27;
    const cycleProgress = this.strideClock / TURTLE_STRIDE_PERIOD;
    const maxSafeReach = (TURTLE_UPPER_LEN + TURTLE_LOWER_LEN - 0.12) * 0.96;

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
        9.5,
        this.bodyPivot.position.y - Math.min(requiredDrop, 6.0)
      );
      this.root.updateMatrixWorld(true);
    }

    for (const leg of this.legs) {
      const phase = (cycleProgress + leg.phaseOffset) % 1.0;
      const isSwing = phase < swingFrac;

      if (isSwing) {
        const s = smoothstepNum(0.0, 1.0, phase / swingFrac);
        const lift = Math.pow(Math.sin(s * Math.PI), 1.2) * 4.8;
        this.tmpFootWorld.lerpVectors(leg.plantWorld, leg.nextWorld, s);
        this.tmpFootWorld.y += lift;
      } else {
        this.tmpFootWorld.copy(leg.plantWorld);
      }

      leg.hipPivot.getWorldPosition(this.tmpHipWorld);
      this.tmpBendDir
        .set(leg.sideSign * 0.68, 0.16, leg.foreSign * 0.72)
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

      this.bodyPivot.getWorldQuaternion(this.tmpParentInvQuat).invert();
      this.tmpTargetDir
        .subVectors(this.tmpKneeWorld, this.tmpHipWorld)
        .normalize()
        .applyQuaternion(this.tmpParentInvQuat);
      this.tmpRotQuat.setFromUnitVectors(this.downVec, this.tmpTargetDir);
      leg.hipPivot.quaternion.copy(this.tmpRotQuat);
      leg.hipPivot.updateMatrixWorld(true);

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

  protected override getBodyForwardPitch(): number {
    return -this.currentPitch;
  }

  public getHeadPosition(out = new THREE.Vector3()): THREE.Vector3 {
    const node7Pos = this.neckUniforms.uSpinePos.value[NECK_NODE_COUNT - 1];
    const node7Quat = this.neckUniforms.uSpineQuat.value[NECK_NODE_COUNT - 1];
    this.tmpSpineQuat.set(node7Quat.x, node7Quat.y, node7Quat.z, node7Quat.w);
    this.tmpHeadLocal
      .set(0, 0.55, 5.5)
      .applyQuaternion(this.tmpSpineQuat)
      .add(node7Pos);
    this.neckSocketPivot.updateMatrixWorld(false);
    this.tmpHeadWorld.copy(this.tmpHeadLocal).applyMatrix4(this.neckSocketPivot.matrixWorld);
    return out.copy(this.tmpHeadWorld);
  }

  public getFocusTargetPosition(out = new THREE.Vector3()): THREE.Vector3 {
    this.bodyPivot.getWorldPosition(this.tmpBodyWorld);
    this.tmpBodyWorld.y += 12.5;
    this.getHeadPosition(this.tmpHeadWorld);
    return out.lerpVectors(this.tmpBodyWorld, this.tmpHeadWorld, 0.42);
  }
}
