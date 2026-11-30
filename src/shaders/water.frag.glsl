#include "./common.glsl"
#include "./fog.glsl"

uniform sampler2D tReflection;
uniform sampler2D uWaterDepthMap;
uniform sampler2D uRiverFlowMap;

varying vec3 vWorldPos;
varying vec4 vReflectionCoord;

float waterWaveHeight(vec2 xz, float timeVal) {
  vec2 windDrift = uWindDir * timeVal * (0.28 + uWindStrength * 0.24);
  float n1 = noise2D(xz * 0.42 + windDrift * 0.7);
  float n2 = noise2D(xz * 1.15 - vec2(windDrift.y, -windDrift.x) * 1.1 + vec2(4.7, 9.2));
  float n3 = noise2D(xz * 2.65 + windDrift * 1.65 + vec2(17.3, 3.1));
  return n1 * 0.55 + n2 * 0.30 + n3 * 0.15;
}

float advectedWaveHeight(vec2 xz, vec2 flow) {
  float speed = 0.14;
  float phase0 = fract(uTime * speed);
  float phase1 = fract(uTime * speed + 0.5);
  float blend = abs(phase0 * 2.0 - 1.0);

  vec2 flowOffset = flow * 14.0;
  float h0 = waterWaveHeight(xz - flowOffset * phase0, uTime);
  float h1 = waterWaveHeight(xz - flowOffset * phase1 + vec2(11.4, 7.8), uTime);
  return mix(h0, h1, blend);
}

