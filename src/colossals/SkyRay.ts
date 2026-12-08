import * as THREE from 'three';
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

const SKYRAY_HALF_SPAN = 52.0;
const SKYRAY_SCALE = 4.30;
const SKYRAY_SPEED = 11.2;
const SKYRAY_WAVE_RATE = 0.85;

export class SkyRay extends ColossalBase {
  private readonly uniforms: ColossalUniforms;
  private readonly bodyPivot: THREE.Group;
  private readonly headPivot: THREE.Group;

  private readonly routeCurve: THREE.CatmullRomCurve3;
  private readonly routeLength: number;
  private routeDistance = 0;
  private readonly enterEndDistance: number;
  private readonly departStartDistance: number;

  private animPhase = 0;
  private currentYaw = 0;
  private currentPitch = 0;
  private currentRoll = 0;
  private departTimer = 0;
  private enterTimer = 0;
  private fadeAlpha = 1.0;
  private mistVeil = 0.0;

  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpAhead = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpHeadWorld = new THREE.Vector3();
  private readonly tmpCullCenter = new THREE.Vector3();

  constructor(context: ColossalSpawnContext) {
    super(context, 'sky_ray', 240.0);
    this.canGaze = false;
    this.maxGazeYaw = 0.0;
    this.maxGazePitch = 0.0;
    this.setRoamingDuration(
      context.debugMode ? 145.0 : this.rng.range(46.0, 68.0)
    );

    const matBundle = createColossalMaterial(context.shared, {
      speciesIndex: 1.0,
      glowHueMix: 0.12,
      side: THREE.DoubleSide,
      transparent: true,
      depthWrite: true
    });
    const material = this.trackMaterial(matBundle.material);
    this.uniforms = matBundle.uniforms;

    this.bodyPivot = new THREE.Group();
    this.bodyPivot.scale.setScalar(SKYRAY_SCALE);
    this.root.add(this.bodyPivot);

    const wingBodyMesh = new THREE.Mesh(
      this.trackGeometry(this.buildWingAndBodyGeometry()),
      material
    );
    wingBodyMesh.renderOrder = 0;
    wingBodyMesh.frustumCulled = false;
    this.bodyPivot.add(wingBodyMesh);

    const tailMesh = new THREE.Mesh(
      this.trackGeometry(this.buildTrailingFilamentsGeometry()),
      material
    );
    tailMesh.renderOrder = 0;
    tailMesh.frustumCulled = false;
    this.bodyPivot.add(tailMesh);

    this.headPivot = new THREE.Group();
    this.headPivot.position.set(0, 0.3, 18.2);
    this.bodyPivot.add(this.headPivot);

    const headMesh = new THREE.Mesh(
      this.trackGeometry(this.buildHeadAndCephalicLobesGeometry()),
      material
    );
    headMesh.renderOrder = 0;
    headMesh.frustumCulled = false;
    this.headPivot.add(headMesh);

    const route = this.buildSkyRoute(context.playerPos);
    this.routeCurve = route.curve;
    this.routeLength = Math.max(300.0, this.routeCurve.getLength());
    this.enterEndDistance = route.enterDist;
    this.departStartDistance = route.departDist;

    if (this.debugMode) {
      this.state = 'roaming';
      this.routeDistance = route.debugStartDist;
      this.fadeAlpha = 1.0;
      this.mistVeil = 0.0;
    } else {
      this.state = 'entering';
      this.routeDistance = 0.0;
      this.fadeAlpha = 0.0;
      this.mistVeil = 0.88;
    }

    this.uniforms.uFadeAlpha.value = this.fadeAlpha;
    this.uniforms.uMistVeil.value = this.mistVeil;
    this.initializePoseAtDistance(this.routeDistance);
  }

