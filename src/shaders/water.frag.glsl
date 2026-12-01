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
  vec2 windDrift = uWindDir * timeVal * (0.24 + uWindStrength * 0.20);
  float n1 = noise2D(xz * 0.36 + windDrift * 0.65);
  float n2 = noise2D(xz * 0.98 - vec2(windDrift.y, -windDrift.x) * 0.95 + vec2(4.7, 9.2));
  return n1 * 0.66 + n2 * 0.34;
}

float advectedWaveHeight(vec2 xz, vec2 flow) {
  float speed = 0.13;
  float phase0 = fract(uTime * speed);
  float phase1 = fract(uTime * speed + 0.5);
  float blend = abs(phase0 * 2.0 - 1.0);

  vec2 flowOffset = flow * 13.5;
  float h0 = waterWaveHeight(xz - flowOffset * phase0, uTime);
  float h1 = waterWaveHeight(xz - flowOffset * phase1 + vec2(11.4, 7.8), uTime);
  return mix(h0, h1, blend);
}

void main() {
  vec2 dataUV = terrainDataUV(vWorldPos.xz);
  float waterDepth = max(texture2D(uWaterDepthMap, dataUV).r, 0.0);
  float shoreWarp = (fbm2DWater(vWorldPos.xz * 0.55) - 0.5) * 0.042;
  float organicDepth = waterDepth + shoreWarp;
  if (waterDepth <= 0.015 || organicDepth <= 0.015) {
    discard;
  }

  float edgeAlpha = smoothstep(0.015, 0.19, organicDepth);
  vec2 flow = texture2D(uRiverFlowMap, dataUV).rg;

  vec3 viewVec = cameraPosition - vWorldPos;
  float viewDist = length(viewVec);
  vec3 V = viewDist > 1e-4 ? viewVec / viewDist : vec3(0.0, 1.0, 0.0);

  // Calm painterly flow-aligned wave normal + interactive ripples (turtle_t388s glassy reflection streaks)
  float eps = 0.18;
  float waveAmp = 0.13 * smoothstep(0.02, 0.45, waterDepth) / (1.0 + 0.004 * viewDist);
  float hC = advectedWaveHeight(vWorldPos.xz, flow);
  float hX = advectedWaveHeight(vWorldPos.xz + vec2(eps, 0.0), flow);
  float hZ = advectedWaveHeight(vWorldPos.xz + vec2(0.0, eps), flow);
  vec2 waveGrad = vec2(hC - hX, hC - hZ) * (waveAmp / eps);

  vec2 rippleGrad = vec2(0.0);
  float rippleFoam = 0.0;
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
      rippleFoam += band * 0.35;
    }
  }

  vec3 N = normalize(vec3(waveGrad.x + rippleGrad.x, 1.0, waveGrad.y + rippleGrad.y));

  // Refracted bed & Beer-Lambert emerald-indigo depth absorption
  float sunVis = smoothstep(-0.08, 0.12, uSunDir.y);
  float moonVis = smoothstep(-0.05, 0.25, uMoonDir.y) * (1.0 - sunVis * 0.85);
  vec3 colMoonSilver = srgbToLinear(vec3(0.7843, 0.8627, 0.9490));
  vec3 deepTeal = srgbToLinear(vec3(0.0431, 0.1922, 0.2471));   // #0B313F rich emerald-teal
  vec3 deepIndigo = srgbToLinear(vec3(0.0980, 0.1686, 0.3294)); // #192B54 cool Kappa deep water indigo

  vec2 refractedXZ = vWorldPos.xz + N.xz * min(waterDepth * 0.65, 1.1);
  float bedFade = 1.0 - smoothstep(10.0, 42.0, viewDist);
  float bedPebble = bedFade > 0.02
    ? mix(0.5, noise2D(refractedXZ * 7.5) * 0.65 + noise2D(refractedXZ * 16.0 + vec2(5.1, 13.7)) * 0.35, bedFade)
    : 0.5;
  float bedSilt = noise2D(refractedXZ * 0.42);
  vec3 colRiverSand = srgbToLinear(vec3(0.4784, 0.4353, 0.3373));
  vec3 colRiverSlate = srgbToLinear(vec3(0.2471, 0.3373, 0.4275));
  vec3 bedAlbedo = mix(colRiverSand * 0.92, colRiverSlate * 0.82, smoothstep(0.30, 0.75, bedPebble * 0.62 + bedSilt * 0.38));

  // Underwater caustics in clear sunlit shallows
  vec3 transmittance = exp(-vec3(0.42, 0.16, 0.10) * waterDepth * 2.15);
  float causticSunElev = smoothstep(0.06, 0.48, uSunDir.y);
  float causticMask = smoothstep(0.05, 0.18, waterDepth) * (1.0 - smoothstep(0.38, 1.55, waterDepth));
  vec3 causticLight = vec3(0.0);
  if (causticMask * sunVis * causticSunElev > 0.002) {
    float cA = noise2D(refractedXZ * 5.6 + vec2(uTime * 0.32, uTime * 0.24));
    float cB = noise2D(refractedXZ * 7.4 - vec2(uTime * 0.25, -uTime * 0.29) + vec2(cA * 0.55));
    float cDapple = smoothstep(0.28, 0.78, noise2D(refractedXZ * 1.85 + vec2(uTime * 0.08)));
    float causticPattern = safePow(1.0 - abs(cA - cB), 12.0) * cDapple;
    causticLight = uSunColor * min(uSunIntensity, 1.65) * sunVis * causticSunElev * causticPattern * causticMask * transmittance * 0.13;
  }

  float lowSunWater = 1.0 - smoothstep(0.05, 0.45, uSunDir.y);
  vec3 bedSunColor = mix(uSunColor, vec3(max(luma(uSunColor), 1e-4)) * vec3(1.12, 1.04, 0.82), lowSunWater * 0.55);
  vec3 bedLighting = uAmbientSkyColor * 0.58 + bedSunColor * min(uSunIntensity, 1.85) * sunVis * 0.36 + colMoonSilver * moonVis * 0.12;
  vec3 refractedBed = bedAlbedo * bedLighting;

  vec3 deepBase = mix(deepTeal, deepIndigo, smoothstep(1.2, 5.5, waterDepth) * 0.42);
  vec3 deepVolumeColor = deepBase * (uAmbientSkyColor * 0.88 + uSunColor * uSunIntensity * sunVis * 0.22 + uShadowTintColor * 0.52 + colMoonSilver * moonVis * 0.18);
  vec3 waterBody = mix(deepVolumeColor, refractedBed, transmittance) + causticLight;

  // Planar reflection lookup with calm anisotropic painterly horizon stretch (turtle_t388s)
  vec2 reflProj = vec2(safeDiv(vReflectionCoord.x, vReflectionCoord.w), safeDiv(vReflectionCoord.y, vReflectionCoord.w));
  float reflDistortScale = 0.036 * smoothstep(0.0, 0.45, waterDepth) / (1.0 + 0.008 * viewDist);
  vec2 reflUV = clamp(reflProj + vec2(N.x * 1.25, N.z * 0.65) * reflDistortScale, vec2(0.002), vec2(0.998));
  vec3 fallbackRefl = mix(computeFogScatterColor(reflect(-V, N)), uAmbientSkyColor * 0.76, 0.42);
  vec3 planarRefl = vReflectionCoord.w > 1e-4 ? texture2D(tReflection, reflUV).rgb : fallbackRefl;

  // Painterly Fresnel (slightly stronger grazing mirror so sky/horizon colors reflect vividly like Kappa)
  float cosTheta = saturate(dot(N, V));
  float fresnel = 0.04 + 0.96 * safePow(1.0 - cosTheta, 4.4);
  vec3 waterColor = mix(waterBody, planarRefl, fresnel * 0.94);

  // Solar & lunar HDR specular glints
  vec3 halfSunRaw = uSunDir + V;
  float halfSunLen = length(halfSunRaw);
  vec3 halfSun = halfSunLen > 1e-4 ? halfSunRaw / halfSunLen : vec3(0.0, 1.0, 0.0);
  float sunSpecTight = safePow(saturate(dot(N, halfSun)), 240.0) * 2.5;
  float sunSpecBroad = safePow(saturate(dot(N, halfSun)), 32.0) * 0.20;

  vec3 halfMoonRaw = uMoonDir + V;
  float halfMoonLen = length(halfMoonRaw);
  vec3 halfMoon = halfMoonLen > 1e-4 ? halfMoonRaw / halfMoonLen : vec3(0.0, 1.0, 0.0);
  float moonSpec = safePow(saturate(dot(N, halfMoon)), 160.0) * 0.68;
  waterColor += uSunColor * uSunIntensity * sunVis * (sunSpecTight + sunSpecBroad) * smoothstep(0.01, 0.14, waterDepth);
  waterColor += colMoonSilver * moonVis * moonSpec * smoothstep(0.01, 0.14, waterDepth);

  // Delicate painterly shoreline foam + ripple crests
  float shoreZone = smoothstep(0.035, 0.10, organicDepth) * (1.0 - smoothstep(0.14, 0.36, organicDepth));
  if (shoreZone > 0.002 || rippleFoam > 0.002) {
    vec2 foamFlow = flow * (uTime * 0.14);
    float foamBase = fbm2DWater(vWorldPos.xz * 1.55 + vec2(uTime * 0.06, -uTime * 0.04) + foamFlow);
    float foamFine = noise2D(vWorldPos.xz * 4.2 - foamFlow * 1.4 + vec2(foamBase * 1.6));
    float foamLace = foamBase * 0.58 + foamFine * 0.42;
    float shoreFoam = shoreZone * smoothstep(0.49, 0.80, foamLace);
    float foamFactor = saturate(shoreFoam * 0.85 + rippleFoam * smoothstep(0.42, 0.76, foamLace));
    vec3 foamLight = uAmbientSkyColor * 0.64 + uSunColor * min(uSunIntensity, 1.8) * sunVis * 0.42 + colMoonSilver * moonVis * 0.18;
    vec3 foamColor = foamLight * vec3(0.93, 0.96, 0.99);
    waterColor = mix(waterColor, foamColor, foamFactor * 0.60);
  }

  vec3 foggedWater = applyAtmosphericFog(waterColor, vWorldPos, cameraPosition);
  gl_FragColor = vec4(foggedWater, edgeAlpha);
}
