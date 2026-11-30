import * as THREE from 'three';
import { WATER_LEVEL } from '../core/WorldConstants';
import {
  ColossalBase,
  ColossalMeshBuilder,
  clampNum,
  createColossalMaterial,
  lerpAngleRad,
  smoothstepNum,
  type ColossalSpawnContext,
  type ColossalUniforms
} from './ColossalBase';

interface RippleEmitter {
  readonly anchor: THREE.Object3D;
  readonly strength: number;
  cooldown: number;
}

const LEVIATHAN_CRUISE_SPEED = 4.2;
const LEVIATHAN_REST_Z: readonly number[] = [
  7.5, 0.5, -6.0, -12.5, -19.0, -25.5, -31.8, -37.5
];

function evalLeviathanBodyProfile(z: number): { rx: number; ry: number } {
  // Continuous snout (+12.2m) to peduncle (-37.8m)
  const u = clampNum((12.2 - z) / 50.0, 0.0, 1.0);
  let rx: number;
  if (u < 0.14) {
    // Streamlined whale-like rostrum & head swell
    const k = u / 0.14;
    rx = 0.18 + 2.48 * Math.sin(k * Math.PI * 0.5);
  } else if (u < 0.36) {
    // Broad chest & shoulder girth peaking ~3.30m
    const k = (u - 0.14) / 0.22;
    rx = 2.66 + 0.64 * Math.sin(k * Math.PI * 0.5);
  } else {
    // Long graceful aquatic tail taper down to 0.55m peduncle
    const k = (u - 0.36) / 0.64;
    rx = 3.30 * Math.pow(1.0 - k * 0.83, 1.15);
  }
  const ry = rx * 0.92;
  return { rx: Math.max(0.14, rx), ry: Math.max(0.14, ry) };
}

export class DeepLeviathan extends ColossalBase {
  private readonly uniforms: ColossalUniforms;
  private readonly finUniforms: ColossalUniforms;
  private readonly spineNodes: THREE.Group[] = [];
  private readonly leftPecPivot: THREE.Group;
  private readonly rightPecPivot: THREE.Group;
  private readonly leftPelvicPivot: THREE.Group;
  private readonly rightPelvicPivot: THREE.Group;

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
  private surfaceActivity = 0;

  private readonly tmpWorld = new THREE.Vector3();
  private readonly tmpAhead = new THREE.Vector3();
  private readonly tmpHeadWorld = new THREE.Vector3();
  private readonly tmpSpineOffset = new THREE.Vector3();
  private readonly spineAccumPos: THREE.Vector3[] = [];
  private readonly spineAccumQuat: THREE.Quaternion[] = [];

