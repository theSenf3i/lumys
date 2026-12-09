import * as THREE from 'three';
import {
  ColossalBase,
  ColossalMeshBuilder,
  alignBoneDownOrthonormal,
  clampNum,
  createColossalMaterial,
  lerpAngleRad,
  smoothstepNum,
  solveTwoBoneIK,
  type ColossalSpawnContext,
  type ColossalUniforms
} from './ColossalBase';

interface StriderLeg {
  readonly sideSign: number;
  readonly foreSign: number;
  readonly phaseOffset: number;
  readonly hipLocal: THREE.Vector3;
  readonly hipPivot: THREE.Group;
  readonly kneePivot: THREE.Group;
  readonly anklePivot: THREE.Group;
  readonly plantWorld: THREE.Vector3;
  readonly nextWorld: THREE.Vector3;
  readonly catchupStart: THREE.Vector3;
  catchupActive: boolean;
  catchupT: number;
  wasSwinging: boolean;
}

const STRIDER_SCALE = 3.42;

const STRIDER_HIP_HEIGHT = 43.2 * STRIDER_SCALE;
const STRIDER_L1 = 18.0 * STRIDER_SCALE;
const STRIDER_L2 = 22.0 * STRIDER_SCALE;
const STRIDER_L3 = 7.4 * STRIDER_SCALE;
const STRIDER_STRIDE_PERIOD = 14.5;
const STRIDER_SWING_FRAC = 0.28;
const STRIDER_SPEED = 2.05;

const STRIDER_NECK_BASE = new THREE.Vector3(0, 2.6, 4.6);
const STRIDER_NECK_TIP_REL = new THREE.Vector3(0, 28.5, 1.4);

export class TallStrider extends ColossalBase {
  private readonly uniforms: ColossalUniforms;
  private readonly veilUniforms: ColossalUniforms;
  private readonly torsoPivot: THREE.Group;
  private readonly bodyVisualGroup: THREE.Group;
  private readonly headPivot: THREE.Group;
  private readonly legs: StriderLeg[] = [];

  private readonly routeCurve: THREE.CatmullRomCurve3;
  private readonly routeLength: number;
  private routeDistance = 0;
  private readonly enterEndDistance: number;
  private readonly departStartDistance: number;

  private strideClock = 0;
  private currentYaw = 0;
  private currentTorsoY = 0;
  private currentSpeed = STRIDER_SPEED;

  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpAhead = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpHeadWorld = new THREE.Vector3();
  private readonly tmpFocusLocal = new THREE.Vector3();
  private readonly tmpHipWorld = new THREE.Vector3();
  private readonly tmpFootWorld = new THREE.Vector3();
  private readonly tmpAnkleWorld = new THREE.Vector3();
  private readonly tmpKneeWorld = new THREE.Vector3();
  private readonly tmpBendDir = new THREE.Vector3();
  private readonly tmpTargetDir = new THREE.Vector3();
  private readonly tmpForwardHint = new THREE.Vector3();
  private readonly tmpTorsoWorldQuat = new THREE.Quaternion();
  private readonly tmpParentInvQuat = new THREE.Quaternion();
  private readonly tmpRotQuat = new THREE.Quaternion();

