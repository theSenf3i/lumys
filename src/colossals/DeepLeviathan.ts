import * as THREE from 'three';
import { WATER_LEVEL } from '../core/WorldConstants';
import {
  ColossalBase,
  ColossalMeshBuilder,
  clampNum,
  createColossalMaterial,
  lerpAngleRad,
  smoothstepNum,
  wrapAngleRad,
  type ColossalSpawnContext,
  type ColossalUniforms
} from './ColossalBase';

interface RippleEmitter {
  readonly anchor: THREE.Object3D;
  readonly strength: number;
  cooldown: number;
}

const LEVIATHAN_SCALE = 2.96;
const LEVIATHAN_CRUISE_SPEED = 6.2;
const LEVIATHAN_ARC_PERIOD = 22.0;
const LEVIATHAN_REST_Z: readonly number[] = [
  7.5, 0.5, -6.0, -12.5, -19.0, -25.5, -31.8, -37.5
];
const MAX_SEG_BEND_RAD = 0.40;

function evalLeviathanBodyProfile(z: number): { rx: number; ry: number; yOffset: number } {
  // Continuous sculpted ancient cetacean/mosasaur profile from noble snout (+13.6m) to peduncle (-38.0m)
  const u = clampNum((13.6 - z) / 51.6, 0.0, 1.0);
  let rx: number;
  let ry: number;
  let yOffset = 0.0;

  if (u < 0.16) {
    // Broad regal rostrum & overhanging brow cranium
    const k = u / 0.16;
    rx = 0.34 + 2.86 * Math.pow(Math.sin(k * Math.PI * 0.5), 0.78);
    ry = 0.32 + 2.68 * Math.pow(Math.sin(k * Math.PI * 0.5), 0.84);
    yOffset = 0.28 * Math.sin(k * Math.PI);
  } else if (u < 0.38) {
    // Deep monumental shoulder & ribcage chest peaking ~3.75m wide, 3.65m tall
    const k = (u - 0.16) / 0.22;
    rx = 3.20 + 0.58 * Math.sin(k * Math.PI * 0.55);
    ry = 3.00 + 0.68 * Math.sin(k * Math.PI * 0.52);
    yOffset = 0.22 * (1.0 - k);
  } else {
    // Powerful muscular caudal body tapering gracefully to peduncle keel
    const k = (u - 0.38) / 0.62;
    rx = 3.78 * Math.pow(1.0 - k * 0.84, 1.18);
    ry = 3.68 * Math.pow(1.0 - k * 0.80, 1.12);
    yOffset = -0.18 * k;
  }

  return {
    rx: Math.max(0.16, rx),
    ry: Math.max(0.16, ry),
    yOffset
  };
}

export class DeepLeviathan extends ColossalBase {
  private readonly uniforms: ColossalUniforms;
  private readonly eyeUniforms: ColossalUniforms;
  private readonly finUniforms: ColossalUniforms;
  private readonly spineNodes: THREE.Group[] = [];
  private readonly leftPecPivot: THREE.Group;
  private readonly rightPecPivot: THREE.Group;
  private readonly leftPelvicPivot: THREE.Group;
  private readonly rightPelvicPivot: THREE.Group;
  private readonly flukePivot: THREE.Group;

  private readonly emitters: RippleEmitter[] = [];
  private readonly trackPoints: THREE.Object3D[] = [];

  private theta = 0;
  private readonly angularDir: number;
  private swimPhase = 0;
  private arcPhase = 0;
  private enterTimer = 0;
  private departTimer = 0;
  private currentYaw = 0;
  private currentPitch = 0;
  private currentBodyY = 0;
  private currentBank = 0;
  private surfaceActivity = 0;

  private readonly tmpWorld = new THREE.Vector3();
  private readonly tmpAhead = new THREE.Vector3();
  private readonly tmpHeadWorld = new THREE.Vector3();
  private readonly tmpDirA = new THREE.Vector3();
  private readonly tmpDirB = new THREE.Vector3();
  private readonly tmpFwd = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3();
  private readonly tmpMat4 = new THREE.Matrix4();
  private readonly tmpInvRootQuat = new THREE.Quaternion();
  private readonly tmpGazeEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly tmpGazeQuat = new THREE.Quaternion();

  private readonly targetNodeWorld: THREE.Vector3[] = [];
  private readonly solvedNodeWorld: THREE.Vector3[] = [];
  private readonly solvedNodeWorldQuat: THREE.Quaternion[] = [];

