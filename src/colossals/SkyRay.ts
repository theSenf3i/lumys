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

function evalWingSurface(
  signedS: number,
  chordNorm: number
): { x: number; z: number; yDorsal: number; yVentral: number; s: number } {
  const s = Math.abs(signedS);
  const x = signedS * SKYRAY_HALF_SPAN;
  const zLead = 19.2 - 25.5 * Math.pow(s, 1.52);
  const zTrail = -17.0 - 5.2 * Math.sin(s * Math.PI * 1.15) + 7.8 * Math.pow(s, 2.2);
  const chordLen = Math.max(2.6, zLead - zTrail);
  const z = zLead - chordNorm * chordLen;

  const coreHeight = 2.65 * Math.exp(-s * s * 14.0) + 0.55 * (1.0 - s * 0.88);
  const dorsalCrest = 1.25 * Math.exp(-s * s * 65.0);
  const thicknessProfile =
    Math.sin(Math.pow(chordNorm, 0.58) * Math.PI) * (1.0 - chordNorm * 0.55);
  const halfThick = Math.max(0.06, coreHeight * thicknessProfile);
  const yDorsal = halfThick + dorsalCrest * Math.sin(chordNorm * Math.PI);
  const yVentral = -halfThick * 0.65;
  return { x, z, yDorsal, yVentral, s };
}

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
    const spanSteps = 52; // -26 .. +26 mirrored cleanly across x = 0
    const chordSteps = 22;
    const baseVert = builder.positions.length / 3;
    const stride = chordSteps + 1;

    for (let ix = 0; ix <= spanSteps; ix++) {
      const signedS = (ix / spanSteps) * 2.0 - 1.0; // -1..+1
      const s = Math.abs(signedS);

      for (let iz = 0; iz <= chordSteps; iz++) {
        const chordNorm = iz / chordSteps; // 0 = leading edge, 1 = trailing edge
        const surf = evalWingSurface(signedS, chordNorm);
        const { x, z, yDorsal, yVentral } = surf;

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

    // 1. 11 Overlapping Sculpted Aerodynamic Dorsal Spine Ridge Plates + Paraspinal Ridges
    for (let p = 0; p < 11; p++) {
      const pFrac = p / 10;
      const cz = 14.2 - pFrac * 29.0;
      const arch = Math.sin(clampNum(0.14 + pFrac * 0.72, 0.0, 1.0) * Math.PI);
      const chordNorm = clampNum((19.2 - cz) / 36.2, 0.08, 0.90);
      const surfCenter = evalWingSurface(0.0, chordNorm);
      const scaleLen = 1.65 - pFrac * 0.45;
      const scaleH = 0.82 * (0.55 + 0.65 * arch);
      const scaleW = 0.68 * (1.0 - pFrac * 0.35);
      builder.appendSculptedEllipsoid(
        0.0,
        surfCenter.yDorsal + scaleH * 0.35,
        cz,
        scaleW,
        scaleH,
        scaleLen,
        6,
        8,
        (nx, ny, nz, px, py, pz) => {
          const sweptZ = pz - Math.max(0.0, ny) * 0.42;
          const crest = ny > 0.45 && Math.abs(nx) < 0.45;
          return {
            x: px,
            y: py + (crest ? 0.25 * (1.0 - Math.abs(nz)) : 0.0),
            z: sweptZ,
            zone: crest ? 2.18 : 0.35,
            bio: crest ? 0.88 : 0.32,
            ao: clampNum(0.62 + 0.34 * (ny * 0.5 + 0.5), 0.46, 0.98),
            wave: 0.0
          };
        }
      );
    }

    // Subtle paraspinal ridges flanking central spine
    for (const side of [-1, 1]) {
      builder.appendLoftedTube(14, 6, (t) => {
        const sPos = side * 0.036;
        const surf = evalWingSurface(sPos, 0.14 + t * 0.70);
        return {
          x: surf.x,
          y: surf.yDorsal + 0.14,
          z: surf.z,
          rx: 0.32 * (1.0 - t * 0.45),
          rz: 0.22 * (1.0 - t * 0.45),
          zone: 0.55,
          bio: 0.38 * Math.sin(t * Math.PI),
          ao: 0.82,
          wave: Math.abs(sPos)
        };
      });
    }

    // 2. 7 Radial Cartilage Wing Ribs per wing (riding identically on wing wave surface)
    for (const side of [-1, 1]) {
      for (let rib = 0; rib < 7; rib++) {
        const chordStart = 0.22 + rib * 0.082;
        const chordEnd = Math.min(0.88, chordStart + 0.20 + rib * 0.015);
        const sStart = 0.10 + rib * 0.014;
        const sEnd = 0.88 - rib * 0.025;
        builder.appendLoftedTube(14, 6, (t) => {
          const sCurr = sStart + t * (sEnd - sStart);
          const cCurr = chordStart + t * (chordEnd - chordStart) + Math.sin(t * Math.PI) * 0.04;
          const surf = evalWingSurface(side * sCurr, cCurr);
          const taper = (1.0 - t * 0.68) * Math.sin(0.15 + t * 0.85 * Math.PI);
          const ribRadius = Math.max(0.06, 0.28 * (0.45 + 0.55 * taper));
          return {
            x: surf.x,
            y: surf.yVentral - ribRadius * 0.52,
            z: surf.z,
            rx: ribRadius * 1.15,
            rz: ribRadius * 0.72,
            zone: clampNum(0.32 + t * 1.15, 0.0, 1.85),
            bio: clampNum(0.34 + t * 0.44, 0.0, 1.0),
            ao: 0.72,
            wave: Math.abs(side * sCurr)
          };
        });
      }

      // 3. 5 Sculpted Ventral Gill-Vent Ribs with soft inner luminescence along ventral thorax
      for (let g = 0; g < 5; g++) {
        const gFrac = g / 4;
        const sBase = 0.055 + gFrac * 0.042;
        const chordBase = 0.22 + gFrac * 0.105;
        // Outer sculpted gill arch rib
        builder.appendLoftedTube(8, 6, (t) => {
          const sCurr = sBase + Math.sin(t * Math.PI) * 0.018;
          const cCurr = chordBase + (t - 0.5) * 0.075;
          const surf = evalWingSurface(side * sCurr, cCurr);
          return {
            x: surf.x,
            y: surf.yVentral - 0.24,
            z: surf.z,
            rx: 0.22 * (0.55 + 0.45 * Math.sin(t * Math.PI)),
            rz: 0.16 * (0.55 + 0.45 * Math.sin(t * Math.PI)),
            zone: 0.0,
            bio: 0.18,
            ao: 0.44,
            wave: Math.abs(side * sCurr)
          };
        });
        // Soft glowing inner gill lumen slit
        builder.appendLoftedTube(6, 5, (t) => {
          const sCurr = sBase + 0.008 + Math.sin(t * Math.PI) * 0.014;
          const cCurr = chordBase + (t - 0.5) * 0.058;
          const surf = evalWingSurface(side * sCurr, cCurr);
          return {
            x: surf.x,
            y: surf.yVentral - 0.14,
            z: surf.z,
            rx: 0.11 * Math.sin(0.15 + t * 0.70 * Math.PI),
            rz: 0.09,
            zone: 2.22,
            bio: 0.92,
            ao: 0.95,
            wave: Math.abs(side * sCurr)
          };
        });
      }

      // 4. 9 Glowing Constellation-Like Wingtip Nodes glued to outer wing membrane
      const nodeSpecs: Array<[number, number, number]> = [
        [0.68, 0.34, 0.42],
        [0.73, 0.52, 0.38],
        [0.77, 0.24, 0.36],
        [0.80, 0.66, 0.36],
        [0.83, 0.42, 0.44],
        [0.87, 0.28, 0.34],
        [0.89, 0.58, 0.38],
        [0.93, 0.44, 0.40],
        [0.96, 0.50, 0.32]
      ];
      for (const [ns, nc, nr] of nodeSpecs) {
        const surf = evalWingSurface(side * ns, nc);
        const yMid = (surf.yDorsal + surf.yVentral) * 0.5;
        builder.appendSculptedEllipsoid(
          surf.x,
          yMid,
          surf.z,
          nr * 1.15,
          nr * 0.48,
          nr * 1.45,
          5,
          6,
          (_nx, _ny, _nz, px, py, pz) => ({
            x: px,
            y: py,
            z: pz,
            zone: 2.20,
            bio: 0.96,
            ao: 0.95,
            wave: ns
          })
        );
      }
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
      { x0: 0.0, y0: 0.0, z0: -16.8, len: 68.0, r0: 1.08, spreadX: 0.0, flatness: 0.58 },
      { x0: -11.5, y0: -0.04, z0: -16.8, len: 48.0, r0: 0.68, spreadX: -2.4, flatness: 0.28 },
      { x0: 11.5, y0: -0.04, z0: -16.8, len: 48.0, r0: 0.68, spreadX: 2.4, flatness: 0.28 },
      { x0: -22.5, y0: -0.08, z0: -15.8, len: 36.0, r0: 0.54, spreadX: -3.8, flatness: 0.24 },
      { x0: 22.5, y0: -0.08, z0: -15.8, len: 36.0, r0: 0.54, spreadX: 3.8, flatness: 0.24 },
      { x0: -34.0, y0: -0.05, z0: -13.6, len: 25.0, r0: 0.40, spreadX: -4.4, flatness: 0.22 },
      { x0: 34.0, y0: -0.05, z0: -13.6, len: 25.0, r0: 0.40, spreadX: 4.4, flatness: 0.22 }
    ];

    for (const f of filaments) {
      const rings = 28;
      const radialSegs = 6;
      const baseVert = builder.positions.length / 3;
      const ringStride = radialSegs + 1;

      for (let r = 0; r <= rings; r++) {
        const along = r / rings;
        const cx = f.x0 + f.spreadX * along * along;
        const cy = f.y0 - Math.sin(along * Math.PI) * 1.45;
        const cz = f.z0 - along * f.len;
        const ribbonFlare = 1.0 + 0.28 * Math.sin(along * Math.PI * 2.2);
        const rad = Math.max(0.05, f.r0 * (1.0 - along * 0.88) * ribbonFlare);
        const bio = clampNum(0.32 + 0.68 * along, 0.0, 1.0);
        const zone = clampNum(smoothstepNum(0.12, 0.58, along) * 2.0, 0.0, 2.0);

        for (let s = 0; s <= radialSegs; s++) {
          const theta = (s / radialSegs) * Math.PI * 2.0;
          const vx = cx + Math.cos(theta) * rad * 1.28;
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

    // Subtle glowing silk node pearls along central whip-tail
    for (let n = 1; n <= 4; n++) {
      const along = n * 0.20;
      const cz = -16.8 - along * 68.0;
      const cy = -Math.sin(along * Math.PI) * 1.45;
      const r = 0.56 * (1.0 - along * 0.45);
      builder.appendSculptedEllipsoid(0.0, cy, cz, r * 1.1, r * 0.72, r * 1.6, 5, 6, (_nx, _ny, _nz, px, py, pz) => ({
        x: px,
        y: py,
        z: pz,
        zone: 2.20,
        bio: 0.95,
        ao: 0.96,
        wave: along
      }));
      // Override uv.y > 1.5 for tail pearl vertices so they follow the whip-tail wave seamlessly
      const addedCount = 6 * 7;
      const startUv = builder.uvs.length - addedCount * 2;
      for (let k = 0; k < addedCount; k++) {
        builder.uvs[startUv + k * 2 + 1] = 2.0 + along;
      }
    }

    return builder.toBufferGeometry();
  }

  private buildHeadAndCephalicLobesGeometry(): THREE.BufferGeometry {
    const builder = new ColossalMeshBuilder();
    // Wide serene manta head fairing with smooth tapered aerodynamic snout, orbital socket hollows & gentle dorsal forehead keel
    builder.appendSculptedEllipsoid(0, 0.1, 0.8, 5.2, 1.68, 4.0, 14, 18, (nx, ny, nz, px, py, pz) => {
      const snoutTaper = nz > 0.2 ? 1.0 - 0.14 * nz * nz : 1.0;
      const foreheadKeel = ny > 0.3 ? Math.exp(-nx * nx * 8.0) * 0.26 * ny : 0.0;
      const absNx = Math.abs(nx);
      const eyeHollow =
        absNx > 0.68 && nz > 0.08 && nz < 0.60 && ny > -0.20 && ny < 0.50
          ? smoothstepNum(0.68, 0.90, absNx) *
            Math.exp(-Math.pow((nz - 0.34) / 0.16, 2.0)) *
            Math.exp(-Math.pow((ny - 0.16) / 0.22, 2.0)) *
            0.42
          : 0.0;
      return {
        x: px * snoutTaper * (1.0 - eyeHollow * 0.12),
        y: py + foreheadKeel,
        z: pz,
        zone: 0.0,
        bio: ny < 0.0 ? 0.35 : 0.14,
        ao: clampNum(0.66 + 0.28 * (ny * 0.5 + 0.5) - eyeHollow * 0.34, 0.42, 0.98),
        wave: 0.0
      };
    });

    // Delicate curved ventral snout/lip contour framing the serene manta visage
    builder.appendLoftedTube(12, 6, (t) => {
      const ang = (t - 0.5) * Math.PI * 0.88;
      const arc = Math.cos(ang);
      return {
        x: Math.sin(ang) * 3.85,
        y: -0.62 - 0.18 * (1.0 - arc),
        z: 1.55 + arc * 2.85,
        rx: 0.22 * (0.55 + 0.45 * arc),
        rz: 0.16 * (0.55 + 0.45 * arc),
        zone: 0.0,
        bio: 0.28 * arc,
        ao: 0.54 + 0.24 * arc,
        wave: 0.0
      };
    });

    for (const side of [-1, 1]) {
      // 1. Sleek flowing supraorbital brow arch sweeping gracefully back into anterior wing shoulder
      builder.appendLoftedTube(14, 8, (t) => ({
        x: side * (2.2 + t * 4.2 + Math.sin(t * Math.PI) * 0.35),
        y: 1.08 + Math.sin(t * Math.PI * 0.85) * 0.28 - t * 0.22,
        z: 3.8 - t * 5.4,
        rx: 0.72 * (1.0 - t * 0.38),
        rz: 0.42 * (1.0 - t * 0.35),
        zone: clampNum(t * 0.45, 0.0, 0.5),
        bio: 0.22 * (1.0 - t * 0.4),
        ao: 0.84,
        wave: 0.0
      }));

      // 2. Twin forward-curling 8.5m cephalic lobes with smooth translucent inner edges
      builder.appendLoftedTube(16, 10, (t) => ({
        x: side * (3.8 + Math.sin(t * Math.PI * 0.85) * 1.4 - t * 0.9),
        y: -0.35 - Math.sin(t * Math.PI) * 0.65,
        z: 1.5 + t * 8.2,
        rx: 1.15 * (1.0 - t * 0.72),
        rz: 0.56 * (1.0 - t * 0.68),
        zone: clampNum(smoothstepNum(0.24, 0.82, t) * 2.0, 0.0, 2.0),
        bio: 0.75 * t,
        ao: 0.76,
        wave: 0.0
      }));

      // 3. Serene upward-curved peaceful sky-blue/pearl eyes nestled gracefully under brow arch
      builder.appendExpressiveEye({
        cx: side * 4.86,
        cy: 0.42,
        cz: 2.15,
        gazeDirX: side * 0.76,
        gazeDirY: -0.02,
        gazeDirZ: 0.65,
        radiusX: 0.90,
        radiusY: 0.62,
        depth: 0.46,
        lidZone: 0.0,
        upperLidCover: 0.24,
        lowerLidCover: 0.26,
        browTilt: side * 0.22,
        lidThickness: 0.13,
        socketRimScale: 1.28,
        bioMask: 0.94
      });

      // 4. Delicate curved sensory barbels / whiskers framing tapered snout (gentle breeze ripple)
      builder.appendLoftedTube(12, 6, (t) => ({
        x: side * (3.6 + t * 5.0 + Math.sin(t * Math.PI) * 0.7),
        y: -0.15 - Math.sin(t * Math.PI * 0.7) * 0.35,
        z: 3.6 - t * 6.4,
        rx: 0.20 * (1.0 - t * 0.78),
        rz: 0.16 * (1.0 - t * 0.78),
        zone: 2.34,
        bio: 0.25 + 0.65 * t,
        ao: 0.84,
        wave: t
      }));

      builder.appendLoftedTube(10, 5, (t) => ({
        x: side * (2.4 + t * 3.0 + Math.sin(t * Math.PI) * 0.4),
        y: -0.78 - t * 0.38,
        z: 2.6 - t * 4.0,
        rx: 0.14 * (1.0 - t * 0.80),
        rz: 0.12 * (1.0 - t * 0.80),
        zone: 2.34,
        bio: 0.30 + 0.58 * t,
        ao: 0.78,
        wave: t
      }));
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
    this.updateEyeStateUniform(this.uniforms, 0.0, {
      phaseOffset: 4.1,
      blinkPeriod: 9.2,
      blinkDuration: 0.44,
      upperLidRest: 0.22,
      pulseRate: 0.65
    });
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
    elapsedTime: number,
    _playerPos: THREE.Vector3
  ): void {
    this.animPhase += dt * SKYRAY_WAVE_RATE;
    this.uniforms.uAnimPhase.value = this.animPhase;
    this.updateEyeStateUniform(this.uniforms, elapsedTime, {
      phaseOffset: 4.1,
      blinkPeriod: 9.2,
      blinkDuration: 0.44,
      upperLidRest: 0.22,
      pulseRate: 0.65
    });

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
