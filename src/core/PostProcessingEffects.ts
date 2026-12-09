import * as THREE from 'three';
import { BlendFunction, Effect, EffectAttribute } from 'postprocessing';
import type { QualityPresetConfig } from './QualityPresets';
import type { SharedUniformsContext } from './SharedUniforms';

const GOD_RAYS_FRAGMENT_SHADER = `
uniform vec2 uSunUv;
uniform float uSunScreenFade;
uniform vec2 uShaftDir2D;
uniform float uLightIsMoon;
uniform vec3 uActiveLightDir;
uniform vec3 uActiveLightColor;
uniform float uActiveLightIntensity;
uniform float uHeightFogDensity;
uniform float uTime;
uniform vec3 uCamForward;
uniform vec3 uCamRight;
uniform vec3 uCamUp;
uniform float uTanHalfFov;
uniform float uNumSteps;
uniform float uUnderwater;
uniform float uSubmersionDepth;

float godRayJitter(const in vec2 fragPixel) {
  return fract(52.9829189 * fract(dot(fragPixel, vec2(0.06711056, 0.00583715))));
}

float godRayHash(const in float p) {
  return fract(sin(p * 127.1) * 43758.5453123);
}

float godRayNoise1D(const in float x) {
  float i = floor(x);
  float f = fract(x);
  float u = f * f * (3.0 - 2.0 * f);
  return mix(godRayHash(i), godRayHash(i + 1.0), u);
}

void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
  float elevGate = smoothstep(-0.04, 0.20, uActiveLightDir.y);
  if (elevGate <= 1e-4) {
    outputColor = vec4(0.0, 0.0, 0.0, inputColor.a);
    return;
  }

  vec2 ndc = uv * 2.0 - 1.0;
  vec3 viewDir = normalize(
    uCamForward +
    uCamRight * (ndc.x * uTanHalfFov * aspect) +
    uCamUp * (ndc.y * uTanHalfFov)
  );

  float viewDist = max(-getViewZ(depth), 0.1);
  float selfSky = smoothstep(cameraFar * 0.65, cameraFar * 0.92, viewDist);

  float lightCos = max(dot(viewDir, uActiveLightDir), 0.0);
  float broadPhase = pow(lightCos, 2.2) * 0.64 + pow(lightCos, 8.0) * 0.56;
  float mistBoost = mix(0.76, 1.38, smoothstep(0.008, 0.042, uHeightFogDensity));

  // Layer A: Screen-space radial crepuscular light shafts slicing around hills, canopies and Colossals
  float radialAccum = 0.0;
  float screenGate = clamp(uSunScreenFade, 0.0, 1.0);
  if (screenGate > 1e-3 && broadPhase > 1e-3) {
    vec2 toLight = uSunUv - uv;
    float rayDist = length(toLight);
    vec2 rayDirUv = rayDist > 1e-5 ? toLight / rayDist : vec2(0.0);
    float marchSpan = min(rayDist, 0.88);

    float stepsF = max(uNumSteps, 1.0);
    vec2 stepUv = rayDirUv * (marchSpan / stepsF);
    float stepDecay = pow(0.28, 1.0 / stepsF);
    float jitter = godRayJitter(uv * resolution);

    float accum = selfSky * (0.16 / stepsF);
    float illumDecay = 1.0;

    for (int i = 0; i < 24; i++) {
      if (float(i) < stepsF) {
        vec2 sampleUv = uv + stepUv * (float(i) + jitter);
        if (
          sampleUv.x >= 0.001 &&
          sampleUv.x <= 0.999 &&
          sampleUv.y >= 0.001 &&
          sampleUv.y <= 0.999
        ) {
          float sampleDepth = readDepth(sampleUv);
          float sDist = -getViewZ(sampleDepth);
          float skyVis = smoothstep(cameraFar * 0.62, cameraFar * 0.90, sDist);
          float farMistVis = smoothstep(180.0, 420.0, sDist) * 0.34;
          float openVis = max(skyVis, farMistVis);
          if (openVis > 0.002) {
            vec3 sampleColor = texture2D(inputBuffer, sampleUv).rgb;
            float sampleLum = dot(sampleColor, vec3(0.2126, 0.7152, 0.0722));
            float transmission = mix(0.32, 1.25, smoothstep(0.08, 0.95, sampleLum));
            accum += openVis * transmission * illumDecay * (1.0 / stepsF);
          }
        }
        illumDecay *= stepDecay;
      }
    }

    float radialFalloff = pow(1.0 - smoothstep(0.12, 1.15, rayDist), 1.35);
    float fgAtten = mix(0.24, 1.0, smoothstep(8.0, 78.0, viewDist));
    // Modulate radial shaft with crisp angular sunbeam streaks (Kappa theatrical rays)
    float rayAngle = atan(uv.y - uSunUv.y, (uv.x - uSunUv.x) * aspect);
    float streakA = godRayNoise1D(rayAngle * 14.0 + uTime * 0.04);
    float streakB = godRayNoise1D(rayAngle * 31.0 - uTime * 0.06 + 7.3);
    float streakProfile = mix(0.52, 1.24, smoothstep(0.24, 0.86, streakA * 0.62 + streakB * 0.38));

    radialAccum = accum * broadPhase * radialFalloff * screenGate * streakProfile * fgAtten * 1.20;
  }

  // Layer B: Theatrical diagonal volumetric sunbeam curtains slicing across valley & canopies
  // (visible across Dawn, Noon, Golden Hour, Sunset & Night, matching Kappa overview_t040s / overview_t190s)
  vec2 centered = vec2((uv.x - 0.5) * aspect, uv.y - 0.5);
  vec2 shaftDir = uShaftDir2D;
  vec2 shaftPerp = vec2(-shaftDir.y, shaftDir.x);
  float across = dot(centered, shaftPerp);
  float along = dot(centered, shaftDir);

  float band1 = godRayNoise1D(across * 5.6 + uTime * 0.025 + 1.7);
  float band2 = godRayNoise1D(across * 13.0 - uTime * 0.040 + 9.2);
  float band3 = godRayNoise1D(across * 23.0 + uTime * 0.055 + 4.1);
  float beamRibbon = smoothstep(0.28, 0.86, band1 * 0.52 + band2 * 0.34 + band3 * 0.14);

  // Diagonal rays enter brightly from the upper sky/canopy and slice through valley mist
  float alongEnv = smoothstep(-0.78, 0.42, along) * smoothstep(0.02, 0.48, uv.y + 0.14);
  float depthSlice = smoothstep(18.0, 175.0, viewDist) * mix(1.0, 0.44, selfSky);
  float sideLightAlign = 0.46 + 0.54 * pow(clamp(dot(viewDir, uActiveLightDir) * 0.5 + 0.5, 0.0, 1.0), 1.4);
  float diagonalAccum = beamRibbon * alongEnv * depthSlice * sideLightAlign * mix(0.18, 0.085, uLightIsMoon);

  // Combine both layers cleanly with smooth soft-clip so rays stay gentle and ethereal without milky glare
  float rawEnergy = (radialAccum + diagonalAccum) * elevGate * mistBoost * uActiveLightIntensity;
  float shapedEnergy = rawEnergy / (1.0 + rawEnergy * 2.45);
  shapedEnergy = min(shapedEnergy, mix(0.14, 0.065, uLightIsMoon));

  // Warm golden-amber / sunlit chartreuse-gold by day; serene silver-cyan by night
  vec3 dayGold = vec3(1.0, 0.86, 0.46);
  vec3 dayChartreuse = vec3(0.84, 0.96, 0.42);
  float highSun = smoothstep(0.18, 0.65, uActiveLightDir.y);
  vec3 dayShaftTint = mix(uActiveLightColor * dayGold * 1.04, mix(uActiveLightColor, dayChartreuse, 0.42), highSun * 0.55);
  vec3 moonShaftTint = vec3(0.56, 0.78, 1.0);
  vec3 finalRayColor = mix(dayShaftTint, moonShaftTint, uLightIsMoon);

  // Subtle serene underwater light-ray shimmer curtains streaming downward when submerged
  float uw = clamp(uUnderwater, 0.0, 1.0);
  if (uw > 0.001) {
    float uwShimmer1 = godRayNoise1D(across * 9.5 + uTime * 0.24 + uv.y * 1.8);
    float uwShimmer2 = godRayNoise1D(across * 19.0 - uTime * 0.31 + 4.2);
    float uwCurtain = smoothstep(0.32, 0.88, uwShimmer1 * 0.58 + uwShimmer2 * 0.42);
    float uwUpperMask = smoothstep(-0.35, 0.65, uv.y) * smoothstep(2.0, 42.0, viewDist);
    float uwDepthAtten = exp(-clamp(uSubmersionDepth, 0.0, 24.0) * 0.085);
    float uwRayEnergy = uwCurtain * uwUpperMask * uwDepthAtten * (0.055 + 0.075 * elevGate) * mix(1.0, 0.48, uLightIsMoon);
    vec3 uwTint = mix(vec3(0.28, 0.86, 0.88), vec3(0.54, 0.96, 0.84), highSun * 0.55);
    vec3 airScatter = max(finalRayColor * shapedEnergy, vec3(0.0));
    vec3 uwScatter = max(uwTint * (shapedEnergy * 0.45 + uwRayEnergy), vec3(0.0));
    outputColor = vec4(mix(airScatter, uwScatter, uw), inputColor.a);
    return;
  }

  vec3 scatter = max(finalRayColor * shapedEnergy, vec3(0.0));
  outputColor = vec4(scatter, inputColor.a);
}
`;

