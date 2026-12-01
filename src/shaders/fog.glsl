#ifndef LUMYNS_FOG_GLSL
#define LUMYNS_FOG_GLSL

#include "./common.glsl"

vec3 computeKappaCoolFog() {
  vec3 kappaTwilight = srgbToLinear(vec3(0.3569, 0.3451, 0.5882)); // #5B5896 periwinkle-violet
  vec3 kappaCerulean = srgbToLinear(vec3(0.2235, 0.3294, 0.5686)); // #395491 clean cerulean-indigo
  vec3 coolFloor = mix(uShadowTintColor * 1.55, mix(kappaCerulean, kappaTwilight, 0.55), 0.62);
  return mix(uAmbientSkyColor * 0.92, coolFloor, 0.54);
}

vec3 computeFogScatterColor(vec3 rayDir) {
  float dirLen = length(rayDir);
  vec3 dir = dirLen > 1e-4 ? rayDir / dirLen : vec3(0.0, 1.0, 0.0);

  float sunCos = saturate(dot(dir, uSunDir));
  float sunVisScatter = smoothstep(-0.10, 0.12, uSunDir.y);

  // Active specifically during warm low-sun phases (Dawn 0.26-0.275, Sunset 0.75, gentle at Golden Hour 0.68)
  // and zero at Morning (0.35), Solar Noon (0.50), Twilight (0.81), and Night (0.00).
  float lowSunHorizon = smoothstep(-0.10, 0.04, uSunDir.y) * (1.0 - smoothstep(0.18, 0.52, uSunDir.y));
  float fogWarmth = saturate((uFogColor.r - uFogColor.b) * 2.2);
  float coolShiftWeight = lowSunHorizon * fogWarmth;

  float sunCone = safePow(sunCos, 9.0) * sunVisScatter;
  float sunBroad = safePow(sunCos, 2.2) * sunVisScatter;

  vec3 kappaTwilightCool = computeKappaCoolFog();
  // Sunset (0.68..0.81) wraps a warm copper-rose / golden-amber afterglow belt around the whole valley,
  // while Misty Dawn (0.24..0.29) keeps cool lavender-periwinkle anti-solar mist.
  float sunsetPhase = smoothstep(0.67, 0.72, uTimeOfDay) * (1.0 - smoothstep(0.79, 0.84, uTimeOfDay));
  float antiSolarWarm = mix(1.0, 0.58 * sunsetPhase, coolShiftWeight);
  vec3 baseHorizon = mix(kappaTwilightCool, uFogColor, mix(antiSolarWarm, 1.0, sunBroad));

  vec3 sunGlow = max(uFogColor, uSunColor * clamp(uSunIntensity * mix(0.58, 0.74, sunsetPhase), 0.40, 1.25));
  vec3 scatterColor = mix(baseHorizon, sunGlow, sunCone * mix(0.52, 0.68, sunsetPhase));

  float moonVisScatter = smoothstep(-0.05, 0.25, uMoonDir.y) * (1.0 - sunVisScatter * 0.9);
  float moonScatter = safePow(saturate(dot(dir, uMoonDir)), 8.0) * moonVisScatter * 0.18;
  vec3 moonColor = srgbToLinear(vec3(0.7843, 0.8627, 0.9490));

  scatterColor = mix(scatterColor, max(scatterColor, moonColor * 0.30), moonScatter);
  return scatterColor;
}

vec3 applyAtmosphericFog(vec3 color, vec3 worldPos, vec3 camPos) {
  vec3 ray = worldPos - camPos;
  float dist = length(ray);
  if (dist < 1e-4) {
    return color;
  }
  vec3 rayDir = ray / dist;

  // Handle planar reflection virtualCamera below uWaterLevel cleanly
  float safeCamY = camPos.y < uWaterLevel
    ? uWaterLevel + abs(camPos.y - uWaterLevel)
    : camPos.y;

  float avgElev = 0.5 * (safeCamY + worldPos.y);
  float altClear = 1.0 - 0.42 * smoothstep(24.0, 220.0, avgElev);
  float distRamp = smoothstep(32.0, 155.0, dist);
  float distOpticalDepth = dist * uFogDensity * 0.44 * altClear * distRamp;

  // Basin-locked valley mist (y < 22m, peaking around uHeightFogBase = 18.0, fading rapidly on slopes)
  float fogFalloff = 0.112;
  float y0 = max(safeCamY - uHeightFogBase, -6.0);
  float y1 = max(worldPos.y - uHeightFogBase, -6.0);
  float dyA = (y1 - y0) * fogFalloff;
  float heightAvg = abs(dyA) > 1e-3
    ? (exp(-fogFalloff * y0) - exp(-fogFalloff * y1)) / dyA
    : exp(-fogFalloff * y0) * (1.0 - 0.5 * dyA);

  float mistRamp = smoothstep(95.0, 360.0, dist);
  float valleyMistDepth = min(uHeightFogDensity * max(heightAvg, 0.0) * dist * mistRamp * 0.017, 0.58);

  float totalTransmittance = exp(-(distOpticalDepth + valleyMistDepth));
  float maxFog = mix(0.84, 0.66, smoothstep(18.0, 160.0, worldPos.y));
  float fogFactor = min(saturate(1.0 - totalTransmittance), maxFog);

  float sunVisScatter = smoothstep(-0.10, 0.12, uSunDir.y);
  float sunCone = safePow(saturate(dot(rayDir, uSunDir)), 7.5) * sunVisScatter;
  float lowSunHorizon = smoothstep(-0.10, 0.04, uSunDir.y) * (1.0 - smoothstep(0.18, 0.52, uSunDir.y));
  float coolShiftWeight = lowSunHorizon * saturate((uFogColor.r - uFogColor.b) * 2.2);

  vec3 kappaCoolFog = computeKappaCoolFog();
  float elevCool = smoothstep(12.0, 85.0, worldPos.y);
  float ridgeCoolBlend = (1.0 - sunCone) * elevCool * mix(0.42, 0.72, coolShiftWeight);
  vec3 scatterColor = mix(computeFogScatterColor(rayDir), kappaCoolFog, ridgeCoolBlend);
  return mix(scatterColor, color, 1.0 - fogFactor);
}

#endif