  constructor(context: ColossalSpawnContext) {
    super(context, 'deep_leviathan', 28.0);
    this.maxGazeYaw = 0.75;
    this.maxGazePitch = 0.30;
    this.roamingTimeRemaining = context.debugMode
      ? 160.0
      : this.rng.range(42.0, 58.0);
    this.angularDir = this.rng.chance(0.5) ? 1.0 : -1.0;

    for (let i = 0; i < 8; i++) {
      this.spineAccumPos.push(new THREE.Vector3(0, 0, LEVIATHAN_REST_Z[i]));
      this.spineAccumQuat.push(new THREE.Quaternion());
    }

    const opaqueBundle = createColossalMaterial(context.shared, {
      speciesIndex: 3.0,
      glowHueMix: 0.14,
      side: THREE.FrontSide,
      transparent: false,
      depthWrite: true
    });
    const bodyMaterial = this.trackMaterial(opaqueBundle.material);
    this.uniforms = opaqueBundle.uniforms;
    this.uniforms.uUseSpineSkin.value = 1.0;

    const rigidBundle = createColossalMaterial(context.shared, {
      speciesIndex: 3.0,
      glowHueMix: 0.14,
      side: THREE.FrontSide,
      transparent: false,
      depthWrite: true
    });
    const eyeMaterial = this.trackMaterial(rigidBundle.material);
    this.eyeUniforms = rigidBundle.uniforms;

    const finBundle = createColossalMaterial(context.shared, {
      speciesIndex: 3.0,
      glowHueMix: 0.08,
      side: THREE.DoubleSide,
      transparent: false,
      depthWrite: true
    });
    const finMaterial = this.trackMaterial(finBundle.material);
    this.finUniforms = finBundle.uniforms;

    // Continuous GPU-skinned body + dorsal ridge directly under root
    const bodyMesh = new THREE.Mesh(
      this.trackGeometry(this.buildContinuousBodyGeometry()),
      bodyMaterial
    );
    bodyMesh.frustumCulled = false;
    this.root.add(bodyMesh);

    // 8 kinematic spine nodes matching LEVIATHAN_REST_Z[0..7]
    for (let i = 0; i < 8; i++) {
      const node = new THREE.Group();
      node.name = `leviathan-spine-${i}`;
      this.spineNodes.push(node);
    }

    // spineNodes[1] is chest root at (0, 0, 0.5)
    this.spineNodes[1].position.set(0, 0, LEVIATHAN_REST_Z[1]);
    this.root.add(this.spineNodes[1]);

    // spineNodes[0] is head pivot relative to chest root: 7.5 - 0.5 = +7.0
    this.spineNodes[0].position.set(0, 0, LEVIATHAN_REST_Z[0] - LEVIATHAN_REST_Z[1]);
    this.spineNodes[1].add(this.spineNodes[0]);

    // Eyes mounted on head pivot so they track head gaze cleanly
    const eyesMesh = new THREE.Mesh(
      this.trackGeometry(this.buildEyesGeometry()),
      eyeMaterial
    );
    this.spineNodes[0].add(eyesMesh);

    // Chain spineNodes[2..7] backward from spineNodes[1]
    for (let i = 2; i < 8; i++) {
      this.spineNodes[i].position.set(
        0,
        0,
        LEVIATHAN_REST_Z[i] - LEVIATHAN_REST_Z[i - 1]
      );
      this.spineNodes[i - 1].add(this.spineNodes[i]);
    }

    // Sweeping 10.2m pectoral fins mounted on spineNodes[1] (chest)
    this.leftPecPivot = new THREE.Group();
    this.leftPecPivot.position.set(-2.6, -0.65, -0.2);
    this.spineNodes[1].add(this.leftPecPivot);

    const leftPecMesh = new THREE.Mesh(
      this.trackGeometry(this.buildWingFinGeometry(-1, 10.2, 4.4)),
      finMaterial
    );
    leftPecMesh.frustumCulled = false;
    this.leftPecPivot.add(leftPecMesh);

    this.rightPecPivot = new THREE.Group();
    this.rightPecPivot.position.set(2.6, -0.65, -0.2);
    this.spineNodes[1].add(this.rightPecPivot);

    const rightPecMesh = new THREE.Mesh(
      this.trackGeometry(this.buildWingFinGeometry(1, 10.2, 4.4)),
      finMaterial
    );
    rightPecMesh.frustumCulled = false;
    this.rightPecPivot.add(rightPecMesh);

    // Pelvic fins (4.3m) mounted on spineNodes[4] (z = -19.0)
    this.leftPelvicPivot = new THREE.Group();
    this.leftPelvicPivot.position.set(-1.75, -0.55, 0.0);
    this.spineNodes[4].add(this.leftPelvicPivot);

    const lPelv = new THREE.Mesh(
      this.trackGeometry(this.buildWingFinGeometry(-1, 4.3, 2.4)),
      finMaterial
    );
    lPelv.frustumCulled = false;
    this.leftPelvicPivot.add(lPelv);

    this.rightPelvicPivot = new THREE.Group();
    this.rightPelvicPivot.position.set(1.75, -0.55, 0.0);
    this.spineNodes[4].add(this.rightPelvicPivot);

    const rPelv = new THREE.Mesh(
      this.trackGeometry(this.buildWingFinGeometry(1, 4.3, 2.4)),
      finMaterial
    );
    rPelv.frustumCulled = false;
    this.rightPelvicPivot.add(rPelv);

    // Horizontal crescent caudal fluke (13.5m span) mounted on spineNodes[7] (peduncle)
    const flukeMesh = new THREE.Mesh(
      this.trackGeometry(this.buildCaudalFlukeGeometry()),
      finMaterial
    );
    flukeMesh.frustumCulled = false;
    this.spineNodes[7].add(flukeMesh);

    // 5 Ripple emitters + world-height tracking points
    const headMarker = new THREE.Object3D();
    headMarker.position.set(0, 0.5, 2.8);
    this.spineNodes[0].add(headMarker);

    const dorsalMarker = new THREE.Object3D();
    dorsalMarker.position.set(0, 3.4, -1.0);
    this.spineNodes[2].add(dorsalMarker);

    const leftTipMarker = new THREE.Object3D();
    leftTipMarker.position.set(-9.5, 0, -1.6);
    this.leftPecPivot.add(leftTipMarker);

    const rightTipMarker = new THREE.Object3D();
    rightTipMarker.position.set(9.5, 0, -1.6);
    this.rightPecPivot.add(rightTipMarker);

    const flukeMarker = new THREE.Object3D();
    flukeMarker.position.set(0, 0, -6.2);
    this.spineNodes[7].add(flukeMarker);

    this.emitters.push(
      { anchor: headMarker, strength: 1.65, cooldown: 0.0 },
      { anchor: dorsalMarker, strength: 1.75, cooldown: 0.15 },
      { anchor: leftTipMarker, strength: 1.05, cooldown: 0.25 },
      { anchor: rightTipMarker, strength: 1.05, cooldown: 0.35 },
      { anchor: flukeMarker, strength: 1.55, cooldown: 0.45 }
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
      // Face broadside/oblique across lake relative to spawnPoint so silhouette & dorsal ridge shine
      const toSpawnAngle = Math.atan2(spawn.z - lake.centerZ, spawn.x - lake.centerX);
      this.theta = toSpawnAngle + 1.15;
      this.state = 'roaming';
      this.arcPhase = 0.38 * Math.PI;
      const pos = this.evalLakeCurve(this.theta);
      this.currentBodyY = WATER_LEVEL - 0.6 + Math.sin(this.arcPhase) * 3.8;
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
    this.root.rotation.set(this.currentPitch, this.currentYaw, 0, 'YXZ');
    this.syncSpineSkinUniforms();
    this.root.updateMatrixWorld(true);
  }

  private readonly eyeUniforms: ColossalUniforms;

  private buildEyesGeometry(): THREE.BufferGeometry {
    const builder = new ColossalMeshBuilder();
    // Calm glowing lateral sensory eyes on head pivot
    for (const side of [-1, 1]) {
      builder.appendSculptedEllipsoid(side * 1.98, 0.42, 1.35, 0.38, 0.32, 0.48, 6, 8, (_nx, _ny, _nz, px, py, pz) => ({
        x: px,
        y: py,
        z: pz,
        zone: 3.0,
        bio: 0.92,
        ao: 0.95,
        wave: 0.0
      }));
    }
    return builder.toBufferGeometry();
  }

  private buildContinuousBodyGeometry(): THREE.BufferGeometry {
    const builder = new ColossalMeshBuilder();

    // 1. Single seamless lofted aquatic body from snout (+12.2m) to peduncle (-37.8m)
    builder.appendLoftedTube(56, 20, (t) => {
      const z = 12.2 - t * 50.0;
      const prof = evalLeviathanBodyProfile(z);
      const bioEnv =
        smoothstepNum(0.08, 0.22, t) * (1.0 - smoothstepNum(0.84, 0.99, t));
      return {
        x: 0,
        y: 0,
        z,
        rx: prof.rx,
        rz: prof.ry,
        zone: 0.0,
        bio: bioEnv,
        ao: clampNum(0.64 + 0.16 * (1.0 - t * 0.4), 0.55, 0.88),
        wave: 0.0,
        ridgeAmp: 0.03,
        ridgeFreq: 4.0
      };
    });

    // 2. Single continuous flowing dorsal fin ridge spanning z in [+1.2 .. -33.5]
    const ridgeSteps = 56;
    const baseV = builder.positions.length / 3;
    const stride = 4; // baseLeft, topLeft, topRight, baseRight

    for (let i = 0; i <= ridgeSteps; i++) {
      const t = i / ridgeSteps;
      const z = 1.2 - t * 34.7;
      const prof = evalLeviathanBodyProfile(z);
      const yBase = prof.ry * 0.78;

      // Primary crest (~3.35m at t=0.24) + graceful saddle + secondary crest (~1.75m at t=0.72)
      const primaryCrest = 3.35 * Math.exp(-Math.pow((t - 0.24) / 0.18, 2.0));
      const secondaryCrest = 1.75 * Math.exp(-Math.pow((t - 0.72) / 0.16, 2.0));
      const saddleBridge = 0.95 * Math.sin(t * Math.PI);
      const taperEnds =
        smoothstepNum(0.0, 0.10, t) * (1.0 - smoothstepNum(0.86, 1.0, t));
      const h = (primaryCrest + secondaryCrest + saddleBridge) * taperEnds;
      const yTop = yBase + Math.max(0.06, h);

      const baseHalfW = 0.28 * (1.0 - t * 0.42);
      const topHalfW = 0.05 * (1.0 - t * 0.35);

      builder.addVertex(-baseHalfW, yBase, z, t, 0.0, 1.0, 0.0, 0.72, 0.0);
      builder.addVertex(-topHalfW, yTop, z, t, 1.0, 2.0, 1.0, 0.92, 0.45);
      builder.addVertex(topHalfW, yTop, z, t, 1.0, 2.0, 1.0, 0.92, 0.45);
      builder.addVertex(baseHalfW, yBase, z, t, 0.0, 1.0, 0.0, 0.72, 0.0);
    }

    for (let i = 0; i < ridgeSteps; i++) {
      const a0 = baseV + i * stride;
      const a1 = a0 + stride;
      // Left side (-X outward)
      builder.addTriangle(a0, a0 + 1, a1);
      builder.addTriangle(a1, a0 + 1, a1 + 1);
      // Top beveled crest (+Y outward)
      builder.addTriangle(a0 + 1, a0 + 2, a1 + 1);
      builder.addTriangle(a1 + 1, a0 + 2, a1 + 2);
      // Right side (+X outward)
      builder.addTriangle(a0 + 2, a0 + 3, a1 + 2);
      builder.addTriangle(a1 + 2, a0 + 3, a1 + 3);
    }

    return builder.toBufferGeometry();
  }

  private buildWingFinGeometry(sideSign: number, span: number, chord: number): THREE.BufferGeometry {
    const builder = new ColossalMeshBuilder();
    const spanSegs = 14;
    const chordSegs = 8;
    const baseV = builder.positions.length / 3;
    const stride = chordSegs + 1;

    for (let ix = 0; ix <= spanSegs; ix++) {
      const s = ix / spanSegs;
      const x = sideSign * s * span;
      const zLead = -s * s * 3.8;
      const zTrail = zLead - chord * (1.0 - s * 0.68);
      const thickness = 0.45 * (1.0 - s * 0.82);

      for (let iz = 0; iz <= chordSegs; iz++) {
        const c = iz / chordSegs;
        const z = zLead + (zTrail - zLead) * c;
        const camber = Math.sin(c * Math.PI) * thickness;
        const bio = smoothstepNum(0.35, 0.95, s) * smoothstepNum(0.55, 0.98, c) * 0.85;
        const zone = s > 0.28 || c > 0.45 ? 2.0 : 0.0;
        builder.addVertex(x, camber, z, s, c, zone, bio, 0.76 + 0.18 * s, s);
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

    return builder.toBufferGeometry();
  }

  private buildCaudalFlukeGeometry(): THREE.BufferGeometry {
    const builder = new ColossalMeshBuilder();
    // Horizontal crescent caudal fluke (13.5m tip-to-tip)
    const spanSegs = 20;
    const chordSegs = 8;
    const baseV = builder.positions.length / 3;
    const stride = chordSegs + 1;

    for (let ix = 0; ix <= spanSegs; ix++) {
      const signedS = (ix / spanSegs) * 2.0 - 1.0;
      const s = Math.abs(signedS);
      const x = signedS * 6.75;
      const zLead = -s * s * 4.5;
      const zTrail = zLead - 4.4 * (1.0 - s * 0.65);

      for (let iz = 0; iz <= chordSegs; iz++) {
        const c = iz / chordSegs;
        const z = zLead + (zTrail - zLead) * c;
        const thick = Math.sin(c * Math.PI) * 0.35 * (1.0 - s * 0.75);
        const bio = smoothstepNum(0.4, 0.95, c) * 0.75;
        builder.addVertex(x, thick, z, s, c, 2.0, bio, 0.82, s);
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

    return builder.toBufferGeometry();
  }

  private evalLakeCurve(theta: number): { x: number; z: number } {
    const lake = this.terrainData.deepWaterZone;
    const rx = lake.radiusX * 0.56;
    const rz = lake.radiusZ * 0.56;
    const modX = 0.88 + 0.12 * Math.sin(theta * 2.0);
    const modZ = 0.88 + 0.12 * Math.cos(theta * 2.0);
    let x = lake.centerX + Math.cos(theta) * rx * modX;
    let z = lake.centerZ + Math.sin(theta) * rz * modZ;

    // Bank/depth guard: nudge smoothly inward toward deepWaterZone center if depth < 2.6m
    const depth = this.terrainData.sampleWaterDepth(x, z);
    if (depth < 2.6) {
      const pull = clampNum((2.6 - depth) / 2.6, 0.0, 0.65);
      x += (lake.centerX - x) * pull;
      z += (lake.centerZ - z) * pull;
    }

    return { x, z };
  }

  protected onBeginDeparture(): void {
    this.departTimer = 0.0;
  }

  public getSurfaceActivity(): number {
    return this.surfaceActivity;
  }

  private syncSpineSkinUniforms(): void {
    // Accumulate exact local positions & quaternions in this.root space for nodes 0..7
    const node1 = this.spineNodes[1];
    this.spineAccumPos[1].copy(node1.position);
    this.spineAccumQuat[1].copy(node1.quaternion);

    const node0 = this.spineNodes[0];
    this.tmpSpineOffset.copy(node0.position).applyQuaternion(this.spineAccumQuat[1]);
    this.spineAccumPos[0].copy(this.spineAccumPos[1]).add(this.tmpSpineOffset);
    this.spineAccumQuat[0].copy(this.spineAccumQuat[1]).multiply(node0.quaternion);

    for (let i = 2; i < 8; i++) {
      const node = this.spineNodes[i];
      this.tmpSpineOffset.copy(node.position).applyQuaternion(this.spineAccumQuat[i - 1]);
      this.spineAccumPos[i].copy(this.spineAccumPos[i - 1]).add(this.tmpSpineOffset);
      this.spineAccumQuat[i].copy(this.spineAccumQuat[i - 1]).multiply(node.quaternion);
    }

    const posArr = this.uniforms.uSpinePos.value;
    const quatArr = this.uniforms.uSpineQuat.value;
    for (let i = 0; i < 8; i++) {
      posArr[i].copy(this.spineAccumPos[i]);
      const q = this.spineAccumQuat[i];
      quatArr[i].set(q.x, q.y, q.z, q.w);
    }
  }

  protected onUpdateSpecies(
    dt: number,
    _elapsedTime: number,
    _playerPos: THREE.Vector3
  ): void {
    this.swimPhase += dt * 1.45;
    this.uniforms.uAnimPhase.value = this.swimPhase;
    this.eyeUniforms.uAnimPhase.value = this.swimPhase;
    this.finUniforms.uAnimPhase.value = this.swimPhase;

    const lake = this.terrainData.deepWaterZone;
    const avgRadius = Math.max(25.0, (lake.radiusX + lake.radiusZ) * 0.5 * 0.56);
    const speedFactor = this.state === 'gazing' ? 0.35 : 1.0;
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
        1.0 - Math.exp(-dt * 1.6)
      );
    }

    let targetY = this.currentBodyY;
    let targetPitch = 0.0;

    if (this.state === 'entering') {
      this.enterTimer += dt;
      const frac = clampNum(this.enterTimer / 11.5, 0.0, 1.0);
      const ease = 1.0 - Math.pow(1.0 - frac, 2.2);
      const startY = WATER_LEVEL - this.boundingRadius - 2.0;
      const endY = WATER_LEVEL - 1.0;
      targetY = startY + (endY - startY) * ease;
      targetPitch = -0.26 * (1.0 - frac * 0.65);
      this.currentBodyY = targetY;
      this.currentPitch += (targetPitch - this.currentPitch) * (1.0 - Math.exp(-dt * 2.2));
      if (frac >= 1.0) {
        this.state = 'roaming';
        this.arcPhase = 0.08;
      }
    } else if (this.state === 'roaming') {
      this.roamingTimeRemaining -= dt;
      this.arcPhase += dt * ((Math.PI * 2.0) / 22.0);
      // Serene sinusoidal surfacing arcs breaching above WATER_LEVEL = 0.0
      targetY = WATER_LEVEL - 0.8 + Math.sin(this.arcPhase) * 3.85;
      // Lakebed safety clamp when dipping downward
      const depth = this.terrainData.sampleWaterDepth(pos.x, pos.z);
      const floorSafeY = WATER_LEVEL - Math.max(depth - 2.4, 1.2);
      targetY = Math.max(targetY, floorSafeY);
      targetPitch = -Math.cos(this.arcPhase) * 0.19;

      this.currentBodyY += (targetY - this.currentBodyY) * (1.0 - Math.exp(-dt * 2.0));
      this.currentPitch += (targetPitch - this.currentPitch) * (1.0 - Math.exp(-dt * 2.0));

      if (this.roamingTimeRemaining <= 0) {
        this.beginDeparture();
      }
    } else if (this.state === 'gazing') {
      targetY = WATER_LEVEL + 2.15;
      targetPitch = -0.14;
      this.currentBodyY += (targetY - this.currentBodyY) * (1.0 - Math.exp(-dt * 1.6));
      this.currentPitch += (targetPitch - this.currentPitch) * (1.0 - Math.exp(-dt * 1.6));
    } else if (this.state === 'departing') {
      this.departTimer += dt;
      targetPitch = 0.30; // +X pitch tilts nose (+Z) downward in Three.js
      this.currentPitch += (targetPitch - this.currentPitch) * (1.0 - Math.exp(-dt * 1.6));
      this.currentBodyY -= dt * 2.65;
    }

    this.root.position.set(pos.x, this.currentBodyY, pos.z);
    this.root.rotation.set(this.currentPitch, this.currentYaw, 0, 'YXZ');

    // Serene gaze turning on head + forward chest
    const headYaw = this.gazeYawOffset * this.gazeWeight;
    const headPitch = -this.gazePitchOffset * this.gazeWeight;
    this.spineNodes[0].rotation.set(headPitch * 0.65, headYaw * 0.72, 0);
    this.spineNodes[1].rotation.set(headPitch * 0.20, headYaw * 0.22, 0);

    // Smooth undulating S-wave along spineNodes[2..7]
    for (let k = 0; k < 6; k++) {
      const segPhase = this.swimPhase - (k + 1) * 0.58;
      const yawWave = Math.sin(segPhase) * 0.11 * (0.65 + k * 0.10);
      const pitchWave = Math.cos(this.swimPhase * 0.55 - k * 0.45) * 0.06;
      this.spineNodes[k + 2].rotation.set(pitchWave, yawWave, 0);
    }

    // Sweeping pectoral & pelvic fin glides
    const pecRoll = Math.sin(this.swimPhase * 0.85) * 0.18;
    this.leftPecPivot.rotation.set(0.06, 0, -pecRoll);
    this.rightPecPivot.rotation.set(0.06, 0, pecRoll);

    const pelvRoll = Math.sin(this.swimPhase * 0.85 - 1.2) * 0.14;
    this.leftPelvicPivot.rotation.set(0.04, 0, -pelvRoll);
    this.rightPelvicPivot.rotation.set(0.04, 0, pelvRoll);

    this.syncSpineSkinUniforms();
    this.root.updateMatrixWorld(true);

    // Emit throttled Water.addRipple(...) wakes (0.55s cooldown per emitter)
    let activeNearSurface = 0;
    for (const emitter of this.emitters) {
      emitter.cooldown = Math.max(0, emitter.cooldown - dt);
      emitter.anchor.getWorldPosition(this.tmpWorld);
      const distToSurface = Math.abs(this.tmpWorld.y - WATER_LEVEL);
      if (distToSurface < 1.65) {
        activeNearSurface++;
        if (emitter.cooldown <= 0 && this.onRipple) {
          this.onRipple(this.tmpWorld.x, this.tmpWorld.z, emitter.strength);
          emitter.cooldown = 0.55;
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
      // Account for dorsal crest / body thickness (+3.6m above root/spine points)
      const effectiveMaxY = maxWorldY + 1.5;
      if (effectiveMaxY <= WATER_LEVEL - 2.0 && this.departTimer >= 3.5) {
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
}