const PAINTERLY_GRADING_FRAGMENT_SHADER = `
uniform vec3 uSunDir;
uniform float uBioluminescence;
uniform float uFocusAmount;
uniform float uUnderwater;
uniform float uSubmersionDepth;
uniform float uTime;

void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  vec3 col = max(inputColor.rgb, vec3(0.0));
  float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));

  float bio = clamp(uBioluminescence, 0.0, 1.0);
  float dayFactor = smoothstep(-0.04, 0.24, uSunDir.y) * (1.0 - 0.65 * bio);

  // Velvety deep colored chiaroscuro shadows (#0D2229 / #132642 / #1C1B45 harmony -- zero crushed black or washed grey)
  float shadowMask = (1.0 - smoothstep(0.008, 0.22, lum)) * (1.0 - 0.52 * bio);
  vec3 kappaShadowTint = vec3(0.76, 0.94, 1.34);
  vec3 kappaShadowLift = vec3(0.005, 0.013, 0.026);
  col = col * mix(vec3(1.0), kappaShadowTint, shadowMask * 0.58) +
    kappaShadowLift * shadowMask * (0.28 + 0.24 * dayFactor);

  // Blazing warm golden-amber / sunlit chartreuse highlight richness
  float highlightMask = smoothstep(0.22, 1.15, lum) * dayFactor;
  col *= mix(vec3(1.0), vec3(1.08, 1.035, 0.89), highlightMask * 0.58);

  // Pre-AgX illustrated gouache contrast S-curve + selective chroma vibrance (keeps rich living painting color!)
  vec3 graded = pow(max(col, vec3(1e-5)), vec3(1.05)) * 1.055;
  float maxC = max(graded.r, max(graded.g, graded.b));
  float minC = min(graded.r, min(graded.g, graded.b));
  float sat = (maxC - minC) / max(maxC, 1e-4);
  float vibrance = (1.0 - sat * 0.75) * mix(0.28, 0.20, bio);
  float gradedLum = dot(graded, vec3(0.2126, 0.7152, 0.0722));
  graded = mix(vec3(gradedLum), graded, 1.0 + vibrance);
  graded = max(graded, vec3(0.0));

  // Subtle contemplative edge vignette (~0.14 resting -> ~0.38 during ColossalFocus)
  vec2 centered = uv - 0.5;
  centered.x *= mix(1.0, aspect, 0.32);
  float edgeDist = length(centered);
  float vigMask = smoothstep(0.36, 0.90, edgeDist);
  float vigStrength = mix(0.14, 0.38, clamp(uFocusAmount, 0.0, 1.0));
  vec3 vigCoolEdge = vec3(0.76, 0.84, 0.98);
  graded *= mix(vec3(1.0), vigCoolEdge * (1.0 - vigStrength), vigMask);

  // Serene translucent underwater color harmony & gentle depth veil when submerged
  float uw = clamp(uUnderwater, 0.0, 1.0);
  if (uw > 0.001) {
    float depthFactor = clamp(uSubmersionDepth / 10.0, 0.0, 1.0);
    vec3 uwHarmony = mix(vec3(0.88, 1.03, 1.05), vec3(0.78, 0.99, 1.06), depthFactor);
    float waveBreath = 0.5 + 0.5 * sin(uv.x * 11.0 + uTime * 0.85) * cos(uv.y * 7.5 - uTime * 0.65);
    vec3 uwCausticSheen = vec3(0.008, 0.024, 0.028) * waveBreath * smoothstep(0.15, 0.95, uv.y) * (1.0 - depthFactor * 0.55);
    vec3 uwEdgeTint = mix(vec3(1.0), vec3(0.70, 0.92, 0.96), vigMask * (0.24 + 0.16 * depthFactor));
    vec3 uwGraded = graded * uwHarmony * uwEdgeTint + uwCausticSheen;
    graded = mix(graded, uwGraded, uw);
  }

  outputColor = vec4(max(graded, vec3(0.0)), inputColor.a);
}
`;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

