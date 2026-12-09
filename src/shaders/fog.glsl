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

vec3 computeUnderwaterFogColor(vec3 rayDir) {
  float dirLen = length(rayDir);
  vec3 dir = dirLen > 1e-4 ? rayDir / dirLen : vec3(0.0, 1.0, 0.0);

  float sunVis = smoothstep(-0.10, 0.16, uSunDir.y);
  float moonVis = smoothstep(-0.05, 0.24, uMoonDir.y) * (1.0 - sunVis * 0.86);
  float depthAtten = exp(-clamp(uSubmersionDepth, 0.0, 24.0) * 0.055);

  vec3 dayDeepTeal = srgbToLinear(vec3(0.0392, 0.2588, 0.3176));    // #0A4251 deep serene teal
  vec3 dayMidAqua = srgbToLinear(vec3(0.0784, 0.4431, 0.4902));     // #14717D luminous aquamarine
  vec3 dayUpperCyan = srgbToLinear(vec3(0.1451, 0.5922, 0.6314));   // #2597A1 sunlit surface glow
  vec3 nightAbyss = srgbToLinear(vec3(0.0235, 0.1059, 0.1686));     // #061B2B velvety nocturnal teal
  vec3 nightBioGlow = srgbToLinear(vec3(0.0588, 0.2745, 0.3294));   // #0F4654 gentle bioluminescent aqua

  float upBlend = smoothstep(-0.35, 0.68, dir.y);
  vec3 dayWater = mix(dayDeepTeal, mix(dayMidAqua, dayUpperCyan, upBlend * 0.72), 0.35 + 0.65 * upBlend);
  dayWater *= mix(0.65, 1.08, depthAtten);

  vec3 nightWater = mix(nightAbyss, nightBioGlow, 0.30 + 0.55 * upBlend + 0.25 * saturate(uBioluminescence));
  vec3 waterFog = mix(nightWater, dayWater, sunVis);

  // Subtle sunlit forward-scatter glow underwater
  float sunCos = saturate(dot(dir, normalize(vec3(uSunDir.x, max(uSunDir.y, 0.15), uSunDir.z))));
  float sunScatter = safePow(sunCos, 5.0) * sunVis * depthAtten;
  vec3 aquaSun = mix(uSunColor, dayUpperCyan * 1.4, 0.52);
  waterFog += aquaSun * clamp(uSunIntensity * 0.22, 0.05, 0.42) * sunScatter;

  // Soft moonlight scatter at night
  float moonScatter = safePow(saturate(dot(dir, uMoonDir)), 6.0) * moonVis;
  vec3 moonColor = srgbToLinear(vec3(0.62, 0.84, 0.94));
  waterFog += moonColor * moonScatter * 0.10;

  return max(waterFog, vec3(0.0));
}

