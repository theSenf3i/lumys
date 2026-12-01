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
const NECK_SEG_LEN = 9.0;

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

  // Upturned anterior nuchal eave flaring proudly above the elongated neck socket (turtle_t400s)
  const foreAlign = smoothstepNum(0.52, 0.98, rz) * (1.0 - smoothstepNum(0.0, 0.56, Math.abs(rx)));
  const nuchalFlare = foreAlign * smoothstepNum(0.70, 1.0, r) * 5.6;

  // Cantilevered posterior pygal shelf
  const aftAlign = smoothstepNum(0.55, 0.98, -rz) * (1.0 - smoothstepNum(0.0, 0.62, Math.abs(rx)));
  const pygalFlare = aftAlign * smoothstepNum(0.74, 1.0, r) * 2.8;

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
    this.neckSocketPivot.position.set(0, 5.4, 34.5);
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
          const foreArch =
            smoothstepNum(0.55, 0.98, Math.sin(theta)) *
            (1.0 - smoothstepNum(0.0, 0.52, Math.abs(Math.cos(theta)))) *
            (rIdx === radSegs + 1 ? 3.8 : 1.6);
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

    // 11 Primordial Gnarled Windswept Trees with multi-tuft painterly crowns
    const treePlacements: Array<[number, number, number, number, number]> = [
      [4.2, -3.5, 13.4, 1.4, -0.8],
      [-7.8, 4.8, 12.2, -1.6, 1.1],
      [8.8, -10.5, 11.0, 1.8, -1.2],
      [-11.2, 12.8, 10.6, -1.9, 1.5],
      [13.8, 10.2, 9.8, 2.1, 0.9],
      [-15.6, -11.8, 9.4, -2.2, -1.3],
      [1.8, 19.5, 8.8, 0.7, 2.1],
      [-5.2, 23.5, 7.6, -1.4, 2.3],
      [2.8, -22.5, 8.6, 0.9, -2.0],
      [19.5, -3.5, 7.8, 2.6, -0.4],
      [-20.2, 1.5, 7.4, -2.5, 0.6]
    ];

    for (let tIdx = 0; tIdx < treePlacements.length; tIdx++) {
      const [tx, tz, tHeight, leanX, leanZ] = treePlacements[tIdx];
      const baseH = evalCarapaceHeight(tx, tz) - 0.65;
      const baseRad = tHeight * 0.076;

      // Gnarled trunk + primary bough
      builder.appendLoftedTube(8, 7, (t) => {
        const flare = Math.exp(-t * 4.6) * 0.62;
        const crook = Math.sin(t * Math.PI) * 0.55;
        return {
          x: tx + leanX * t * t + Math.cos(tIdx * 1.9) * crook,
          y: baseH + t * tHeight * 0.74,
          z: tz + leanZ * t * t + Math.sin(tIdx * 2.3) * crook,
          rx: baseRad * (1.0 - t * 0.70 + flare),
          zone: 0.60,
          bio: 0.0,
          ao: 0.54 + 0.38 * t,
          wave: t * t * 0.16,
          ridgeAmp: 0.18,
          ridgeFreq: 5.0,
          twist: t * 2.1
        };
      });

      // Layered flat-topped painterly canopy pads (Kappa / Ghibli silhouette massing)
      const crownBaseX = tx + leanX;
      const crownBaseY = baseH + tHeight * 0.74;
      const crownBaseZ = tz + leanZ;
      for (let c = 0; c < 4; c++) {
        const ang = c * 1.571 + tIdx * 1.15;
        const offR = c === 0 ? 0.0 : tHeight * (0.20 + (c % 2) * 0.07);
        const cx = crownBaseX + Math.cos(ang) * offR;
        const cy = crownBaseY + (c === 0 ? tHeight * 0.20 : tHeight * (0.04 + (c % 2) * 0.08));
        const cz = crownBaseZ + Math.sin(ang) * offR;
        const rx = tHeight * (c === 0 ? 0.42 : 0.31);
        const ry = tHeight * (c === 0 ? 0.20 : 0.15);
        builder.appendSculptedEllipsoid(cx, cy, cz, rx, ry, rx * 0.94, 6, 9, (nx, ny, nz, px, py, pz) => {
          const lobe = 1.0 + 0.20 * Math.sin(nx * 4.5 + nz * 3.8 + c);
          const flatBottom = ny < -0.2 ? cy + (py - cy) * 0.65 : py;
          return {
            x: cx + (px - cx) * lobe,
            y: cy + (flatBottom - cy) * lobe,
            z: cz + (pz - cz) * lobe,
            zone: 1.0,
            bio: ny > 0.15 ? 0.18 : 0.0,
            ao: clampNum(0.48 + 0.50 * (ny * 0.5 + 0.5), 0.38, 1.0),
            wave: clampNum(0.32 + 0.58 * (ny * 0.5 + 0.5), 0.15, 0.98)
          };
        });
      }
    }

    return builder.toBufferGeometry();
  }

  private buildFoliageAndRimVinesGeometry(): THREE.BufferGeometry {
    const builder = new ColossalMeshBuilder();

    // 1. 22 Lush Cliff Ferns & Crown Sedge Rosettes across mossy ledges
    for (let f = 0; f < 22; f++) {
      const ang = (f / 22) * Math.PI * 2.0 + 0.29;
      const distNorm = 0.24 + ((f * 7) % 13) * 0.052;
      const fx = Math.cos(ang) * CARAPACE_RX * distNorm;
      const fz = Math.sin(ang) * CARAPACE_RZ * distNorm;
      const fy = evalCarapaceHeight(fx, fz) - 0.16;
      const fernRadius = 2.8 + (f % 4) * 0.65;
      const isWildflowerTuft = f % 3 === 0;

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
          const archY = isWildflowerTuft
            ? ft * 2.35 + Math.sin(ft * Math.PI) * 0.55
            : Math.sin(ft * Math.PI * 0.78) * 1.65 - ft * ft * 0.45;
          const halfW = (1.0 - ft * 0.82) * (isWildflowerTuft ? 0.52 : 0.68);
          const cx = fx + dx * reach;
          const cy = fy + archY;
          const cz = fz + dz * reach;
          const zone =
            isWildflowerTuft && ft > 0.45
              ? f % 6 === 0
                ? 1.48
                : 1.28
              : 1.0;
          const bio = isWildflowerTuft && ft > 0.5 ? 0.42 : 0.0;
          builder.addVertex(cx - sx * halfW, cy, cz - sz * halfW, 0, ft, zone, bio, 0.82, ft * 0.68);
          builder.addVertex(cx + sx * halfW, cy, cz + sz * halfW, 1, ft, zone, bio, 0.82, ft * 0.68);
        }
        for (let s = 0; s < segs; s++) {
          const i0 = fBase + s * 2;
          builder.addTriangle(i0, i0 + 1, i0 + 2);
          builder.addTriangle(i0 + 1, i0 + 3, i0 + 2);
        }
      }
    }

    // 2. 14 Clustered Mossy Rim Draperies nestled under scalloped shell eaves (turtle_t400s)
    for (let v = 0; v < 14; v++) {
      const rawU = (v + 0.5) / 14;
      const theta = rawU * Math.PI * 2.0;
      if (Math.sin(theta) > 0.78 && Math.abs(Math.cos(theta)) < 0.52) {
        continue;
      }
      const vx = Math.cos(theta) * CARAPACE_RX * 0.94;
      const vz = Math.sin(theta) * CARAPACE_RZ * 0.94;
      const vy = evalCarapaceHeight(vx, vz) - 0.85;
      const tx = -Math.sin(theta);
      const tz = Math.cos(theta);

      for (let strand = -1; strand <= 1; strand++) {
        const strandOff = strand * 1.15;
        const vineLen = (2.8 + ((v * 3 + strand + 2) % 4) * 0.65) * (strand === 0 ? 1.15 : 0.82);
        const segs = 4;
        const vBase = builder.positions.length / 3;
        for (let s = 0; s <= segs; s++) {
          const vt = s / segs;
          const dropY = vy - vt * vineLen;
          const tuckIn = -vt * vt * 0.65;
          const cx = vx + tx * strandOff + Math.cos(theta) * tuckIn;
          const cz = vz + tz * strandOff + Math.sin(theta) * tuckIn;
          const halfW = (1.0 - vt * 0.82) * 0.78;
          builder.addVertex(
            cx - tx * halfW,
            dropY,
            cz - tz * halfW,
            0,
            vt,
            1.0,
            vt * 0.18,
            0.52 - vt * 0.12,
            vt * 0.55
          );
          builder.addVertex(
            cx + tx * halfW,
            dropY,
            cz + tz * halfW,
            1,
            vt,
            1.0,
            vt * 0.18,
            0.52 - vt * 0.12,
            vt * 0.55
          );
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

    // Unified C2-continuous 68-ring loft from cervical socket (z = -2.5m) through plated neck (z = 0..60m)
    // seamlessly into the sculpted Kappa chelonian cranium & upturned rostral beak tip (z = 60..79.0m).
    // Eliminates any collar pinch between neck and head (turtle_t400s / turtle_t412s).
    const totalRings = 68;
    const radSegs = 20;
    const baseVert = builder.positions.length / 3;
    const stride = radSegs + 1;
    const zStart = -2.5;
    const zEnd = 79.0;

    for (let r = 0; r <= totalRings; r++) {
      const uRing = r / totalRings;
      // Concentrate finer rings across the sculpted head/beak region (z > 58m)
      const z =
        uRing < 0.72
          ? zStart + (uRing / 0.72) * (60.0 - zStart)
          : 60.0 + ((uRing - 0.72) / 0.28) * (zEnd - 60.0);

      const neckT = clampNum((z - zStart) / (60.0 - zStart), 0.0, 1.0);
      const headT = clampNum((z - 58.0) / (zEnd - 58.0), 0.0, 1.0);

      // Base neck taper: muscular 6.8m shoulder collar tapering smoothly to 2.95m behind cranium
      const baseFlare = Math.exp(-neckT * 5.0) * 1.50;
      let rx = 5.45 * (1.0 - 0.46 * Math.pow(neckT, 0.80)) + baseFlare;
      let ry = 4.95 * (1.0 - 0.47 * Math.pow(neckT, 0.80)) + baseFlare * 0.85;
      let centerY = 0.0;

      if (headT > 0.0) {
        // Broaden smoothly over temporal/cheek shields (headT ~ 0.34), then taper into a noble chelonian beak
        const skullSwellX = 0.92 * Math.sin(Math.min(1.0, headT / 0.68) * Math.PI);
        const skullSwellY = 0.62 * Math.sin(Math.min(1.0, headT / 0.66) * Math.PI);
        const beakTaperX =
          headT > 0.38
            ? Math.pow(Math.max(0.0, 1.0 - (headT - 0.38) / 0.62), 0.78)
            : 1.0;
        const beakTaperY =
          headT > 0.42
            ? Math.pow(Math.max(0.0, 1.0 - (headT - 0.42) / 0.58), 0.72)
            : 1.0;

        rx = (rx + skullSwellX) * (0.04 + 0.96 * beakTaperX);
        ry = (ry + skullSwellY) * (0.06 + 0.94 * beakTaperY);

        // Subtle, serene Kappa upturned rostral beak tip (avoids steep underside pocket head-on)
        const beakLift = headT > 0.46 ? Math.pow((headT - 0.46) / 0.54, 1.65) * 0.92 : 0.0;
        centerY += 0.30 * smoothstepNum(0.0, 0.42, headT) + beakLift;
      }

      rx = Math.max(0.04, rx);
      ry = Math.max(0.04, ry);

      const neckScuteWave =
        (1.0 - smoothstepNum(0.05, 0.35, headT)) *
        Math.pow(Math.abs(Math.sin(neckT * Math.PI * 11.5)), 0.65);

      for (let s = 0; s <= radSegs; s++) {
        const u = s / radSegs;
        const theta = u * Math.PI * 2.0;
        const nx = Math.sin(theta);
        const ny = Math.cos(theta);

        const dorsalMask = smoothstepNum(-0.15, 0.55, ny);
        const scuteRelief =
          dorsalMask * neckScuteWave * (0.36 - 0.12 * neckT) * (0.65 + 0.35 * Math.cos(nx * 3.2));
        const throatFold =
          (1.0 - dorsalMask) *
          (1.0 - headT) *
          Math.cos(nx * 5.5) *
          0.14 *
          (1.0 - 0.45 * neckT);

        // Supraorbital brow ridges & jugal cheek scutes on cranium
        const browRidge =
          headT > 0.22 && headT < 0.72 && ny > 0.20
            ? 0.58 *
              Math.exp(-Math.pow((headT - 0.46) / 0.16, 2.0)) *
              (0.42 + 0.58 * Math.abs(nx))
            : 0.0;
        const cheekScute =
          headT > 0.14 && headT < 0.58 && ny < 0.12 && ny > -0.60
            ? 0.44 * Math.abs(nx) * Math.sin(((headT - 0.14) / 0.44) * Math.PI)
            : 0.0;

        const vx = nx * (rx + scuteRelief * 0.65 + throatFold) + Math.sign(nx) * cheekScute;
        const vy =
          centerY +
          ny * (ry + scuteRelief) +
          browRidge -
          (1.0 - dorsalMask) * 0.22 * (1.0 - neckT * 0.45) * (1.0 - headT * 0.7);

        const ao = clampNum(
          0.52 + 0.44 * (ny * 0.5 + 0.5) + (scuteRelief + browRidge) * 0.15,
          0.40,
          0.98
        );
        const bio = dorsalMask * smoothstepNum(0.15, 0.85, uRing) * 0.30;

        builder.addVertex(vx, vy, z, u, uRing, 0.30, bio, ao, 0.0);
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

    // Cap distal rostral beak tip cleanly with outward (+Z) counter-clockwise winding
    const tipCenterIdx = builder.addVertex(0, 1.24, zEnd + 0.24, 0.5, 1.0, 0.30, 0.22, 0.90, 0.0);
    const lastRingBase = baseVert + totalRings * stride;
    for (let s = 0; s < radSegs; s++) {
      builder.addTriangle(lastRingBase + s, lastRingBase + s + 1, tipCenterIdx);
    }

    // Sculpted lower mandible meeting the upper beak cleanly all the way to the rostral tip
    builder.appendSculptedEllipsoid(
      0,
      -0.95,
      70.4,
      2.45,
      1.32,
      7.9,
      10,
      14,
      (_nx, ny, nz, px, py, pz) => {
        const jawTaper = nz > 0.05 ? 1.0 - 0.68 * Math.pow((nz - 0.05) / 0.95, 1.15) : 1.0;
        const chinLift = nz > 0.15 ? Math.pow((nz - 0.15) / 0.85, 1.55) * 1.18 : 0.0;
        return {
          x: px * jawTaper,
          y: py + chinLift,
          z: pz,
          zone: 0.30,
          bio: 0.0,
          ao: clampNum(0.52 + 0.36 * (ny * 0.5 + 0.5), 0.44, 0.90),
          wave: 0.0
        };
      }
    );

    // Serene deep-set lateral-forward eyes beneath supraorbital brow shields
    for (const side of [-1, 1]) {
      builder.appendSculptedEllipsoid(
        side * 2.52,
        0.96,
        68.8,
        0.68,
        0.58,
        0.86,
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
      new THREE.Vector3(-80.0, -35.0, -10.0),
      new THREE.Vector3(80.0, 48.0, 92.0)
    );
    geom.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 4.0, 38.0), 86.0);
    return geom;
  }

  private buildTailGeometry(): THREE.BufferGeometry {
    const builder = new ColossalMeshBuilder();
    builder.appendLoftedTube(14, 12, (t) => ({
      x: 0,
      y: -Math.pow(t, 0.85) * 4.4 + Math.sin(t * Math.PI) * 0.65,
      z: -t * 22.0,
      rx: 4.2 * (1.0 - t * 0.86),
      rz: 3.5 * (1.0 - t * 0.86),
      zone: 0.30,
      bio: 0.15 * (1.0 - t),
      ao: 0.58 + 0.30 * (1.0 - t),
      ridgeAmp: 0.16,
      ridgeFreq: 5.0
    }));
    return builder.toBufferGeometry();
  }

  private buildUpperLegGeometry(): THREE.BufferGeometry {
    const builder = new ColossalMeshBuilder();
    // Broad armored shoulder/hip collar nestled beneath marginal overhang
    builder.appendSculptedEllipsoid(0, 0, 0, 5.8, 5.0, 5.8, 10, 14, (_nx, ny, _nz, px, py, pz) => ({
      x: px,
      y: py,
      z: pz,
      zone: 0.30,
      bio: 0.0,
      ao: clampNum(0.55 + 0.32 * (ny * 0.5 + 0.5), 0.42, 0.90),
      wave: 0.0
    }));
    builder.appendLoftedTube(10, 14, (t) => ({
      x: 0,
      y: -t * TURTLE_UPPER_LEN,
      z: 0,
      rx: 5.7 - 0.85 * t,
      rz: 5.4 - 0.70 * t,
      zone: 0.30,
      bio: 0.0,
      ao: 0.64 + 0.22 * (1.0 - t),
      ridgeAmp: 0.11,
      ridgeFreq: 6.0
    }));
    return builder.toBufferGeometry();
  }

  private buildLowerLegAndFootGeometry(): THREE.BufferGeometry {
    const builder = new ColossalMeshBuilder();
    // Plated knee/elbow joint shield
    builder.appendSculptedEllipsoid(0, 0, 0, 5.2, 4.6, 5.1, 10, 14, (_nx, ny, _nz, px, py, pz) => ({
      x: px,
      y: py,
      z: pz,
      zone: 0.30,
      bio: 0.0,
      ao: clampNum(0.56 + 0.30 * (ny * 0.5 + 0.5), 0.44, 0.88),
      wave: 0.0
    }));
    builder.appendLoftedTube(12, 14, (t) => {
      const flare = smoothstepNum(0.62, 1.0, t) * 1.85;
      return {
        x: 0,
        y: -t * TURTLE_LOWER_LEN,
        z: 0,
        rx: 4.9 - 0.65 * t + flare,
        rz: 4.7 - 0.55 * t + flare * 1.08,
        zone: 0.30,
        bio: 0.0,
        ao: 0.54 + 0.28 * (1.0 - t),
        ridgeAmp: 0.13,
        ridgeFreq: 5.0
      };
    });
    // 4 broad stone-keratin toes anchored around the weighty pillar footpad
    for (let toe = 0; toe < 4; toe++) {
      const a = -0.78 + (toe / 3) * 1.56;
      builder.appendSculptedEllipsoid(
        Math.sin(a) * 5.1,
        -TURTLE_LOWER_LEN + 1.15,
        Math.cos(a) * 5.4,
        1.65,
        1.25,
        2.55,
        6,
        8,
        (_nx, ny, _nz, px, py, pz) => ({
          x: px,
          y: py,
          z: pz,
          zone: 0.30,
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

      // Canonical Kappa S-arch: proximal downward sweep (-0.23 rad) -> mid hammock -> graceful distal lift (+0.26 rad)
      const baseElev =
        -0.23 * (1.0 - smoothstepNum(0.0, 0.48, t)) +
        0.26 * smoothstepNum(0.30, 0.96, t);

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

  public getHeadPosition(out = new THREE.Vector3()): THREE.Vector3 {
    const node7Pos = this.neckUniforms.uSpinePos.value[NECK_NODE_COUNT - 1];
    const node7Quat = this.neckUniforms.uSpineQuat.value[NECK_NODE_COUNT - 1];
    this.tmpSpineQuat.set(node7Quat.x, node7Quat.y, node7Quat.z, node7Quat.w);
    this.tmpHeadLocal
      .set(0, 0.85, 8.5)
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