export class VolumetricGodRaysEffect extends Effect {
  private readonly uSunUv = new THREE.Vector2(0.5, 0.5);
  private readonly uShaftDir2D = new THREE.Vector2(0.35, 0.93);
  private readonly uActiveLightDir = new THREE.Vector3(0.0, 0.3, -1.0);
  private readonly uActiveLightColor = new THREE.Color(1.0, 0.85, 0.55);
  private readonly uCamForward = new THREE.Vector3(0.0, 0.0, -1.0);
  private readonly uCamRight = new THREE.Vector3(1.0, 0.0, 0.0);
  private readonly uCamUp = new THREE.Vector3(0.0, 1.0, 0.0);
  private readonly moonTintColor = new THREE.Color().setStyle('#C8DCF2', THREE.SRGBColorSpace);

  constructor(initialSteps = 24) {
    super('VolumetricGodRaysEffect', GOD_RAYS_FRAGMENT_SHADER, {
      attributes: EffectAttribute.DEPTH,
      blendFunction: BlendFunction.ADD,
      uniforms: new Map<string, THREE.Uniform<unknown>>([
        ['uSunUv', new THREE.Uniform(new THREE.Vector2(0.5, 0.5))],
        ['uSunScreenFade', new THREE.Uniform(0.0)],
        ['uShaftDir2D', new THREE.Uniform(new THREE.Vector2(0.35, 0.93))],
        ['uLightIsMoon', new THREE.Uniform(0.0)],
        ['uActiveLightDir', new THREE.Uniform(new THREE.Vector3(0.0, 0.3, -1.0))],
        ['uActiveLightColor', new THREE.Uniform(new THREE.Color(1.0, 0.85, 0.55))],
        ['uActiveLightIntensity', new THREE.Uniform(1.0)],
        ['uHeightFogDensity', new THREE.Uniform(0.02)],
        ['uTime', new THREE.Uniform(0.0)],
        ['uCamForward', new THREE.Uniform(new THREE.Vector3(0.0, 0.0, -1.0))],
        ['uCamRight', new THREE.Uniform(new THREE.Vector3(1.0, 0.0, 0.0))],
        ['uCamUp', new THREE.Uniform(new THREE.Vector3(0.0, 1.0, 0.0))],
        ['uTanHalfFov', new THREE.Uniform(Math.tan(THREE.MathUtils.degToRad(32.5)))],
        ['uNumSteps', new THREE.Uniform(initialSteps)],
        ['uUnderwater', new THREE.Uniform(0.0)],
        ['uSubmersionDepth', new THREE.Uniform(0.0)]
      ])
    });

    this.uSunUv = this.uniforms.get('uSunUv')!.value as THREE.Vector2;
    this.uShaftDir2D = this.uniforms.get('uShaftDir2D')!.value as THREE.Vector2;
    this.uActiveLightDir = this.uniforms.get('uActiveLightDir')!.value as THREE.Vector3;
    this.uActiveLightColor = this.uniforms.get('uActiveLightColor')!.value as THREE.Color;
    this.uCamForward = this.uniforms.get('uCamForward')!.value as THREE.Vector3;
    this.uCamRight = this.uniforms.get('uCamRight')!.value as THREE.Vector3;
    this.uCamUp = this.uniforms.get('uCamUp')!.value as THREE.Vector3;
  }