vec3 applyAtmosphericFog(vec3 color, vec3 worldPos, vec3 camPos) {
  vec3 ray = worldPos - camPos;
  float dist = length(ray);
  if (dist < 1e-4) {
    return color;
  }
  vec3 rayDir = ray / dist;

  // Serene translucent underwater depth fog fading gracefully over ~45..95m
  if (uUnderwater > 0.001) {
    vec3 uwFogColor = computeUnderwaterFogColor(rayDir);
    // Gentle wavelength-dependent underwater absorption (reds soften first, turquoise/cyan stays clear up close)
    vec3 waterAbsorption = exp(-vec3(0.026, 0.009, 0.006) * min(dist, 55.0));
    vec3 tintedColor = color * mix(vec3(1.0), waterAbsorption, 0.72);
    float uwNearExp = 1.0 - exp(-max(dist - 4.0, 0.0) * 0.020);
    float uwFarFade = smoothstep(45.0, 95.0, dist);
    float uwFogFactor = saturate(mix(uwNearExp * 0.76, 1.0, uwFarFade));
    vec3 uwResult = mix(tintedColor, uwFogColor, uwFogFactor);
    if (uUnderwater >= 0.999) {
      return uwResult;
    }
    return mix(color, uwResult, uUnderwater);
  }

  // Handle planar reflection virtualCamera below uWaterLevel cleanly
  float safeCamY = camPos.y < uWaterLevel
    ? uWaterLevel + abs(camPos.y - uWaterLevel)
    : camPos.y;

  // Band 1 (0..38m): crystal clear foreground so nearby flora, grass & water shine cleanly.
  // Band 2 (38..220m): tactile enveloping aerial mist + drifting valley moisture softening midground.
  float avgElev = 0.5 * (safeCamY + worldPos.y);
  float altClear = 1.0 - 0.28 * smoothstep(32.0, 220.0, avgElev);
  float distRamp = smoothstep(38.0, 210.0, dist);
  float distOpticalDepth = dist * max(uFogDensity, 0.0011) * 1.45 * altClear * distRamp;

  // Basin-locked drifting valley mist hanging softly across valleys and slopes
  float fogFalloff = 0.085;
  float y0 = max(safeCamY - uHeightFogBase, -6.0);
  float y1 = max(worldPos.y - uHeightFogBase, -6.0);
  float dyA = (y1 - y0) * fogFalloff;
  float heightAvg = abs(dyA) > 1e-3
    ? (exp(-fogFalloff * y0) - exp(-fogFalloff * y1)) / dyA
    : exp(-fogFalloff * y0) * (1.0 - 0.5 * dyA);

  float mistRamp = smoothstep(36.0, 195.0, dist);
  float basinMask = 1.0 - smoothstep(18.0, 44.0, worldPos.y);
  vec2 mistUv = worldPos.xz * 0.0052 - uWindDir * (uTime * 0.012);
  float mistDrift = 0.78 + 0.44 * noise2D(mistUv);
  float valleyMistDepth = min(
    uHeightFogDensity * max(heightAvg, 0.0) * dist * mistRamp * (0.040 + 0.018 * basinMask) * mistDrift,
    0.88
  );

  float baseFog = saturate(1.0 - exp(-(distOpticalDepth + valleyMistDepth)));

  // Band 3 (220..420m + world border veil):
  // Reaches 100% opaque occlusion by 420m across ALL terrain/ridge/horizon elevation angles so nothing
  // reveals the far world edge, while softly preserving high-altitude overhead SkyRay (Nephele, y > 275m).
  float farRamp = smoothstep(220.0, 420.0, dist);
  float farClosure = mix(farRamp * farRamp, farRamp, 0.55);
  float highSkyRelease = smoothstep(275.0, 330.0, worldPos.y) * smoothstep(0.32, 0.55, rayDir.y);
  float fullClosure = farClosure * (1.0 - highSkyRelease * 0.58);
  float edgeDist = max(abs(worldPos.x), abs(worldPos.z));
  float edgeVeil = smoothstep(840.0, 995.0, edgeDist);

  float horizonClosure = max(fullClosure, edgeVeil);
  float fogFactor = saturate(max(baseFog, horizonClosure));

  float sunVisScatter = smoothstep(-0.10, 0.12, uSunDir.y);
  float sunCone = safePow(saturate(dot(rayDir, uSunDir)), 7.5) * sunVisScatter;
  float lowSunHorizon = smoothstep(-0.10, 0.04, uSunDir.y) * (1.0 - smoothstep(0.18, 0.52, uSunDir.y));
  float coolShiftWeight = lowSunHorizon * saturate((uFogColor.r - uFogColor.b) * 2.2);

  vec3 horizonTarget = computeFogScatterColor(rayDir);
  vec3 kappaCoolFog = computeKappaCoolFog();
  float elevCool = smoothstep(14.0, 88.0, worldPos.y);
  // Taper ridge tint to 0 as horizonClosure -> 1.0 so the far horizon matches sky.frag.glsl bit-for-bit
  float ridgeCoolBlend = (1.0 - sunCone) * elevCool * mix(0.36, 0.60, coolShiftWeight) * (1.0 - horizonClosure);
  vec3 scatterColor = mix(horizonTarget, kappaCoolFog, ridgeCoolBlend);
  return mix(scatterColor, color, 1.0 - fogFactor);
}

#endif
