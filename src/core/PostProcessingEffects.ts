import * as THREE from 'three';
import { BlendFunction, Effect, EffectAttribute } from 'postprocessing';
import type { QualityPresetConfig } from './QualityPresets';
import type { SharedUniformsContext } from './SharedUniforms';

const GOD_RAYS_FRAGMENT_SHADER = `
uniform vec2 uSunUv;
uniform float uSunScreenFade;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uSunIntensity;
uniform float uHeightFogDensity;
uniform vec3 uCamForward;
uniform vec3 uCamRight;
uniform vec3 uCamUp;
uniform float uTanHalfFov;
uniform float uNumSteps;

float godRayJitter(const in vec2 fragPixel) {
  return fract(52.9829189 * fract(dot(fragPixel, vec2(0.06711056, 0.00583715))));
}

void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
  float elevFade = smoothstep(-0.02, 0.28, uSunDir.y);
  float gate = elevFade * clamp(uSunScreenFade, 0.0, 1.0);
  if (gate <= 1e-4) {
    outputColor = vec4(0.0, 0.0, 0.0, inputColor.a);
    return;
  }

  vec2 ndc = uv * 2.0 - 1.0;
  vec3 viewDir = normalize(
    uCamForward +
    uCamRight * (ndc.x * uTanHalfFov * aspect) +
    uCamUp * (ndc.y * uTanHalfFov)
  );

  float sunCos = max(dot(viewDir, uSunDir), 0.0);
  float miePhase = pow(sunCos, 4.0) * 0.62 + pow(sunCos, 14.0) * 0.44;
  if (miePhase <= 1e-4) {
    outputColor = vec4(0.0, 0.0, 0.0, inputColor.a);
    return;
  }

  vec2 toSun = uSunUv - uv;
  float rayDist = length(toSun);
  vec2 rayDirUv = rayDist > 1e-5 ? toSun / rayDist : vec2(0.0);
  float marchSpan = min(rayDist, 0.78);

  float stepsF = max(uNumSteps, 1.0);
  vec2 stepUv = rayDirUv * (marchSpan / stepsF);
  float stepDecay = pow(0.18, 1.0 / stepsF);
  float jitter = godRayJitter(uv * resolution);

  float selfSky = smoothstep(cameraFar * 0.72, cameraFar * 0.94, -getViewZ(depth));
  float accum = selfSky * (0.14 / stepsF);
  float illumDecay = 1.0;

  for (int i = 0; i < 28; i++) {
    if (float(i) >= stepsF) {
      break;
    }

    vec2 sampleUv = uv + stepUv * (float(i) + jitter);
    if (
      sampleUv.x >= 0.001 &&
      sampleUv.x <= 0.999 &&
      sampleUv.y >= 0.001 &&
      sampleUv.y <= 0.999
    ) {
      float sampleDepth = readDepth(sampleUv);
      float viewDist = -getViewZ(sampleDepth);
      float skyVis = smoothstep(cameraFar * 0.72, cameraFar * 0.94, viewDist);

      if (skyVis > 0.002) {
        vec3 sampleColor = texture2D(inputBuffer, sampleUv).rgb;
        float sampleLum = dot(sampleColor, vec3(0.2126, 0.7152, 0.0722));
        float cloudTransmission = mix(0.26, 1.15, smoothstep(0.10, 1.05, sampleLum));
        accum += skyVis * cloudTransmission * illumDecay * (1.0 / stepsF);
      }
    }

    illumDecay *= stepDecay;
  }

  float radialFalloff = 1.0 - smoothstep(0.18, 1.12, rayDist);
  float mistBoost = mix(0.62, 1.22, smoothstep(0.005, 0.036, uHeightFogDensity));
  float rayIntensity = clamp(uSunIntensity * 0.14, 0.0, 0.36) * gate * miePhase * radialFalloff * mistBoost;

  vec3 amberGold = vec3(1.0, 0.82, 0.58);
  vec3 rayColor = mix(uSunColor, uSunColor * amberGold * 1.15, 0.42);
  vec3 scatter = max(rayColor * (accum * rayIntensity), vec3(0.0));

  outputColor = vec4(scatter, inputColor.a);
}
`;