void main() {
  vec2 dataUV = terrainDataUV(vWorldPos.xz);
  float waterDepth = max(texture2D(uWaterDepthMap, dataUV).r, 0.0);
  float shoreWarp = (fbm2D(vWorldPos.xz * 0.55) - 0.5) * 0.042;
  float organicDepth = waterDepth + shoreWarp;
  if (waterDepth <= 0.015 || organicDepth <= 0.015) {
    discard;
  }

  float edgeAlpha = smoothstep(0.015, 0.19, organicDepth);
  vec2 flow = texture2D(uRiverFlowMap, dataUV).rg;

  vec3 viewVec = cameraPosition - vWorldPos;
  float viewDist = length(viewVec);
  vec3 V = viewDist > 1e-4 ? viewVec / viewDist : vec3(0.0, 1.0, 0.0);

  // Advected multi-octave wave normal + interactive ripples
  float eps = 0.16;
  float waveAmp = 0.16 * smoothstep(0.02, 0.45, waterDepth) / (1.0 + 0.0035 * viewDist);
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

  // Refracted bed & Beer-Lambert depth absorption
  float sunVis = smoothstep(-0.08, 0.12, uSunDir.y);
  float moonVis = smoothstep(-0.05, 0.25, uMoonDir.y) * (1.0 - sunVis * 0.85);
  vec3 colMoonSilver = srgbToLinear(vec3(0.7843, 0.8627, 0.9490));
  vec3 deepTeal = srgbToLinear(vec3(0.0392, 0.1765, 0.2196)); // #0A2D38 WATER_DEEP_TEAL

  vec2 refractedXZ = vWorldPos.xz + N.xz * min(waterDepth * 0.65, 1.1);
  float bedFade = 1.0 - smoothstep(10.0, 42.0, viewDist);
  float bedPebbleCoarse = noise2D(refractedXZ * 7.5);
  float bedPebbleFine = noise2D(refractedXZ * 16.5 + vec2(5.1, 13.7));
  float bedPebble = mix(0.5, bedPebbleCoarse * 0.6 + bedPebbleFine * 0.4, bedFade);
  float bedSilt = fbm2D(refractedXZ * 0.35);
  vec3 colRiverSand = srgbToLinear(vec3(0.4510, 0.4157, 0.3333));
  vec3 colRiverSlate = srgbToLinear(vec3(0.3059, 0.3333, 0.3686));
  vec3 bedAlbedo = mix(colRiverSand * 0.90, colRiverSlate * 0.76, smoothstep(0.30, 0.75, bedPebble * 0.62 + bedSilt * 0.38));

  // Subtle high-frequency underwater caustics in clear sunlit shallows, Beer-Lambert attenuated
  vec3 transmittance = exp(-vec3(0.42, 0.16, 0.10) * waterDepth * 2.2);
  float causticSunElev = smoothstep(0.06, 0.48, uSunDir.y);
  float causticMask = smoothstep(0.05, 0.18, waterDepth) * (1.0 - smoothstep(0.38, 1.55, waterDepth));
  float cA = noise2D(refractedXZ * 5.6 + vec2(uTime * 0.32, uTime * 0.24));
  float cB = noise2D(refractedXZ * 7.4 - vec2(uTime * 0.25, -uTime * 0.29) + vec2(cA * 0.55));
  float cDapple = smoothstep(0.28, 0.78, noise2D(refractedXZ * 1.85 + vec2(uTime * 0.08)));
  float causticPattern = safePow(1.0 - abs(cA - cB), 13.0) * cDapple;
  vec3 causticLight = uSunColor * min(uSunIntensity, 1.55) * sunVis * causticSunElev * causticPattern * causticMask * transmittance * 0.11;

  float lowSunWater = 1.0 - smoothstep(0.05, 0.45, uSunDir.y);
  vec3 bedSunColor = mix(uSunColor, vec3(max(luma(uSunColor), 1e-4)) * vec3(1.12, 1.02, 0.84), lowSunWater * 0.55);
  vec3 bedLighting = uAmbientSkyColor * 0.56 + bedSunColor * min(uSunIntensity, 1.8) * sunVis * 0.34 + colMoonSilver * moonVis * 0.12;
  vec3 refractedBed = bedAlbedo * bedLighting;

  vec3 deepVolumeColor = deepTeal * (uAmbientSkyColor * 0.82 + uSunColor * uSunIntensity * sunVis * 0.22 + uShadowTintColor * 0.45 + colMoonSilver * moonVis * 0.18);
  vec3 waterBody = mix(deepVolumeColor, refractedBed, transmittance) + causticLight;

  // Planar reflection lookup with safe projection divide & distortion clamp
  vec2 reflProj = vec2(safeDiv(vReflectionCoord.x, vReflectionCoord.w), safeDiv(vReflectionCoord.y, vReflectionCoord.w));
  float reflDistortScale = 0.042 * smoothstep(0.0, 0.45, waterDepth) / (1.0 + 0.008 * viewDist);
  vec2 reflUV = clamp(reflProj + N.xz * reflDistortScale, vec2(0.002), vec2(0.998));
  vec3 fallbackRefl = mix(computeFogScatterColor(reflect(-V, N)), uAmbientSkyColor * 0.72, 0.45);
  vec3 planarRefl = vReflectionCoord.w > 1e-4 ? texture2D(tReflection, reflUV).rgb : fallbackRefl;

  // Schlick Fresnel (F0 = 0.02)
  float cosTheta = saturate(dot(N, V));
  float fresnel = 0.02 + 0.98 * safePow(1.0 - cosTheta, 5.0);
  vec3 waterColor = mix(waterBody, planarRefl, fresnel * 0.92);

  // Solar & lunar HDR specular glints
  vec3 halfSunRaw = uSunDir + V;
  float halfSunLen = length(halfSunRaw);
  vec3 halfSun = halfSunLen > 1e-4 ? halfSunRaw / halfSunLen : vec3(0.0, 1.0, 0.0);
  float sunSpecTight = safePow(saturate(dot(N, halfSun)), 240.0) * 2.6;
  float sunSpecBroad = safePow(saturate(dot(N, halfSun)), 34.0) * 0.18;

  vec3 halfMoonRaw = uMoonDir + V;
  float halfMoonLen = length(halfMoonRaw);
  vec3 halfMoon = halfMoonLen > 1e-4 ? halfMoonRaw / halfMoonLen : vec3(0.0, 1.0, 0.0);
  float moonSpec = safePow(saturate(dot(N, halfMoon)), 160.0) * 0.68;
  waterColor += uSunColor * uSunIntensity * sunVis * (sunSpecTight + sunSpecBroad) * smoothstep(0.01, 0.14, waterDepth);
  waterColor += colMoonSilver * moonVis * moonSpec * smoothstep(0.01, 0.14, waterDepth);

  // Delicate lacy fBm shoreline foam (tapered to 0 at shore edge) + ripple crests
  vec2 foamFlow = flow * (uTime * 0.14);
  float foamBase = fbm2D(vWorldPos.xz * 1.55 + vec2(uTime * 0.06, -uTime * 0.04) + foamFlow);
  float foamFine = fbm2D(vWorldPos.xz * 4.2 - foamFlow * 1.4 + vec2(foamBase * 1.6));
  float foamLace = foamBase * 0.52 + foamFine * 0.48;
  float shoreZone = smoothstep(0.035, 0.10, organicDepth) * (1.0 - smoothstep(0.14, 0.36, organicDepth));
  float shoreFoam = shoreZone * smoothstep(0.49, 0.80, foamLace);
  float foamFactor = saturate(shoreFoam * 0.85 + rippleFoam * smoothstep(0.42, 0.76, foamLace));
  vec3 foamLight = uAmbientSkyColor * 0.62 + uSunColor * min(uSunIntensity, 1.8) * sunVis * 0.40 + colMoonSilver * moonVis * 0.18;
  vec3 foamColor = foamLight * vec3(0.92, 0.95, 0.98);
  waterColor = mix(waterColor, foamColor, foamFactor * 0.62);

  vec3 foggedWater = applyAtmosphericFog(waterColor, vWorldPos, cameraPosition);
  gl_FragColor = vec4(foggedWater, edgeAlpha);
}
