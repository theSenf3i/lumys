import * as THREE from 'three';
import {
  ColossalBase,
  ColossalMeshBuilder,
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
  wasSwinging: boolean;
}

const STRIDER_HIP_HEIGHT = 43.2;
const STRIDER_L1 = 18.0;
const STRIDER_L2 = 22.0;
const STRIDER_L3 = 7.4;
const STRIDER_STRIDE_PERIOD = 10.5;
const STRIDER_STRIDE_LEN = 22.0;
const STRIDER_SPEED = 2.15;

const STRIDER_NECK_BASE = new THREE.Vector3(0, 2.6, 4.6);
const STRIDER_NECK_TIP_REL = new THREE.Vector3(0, 28.5, 1.4);

export class TallStrider extends ColossalBase {
  private readonly uniforms: ColossalUniforms;
  private readonly torsoPivot: THREE.Group;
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
  private readonly tmpParentInvQuat = new THREE.Quaternion();
  private readonly tmpRotQuat = new THREE.Quaternion();
  private readonly downVec = new THREE.Vector3(0, -1, 0);

  constructor(context: ColossalSpawnContext) {
    super(context, 'tall_strider', 44.0);
    this.maxGazeYaw = 0.95;
    this.maxGazePitch = 0.36;
    this.roamingTimeRemaining = context.debugMode
      ? 220.0
      : this.rng.range(130.0, 185.0);

    const matBundle = createColossalMaterial(context.shared, {
      speciesIndex: 2.0,
      glowHueMix: 0.25,
      side: THREE.FrontSide,
      transparent: false,
      depthWrite: true
    });
    const material = this.trackMaterial(matBundle.material);
    this.uniforms = matBundle.uniforms;

    this.torsoPivot = new THREE.Group();
    this.root.add(this.torsoPivot);

    const torsoAndNeckMesh = new THREE.Mesh(
      this.trackGeometry(this.buildTorsoAndNeckGeometry()),
      material
    );
    torsoAndNeckMesh.frustumCulled = false;
    this.torsoPivot.add(torsoAndNeckMesh);

    this.headPivot = new THREE.Group();
    this.headPivot.position.copy(STRIDER_NECK_BASE).add(STRIDER_NECK_TIP_REL);
    this.torsoPivot.add(this.headPivot);

    const headMesh = new THREE.Mesh(
      this.trackGeometry(this.buildHeadGeometry()),
      material
    );
    headMesh.frustumCulled = false;
    this.headPivot.add(headMesh);

    // 4 elongated 3-segment legs nestled organically into hip/shoulder flanks
    const legSpecs: Array<{
      sideSign: number;
      foreSign: number;
      phaseOffset: number;
      x: number;
      z: number;
    }> = [
      { sideSign: -1, foreSign: 1, phaseOffset: 0.0, x: -1.95, z: 3.8 },
      { sideSign: 1, foreSign: 1, phaseOffset: 0.5, x: 1.95, z: 3.8 },
      { sideSign: -1, foreSign: -1, phaseOffset: 0.75, x: -1.85, z: -3.8 },
      { sideSign: 1, foreSign: -1, phaseOffset: 0.25, x: 1.85, z: -3.8 }
    ];

    const thighGeom = this.trackGeometry(this.buildLegSegmentGeometry(STRIDER_L1, 1.18, 0.78));
    const shinGeom = this.trackGeometry(this.buildLegSegmentGeometry(STRIDER_L2, 0.76, 0.40));
    const ankleGeom = this.trackGeometry(this.buildAnkleHoofGeometry());

    for (const spec of legSpecs) {
      const hipPivot = new THREE.Group();
      hipPivot.position.set(spec.x, 0.25, spec.z);
      this.torsoPivot.add(hipPivot);

      const thighMesh = new THREE.Mesh(thighGeom, material);
      hipPivot.add(thighMesh);

      const kneePivot = new THREE.Group();
      kneePivot.position.set(0, -STRIDER_L1, 0);
      hipPivot.add(kneePivot);

      const shinMesh = new THREE.Mesh(shinGeom, material);
      kneePivot.add(shinMesh);

      const anklePivot = new THREE.Group();
      anklePivot.position.set(0, -STRIDER_L2, 0);
      kneePivot.add(anklePivot);

      const ankleMesh = new THREE.Mesh(ankleGeom, material);
      anklePivot.add(ankleMesh);

      this.legs.push({
        sideSign: spec.sideSign,
        foreSign: spec.foreSign,
        phaseOffset: spec.phaseOffset,
        hipLocal: new THREE.Vector3(spec.x, 0.25, spec.z),
        hipPivot,
        kneePivot,
        anklePivot,
        plantWorld: new THREE.Vector3(),
        nextWorld: new THREE.Vector3(),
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
    // Continuous C2-smooth spine from pelvis/tail tip through broad shoulders up to head socket
    const spineCurve = new THREE.CatmullRomCurve3(
      [
        new THREE.Vector3(0, 0.1, -6.2),
        new THREE.Vector3(0, 0.35, -3.2),
        new THREE.Vector3(0, 0.85, 0.8),
        new THREE.Vector3(0, 1.65, 3.6),
        STRIDER_NECK_BASE.clone(),
        new THREE.Vector3(0, 11.4, 6.2),
        new THREE.Vector3(0, 21.4, 5.4),
        STRIDER_NECK_BASE.clone().add(STRIDER_NECK_TIP_REL)
      ],
      false,
      'catmullrom',
      0.5
    );

    const ptTmp = new THREE.Vector3();
    builder.appendLoftedTube(48, 18, (t) => {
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
      if (!isNeck) {
        const zNorm = clampNum((ptTmp.z + 6.2) / 10.8, 0.0, 1.0);
        const bodyArch = Math.sin(Math.pow(zNorm, 0.72) * Math.PI * 0.88);
        const pelvisFlare = 0.52 * Math.exp(-Math.pow((zNorm - 0.22) / 0.16, 2.0));
        const shoulderFlare = 0.75 * Math.exp(-Math.pow((zNorm - 0.82) / 0.17, 2.0));
        rx = 0.30 + 2.15 * bodyArch + pelvisFlare + shoulderFlare;
        rz = rx * (1.16 - 0.06 * smoothstepNum(0.75, 1.0, zNorm));
        matZone = zNorm > 0.25 && zNorm < 0.85 ? 0.45 : 0.0;
        bio = 0.28 * smoothstepNum(0.20, 0.85, zNorm);
        ridgeAmp = 0.06 * Math.sin(zNorm * Math.PI);
      } else {
        // Seamlessly continue from zNorm = 1.0 radius (~1.42) up to head socket (~0.62)
        const baseR = 1.42;
        rx = baseR * (1.0 - 0.56 * w);
        rz = rx * 1.10;
        matZone = 0.0;
        bio = 0.68 * smoothstepNum(0.12, 0.88, w);
        ridgeAmp = 0.04;
      }

      return {
        x: ptTmp.x,
        y: ptTmp.y,
        z: ptTmp.z,
        rx,
        rz,
        zone: matZone,
        bio,
        ao: clampNum(0.66 + 0.26 * (0.5 + 0.5 * w), 0.55, 0.96),
        wave: w,
        ridgeAmp,
        ridgeFreq: 4.0
      };
    });

    return builder.toBufferGeometry();
  }

  private buildHeadGeometry(): THREE.BufferGeometry {
    const builder = new ColossalMeshBuilder();
    // Serene elongated crested head with rounded base fairing overlapping neck tip
    builder.appendSculptedEllipsoid(0, 0.45, 1.15, 1.02, 1.12, 2.85, 12, 14, (_nx, ny, nz, px, py, pz) => {
      const snoutTaper = nz > 0.2 ? 1.0 - 0.38 * (nz - 0.2) : 1.0;
      const crownLift = nz < -0.15 && ny > 0.15 ? 0.82 : 0.0;
      return {
        x: px * snoutTaper,
        y: py + crownLift,
        z: pz,
        zone: ny > 0.35 ? 1.0 : 0.0,
        bio: nz > 0.35 && ny > 0.15 ? 0.32 : 0.0,
        ao: clampNum(0.60 + 0.35 * (ny * 0.5 + 0.5), 0.46, 0.98),
        wave: 0.0
      };
    });

    // Twin swept-back 6.5m luminous auricular crest plumes
    for (const side of [-1, 1]) {
      builder.appendLoftedTube(10, 8, (t) => ({
        x: side * (0.65 + t * 1.45),
        y: 1.10 + Math.sin(t * Math.PI * 0.7) * 1.25 - t * 0.6,
        z: -0.5 - t * 6.2,
        rx: 0.32 * (1.0 - t * 0.85),
        rz: 0.22 * (1.0 - t * 0.82),
        zone: 2.0,
        bio: 0.22 + 0.68 * t,
        ao: 0.88,
        wave: t
      }));
    }

    // Serene calm eyes
    for (const side of [-1, 1]) {
      builder.appendSculptedEllipsoid(side * 0.76, 0.55, 1.85, 0.23, 0.21, 0.27, 6, 8, (_nx, _ny, _nz, px, py, pz) => ({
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

  private buildLegSegmentGeometry(length: number, r0: number, r1: number): THREE.BufferGeometry {
    const builder = new ColossalMeshBuilder();
    builder.appendSculptedEllipsoid(0, 0, 0, r0 * 1.03, r0 * 1.02, r0 * 1.03, 8, 10);
    builder.appendLoftedTube(10, 10, (t) => ({
      x: 0,
      y: -t * length,
      z: 0,
      rx: r0 + (r1 - r0) * t,
      rz: (r0 + (r1 - r0) * t) * 1.06,
      zone: t > 0.65 ? 1.0 : 0.0,
      bio: 0.0,
      ao: 0.64 + 0.24 * (1.0 - t),
      ridgeAmp: 0.05,
      ridgeFreq: 4.0
    }));
    return builder.toBufferGeometry();
  }

  private buildAnkleHoofGeometry(): THREE.BufferGeometry {
    const builder = new ColossalMeshBuilder();
    builder.appendSculptedEllipsoid(0, 0, 0, 0.44, 0.44, 0.44, 8, 10);
    builder.appendLoftedTube(10, 10, (t) => {
      // Slender cannon bone tapering gently into a compact cushioned hoof pad
      const flare = smoothstepNum(0.80, 1.0, t) * 0.42;
      const r = 0.40 - 0.11 * t + flare;
      return {
        x: 0,
        y: -t * STRIDER_L3,
        z: 0,
        rx: r,
        rz: r * 1.08,
        zone: t > 0.75 ? 0.0 : 1.0,
        bio: 0.0,
        ao: 0.58 + 0.25 * (1.0 - t)
      };
    });
    // 3 compact sculpted toes flush with cushioned hoof pad
    for (let toe = 0; toe < 3; toe++) {
      const a = (toe - 1) * 0.62;
      builder.appendSculptedEllipsoid(
        Math.sin(a) * 0.62,
        -STRIDER_L3 + 0.26,
        Math.cos(a) * 0.72,
        0.28,
        0.26,
        0.48,
        6,
        8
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

    // Randomized misty foothill route staying on continuous dry terrain inside r <= 780m
    const baseAngle = this.rng.range(0, Math.PI * 2.0);
    const sweepSign = this.rng.chance(0.5) ? 1.0 : -1.0;
    const sweep = this.rng.range(0.85, 1.25) * sweepSign;
    const midRadius = this.rng.range(310.0, 470.0);

    let bestPoints: THREE.Vector3[] | null = null;
    let bestWet = Infinity;
    for (let s = 0; s < 12; s++) {
      const ang = baseAngle + (s / 12) * Math.PI * 2.0;
      const cand = sampleSectorArc(ang, sweep, midRadius, 12, 0.0, 0.0, 220.0);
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

    return new THREE.Vector3(bestX, this.terrainData.sampleHeight(bestX, bestZ), bestZ);
  }

  private computeDryFootTarget(leg: StriderLeg, lead: number): THREE.Vector3 {
    const cosY = Math.cos(this.currentYaw);
    const sinY = Math.sin(this.currentYaw);
    const lx = leg.hipLocal.x + leg.sideSign * 0.65;
    const lz = leg.hipLocal.z + lead;
    let wx = this.root.position.x + lx * cosY + lz * sinY;
    let wz = this.root.position.z - lx * sinY + lz * cosY;

    // Nudge laterally onto dry ground if a step lands in water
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
    this.tmpDir.subVectors(this.tmpAhead, this.tmpPos);
    this.currentYaw = Math.atan2(this.tmpDir.x, this.tmpDir.z);

    const groundY = this.terrainData.sampleHeight(this.tmpPos.x, this.tmpPos.z);
    this.currentTorsoY = groundY + STRIDER_HIP_HEIGHT;
    this.root.position.set(this.tmpPos.x, this.currentTorsoY, this.tmpPos.z);
    this.root.rotation.set(0, this.currentYaw, 0);
    this.root.updateMatrixWorld(true);

    for (const leg of this.legs) {
      const target = this.computeDryFootTarget(leg, STRIDER_STRIDE_LEN * 0.35);
      leg.plantWorld.copy(target);
      leg.nextWorld.copy(target);
    }
    this.solveAllLegsIK();
  }

  protected onUpdateSpecies(
    dt: number,
    _elapsedTime: number,
    _playerPos: THREE.Vector3
  ): void {
    this.strideClock += dt;
    this.uniforms.uAnimPhase.value = this.strideClock;

    const speedFactor = this.state === 'gazing' ? 0.32 : 1.0;
    this.routeDistance += STRIDER_SPEED * speedFactor * dt;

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
    const walkBob = Math.sin(this.strideClock * (Math.PI * 4.0 / STRIDER_STRIDE_PERIOD)) * 0.55;
    const targetY = groundY + STRIDER_HIP_HEIGHT + walkBob;
    this.currentTorsoY += (targetY - this.currentTorsoY) * (1.0 - Math.exp(-dt * 2.2));

    this.root.position.set(this.tmpPos.x, this.currentTorsoY, this.tmpPos.z);
    this.root.rotation.set(0, this.currentYaw, 0);
    this.torsoPivot.rotation.z = Math.sin(this.strideClock * (Math.PI * 2.0 / STRIDER_STRIDE_PERIOD)) * 0.025;

    // Update continuous GPU neck bend uniform & mirror exact tip position onto headPivot
    const neckYaw = this.gazeYawOffset * this.gazeWeight * 0.82;
    const neckPitch = -this.gazePitchOffset * this.gazeWeight * 0.72;
    const swayAmp = 1.0 - this.gazeWeight * 0.55;
    this.uniforms.uNeckGaze.value.set(neckYaw, neckPitch, this.strideClock, swayAmp);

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
    this.headPivot.rotation.set(
      neckPitch - this.gazePitchOffset * this.gazeWeight * 0.25 + 0.05,
      neckYaw + this.gazeYawOffset * this.gazeWeight * 0.20,
      0,
      'YXZ'
    );

    this.root.updateMatrixWorld(true);
    this.solveAllLegsIK();

    if (this.state === 'departing') {
      const rFromCenter = Math.hypot(this.root.position.x, this.root.position.z);
      if (this.routeDistance >= this.routeLength * 0.995 || rFromCenter > 820.0) {
        this.markDisposed();
      }
    }
  }

  private solveAllLegsIK(): void {
    const swingFrac = 0.28;
    const cycle = this.strideClock / STRIDER_STRIDE_PERIOD;
    const forwardX = Math.sin(this.currentYaw);
    const forwardZ = Math.cos(this.currentYaw);

    for (const leg of this.legs) {
      const phase = (cycle + leg.phaseOffset) % 1.0;
      const isSwing = phase < swingFrac;

      if (isSwing && !leg.wasSwinging) {
        const target = this.computeDryFootTarget(leg, STRIDER_STRIDE_LEN * 0.56);
        leg.nextWorld.copy(target);
      } else if (!isSwing && leg.wasSwinging) {
        leg.plantWorld.copy(leg.nextWorld);
      }
      leg.wasSwinging = isSwing;

      if (isSwing) {
        const s = smoothstepNum(0.0, 1.0, phase / swingFrac);
        const lift = Math.pow(Math.sin(s * Math.PI), 1.15) * 3.8;
        this.tmpFootWorld.lerpVectors(leg.plantWorld, leg.nextWorld, s);
        this.tmpFootWorld.y += lift;
      } else {
        // Locked world-space stance (zero ground sliding)
        this.tmpFootWorld.copy(leg.plantWorld);
      }

      // Ankle target above hoof with gentle ~22 deg digitigrade sweep along sagittal plane
      this.tmpAnkleWorld.set(
        this.tmpFootWorld.x - forwardX * (STRIDER_L3 * 0.37),
        this.tmpFootWorld.y + STRIDER_L3 * 0.93,
        this.tmpFootWorld.z - forwardZ * (STRIDER_L3 * 0.37)
      );

      leg.hipPivot.getWorldPosition(this.tmpHipWorld);
      // Forward knee bend hint
      this.tmpBendDir
        .set(leg.sideSign * 0.14, 0.12, 0.98)
        .applyQuaternion(this.root.quaternion)
        .normalize();

      solveTwoBoneIK(
        this.tmpHipWorld,
        this.tmpAnkleWorld,
        STRIDER_L1,
        STRIDER_L2,
        this.tmpBendDir,
        this.tmpKneeWorld
      );

      // Aim hipPivot -> kneeWorld
      this.torsoPivot.getWorldQuaternion(this.tmpParentInvQuat).invert();
      this.tmpTargetDir
        .subVectors(this.tmpKneeWorld, this.tmpHipWorld)
        .normalize()
        .applyQuaternion(this.tmpParentInvQuat);
      this.tmpRotQuat.setFromUnitVectors(this.downVec, this.tmpTargetDir);
      leg.hipPivot.quaternion.copy(this.tmpRotQuat);
      leg.hipPivot.updateMatrixWorld(true);

      // Aim kneePivot -> ankleWorld
      leg.hipPivot.getWorldQuaternion(this.tmpParentInvQuat).invert();
      this.tmpTargetDir
        .subVectors(this.tmpAnkleWorld, this.tmpKneeWorld)
        .normalize()
        .applyQuaternion(this.tmpParentInvQuat);
      this.tmpRotQuat.setFromUnitVectors(this.downVec, this.tmpTargetDir);
      leg.kneePivot.quaternion.copy(this.tmpRotQuat);
      leg.kneePivot.updateMatrixWorld(true);

      // Aim anklePivot -> footWorld
      leg.kneePivot.getWorldQuaternion(this.tmpParentInvQuat).invert();
      this.tmpTargetDir
        .subVectors(this.tmpFootWorld, this.tmpAnkleWorld)
        .normalize()
        .applyQuaternion(this.tmpParentInvQuat);
      this.tmpRotQuat.setFromUnitVectors(this.downVec, this.tmpTargetDir);
      leg.anklePivot.quaternion.copy(this.tmpRotQuat);
    }
  }

  public getHeadPosition(out = new THREE.Vector3()): THREE.Vector3 {
    this.headPivot.getWorldPosition(this.tmpHeadWorld);
    return out.copy(this.tmpHeadWorld);
  }

  public getFocusTargetPosition(out = new THREE.Vector3()): THREE.Vector3 {
    // Target mid-neck / shoulder vista for grand framing
    this.tmpFocusLocal
      .copy(STRIDER_NECK_BASE)
      .addScaledVector(STRIDER_NECK_TIP_REL, 0.42);
    out.copy(this.tmpFocusLocal);
    this.torsoPivot.localToWorld(out);
    return out;
  }
}