  private buildWingAndBodyGeometry(): THREE.BufferGeometry {
    const builder = new ColossalMeshBuilder();
    const spanSteps = 44; // -22 .. +22 mirrored cleanly across x = 0
    const chordSteps = 18;
    const baseVert = builder.positions.length / 3;
    const stride = chordSteps + 1;

    for (let ix = 0; ix <= spanSteps; ix++) {
      const signedS = (ix / spanSteps) * 2.0 - 1.0; // -1..+1
      const s = Math.abs(signedS);
      const x = signedS * SKYRAY_HALF_SPAN;

      const zLead = 19.2 - 25.5 * Math.pow(s, 1.52);
      const zTrail = -17.0 - 5.2 * Math.sin(s * Math.PI * 1.15) + 7.8 * Math.pow(s, 2.2);
      const chordLen = Math.max(2.6, zLead - zTrail);

      const coreHeight = 2.65 * Math.exp(-s * s * 14.0) + 0.55 * (1.0 - s * 0.88);
      const dorsalCrest = 1.25 * Math.exp(-s * s * 65.0);

      for (let iz = 0; iz <= chordSteps; iz++) {
        const chordNorm = iz / chordSteps; // 0 = leading edge, 1 = trailing edge
        const z = zLead - chordNorm * chordLen;

        // Smooth manta airfoil camber: rounded leading edge tapering to razor-thin translucent trailing membrane
        const thicknessProfile =
          Math.sin(Math.pow(chordNorm, 0.58) * Math.PI) * (1.0 - chordNorm * 0.55);
        const halfThick = Math.max(0.06, coreHeight * thicknessProfile);
        const yDorsal = halfThick + dorsalCrest * Math.sin(chordNorm * Math.PI);
        const yVentral = -halfThick * 0.65;

        // Smooth continuous translucent outer & trailing membrane gradient (Kappa material harmony)
        const membraneMask =
          smoothstepNum(0.24, 0.90, chordNorm) * smoothstepNum(0.10, 0.78, s) +
          smoothstepNum(0.72, 0.98, chordNorm) * 0.45;
        const matZone = clampNum(smoothstepNum(0.14, 0.88, membraneMask) * 2.0, 0.0, 2.0);

        // Smooth low-frequency wing bio envelope (delicate branching veins evaluated per-fragment in colossal.frag.glsl)
        const spanEnv =
          smoothstepNum(0.08, 0.35, s) * (1.0 - smoothstepNum(0.84, 0.99, s));
        const edgeRibbon =
          smoothstepNum(0.70, 0.98, chordNorm) * smoothstepNum(0.14, 0.96, s);
        const dorsalSpineGlow =
          Math.exp(-s * s * 55.0) * smoothstepNum(0.12, 0.85, chordNorm) * 0.48;
        const bioMask = clampNum(
          Math.max(Math.max(spanEnv * 0.88, edgeRibbon * 0.68), dorsalSpineGlow),
          0.0,
          1.0
        );

        const aoTop = clampNum(0.76 + 0.22 * (1.0 - chordNorm * 0.4), 0.55, 1.0);
        const aoBot = clampNum(0.56 + 0.24 * (1.0 - s * 0.4), 0.44, 0.92);

        // Two rows per chord: dorsal (+Y) and ventral (-Y) with non-zero rounded edge thickness
        // so opposing normals never weld/cancel into a dark pinched crease along the wing rim.
        if (iz === 0) {
          const yEdge = (yDorsal + yVentral) * 0.5;
          const leadBevel = Math.max(0.06, 0.22 * (1.0 - s * 0.65));
          builder.addVertex(x, yEdge + leadBevel, z, s, chordNorm, matZone, bioMask * 0.45, aoTop, s);
          builder.addVertex(x, yEdge - leadBevel, z, s, chordNorm, matZone, bioMask * 0.75, aoBot, s);
        } else if (iz === chordSteps) {
          const yEdge = (yDorsal + yVentral) * 0.5;
          const trailBevel = Math.max(0.04, 0.12 * (1.0 - s * 0.58));
          builder.addVertex(x, yEdge + trailBevel, z, s, chordNorm, matZone, bioMask * 0.55, aoTop, s);
          builder.addVertex(x, yEdge - trailBevel, z, s, chordNorm, matZone, bioMask, aoBot, s);
        } else {
          builder.addVertex(x, yDorsal, z, s, chordNorm, matZone, bioMask * 0.55, aoTop, s);
          builder.addVertex(x, yVentral, z, s, chordNorm, matZone, bioMask, aoBot, s);
        }
      }
    }

    const rowStride = stride * 2;
    for (let ix = 0; ix < spanSteps; ix++) {
      for (let iz = 0; iz < chordSteps; iz++) {
        // Dorsal surface (even vertex offsets, outward +Y normal)
        const d00 = baseVert + ix * rowStride + iz * 2;
        const d10 = d00 + rowStride;
        const d01 = d00 + 2;
        const d11 = d10 + 2;
        builder.addTriangle(d00, d10, d01);
        builder.addTriangle(d10, d11, d01);

        // Ventral surface (odd vertex offsets, outward -Y normal)
        const v00 = d00 + 1;
        const v10 = d10 + 1;
        const v01 = d01 + 1;
        const v11 = d11 + 1;
        builder.addTriangle(v00, v01, v10);
        builder.addTriangle(v10, v01, v11);
      }

      // Close leading (+Z) and trailing (-Z) bevel rims cleanly with outward normals
      const dLead0 = baseVert + ix * rowStride;
      const vLead0 = dLead0 + 1;
      const dLead1 = dLead0 + rowStride;
      const vLead1 = dLead1 + 1;
      builder.addTriangle(dLead0, vLead0, dLead1);
      builder.addTriangle(vLead0, vLead1, dLead1);

      const dTrail0 = baseVert + ix * rowStride + chordSteps * 2;
      const vTrail0 = dTrail0 + 1;
      const dTrail1 = dTrail0 + rowStride;
      const vTrail1 = dTrail1 + 1;
      builder.addTriangle(dTrail0, dTrail1, vTrail0);
      builder.addTriangle(vTrail0, dTrail1, vTrail1);
    }

    // Subtle sculpted dorsal spine crest accents preserving sleek manta silhouette
    const crestSegs = 22;
    const crestBase = builder.positions.length / 3;
    for (let i = 0; i <= crestSegs; i++) {
      const t = i / crestSegs;
      const z = 13.8 - t * 29.8;
      const arch = Math.sin(t * Math.PI);
      const scalloped = 0.82 + 0.18 * Math.sin(t * Math.PI * 7.0);
      const yBase = 2.6 * arch + 0.42;
      const yTop = yBase + (1.35 * arch * scalloped);
      const halfW = 0.38 * (1.0 - t * 0.52);
      const zoneTop = 1.75;
      const bio = clampNum(0.28 + 0.58 * arch, 0.0, 1.0);
      builder.addVertex(-halfW, yBase, z, 0.0, t, 0.5, bio * 0.35, 0.78, 0.0);
      builder.addVertex(0.0, yTop, z, 0.5, t, zoneTop, bio, 0.96, 0.0);
      builder.addVertex(halfW, yBase, z, 1.0, t, 0.5, bio * 0.35, 0.78, 0.0);
    }
    for (let i = 0; i < crestSegs; i++) {
      const a0 = crestBase + i * 3;
      const a1 = a0 + 3;
      builder.addTriangle(a0, a0 + 1, a1);
      builder.addTriangle(a1, a0 + 1, a1 + 1);
      builder.addTriangle(a0 + 1, a0 + 2, a1 + 1);
      builder.addTriangle(a1 + 1, a0 + 2, a1 + 2);
    }

    return builder.toBufferGeometry();
  }