  public setNumSteps(steps: number): void {
    const clamped = clamp(Math.round(steps), 8, 24);
    this.uniforms.get('uNumSteps')!.value = clamped;
  }

  public updateFromCamera(
    camera: THREE.PerspectiveCamera,
    shared: SharedUniformsContext,
    preset: QualityPresetConfig
  ): void {
    const u = shared.uniforms;
    this.setNumSteps(preset.name === 'Ultra' ? 20 : 12);
    this.uniforms.get('uTime')!.value = Number.isFinite(u.uTime.value) ? u.uTime.value : 0.0;
    this.uniforms.get('uUnderwater')!.value = Number.isFinite(u.uUnderwater.value)
      ? clamp(u.uUnderwater.value, 0.0, 1.0)
      : 0.0;
    this.uniforms.get('uSubmersionDepth')!.value = Number.isFinite(u.uSubmersionDepth.value)
      ? Math.max(0.0, u.uSubmersionDepth.value)
      : 0.0;

    const sunDir = u.uSunDir.value;
    const moonDir = u.uMoonDir.value;
    const useMoon = sunDir.y < -0.02 && moonDir.y > 0.0;
    const activeDir = useMoon ? moonDir : sunDir;

    this.uActiveLightDir.copy(activeDir);
    this.uniforms.get('uLightIsMoon')!.value = useMoon ? 1.0 : 0.0;

    if (useMoon) {
      this.uActiveLightColor.copy(this.moonTintColor);
      this.uniforms.get('uActiveLightIntensity')!.value = 0.21;
    } else {
      this.uActiveLightColor.copy(u.uSunColor.value);
      const sunI = Number.isFinite(u.uSunIntensity.value) ? u.uSunIntensity.value : 1.0;
      this.uniforms.get('uActiveLightIntensity')!.value = clamp(sunI * 0.18, 0.0, 0.52);
    }

    this.uniforms.get('uHeightFogDensity')!.value = Number.isFinite(u.uHeightFogDensity.value)
      ? u.uHeightFogDensity.value
      : 0.02;

    camera.matrixWorld.extractBasis(this.uCamRight, this.uCamUp, this.uCamForward);
    this.uCamRight.normalize();
    this.uCamUp.normalize();
    this.uCamForward.negate().normalize();

    const fovDeg = Number.isFinite(camera.fov) ? clamp(camera.fov, 15, 110) : 65;
    const tanHalfFov = Math.tan(THREE.MathUtils.degToRad(fovDeg * 0.5));
    const aspect = Number.isFinite(camera.aspect) ? Math.max(camera.aspect, 0.05) : 1.0;
    this.uniforms.get('uTanHalfFov')!.value = tanHalfFov;

    const forwardDot = this.uCamForward.dot(activeDir);
    const rightDot = this.uCamRight.dot(activeDir);
    const upDot = this.uCamUp.dot(activeDir);

    // 2D diagonal shaft orientation pointing toward light source in screen space
    let sx = rightDot;
    let sy = Math.max(upDot, 0.38);
    const sLen = Math.hypot(sx, sy);
    if (sLen > 1e-4) {
      sx /= sLen;
      sy /= sLen;
    } else {
      sx = 0.35;
      sy = 0.93;
    }
    this.uShaftDir2D.set(sx, sy);

    const safeZ = Math.max(forwardDot, 0.14);
    const ndcX = rightDot / (safeZ * tanHalfFov * aspect);
    const ndcY = upDot / (safeZ * tanHalfFov);
    const sunUvX = ndcX * 0.5 + 0.5;
    const sunUvY = ndcY * 0.5 + 0.5;
    this.uSunUv.set(
      Number.isFinite(sunUvX) ? sunUvX : 0.5,
      Number.isFinite(sunUvY) ? sunUvY : 0.5
    );

    const dx = sunUvX < 0 ? -sunUvX : sunUvX > 1 ? sunUvX - 1 : 0;
    const dy = sunUvY < 0 ? -sunUvY : sunUvY > 1 ? sunUvY - 1 : 0;
    const offscreenDist = Math.hypot(dx, dy);
    const offscreenFade = 1.0 - smoothstep(0.18, 1.55, offscreenDist);
    const forwardFade = smoothstep(-0.22, 0.24, forwardDot);

    const totalFade = offscreenFade * forwardFade;
    this.uniforms.get('uSunScreenFade')!.value = Number.isFinite(totalFade)
      ? clamp(totalFade, 0.0, 1.0)
      : 0.0;
  }
}