  constructor(context: ColossalSpawnContext) {
    super(context, 'deep_leviathan', 90.0);
    this.canGaze = false;
    this.canGazeUnderwater = true;
    this.underwaterGazeRange = 220.0;
    this.maxGazeYaw = 0.85;
    this.maxGazePitch = 0.48;
    this.setRoamingDuration(
      context.debugMode ? 160.0 : this.rng.range(45.0, 65.0)
    );
    this.angularDir = this.rng.chance(0.5) ? 1.0 : -1.0;
    this.root.scale.setScalar(LEVIATHAN_SCALE);

    for (let i = 0; i < 8; i++) {
      this.targetNodeWorld.push(new THREE.Vector3());
      this.solvedNodeWorld.push(new THREE.Vector3());
      this.solvedNodeWorldQuat.push(new THREE.Quaternion());
    }

    const opaqueBundle = createColossalMaterial(context.shared, {
      speciesIndex: 3.0,
      glowHueMix: 0.16,
      side: THREE.FrontSide,
      transparent: false,
      depthWrite: true
    });
    const bodyMaterial = this.trackMaterial(opaqueBundle.material);
    this.uniforms = opaqueBundle.uniforms;
    this.uniforms.uUseSpineSkin.value = 1.0;

    const rigidBundle = createColossalMaterial(context.shared, {
      speciesIndex: 3.0,
      glowHueMix: 0.16,
      side: THREE.FrontSide,
      transparent: false,
      depthWrite: true
    });
    const eyeMaterial = this.trackMaterial(rigidBundle.material);
    this.eyeUniforms = rigidBundle.uniforms;

    const finBundle = createColossalMaterial(context.shared, {
      speciesIndex: 3.0,
      glowHueMix: 0.12,
      side: THREE.DoubleSide,
      transparent: false,
      depthWrite: true
    });
    const finMaterial = this.trackMaterial(finBundle.material);
    this.finUniforms = finBundle.uniforms;

    // Continuous GPU-skinned sculpted body + layered dorsal armor + swept translucent sails directly under root
    const bodyMesh = new THREE.Mesh(
      this.trackGeometry(this.buildContinuousBodyGeometry()),
      bodyMaterial
    );
    bodyMesh.frustumCulled = false;
    this.root.add(bodyMesh);

    // 8 world-curve kinematic spine nodes placed directly under root for exact skinned alignment
    for (let i = 0; i < 8; i++) {
      const node = new THREE.Group();
      node.name = `thaumas-spine-${i}`;
      node.position.set(0, 0, LEVIATHAN_REST_Z[i]);
      this.root.add(node);
      this.spineNodes.push(node);
    }

    // Sculpted ancient oceanic face of awe: wide luminous sapphire-gold eyes, brow crests, cheek ridges & crown plates
    const headFeaturesMesh = new THREE.Mesh(
      this.trackGeometry(this.buildHeadFeaturesGeometry()),
      eyeMaterial
    );
    headFeaturesMesh.frustumCulled = false;
    this.spineNodes[0].add(headFeaturesMesh);

    const barbelsMesh = new THREE.Mesh(
      this.trackGeometry(this.buildSensoryBarbelsGeometry()),
      finMaterial
    );
    barbelsMesh.frustumCulled = false;
    this.spineNodes[0].add(barbelsMesh);

    // Ornate broad ribbed wing-like pectoral fins (12.2m span) mounted on spineNodes[1] (chest)
    this.leftPecPivot = new THREE.Group();
    this.leftPecPivot.position.set(-3.15, -0.85, -0.4);
    this.spineNodes[1].add(this.leftPecPivot);

    const leftPecMesh = new THREE.Mesh(
      this.trackGeometry(this.buildWingFinGeometry(-1, 12.2, 5.4)),
      finMaterial
    );
    leftPecMesh.frustumCulled = false;
    this.leftPecPivot.add(leftPecMesh);

    this.rightPecPivot = new THREE.Group();
    this.rightPecPivot.position.set(3.15, -0.85, -0.4);
    this.spineNodes[1].add(this.rightPecPivot);

    const rightPecMesh = new THREE.Mesh(
      this.trackGeometry(this.buildWingFinGeometry(1, 12.2, 5.4)),
      finMaterial
    );
    rightPecMesh.frustumCulled = false;
    this.rightPecPivot.add(rightPecMesh);

    // Sculpted ribbed pelvic fins (5.4m span) mounted on spineNodes[4]
    this.leftPelvicPivot = new THREE.Group();
    this.leftPelvicPivot.position.set(-2.05, -0.70, 0.0);
    this.spineNodes[4].add(this.leftPelvicPivot);

    const lPelv = new THREE.Mesh(
      this.trackGeometry(this.buildWingFinGeometry(-1, 5.4, 3.0)),
      finMaterial
    );
    lPelv.frustumCulled = false;
    this.leftPelvicPivot.add(lPelv);

    this.rightPelvicPivot = new THREE.Group();
    this.rightPelvicPivot.position.set(2.05, -0.70, 0.0);
    this.spineNodes[4].add(this.rightPelvicPivot);

    const rPelv = new THREE.Mesh(
      this.trackGeometry(this.buildWingFinGeometry(1, 5.4, 3.0)),
      finMaterial
    );
    rPelv.frustumCulled = false;
    this.rightPelvicPivot.add(rPelv);

    // Grand flowing crescent caudal fluke (16.4m span) mounted on dedicated whip pivot under spineNodes[7]
    this.flukePivot = new THREE.Group();
    this.spineNodes[7].add(this.flukePivot);

    const flukeMesh = new THREE.Mesh(
      this.trackGeometry(this.buildCaudalFlukeGeometry()),
      finMaterial
    );
    flukeMesh.frustumCulled = false;
    this.flukePivot.add(flukeMesh);

    // 5 Ripple emitters + world-height tracking points
    const headMarker = new THREE.Object3D();
    headMarker.position.set(0, 0.8, 3.2);
    this.spineNodes[0].add(headMarker);

    const dorsalMarker = new THREE.Object3D();
    dorsalMarker.position.set(0, 4.4, 0.0);
    this.spineNodes[2].add(dorsalMarker);

    const leftTipMarker = new THREE.Object3D();
    leftTipMarker.position.set(-11.2, 0, -2.0);
    this.leftPecPivot.add(leftTipMarker);

    const rightTipMarker = new THREE.Object3D();
    rightTipMarker.position.set(11.2, 0, -2.0);
    this.rightPecPivot.add(rightTipMarker);

    const flukeMarker = new THREE.Object3D();
    flukeMarker.position.set(0, 0, -7.2);
    this.flukePivot.add(flukeMarker);

    this.emitters.push(
      { anchor: headMarker, strength: 2.50, cooldown: 0.0 },
      { anchor: dorsalMarker, strength: 2.70, cooldown: 0.14 },
      { anchor: leftTipMarker, strength: 1.65, cooldown: 0.24 },
      { anchor: rightTipMarker, strength: 1.65, cooldown: 0.34 },
      { anchor: flukeMarker, strength: 2.45, cooldown: 0.44 }
    );

    this.trackPoints.push(
      this.spineNodes[1],
      headMarker,
      dorsalMarker,
      leftTipMarker,
      rightTipMarker,
      flukeMarker,
      this.spineNodes[2],
      this.spineNodes[4],
      this.spineNodes[6]
    );

    // Initial position inside TerrainData.deepWaterZone
    const spawn = this.terrainData.spawnPoint;
    const lake = this.terrainData.deepWaterZone;
    if (this.debugMode) {
      const toSpawnAngle = Math.atan2(spawn.z - lake.centerZ, spawn.x - lake.centerX);
      this.theta = toSpawnAngle + 1.15;
      this.state = 'roaming';
      this.arcPhase = 0.42 * Math.PI;
      const pos = this.evalLakeCurve(this.theta);
      this.currentBodyY = WATER_LEVEL - 0.80 + Math.sin(this.arcPhase) * 4.80;
      this.root.position.set(pos.x, this.currentBodyY, pos.z);
    } else {
      this.theta = this.rng.range(0, Math.PI * 2.0);
      this.state = 'entering';
      this.arcPhase = 0.0;
      const pos = this.evalLakeCurve(this.theta);
      // Must spawn strictly below WATER_LEVEL (<= -boundingRadius - 2.0)
      this.currentBodyY = WATER_LEVEL - this.boundingRadius - 2.0;
      this.root.position.set(pos.x, this.currentBodyY, pos.z);
    }

    const ahead = this.evalLakeCurve(this.theta + this.angularDir * 0.12);
    this.currentYaw = Math.atan2(ahead.x - this.root.position.x, ahead.z - this.root.position.z);
    this.currentPitch = this.state === 'entering' ? -0.26 : 0.0;
    this.root.rotation.set(0, this.currentYaw, 0, 'YXZ');
    this.updateCurvedSwimSpine(0);
    this.updateEyeStateUniform(this.eyeUniforms, 0.0, {
      phaseOffset: 2.7,
      blinkPeriod: 8.6,
      blinkDuration: 0.46,
      upperLidRest: 0.22,
      pulseRate: 0.78
    });
    this.updateEyeStateUniform(this.uniforms, 0.0, {
      phaseOffset: 2.7,
      blinkPeriod: 8.6,
      blinkDuration: 0.46,
      upperLidRest: 0.22,
      pulseRate: 0.78
    });
    this.root.updateMatrixWorld(true);
  }

  private buildHeadFeaturesGeometry(): THREE.BufferGeometry {
    const builder = new ColossalMeshBuilder();
    // 1. Wide contemplative ancient oceanic eyes (local to spineNodes[0] at restZ = 7.5)
    for (const side of [-1, 1]) {
      builder.appendExpressiveEye({
        cx: side * 2.38,
        cy: 0.62,
        cz: 1.88,
        gazeDirX: side * 0.80,
        gazeDirY: 0.04,
        gazeDirZ: 0.60,
        radiusX: 0.86,
        radiusY: 0.72,
        depth: 0.44,
        lidZone: 1.0,
        upperLidCover: 0.22,
        lowerLidCover: 0.16,
        browTilt: side * 0.08,
        lidThickness: 0.16,
        socketRimScale: 1.32,
        bioMask: 0.96
      });

      // 2. Arched supraorbital mineral brow crests framing quiet cosmic wonder
      builder.appendLoftedTube(12, 8, (t) => {
        const arc = Math.sin(t * Math.PI);
        return {
          x: side * (1.15 * (1.0 - t) + 2.95 * t + arc * 0.52),
          y: 1.55 * (1.0 - t) + 1.15 * t + arc * 0.42,
          z: 3.85 * (1.0 - t) - 1.35 * t,
          rx: 0.44 * (0.45 + 0.55 * arc),
          rz: 0.36 * (0.45 + 0.55 * arc),
          zone: 1.0,
          bio: 0.36 * arc,
          ao: clampNum(0.56 + 0.34 * arc, 0.44, 0.94),
          wave: 0.0
        };
      });

      // 3. Graceful swept zygomatic cheek ridges beneath the orbital sockets
      builder.appendLoftedTube(10, 7, (t) => {
        const arc = Math.sin(t * Math.PI);
        return {
          x: side * (1.95 * (1.0 - t) + 3.05 * t + arc * 0.24),
          y: -0.32 * (1.0 - t) - 0.52 * t + arc * 0.14,
          z: 3.60 * (1.0 - t) - 1.65 * t,
          rx: 0.34 * (0.42 + 0.58 * arc),
          rz: 0.28 * (0.42 + 0.58 * arc),
          zone: 1.0,
          bio: 0.22 * arc,
          ao: clampNum(0.48 + 0.32 * arc, 0.38, 0.88),
          wave: 0.0
        };
      });
    }

    // 4. Layered dorsal cranial armor crown plates
    const crownSpecs: Array<[number, number, number, number, number]> = [
      [3.3, 1.85, 0.72, 0.38, 0.85],
      [2.0, 2.25, 1.08, 0.48, 1.05],
      [0.7, 2.52, 1.24, 0.52, 1.15],
      [-0.6, 2.72, 1.32, 0.54, 1.20]
    ];
    for (const [cz, cy, rx, ry, rz] of crownSpecs) {
      builder.appendSculptedEllipsoid(0, cy, cz, rx, ry, rz, 6, 8, (nx, ny, _nz, px, py, pz) => ({
        x: px,
        y: py + (ny > 0.3 ? Math.exp(-nx * nx * 6.0) * 0.16 : 0.0),
        z: pz - Math.max(0.0, ny) * 0.32,
        zone: 1.0,
        bio: ny > 0.35 ? 0.30 : 0.0,
        ao: clampNum(0.52 + 0.38 * (ny * 0.5 + 0.5), 0.40, 0.94),
        wave: 0.0
      }));
    }

    return builder.toBufferGeometry();
  }