  private buildTrailingFilamentsGeometry(): THREE.BufferGeometry {
    const builder = new ColossalMeshBuilder();
    const filaments: Array<{
      x0: number;
      y0: number;
      z0: number;
      len: number;
      r0: number;
      spreadX: number;
      flatness: number;
    }> = [
      { x0: 0.0, y0: 0.0, z0: -16.8, len: 66.0, r0: 1.08, spreadX: 0.0, flatness: 0.58 },
      { x0: -15.5, y0: -0.08, z0: -16.2, len: 42.0, r0: 0.62, spreadX: -3.6, flatness: 0.32 },
      { x0: 15.5, y0: -0.08, z0: -16.2, len: 42.0, r0: 0.62, spreadX: 3.6, flatness: 0.32 },
      { x0: -30.5, y0: -0.05, z0: -14.2, len: 27.0, r0: 0.44, spreadX: -4.2, flatness: 0.24 },
      { x0: 30.5, y0: -0.05, z0: -14.2, len: 27.0, r0: 0.44, spreadX: 4.2, flatness: 0.24 }
    ];

    for (const f of filaments) {
      const rings = 26;
      const radialSegs = 6;
      const baseVert = builder.positions.length / 3;
      const ringStride = radialSegs + 1;

      for (let r = 0; r <= rings; r++) {
        const along = r / rings;
        const cx = f.x0 + f.spreadX * along * along;
        const cy = f.y0 - Math.sin(along * Math.PI) * 1.45;
        const cz = f.z0 - along * f.len;
        const ribbonFlare = 1.0 + 0.24 * Math.sin(along * Math.PI * 2.0);
        const rad = Math.max(0.05, f.r0 * (1.0 - along * 0.88) * ribbonFlare);
        const bio = clampNum(0.32 + 0.68 * along, 0.0, 1.0);
        const zone = clampNum(smoothstepNum(0.12, 0.58, along) * 2.0, 0.0, 2.0);

        for (let s = 0; s <= radialSegs; s++) {
          const theta = (s / radialSegs) * Math.PI * 2.0;
          const vx = cx + Math.cos(theta) * rad * 1.25;
          const vy = cy + Math.sin(theta) * rad * f.flatness;
          // uv.y = 2.0 + along triggers tail/streamer wave in colossal.vert.glsl
          builder.addVertex(vx, vy, cz, s / radialSegs, 2.0 + along, zone, bio, 0.84, along);
        }
      }

      for (let r = 0; r < rings; r++) {
        for (let s = 0; s < radialSegs; s++) {
          const i0 = baseVert + r * ringStride + s;
          const i1 = i0 + 1;
          const i2 = i0 + ringStride;
          const i3 = i2 + 1;
          builder.addTriangle(i0, i2, i1);
          builder.addTriangle(i1, i2, i3);
        }
      }
    }

    return builder.toBufferGeometry();
  }

