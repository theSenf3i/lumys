#include "./common.glsl"
#include "./fog.glsl"

uniform sampler2D tReflection;
uniform sampler2D uWaterDepthMap;
uniform sampler2D uRiverFlowMap;

varying vec3 vWorldPos;
varying vec4 vReflectionCoord;

float fbm2DWater(vec2 p) {
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  return noise2D(p) * 0.68 + noise2D(rot * p * 2.04 + vec2(17.13, 31.71)) * 0.32;
}

float waterWaveHeight(vec2 xz, float timeVal) {
  vec2 windDrift = uWindDir * timeVal * (0.22 + uWindStrength * 0.18);
  float n1 = noise2D(xz * 0.34 + windDrift * 0.62);
  float n2 = noise2D(xz * 0.92 - vec2(windDrift.y, -windDrift.x) * 0.88 + vec2(4.7, 9.2));
  return n1 * 0.68 + n2 * 0.32;
}

float advectedWaveHeight(vec2 xz, vec2 flow) {
  float speed = 0.12;
  float phase0 = fract(uTime * speed);
  float phase1 = fract(uTime * speed + 0.5);
  float blend = abs(phase0 * 2.0 - 1.0);

  vec2 flowOffset = flow * 12.5;
  float h0 = waterWaveHeight(xz - flowOffset * phase0, uTime);
  float h1 = waterWaveHeight(xz - flowOffset * phase1 + vec2(11.4, 7.8), uTime);
  return mix(h0, h1, blend);
}

