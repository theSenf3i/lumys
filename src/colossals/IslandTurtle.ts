import * as THREE from 'three';
import {
  ColossalBase,
  ColossalMeshBuilder,
  alignBoneDownOrthonormal,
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
  readonly catchupStart: THREE.Vector3;
  catchupActive: boolean;
  catchupT: number;
  wasSwinging: boolean;
  initialized: boolean;
}

const TURTLE_SCALE = 2.775;

const CARAPACE_RX = 35.0;
const CARAPACE_RZ = 46.0;

const TURTLE_UPPER_LEN = 14.2 * TURTLE_SCALE;
const TURTLE_LOWER_LEN = 13.4 * TURTLE_SCALE;
const TURTLE_BELLY_CLEARANCE = 18.6 * TURTLE_SCALE;
const TURTLE_FOOT_LATERAL_OUT = 5.6 * TURTLE_SCALE;
const TURTLE_STRIDE_PERIOD = 22.0;
const TURTLE_SWING_FRAC = 0.27;
const TURTLE_SPEED = 1.48;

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

  // Stepped vertebral & costal carapace scute relief with raised perimeter ridges
  const vertBand = Math.abs(Math.sin(rz * Math.PI * 3.2));
  const vertShield = (1.0 - smoothstepNum(0.24, 0.42, Math.abs(rx))) * smoothstepNum(0.16, 0.78, vertBand) * 0.92;
  const costalBand = Math.abs(Math.sin(rz * Math.PI * 2.6 + 0.55));
  const costalMask = smoothstepNum(0.28, 0.44, Math.abs(rx)) * (1.0 - smoothstepNum(0.74, 0.90, Math.abs(rx)));
  const costalShield = costalMask * smoothstepNum(0.18, 0.74, costalBand) * 0.82;
  const scuteRelief = (vertShield + costalShield) * (1.0 - smoothstepNum(0.82, 0.96, r));

  // Upturned anterior nuchal eave flaring proudly above the elongated neck socket (turtle_t400s / turtle_t428s)
  const foreAlign = smoothstepNum(0.48, 0.98, rz) * (1.0 - smoothstepNum(0.0, 0.60, Math.abs(rx)));
  const nuchalFlare = foreAlign * smoothstepNum(0.66, 1.0, r) * 8.8;

  // Cantilevered posterior pygal shelf
  const aftAlign = smoothstepNum(0.52, 0.98, -rz) * (1.0 - smoothstepNum(0.0, 0.66, Math.abs(rx)));
  const pygalFlare = aftAlign * smoothstepNum(0.70, 1.0, r) * 3.4;

  return Math.max(
    -0.4,
    (terraced + mainPeak + foreShoulder + aftCrag + scute + scuteRelief) * rimTuck + nuchalFlare + pygalFlare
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
  private readonly tmpForwardHint = new THREE.Vector3();
  private readonly tmpBodyWorldQuat = new THREE.Quaternion();
  private readonly tmpParentInvQuat = new THREE.Quaternion();
  private readonly tmpRotQuat = new THREE.Quaternion();
  private readonly tmpSpineEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly tmpSpineQuat = new THREE.Quaternion();
  private readonly tmpSpineStep = new THREE.Vector3();
  private readonly tmpSpineCursor = new THREE.Vector3();

  private currentYaw = 0;
  private currentPitch = 0;
  private currentRoll = 0;
  private currentBodyY = 0;
  private smoothedBodyDrop = 0;
  private currentSpeed = TURTLE_SPEED;
  private strideClock = 0;

  constructor(context: ColossalSpawnContext) {
    super(context, 'island_turtle', Math.round(74.0 * TURTLE_SCALE));
    this.canGaze = true;
    this.maxGazeYaw = 1.98;
    this.maxGazePitch = 0.58;
    this.setRoamingDuration(
      context.debugMode ? 260.0 : this.rng.range(52.0, 74.0)
    );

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

    // Scaled visual group keeps mesh-local GPU skinning & flora shaders 100% synchronized
    const shellVisualGroup = new THREE.Group();
    shellVisualGroup.scale.setScalar(TURTLE_SCALE);
    this.bodyPivot.add(shellVisualGroup);

    // Build Terraced Carapace + Plastron + Primordial Grove Trees
    const carapaceMesh = new THREE.Mesh(
      this.trackGeometry(this.buildCarapaceAndTreesGeometry()),
      bodyMaterial
    );
    carapaceMesh.frustumCulled = false;
    shellVisualGroup.add(carapaceMesh);

    // Build Crown Meadow Tufts, Wildflower Accents, Cliff Ferns & Hanging Marginal Vines
    const floraMesh = new THREE.Mesh(
      this.trackGeometry(this.buildFoliageAndRimVinesGeometry()),
      floraMaterial
    );
    floraMesh.frustumCulled = false;
    shellVisualGroup.add(floraMesh);

    // Build Layered Mist Wisps curling along carapace cliffs & summit
    const mistMesh = new THREE.Mesh(
      this.trackGeometry(this.buildMistWispsGeometry()),
      mistMaterial
    );
    mistMesh.renderOrder = 0;
    mistMesh.frustumCulled = false;
    shellVisualGroup.add(mistMesh);

    // Build Sinuous Elongated Multi-Vertebra Neck + Expressive Ancient Head
    this.neckSocketPivot = new THREE.Group();
    this.neckSocketPivot.position.set(0, 2.4, 34.0);
    shellVisualGroup.add(this.neckSocketPivot);

    const neckAndHeadMesh = new THREE.Mesh(
      this.trackGeometry(this.buildNeckAndHeadGeometry()),
      neckMaterial
    );
    neckAndHeadMesh.frustumCulled = false;
    this.neckSocketPivot.add(neckAndHeadMesh);

    // Build Sculpted Ancient Tail
    this.tailPivot = new THREE.Group();
    this.tailPivot.position.set(0, 2.6, -40.5);
    shellVisualGroup.add(this.tailPivot);

    const tailMesh = new THREE.Mesh(
      this.trackGeometry(this.buildTailGeometry()),
      bodyMaterial
    );
    tailMesh.frustumCulled = false;
    this.tailPivot.add(tailMesh);

    // Build Four Weighty Plated Pillar Limbs with Outward Clearance & Twist-Free 2-Bone IK
    const legSpecs: Array<{
      name: string;
      sideSign: number;
      foreSign: number;
      phaseOffset: number;
      x: number;
      z: number;
    }> = [
      { name: 'FL', sideSign: -1, foreSign: 1, phaseOffset: 0.0, x: -24.2 * TURTLE_SCALE, z: 21.5 * TURTLE_SCALE },
      { name: 'FR', sideSign: 1, foreSign: 1, phaseOffset: 0.5, x: 24.2 * TURTLE_SCALE, z: 21.5 * TURTLE_SCALE },
      { name: 'BL', sideSign: -1, foreSign: -1, phaseOffset: 0.75, x: -23.6 * TURTLE_SCALE, z: -21.0 * TURTLE_SCALE },
      { name: 'BR', sideSign: 1, foreSign: -1, phaseOffset: 0.25, x: 23.6 * TURTLE_SCALE, z: -21.0 * TURTLE_SCALE }
    ];

    const upperLegGeom = this.trackGeometry(this.buildUpperLegGeometry());
    const lowerLegGeom = this.trackGeometry(this.buildLowerLegAndFootGeometry());

    for (const spec of legSpecs) {
      const hipPivot = new THREE.Group();
      hipPivot.position.set(spec.x, -0.4 * TURTLE_SCALE, spec.z);
      this.bodyPivot.add(hipPivot);

      const upperMesh = new THREE.Mesh(upperLegGeom, bodyMaterial);
      upperMesh.scale.setScalar(TURTLE_SCALE);
      upperMesh.frustumCulled = false;
      hipPivot.add(upperMesh);

      const kneePivot = new THREE.Group();
      kneePivot.position.set(0, -TURTLE_UPPER_LEN, 0);
      hipPivot.add(kneePivot);

      const lowerMesh = new THREE.Mesh(lowerLegGeom, bodyMaterial);
      lowerMesh.scale.setScalar(TURTLE_SCALE);
      lowerMesh.frustumCulled = false;
      kneePivot.add(lowerMesh);

      this.legs.push({
        name: spec.name,
        sideSign: spec.sideSign,
        foreSign: spec.foreSign,
        phaseOffset: spec.phaseOffset,
        hipLocal: new THREE.Vector3(spec.x, -0.4 * TURTLE_SCALE, spec.z),
        hipPivot,
        kneePivot,
        plantWorld: new THREE.Vector3(),
        nextWorld: new THREE.Vector3(),
        catchupStart: new THREE.Vector3(),
        catchupActive: false,
        catchupT: 0,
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
        scaleR = 1.036;
        bridgeY = -1.25;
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
        const rimScallopAmp = rIdx === radSegs + 1 ? 0.046 : 0.032;
        const scallop = 1.0 + rimScallopAmp * Math.cos(theta * 12.0) * smoothstepNum(0.62, 1.0, rNorm);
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
          ly = bridgeY + foreArch + (rIdx === radSegs + 1 ? 0.58 * scuteGroove : 0.0);
        } else {
          ly = evalCarapaceHeight(lx, lz);
        }

        const ao = isBridge
          ? clampNum(
              (rIdx === radSegs + 1 ? 0.30 + 0.42 * scuteGroove : 0.38 + (0.20 * (totalRings - rIdx)) / bridgeRings),
              0.28,
              0.74
            )
          : clampNum(0.60 + 0.36 * (1.0 - rNorm * 0.58) + 0.07 * scuteGroove, 0.44, 1.0);
        const rimZone = isBridge && rIdx === radSegs + 1 && scuteGroove < 0.32 ? 0.60 : 0.0;
        const bio = isBridge ? 0.0 : smoothstepNum(0.14, 0.88, rNorm) * 0.58;
        const vUvCoord = isBridge ? 1.0 : rNorm;
        builder.addVertex(lx, ly, lz, u, vUvCoord, rimZone, bio, ao, 0.0);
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

    // Compact sculpted plastron tapered cleanly at hip sockets so thighs never clip belly armor
    builder.appendSculptedEllipsoid(
      0,
      -0.95,
      0,
      CARAPACE_RX * 0.72,
      2.6,
      CARAPACE_RZ * 0.78,
      12,
      24,
      (nx, ny, nz, px, py, pz) => {
        const flatBelly = ny < -0.25 ? -0.95 + (py + 0.95) * 0.65 : py;
        const hipSocketNotch =
          Math.exp(-Math.pow((Math.abs(nz) - 0.56) / 0.24, 2.0)) *
          smoothstepNum(0.42, 0.92, Math.abs(nx));
        const plateSeam = Math.sin(nx * 5.0) * Math.cos(nz * 4.0) * 0.24;
        return {
          x: px * (1.0 - 0.16 * hipSocketNotch),
          y: flatBelly + plateSeam,
          z: pz,
          zone: 0.30,
          bio: 0.0,
          ao: clampNum(0.40 + 0.42 * (ny * 0.5 + 0.5), 0.36, 0.88),
          wave: 0.0
        };
      }
    );

    // Craggy mossy outcrops jutting along carapace ridge shoulders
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

    // 15 Primordial Gnarled Windswept Trees with root buttresses & dense multi-tiered painterly crowns
    const treePlacements: Array<[number, number, number, number, number]> = [
      [4.2, -3.5, 14.2, 1.3, -0.8],
      [-7.8, 4.8, 13.0, -1.5, 1.0],
      [8.8, -10.5, 11.8, 1.6, -1.1],
      [-11.2, 12.8, 11.2, -1.7, 1.3],
      [13.8, 10.2, 10.6, 1.9, 0.8],
      [-15.6, -11.8, 10.2, -1.9, -1.2],
      [1.8, 19.5, 9.6, 0.6, 1.8],
      [-5.2, 23.5, 8.6, -1.2, 1.9],
      [2.8, -22.5, 9.4, 0.8, -1.7],
      [19.5, -3.5, 8.8, 2.2, -0.4],
      [-20.2, 1.5, 8.4, -2.1, 0.5],
      [-1.5, -14.2, 11.6, -0.5, -1.1],
      [11.2, 2.4, 10.8, 1.4, 0.4],
      [-13.0, -2.5, 9.4, -1.4, -0.3],
      [7.5, 15.8, 9.0, 1.1, 1.2]
    ];

    for (let tIdx = 0; tIdx < treePlacements.length; tIdx++) {
      const [tx, tz, tHeight, leanX, leanZ] = treePlacements[tIdx];
      const baseH = evalCarapaceHeight(tx, tz) - 0.85;
      const baseRad = tHeight * 0.105;

      // Gnarled trunk nestled deep inside lush overlapping foliage
      builder.appendLoftedTube(7, 7, (t) => {
        const flare = Math.exp(-t * 4.2) * 0.82;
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
          ridgeAmp: 0.22,
          ridgeFreq: 5.0,
          twist: t * 2.1
        };
      });

      // 3 gnarled root buttresses gripping mossy carapace crags around tree base
      for (let rb = 0; rb < 3; rb++) {
        const rAng = tIdx * 1.73 + rb * ((Math.PI * 2.0) / 3.0);
        const rReach = tHeight * 0.30;
        const rCos = Math.cos(rAng);
        const rSin = Math.sin(rAng);
        builder.appendLoftedTube(5, 5, (t) => {
          const rxPos = tx + rCos * (baseRad * 0.6 + t * rReach);
          const rzPos = tz + rSin * (baseRad * 0.6 + t * rReach);
          const surfY = evalCarapaceHeight(rxPos, rzPos);
          return {
            x: rxPos,
            y: surfY + (1.0 - t) * tHeight * 0.14 - 0.28,
            z: rzPos,
            rx: baseRad * 0.48 * (1.0 - t * 0.72),
            zone: 0.60,
            bio: 0.0,
            ao: 0.48 + 0.28 * (1.0 - t),
            wave: 0.0
          };
        });
      }

      // Full overlapping 7-lobe painterly crown masses cascading from mid-trunk to summit
      const crownBaseX = tx + leanX * 0.85;
      const crownBaseY = baseH + tHeight * 0.48;
      const crownBaseZ = tz + leanZ * 0.85;
      for (let c = 0; c < 7; c++) {
        const ang = c * 1.05 + tIdx * 1.15;
        const tier = c === 0 ? 1.0 : c < 4 ? 0.56 : 0.16;
        const offR = c === 0 ? 0.0 : tHeight * (c < 4 ? 0.28 : 0.38);
        const cx = crownBaseX + Math.cos(ang) * offR;
        const cy = crownBaseY + tHeight * (0.04 + tier * 0.30);
        const cz = crownBaseZ + Math.sin(ang) * offR;
        const rx = tHeight * (c === 0 ? 0.54 : c < 4 ? 0.44 : 0.39);
        const ry = tHeight * (c === 0 ? 0.29 : c < 4 ? 0.24 : 0.20);
        builder.appendSculptedEllipsoid(cx, cy, cz, rx, ry, rx * 0.95, 6, 8, (nx, ny, nz, px, py, pz) => {
          const lobe = 1.0 + 0.22 * Math.sin(nx * 4.2 + nz * 3.6 + c);
          const flatBottom = ny < -0.22 ? cy + (py - cy) * 0.70 : py;
          return {
            x: cx + (px - cx) * lobe,
            y: cy + (flatBottom - cy) * lobe,
            z: cz + (pz - cz) * lobe,
            zone: 1.0,
            bio: ny > 0.15 ? 0.22 : 0.0,
            ao: clampNum(0.44 + 0.54 * (ny * 0.5 + 0.5), 0.36, 1.0),
            wave: clampNum(0.28 + 0.62 * (ny * 0.5 + 0.5), 0.14, 0.98)
          };
        });
      }
    }

    // 42 Lush Overlapping Understory Moss Cushions & Meadow Mounds uniting the entire carapace (zero bare gaps)
    for (let bIdx = 0; bIdx < 42; bIdx++) {
      const bAng = bIdx * 2.39996 + 0.31;
      const bRad = 0.08 + Math.sqrt((bIdx + 0.5) / 42.0) * 0.82;
      const bx = Math.cos(bAng) * CARAPACE_RX * bRad;
      const bz = Math.sin(bAng) * CARAPACE_RZ * bRad;
      const rx = 4.2 + (bIdx % 4) * 1.15;
      const ry = 2.1 + (bIdx % 3) * 0.68;
      const by = evalCarapaceHeight(bx, bz) + ry * 0.22;
      builder.appendSculptedEllipsoid(bx, by, bz, rx, ry, rx * 0.94, 5, 7, (nx, ny, nz, px, py, pz) => {
        const puff = 1.0 + 0.22 * Math.cos(nx * 3.8 + bIdx) * Math.sin(nz * 4.1);
        return {
          x: bx + (px - bx) * puff,
          y: ny < -0.15 ? by + (py - by) * 0.50 : by + (py - by) * puff,
          z: bz + (pz - bz) * puff,
          zone: 1.0,
          bio: ny > 0.22 ? 0.24 : 0.0,
          ao: clampNum(0.42 + 0.54 * (ny * 0.5 + 0.5), 0.36, 0.98),
          wave: clampNum(0.16 + 0.48 * Math.max(0.0, ny), 0.08, 0.72)
        };
      });
    }

    return builder.toBufferGeometry();
  }

  private buildFoliageAndRimVinesGeometry(): THREE.BufferGeometry {
    const builder = new ColossalMeshBuilder();

    // 1. 140 Dense Multi-Tiered Swept Sword-Grass, Sedge & Giant Fern Clusters across entire carapace + rim skirt (turtle_t400s)
    for (let f = 0; f < 140; f++) {
      const ang = f * 2.39996 + 0.18;
      const isRimSkirt = f < 34;
      const distNorm = isRimSkirt
        ? 0.84 + ((f * 7) % 11) * 0.013
        : f < 72
          ? 0.62 + ((f * 5) % 11) * 0.022
          : 0.06 + Math.sqrt((f - 71) / 69.0) * 0.66;
      const fx = Math.cos(ang) * CARAPACE_RX * distNorm;
      const fz = Math.sin(ang) * CARAPACE_RZ * distNorm;
      const fy = evalCarapaceHeight(fx, fz) - 0.24;
      const isTallTier = f % 3 !== 0;
      const bladeCount = isRimSkirt ? 5 : isTallTier ? 6 : 5;
      const bladeHeight = (isRimSkirt ? 3.4 : isTallTier ? 4.4 : 3.0) + (f % 4) * 0.90;
      const bladeReach = (isRimSkirt ? 3.5 : isTallTier ? 3.0 : 2.2) + (f % 3) * 0.78;

      for (let frond = 0; frond < bladeCount; frond++) {
        const fa = isRimSkirt
          ? ang + (frond - 2) * 0.42
          : ang + (frond / bladeCount) * Math.PI * 2.0 + 0.35;
        const dx = Math.cos(fa) * 0.78;
        const dz = Math.sin(fa) * 0.78 - (isRimSkirt ? 0.18 : 0.38); // swept aft bias like turtle_t400s
        const dLen = Math.max(1e-4, Math.hypot(dx, dz));
        const ux = dx / dLen;
        const uz = dz / dLen;
        const sx = -uz;
        const sz = ux;
        const segs = 3;
        const fBase = builder.positions.length / 3;
        for (let s = 0; s <= segs; s++) {
          const ft = s / segs;
          const reach = ft * ft * bladeReach;
          const archY = ft * bladeHeight * (1.0 - 0.28 * ft);
          const halfW = (1.0 - ft * 0.88) * (isTallTier ? 0.82 : 0.68);
          const cx = fx + ux * reach;
          const cy = fy + archY;
          const cz = fz + uz * reach;
          const ao = clampNum(0.46 + 0.52 * ft, 0.42, 0.98);
          builder.addVertex(cx - sx * halfW, cy, cz - sz * halfW, 0, ft, 1.0, ft * 0.18, ao, ft * 0.82);
          builder.addVertex(cx + sx * halfW, cy, cz + sz * halfW, 1, ft, 1.0, ft * 0.18, ao, ft * 0.82);
        }
        for (let s = 0; s < segs; s++) {
          const i0 = fBase + s * 2;
          builder.addTriangle(i0, i0 + 1, i0 + 2);
          builder.addTriangle(i0 + 1, i0 + 3, i0 + 2);
        }
      }
    }

    // 2. 32 Vivid Kappa Wildflower Sprays (Cobalt 1.26, Coral-Peach 1.33, Orchid-Magenta 1.39, Buttercup-Gold 1.48)
    const flowerClusters: Array<[number, number, number, number]> = [
      // Anterior nuchal & fore-shoulder golden, cobalt & coral sprays
      [0.0, 39.5, 1.48, 6.8],
      [6.5, 36.0, 1.48, 6.0],
      [-8.5, 33.5, 1.26, 7.2],
      [14.5, 25.5, 1.26, 7.4],
      [-16.0, 22.0, 1.48, 6.0],
      [20.5, 18.0, 1.33, 5.8],
      [-21.5, 15.0, 1.39, 6.2],
      // Upper crown & terrace cobalt-ultramarine, orchid & gold sprays
      [4.5, 14.5, 1.26, 7.8],
      [-6.5, 12.0, 1.26, 7.6],
      [11.5, 8.5, 1.39, 6.4],
      [-12.5, 6.0, 1.33, 6.0],
      [22.5, 6.5, 1.26, 6.8],
      [-23.5, 4.0, 1.39, 6.2],
      [2.0, 3.0, 1.48, 6.6],
      [-4.0, -4.5, 1.26, 7.4],
      [15.0, -2.0, 1.33, 5.8],
      [-17.5, -5.5, 1.48, 6.2],
      [24.0, -7.5, 1.39, 6.0],
      [-24.0, -9.5, 1.26, 6.8],
      [18.5, -14.0, 1.26, 7.2],
      [-19.5, -16.5, 1.26, 7.4],
      [9.5, -20.5, 1.48, 6.4],
      [-8.0, -24.0, 1.39, 6.2],
      [0.5, -16.5, 1.33, 5.6],
      // Aft pygal shelf cobalt spires & coral-peach rim blossoms (turtle_t400s left rim)
      [-4.5, -34.5, 1.26, 8.0],
      [6.0, -33.5, 1.26, 7.6],
      [-13.5, -30.0, 1.33, 5.8],
      [13.0, -29.5, 1.33, 5.8],
      [-18.5, -24.5, 1.39, 6.0],
      [18.0, -24.0, 1.48, 5.8],
      [-9.5, -37.0, 1.33, 5.6],
      [0.5, -38.5, 1.48, 6.5]
    ];

    for (let fc = 0; fc < flowerClusters.length; fc++) {
      const [wx, wz, flowerZone, spireH] = flowerClusters[fc];
      const wy = evalCarapaceHeight(wx, wz) - 0.22;
      const rLen = Math.max(1e-4, Math.hypot(wx, wz));
      const outX = wx / rLen;
      const outZ = wz / rLen;

      for (let st = 0; st < 4; st++) {
        const sAng = fc * 1.7 + st * 1.57;
        const dx = outX * 0.55 + Math.cos(sAng) * 0.55;
        const dz = outZ * 0.55 + Math.sin(sAng) * 0.55;
        const sx = -dz;
        const sz = dx;
        const stalkH = spireH * (0.76 + (st % 2) * 0.24);
        const segs = 3;
        const sBase = builder.positions.length / 3;
        for (let s = 0; s <= segs; s++) {
          const ft = s / segs;
          const cx = wx + dx * ft * ft * 2.4;
          const cy = wy + ft * stalkH;
          const cz = wz + dz * ft * ft * 2.4;
          const isBlossom = ft >= 0.40;
          const blossomSwell = isBlossom ? Math.sin(((ft - 0.32) / 0.68) * Math.PI) * 1.22 : 0.36 * (1.0 - ft);
          const halfW = Math.max(0.24, blossomSwell);
          const zVal = isBlossom ? flowerZone : 1.0;
          const bioVal = isBlossom ? 0.56 : 0.0;
          builder.addVertex(cx - sx * halfW, cy, cz - sz * halfW, 0, ft, zVal, bioVal, 0.90, 0.35 + ft * 0.62);
          builder.addVertex(cx + sx * halfW, cy, cz + sz * halfW, 1, ft, zVal, bioVal, 0.90, 0.35 + ft * 0.62);
        }
        for (let s = 0; s < segs; s++) {
          const i0 = sBase + s * 2;
          builder.addTriangle(i0, i0 + 1, i0 + 2);
          builder.addTriangle(i0 + 1, i0 + 3, i0 + 2);
        }

        // 3D blossom crown puff so wildflowers read vividly from every camera angle
        const tipX = wx + dx * 2.15;
        const tipY = wy + stalkH * 0.86;
        const tipZ = wz + dz * 2.15;
        const puffR = flowerZone > 1.31 && flowerZone < 1.42 ? 1.15 : 1.32;
        const puffY = flowerZone < 1.31 ? 1.95 : 1.18;
        builder.appendSculptedEllipsoid(tipX, tipY, tipZ, puffR, puffY, puffR, 4, 5, (_nx, ny, _nz, px, py, pz) => ({
          x: px,
          y: py,
          z: pz,
          zone: flowerZone,
          bio: 0.58,
          ao: clampNum(0.72 + 0.26 * (ny * 0.5 + 0.5), 0.65, 1.0),
          wave: 0.84
        }));
      }
    }

    // 3. 54 Delicate Slender Multi-Strand Hanging Mossy Vine & Epiphyte Draperies beneath marginal eaves (turtle_t400s)
    for (let v = 0; v < 54; v++) {
      const rawU = (v + 0.5) / 54;
      const theta = rawU * Math.PI * 2.0 + Math.sin(v * 2.7) * 0.035;
      const sinT = Math.sin(theta);
      const cosT = Math.cos(theta);
      // Keep anterior neck arch clear
      if (sinT > 0.72 && Math.abs(cosT) < 0.64) {
        continue;
      }
      const vx = cosT * CARAPACE_RX * 0.992;
      const vz = sinT * CARAPACE_RZ * 0.992;
      // Keep immediate limb swing sockets clear so legs stay cleanly outside vine curtains
      const nearForeLeg = Math.abs(Math.abs(vx) - 24.5) < 7.8 && Math.abs(vz - 21.5) < 9.5;
      const nearHindLeg = Math.abs(Math.abs(vx) - 24.0) < 7.8 && Math.abs(vz + 21.0) < 9.5;
      const maxLenCap = nearForeLeg || nearHindLeg ? 4.8 : 15.2;

      const vy = -0.95 + 0.28 * Math.cos(theta * 12.0);
      const tx = -sinT;
      const tz = cosT;

      for (let strand = -1; strand <= 1; strand++) {
        const strandOff = strand * (0.95 + ((v + 2) % 3) * 0.25);
        const rawLen = 6.2 + ((v * 7 + (strand + 2) * 3) % 9) * 1.08;
        const vineLen = Math.min(maxLenCap, rawLen * (strand === 0 ? 1.0 : 0.76));
        const segs = 8;
        const vBase = builder.positions.length / 3;
        const yawTwist = strand * 0.62 + (v % 2 === 0 ? 0.38 : -0.38);
        const rxDir = tx * Math.cos(yawTwist) + cosT * Math.sin(yawTwist);
        const rzDir = tz * Math.cos(yawTwist) + sinT * Math.sin(yawTwist);

        for (let s = 0; s <= segs; s++) {
          const vt = s / segs;
          const dropY = vy - vt * vineLen;
          const drift = Math.sin(vt * Math.PI * 1.4 + v) * 0.28;
          const cx = vx + tx * strandOff + cosT * drift;
          const cz = vz + tz * strandOff + sinT * drift;
          // Slender delicate stem with fine scalloped epiphyte leaflets (matching turtle_t400s fine curtain feel)
          const leafLobe = 0.24 + 0.76 * Math.pow(Math.abs(Math.sin(vt * Math.PI * 6.5 + strand * 1.4)), 1.6);
          const taper = 1.0 - smoothstepNum(0.72, 1.0, vt) * 0.78;
          const halfW = (0.14 + 0.28 * leafLobe) * taper;
          const ao = clampNum(0.56 - vt * 0.14, 0.36, 0.64);
          const wave = 0.14 + vt * 0.84;
          builder.addVertex(cx - rxDir * halfW, dropY, cz - rzDir * halfW, 0, vt, 0.82, vt * 0.26, ao, wave);
          builder.addVertex(cx + rxDir * halfW, dropY, cz + rzDir * halfW, 1, vt, 0.82, vt * 0.26, ao, wave);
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

    // Unified C2-continuous 84-ring loft from articulated cervical skin folds (z = -3.0m) through
    // mosaic-armored neck (z = 0..68.0m) into an ancient wise chelonian cranium,
    // benevolent rounded brow arches, serene half-lidded eyes, nostrils, cheek scutes & mossy beard (z = 68.0..85.0m).
    const totalRings = 84;
    const radSegs = 32;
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
      // 3 weighty articulated cervical collar folds near shell socket
      const collarFolds =
        smoothstepNum(0.0, 0.04, neckT) *
        (1.0 - smoothstepNum(0.18, 0.28, neckT)) *
        0.52 *
        Math.pow(Math.abs(Math.sin(neckT * Math.PI * 13.0)), 1.4);
      let rx = 5.65 * (1.0 - 0.24 * Math.pow(neckT, 0.82)) + baseFlare + collarFolds;
      let ry = 5.35 * (1.0 - 0.24 * Math.pow(neckT, 0.82)) + baseFlare * 0.88 + collarFolds * 0.85;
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

      // Serene faintly upturned posterior beak corner ("ancient gentle smile")
      const gentleCornerSmile =
        0.09 * Math.exp(-Math.pow((headT - 0.36) / 0.14, 2.0));
      const mouthNy =
        -0.18 +
        gentleCornerSmile +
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

        const dewlapFolds =
          (1.0 - dorsalMask) *
          neckArmorEnv *
          (0.16 * Math.cos(nx * 5.0) * (1.0 - 0.35 * neckT) +
            0.28 * smoothstepNum(0.68, 0.96, neckT) * Math.sin(neckT * 42.0));

        // Soft benevolent rounded brow arches curving gently downward at outer temples (wise calm gaze)
        const outerDroop = smoothstepNum(0.28, 0.56, headT) * (0.56 - headT);
        const browRidge =
          headT > 0.28 && headT < 0.74 && ny > 0.14
            ? 0.96 *
              Math.exp(-Math.pow((headT - 0.51) / 0.18, 2.0)) *
              smoothstepNum(0.24, 0.76, absNx) *
              smoothstepNum(0.14, 0.48, ny)
            : 0.0;

        const eyeSocketIndent =
          headT > 0.34 && headT < 0.70 && absNx > 0.58 && ny > -0.22 && ny < 0.32
            ? 0.82 *
              Math.exp(-Math.pow((headT - 0.52) / 0.12, 2.0)) *
              Math.exp(-Math.pow((ny - 0.08) / 0.17, 2.0))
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
          nx * (rx * radScale + scuteRelief * 0.68 + dewlapFolds + tomiumOverhang - eyeSocketIndent) +
          Math.sign(nx) * (cheekScute + browRidge * 0.42);
        const vy =
          centerY +
          ny * (ry * (1.0 + skullFacet * 0.7 - 0.05 * mouthCrease) + scuteRelief) +
          browRidge * (0.68 + outerDroop * 0.25) +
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
            eyeSocketIndent * 0.66 -
            collarFolds * 0.22,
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

    // 1. Expressive Sculpted Wise Half-Lidded Eyes nestled under rounded brow arches
    for (const side of [-1, 1]) {
      builder.appendExpressiveEye({
        cx: side * 4.38,
        cy: 1.06,
        cz: 76.60,
        gazeDirX: side * 0.72,
        gazeDirY: -0.04,
        gazeDirZ: 0.69,
        radiusX: 1.42,
        radiusY: 1.15,
        depth: 0.74,
        lidZone: 0.32,
        upperLidCover: 0.44,
        lowerLidCover: 0.24,
        browTilt: side * -0.16,
        lidThickness: 0.24,
        socketRimScale: 1.32,
        bioMask: 0.94
      });

      // Sculpted supraorbital brow ridge crest arching softly over the eye toward outer temple
      builder.appendLoftedTube(10, 7, (t) => {
        const arc = Math.sin(t * Math.PI);
        const bx = side * (2.55 + t * 2.27 + arc * 0.46);
        const by = 2.38 * (1.0 - t) + 1.62 * t + arc * 0.52;
        const bz = 79.0 * (1.0 - t) + 73.2 * t;
        const rad = 0.54 * (0.38 + 0.62 * arc);
        return {
          x: bx,
          y: by,
          z: bz,
          rx: rad,
          rz: rad * 0.86,
          zone: 0.32,
          bio: 0.08 * arc,
          ao: 0.56 + 0.30 * arc,
          wave: 0.0
        };
      });

      // 2. Gentle sculpted nostrils resting cleanly on the anterior rostral bridge
      builder.appendSculptedEllipsoid(
        side * 1.02,
        1.44,
        84.22,
        0.36,
        0.25,
        0.34,
        6,
        8,
        (_nx, ny, nz, px, py, pz) => ({
          x: px,
          y: py,
          z: pz,
          zone: 0.38,
          bio: 0.0,
          ao: nz > 0.30 && ny > -0.15 ? 0.16 : 0.76,
          wave: 0.0
        })
      );

      // 3. Flush layered cheek/temporal armor scute shields integrated along jaw contour
      const cheekSpecs: Array<[number, number, number, number, number, number]> = [
        [side * 4.45, -0.55, 74.2, 0.42, 0.85, 1.65],
        [side * 4.68, -1.20, 72.1, 0.48, 0.95, 1.85],
        [side * 4.55, -0.20, 70.6, 0.44, 0.98, 1.75]
      ];
      for (const [cx, cy, cz, rx, ry, rz] of cheekSpecs) {
        builder.appendSculptedEllipsoid(cx, cy, cz, rx, ry, rz, 6, 8, (nx, ny, _nz, px, py, pz) => {
          const outerSign = Math.sign(nx) === side ? 1.0 : 0.55;
          return {
            x: cx + (px - cx) * outerSign,
            y: py,
            z: pz,
            zone: 0.32,
            bio: 0.0,
            ao: clampNum(0.42 + 0.48 * (ny * 0.5 + 0.5), 0.28, 0.90),
            wave: 0.0
          };
        });
      }
    }

    // 4. Soft Rounded Mossy Beard / Chin Tufts hugging gently beneath the lower mandible
    const beardTufts: Array<[number, number, number, number, number]> = [
      [0.0, -3.45, 78.6, 1.55, 0.62],
      [-0.95, -3.38, 77.8, 1.40, 0.56],
      [0.95, -3.38, 77.8, 1.40, 0.56],
      [-1.85, -3.26, 76.6, 1.25, 0.50],
      [1.85, -3.26, 76.6, 1.25, 0.50],
      [-2.55, -3.14, 75.2, 1.05, 0.44],
      [2.55, -3.14, 75.2, 1.05, 0.44],
      [-0.48, -3.50, 79.8, 1.20, 0.48],
      [0.48, -3.50, 79.8, 1.20, 0.48]
    ];
    for (let b = 0; b < beardTufts.length; b++) {
      const [bx, by, bz, len, rTop] = beardTufts[b];
      builder.appendLoftedTube(6, 7, (t) => {
        const puff = Math.sin(t * Math.PI * 0.85);
        return {
          x: bx + Math.sin(t * 2.2 + b) * 0.10,
          y: by - t * len,
          z: bz - t * t * 1.85,
          rx: rTop * (0.65 + 0.35 * puff) * (1.0 - t * 0.58),
          rz: rTop * 0.85 * (0.65 + 0.35 * puff) * (1.0 - t * 0.56),
          zone: 0.96,
          bio: 0.14 + t * 0.14,
          ao: clampNum(0.68 - t * 0.14, 0.46, 0.82),
          wave: 0.12 + t * 0.24,
          ridgeAmp: 0.16,
          ridgeFreq: 4.0
        };
      });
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
    builder.appendLoftedTube(16, 12, (t) => {
      const segWave = Math.abs(Math.sin(t * Math.PI * 6.0));
      const plateMod = 1.0 + 0.12 * smoothstepNum(0.25, 0.75, segWave) * (1.0 - t * 0.5);
      return {
        x: 0,
        y: -Math.pow(t, 0.85) * 4.4 + Math.sin(t * Math.PI) * 0.65,
        z: -t * 22.0,
        rx: 4.4 * (1.0 - t * 0.85) * plateMod,
        rz: 3.7 * (1.0 - t * 0.85) * plateMod,
        zone: t > 0.82 ? 0.38 : 0.22,
        bio: 0.15 * (1.0 - t),
        ao: 0.54 + 0.30 * (1.0 - t) - (1.0 - segWave) * 0.14,
        ridgeAmp: 0.18,
        ridgeFreq: 5.0
      };
    });

    // 6 Overlapping dorsal caudal armor plate ridges along tapering tail
    for (let p = 0; p < 6; p++) {
      const t = (p + 0.5) / 6.5;
      const py = -Math.pow(t, 0.85) * 4.4 + Math.sin(t * Math.PI) * 0.65 + (3.2 * (1.0 - t * 0.82));
      const pz = -t * 22.0;
      const s = 1.0 - t * 0.68;
      builder.appendSculptedEllipsoid(0, py, pz, 2.0 * s, 0.82 * s, 1.85 * s, 5, 7, (_nx, ny, _nz, px, py2, pz2) => ({
        x: px,
        y: py2,
        z: pz2,
        zone: 0.22,
        bio: ny > 0.3 ? 0.14 : 0.0,
        ao: clampNum(0.46 + 0.44 * (ny * 0.5 + 0.5), 0.34, 0.92),
        wave: 0.0
      }));
    }

    // Small mossy tuft at dorsal tail root
    builder.appendSculptedEllipsoid(0, 3.3, -2.5, 2.4, 1.25, 2.4, 5, 7, (_nx, ny, _nz, px, py, pz) => ({
      x: px,
      y: py,
      z: pz,
      zone: 1.0,
      bio: ny > 0.2 ? 0.18 : 0.0,
      ao: clampNum(0.48 + 0.44 * (ny * 0.5 + 0.5), 0.38, 0.94),
      wave: 0.12
    }));

    return builder.toBufferGeometry();
  }

  private buildUpperLegGeometry(): THREE.BufferGeometry {
    const builder = new ColossalMeshBuilder();
    const rawUpperLen = TURTLE_UPPER_LEN / TURTLE_SCALE;
    // Broad armored mossy shoulder/hip collar nestled cleanly beneath marginal overhang
    builder.appendSculptedEllipsoid(0, 0, 0, 5.6, 4.9, 5.6, 10, 14, (nx, ny, nz, px, py, pz) => {
      const scute = 1.0 + 0.08 * Math.cos(nx * 5.0) * Math.sin(nz * 4.0);
      return {
        x: px * scute,
        y: py,
        z: pz * scute,
        zone: 0.22,
        bio: ny > 0.35 ? 0.16 : 0.0,
        ao: clampNum(0.54 + 0.34 * (ny * 0.5 + 0.5), 0.42, 0.92),
        wave: 0.0
      };
    });
    // Mossy upper shoulder pad accent
    builder.appendSculptedEllipsoid(0, 1.8, 1.6, 3.6, 2.2, 3.4, 6, 8, (_nx, ny, _nz, px, py, pz) => ({
      x: px,
      y: py,
      z: pz,
      zone: 1.0,
      bio: ny > 0.2 ? 0.18 : 0.0,
      ao: clampNum(0.50 + 0.44 * (ny * 0.5 + 0.5), 0.40, 0.96),
      wave: 0.14
    }));
    // Elephantine skin-fold rings along pillar upper leg
    builder.appendLoftedTube(16, 14, (t) => {
      const skinFold = Math.sin(t * Math.PI * 5.0) * 0.28 * Math.sin(t * Math.PI);
      return {
        x: 0,
        y: -t * rawUpperLen,
        z: 0,
        rx: 5.5 - 0.80 * t + skinFold,
        rz: 5.2 - 0.65 * t + skinFold,
        zone: 0.22,
        bio: 0.0,
        ao: clampNum(0.60 + 0.24 * (1.0 - t) + skinFold * 0.22, 0.38, 0.92),
        ridgeAmp: 0.15,
        ridgeFreq: 6.0
      };
    });
    // 2 Staggered tiers of overlapping anterior/outer dermal armor scute plates (protrusion <= 0.55m local)
    for (let tier = 0; tier < 2; tier++) {
      const py = -rawUpperLen * (0.34 + tier * 0.34);
      for (let p = 0; p < 3; p++) {
        const ang = (p - 1) * 0.72 + (tier % 2) * 0.28;
        const rad = 4.95 - tier * 0.38;
        const px = Math.sin(ang) * rad;
        const pz = Math.cos(ang) * rad;
        builder.appendSculptedEllipsoid(px, py, pz, 1.45, 1.75, 0.55, 5, 6, (_nx, ny, _nz, x, y, z) => ({
          x,
          y,
          z,
          zone: 0.22,
          bio: 0.0,
          ao: clampNum(0.46 + 0.40 * (ny * 0.5 + 0.5), 0.34, 0.88),
          wave: 0.0
        }));
      }
    }
    return builder.toBufferGeometry();
  }

  private buildLowerLegAndFootGeometry(): THREE.BufferGeometry {
    const builder = new ColossalMeshBuilder();
    const rawLowerLen = TURTLE_LOWER_LEN / TURTLE_SCALE;
    // Layered armored knee/elbow shield with weathered scute crest
    builder.appendSculptedEllipsoid(0, 0, 0.45, 5.1, 4.5, 5.2, 10, 14, (nx, ny, nz, px, py, pz) => {
      const armor = 1.0 + 0.10 * Math.cos(nx * 4.5) * Math.max(0.0, nz);
      return {
        x: px * armor,
        y: py,
        z: pz * armor,
        zone: 0.22,
        bio: ny > 0.3 ? 0.14 : 0.0,
        ao: clampNum(0.54 + 0.32 * (ny * 0.5 + 0.5), 0.44, 0.90),
        wave: 0.0
      };
    });
    // 3 Overlapping sculpted knee/elbow buckler plates
    for (let k = 0; k < 3; k++) {
      const ang = (k - 1) * 0.55;
      builder.appendSculptedEllipsoid(
        Math.sin(ang) * 3.1,
        0.55 - Math.abs(k - 1) * 0.45,
        Math.cos(ang) * 4.85,
        1.75,
        1.95,
        0.65,
        5,
        6,
        (_nx, ny, _nz, x, y, z) => ({
          x,
          y,
          z,
          zone: 0.22,
          bio: 0.0,
          ao: clampNum(0.48 + 0.40 * (ny * 0.5 + 0.5), 0.36, 0.90),
          wave: 0.0
        })
      );
    }
    builder.appendLoftedTube(14, 14, (t) => {
      const flare = smoothstepNum(0.60, 1.0, t) * 2.05;
      const ankleCuff = Math.exp(-Math.pow((t - 0.72) / 0.09, 2.0)) * 0.45;
      return {
        x: 0,
        y: -t * rawLowerLen,
        z: 0,
        rx: 4.9 - 0.58 * t + flare + ankleCuff,
        rz: 4.7 - 0.48 * t + flare * 1.10 + ankleCuff,
        zone: 0.22,
        bio: 0.0,
        ao: clampNum(0.54 + 0.28 * (1.0 - t) - ankleCuff * 0.20, 0.36, 0.88),
        ridgeAmp: 0.17,
        ridgeFreq: 5.0
      };
    });
    // 3 Staggered tiers of tortoise shin armor scales down anterior/outer column
    for (let tier = 0; tier < 3; tier++) {
      const py = -rawLowerLen * (0.24 + tier * 0.21);
      for (let p = 0; p < 3; p++) {
        const ang = (p - 1) * 0.68 + (tier % 2) * 0.26;
        const rad = 4.55 - tier * 0.12;
        builder.appendSculptedEllipsoid(
          Math.sin(ang) * rad,
          py,
          Math.cos(ang) * rad,
          1.45,
          1.40,
          0.55,
          5,
          6,
          (_nx, ny, _nz, x, y, z) => ({
            x,
            y,
            z,
            zone: 0.22,
            bio: 0.0,
            ao: clampNum(0.46 + 0.40 * (ny * 0.5 + 0.5), 0.34, 0.88),
            wave: 0.0
          })
        );
      }
    }
    // Solid cushioned sole pad
    builder.appendSculptedEllipsoid(0, -rawLowerLen + 0.65, 0.25, 6.2, 1.35, 6.4, 6, 10, (_nx, ny, _nz, x, y, z) => ({
      x,
      y,
      z,
      zone: 0.22,
      bio: 0.0,
      ao: clampNum(0.36 + 0.36 * (ny * 0.5 + 0.5), 0.30, 0.78),
      wave: 0.0
    }));
    // 5 broad articulated toe pads with sculpted blunt curved stone-keratin claws (+Z forward)
    for (let toe = 0; toe < 5; toe++) {
      const a = -0.92 + (toe / 4) * 1.84;
      const sinA = Math.sin(a);
      const cosA = Math.cos(a);
      // Toe knuckle pad
      builder.appendSculptedEllipsoid(
        sinA * 5.25,
        -rawLowerLen + 1.25,
        cosA * 5.45,
        1.55,
        1.30,
        1.95,
        6,
        8,
        (_nx, ny, _nz, px, py, pz) => ({
          x: px,
          y: py,
          z: pz,
          zone: 0.22,
          bio: 0.0,
          ao: clampNum(0.46 + 0.34 * (ny * 0.5 + 0.5), 0.36, 0.84),
          wave: 0.0
        })
      );
      // Blunt curved stone-keratin claw extending gently downward & forward
      builder.appendLoftedTube(5, 7, (t) => ({
        x: sinA * (6.2 + t * 2.0),
        y: -rawLowerLen + 1.18 - t * 0.72,
        z: cosA * (6.4 + t * 2.2),
        rx: 1.05 * (1.0 - t * 0.66),
        rz: 0.92 * (1.0 - t * 0.64),
        zone: 0.38,
        bio: 0.0,
        ao: clampNum(0.52 + 0.28 * (1.0 - t), 0.42, 0.86)
      }));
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
        const safePt = this.avoidWorldTreePoint(px, pz, 95.0);
        points.push(new THREE.Vector3(safePt.x, this.terrainData.sampleHeight(safePt.x, safePt.z), safePt.z));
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
        if (dPlayer < 350.0) {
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
        if (Math.hypot(wx - playerPos.x, wz - playerPos.z) < 340.0) continue;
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
      const safePt = this.avoidWorldTreePoint(px, pz, 95.0);
      points.push(new THREE.Vector3(safePt.x, this.terrainData.sampleHeight(safePt.x, safePt.z), safePt.z));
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

  private computeStrideLead(speed: number): number {
    const stanceFrac = 1.0 - TURTLE_SWING_FRAC;
    const maxSafeReach = (TURTLE_UPPER_LEN + TURTLE_LOWER_LEN) * 0.94;
    const rawLead = speed * TURTLE_STRIDE_PERIOD * stanceFrac * 0.5;
    return clampNum(rawLead, 0.0, maxSafeReach * 0.39);
  }

  private initializePoseAtDistance(dist: number): void {
    const u = clampNum(dist / this.routeLength, 0.0, 1.0);
    const uNext = clampNum((dist + 8.0) / this.routeLength, 0.0, 1.0);
    this.routeCurve.getPointAt(u, this.tmpPos);
    this.routeCurve.getPointAt(uNext, this.tmpNextPos);
    this.applyWorldTreeSteering(this.tmpPos, 95.0);
    this.applyWorldTreeSteering(this.tmpNextPos, 95.0);
    this.tmpDir.subVectors(this.tmpNextPos, this.tmpPos);
    this.currentYaw = Math.atan2(this.tmpDir.x, this.tmpDir.z);

    const ground = this.sampleGroundBodyFrame(this.tmpPos.x, this.tmpPos.z, this.currentYaw);
    this.currentBodyY = ground.bodyY;
    this.currentPitch = ground.pitch;
    this.currentRoll = ground.roll;
    this.smoothedBodyDrop = 0.0;
    this.currentSpeed = TURTLE_SPEED;

    this.root.position.set(this.tmpPos.x, this.currentBodyY, this.tmpPos.z);
    this.root.rotation.set(this.currentPitch, this.currentYaw, this.currentRoll, 'YXZ');
    this.bodyPivot.position.y = TURTLE_BELLY_CLEARANCE;
    this.updateNeckSpine();
    this.updateEyeStateUniform(this.neckUniforms, 0.0, {
      phaseOffset: 1.3,
      blinkPeriod: 7.8,
      blinkDuration: 0.48,
      upperLidRest: 0.44,
      pulseRate: 0.72
    });
    this.root.updateMatrixWorld(true);

    const initialLead = this.computeStrideLead(this.currentSpeed) * 0.65;
    for (const leg of this.legs) {
      const footXZ = this.computeTargetFootXZ(leg, initialLead);
      const fy = this.terrainData.sampleHeight(footXZ.x, footXZ.z);
      leg.plantWorld.set(footXZ.x, fy, footXZ.z);
      leg.nextWorld.copy(leg.plantWorld);
      leg.catchupStart.copy(leg.plantWorld);
      leg.catchupActive = false;
      leg.catchupT = 0;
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
    const hipForeX = 24.2 * TURTLE_SCALE;
    const hipForeZ = 21.5 * TURTLE_SCALE;
    const hipAftX = 23.6 * TURTLE_SCALE;
    const hipAftZ = -21.0 * TURTLE_SCALE;
    const hC = this.terrainData.sampleHeight(cx, cz);
    const hFL = sampleCorner(-hipForeX - TURTLE_FOOT_LATERAL_OUT, hipForeZ);
    const hFR = sampleCorner(hipForeX + TURTLE_FOOT_LATERAL_OUT, hipForeZ);
    const hBL = sampleCorner(-hipAftX - TURTLE_FOOT_LATERAL_OUT, hipAftZ);
    const hBR = sampleCorner(hipAftX + TURTLE_FOOT_LATERAL_OUT, hipAftZ);

    const pitch = clampNum(
      -Math.atan2((hFL + hFR) * 0.5 - (hBL + hBR) * 0.5, 42.5 * TURTLE_SCALE),
      -0.28,
      0.28
    );
    const roll = clampNum(
      Math.atan2((hFR + hBR) * 0.5 - (hFL + hBL) * 0.5, 48.0 * TURTLE_SCALE + TURTLE_FOOT_LATERAL_OUT * 2.0),
      -0.24,
      0.24
    );

    const cosP = Math.cos(pitch);
    const sinP = Math.sin(pitch);
    const cosR = Math.cos(roll);
    const sinR = Math.sin(roll);
    const hipY = TURTLE_BELLY_CLEARANCE - 0.4 * TURTLE_SCALE;
    const maxVertBudget = (TURTLE_UPPER_LEN + TURTLE_LOWER_LEN) * 0.85;
    const cornerMaxBodyY = (lx: number, lz: number, h: number): number => {
      const hipOffset = (lx * sinR + hipY * cosR) * cosP - lz * sinP;
      return h + maxVertBudget - hipOffset;
    };

    const maxBodyY = Math.min(
      cornerMaxBodyY(-hipForeX, hipForeZ, hFL),
      cornerMaxBodyY(hipForeX, hipForeZ, hFR),
      cornerMaxBodyY(-hipAftX, hipAftZ, hBL),
      cornerMaxBodyY(hipAftX, hipAftZ, hBR)
    );

    const avgBodyY = 0.34 * hC + 0.165 * (hFL + hFR + hBL + hBR);
    const minBellySafeY = hC - TURTLE_BELLY_CLEARANCE * 0.20;
    const bodyY = Math.max(minBellySafeY, Math.min(avgBodyY, maxBodyY));
    return { bodyY, maxBodyY, pitch, roll };
  }

  private computeTargetFootXZ(
    leg: TurtleLeg,
    forwardLead: number
  ): { x: number; z: number } {
    const cosY = Math.cos(this.currentYaw);
    const sinY = Math.sin(this.currentYaw);
    const lx = leg.hipLocal.x + leg.sideSign * TURTLE_FOOT_LATERAL_OUT;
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

      // Progressive multi-vertebra gaze curve sweeping smoothly from cervical base to full 1.0 cranial alignment
      const gazeCurveWeight = smoothstepNum(0.0, 0.92, t);
      const nodeYaw = clampNum(
        idleScanYaw + strideSwayYaw + gazeYaw * gazeCurveWeight,
        -2.05,
        2.05
      );
      const nodeElev = clampNum(
        baseElev + breathElev + strideNod + gazePitch * gazeCurveWeight,
        -0.68,
        0.68
      );
      const nodeRoll = -nodeYaw * 0.16 * t;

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
    elapsedTime: number,
    _playerPos: THREE.Vector3
  ): void {
    this.strideClock += dt;
    this.bodyUniforms.uAnimPhase.value = this.strideClock;
    this.neckUniforms.uAnimPhase.value = this.strideClock;
    this.floraUniforms.uAnimPhase.value = this.strideClock;
    this.updateEyeStateUniform(this.neckUniforms, elapsedTime, {
      phaseOffset: 1.3,
      blinkPeriod: 7.8,
      blinkDuration: 0.48,
      upperLidRest: 0.44,
      pulseRate: 0.72
    });

    const speedFactor = this.state === 'gazing' ? 0.30 : 1.0;
    const targetSpeed = TURTLE_SPEED * speedFactor;
    this.currentSpeed += (targetSpeed - this.currentSpeed) * (1.0 - Math.exp(-dt * 2.4));
    this.routeDistance += this.currentSpeed * dt;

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
    this.applyWorldTreeSteering(this.tmpPos, 95.0);
    this.applyWorldTreeSteering(this.tmpNextPos, 95.0);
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
    const smoothPos = 1.0 - Math.exp(-dt * 2.1);
    this.currentBodyY += (ground.bodyY - this.currentBodyY) * smoothPos;
    this.currentPitch += (ground.pitch - this.currentPitch) * smoothPos;
    this.currentRoll += (ground.roll - this.currentRoll) * smoothPos;

    this.root.position.set(this.tmpPos.x, this.currentBodyY, this.tmpPos.z);
    this.root.rotation.set(this.currentPitch, this.currentYaw, this.currentRoll, 'YXZ');

    // Monumental slow breathing & weighty gait sway (smoothedBodyDrop applied continuously inside solveAllLegsIK)
    const breathPhase = this.strideClock * 0.58;
    const breathLift = Math.sin(breathPhase) * 0.34 * TURTLE_SCALE;
    this.bodyPivot.position.y = TURTLE_BELLY_CLEARANCE + breathLift - this.smoothedBodyDrop;
    this.bodyPivot.rotation.z =
      Math.sin(this.strideClock * ((Math.PI * 2.0) / TURTLE_STRIDE_PERIOD)) * 0.020;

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
    const swingFrac = TURTLE_SWING_FRAC;
    const cycleProgress = this.strideClock / TURTLE_STRIDE_PERIOD;
    const totalReach = TURTLE_UPPER_LEN + TURTLE_LOWER_LEN;
    const maxSafeReach = totalReach * 0.94;
    const strideLead = this.computeStrideLead(this.currentSpeed);
    const swingLiftHeight = TURTLE_LOWER_LEN * 0.32;
    const catchupDuration = 1.85;
    const cosY = Math.cos(this.currentYaw);
    const sinY = Math.sin(this.currentYaw);

    let targetDrop = 0.0;
    for (const leg of this.legs) {
      const phase = (cycleProgress + leg.phaseOffset) % 1.0;
      const isSwing = phase < swingFrac;

      if (isSwing && !leg.wasSwinging) {
        leg.catchupActive = false;
        leg.catchupT = 0;
        const targetXZ = this.computeTargetFootXZ(leg, strideLead);
        const ty = this.terrainData.sampleHeight(targetXZ.x, targetXZ.z);
        leg.nextWorld.set(targetXZ.x, ty, targetXZ.z);
      } else if (!isSwing && leg.wasSwinging) {
        leg.plantWorld.copy(leg.nextWorld);
      }
      leg.wasSwinging = isSwing;

      if (!leg.initialized || dt === 0) {
        leg.initialized = true;
      }

      // Smooth automatic step-catchup if a stance foot falls behind or drifts toward underbelly
      if (!isSwing && dt > 0) {
        if (leg.catchupActive) {
          leg.catchupT = Math.min(1.0, leg.catchupT + dt / catchupDuration);
          if (leg.catchupT >= 1.0) {
            leg.plantWorld.copy(leg.nextWorld);
            leg.catchupActive = false;
          }
        } else {
          leg.hipPivot.getWorldPosition(this.tmpHipWorld);
          const dx = leg.plantWorld.x - this.tmpHipWorld.x;
          const dz = leg.plantWorld.z - this.tmpHipWorld.z;
          const horizDist = Math.hypot(dx, dz);
          const fullDist = this.tmpHipWorld.distanceTo(leg.plantWorld);
          if (horizDist > maxSafeReach * 0.68 || fullDist > maxSafeReach * 0.97) {
            const targetXZ = this.computeTargetFootXZ(leg, strideLead);
            const ty = this.terrainData.sampleHeight(targetXZ.x, targetXZ.z);
            leg.catchupStart.copy(leg.plantWorld);
            leg.nextWorld.set(targetXZ.x, ty, targetXZ.z);
            leg.catchupActive = true;
            leg.catchupT = 0.0;
          }
        }
      }

      if (!isSwing && !leg.catchupActive) {
        leg.hipPivot.getWorldPosition(this.tmpHipWorld);
        const dx = leg.plantWorld.x - this.tmpHipWorld.x;
        const dz = leg.plantWorld.z - this.tmpHipWorld.z;
        const horizSq = dx * dx + dz * dz;
        const dy = this.tmpHipWorld.y - leg.plantWorld.y;
        const maxDy = Math.sqrt(Math.max(4.0, maxSafeReach * maxSafeReach - horizSq));
        if (dy > maxDy) {
          targetDrop = Math.max(targetDrop, dy - maxDy);
        }
      }
    }

    // Smoothly damped continuous body-height adaptation (zero 1-frame collapse or vertical popping)
    const maxSafeDrop = TURTLE_BELLY_CLEARANCE * 0.22;
    const clampedTargetDrop = clampNum(targetDrop, 0.0, maxSafeDrop);
    if (dt === 0) {
      this.smoothedBodyDrop = clampedTargetDrop;
    } else {
      const dropAlpha = 1.0 - Math.exp(-dt * 3.0);
      this.smoothedBodyDrop += (clampedTargetDrop - this.smoothedBodyDrop) * dropAlpha;
    }

    const breathLift = Math.sin(this.strideClock * 0.58) * 0.34 * TURTLE_SCALE;
    this.bodyPivot.position.y = TURTLE_BELLY_CLEARANCE + breathLift - this.smoothedBodyDrop;
    this.root.updateMatrixWorld(true);
    this.bodyPivot.getWorldQuaternion(this.tmpBodyWorldQuat);

    for (const leg of this.legs) {
      const phase = (cycleProgress + leg.phaseOffset) % 1.0;
      const isSwing = phase < swingFrac;

      if (isSwing) {
        const s = smoothstepNum(0.0, 1.0, phase / swingFrac);
        const arc = Math.sin(s * Math.PI);
        const lift = Math.pow(arc, 1.15) * swingLiftHeight;
        const outwardClear = arc * 1.8 * TURTLE_SCALE * leg.sideSign;
        this.tmpFootWorld.lerpVectors(leg.plantWorld, leg.nextWorld, s);
        this.tmpFootWorld.x += outwardClear * cosY;
        this.tmpFootWorld.z -= outwardClear * sinY;
        this.tmpFootWorld.y += lift;
      } else if (leg.catchupActive) {
        const s = smoothstepNum(0.0, 1.0, leg.catchupT);
        const arc = Math.sin(s * Math.PI);
        const lift = Math.pow(arc, 1.15) * swingLiftHeight * 0.78;
        const outwardClear = arc * 1.4 * TURTLE_SCALE * leg.sideSign;
        this.tmpFootWorld.lerpVectors(leg.catchupStart, leg.nextWorld, s);
        this.tmpFootWorld.x += outwardClear * cosY;
        this.tmpFootWorld.z -= outwardClear * sinY;
        this.tmpFootWorld.y += lift;
      } else {
        this.tmpFootWorld.copy(leg.plantWorld);
      }

      leg.hipPivot.getWorldPosition(this.tmpHipWorld);
      // Bend cleanly outward & slightly forward/aft AWAY from carapace rim (never upward into shell)
      this.tmpBendDir
        .set(leg.sideSign * 0.88, -0.04, leg.foreSign * 0.46)
        .applyQuaternion(this.tmpBodyWorldQuat)
        .normalize();

      solveTwoBoneIK(
        this.tmpHipWorld,
        this.tmpFootWorld,
        TURTLE_UPPER_LEN,
        TURTLE_LOWER_LEN,
        this.tmpBendDir,
        this.tmpKneeWorld
      );

      // Twist-free orthonormal upper-leg orientation in bodyPivot local space
      this.tmpParentInvQuat.copy(this.tmpBodyWorldQuat).invert();
      this.tmpTargetDir
        .subVectors(this.tmpKneeWorld, this.tmpHipWorld)
        .normalize()
        .applyQuaternion(this.tmpParentInvQuat);
      this.tmpForwardHint
        .set(leg.sideSign * 0.65, 0.0, leg.foreSign * 0.76)
        .normalize();
      alignBoneDownOrthonormal(this.tmpTargetDir, this.tmpForwardHint, this.tmpRotQuat);
      leg.hipPivot.quaternion.copy(this.tmpRotQuat);
      leg.hipPivot.updateMatrixWorld(true);

      // Twist-free orthonormal lower-leg & 4-toed footpad orientation (toes always face forward-outward)
      leg.hipPivot.getWorldQuaternion(this.tmpParentInvQuat).invert();
      this.tmpLocalKnee.copy(this.tmpKneeWorld);
      this.tmpLocalFoot.copy(this.tmpFootWorld);
      this.tmpTargetDir
        .subVectors(this.tmpLocalFoot, this.tmpLocalKnee)
        .normalize()
        .applyQuaternion(this.tmpParentInvQuat);
      this.tmpForwardHint
        .set(leg.sideSign * 0.24, 0.0, 1.0)
        .applyQuaternion(this.tmpBodyWorldQuat)
        .applyQuaternion(this.tmpParentInvQuat)
        .normalize();
      alignBoneDownOrthonormal(this.tmpTargetDir, this.tmpForwardHint, this.tmpRotQuat);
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
    this.tmpBodyWorld.y += 12.5 * TURTLE_SCALE;
    this.getHeadPosition(this.tmpHeadWorld);
    return out.lerpVectors(this.tmpBodyWorld, this.tmpHeadWorld, 0.42);
  }

  public override getWorldCullingSphere(out = this.cullingSphere): THREE.Sphere {
    this.bodyPivot.getWorldPosition(this.tmpBodyWorld);
    this.tmpBodyWorld.y += 45.0;
    this.getHeadPosition(this.tmpHeadWorld);
    out.center.lerpVectors(this.tmpBodyWorld, this.tmpHeadWorld, 0.35);
    const headReach = out.center.distanceTo(this.tmpHeadWorld) + 65.0;
    const bodyReach = out.center.distanceTo(this.tmpBodyWorld) + 175.0;
    out.radius = Math.max(255.0, headReach, bodyReach);
    return out;
  }
}