  private buildSensoryBarbelsGeometry(): THREE.BufferGeometry {
    const builder = new ColossalMeshBuilder();
    // 3 pairs of graceful flowing sensory barbels / whisker ribbons trailing from snout, mid-jaw & chin
    const specs: Array<{
      x0: number;
      y0: number;
      z0: number;
      len: number;
      r0: number;
      outX: number;
      dropY: number;
    }> = [
      { x0: -1.65, y0: -0.35, z0: 3.9, len: 12.2, r0: 0.35, outX: -3.5, dropY: -1.4 },
      { x0: 1.65, y0: -0.35, z0: 3.9, len: 12.2, r0: 0.35, outX: 3.5, dropY: -1.4 },
      { x0: -2.15, y0: -0.82, z0: 2.2, len: 9.4, r0: 0.27, outX: -2.9, dropY: -1.9 },
      { x0: 2.15, y0: -0.82, z0: 2.2, len: 9.4, r0: 0.27, outX: 2.9, dropY: -1.9 },
      { x0: -1.10, y0: -1.32, z0: 2.8, len: 6.8, r0: 0.20, outX: -1.8, dropY: -2.1 },
      { x0: 1.10, y0: -1.32, z0: 2.8, len: 6.8, r0: 0.20, outX: 1.8, dropY: -2.1 }
    ];

    for (const b of specs) {
      const rings = 16;
      const radSegs = 6;
      const baseV = builder.positions.length / 3;
      const stride = radSegs + 1;

      for (let r = 0; r <= rings; r++) {
        const t = r / rings;
        const cx = b.x0 + b.outX * Math.pow(t, 0.85);
        const cy = b.y0 + b.dropY * Math.sin(t * Math.PI * 0.72) - 0.55 * t;
        const cz = b.z0 - t * b.len;
        const rad = Math.max(0.04, b.r0 * (1.0 - t * 0.86));
        const bio = clampNum(0.35 + 0.65 * t, 0.0, 1.0);

        for (let s = 0; s <= radSegs; s++) {
          const ang = (s / radSegs) * Math.PI * 2.0;
          const vx = cx + Math.cos(ang) * rad;
          const vy = cy + Math.sin(ang) * rad * 0.65;
          // uv.y = 2.0 + t triggers flowing barbel wave in colossal.vert.glsl
          builder.addVertex(vx, vy, cz, s / radSegs, 2.0 + t, 2.0, bio, 0.86, t);
        }
      }

      for (let r = 0; r < rings; r++) {
        for (let s = 0; s < radSegs; s++) {
          const i0 = baseV + r * stride + s;
          const i1 = i0 + 1;
          const i2 = i0 + stride;
          const i3 = i2 + 1;
          builder.addTriangle(i0, i2, i1);
          builder.addTriangle(i1, i2, i3);
        }
      }
    }

    return builder.toBufferGeometry();
  }