export class PainterlyGradingEffect extends Effect {
  private readonly uSunDir = new THREE.Vector3(0.0, 0.3, -1.0);

  constructor() {
    super('PainterlyGradingEffect', PAINTERLY_GRADING_FRAGMENT_SHADER, {
      attributes: EffectAttribute.NONE,
      blendFunction: BlendFunction.SRC,
      uniforms: new Map<string, THREE.Uniform<unknown>>([
        ['uSunDir', new THREE.Uniform(new THREE.Vector3(0.0, 0.3, -1.0))],
        ['uBioluminescence', new THREE.Uniform(0.0)],
        ['uFocusAmount', new THREE.Uniform(0.0)],
        ['uUnderwater', new THREE.Uniform(0.0)],
        ['uSubmersionDepth', new THREE.Uniform(0.0)],
        ['uTime', new THREE.Uniform(0.0)]
      ])
    });
    this.uSunDir = this.uniforms.get('uSunDir')!.value as THREE.Vector3;
  }

  public updateState(shared: SharedUniformsContext, focusAmount: number): void {
    const u = shared.uniforms;
    this.uSunDir.copy(u.uSunDir.value);
    this.uniforms.get('uBioluminescence')!.value = Number.isFinite(
      u.uBioluminescence.value
    )
      ? clamp(u.uBioluminescence.value, 0.0, 1.0)
      : 0.0;
    this.uniforms.get('uFocusAmount')!.value = Number.isFinite(focusAmount)
      ? clamp(focusAmount, 0.0, 1.0)
      : 0.0;
    this.uniforms.get('uUnderwater')!.value = Number.isFinite(u.uUnderwater.value)
      ? clamp(u.uUnderwater.value, 0.0, 1.0)
      : 0.0;
    this.uniforms.get('uSubmersionDepth')!.value = Number.isFinite(u.uSubmersionDepth.value)
      ? Math.max(0.0, u.uSubmersionDepth.value)
      : 0.0;
    this.uniforms.get('uTime')!.value = Number.isFinite(u.uTime.value) ? u.uTime.value : 0.0;
  }
}