  private buildHeadAndCephalicLobesGeometry(): THREE.BufferGeometry {
    const builder = new ColossalMeshBuilder();
    // Wide serene manta head fairing (continuous with leading edge)
    builder.appendSculptedEllipsoid(0, 0.1, 0.8, 5.2, 1.65, 3.8, 10, 14, (_nx, ny, _nz, px, py, pz) => ({
      x: px,
      y: py,
      z: pz,
      zone: 0.0,
      bio: ny < 0.0 ? 0.35 : 0.14,
      ao: clampNum(0.66 + 0.28 * (ny * 0.5 + 0.5), 0.5, 0.98),
      wave: 0.0
    }));

    // Twin forward-curling 8.5m cephalic lobes with smooth translucent inner edges
    for (const side of [-1, 1]) {
      builder.appendLoftedTube(12, 8, (t) => ({
        x: side * (3.8 + Math.sin(t * Math.PI * 0.85) * 1.4 - t * 0.9),
        y: -0.35 - Math.sin(t * Math.PI) * 0.65,
        z: 1.5 + t * 8.2,
        rx: 1.15 * (1.0 - t * 0.72),
        rz: 0.62 * (1.0 - t * 0.68),
        zone: clampNum(smoothstepNum(0.28, 0.82, t) * 2.0, 0.0, 2.0),
        bio: 0.52 * t,
        ao: 0.76,
        wave: 0.0
      }));

      // Serene luminous lateral eyes nestled at the outer base of each cephalic lobe
      builder.appendSculptedEllipsoid(
        side * 4.55,
        0.18,
        1.85,
        0.42,
        0.34,
        0.56,
        6,
        8,
        (_nx, _ny, _nz, px, py, pz) => ({
          x: px,
          y: py,
          z: pz,
          zone: 3.0,
          bio: 0.90,
          ao: 0.95,
          wave: 0.0
        })
      );
    }

    return builder.toBufferGeometry();
  }

