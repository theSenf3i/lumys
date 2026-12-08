#ifndef LUMYNS_FOG_GLSL
#define LUMYNS_FOG_GLSL

#include "./common.glsl"

vec3 computeKappaCoolFog() {
  vec3 kappaTwilight = srgbToLinear(vec3(0.4510, 0.4078, 0.7451)); // #7368BE luminous Kappa periwinkle-lilac
  vec3 kappaCerulean = srgbToLinear(vec3(0.2471, 0.3843, 0.7255)); // #3F62B9 vivid cerulean-cobalt
  vec3 coolFloor = mix(uShadowTintColor * 1.85, mix(kappaCerulean, kappaTwilight, 0.58), 0.68);
  return mix(uAmbientSkyColor * 0.94, coolFloor, 0.58);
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

  vec3 sunGlow = max(uFogColor, uSunColor * clamp(uSunIntensity * mix(0.56, 0.72, sunsetPhase), 0.42, 1.32));
  vec3 scatterColor = mix(baseHorizon, sunGlow, sunCone * mix(0.58, 0.74, sunsetPhase));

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

  // Band 1 (0..110m): crystal clear foreground (zero milky cataract).
  // Band 2 (110..420m): luminous aerial depth + low drifting valley basin mist (y < 24m).
  float avgElev = 0.5 * (safeCamY + worldPos.y);
  float altClear = 1.0 - 0.34 * smoothstep(26.0, 220.0, avgElev);
  float distRamp = smoothstep(92.0, 240.0, dist);
  float distOpticalDepth = dist * uFogDensity * 0.58 * altClear * distRamp;

  // Basin-locked drifting valley mist (y < 24m, peaking around uHeightFogBase = 18.0, fading cleanly up slopes)
  float fogFalloff = 0.118;
  float y0 = max(safeCamY - uHeightFogBase, -6.0);
  float y1 = max(worldPos.y - uHeightFogBase, -6.0);
  float dyA = (y1 - y0) * fogFalloff;
  float heightAvg = abs(dyA) > 1e-3
    ? (exp(-fogFalloff * y0) - exp(-fogFalloff * y1)) / dyA
    : exp(-fogFalloff * y0) * (1.0 - 0.5 * dyA);

  float mistRamp = smoothstep(110.0, 345.0, dist);
  float basinMask = 1.0 - smoothstep(16.0, 32.0, worldPos.y);
  vec2 mistUv = worldPos.xz * 0.0048 - uWindDir * (uTime * 0.011);
  float mistDrift = 0.80 + 0.40 * noise2D(mistUv);
  float valleyMistDepth = min(
    uHeightFogDensity * max(heightAvg, 0.0) * dist * mistRamp * (0.022 + 0.010 * basinMask) * mistDrift,
    0.72
  );

  float baseFog = saturate(1.0 - exp(-(distOpticalDepth + valleyMistDepth)));

  // Band 3 (460..760m + world border perimeter veil):
  // Smooth exponential-smoothstep closure reaching exact 1.0 seamless blend into sky horizon scatter,
  // completely dissolving the outer 2048m terrain edge from every walkable angle (including r = 720m outward)
  // while keeping tall distant mountain silhouettes readable through luminous aerial haze.
  float farRamp = smoothstep(460.0, 760.0, dist);
  float farClosure = mix(farRamp * farRamp, farRamp, 0.42);
  float edgeDist = max(abs(worldPos.x), abs(worldPos.z));
  float edgeVeil = smoothstep(840.0, 995.0, edgeDist);
  float lowHorizonMask = 1.0 - smoothstep(0.036, 0.135, rayDir.y);

  float horizonClosure = max(farClosure * lowHorizonMask, edgeVeil);
  float ridgeAerialVeil = farClosure * 0.72;
  float fogFactor = saturate(max(baseFog, max(horizonClosure, ridgeAerialVeil)));

  float sunVisScatter = smoothstep(-0.10, 0.12, uSunDir.y);
  float sunCone = safePow(saturate(dot(rayDir, uSunDir)), 7.5) * sunVisScatter;
  float lowSunHorizon = smoothstep(-0.10, 0.04, uSunDir.y) * (1.0 - smoothstep(0.18, 0.52, uSunDir.y));
  float coolShiftWeight = lowSunHorizon * saturate((uFogColor.r - uFogColor.b) * 2.2);

  vec3 horizonTarget = computeFogScatterColor(rayDir);
  vec3 kappaCoolFog = computeKappaCoolFog();
  float elevCool = smoothstep(14.0, 88.0, worldPos.y);
  // Taper ridge tint to 0 as horizonClosure -> 1.0 so the far horizon matches sky.frag.glsl bit-for-bit
  float ridgeCoolBlend = (1.0 - sunCone) * elevCool * mix(0.40, 0.68, coolShiftWeight) * (1.0 - horizonClosure);
  vec3 scatterColor = mix(horizonTarget, kappaCoolFog, ridgeCoolBlend);
  return mix(scatterColor, color, 1.0 - fogFactor);
}

#endif