const PAINTERLY_GRADING_FRAGMENT_SHADER = `
uniform vec3 uSunDir;
uniform float uBioluminescence;
uniform float uFocusAmount;

void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  vec3 col = max(inputColor.rgb, vec3(0.0));
  float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));

  float bio = clamp(uBioluminescence, 0.0, 1.0);
  float dayFactor = smoothstep(-0.04, 0.25, uSunDir.y) * (1.0 - 0.65 * bio);

  // Kappa cool cerulean/violet shadow undertone (#292D5C / #2F477F linear harmony, zero muddy grey)
  float shadowMask = (1.0 - smoothstep(0.012, 0.26, lum)) * (1.0 - 0.56 * bio);
  vec3 kappaShadowTint = vec3(0.84, 0.93, 1.22);
  vec3 kappaShadowLift = vec3(0.009, 0.014, 0.038);
  col = col * mix(vec3(1.0), kappaShadowTint, shadowMask * 0.52) +
    kappaShadowLift * shadowMask * (0.24 + 0.34 * dayFactor);

  // Warm golden-olive & sunlit ochre highlights (#FFE8BE / #FFC876 linear harmony)
  float highlightMask = smoothstep(0.20, 1.08, lum) * dayFactor;
  col *= mix(vec3(1.0), vec3(1.058, 1.022, 0.915), highlightMask * 0.56);

  // Pre-AgX painterly gouache contrast & selective vibrance so AgX preserves lush chroma
  vec3 graded = pow(max(col, vec3(1e-5)), vec3(1.035)) * 1.032;
  float maxC = max(graded.r, max(graded.g, graded.b));
  float minC = min(graded.r, min(graded.g, graded.b));
  float sat = (maxC - minC) / max(maxC, 1e-4);
  float vibrance = (1.0 - sat) * 0.145;
  float gradedLum = dot(graded, vec3(0.2126, 0.7152, 0.0722));
  graded = mix(vec3(gradedLum), graded, 1.0 + vibrance);

  // Subtle contemplative edge vignette (~0.125 resting -> ~0.37 during ColossalFocus)
  vec2 centered = uv - 0.5;
  centered.x *= mix(1.0, aspect, 0.32);
  float edgeDist = length(centered);
  float vigMask = smoothstep(0.34, 0.89, edgeDist);
  float vigStrength = mix(0.125, 0.37, clamp(uFocusAmount, 0.0, 1.0));
  vec3 vigCoolEdge = vec3(0.83, 0.87, 0.97);
  graded *= mix(vec3(1.0), vigCoolEdge * (1.0 - vigStrength), vigMask);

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
  private readonly uSunDir = new THREE.Vector3(0.0, 0.3, -1.0);
  private readonly uSunColor = new THREE.Color(1.0, 0.85, 0.65);
  private readonly uCamForward = new THREE.Vector3(0.0, 0.0, -1.0);
  private readonly uCamRight = new THREE.Vector3(1.0, 0.0, 0.0);
  private readonly uCamUp = new THREE.Vector3(0.0, 1.0, 0.0);

  constructor(initialSteps = 28) {
    super('VolumetricGodRaysEffect', GOD_RAYS_FRAGMENT_SHADER, {
      attributes: EffectAttribute.DEPTH,
      blendFunction: BlendFunction.ADD,
      uniforms: new Map<string, THREE.Uniform<unknown>>([
        ['uSunUv', new THREE.Uniform(new THREE.Vector2(0.5, 0.5))],
        ['uSunScreenFade', new THREE.Uniform(0.0)],
        ['uSunDir', new THREE.Uniform(new THREE.Vector3(0.0, 0.3, -1.0))],
        ['uSunColor', new THREE.Uniform(new THREE.Color(1.0, 0.85, 0.65))],
        ['uSunIntensity', new THREE.Uniform(1.0)],
        ['uHeightFogDensity', new THREE.Uniform(0.02)],
        ['uCamForward', new THREE.Uniform(new THREE.Vector3(0.0, 0.0, -1.0))],
        ['uCamRight', new THREE.Uniform(new THREE.Vector3(1.0, 0.0, 0.0))],
        ['uCamUp', new THREE.Uniform(new THREE.Vector3(0.0, 1.0, 0.0))],
        ['uTanHalfFov', new THREE.Uniform(Math.tan(THREE.MathUtils.degToRad(32.5)))],
        ['uNumSteps', new THREE.Uniform(initialSteps)]
      ])
    });

    this.uSunUv = this.uniforms.get('uSunUv')!.value as THREE.Vector2;
    this.uSunDir = this.uniforms.get('uSunDir')!.value as THREE.Vector3;
    this.uSunColor = this.uniforms.get('uSunColor')!.value as THREE.Color;
    this.uCamForward = this.uniforms.get('uCamForward')!.value as THREE.Vector3;
    this.uCamRight = this.uniforms.get('uCamRight')!.value as THREE.Vector3;
    this.uCamUp = this.uniforms.get('uCamUp')!.value as THREE.Vector3;
  }

  public setNumSteps(steps: number): void {
    const clamped = clamp(Math.round(steps), 8, 28);
    this.uniforms.get('uNumSteps')!.value = clamped;
  }

  public updateFromCamera(
    camera: THREE.PerspectiveCamera,
    shared: SharedUniformsContext,
    preset: QualityPresetConfig
  ): void {
    const u = shared.uniforms;
    this.setNumSteps(preset.name === 'Ultra' ? 16 : 10);

    const sunDir = u.uSunDir.value;
    this.uSunDir.copy(sunDir);
    this.uSunColor.copy(u.uSunColor.value);
    this.uniforms.get('uSunIntensity')!.value = Number.isFinite(u.uSunIntensity.value)
      ? u.uSunIntensity.value
      : 1.0;
    this.uniforms.get('uHeightFogDensity')!.value = Number.isFinite(
      u.uHeightFogDensity.value
    )
      ? u.uHeightFogDensity.value
      : 0.015;

    camera.matrixWorld.extractBasis(this.uCamRight, this.uCamUp, this.uCamForward);
    this.uCamRight.normalize();
    this.uCamUp.normalize();
    this.uCamForward.negate().normalize();

    const fovDeg = Number.isFinite(camera.fov) ? clamp(camera.fov, 15, 110) : 65;
    const tanHalfFov = Math.tan(THREE.MathUtils.degToRad(fovDeg * 0.5));
    const aspect = Number.isFinite(camera.aspect) ? Math.max(camera.aspect, 0.05) : 1.0;
    this.uniforms.get('uTanHalfFov')!.value = tanHalfFov;

    const forwardDot = this.uCamForward.dot(sunDir);
    const rightDot = this.uCamRight.dot(sunDir);
    const upDot = this.uCamUp.dot(sunDir);

    const safeZ = Math.max(forwardDot, 0.12);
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
    const offscreenFade = 1.0 - smoothstep(0.10, 0.95, offscreenDist);
    const forwardFade = smoothstep(-0.18, 0.28, forwardDot);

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
        ['uFocusAmount', new THREE.Uniform(0.0)]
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
  }
}