  private buildSkyRoute(playerPos: THREE.Vector3): {
    curve: THREE.CatmullRomCurve3;
    enterDist: number;
    departDist: number;
    debugStartDist: number;
  } {
    const lake = this.terrainData.deepWaterZone;
    const spawn = this.terrainData.spawnPoint;

    if (this.debugMode) {
      const fwdX = spawn.lookAtX - spawn.x;
      const fwdZ = spawn.lookAtZ - spawn.z;
      const fwdLen = Math.max(1e-4, Math.hypot(fwdX, fwdZ));
      const fx = fwdX / fwdLen;
      const fz = fwdZ / fwdLen;
      const rx = -fz;
      const rz = fx;

      // Sweep gracefully across the mid-upper valley sky & above river/lake so its full
      // 104m wingspan and trailing filaments sit comfortably inside the spawn viewport
      const midX = lake.centerX * 0.52 + (spawn.x + fx * 365.0) * 0.48;
      const midZ = lake.centerZ * 0.52 + (spawn.z + fz * 365.0) * 0.48;
      const p1x = midX - rx * 270.0 - fx * 35.0;
      const p1z = midZ - rz * 270.0 - fz * 35.0;
      const p2x = midX + rx * 30.0 + fx * 35.0;
      const p2z = midZ + rz * 30.0 + fz * 35.0;
      const p3x = midX + rx * 330.0 + fx * 135.0;
      const p3z = midZ + rz * 330.0 + fz * 135.0;

      const y1 = Math.max(295.0, this.terrainData.sampleHeight(p1x, p1z) + 165.0);
      const y2 = Math.max(280.0, this.terrainData.sampleHeight(p2x, p2z) + 160.0);
      const y3 = Math.max(300.0, this.terrainData.sampleHeight(p3x, p3z) + 168.0);

      const p0 = new THREE.Vector3(midX - rx * 620.0 - fx * 180.0, 410.0, midZ - rz * 620.0 - fz * 180.0);
      const p1 = new THREE.Vector3(p1x, y1, p1z);
      const p2 = new THREE.Vector3(p2x, y2, p2z);
      const p3 = new THREE.Vector3(p3x, y3, p3z);
      const p4 = new THREE.Vector3(midX + rx * 680.0 + fx * 280.0, 440.0, midZ + rz * 680.0 + fz * 280.0);

      const curve = new THREE.CatmullRomCurve3([p0, p1, p2, p3, p4], false, 'catmullrom', 0.5);
      const len = curve.getLength();
      return {
        curve,
        enterDist: len * 0.14,
        departDist: len * 0.82,
        debugStartDist: len * 0.38
      };
    }

    // Randomized valley sky glide (310..420m cruising altitude, keeping ~447m wingspan clear of ridges)
    const entryAngle = this.rng.range(0, Math.PI * 2.0);
    const crossAngle = entryAngle + Math.PI + this.rng.range(-0.55, 0.55);
    const cruiseAlt = this.rng.range(310.0, 420.0);

    // Offset mid-anchor around lake/valley center while keeping horizontal distance >= 260m from player
    let midX = lake.centerX * 0.65 + this.rng.range(-120.0, 120.0);
    let midZ = lake.centerZ * 0.65 + this.rng.range(-120.0, 120.0);
    const dxP = midX - playerPos.x;
    const dzP = midZ - playerPos.z;
    const distP = Math.hypot(dxP, dzP);
    if (distP < 260.0) {
      const push = 265.0 / Math.max(1.0, distP);
      midX = playerPos.x + dxP * push;
      midZ = playerPos.z + dzP * push;
    }

    const p1x = Math.cos(entryAngle) * 460.0 + midX * 0.35;
    const p1z = Math.sin(entryAngle) * 460.0 + midZ * 0.35;
    const p3x = Math.cos(crossAngle) * 480.0 + midX * 0.35;
    const p3z = Math.sin(crossAngle) * 480.0 + midZ * 0.35;

    const p0 = new THREE.Vector3(Math.cos(entryAngle) * 940.0, 395.0, Math.sin(entryAngle) * 940.0);
    const p1 = new THREE.Vector3(p1x, Math.max(cruiseAlt + 28.0, this.terrainData.sampleHeight(p1x, p1z) + 120.0), p1z);
    const p2 = new THREE.Vector3(midX, Math.max(cruiseAlt, this.terrainData.sampleHeight(midX, midZ) + 118.0), midZ);
    const p3 = new THREE.Vector3(p3x, Math.max(cruiseAlt + 24.0, this.terrainData.sampleHeight(p3x, p3z) + 120.0), p3z);
    const p4 = new THREE.Vector3(Math.cos(crossAngle) * 980.0, 420.0, Math.sin(crossAngle) * 980.0);

    const curve = new THREE.CatmullRomCurve3([p0, p1, p2, p3, p4], false, 'catmullrom', 0.5);
    const len = curve.getLength();
    return {
      curve,
      enterDist: len * 0.16,
      departDist: len * 0.82,
      debugStartDist: len * 0.35
    };
  }