  constructor(context: ColossalSpawnContext) {
    super(context, 'tall_strider', Math.round(44.0 * STRIDER_SCALE));
    this.canGaze = true;
    this.maxGazeYaw = 1.95;
    this.maxGazePitch = 0.62;
    this.setRoamingDuration(
      context.debugMode ? 220.0 : this.rng.range(48.0, 70.0)
    );

    const matBundle = createColossalMaterial(context.shared, {
      speciesIndex: 2.0,
      glowHueMix: 0.10,
      side: THREE.FrontSide,
      transparent: false,
      depthWrite: true
    });
    const material = this.trackMaterial(matBundle.material);
    this.uniforms = matBundle.uniforms;

    // DoubleSide weeping-willow veil & ribbon material catching Kappa backlit glow
    const veilBundle = createColossalMaterial(context.shared, {
      speciesIndex: 2.0,
      glowHueMix: 0.08,
      side: THREE.DoubleSide,
      transparent: false,
      depthWrite: true
    });
    const veilMaterial = this.trackMaterial(veilBundle.material);
    this.veilUniforms = veilBundle.uniforms;

    this.torsoPivot = new THREE.Group();
    this.root.add(this.torsoPivot);

    // Scaled visual group keeps uNeckGaze local coordinates in colossal.vert.glsl 100% intact
    this.bodyVisualGroup = new THREE.Group();
    this.bodyVisualGroup.scale.setScalar(STRIDER_SCALE);
    this.torsoPivot.add(this.bodyVisualGroup);

    // Sculpted ribbed torso, layered mossy shoulder mantle & graceful sinuous neck
    const torsoAndNeckMesh = new THREE.Mesh(
      this.trackGeometry(this.buildTorsoAndNeckGeometry()),
      material
    );
    torsoAndNeckMesh.frustumCulled = false;
    this.bodyVisualGroup.add(torsoAndNeckMesh);

    // Delicate weeping-willow mourning ribbons draping softly from the bowed shoulder mantle
    const shoulderVeilsMesh = new THREE.Mesh(
      this.trackGeometry(this.buildShoulderVeilsGeometry()),
      veilMaterial
    );
    shoulderVeilsMesh.frustumCulled = false;
    this.bodyVisualGroup.add(shoulderVeilsMesh);

    // Bowed serene crowned head + weeping jaw/crown tendrils
    this.headPivot = new THREE.Group();
    this.headPivot.position.copy(STRIDER_NECK_BASE).add(STRIDER_NECK_TIP_REL);
    this.bodyVisualGroup.add(this.headPivot);

    const headMesh = new THREE.Mesh(
      this.trackGeometry(this.buildHeadGeometry()),
      material
    );
    headMesh.frustumCulled = false;
    this.headPivot.add(headMesh);

    const headVeilsMesh = new THREE.Mesh(
      this.trackGeometry(this.buildHeadVeilsGeometry()),
      veilMaterial
    );
    headVeilsMesh.frustumCulled = false;
    this.headPivot.add(headVeilsMesh);

    // 4 refined articulated stilt legs with sculpted ridges, ornamental knee collars, willow knee drapes & bell hooves
    const legSpecs: Array<{
      sideSign: number;
      foreSign: number;
      phaseOffset: number;
      x: number;
      z: number;
    }> = [
      { sideSign: -1, foreSign: 1, phaseOffset: 0.0, x: -2.15 * STRIDER_SCALE, z: 3.9 * STRIDER_SCALE },
      { sideSign: 1, foreSign: 1, phaseOffset: 0.5, x: 2.15 * STRIDER_SCALE, z: 3.9 * STRIDER_SCALE },
      { sideSign: -1, foreSign: -1, phaseOffset: 0.75, x: -2.05 * STRIDER_SCALE, z: -3.9 * STRIDER_SCALE },
      { sideSign: 1, foreSign: -1, phaseOffset: 0.25, x: 2.05 * STRIDER_SCALE, z: -3.9 * STRIDER_SCALE }
    ];

    const thighGeom = this.trackGeometry(this.buildThighGeometry());
    const shinGeom = this.trackGeometry(this.buildShinAndKneeCollarGeometry());
    const kneeVeilGeom = this.trackGeometry(this.buildKneeVeilsGeometry());
    const ankleGeom = this.trackGeometry(this.buildAnkleBellHoofGeometry());

    for (const spec of legSpecs) {
      const hipPivot = new THREE.Group();
      hipPivot.position.set(spec.x, 0.25 * STRIDER_SCALE, spec.z);
      this.torsoPivot.add(hipPivot);

      const thighMesh = new THREE.Mesh(thighGeom, material);
      thighMesh.scale.setScalar(STRIDER_SCALE);
      thighMesh.frustumCulled = false;
      hipPivot.add(thighMesh);

      const kneePivot = new THREE.Group();
      kneePivot.position.set(0, -STRIDER_L1, 0);
      hipPivot.add(kneePivot);

      const shinMesh = new THREE.Mesh(shinGeom, material);
      shinMesh.scale.setScalar(STRIDER_SCALE);
      shinMesh.frustumCulled = false;
      kneePivot.add(shinMesh);

      const kneeVeilMesh = new THREE.Mesh(kneeVeilGeom, veilMaterial);
      kneeVeilMesh.scale.setScalar(STRIDER_SCALE);
      kneeVeilMesh.frustumCulled = false;
      kneePivot.add(kneeVeilMesh);

      const anklePivot = new THREE.Group();
      anklePivot.position.set(0, -STRIDER_L2, 0);
      kneePivot.add(anklePivot);

      const ankleMesh = new THREE.Mesh(ankleGeom, material);
      ankleMesh.scale.setScalar(STRIDER_SCALE);
      ankleMesh.frustumCulled = false;
      anklePivot.add(ankleMesh);

      this.legs.push({
        sideSign: spec.sideSign,
        foreSign: spec.foreSign,
        phaseOffset: spec.phaseOffset,
        hipLocal: new THREE.Vector3(spec.x, 0.25 * STRIDER_SCALE, spec.z),
        hipPivot,
        kneePivot,
        anklePivot,
        plantWorld: new THREE.Vector3(),
        nextWorld: new THREE.Vector3(),
        catchupStart: new THREE.Vector3(),
        catchupActive: false,
        catchupT: 0,
        wasSwinging: false
      });
    }

    const route = this.buildFoothillRoute(context.playerPos);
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

  private buildTorsoAndNeckGeometry(): THREE.BufferGeometry {
    const builder = new ColossalMeshBuilder();
    // 1. Continuous C2-smooth sculpted spine from graceful arched tail through ribbed torso up sinuous neck
    const spineCurve = new THREE.CatmullRomCurve3(
      [
        new THREE.Vector3(0, -0.35, -7.2),
        new THREE.Vector3(0, 0.25, -3.6),
        new THREE.Vector3(0, 0.95, 0.8),
        new THREE.Vector3(0, 1.85, 3.6),
        STRIDER_NECK_BASE.clone(),
        new THREE.Vector3(0, 11.8, 6.6),
        new THREE.Vector3(0, 22.2, 5.2),
        STRIDER_NECK_BASE.clone().add(STRIDER_NECK_TIP_REL)
      ],
      false,
      'catmullrom',
      0.5
    );

    const ptTmp = new THREE.Vector3();
    builder.appendLoftedTube(56, 20, (t) => {
      spineCurve.getPointAt(t, ptTmp);
      const isNeck = ptTmp.y > STRIDER_NECK_BASE.y;
      const w = isNeck
        ? clampNum((ptTmp.y - STRIDER_NECK_BASE.y) / STRIDER_NECK_TIP_REL.y, 0.0, 1.0)
        : 0.0;

      let rx: number;
      let rz: number;
      let bio: number;
      let matZone: number;
      let ridgeAmp: number;
      let ridgeFreq = 6.0;

      if (!isNeck) {
        const zNorm = clampNum((ptTmp.z + 7.2) / 11.8, 0.0, 1.0);
        const bodyArch = Math.sin(Math.pow(zNorm, 0.74) * Math.PI * 0.88);
        const pelvisFlare = 0.58 * Math.exp(-Math.pow((zNorm - 0.28) / 0.15, 2.0));
        const shoulderFlare = 1.05 * Math.exp(-Math.pow((zNorm - 0.82) / 0.16, 2.0));
        // Subtle segmented rib cadence along torso flanks
        const ribRipple = 0.14 * Math.sin(zNorm * Math.PI * 12.0) * smoothstepNum(0.22, 0.85, zNorm);
        rx = 0.28 + 2.25 * bodyArch + pelvisFlare + shoulderFlare + ribRipple;
        rz = rx * (1.20 - 0.08 * smoothstepNum(0.75, 1.0, zNorm));
        matZone = zNorm > 0.22 && zNorm < 0.88 ? 0.35 : 0.0;
        bio = 0.32 * smoothstepNum(0.20, 0.88, zNorm);
        ridgeAmp = 0.08 * Math.sin(zNorm * Math.PI);
      } else {
        // Sinuous fluted neck with delicate cervical ridges (100% synced with GPU uNeckGaze)
        const baseR = 1.48;
        const neckTaper = 1.0 - 0.55 * Math.pow(w, 0.92);
        const collarSwell = 0.22 * Math.exp(-w * 7.5);
        rx = baseR * neckTaper + collarSwell;
        rz = rx * 1.14;
        matZone = 0.0;
        bio = 0.78 * smoothstepNum(0.08, 0.90, w);
        ridgeAmp = 0.055;
        ridgeFreq = 5.0;
      }

      return {
        x: ptTmp.x,
        y: ptTmp.y,
        z: ptTmp.z,
        rx,
        rz,
        zone: matZone,
        bio,
        ao: clampNum(0.62 + 0.30 * (0.5 + 0.5 * w), 0.50, 0.96),
        wave: w,
        ridgeAmp,
        ridgeFreq
      };
    });

    // 2. Seven sculpted overlapping arched dorsal carapace plates catching Kappa chiaroscuro
    for (let p = 0; p < 7; p++) {
      const pf = p / 6;
      const pz = -4.2 + pf * 8.4;
      const archEnv = Math.sin((0.15 + pf * 0.75) * Math.PI);
      const py = 2.05 + archEnv * 1.95 + (pf > 0.65 ? (pf - 0.65) * 2.2 : 0.0);
      const pxRad = 2.45 + archEnv * 1.35;
      const pyRad = 1.25 + archEnv * 0.45;
      const pzRad = 1.35;

      builder.appendSculptedEllipsoid(0, py, pz, pxRad, pyRad, pzRad, 7, 12, (nx, ny, nz, px, pyVert, pzVert) => {
        // Sculpted curved carapace lip tucking gently over flanks with carved dorsal keel
        const keel = Math.exp(-nx * nx * 14.0) * smoothstepNum(0.20, 0.92, ny) * 0.55;
        const drape = -Math.pow(Math.abs(nx), 1.6) * 0.95;
        const rakeBack = -Math.max(0.0, ny) * 0.55;
        const grooveAO = smoothstepNum(-0.15, 0.45, ny) * 0.25 + (1.0 - Math.abs(nz)) * 0.14;
        return {
          x: px,
          y: pyVert + keel + drape,
          z: pzVert + rakeBack,
          zone: 1.0,
          bio: ny > 0.4 ? 0.28 : 0.0,
          ao: clampNum(0.38 + 0.56 * (ny * 0.5 + 0.5) - grooveAO * 0.18, 0.28, 0.98),
          wave: 0.0
        };
      });
    }

    // 3. Layered bowed ceremonial shoulder & collar mantle (twin sculpted mossy pauldrons)
    for (const side of [-1, 1]) {
      // Upper broad mantle cape plate
      builder.appendSculptedEllipsoid(
        side * 2.55,
        2.35,
        3.55,
        2.15,
        1.95,
        3.10,
        8,
        12,
        (nx, ny, nz, px, py, pz) => {
          const outward = side * nx > 0 ? 1.18 : 0.82;
          const droop = ny < 0.0 ? -Math.abs(ny) * 0.75 : 0.0;
          const flute = 1.0 + 0.08 * Math.cos(nz * 6.0);
          return {
            x: side * 2.55 + (px - side * 2.55) * outward * flute,
            y: py + droop,
            z: pz - Math.max(0.0, ny) * 0.45,
            zone: 1.0,
            bio: ny > 0.2 ? 0.24 : 0.0,
            ao: clampNum(0.36 + 0.58 * (ny * 0.5 + 0.5), 0.28, 0.96),
            wave: 0.0
          };
        }
      );

      // Lower secondary tiered shoulder shield
      builder.appendSculptedEllipsoid(
        side * 2.95,
        0.95,
        2.95,
        1.55,
        1.55,
        2.35,
        6,
        10,
        (_nx, ny, _nz, px, py, pz) => ({
          x: px,
          y: py,
          z: pz,
          zone: 1.0,
          bio: 0.18,
          ao: clampNum(0.34 + 0.52 * (ny * 0.5 + 0.5), 0.28, 0.92),
          wave: 0.0
        })
      );
    }

    // Sculpted elegiac tail sweeping gently downward behind pelvis
    builder.appendLoftedTube(10, 8, (t) => ({
      x: 0,
      y: -0.35 - Math.pow(t, 1.35) * 4.8,
      z: -7.0 - t * 5.2,
      rx: 0.45 * (1.0 - t * 0.78),
      rz: 0.48 * (1.0 - t * 0.78),
      zone: t > 0.45 ? 1.0 : 0.0,
      bio: 0.25 * t,
      ao: 0.56 + 0.28 * (1.0 - t),
      wave: 0.0
    }));

    // 4. Six Pairs of Sculpted Layered Rib-Cage Arches + Softly Glowing Heart-Core Moss
    const ribZs = [-2.5, -1.4, -0.3, 0.8, 1.9, 3.0];
    for (let rIdx = 0; rIdx < ribZs.length; rIdx++) {
      const rzBase = ribZs[rIdx];
      const ribEnv = Math.sin(((rIdx + 0.6) / (ribZs.length + 0.2)) * Math.PI);
      const ribSpanX = 2.05 + ribEnv * 1.15;
      for (const side of [-1, 1]) {
        builder.appendLoftedTube(10, 6, (t) => {
          const ang = -0.35 + t * Math.PI * 1.05;
          const x = side * Math.sin(Math.max(0.08, ang)) * ribSpanX * (0.72 + 0.28 * Math.sin(t * Math.PI));
          const y = 1.95 - Math.pow(t, 1.15) * 2.95 - (1.0 - ribEnv) * 0.35;
          const z = rzBase - t * 0.55;
          const rTube = 0.28 * (0.52 + 0.48 * Math.sin(t * Math.PI));
          return {
            x,
            y,
            z,
            rx: rTube * 1.15,
            rz: rTube * 0.78,
            zone: 0.0,
            bio: 0.14 * (1.0 - t),
            ao: clampNum(0.52 + 0.36 * (1.0 - t * 0.65), 0.42, 0.90),
            wave: 0.0
          };
        });
      }
    }

    // Softly glowing heart-core moss nestled inside the lower rib-cage cavity
    const heartMossSpecs: Array<[number, number, number, number]> = [
      [0.0, -0.38, 0.3, 1.18],
      [0.0, -0.44, 1.4, 1.32],
      [0.0, -0.36, 2.4, 1.10]
    ];
    for (const [mx, my, mz, mr] of heartMossSpecs) {
      builder.appendSculptedEllipsoid(mx, my, mz, mr * 1.12, mr * 0.78, mr * 1.25, 5, 7, (nx, ny, nz, px, py, pz) => {
        const puff = 1.0 + 0.16 * Math.cos(nx * 4.5) * Math.sin(nz * 4.2);
        return {
          x: mx + (px - mx) * puff,
          y: my + (py - my) * puff,
          z: pz,
          zone: 1.36,
          bio: 0.92,
          ao: clampNum(0.64 + 0.30 * (ny * 0.5 + 0.5), 0.52, 0.96),
          wave: 0.0
        };
      });
    }

    // 5. Eight Sculpted Dorsal Spinal Ridge Plates along sinuous neck (synced with uNeckGaze wave)
    for (let sIdx = 0; sIdx < 8; sIdx++) {
      const tCurve = 0.52 + (sIdx / 7) * 0.42;
      spineCurve.getPointAt(tCurve, ptTmp);
      const wNeck = clampNum((ptTmp.y - STRIDER_NECK_BASE.y) / STRIDER_NECK_TIP_REL.y, 0.0, 1.0);
      const sScale = 1.0 - wNeck * 0.48;
      builder.appendSculptedEllipsoid(
        ptTmp.x,
        ptTmp.y,
        ptTmp.z - 0.85 * sScale,
        0.34 * sScale,
        0.56 * sScale,
        0.52 * sScale,
        5,
        6,
        (_nx, ny, _nz, px, py, pz) => ({
          x: px,
          y: py,
          z: pz,
          zone: 1.0,
          bio: 0.42 + 0.40 * wNeck,
          ao: clampNum(0.58 + 0.32 * (ny * 0.5 + 0.5), 0.46, 0.94),
          wave: wNeck
        })
      );
    }

    return builder.toBufferGeometry();
  }

  private buildShoulderVeilsGeometry(): THREE.BufferGeometry {
    const builder = new ColossalMeshBuilder();
    // 14 graceful weeping-willow mourning ribbons + 6 inner luminous spirit-filaments draping from shoulder mantle
    const veilAnchors: Array<{ x: number; y: number; z: number; len: number; width: number; outX: number; outZ: number }> = [
      { x: -3.55, y: 1.35, z: 4.5, len: 12.2, width: 0.54, outX: -0.9, outZ: 0.3 },
      { x: 3.55, y: 1.35, z: 4.5, len: 12.2, width: 0.54, outX: 0.9, outZ: 0.3 },
      { x: -3.95, y: 1.15, z: 2.9, len: 13.4, width: 0.58, outX: -1.1, outZ: -0.1 },
      { x: 3.95, y: 1.15, z: 2.9, len: 13.4, width: 0.58, outX: 1.1, outZ: -0.1 },
      { x: -3.65, y: 1.05, z: 1.2, len: 10.8, width: 0.48, outX: -0.9, outZ: -0.4 },
      { x: 3.65, y: 1.05, z: 1.2, len: 10.8, width: 0.48, outX: 0.9, outZ: -0.4 },
      { x: -2.95, y: 0.85, z: -0.6, len: 9.2, width: 0.44, outX: -0.7, outZ: -0.5 },
      { x: 2.95, y: 0.85, z: -0.6, len: 9.2, width: 0.44, outX: 0.7, outZ: -0.5 },
      { x: -2.45, y: 0.75, z: -2.6, len: 8.4, width: 0.40, outX: -0.6, outZ: -0.6 },
      { x: 2.45, y: 0.75, z: -2.6, len: 8.4, width: 0.40, outX: 0.6, outZ: -0.6 },
      { x: -1.45, y: 0.95, z: 5.5, len: 10.2, width: 0.46, outX: -0.4, outZ: 0.6 },
      { x: 1.45, y: 0.95, z: 5.5, len: 10.2, width: 0.46, outX: 0.4, outZ: 0.6 },
      { x: 0.0, y: 0.72, z: 5.9, len: 11.2, width: 0.52, outX: 0.0, outZ: 0.8 },
      { x: 0.0, y: 0.40, z: -5.8, len: 8.8, width: 0.42, outX: 0.0, outZ: -0.8 },
      { x: -2.75, y: 0.78, z: 3.8, len: 14.2, width: 0.28, outX: -0.5, outZ: 0.25 },
      { x: 2.75, y: 0.78, z: 3.8, len: 14.2, width: 0.28, outX: 0.5, outZ: 0.25 },
      { x: -3.20, y: 0.62, z: 1.8, len: 14.8, width: 0.26, outX: -0.65, outZ: -0.2 },
      { x: 3.20, y: 0.62, z: 1.8, len: 14.8, width: 0.26, outX: 0.65, outZ: -0.2 },
      { x: -2.10, y: 0.55, z: -1.6, len: 11.6, width: 0.24, outX: -0.4, outZ: -0.4 },
      { x: 2.10, y: 0.55, z: -1.6, len: 11.6, width: 0.24, outX: 0.4, outZ: -0.4 }
    ];

    for (let idx = 0; idx < veilAnchors.length; idx++) {
      const a = veilAnchors[idx];
      const segs = 10;
      const baseV = builder.positions.length / 3;
      const angle = idx * 0.65;
      const sx = Math.cos(angle);
      const sz = Math.sin(angle);

      for (let s = 0; s <= segs; s++) {
        const t = s / segs;
        const cx = a.x + a.outX * Math.sin(t * Math.PI * 0.75);
        const cy = a.y - t * a.len;
        const cz = a.z + a.outZ * Math.sin(t * Math.PI * 0.75) - t * t * 0.85;
        const petalWave = 0.72 + 0.28 * Math.sin(t * Math.PI * 3.5);
        const halfW = a.width * (1.0 - smoothstepNum(0.55, 1.0, t) * 0.86) * petalWave;
        const bio = clampNum(0.32 + 0.68 * t, 0.0, 1.0);
        const ao = clampNum(0.76 - 0.16 * (1.0 - t), 0.55, 0.94);
        // matZone = 2.24 triggers graceful weeping-willow wind sway in colossal.vert.glsl
        builder.addVertex(cx - sx * halfW, cy, cz - sz * halfW, 0, t, 2.24, bio, ao, t);
        builder.addVertex(cx + sx * halfW, cy, cz + sz * halfW, 1, t, 2.24, bio, ao, t);
      }

      for (let s = 0; s < segs; s++) {
        const i0 = baseV + s * 2;
        builder.addTriangle(i0, i0 + 1, i0 + 2);
        builder.addTriangle(i0 + 1, i0 + 3, i0 + 2);
      }
    }

    return builder.toBufferGeometry();
  }

  private buildHeadGeometry(): THREE.BufferGeometry {
    const builder = new ColossalMeshBuilder();
    // 1. Serene elongated sculpted mask-like head with gentle orbital hollows & calm sloped nasal bridge (zero horror)
    builder.appendSculptedEllipsoid(0, 0.45, 1.35, 1.12, 1.18, 3.25, 16, 18, (nx, ny, nz, px, py, pz) => {
      const snoutTaper = nz > 0.15 ? 1.0 - 0.42 * (nz - 0.15) : 1.0;
      const gracefulDip = nz > 0.30 ? -0.42 * Math.pow(nz - 0.30, 1.35) : 0.0;
      const crownRise = nz < -0.10 && ny > 0.12 ? 0.92 * smoothstepNum(-0.10, -0.65, nz) : 0.0;
      const absNx = Math.abs(nx);
      const orbitalHollow =
        absNx > 0.55 && nz > 0.04 && nz < 0.56 && ny > -0.22 && ny < 0.46
          ? smoothstepNum(0.55, 0.86, absNx) *
            Math.exp(-Math.pow((nz - 0.28) / 0.16, 2.0)) *
            Math.exp(-Math.pow((ny - 0.12) / 0.20, 2.0)) *
            0.28
          : 0.0;
      const cheekPlate =
        absNx > 0.55 && ny < 0.10 && ny > -0.55 && nz > -0.35 && nz < 0.45
          ? 0.24 * Math.sin(((nz + 0.35) / 0.80) * Math.PI)
          : 0.0;
      return {
        x: px * snoutTaper * (1.0 - orbitalHollow * 0.22) + Math.sign(nx) * cheekPlate,
        y: py + crownRise + gracefulDip,
        z: pz,
        zone: ny > 0.38 || nz < -0.35 ? 1.0 : 0.0,
        bio: nz > 0.25 && ny > 0.10 ? 0.45 : 0.18,
        ao: clampNum(0.56 + 0.38 * (ny * 0.5 + 0.5) - orbitalHollow * 0.45, 0.36, 0.98),
        wave: 0.0
      };
    });

    // 2. Sweeping downward-arched central ceremonial crown crest (dignified willow-bow silhouette)
    builder.appendLoftedTube(14, 10, (t) => {
      const archY = 1.55 + Math.sin(t * Math.PI * 0.72) * 2.15 - t * t * 3.85;
      const z = 0.25 - t * 6.8;
      const r = 0.48 * (1.0 - t * 0.80);
      return {
        x: 0,
        y: archY,
        z,
        rx: r * 0.65,
        rz: r * 1.25,
        zone: t > 0.35 ? 2.0 : 1.0,
        bio: 0.28 + 0.72 * t,
        ao: 0.86,
        wave: t * 0.75
      };
    });

    // 3. Twin downward-sweeping ceremonial diadem arcs + delicate secondary weeping crown filaments
    for (const side of [-1, 1]) {
      builder.appendLoftedTube(14, 8, (t) => ({
        x: side * (0.72 + Math.sin(t * Math.PI * 0.85) * 2.05 + t * 0.45),
        y: 1.25 + Math.sin(t * Math.PI * 0.68) * 1.65 - t * t * 3.65,
        z: -0.35 - t * 7.4,
        rx: 0.34 * (1.0 - t * 0.84),
        rz: 0.24 * (1.0 - t * 0.80),
        zone: t > 0.25 ? 2.0 : 1.0,
        bio: 0.26 + 0.74 * t,
        ao: 0.88,
        wave: t
      }));

      builder.appendLoftedTube(10, 6, (t) => ({
        x: side * (0.48 + Math.sin(t * Math.PI * 0.8) * 1.25 + t * 0.35),
        y: 1.10 + Math.sin(t * Math.PI * 0.6) * 1.05 - t * t * 3.20,
        z: -0.60 - t * 5.6,
        rx: 0.18 * (1.0 - t * 0.82),
        rz: 0.14 * (1.0 - t * 0.78),
        zone: 2.0,
        bio: 0.34 + 0.66 * t,
        ao: 0.86,
        wave: t
      }));

      // 4. Expressive sorrowful pale-lavender/silver eyes with heavy tranquil lids
      builder.appendExpressiveEye({
        cx: side * 0.94,
        cy: 0.52,
        cz: 2.15,
        gazeDirX: side * 0.68,
        gazeDirY: -0.08,
        gazeDirZ: 0.73,
        radiusX: 0.42,
        radiusY: 0.34,
        depth: 0.22,
        lidZone: 0.0,
        upperLidCover: 0.48,
        lowerLidCover: 0.24,
        browTilt: side * -0.22,
        lidThickness: 0.09,
        socketRimScale: 1.28,
        bioMask: 0.94
      });

      // 5. Gentle downward-tilted inner melancholic brow arches
      builder.appendLoftedTube(10, 7, (t) => {
        const arc = Math.sin(t * Math.PI);
        return {
          x: side * (0.48 * (1.0 - t) + 1.18 * t + arc * 0.14),
          y: 0.94 * (1.0 - t) + 0.56 * t + arc * 0.10,
          z: 2.75 * (1.0 - t) + 1.35 * t,
          rx: 0.17 * (0.45 + 0.55 * arc),
          rz: 0.14 * (0.45 + 0.55 * arc),
          zone: 0.0,
          bio: 0.22 * (1.0 - t * 0.4),
          ao: clampNum(0.56 + 0.30 * arc, 0.44, 0.88),
          wave: 0.0
        };
      });

      // 6. Subtle luminous tear-channel markings descending gracefully beneath the eyes (wave = 0.0 stays anchored)
      builder.appendLoftedTube(10, 6, (t) => ({
        x: side * (0.78 + t * 0.08 + Math.sin(t * Math.PI) * 0.08),
        y: 0.22 - t * 0.66,
        z: 2.42 - t * 0.70,
        rx: 0.075 * (1.0 - t * 0.45),
        rz: 0.065 * (1.0 - t * 0.45),
        zone: 2.40,
        bio: 0.92,
        ao: 0.95,
        wave: 0.0
      }));
    }

    return builder.toBufferGeometry();
  }

  private buildHeadVeilsGeometry(): THREE.BufferGeometry {
    const builder = new ColossalMeshBuilder();
    // Delicate weeping-willow mourning tendrils + secondary inner spirit-filaments from jaw, cheeks & crown arches
    const strands: Array<{ x: number; y: number; z: number; len: number; halfW: number; outX: number; outZ: number }> = [
      { x: 0.0, y: -0.45, z: 2.2, len: 6.4, halfW: 0.28, outX: 0.0, outZ: 0.35 },
      { x: -0.68, y: -0.35, z: 1.4, len: 7.4, halfW: 0.30, outX: -0.45, outZ: 0.15 },
      { x: 0.68, y: -0.35, z: 1.4, len: 7.4, halfW: 0.30, outX: 0.45, outZ: 0.15 },
      { x: -1.35, y: 0.85, z: -1.6, len: 9.8, halfW: 0.36, outX: -0.85, outZ: -0.45 },
      { x: 1.35, y: 0.85, z: -1.6, len: 9.8, halfW: 0.36, outX: 0.85, outZ: -0.45 },
      { x: -2.05, y: 0.55, z: -4.2, len: 10.6, halfW: 0.38, outX: -0.75, outZ: -0.65 },
      { x: 2.05, y: 0.55, z: -4.2, len: 10.6, halfW: 0.38, outX: 0.75, outZ: -0.65 },
      { x: 0.0, y: 0.35, z: -5.4, len: 9.2, halfW: 0.34, outX: 0.0, outZ: -0.70 },
      { x: -0.42, y: -0.40, z: 0.6, len: 8.6, halfW: 0.18, outX: -0.22, outZ: -0.15 },
      { x: 0.42, y: -0.40, z: 0.6, len: 8.6, halfW: 0.18, outX: 0.22, outZ: -0.15 }
    ];

    for (let idx = 0; idx < strands.length; idx++) {
      const st = strands[idx];
      const segs = 9;
      const baseV = builder.positions.length / 3;
      const yaw = idx * 0.72;
      const sx = Math.cos(yaw);
      const sz = Math.sin(yaw);

      for (let s = 0; s <= segs; s++) {
        const t = s / segs;
        const cx = st.x + st.outX * Math.sin(t * Math.PI * 0.75);
        const cy = st.y - t * st.len;
        const cz = st.z + st.outZ * Math.sin(t * Math.PI * 0.75) - t * t * 0.65;
        const hw = st.halfW * (1.0 - smoothstepNum(0.50, 1.0, t) * 0.88);
        const bio = clampNum(0.38 + 0.62 * t, 0.0, 1.0);
        builder.addVertex(cx - sx * hw, cy, cz - sz * hw, 0, t, 2.24, bio, 0.86, t);
        builder.addVertex(cx + sx * hw, cy, cz + sz * hw, 1, t, 2.24, bio, 0.86, t);
      }

      for (let s = 0; s < segs; s++) {
        const i0 = baseV + s * 2;
        builder.addTriangle(i0, i0 + 1, i0 + 2);
        builder.addTriangle(i0 + 1, i0 + 3, i0 + 2);
      }
    }

    return builder.toBufferGeometry();
  }

  private buildThighGeometry(): THREE.BufferGeometry {
    const builder = new ColossalMeshBuilder();
    const rawL1 = STRIDER_L1 / STRIDER_SCALE;
    // Sculpted hip socket fairing + fluted femoral musculature ridge
    builder.appendSculptedEllipsoid(0, 0, 0, 1.32, 1.28, 1.42, 8, 12, (_nx, ny, _nz, px, py, pz) => ({
      x: px,
      y: py,
      z: pz,
      zone: 1.0,
      bio: 0.0,
      ao: clampNum(0.54 + 0.36 * (ny * 0.5 + 0.5), 0.42, 0.94),
      wave: 0.0
    }));
    builder.appendLoftedTube(14, 12, (t) => {
      const muscleSwell = Math.sin(t * Math.PI) * 0.22;
      const r = 1.22 + (0.76 - 1.22) * t + muscleSwell;
      return {
        x: 0,
        y: -t * rawL1,
        z: Math.sin(t * Math.PI) * 0.22,
        rx: r * 0.96,
        rz: r * 1.14,
        zone: t < 0.25 || t > 0.78 ? 1.0 : 0.0,
        bio: 0.0,
        ao: 0.60 + 0.26 * (1.0 - t),
        ridgeAmp: 0.09,
        ridgeFreq: 5.0
      };
    });
    return builder.toBufferGeometry();
  }

  private buildShinAndKneeCollarGeometry(): THREE.BufferGeometry {
    const builder = new ColossalMeshBuilder();
    const rawL2 = STRIDER_L2 / STRIDER_SCALE;
    // Sculpted knee joint sphere + anterior patellar knee shield cap & mossy collar accent
    builder.appendSculptedEllipsoid(0, 0, 0, 0.86, 0.88, 0.94, 8, 12);
    builder.appendSculptedEllipsoid(0, 0.22, 0.82, 0.64, 0.88, 0.44, 6, 8, (_nx, ny, _nz, px, py, pz) => ({
      x: px,
      y: py,
      z: pz,
      zone: 1.0,
      bio: 0.14,
      ao: clampNum(0.56 + 0.34 * (ny * 0.5 + 0.5), 0.44, 0.94),
      wave: 0.0
    }));

    // Ornamental plated knee collar & ceremonial backward-swept spur (catches chiaroscuro cleanly)
    builder.appendLoftedTube(10, 12, (t) => {
      const flare = 1.0 + 0.55 * Math.sin(t * Math.PI * 0.75);
      return {
        x: 0,
        y: 1.15 - t * 3.8,
        z: 0.15 - t * 0.35,
        rx: 0.74 * flare * (1.0 - t * 0.25),
        rz: 0.88 * flare * (1.0 - t * 0.20),
        zone: 1.0,
        bio: 0.22 * (1.0 - t),
        ao: clampNum(0.52 + 0.34 * (1.0 - t), 0.38, 0.94),
        ridgeAmp: 0.14,
        ridgeFreq: 6.0
      };
    });

    // Swept dorsal knee spur crest (-Z back of knee)
    builder.appendLoftedTube(8, 8, (t) => ({
      x: 0,
      y: 0.55 - t * 2.8,
      z: -0.65 - Math.sin(t * Math.PI * 0.78) * 1.45 - t * 0.65,
      rx: 0.34 * (1.0 - t * 0.82),
      rz: 0.42 * (1.0 - t * 0.80),
      zone: 1.0,
      bio: 0.30 * t,
      ao: 0.74,
      wave: 0.0
    }));

    // Slender sculpted tibial stilt shaft tapering cleanly to ankle
    builder.appendLoftedTube(14, 12, (t) => {
      const r = 0.78 + (0.40 - 0.78) * Math.pow(t, 0.82);
      return {
        x: 0,
        y: -t * rawL2,
        z: 0,
        rx: r,
        rz: r * 1.10,
        zone: t > 0.70 ? 1.0 : 0.0,
        bio: 0.0,
        ao: 0.62 + 0.24 * (1.0 - t),
        ridgeAmp: 0.08,
        ridgeFreq: 4.0
      };
    });
    return builder.toBufferGeometry();
  }

  private buildKneeVeilsGeometry(): THREE.BufferGeometry {
    const builder = new ColossalMeshBuilder();
    // 3 delicate mourning willow tendrils trailing softly behind each ornamental knee collar
    const offsets: Array<{ x: number; z: number; len: number; halfW: number }> = [
      { x: 0.0, z: -1.15, len: 6.6, halfW: 0.28 },
      { x: -0.55, z: -0.85, len: 5.2, halfW: 0.22 },
      { x: 0.55, z: -0.85, len: 5.2, halfW: 0.22 }
    ];

    for (let idx = 0; idx < offsets.length; idx++) {
      const o = offsets[idx];
      const segs = 7;
      const baseV = builder.positions.length / 3;
      const yaw = idx * 0.8;
      const sx = Math.cos(yaw);
      const sz = Math.sin(yaw);

      for (let s = 0; s <= segs; s++) {
        const t = s / segs;
        const cx = o.x * (1.0 + t * 0.35);
        const cy = -0.6 - t * o.len;
        const cz = o.z - t * 0.9;
        const hw = o.halfW * (1.0 - smoothstepNum(0.45, 1.0, t) * 0.88);
        const bio = clampNum(0.32 + 0.68 * t, 0.0, 1.0);
        builder.addVertex(cx - sx * hw, cy, cz - sz * hw, 0, t, 2.24, bio, 0.84, t);
        builder.addVertex(cx + sx * hw, cy, cz + sz * hw, 1, t, 2.24, bio, 0.84, t);
      }

      for (let s = 0; s < segs; s++) {
        const i0 = baseV + s * 2;
        builder.addTriangle(i0, i0 + 1, i0 + 2);
        builder.addTriangle(i0 + 1, i0 + 3, i0 + 2);
      }
    }

    return builder.toBufferGeometry();
  }

  private buildAnkleBellHoofGeometry(): THREE.BufferGeometry {
    const builder = new ColossalMeshBuilder();
    const rawL3 = STRIDER_L3 / STRIDER_SCALE;
    // Ornamental ankle ring
    builder.appendSculptedEllipsoid(0, 0, 0, 0.54, 0.50, 0.56, 8, 10, (_nx, ny, _nz, px, py, pz) => ({
      x: px,
      y: py,
      z: pz,
      zone: 1.0,
      bio: 0.16,
      ao: clampNum(0.56 + 0.32 * (ny * 0.5 + 0.5), 0.44, 0.92),
      wave: 0.0
    }));

    // Slender cannon bone flaring gracefully into a sculpted bell-like ceremonial hoof
    builder.appendLoftedTube(14, 14, (t) => {
      const bellCurve = Math.pow(smoothstepNum(0.42, 1.0, t), 1.55);
      const lipRim = Math.exp(-Math.pow((t - 0.94) / 0.06, 2.0)) * 0.14;
      const r = 0.40 - 0.08 * t + bellCurve * 0.78 + lipRim;
      return {
        x: 0,
        y: -t * rawL3,
        z: bellCurve * 0.18,
        rx: r,
        rz: r * 1.12,
        zone: t > 0.58 ? 0.0 : 1.0,
        bio: t > 0.80 ? 0.22 : 0.0,
        ao: clampNum(0.54 + 0.30 * (1.0 - t * 0.65), 0.40, 0.92),
        ridgeAmp: 0.07 * bellCurve,
        ridgeFreq: 6.0
      };
    });

    // Posterior fetlock joint knob & dewclaw spur
    builder.appendSculptedEllipsoid(0, -rawL3 * 0.42, -0.48, 0.32, 0.38, 0.38, 6, 8, (_nx, ny, _nz, px, py, pz) => ({
      x: px,
      y: py,
      z: pz,
      zone: 1.0,
      bio: 0.12,
      ao: clampNum(0.48 + 0.32 * (ny * 0.5 + 0.5), 0.38, 0.86),
      wave: 0.0
    }));
    builder.appendLoftedTube(5, 6, (t) => ({
      x: 0,
      y: -rawL3 * 0.46 - t * 0.65,
      z: -0.58 - t * 0.46,
      rx: 0.18 * (1.0 - t * 0.72),
      rz: 0.18 * (1.0 - t * 0.72),
      zone: 0.0,
      bio: 0.0,
      ao: 0.52,
      wave: 0.0
    }));

    // Twin cloven front hoof guard plates (+Z forward) with crisp central cleft
    for (const side of [-1, 1]) {
      builder.appendSculptedEllipsoid(
        side * 0.46,
        -rawL3 + 0.48,
        0.74,
        0.34,
        0.50,
        0.54,
        6,
        8,
        (_nx, ny, _nz, px, py, pz) => ({
          x: px,
          y: py,
          z: pz,
          zone: 0.0,
          bio: 0.0,
          ao: clampNum(0.50 + 0.34 * (ny * 0.5 + 0.5), 0.40, 0.88),
          wave: 0.0
        })
      );
    }

    return builder.toBufferGeometry();
  }

  private buildFoothillRoute(playerPos: THREE.Vector3): {
    curve: THREE.CatmullRomCurve3;
    enterDist: number;
    departDist: number;
    debugStartDist: number;
  } {
    const spawn = this.terrainData.spawnPoint;
    const isSegmentDry = (a: THREE.Vector3, b: THREE.Vector3): boolean => {
      for (let k = 1; k <= 6; k++) {
        const t = k / 7;
        const sx = a.x + (b.x - a.x) * t;
        const sz = a.z + (b.z - a.z) * t;
        if (this.terrainData.sampleWaterDepth(sx, sz) > 0.05) {
          return false;
        }
      }
      return true;
    };

    const sampleSectorArc = (
      centerAngle: number,
      sweep: number,
      midRadius: number,
      pointCount: number,
      originX: number,
      originZ: number,
      minPlayerDist: number
    ): { points: THREE.Vector3[]; wetSegments: number; avgDist: number } => {
      const pts: THREE.Vector3[] = [];
      let wetSegments = 0;
      let distSum = 0;
      for (let i = 0; i <= pointCount; i++) {
        const t = i / pointCount;
        const a = centerAngle + (t - 0.5) * sweep;
        const r =
          i === 0 || i === pointCount
            ? Math.min(725.0, midRadius + 150.0)
            : i === 1 || i === pointCount - 1
              ? Math.min(680.0, midRadius + 80.0)
              : midRadius + Math.sin(t * Math.PI * 2.0) * 40.0;
        let cx = originX + Math.cos(a) * r;
        let cz = originZ + Math.sin(a) * r;
        const cRad = Math.hypot(cx, cz);
        if (cRad > 750.0 && cRad > 1e-4) {
          cx = (cx / cRad) * 750.0;
          cz = (cz / cRad) * 750.0;
        }
        const pt = this.findDryFoothillSpot(cx, cz, playerPos, minPlayerDist);
        if (this.terrainData.sampleWaterDepth(pt.x, pt.z) > 0.05) {
          wetSegments += 3;
        }
        if (pts.length > 0 && !isSegmentDry(pts[pts.length - 1], pt)) {
          wetSegments += 1;
        }
        distSum += Math.hypot(pt.x - playerPos.x, pt.z - playerPos.z);
        pts.push(pt);
      }
      return { points: pts, wetSegments, avgDist: distSum / Math.max(1, pts.length) };
    };

    if (this.debugMode) {
      const fwdX = spawn.lookAtX - spawn.x;
      const fwdZ = spawn.lookAtZ - spawn.z;
      const fwdLen = Math.max(1e-4, Math.hypot(fwdX, fwdZ));
      const baseAngle = Math.atan2(fwdZ / fwdLen, fwdX / fwdLen);

      let bestPoints: THREE.Vector3[] | null = null;
      let bestScore = -Infinity;
      const angleOffsets = [-0.55, 0.55, -0.85, 0.85, -0.30, 0.30, -1.2, 1.2, 1.8, -1.8, 2.5, Math.PI];
      for (let oi = 0; oi < angleOffsets.length; oi++) {
        for (const rad of [300.0, 380.0, 460.0]) {
          const cand = sampleSectorArc(
            baseAngle + angleOffsets[oi],
            0.78,
            rad,
            10,
            spawn.x,
            spawn.z,
            210.0
          );
          const viewPref = -Math.abs(angleOffsets[oi]) * 12.0;
          const score = -cand.wetSegments * 250.0 + viewPref - Math.abs(cand.avgDist - 340.0) * 0.08;
          if (score > bestScore) {
            bestScore = score;
            bestPoints = cand.points;
          }
        }
        if (bestScore > -30.0) break;
      }

      const curve = new THREE.CatmullRomCurve3(bestPoints!, false, 'catmullrom', 0.5);
      const len = curve.getLength();
      return {
        curve,
        enterDist: len * 0.14,
        departDist: len * 0.84,
        debugStartDist: len * 0.36
      };
    }

    const baseAngle = this.rng.range(0, Math.PI * 2.0);
    const sweepSign = this.rng.chance(0.5) ? 1.0 : -1.0;
    const sweep = this.rng.range(0.85, 1.25) * sweepSign;
    const midRadius = this.rng.range(310.0, 470.0);

    let bestPoints: THREE.Vector3[] | null = null;
    let bestWet = Infinity;
    for (let s = 0; s < 12; s++) {
      const ang = baseAngle + (s / 12) * Math.PI * 2.0;
      const cand = sampleSectorArc(ang, sweep, midRadius, 12, 0.0, 0.0, 260.0);
      if (cand.wetSegments < bestWet) {
        bestWet = cand.wetSegments;
        bestPoints = cand.points;
      }
      if (bestWet === 0) break;
    }

    const curve = new THREE.CatmullRomCurve3(bestPoints!, false, 'catmullrom', 0.5);
    const len = curve.getLength();
    return {
      curve,
      enterDist: len * 0.16,
      departDist: len * 0.84,
      debugStartDist: len * 0.35
    };
  }

  private findDryFoothillSpot(
    targetX: number,
    targetZ: number,
    playerPos: THREE.Vector3,
    minPlayerDist: number
  ): THREE.Vector3 {
    const maxRouteRadius = 755.0;
    const clampRadial = (x: number, z: number): { x: number; z: number } => {
      const r = Math.hypot(x, z);
      if (r > maxRouteRadius && r > 1e-4) {
        return { x: (x / r) * maxRouteRadius, z: (z / r) * maxRouteRadius };
      }
      return { x, z };
    };

    const clampedStart = clampRadial(targetX, targetZ);
    let bestX = clampedStart.x;
    let bestZ = clampedStart.z;
    let bestScore = -Infinity;

    for (let ring = 0; ring <= 8; ring++) {
      const rad = ring * 36.0;
      const steps = ring === 0 ? 1 : 12;
      for (let s = 0; s < steps; s++) {
        const a = (s / steps) * Math.PI * 2.0;
        const cand = clampRadial(clampedStart.x + Math.cos(a) * rad, clampedStart.z + Math.sin(a) * rad);
        const wx = cand.x;
        const wz = cand.z;
        const dPlayer = Math.hypot(wx - playerPos.x, wz - playerPos.z);
        if (dPlayer < minPlayerDist) continue;
        const depth = this.terrainData.sampleWaterDepth(wx, wz);
        const slope = this.terrainData.sampleSlope(wx, wz);
        const h = this.terrainData.sampleHeight(wx, wz);
        if (depth > 0.05) continue;
        const score = -rad * 0.25 - slope * 80.0 - (h > 85.0 ? (h - 85.0) * 1.5 : 0.0);
        if (score > bestScore) {
          bestScore = score;
          bestX = wx;
          bestZ = wz;
        }
      }
      if (bestScore > -30.0) break;
    }

    const safePt = this.avoidWorldTreePoint(bestX, bestZ, 52.0);
    return new THREE.Vector3(safePt.x, this.terrainData.sampleHeight(safePt.x, safePt.z), safePt.z);
  }

  private computeStrideLead(speed: number): number {
    const stanceFrac = 1.0 - STRIDER_SWING_FRAC;
    const maxSafeReach = (STRIDER_L1 + STRIDER_L2) * 0.94;
    const rawLead = speed * STRIDER_STRIDE_PERIOD * stanceFrac * 0.5;
    return clampNum(rawLead, 0.0, maxSafeReach * 0.40);
  }

  private computeDryFootTarget(leg: StriderLeg, lead: number): THREE.Vector3 {
    const cosY = Math.cos(this.currentYaw);
    const sinY = Math.sin(this.currentYaw);
    const lx = leg.hipLocal.x + leg.sideSign * 0.85 * STRIDER_SCALE;
    const lz = leg.hipLocal.z + lead;
    let wx = this.root.position.x + lx * cosY + lz * sinY;
    let wz = this.root.position.z - lx * sinY + lz * cosY;

    if (this.terrainData.sampleWaterDepth(wx, wz) > 0.15) {
      for (let step = 1; step <= 6; step++) {
        const offset = step * 8.0 * leg.sideSign;
        const tx = wx + offset * cosY;
        const tz = wz - offset * sinY;
        if (this.terrainData.sampleWaterDepth(tx, tz) <= 0.1) {
          wx = tx;
          wz = tz;
          break;
        }
      }
    }

    return new THREE.Vector3(wx, this.terrainData.sampleHeight(wx, wz), wz);
  }

  private initializePoseAtDistance(dist: number): void {
    const u = clampNum(dist / this.routeLength, 0.0, 1.0);
    const uAhead = clampNum((dist + 12.0) / this.routeLength, 0.0, 1.0);
    this.routeCurve.getPointAt(u, this.tmpPos);
    this.routeCurve.getPointAt(uAhead, this.tmpAhead);
    this.applyWorldTreeSteering(this.tmpPos, 52.0);
    this.applyWorldTreeSteering(this.tmpAhead, 52.0);
    this.tmpDir.subVectors(this.tmpAhead, this.tmpPos);
    this.currentYaw = Math.atan2(this.tmpDir.x, this.tmpDir.z);
    this.currentSpeed = STRIDER_SPEED;

    const groundY = this.terrainData.sampleHeight(this.tmpPos.x, this.tmpPos.z);
    this.currentTorsoY = groundY + STRIDER_HIP_HEIGHT;
    this.root.position.set(this.tmpPos.x, this.currentTorsoY, this.tmpPos.z);
    this.root.rotation.set(0, this.currentYaw, 0);
    this.updateEyeStateUniform(this.uniforms, 0.0, {
      phaseOffset: 5.4,
      blinkPeriod: 9.8,
      blinkDuration: 0.56,
      upperLidRest: 0.48,
      pulseRate: 0.55
    });
    this.root.updateMatrixWorld(true);

    const initialLead = this.computeStrideLead(this.currentSpeed) * 0.72;
    for (const leg of this.legs) {
      const target = this.computeDryFootTarget(leg, initialLead);
      leg.plantWorld.copy(target);
      leg.nextWorld.copy(target);
      leg.catchupStart.copy(target);
      leg.catchupActive = false;
      leg.catchupT = 0;
    }
    this.solveAllLegsIK(0);
  }

  protected onUpdateSpecies(
    dt: number,
    elapsedTime: number,
    _playerPos: THREE.Vector3
  ): void {
    this.strideClock += dt;
    this.uniforms.uAnimPhase.value = this.strideClock;
    this.veilUniforms.uAnimPhase.value = this.strideClock;
    this.updateEyeStateUniform(this.uniforms, elapsedTime, {
      phaseOffset: 5.4,
      blinkPeriod: 9.8,
      blinkDuration: 0.56,
      upperLidRest: 0.48,
      pulseRate: 0.55
    });

    const speedFactor = this.state === 'gazing' ? 0.28 : 1.0;
    const targetSpeed = STRIDER_SPEED * speedFactor;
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
    const uAhead = clampNum((this.routeDistance + 16.0) / this.routeLength, 0.0, 1.0);
    this.routeCurve.getPointAt(u, this.tmpPos);
    this.routeCurve.getPointAt(uAhead, this.tmpAhead);
    this.applyWorldTreeSteering(this.tmpPos, 52.0);
    this.applyWorldTreeSteering(this.tmpAhead, 52.0);
    this.tmpDir.subVectors(this.tmpAhead, this.tmpPos);

    if (Math.hypot(this.tmpDir.x, this.tmpDir.z) > 1e-4) {
      const targetYaw = Math.atan2(this.tmpDir.x, this.tmpDir.z);
      this.currentYaw = lerpAngleRad(
        this.currentYaw,
        targetYaw,
        1.0 - Math.exp(-dt * 1.45)
      );
    }

    const groundY = this.terrainData.sampleHeight(this.tmpPos.x, this.tmpPos.z);
    const walkBob = Math.sin(this.strideClock * ((Math.PI * 4.0) / STRIDER_STRIDE_PERIOD)) * 0.50 * STRIDER_SCALE;
    const targetY = groundY + STRIDER_HIP_HEIGHT + walkBob;
    this.currentTorsoY += (targetY - this.currentTorsoY) * (1.0 - Math.exp(-dt * 2.2));

    this.root.position.set(this.tmpPos.x, this.currentTorsoY, this.tmpPos.z);
    this.root.rotation.set(0, this.currentYaw, 0);
    this.torsoPivot.rotation.z = Math.sin(this.strideClock * ((Math.PI * 2.0) / STRIDER_STRIDE_PERIOD)) * 0.022;

    // Continuous GPU neck bend + full-range ~112 deg broadside gaze tracking
    const gazeYaw = this.gazeYawOffset * this.gazeWeight;
    const gazePitch = this.gazePitchOffset * this.gazeWeight;
    const neckYaw = gazeYaw * 0.72;
    const neckPitch = 0.09 - gazePitch * 0.42;
    const swayAmp = 1.0 - this.gazeWeight * 0.65;
    this.uniforms.uNeckGaze.value.set(neckYaw, neckPitch, this.strideClock, swayAmp);
    this.veilUniforms.uNeckGaze.value.set(neckYaw, neckPitch, this.strideClock, swayAmp);

    const swayX = Math.cos(this.strideClock * 0.42 - 2.2) * 0.72 * swayAmp;
    const swayZ = Math.sin(this.strideClock * 0.68 - 2.8) * 1.15 * swayAmp;
    const rx0 = STRIDER_NECK_TIP_REL.x + swayX;
    const ry0 = STRIDER_NECK_TIP_REL.y;
    const rz0 = STRIDER_NECK_TIP_REL.z + swayZ;

    const cx = Math.cos(neckPitch);
    const sx = Math.sin(neckPitch);
    const cy = Math.cos(neckYaw);
    const sy = Math.sin(neckYaw);
    const ry1 = ry0 * cx - rz0 * sx;
    const rz1 = ry0 * sx + rz0 * cx;
    const rx2 = rx0 * cy + rz1 * sy;
    const rz2 = -rx0 * sy + rz1 * cy;

    this.headPivot.position.set(
      STRIDER_NECK_BASE.x + rx2,
      STRIDER_NECK_BASE.y + ry1,
      STRIDER_NECK_BASE.z + rz2
    );
    // Neck + head rotations combine cleanly to align directly with the player
    this.headPivot.rotation.set(
      neckPitch - gazePitch * 0.58 + 0.08 * (1.0 - this.gazeWeight),
      neckYaw + gazeYaw * 0.28,
      0,
      'YXZ'
    );

    this.root.updateMatrixWorld(true);
    this.solveAllLegsIK(dt);

    if (this.state === 'departing') {
      const rFromCenter = Math.hypot(this.root.position.x, this.root.position.z);
      if (this.routeDistance >= this.routeLength * 0.995 || rFromCenter > 820.0) {
        this.markDisposed();
      }
    }
  }

  private solveAllLegsIK(dt: number): void {
    const swingFrac = STRIDER_SWING_FRAC;
    const cycle = this.strideClock / STRIDER_STRIDE_PERIOD;
    const strideLead = this.computeStrideLead(this.currentSpeed);
    const maxSafeReach = (STRIDER_L1 + STRIDER_L2) * 0.94;
    const swingLiftHeight = STRIDER_L3 * 0.54;
    const catchupDuration = 1.65;
    const forwardX = Math.sin(this.currentYaw);
    const forwardZ = Math.cos(this.currentYaw);

    this.torsoPivot.getWorldQuaternion(this.tmpTorsoWorldQuat);

    for (const leg of this.legs) {
      const phase = (cycle + leg.phaseOffset) % 1.0;
      const isSwing = phase < swingFrac;

      if (isSwing && !leg.wasSwinging) {
        leg.catchupActive = false;
        leg.catchupT = 0;
        const target = this.computeDryFootTarget(leg, strideLead);
        leg.nextWorld.copy(target);
      } else if (!isSwing && leg.wasSwinging) {
        leg.plantWorld.copy(leg.nextWorld);
      }
      leg.wasSwinging = isSwing;

      // Smooth step-catchup if a stance hoof falls behind during speed transitions
      if (!isSwing && dt > 0) {
        if (leg.catchupActive) {
          leg.catchupT = Math.min(1.0, leg.catchupT + dt / catchupDuration);
          if (leg.catchupT >= 1.0) {
            leg.plantWorld.copy(leg.nextWorld);
            leg.catchupActive = false;
          }
        } else {
          leg.hipPivot.getWorldPosition(this.tmpHipWorld);
          const horizDist = Math.hypot(
            leg.plantWorld.x - this.tmpHipWorld.x,
            leg.plantWorld.z - this.tmpHipWorld.z
          );
          if (horizDist > maxSafeReach * 0.62) {
            const target = this.computeDryFootTarget(leg, strideLead);
            leg.catchupStart.copy(leg.plantWorld);
            leg.nextWorld.copy(target);
            leg.catchupActive = true;
            leg.catchupT = 0;
          }
        }
      }

      if (isSwing) {
        const s = smoothstepNum(0.0, 1.0, phase / swingFrac);
        const lift = Math.pow(Math.sin(s * Math.PI), 1.15) * swingLiftHeight;
        this.tmpFootWorld.lerpVectors(leg.plantWorld, leg.nextWorld, s);
        this.tmpFootWorld.y += lift;
      } else if (leg.catchupActive) {
        const s = smoothstepNum(0.0, 1.0, leg.catchupT);
        const lift = Math.pow(Math.sin(s * Math.PI), 1.15) * swingLiftHeight * 0.78;
        this.tmpFootWorld.lerpVectors(leg.catchupStart, leg.nextWorld, s);
        this.tmpFootWorld.y += lift;
      } else {
        this.tmpFootWorld.copy(leg.plantWorld);
      }

      // Ankle target above bell hoof with gentle ~22 deg digitigrade sweep along sagittal plane
      this.tmpAnkleWorld.set(
        this.tmpFootWorld.x - forwardX * (STRIDER_L3 * 0.37),
        this.tmpFootWorld.y + STRIDER_L3 * 0.93,
        this.tmpFootWorld.z - forwardZ * (STRIDER_L3 * 0.37)
      );

      leg.hipPivot.getWorldPosition(this.tmpHipWorld);
      this.tmpBendDir
        .set(leg.sideSign * 0.16, 0.10, 0.98)
        .applyQuaternion(this.tmpTorsoWorldQuat)
        .normalize();

      solveTwoBoneIK(
        this.tmpHipWorld,
        this.tmpAnkleWorld,
        STRIDER_L1,
        STRIDER_L2,
        this.tmpBendDir,
        this.tmpKneeWorld
      );

      // Twist-free orthonormal upper-leg alignment (hipPivot -> kneeWorld)
      this.tmpParentInvQuat.copy(this.tmpTorsoWorldQuat).invert();
      this.tmpTargetDir
        .subVectors(this.tmpKneeWorld, this.tmpHipWorld)
        .normalize()
        .applyQuaternion(this.tmpParentInvQuat);
      this.tmpForwardHint.set(leg.sideSign * 0.14, 0.0, 1.0).normalize();
      alignBoneDownOrthonormal(this.tmpTargetDir, this.tmpForwardHint, this.tmpRotQuat);
      leg.hipPivot.quaternion.copy(this.tmpRotQuat);
      leg.hipPivot.updateMatrixWorld(true);

      // Twist-free orthonormal shin & ornamental knee collar alignment (kneePivot -> ankleWorld)
      leg.hipPivot.getWorldQuaternion(this.tmpParentInvQuat).invert();
      this.tmpTargetDir
        .subVectors(this.tmpAnkleWorld, this.tmpKneeWorld)
        .normalize()
        .applyQuaternion(this.tmpParentInvQuat);
      this.tmpForwardHint
        .set(leg.sideSign * 0.12, 0.0, 1.0)
        .applyQuaternion(this.tmpTorsoWorldQuat)
        .applyQuaternion(this.tmpParentInvQuat)
        .normalize();
      alignBoneDownOrthonormal(this.tmpTargetDir, this.tmpForwardHint, this.tmpRotQuat);
      leg.kneePivot.quaternion.copy(this.tmpRotQuat);
      leg.kneePivot.updateMatrixWorld(true);

      // Twist-free orthonormal bell-hoof alignment (anklePivot -> footWorld, hooves always face forward)
      leg.kneePivot.getWorldQuaternion(this.tmpParentInvQuat).invert();
      this.tmpTargetDir
        .subVectors(this.tmpFootWorld, this.tmpAnkleWorld)
        .normalize()
        .applyQuaternion(this.tmpParentInvQuat);
      this.tmpForwardHint
        .set(leg.sideSign * 0.08, 0.0, 1.0)
        .applyQuaternion(this.tmpTorsoWorldQuat)
        .applyQuaternion(this.tmpParentInvQuat)
        .normalize();
      alignBoneDownOrthonormal(this.tmpTargetDir, this.tmpForwardHint, this.tmpRotQuat);
      leg.anklePivot.quaternion.copy(this.tmpRotQuat);
    }
  }

  public getHeadPosition(out = new THREE.Vector3()): THREE.Vector3 {
    this.headPivot.getWorldPosition(this.tmpHeadWorld);
    return out.copy(this.tmpHeadWorld);
  }

  public getFocusTargetPosition(out = new THREE.Vector3()): THREE.Vector3 {
    this.tmpFocusLocal
      .copy(STRIDER_NECK_BASE)
      .addScaledVector(STRIDER_NECK_TIP_REL, 0.42);
    out.copy(this.tmpFocusLocal);
    this.bodyVisualGroup.localToWorld(out);
    return out;
  }

  public override getWorldCullingSphere(out = this.cullingSphere): THREE.Sphere {
    this.torsoPivot.getWorldPosition(this.tmpPos);
    this.tmpPos.y += 10.0;
    this.getHeadPosition(this.tmpHeadWorld);
    out.center.copy(this.tmpPos);
    out.radius = Math.max(195.0, out.center.distanceTo(this.tmpHeadWorld) + 65.0);
    return out;
  }
}