void main() {
  vec2 dataUV = terrainDataUV(vWorldPos.xz);
  float waterDepth = max(texture2D(uWaterDepthMap, dataUV).r, 0.0);
  if (waterDepth <= 0.015) {
    discard;
  }

  vec3 viewVec = cameraPosition - vWorldPos;
  float viewDist = length(viewVec);
  vec3 V = viewDist > 1e-4 ? viewVec / viewDist : vec3(0.0, 1.0, 0.0);

  float shoreWarp = (waterDepth < 0.25 && viewDist < 180.0)
    ? (fbm2DWater(vWorldPos.xz * 0.55) - 0.5) * 0.042
    : 0.0;
  float organicDepth = waterDepth + shoreWarp;
  if (organicDepth <= 0.015) {
    discard;
  }

  float edgeAlpha = smoothstep(0.015, 0.18, organicDepth);
  if (viewDist >= 760.0 && (-V.y) <= 0.036) {
    gl_FragColor = vec4(computeFogScatterColor(-V), edgeAlpha);
    return;
  }

  vec2 flow = texture2D(uRiverFlowMap, dataUV).rg;

  // Calm glassy Kappa water ripples (extra_t382s dark-mirror reflection clarity)
  float eps = 0.18;
  float waveDetailFade = 1.0 - smoothstep(180.0, 260.0, viewDist);
  float waveAmp = 0.095 * smoothstep(0.02, 0.45, waterDepth) * waveDetailFade / (1.0 + 0.0045 * viewDist);
  vec2 waveGrad = vec2(0.0);
  if (waveAmp > 1e-4) {
    float hC = advectedWaveHeight(vWorldPos.xz, flow);
    float hX = advectedWaveHeight(vWorldPos.xz + vec2(eps, 0.0), flow);
    float hZ = advectedWaveHeight(vWorldPos.xz + vec2(0.0, eps), flow);
    waveGrad = vec2(hC - hX, hC - hZ) * (waveAmp / eps);
  }

  vec2 rippleGrad = vec2(0.0);
  float rippleFoam = 0.0;
  if (viewDist < 340.0) {
    for (int i = 0; i < MAX_RIPPLES; i++) {
      vec4 r = uRipples[i];
      float age = uTime - r.z;
      if (r.w > 0.001 && age > 0.0 && age < 4.5) {
        vec2 diff = vWorldPos.xz - r.xy;
        float d = length(diff);
        float radius = age * 2.8;
        float dr = d - radius;
        float band = exp(-(dr * dr) * 1.45) * exp(-age * 0.85) * r.w;
        float dWave = -cos(dr * 7.5) * band * 0.48;
        vec2 dir = vec2(safeDiv(diff.x, max(d, 1e-4)), safeDiv(diff.y, max(d, 1e-4)));
        rippleGrad += dir * dWave * smoothstep(0.0, 0.25, d);
        rippleFoam += band * 0.38;
      }
    }
  }

  vec3 N = normalize(vec3(waveGrad.x + rippleGrad.x, 1.0, waveGrad.y + rippleGrad.y));

  float sunVis = smoothstep(-0.08, 0.12, uSunDir.y);
  float moonVis = smoothstep(-0.05, 0.25, uMoonDir.y) * (1.0 - sunVis * 0.86);
  vec3 colMoonSilver = srgbToLinear(vec3(0.7843, 0.8627, 0.9490));
  vec3 colShallowTurq = srgbToLinear(vec3(0.0784, 0.4863, 0.4549));  // #147C74 luminous turquoise-emerald shallow
  vec3 colDeepGlass = srgbToLinear(vec3(0.0235, 0.1020, 0.1255));    // #061A20 rich dark obsidian-emerald mirror
  vec3 colDeepIndigo = srgbToLinear(vec3(0.0510, 0.1176, 0.2314));   // #0D1E3B dark indigo glass

  // Underwater underside rendering: rippled cerulean/emerald ceiling + Snell's window refraction sheen
  if (!gl_FrontFacing || uUnderwater > 0.5) {
    vec3 upRay = -V;
    float cosUp = saturate(dot(N, upRay));
    // Snell's window critical angle for water (~48.6 deg -> cos ~ 0.66), gently rippled by surface waves
    float snellWindow = smoothstep(0.52, 0.74, cosUp);

    vec3 colCerulean = srgbToLinear(vec3(0.16, 0.62, 0.72));
    vec3 colEmeraldSheen = srgbToLinear(vec3(0.06, 0.36, 0.44));
    vec3 colNightAqua = srgbToLinear(vec3(0.04, 0.20, 0.28));

    vec3 skyCeiling = mix(colNightAqua, colCerulean, 0.24 + 0.76 * sunVis);
    skyCeiling = mix(skyCeiling, uAmbientSkyColor * 0.95 + colShallowTurq * 0.45, 0.45 * sunVis);
    skyCeiling += colMoonSilver * moonVis * 0.24;

    // Total internal reflection sheen outside Snell's window
    float rippleShimmer = smoothstep(0.28, 0.85, advectedWaveHeight(vWorldPos.xz * 1.45, flow));
    vec3 tirMirror = mix(colDeepGlass * 1.4, colEmeraldSheen, 0.48 + 0.35 * sunVis);
    tirMirror += colShallowTurq * rippleShimmer * (0.18 + 0.26 * sunVis + 0.12 * uBioluminescence);

    vec3 underColor = mix(tirMirror, skyCeiling, snellWindow);

    // Refracted solar & lunar shimmer streaming through Snell's window
    vec3 refractedSunDir = normalize(vec3(uSunDir.x * 0.75, max(uSunDir.y, 0.18), uSunDir.z * 0.75));
    float sunThrough = safePow(saturate(dot(normalize(upRay + vec3(N.x, 0.0, N.z) * 0.25), refractedSunDir)), 28.0);
    float sunBroad = safePow(saturate(dot(upRay, refractedSunDir)), 5.0);
    underColor += mix(uSunColor, colCerulean * 1.6, 0.28) * min(uSunIntensity, 2.0) * sunVis *
      (sunThrough * 1.15 + sunBroad * 0.28) * (0.35 + 0.65 * snellWindow);

    vec3 refractedMoonDir = normalize(vec3(uMoonDir.x * 0.75, max(uMoonDir.y, 0.22), uMoonDir.z * 0.75));
    float moonThrough = safePow(saturate(dot(upRay, refractedMoonDir)), 22.0);
    underColor += colMoonSilver * moonVis * moonThrough * 0.65 * (0.4 + 0.6 * snellWindow);

    // Soft bright Fresnel ring right along the Snell's window rim
    float snellRim = smoothstep(0.46, 0.62, cosUp) * (1.0 - smoothstep(0.64, 0.80, cosUp));
    underColor += mix(colShallowTurq, colCerulean * 1.35, sunVis) * snellRim * (0.28 + 0.22 * rippleShimmer);

    // Keep translucent inside Snell's window so sky/sun shine through, richer mirror outside
    float underAlpha = mix(0.84, 0.42, snellWindow) * edgeAlpha;
    vec3 foggedUnder = applyAtmosphericFog(underColor, vWorldPos, cameraPosition);
    gl_FragColor = vec4(foggedUnder, underAlpha);
    return;
  }

  // Dark-mirror Kappa water troughs (#061A20 / #0D1E3B) vs luminous turquoise-emerald shallows (#147A74)

  vec2 refractedXZ = vWorldPos.xz + N.xz * min(waterDepth * 0.55, 0.95);
  float bedFade = 1.0 - smoothstep(10.0, 44.0, viewDist);
  float bedPatch = bedFade > 0.02
    ? mix(0.5, kappaBrushPatch(refractedXZ * 1.6), bedFade)
    : 0.5;
  vec3 colRiverSand = srgbToLinear(vec3(0.5098, 0.4510, 0.3216));
  vec3 colRiverSlate = srgbToLinear(vec3(0.1451, 0.2667, 0.4392));
  vec3 bedAlbedo = mix(colRiverSlate * 0.85, colRiverSand * 0.96, smoothstep(0.28, 0.72, bedPatch));
  bedAlbedo = mix(bedAlbedo, colShallowTurq * 1.15, smoothstep(0.12, 0.95, waterDepth) * 0.58);

  // Crisp animated underwater caustics in luminous shallows
  vec3 transmittance = exp(-vec3(0.65, 0.22, 0.18) * waterDepth * 2.35);
  float causticSunElev = smoothstep(0.05, 0.45, uSunDir.y);
  float causticDistFade = 1.0 - smoothstep(45.0, 110.0, viewDist);
  float causticMask = smoothstep(0.04, 0.18, waterDepth) * (1.0 - smoothstep(0.45, 1.65, waterDepth)) * causticDistFade;
  vec3 causticLight = vec3(0.0);
  if (causticMask * sunVis * causticSunElev > 0.002) {
    float cA = noise2D(refractedXZ * 5.2 + vec2(uTime * 0.30, uTime * 0.22));
    float cB = noise2D(refractedXZ * 7.0 - vec2(uTime * 0.24, -uTime * 0.28) + vec2(cA * 0.55));
    float cDapple = smoothstep(0.26, 0.76, noise2D(refractedXZ * 1.75 + vec2(uTime * 0.08)));
    float causticPattern = safePow(1.0 - abs(cA - cB), 10.0) * cDapple;
    causticLight = mix(uSunColor, colShallowTurq * 2.2, 0.25) * min(uSunIntensity, 2.0) * sunVis * causticSunElev * causticPattern * causticMask * transmittance * 0.24;
  }

  float lowSunWater = 1.0 - smoothstep(0.06, 0.46, uSunDir.y);
  vec3 bedSunColor = mix(uSunColor, vec3(max(luma(uSunColor), 1e-4)) * vec3(1.12, 1.06, 0.78), lowSunWater * 0.48);
  vec3 bedLighting = uAmbientSkyColor * 0.44 + bedSunColor * min(uSunIntensity, 2.1) * sunVis * 0.48 + colMoonSilver * moonVis * 0.16;
  vec3 refractedBed = bedAlbedo * bedLighting;

  // Deep water stays dark colored glass so vivid rose/lilac/gold sky reflections pop cleanly (extra_t382s)
  vec3 deepBase = mix(colDeepGlass, colDeepIndigo, smoothstep(1.2, 5.5, waterDepth) * 0.52);
  vec3 deepVolumeColor = deepBase * (uAmbientSkyColor * 0.42 + uSunColor * uSunIntensity * sunVis * 0.10 + uShadowTintColor * 0.46 + colMoonSilver * moonVis * 0.18);
  vec3 shallowGlow = colShallowTurq * (0.24 + 0.34 * sunVis) * smoothstep(0.02, 0.35, waterDepth) * (1.0 - smoothstep(0.45, 1.6, waterDepth));
  vec3 waterBody = mix(deepVolumeColor, refractedBed, transmittance) + shallowGlow + causticLight;

  // Crisp dark-glass planar reflection mirroring vivid Kappa sky & Colossals
  vec2 reflProj = vec2(safeDiv(vReflectionCoord.x, vReflectionCoord.w), safeDiv(vReflectionCoord.y, vReflectionCoord.w));
  float reflDistortScale = 0.024 * smoothstep(0.0, 0.45, waterDepth) / (1.0 + 0.008 * viewDist);
  vec2 reflUV = clamp(reflProj + vec2(N.x * 1.15, N.z * 0.58) * reflDistortScale, vec2(0.002), vec2(0.998));
  vec3 fallbackRefl = mix(computeFogScatterColor(reflect(-V, N)), uAmbientSkyColor * 0.68, 0.36);
  vec3 planarRefl = vReflectionCoord.w > 1e-4 ? texture2D(tReflection, reflUV).rgb : fallbackRefl;

  // Dark-mirror illustrated glass Fresnel (extra_t382s: deep obsidian-emerald glass mirroring rose/lilac/gold sky)
  float cosTheta = saturate(dot(N, V));
  float fresnel = 0.08 + 0.92 * safePow(1.0 - cosTheta, 3.8);
  vec3 darkMirrorTint = mix(vec3(0.68, 0.80, 0.86), vec3(0.92, 0.96, 1.0), smoothstep(0.12, 0.72, 1.0 - cosTheta));
  vec3 waterColor = mix(waterBody, planarRefl * darkMirrorTint, fresnel * 0.82);

  // Solar & lunar HDR specular glints
  vec3 halfSunRaw = uSunDir + V;
  float halfSunLen = length(halfSunRaw);
  vec3 halfSun = halfSunLen > 1e-4 ? halfSunRaw / halfSunLen : vec3(0.0, 1.0, 0.0);
  float sunSpecTight = safePow(saturate(dot(N, halfSun)), 260.0) * 2.8;
  float sunSpecBroad = safePow(saturate(dot(N, halfSun)), 34.0) * 0.24;

  vec3 halfMoonRaw = uMoonDir + V;
  float halfMoonLen = length(halfMoonRaw);
  vec3 halfMoon = halfMoonLen > 1e-4 ? halfMoonRaw / halfMoonLen : vec3(0.0, 1.0, 0.0);
  float moonSpec = safePow(saturate(dot(N, halfMoon)), 160.0) * 0.78;
  waterColor += uSunColor * uSunIntensity * sunVis * (sunSpecTight + sunSpecBroad) * smoothstep(0.01, 0.14, waterDepth);
  waterColor += colMoonSilver * moonVis * moonSpec * smoothstep(0.01, 0.14, waterDepth);

  // Crisp stylized illustrated shoreline foam + ripple rings
  float foamDistFade = 1.0 - smoothstep(140.0, 240.0, viewDist);
  float shoreZone = smoothstep(0.028, 0.09, organicDepth) * (1.0 - smoothstep(0.13, 0.34, organicDepth)) * foamDistFade;
  if (shoreZone > 0.002 || rippleFoam > 0.002) {
    vec2 foamFlow = flow * (uTime * 0.14);
    float foamPattern = kappaBrushPatch(vWorldPos.xz * 1.25 + vec2(uTime * 0.05, -uTime * 0.04) + foamFlow);
    float shoreFoam = shoreZone * smoothstep(0.42, 0.62, foamPattern);
    float foamFactor = saturate(shoreFoam * 0.92 + rippleFoam * smoothstep(0.36, 0.66, foamPattern));
    vec3 foamLight = uAmbientSkyColor * 0.68 + uSunColor * min(uSunIntensity, 2.0) * sunVis * 0.50 + colMoonSilver * moonVis * 0.24;
    vec3 foamColor = foamLight * vec3(0.95, 0.98, 1.0);
    waterColor = mix(waterColor, foamColor, foamFactor * 0.76);
  }

  vec3 foggedWater = applyAtmosphericFog(waterColor, vWorldPos, cameraPosition);
  gl_FragColor = vec4(foggedWater, edgeAlpha);
}