  private initializePoseAtDistance(dist: number): void {
    const u = clampNum(dist / this.routeLength, 0.0, 1.0);
    const uAhead = clampNum((dist + 18.0) / this.routeLength, 0.0, 1.0);
    this.routeCurve.getPointAt(u, this.tmpPos);
    this.routeCurve.getPointAt(uAhead, this.tmpAhead);
    this.tmpDir.subVectors(this.tmpAhead, this.tmpPos);
    const horiz = Math.max(1e-4, Math.hypot(this.tmpDir.x, this.tmpDir.z));
    this.currentYaw = Math.atan2(this.tmpDir.x, this.tmpDir.z);
    this.currentPitch = -Math.atan2(this.tmpDir.y, horiz);
    this.currentRoll = 0.0;

    this.root.position.copy(this.tmpPos);
    this.root.rotation.set(this.currentPitch, this.currentYaw, this.currentRoll, 'YXZ');
    this.root.updateMatrixWorld(true);
  }

  protected getBodyForwardPitch(): number {
    return -this.currentPitch;
  }

  protected onBeginDeparture(): void {
    this.departTimer = 0.0;
  }

  protected onUpdateSpecies(
    dt: number,
    _elapsedTime: number,
    _playerPos: THREE.Vector3
  ): void {
    this.animPhase += dt * SKYRAY_WAVE_RATE;
    this.uniforms.uAnimPhase.value = this.animPhase;

    const speed = SKYRAY_SPEED;
    this.routeDistance += speed * dt;

    if (this.state === 'entering') {
      this.enterTimer += dt;
      const enterFrac = clampNum(this.enterTimer / 9.5, 0.0, 1.0);
      this.fadeAlpha = smoothstepNum(0.0, 0.92, enterFrac);
      this.mistVeil = (1.0 - smoothstepNum(0.05, 1.0, enterFrac)) * 0.88;
      if (this.routeDistance >= this.enterEndDistance && enterFrac >= 1.0) {
        this.state = 'roaming';
        this.fadeAlpha = 1.0;
        this.mistVeil = 0.0;
      }
    } else if (this.state === 'roaming') {
      this.fadeAlpha = 1.0;
      this.mistVeil = 0.0;
      this.roamingTimeRemaining -= dt;
      if (this.roamingTimeRemaining <= 0 || this.routeDistance >= this.departStartDistance) {
        this.beginDeparture();
      }
    } else if (this.state === 'departing') {
      this.departTimer += dt;
      const depFrac = clampNum(this.departTimer / 11.0, 0.0, 1.0);
      this.fadeAlpha = 1.0 - smoothstepNum(0.15, 1.0, depFrac);
      this.mistVeil = smoothstepNum(0.0, 0.85, depFrac) * 0.90;
    }

    this.uniforms.uFadeAlpha.value = this.fadeAlpha;
    this.uniforms.uMistVeil.value = this.mistVeil;

    const u = clampNum(this.routeDistance / this.routeLength, 0.0, 1.0);
    const uAhead = clampNum((this.routeDistance + 22.0) / this.routeLength, 0.0, 1.0);
    this.routeCurve.getPointAt(u, this.tmpPos);
    this.routeCurve.getPointAt(uAhead, this.tmpAhead);

    if (this.state === 'departing') {
      this.tmpPos.y += this.departTimer * 6.8;
      this.tmpAhead.y += (this.departTimer + 1.8) * 6.8;
    }

    this.tmpDir.subVectors(this.tmpAhead, this.tmpPos);
    const horiz = Math.max(1e-4, Math.hypot(this.tmpDir.x, this.tmpDir.z));
    const targetYaw = Math.atan2(this.tmpDir.x, this.tmpDir.z);
    const targetPitch = clampNum(-Math.atan2(this.tmpDir.y, horiz), -0.35, 0.35);

    let yawDelta = targetYaw - this.currentYaw;
    while (yawDelta > Math.PI) yawDelta -= Math.PI * 2.0;
    while (yawDelta < -Math.PI) yawDelta += Math.PI * 2.0;
    const yawRate = dt > 1e-4 ? yawDelta / dt : 0.0;
    const targetRoll = clampNum(-yawRate * 1.8, -0.32, 0.32);

    const smooth = 1.0 - Math.exp(-dt * 1.6);
    this.currentYaw = lerpAngleRad(this.currentYaw, targetYaw, smooth);
    this.currentPitch += (targetPitch - this.currentPitch) * smooth;
    this.currentRoll += (targetRoll - this.currentRoll) * smooth;

    this.root.position.copy(this.tmpPos);
    this.root.rotation.set(this.currentPitch, this.currentYaw, this.currentRoll, 'YXZ');

    // Nephele glides serenely without turning her head toward the player
    this.headPivot.rotation.set(0, 0, 0);

    this.root.updateMatrixWorld(true);

    if (this.state === 'departing' && (this.fadeAlpha <= 0.01 || this.routeDistance >= this.routeLength * 0.995)) {
      this.markDisposed();
    }
  }

  public getHeadPosition(out = new THREE.Vector3()): THREE.Vector3 {
    this.headPivot.getWorldPosition(this.tmpHeadWorld);
    return out.copy(this.tmpHeadWorld);
  }

  public getFocusTargetPosition(out = new THREE.Vector3()): THREE.Vector3 {
    return this.getPosition(out);
  }

  public override getWorldCullingSphere(out = this.cullingSphere): THREE.Sphere {
    this.tmpCullCenter.set(0.0, 0.0, -24.0 * SKYRAY_SCALE).applyMatrix4(this.root.matrixWorld);
    out.center.copy(this.tmpCullCenter);
    out.radius = 310.0;
    return out;
  }
}