  private buildContinuousBodyGeometry(): THREE.BufferGeometry {
    const builder = new ColossalMeshBuilder();

    // 1. Sculpted monumental cetacean/mosasaur body from regal snout (+13.6m) to peduncle (-38.0m)
    // Includes sculpted brow shields, cranial crown crest, contoured lower jaw, flank ridges & dorsal armor plates
    const rings = 72;
    const radSegs = 26;
    const baseVert = builder.positions.length / 3;
    const stride = radSegs + 1;

    for (let r = 0; r <= rings; r++) {
      const t = r / rings;
      const z = 13.6 - t * 51.6;
      const prof = evalLeviathanBodyProfile(z);
      const headT = clampNum((z - 4.2) / 9.4, 0.0, 1.0); // 1 at snout tip, 0 at neck/chest
      const backArmorEnv = smoothstepNum(0.08, 0.22, t) * (1.0 - smoothstepNum(0.84, 0.98, t));

      // Overlapping dorsal dermal plate cadence (14 sculpted mineral armor plates along spine)
      const platePhase = t * 14.0;
      const plateFrac = platePhase - Math.floor(platePhase);
      const plateStep = smoothstepNum(0.08, 0.35, plateFrac) * (1.0 - smoothstepNum(0.80, 0.98, plateFrac));
      const plateCrease = 1.0 - plateStep;

      const bioEnv = smoothstepNum(0.06, 0.20, t) * (1.0 - smoothstepNum(0.86, 0.99, t));

      for (let s = 0; s <= radSegs; s++) {
        const u = s / radSegs;
        const theta = u * Math.PI * 2.0;
        const nx = Math.sin(theta);
        const ny = Math.cos(theta);
        const absNx = Math.abs(nx);

        // Regal overhanging supraorbital brow shields & recessed eye sockets
        const browShield =
          headT > 0.24 && headT < 0.72 && ny > 0.14
            ? 0.92 *
              Math.exp(-Math.pow((headT - 0.50) / 0.16, 2.0)) *
              smoothstepNum(0.28, 0.76, absNx) *
              smoothstepNum(0.14, 0.52, ny)
            : 0.0;

        const eyeHollow =
          headT > 0.34 && headT < 0.66 && absNx > 0.62 && ny > -0.15 && ny < 0.34
            ? 0.54 *
              Math.exp(-Math.pow((headT - 0.52) / 0.10, 2.0)) *
              Math.exp(-Math.pow((ny - 0.14) / 0.16, 2.0))
            : 0.0;

        // Stepped cranial mineral crest plates along top of head
        const crownCrest =
          headT > 0.04 && headT < 0.86 && ny > 0.42
            ? (0.58 + 0.32 * Math.sin(headT * Math.PI * 3.0)) *
              smoothstepNum(0.42, 0.92, ny) *
              Math.sin(headT * Math.PI)
            : 0.0;

        // Contoured serene lower jaw line (closed noble whale jaw, zero teeth/horror)
        const jawMask = smoothstepNum(0.22, 0.88, headT);
        const jawGroove =
          jawMask * Math.exp(-Math.pow((ny + 0.22) / 0.11, 2.0)) * smoothstepNum(0.25, 0.75, absNx);
        const lowerJawInset = 1.0 - jawMask * smoothstepNum(-0.20, -0.45, ny) * 0.10;

        // Layered overlapping mineral dorsal armor plates along spine
        const dorsalPlateMask = smoothstepNum(0.26, 0.74, ny) * backArmorEnv;
        const dorsalPlateLift = dorsalPlateMask * plateStep * 0.58 * (1.0 - t * 0.42);
        const dorsalPlateWidth = dorsalPlateMask * plateStep * 0.28 * (1.0 - t * 0.45);

        // Muscular hydrodynamic lateral keel & ventral throat pleats
        const lateralKeel =
          Math.exp(-Math.pow(ny / 0.24, 2.0)) *
          smoothstepNum(0.16, 0.85, t) *
          0.32 *
          (1.0 - t * 0.45);
        const throatPleat =
          ny < -0.35 && t > 0.06 && t < 0.42
            ? Math.sin(nx * 10.0) * 0.14 * Math.sin(((t - 0.06) / 0.36) * Math.PI) * smoothstepNum(-0.35, -0.82, ny)
            : 0.0;

        const vx =
          nx * (prof.rx * lowerJawInset + lateralKeel + dorsalPlateWidth - eyeHollow - jawGroove * 0.16) +
          Math.sign(nx) * browShield * 0.42;
        const vy =
          prof.yOffset +
          ny * (prof.ry + throatPleat) +
          browShield * 0.65 +
          crownCrest +
          dorsalPlateLift;

        const isArmorPlate =
          (dorsalPlateMask > 0.32 && plateStep > 0.25) ||
          (crownCrest > 0.22) ||
          (browShield > 0.26);
        const zone = isArmorPlate ? 1.0 : 0.0;

        const ao = clampNum(
          0.56 +
            0.34 * (ny * 0.5 + 0.5) -
            eyeHollow * 0.62 -
            jawGroove * 0.42 -
            dorsalPlateMask * plateCrease * 0.24,
          0.22,
          0.98
        );

        builder.addVertex(vx, vy, z, u, t, zone, bioEnv, ao, 0.0);
      }
    }

    for (let r = 0; r < rings; r++) {
      for (let s = 0; s < radSegs; s++) {
        const i0 = baseVert + r * stride + s;
        const i1 = i0 + 1;
        const i2 = i0 + stride;
        const i3 = i2 + 1;
        builder.addTriangle(i0, i1, i2);
        builder.addTriangle(i1, i3, i2);
      }
    }

    // Solid rounded rostrum nose cap (+Z) & peduncle rear cap (-Z)
    const noseCenter = builder.addVertex(0, 0.08, 13.85, 0.5, 0.0, 0.0, 0.15, 0.84, 0.0);
    for (let s = 0; s < radSegs; s++) {
      builder.addTriangle(noseCenter, baseVert + s + 1, baseVert + s);
    }
    const tailRing = baseVert + rings * stride;
    const tailCenter = builder.addVertex(0, -0.18, -38.15, 0.5, 1.0, 0.0, 0.15, 0.78, 0.0);
    for (let s = 0; s < radSegs; s++) {
      builder.addTriangle(tailCenter, tailRing + s, tailRing + s + 1);
    }

    // 2. Towering Multi-Lobed Swept Translucent Dorsal Sail-Crests with Ribbed Fin Rays (z in [+3.4 .. -35.2])
    const sailSteps = 68;
    const sailVertLevels = 4; // 0 = base anchor, 1..2 = mid sail membrane, 3 = luminous crest edge
    const sailBase = builder.positions.length / 3;
    const sailRowStride = (sailVertLevels + 1) * 2; // left (-X) and right (+X) sides for clean normals

    for (let i = 0; i <= sailSteps; i++) {
      const t = i / sailSteps;
      const z = 3.4 - t * 38.6;
      const prof = evalLeviathanBodyProfile(z);
      const yBase = prof.yOffset + prof.ry * 0.84;

      // 3 sweeping monumental dorsal sail lobes + delicate inter-lobe webbing
      const lobe1 = 4.85 * Math.exp(-Math.pow((t - 0.22) / 0.14, 2.0));
      const lobe2 = 3.45 * Math.exp(-Math.pow((t - 0.54) / 0.13, 2.0));
      const lobe3 = 2.35 * Math.exp(-Math.pow((t - 0.82) / 0.11, 2.0));
      const webBridge = 1.05 * Math.sin(t * Math.PI);
      const endsTaper = smoothstepNum(0.0, 0.08, t) * (1.0 - smoothstepNum(0.90, 1.0, t));
      const rayScallop = 0.90 + 0.10 * Math.abs(Math.sin(t * Math.PI * 16.0));
      const totalH = Math.max(0.08, (lobe1 + lobe2 + lobe3 + webBridge) * endsTaper * rayScallop);

      // Periodic structural fin-ray thickness ribs running up the translucent sail
      const rayWave = Math.pow(Math.abs(Math.sin(t * Math.PI * 16.0)), 6.0);

      for (let lv = 0; lv <= sailVertLevels; lv++) {
        const v = lv / sailVertLevels;
        const sweepBack = v * v * 2.1; // graceful hydrodynamic aft rake
        const y = yBase + v * totalH;
        const zVert = z - sweepBack;
        const halfW = (0.34 * (1.0 - v * 0.84) + rayWave * 0.14 * (1.0 - v * 0.45)) * (1.0 - t * 0.35);
        const zone = v < 0.24 ? 1.0 : rayWave > 0.72 && v < 0.78 ? 1.25 : 2.0;
        const bio = clampNum(0.18 + 0.82 * Math.pow(v, 1.15) + rayWave * 0.20, 0.0, 1.0);
        const ao = clampNum(0.62 + 0.34 * v, 0.55, 0.98);
        const wave = Math.pow(v, 1.15);

        builder.addVertex(-halfW, y, zVert, t, v, zone, bio, ao, wave);
        builder.addVertex(halfW, y, zVert, t, v, zone, bio, ao, wave);
      }
    }

    for (let i = 0; i < sailSteps; i++) {
      const r0 = sailBase + i * sailRowStride;
      const r1 = r0 + sailRowStride;
      for (let lv = 0; lv < sailVertLevels; lv++) {
        const l0 = r0 + lv * 2;
        const l1 = r1 + lv * 2;
        // Left face (-X outward)
        builder.addTriangle(l0, l0 + 2, l1);
        builder.addTriangle(l1, l0 + 2, l1 + 2);
        // Right face (+X outward)
        builder.addTriangle(l0 + 1, l1 + 1, l0 + 3);
        builder.addTriangle(l1 + 1, l1 + 3, l0 + 3);
      }
      // Close top sail ridge bevel cleanly
      const topL0 = r0 + sailVertLevels * 2;
      const topR0 = topL0 + 1;
      const topL1 = r1 + sailVertLevels * 2;
      const topR1 = topL1 + 1;
      builder.addTriangle(topL0, topR0, topL1);
      builder.addTriangle(topR0, topR1, topL1);
    }

    // 3. 14 Overlapping Sculpted Dorsal Carapace Plates along spine (wave = 0.0 -> pure 8-node spine skinning)
    for (let p = 0; p < 14; p++) {
      const pf = p / 13;
      const pz = 4.5 - pf * 36.0;
      const prof = evalLeviathanBodyProfile(pz);
      const s = 1.0 - pf * 0.42;
      builder.appendSculptedEllipsoid(
        0,
        prof.yOffset + prof.ry * 0.84,
        pz,
        1.55 * s,
        0.58 * s,
        1.75 * s,
        6,
        8,
        (nx, ny, _nz, px, py, pz2) => ({
          x: px,
          y: py + (ny > 0.35 ? Math.exp(-nx * nx * 6.0) * 0.22 * s : 0.0),
          z: pz2 - Math.max(0.0, ny) * 0.45 * s,
          zone: 1.0,
          bio: ny > 0.4 ? 0.26 : 0.0,
          ao: clampNum(0.46 + 0.46 * (ny * 0.5 + 0.5), 0.34, 0.94),
          wave: 0.0
        })
      );
    }

    // 4. 5 Pairs of Articulated Throat Gill-Slit Vents with subtle inner bioluminescence
    const gillZs = [4.6, 3.7, 2.8, 1.9, 1.0];
    for (const side of [-1, 1]) {
      for (let g = 0; g < gillZs.length; g++) {
        const gzCenter = gillZs[g];
        // Outer mineral gill arch
        builder.appendLoftedTube(7, 6, (t) => {
          const gz = gzCenter - t * 0.45;
          const prof = evalLeviathanBodyProfile(gz);
          const ang = -0.35 - t * 0.65;
          const radScale = 1.015;
          return {
            x: side * Math.cos(ang) * prof.rx * radScale,
            y: prof.yOffset + Math.sin(ang) * prof.ry * radScale,
            z: gz,
            rx: 0.16 * (0.55 + 0.45 * Math.sin(t * Math.PI)),
            rz: 0.14 * (0.55 + 0.45 * Math.sin(t * Math.PI)),
            zone: 1.0,
            bio: 0.14,
            ao: 0.38,
            wave: 0.0
          };
        });
        // Inner luminous gill slit lumen
        builder.appendLoftedTube(6, 5, (t) => {
          const gz = gzCenter - 0.12 - t * 0.36;
          const prof = evalLeviathanBodyProfile(gz);
          const ang = -0.38 - t * 0.56;
          const radScale = 0.985;
          return {
            x: side * Math.cos(ang) * prof.rx * radScale,
            y: prof.yOffset + Math.sin(ang) * prof.ry * radScale,
            z: gz,
            rx: 0.09 * Math.sin(0.15 + t * 0.70 * Math.PI),
            rz: 0.08,
            zone: 2.0,
            bio: 0.88,
            ao: 0.92,
            wave: 0.0
          };
        });
      }

      // 5. 18 Lateral-line bioluminescent sensory pearls along each flank
      for (let lp = 0; lp < 18; lp++) {
        const zPearl = 5.0 - lp * 2.15;
        const prof = evalLeviathanBodyProfile(zPearl);
        const rPearl = 0.22 * (1.0 - (lp / 18) * 0.45);
        builder.appendSculptedEllipsoid(
          side * prof.rx * 0.98,
          prof.yOffset + 0.12,
          zPearl,
          rPearl * 0.78,
          rPearl * 0.95,
          rPearl * 1.25,
          4,
          6,
          (_nx, _ny, _nz, px, py, pz2) => ({
            x: px,
            y: py,
            z: pz2,
            zone: 2.0,
            bio: 0.94,
            ao: 0.95,
            wave: 0.0
          })
        );
      }
    }

    const geom = builder.toBufferGeometry();
    geom.boundingBox = new THREE.Box3(
      new THREE.Vector3(-28.0, -24.0, -52.0),
      new THREE.Vector3(28.0, 24.0, 26.0)
    );
    geom.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, -14.0), 46.0);
    return geom;
  }

  private buildWingFinGeometry(sideSign: number, span: number, chord: number): THREE.BufferGeometry {
    const builder = new ColossalMeshBuilder();
    // Ornate broad ribbed wing-like fin with rounded leading edge, structural fin rays & scalloped trailing veil
    const spanSegs = 18;
    const chordSegs = 10;
    const baseV = builder.positions.length / 3;
    const stride = chordSegs + 1;

    for (let ix = 0; ix <= spanSegs; ix++) {
      const s = ix / spanSegs;
      const x = sideSign * s * span;
      const zLead = 0.85 * Math.sin(s * Math.PI * 0.72) - s * s * (span * 0.42);
      const scallop = 1.0 + 0.08 * Math.sin(s * Math.PI * 6.0) * smoothstepNum(0.15, 0.90, s);
      const localChord = chord * (1.0 - s * 0.64) * (0.85 + 0.25 * Math.sin(s * Math.PI * 0.85)) * scallop;
      const zTrail = zLead - localChord;
      const baseThick = 0.58 * (1.0 - s * 0.78);
      const rayRib = Math.pow(Math.abs(Math.sin(s * Math.PI * 7.0)), 4.0) * (1.0 - s * 0.35);

      for (let iz = 0; iz <= chordSegs; iz++) {
        const c = iz / chordSegs;
        const z = zLead + (zTrail - zLead) * c;
        const airfoil = Math.sin(Math.pow(c, 0.62) * Math.PI);
        const ribRelief = rayRib * 0.18 * Math.sin(c * Math.PI);
        const camber = airfoil * baseThick + ribRelief - s * s * 0.65;
        const bio = clampNum(
          smoothstepNum(0.28, 0.96, s) * smoothstepNum(0.42, 0.98, c) * 0.92 +
            rayRib * 0.28 * c,
          0.0,
          1.0
        );
        const zone = c < 0.22 && s < 0.68 ? 1.0 : c > 0.32 || s > 0.26 ? 2.0 : 0.0;
        const wave = clampNum(s * (0.45 + 0.55 * c), 0.0, 1.0);
        builder.addVertex(x, camber, z, s, c, zone, bio, 0.74 + 0.22 * s, wave);
      }
    }

    for (let ix = 0; ix < spanSegs; ix++) {
      for (let iz = 0; iz < chordSegs; iz++) {
        const i0 = baseV + ix * stride + iz;
        const i1 = i0 + 1;
        const i2 = i0 + stride;
        const i3 = i2 + 1;
        if (sideSign > 0) {
          builder.addTriangle(i0, i2, i1);
          builder.addTriangle(i1, i2, i3);
        } else {
          builder.addTriangle(i0, i1, i2);
          builder.addTriangle(i1, i3, i2);
        }
      }
    }

    // 5 Sculpted 3D structural fin rays flexing in lockstep with leviathanFinWave
    for (let rIdx = 0; rIdx < 5; rIdx++) {
      const cRay = 0.18 + rIdx * 0.155;
      const sEnd = 0.92 - rIdx * 0.04;
      builder.appendLoftedTube(10, 5, (t) => {
        const s = 0.06 + t * (sEnd - 0.06);
        const x = sideSign * s * span;
        const zLead = 0.85 * Math.sin(s * Math.PI * 0.72) - s * s * (span * 0.42);
        const scallop = 1.0 + 0.08 * Math.sin(s * Math.PI * 6.0) * smoothstepNum(0.15, 0.90, s);
        const localChord = chord * (1.0 - s * 0.64) * (0.85 + 0.25 * Math.sin(s * Math.PI * 0.85)) * scallop;
        const z = zLead - localChord * cRay;
        const airfoil = Math.sin(Math.pow(cRay, 0.62) * Math.PI);
        const camber = airfoil * 0.58 * (1.0 - s * 0.78) - s * s * 0.65;
        const rThick = Math.max(0.05, 0.20 * (1.0 - t * 0.72));
        return {
          x,
          y: camber + rThick * 0.28,
          z,
          rx: rThick * 1.15,
          rz: rThick * 0.75,
          zone: 1.65,
          bio: clampNum(0.30 + 0.62 * t, 0.0, 1.0),
          ao: 0.82,
          wave: clampNum(s * (0.45 + 0.55 * cRay), 0.0, 1.0)
        };
      });
    }

    return builder.toBufferGeometry();
  }

  private buildCaudalFlukeGeometry(): THREE.BufferGeometry {
    const builder = new ColossalMeshBuilder();
    // Ornate multi-lobed crescent caudal fluke (16.4m tip-to-tip) with swept tips, secondary inner lobes & structural rays
    const spanSegs = 28;
    const chordSegs = 12;
    const baseV = builder.positions.length / 3;
    const stride = chordSegs + 1;

    for (let ix = 0; ix <= spanSegs; ix++) {
      const signedS = (ix / spanSegs) * 2.0 - 1.0;
      const s = Math.abs(signedS);
      const x = signedS * 8.2;
      const zLead = -Math.pow(s, 1.55) * 6.4;
      const centerNotch = 1.0 - 0.36 * Math.exp(-s * s * 36.0);
      const innerLobe = 0.22 * Math.exp(-Math.pow((s - 0.36) / 0.14, 2.0));
      const trailScallop = 1.0 + 0.08 * Math.sin(s * Math.PI * 8.0) * smoothstepNum(0.18, 0.92, s);
      const localChord = 5.6 * (1.0 - s * 0.58 + innerLobe) * centerNotch * trailScallop;
      const zTrail = zLead - localChord;
      const rayRib = Math.pow(Math.abs(Math.sin(s * Math.PI * 6.0)), 4.0);

      for (let iz = 0; iz <= chordSegs; iz++) {
        const c = iz / chordSegs;
        const z = zLead + (zTrail - zLead) * c;
        const thick =
          Math.sin(Math.pow(c, 0.65) * Math.PI) * 0.44 * (1.0 - s * 0.74) +
          rayRib * 0.14 * Math.sin(c * Math.PI);
        const bio = clampNum(smoothstepNum(0.32, 0.96, c) * (0.65 + 0.35 * s) + rayRib * 0.20, 0.0, 1.0);
        const zone = c < 0.24 && s < 0.55 ? 1.0 : 2.0;
        const wave = clampNum(0.25 * c + 0.75 * s * (0.55 + 0.45 * c), 0.0, 1.0);
        builder.addVertex(x, thick, z, s, c, zone, bio, 0.80 + 0.16 * s, wave);
      }
    }

    for (let ix = 0; ix < spanSegs; ix++) {
      for (let iz = 0; iz < chordSegs; iz++) {
        const i0 = baseV + ix * stride + iz;
        const i1 = i0 + 1;
        const i2 = i0 + stride;
        const i3 = i2 + 1;
        builder.addTriangle(i0, i2, i1);
        builder.addTriangle(i1, i2, i3);
      }
    }

    // 4 Pairs of 3D structural fluke rays synced with caudal wave
    for (const side of [-1, 1]) {
      for (let rIdx = 0; rIdx < 4; rIdx++) {
        const sRay = 0.24 + rIdx * 0.20;
        builder.appendLoftedTube(8, 5, (t) => {
          const s = sRay * (0.25 + 0.75 * t);
          const x = side * s * 8.2;
          const zLead = -Math.pow(s, 1.55) * 6.4;
          const centerNotch = 1.0 - 0.36 * Math.exp(-s * s * 36.0);
          const innerLobe = 0.22 * Math.exp(-Math.pow((s - 0.36) / 0.14, 2.0));
          const localChord = 5.6 * (1.0 - s * 0.58 + innerLobe) * centerNotch;
          const c = 0.12 + t * 0.78;
          const z = zLead - localChord * c;
          const rThick = Math.max(0.05, 0.18 * (1.0 - t * 0.68));
          return {
            x,
            y: rThick * 0.65,
            z,
            rx: rThick,
            rz: rThick * 0.7,
            zone: 1.65,
            bio: clampNum(0.32 + 0.62 * t, 0.0, 1.0),
            ao: 0.84,
            wave: clampNum(0.25 * c + 0.75 * s * (0.55 + 0.45 * c), 0.0, 1.0)
          };
        });
      }
    }

    return builder.toBufferGeometry();
  }

  private evalLakeCurve(theta: number): { x: number; z: number } {
    const lake = this.terrainData.deepWaterZone;
    const rx = lake.radiusX * 0.70;
    const rz = lake.radiusZ * 0.70;
    const modX = 0.90 + 0.10 * Math.sin(theta * 2.0);
    const modZ = 0.90 + 0.10 * Math.cos(theta * 2.0);
    let x = lake.centerX + Math.cos(theta) * rx * modX;
    let z = lake.centerZ + Math.sin(theta) * rz * modZ;

    // Bank/depth guard: nudge smoothly inward toward deepWaterZone center if depth < 3.4m
    const depth = this.terrainData.sampleWaterDepth(x, z);
    if (depth < 3.4) {
      const pull = clampNum((3.4 - depth) / 3.4, 0.0, 0.75);
      x += (lake.centerX - x) * pull;
      z += (lake.centerZ - z) * pull;
    }

    return { x, z };
  }

  protected override getBodyForwardPitch(): number {
    return -this.currentPitch;
  }

  protected onBeginDeparture(): void {
    this.departTimer = 0.0;
  }

  public getSurfaceActivity(): number {
    return this.surfaceActivity;
  }

  /**
   * Drives all 8 spine nodes along the actual curved lake trajectory history + porpoising arc,
   * layered with a traveling dorsoventral whale wave + subtle lateral S-wave and natural turn banking.
   * Exact segment lengths and inter-segment bend caps prevent any joint pinching at maximum curve.
   */
  private updateCurvedSwimSpine(dt: number): void {
    const eps = 0.04;
    const pBack = this.evalLakeCurve(this.theta - eps);
    const pFwd = this.evalLakeCurve(this.theta + eps);
    const dsPerRad = Math.max(
      24.0,
      Math.hypot(pFwd.x - pBack.x, pFwd.z - pBack.z) / (2.0 * eps)
    );

    // Estimate local turn curvature for natural inward banking
    const pBefore = this.evalLakeCurve(this.theta - this.angularDir * 0.14);
    const pCenter = this.evalLakeCurve(this.theta);
    const pAfter = this.evalLakeCurve(this.theta + this.angularDir * 0.14);
    const yawIn = Math.atan2(pCenter.x - pBefore.x, pCenter.z - pBefore.z);
    const yawOut = Math.atan2(pAfter.x - pCenter.x, pAfter.z - pCenter.z);
    const turnDelta = wrapAngleRad(yawOut - yawIn);
    const targetBank = clampNum(-turnDelta * 0.85, -0.26, 0.26);
    if (dt === 0) {
      this.currentBank = targetBank;
    } else {
      this.currentBank += (targetBank - this.currentBank) * (1.0 - Math.exp(-dt * 1.8));
    }

    const arcOmega = (Math.PI * 2.0) / LEVIATHAN_ARC_PERIOD;

    // 1. Evaluate desired world-space positions along curved lake path + porpoising + traveling swim wave
    for (let i = 0; i < 8; i++) {
      const ds = (LEVIATHAN_REST_Z[i] - LEVIATHAN_REST_Z[1]) * LEVIATHAN_SCALE;
      const nodeTheta = this.theta + this.angularDir * (ds / dsPerRad);
      const curvePt = this.evalLakeCurve(nodeTheta);
      const curveAhead = this.evalLakeCurve(nodeTheta + this.angularDir * 0.06);
      const tdx = curveAhead.x - curvePt.x;
      const tdz = curveAhead.z - curvePt.z;
      const tLen = Math.max(1e-4, Math.hypot(tdx, tdz));
      const tanX = tdx / tLen;
      const tanZ = tdz / tLen;
      // Right-hand lateral normal in XZ plane
      const latX = -tanZ;
      const latZ = tanX;

      let baseY: number;
      if (this.state === 'roaming' || this.state === 'gazing') {
        const nodeArc = this.arcPhase + (ds / LEVIATHAN_CRUISE_SPEED) * arcOmega * 0.72;
        baseY = WATER_LEVEL - 0.80 + Math.sin(nodeArc) * 4.80;
        if (this.gazeWeight > 0.01 && i <= 2) {
          const eyeContactY = WATER_LEVEL - 4.50;
          baseY += (eyeContactY - baseY) * this.gazeWeight * (i === 0 ? 0.65 : i === 1 ? 0.48 : 0.24);
        }
        const depth = this.terrainData.sampleWaterDepth(curvePt.x, curvePt.z);
        const floorSafeY = WATER_LEVEL - Math.max(depth - 3.6, 1.6);
        baseY = Math.max(baseY, floorSafeY);
      } else {
        baseY = this.currentBodyY - Math.sin(this.currentPitch) * ds;
      }

      // Traveling dorsoventral (whale-like) + sinuous lateral S-wave: head ~0.14x -> mid ~0.50x -> tail 1.0x
      const tAlong = i / 7.0;
      const ampEnv = 0.14 + 0.86 * Math.pow(tAlong, 1.42);
      const wavePhase = this.swimPhase - i * 0.66;
      const dvWave = Math.sin(wavePhase) * 2.85 * ampEnv;
      const latWave = Math.sin(wavePhase * 0.70 + 0.55) * 2.65 * ampEnv;

      this.targetNodeWorld[i].set(
        curvePt.x + latX * latWave,
        baseY + dvWave,
        curvePt.z + latZ * latWave
      );
    }

    // 2. Enforce exact scaled segment lengths from chest root (node 1) outward with bend-angle guard (zero pinching)
    this.solvedNodeWorld[1].copy(this.targetNodeWorld[1]);

    // Head node 0 forward from chest node 1, curved serenely toward submerged player during underwater gaze
    const headSegLen = (LEVIATHAN_REST_Z[0] - LEVIATHAN_REST_Z[1]) * LEVIATHAN_SCALE;
    this.tmpDirA.subVectors(this.targetNodeWorld[0], this.solvedNodeWorld[1]);
    if (this.tmpDirA.lengthSq() < 1e-6) {
      this.tmpDirA.set(Math.sin(this.currentYaw), 0, Math.cos(this.currentYaw));
    } else {
      this.tmpDirA.normalize();
    }
    const gazeYaw = clampNum(this.gazeYawOffset * this.gazeWeight, -this.maxGazeYaw, this.maxGazeYaw);
    const gazePitch = clampNum(this.gazePitchOffset * this.gazeWeight, -this.maxGazePitch, this.maxGazePitch);
    if (this.gazeWeight > 0.001) {
      this.tmpGazeEuler.set(-gazePitch * 0.45, gazeYaw * 0.55, 0, 'YXZ');
      this.tmpGazeQuat.setFromEuler(this.tmpGazeEuler);
      this.tmpDirA.applyQuaternion(this.tmpGazeQuat).normalize();
    }
    this.solvedNodeWorld[0].copy(this.solvedNodeWorld[1]).addScaledVector(this.tmpDirA, headSegLen);

    // Tail chain nodes 2..7 backward from chest node 1
    this.tmpDirB.copy(this.tmpDirA).negate(); // previous backward direction
    for (let i = 2; i < 8; i++) {
      const segLen = (LEVIATHAN_REST_Z[i - 1] - LEVIATHAN_REST_Z[i]) * LEVIATHAN_SCALE;
      this.tmpDirA.subVectors(this.targetNodeWorld[i], this.solvedNodeWorld[i - 1]);
      if (this.tmpDirA.lengthSq() < 1e-6) {
        this.tmpDirA.copy(this.tmpDirB);
      } else {
        this.tmpDirA.normalize();
      }

      // Clamp inter-segment bend angle <= MAX_SEG_BEND_RAD to eliminate mesh pinching on tight curves
      const dotPrev = clampNum(this.tmpDirA.dot(this.tmpDirB), -1.0, 1.0);
      const angle = Math.acos(dotPrev);
      if (angle > MAX_SEG_BEND_RAD && angle > 1e-4) {
        const keepFrac = MAX_SEG_BEND_RAD / angle;
        this.tmpDirA.lerpVectors(this.tmpDirB, this.tmpDirA, keepFrac).normalize();
      }

      this.solvedNodeWorld[i]
        .copy(this.solvedNodeWorld[i - 1])
        .addScaledVector(this.tmpDirA, segLen);
      this.tmpDirB.copy(this.tmpDirA);
    }

    // 3. Build smooth banked orthonormal frames along the solved curve
    for (let i = 0; i < 8; i++) {
      if (i === 0) {
        this.tmpFwd.subVectors(this.solvedNodeWorld[0], this.solvedNodeWorld[1]);
      } else if (i === 7) {
        this.tmpFwd.subVectors(this.solvedNodeWorld[6], this.solvedNodeWorld[7]);
      } else {
        this.tmpFwd.subVectors(this.solvedNodeWorld[i - 1], this.solvedNodeWorld[i + 1]);
      }
      if (this.tmpFwd.lengthSq() < 1e-6) {
        this.tmpFwd.set(Math.sin(this.currentYaw), 0, Math.cos(this.currentYaw));
      } else {
        this.tmpFwd.normalize();
      }

      const bankFade = 1.0 - (i / 7.0) * 0.45;
      const bank = this.currentBank * bankFade;
      this.tmpUp.set(0, 1, 0);
      this.tmpRight.crossVectors(this.tmpUp, this.tmpFwd);
      if (this.tmpRight.lengthSq() < 1e-6) {
        this.tmpRight.set(1, 0, 0);
      } else {
        this.tmpRight.normalize();
      }
      this.tmpUp.crossVectors(this.tmpFwd, this.tmpRight).normalize();

      const cosB = Math.cos(bank);
      const sinB = Math.sin(bank);
      const rx = this.tmpRight.x * cosB + this.tmpUp.x * sinB;
      const ry = this.tmpRight.y * cosB + this.tmpUp.y * sinB;
      const rz = this.tmpRight.z * cosB + this.tmpUp.z * sinB;
      const ux = -this.tmpRight.x * sinB + this.tmpUp.x * cosB;
      const uy = -this.tmpRight.y * sinB + this.tmpUp.y * cosB;
      const uz = -this.tmpRight.z * sinB + this.tmpUp.z * cosB;
      this.tmpRight.set(rx, ry, rz).normalize();
      this.tmpUp.set(ux, uy, uz).normalize();

      this.tmpMat4.makeBasis(this.tmpRight, this.tmpUp, this.tmpFwd);
      this.solvedNodeWorldQuat[i].setFromRotationMatrix(this.tmpMat4);

      if (this.gazeWeight > 0.001 && (i === 0 || i === 1)) {
        const frameScale = i === 0 ? 0.52 : 0.22;
        this.tmpGazeEuler.set(-gazePitch * frameScale, gazeYaw * frameScale, 0, 'YXZ');
        this.tmpGazeQuat.setFromEuler(this.tmpGazeEuler);
        this.solvedNodeWorldQuat[i].premultiply(this.tmpGazeQuat);
      }
    }

    // 4. Write root-local positions (normalized by LEVIATHAN_SCALE) & quaternions into spineNodes[0..7] and GPU uniforms
    this.root.position.copy(this.solvedNodeWorld[1]);
    this.root.rotation.set(0, this.currentYaw, 0, 'YXZ');
    this.tmpInvRootQuat.copy(this.root.quaternion).invert();

    const posArr = this.uniforms.uSpinePos.value;
    const quatArr = this.uniforms.uSpineQuat.value;
    for (let i = 0; i < 8; i++) {
      const node = this.spineNodes[i];
      node.position
        .subVectors(this.solvedNodeWorld[i], this.root.position)
        .applyQuaternion(this.tmpInvRootQuat)
        .divideScalar(LEVIATHAN_SCALE);
      node.quaternion
        .copy(this.tmpInvRootQuat)
        .multiply(this.solvedNodeWorldQuat[i]);

      posArr[i].copy(node.position);
      quatArr[i].set(
        node.quaternion.x,
        node.quaternion.y,
        node.quaternion.z,
        node.quaternion.w
      );
    }
  }

  protected onUpdateSpecies(
    dt: number,
    elapsedTime: number,
    _playerPos: THREE.Vector3
  ): void {
    this.swimPhase += dt * 1.42;
    this.uniforms.uAnimPhase.value = this.swimPhase;
    this.eyeUniforms.uAnimPhase.value = this.swimPhase;
    this.finUniforms.uAnimPhase.value = this.swimPhase;
    this.updateEyeStateUniform(this.eyeUniforms, elapsedTime, {
      phaseOffset: 2.7,
      blinkPeriod: 8.6,
      blinkDuration: 0.46,
      upperLidRest: 0.22,
      pulseRate: 0.78
    });
    this.updateEyeStateUniform(this.uniforms, elapsedTime, {
      phaseOffset: 2.7,
      blinkPeriod: 8.6,
      blinkDuration: 0.46,
      upperLidRest: 0.22,
      pulseRate: 0.78
    });

    const lake = this.terrainData.deepWaterZone;
    const avgRadius = Math.max(30.0, (lake.radiusX + lake.radiusZ) * 0.5 * 0.70);
    const speedFactor = 1.0 - 0.62 * this.gazeWeight;
    const omega = (LEVIATHAN_CRUISE_SPEED * speedFactor) / avgRadius;
    this.theta += this.angularDir * omega * dt;

    const pos = this.evalLakeCurve(this.theta);
    const ahead = this.evalLakeCurve(this.theta + this.angularDir * 0.10);
    const dx = ahead.x - pos.x;
    const dz = ahead.z - pos.z;
    if (Math.hypot(dx, dz) > 1e-4) {
      const targetYaw = Math.atan2(dx, dz);
      this.currentYaw = lerpAngleRad(
        this.currentYaw,
        targetYaw,
        1.0 - Math.exp(-dt * 2.0)
      );
    }

    let targetY = this.currentBodyY;
    let targetPitch = 0.0;

    if (this.state === 'entering') {
      this.enterTimer += dt;
      const frac = clampNum(this.enterTimer / 11.5, 0.0, 1.0);
      const ease = 1.0 - Math.pow(1.0 - frac, 2.2);
      const startY = WATER_LEVEL - this.boundingRadius - 2.0;
      const endY = WATER_LEVEL - 0.85;
      targetY = startY + (endY - startY) * ease;
      targetPitch = -0.26 * (1.0 - frac * 0.65);
      this.currentBodyY = targetY;
      this.currentPitch += (targetPitch - this.currentPitch) * (1.0 - Math.exp(-dt * 2.2));
      if (frac >= 1.0) {
        this.state = 'roaming';
        this.arcPhase = 0.08;
      }
    } else if (this.state === 'roaming' || this.state === 'gazing') {
      this.roamingTimeRemaining -= dt;
      this.arcPhase += dt * ((Math.PI * 2.0) / LEVIATHAN_ARC_PERIOD) * speedFactor;
      targetY = WATER_LEVEL - 0.80 + Math.sin(this.arcPhase) * 4.80;
      if (this.gazeWeight > 0.01) {
        targetY += (WATER_LEVEL - 4.50 - targetY) * this.gazeWeight * 0.55;
      }
      const depth = this.terrainData.sampleWaterDepth(pos.x, pos.z);
      const floorSafeY = WATER_LEVEL - Math.max(depth - 3.6, 1.6);
      targetY = Math.max(targetY, floorSafeY);
      targetPitch = -Math.cos(this.arcPhase) * 0.22 * (1.0 - 0.55 * this.gazeWeight);

      this.currentBodyY += (targetY - this.currentBodyY) * (1.0 - Math.exp(-dt * 2.0));
      this.currentPitch += (targetPitch - this.currentPitch) * (1.0 - Math.exp(-dt * 2.0));

      if (this.roamingTimeRemaining <= 0) {
        this.beginDeparture();
      }
    } else if (this.state === 'departing') {
      this.departTimer += dt;
      targetPitch = 0.30; // +X pitch tilts nose (+Z) downward in Three.js
      this.currentPitch += (targetPitch - this.currentPitch) * (1.0 - Math.exp(-dt * 1.6));
      this.currentBodyY -= dt * 2.65;
    }

    // Solve curved path-following 8-node spine + traveling whale/S-wave
    this.updateCurvedSwimSpine(dt);

    // Expressive rowing/gliding pectoral & pelvic fin cycles (roll sweep + pitch feathering + yaw sweep)
    const finPhase = this.swimPhase * 0.78;
    const pecRoll = Math.sin(finPhase) * 0.42;
    const pecPitch = Math.cos(finPhase) * 0.22 + 0.06;
    const pecYaw = Math.sin(finPhase - 0.85) * 0.16;
    this.leftPecPivot.rotation.set(pecPitch, -pecYaw, -pecRoll, 'YXZ');
    this.rightPecPivot.rotation.set(pecPitch, pecYaw, pecRoll, 'YXZ');

    const pelvPhase = finPhase - 1.35;
    const pelvRoll = Math.sin(pelvPhase) * 0.30;
    const pelvPitch = Math.cos(pelvPhase) * 0.15 + 0.04;
    const pelvYaw = Math.sin(pelvPhase - 0.7) * 0.12;
    this.leftPelvicPivot.rotation.set(pelvPitch, -pelvYaw, -pelvRoll, 'YXZ');
    this.rightPelvicPivot.rotation.set(pelvPitch, pelvYaw, pelvRoll, 'YXZ');

    // Fluid trailing fluke pitch whip following the traveling dorsoventral tail wave
    const flukeWhipPitch = -Math.cos(this.swimPhase - 7 * 0.66) * 0.34;
    const flukeWhipYaw = Math.cos(this.swimPhase * 0.70 - 4.2) * 0.16;
    this.flukePivot.rotation.set(flukeWhipPitch, flukeWhipYaw, 0, 'YXZ');

    this.root.updateMatrixWorld(true);

    // Emit throttled Water.addRipple(...) wakes (0.48s cooldown per emitter)
    let activeNearSurface = 0;
    for (const emitter of this.emitters) {
      emitter.cooldown = Math.max(0, emitter.cooldown - dt);
      emitter.anchor.getWorldPosition(this.tmpWorld);
      const distToSurface = Math.abs(this.tmpWorld.y - WATER_LEVEL);
      if (distToSurface < 2.60) {
        activeNearSurface++;
        if (emitter.cooldown <= 0 && this.onRipple) {
          this.onRipple(this.tmpWorld.x, this.tmpWorld.z, emitter.strength);
          emitter.cooldown = 0.48;
        }
      }
    }
    this.surfaceActivity = clampNum(activeNearSurface / this.emitters.length, 0.0, 1.0);

    // Check full submersion before disposing on departure
    if (this.state === 'departing') {
      let maxWorldY = -Infinity;
      for (const pt of this.trackPoints) {
        pt.getWorldPosition(this.tmpWorld);
        if (this.tmpWorld.y > maxWorldY) {
          maxWorldY = this.tmpWorld.y;
        }
      }
      const effectiveMaxY = maxWorldY + 3.0;
      if (effectiveMaxY <= WATER_LEVEL - 2.5 && this.departTimer >= 3.5) {
        this.markDisposed();
      }
    }
  }

  public getHeadPosition(out = new THREE.Vector3()): THREE.Vector3 {
    this.spineNodes[0].getWorldPosition(this.tmpHeadWorld);
    return out.copy(this.tmpHeadWorld);
  }

  public getFocusTargetPosition(out = new THREE.Vector3()): THREE.Vector3 {
    this.spineNodes[1].getWorldPosition(this.tmpAhead);
    return out.copy(this.tmpAhead);
  }

  public override getWorldCullingSphere(out = this.cullingSphere): THREE.Sphere {
    out.center.addVectors(this.solvedNodeWorld[0], this.solvedNodeWorld[7]).multiplyScalar(0.5);
    let maxDistSq = 0.0;
    for (let i = 0; i < this.solvedNodeWorld.length; i++) {
      const dSq = out.center.distanceToSquared(this.solvedNodeWorld[i]);
      if (dSq > maxDistSq) {
        maxDistSq = dSq;
      }
    }
    out.radius = Math.sqrt(maxDistSq) + 65.0;
    return out;
  }
}
