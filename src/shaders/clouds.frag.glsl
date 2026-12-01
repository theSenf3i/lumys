#include "./common.glsl"
#include "./fog.glsl"

uniform vec2 uCloudOffset;
uniform vec2 uCirrusOffset;
uniform float uCloudSteps;

varying vec3 vViewDir;

const float EARTH_RADIUS = 6371000.0;
const float CLOUD_BASE_ALT = 520.0;
const float CLOUD_TOP_ALT = 1120.0;
const float CIRRUS_ALT = 2100.0;
const float R_INNER = EARTH_RADIUS + CLOUD_BASE_ALT;
const float R_OUTER = EARTH_RADIUS + CLOUD_TOP_ALT;
const float R_CIRRUS = EARTH_RADIUS + CIRRUS_ALT;

float hgPhase(float cosTheta, float g) {
  float g2 = g * g;
  float denom = max(1.0 + g2 - 2.0 * g * cosTheta, 1e-4);
  return (1.0 - g2) / (4.0 * PI * safePow(denom, 1.5));
}

const mat3 CLOUD_ROT_1 = mat3(
   0.00,  0.80,  0.60,
  -0.80,  0.36, -0.48,
  -0.60, -0.48,  0.64
);

// Smooth sculptural C1-continuous puff shaping for clean painterly gouache billows
float puff3D(vec3 p) {
  return smoothstep(0.20, 0.80, noise3D(p));
}

float fbm2DFast(vec2 p) {
  return 0.667 * noise2D(p) + 0.333 * noise2D(p * 2.07 + vec2(17.13, 31.71));
}

// Pure-float 4x4 toroidal blue-noise jitter with per-tile flip/shift
float cloudBlueJitter(vec2 fragCoord) {
  vec2 cell = floor(fragCoord);
  vec2 tile = floor(cell * 0.25);
  float s = floor(hash12(tile) * 64.0);
  vec2 shift = vec2(mod(s, 4.0), mod(floor(s * 0.25), 4.0));
  vec2 local = mod(cell + shift, 4.0);
  if (mod(floor(s * 0.0625), 2.0) > 0.5) {
    local.x = 3.0 - local.x;
  }
  if (s >= 32.0) {
    local.y = 3.0 - local.y;
  }

  vec4 row =
    local.y < 0.5 ? vec4(0.0, 9.0, 4.0, 13.0) :
    local.y < 1.5 ? vec4(11.0, 6.0, 15.0, 2.0) :
    local.y < 2.5 ? vec4(5.0, 14.0, 1.0, 8.0) :
                    vec4(10.0, 3.0, 12.0, 7.0);
  float b =
    local.x < 0.5 ? row.x :
    local.x < 1.5 ? row.y :
    local.x < 2.5 ? row.z : row.w;

  return (b + hash12(cell)) * 0.0625;
}

float sampleCloudDensity(vec3 p, float hNorm, float nightClear, bool detailPass) {
  if (hNorm <= 0.001 || hNorm >= 0.94) {
    return 0.0;
  }

  vec2 cloudXZ = p.xz + uCloudOffset;
  vec2 uv = cloudXZ * 0.00122;

  // Cheap coarse 2D check first so empty sky skips warp & 3D noise immediately
  float coarseMacro = fbm2DFast(uv) * 0.95;
  float covMin = mix(0.49, 0.55, nightClear);
  if (coarseMacro < covMin - 0.12) {
    return 0.0;
  }

  float warp = noise2D(uv * 1.55 + vec2(uTime * 0.0018, 1.7));
  float macro = coarseMacro * 0.78 + warp * 0.22;
  float covMax = mix(0.71, 0.77, nightClear);
  float coverage = smoothstep(covMin, covMax, macro);
  if (coverage <= 1e-4) {
    return 0.0;
  }

  float topCap = mix(0.44, 0.94, coverage);
  float cumulusProfile =
    smoothstep(0.0, 0.20, hNorm) *
    (1.0 - smoothstep(topCap * 0.48, topCap, hNorm));
  if (cumulusProfile <= 1e-4) {
    return 0.0;
  }

  vec2 shearedXZ = cloudXZ - uWindDir * (hNorm * 105.0);
  vec3 q = vec3(shearedXZ, p.y * 1.15 - uTime * 0.60);

  float n1 = puff3D(q * 0.0054);
  float shape3D = n1;
  if (detailPass) {
    float n2 = puff3D((CLOUD_ROT_1 * q) * 0.0118 + vec3(2.3, 1.1, 4.7));
    shape3D = n1 * 0.64 + n2 * 0.36;
  }

  float baseShape = coverage * cumulusProfile;
  float erodeStrength = mix(0.66, 0.50, coverage) * mix(0.78, 1.06, hNorm);
  float sculpted = baseShape - (1.0 - shape3D) * erodeStrength;
  return smoothstep(0.065, 0.335, max(sculpted, 0.0)) * 1.30;
}

float sampleCloudDensityFast(vec3 p, float hNorm, float nightClear) {
  if (hNorm <= 0.001 || hNorm >= 0.94) {
    return 0.0;
  }

  vec2 cloudXZ = p.xz + uCloudOffset;
  vec2 uv = cloudXZ * 0.00122;
  float macro = fbm2DFast(uv) * 0.95;
  float covMin = mix(0.49, 0.55, nightClear);
  float covMax = mix(0.71, 0.77, nightClear);
  float coverage = smoothstep(covMin, covMax, macro);
  if (coverage <= 1e-4) {
    return 0.0;
  }

  float topCap = mix(0.44, 0.94, coverage);
  float cumulusProfile =
    smoothstep(0.0, 0.20, hNorm) *
    (1.0 - smoothstep(topCap * 0.48, topCap, hNorm));
  if (cumulusProfile <= 1e-4) {
    return 0.0;
  }

  vec2 shearedXZ = cloudXZ - uWindDir * (hNorm * 105.0);
  vec3 q = vec3(shearedXZ, p.y * 1.15 - uTime * 0.60);
  float n1 = puff3D(q * 0.0054);
  float baseShape = coverage * cumulusProfile;
  float erodeStrength = mix(0.66, 0.50, coverage) * mix(0.78, 1.06, hNorm);
  float sculpted = baseShape - (1.0 - n1) * erodeStrength;
  return smoothstep(0.065, 0.335, max(sculpted, 0.0)) * 1.26;
}

float sampleLightOpticalDepth(
  vec3 p,
  float hNorm,
  vec3 lightDir,
  float nightClear,
  bool detailPass
) {
  float stepY = max(lightDir.y, 0.10);
  float invSlab = 1.0 / (CLOUD_TOP_ALT - CLOUD_BASE_ALT);
  float d1 = sampleCloudDensityFast(p + lightDir * 42.0, saturate(hNorm + stepY * 42.0 * invSlab), nightClear);
  if (!detailPass) {
    return d1 * 2.05;
  }
  float d2 = sampleCloudDensityFast(p + lightDir * 125.0, saturate(hNorm + stepY * 125.0 * invSlab), nightClear);
  return (d1 * 0.58 + d2 * 0.42) * 2.22;
}

void main() {
  float dirLen = length(vViewDir);
  vec3 rayDir = dirLen > 1e-4 ? vViewDir / dirLen : vec3(0.0, 1.0, 0.0);
  if (rayDir.y <= 0.005) {
    discard;
  }

  float rayOriginY = clamp(cameraPosition.y, -350.0, 450.0);
  float r0 = EARTH_RADIUS + rayOriginY;
  float b = r0 * rayDir.y;

  float cInner = (r0 - R_INNER) * (r0 + R_INNER);
  float cOuter = (r0 - R_OUTER) * (r0 + R_OUTER);
  float discInner = max(b * b - cInner, 0.0);
  float discOuter = max(b * b - cOuter, 0.0);

  bool isUltra = (uQualityLevel >= 0.5 || uCloudSteps >= 24.0);
  bool detailPass = (cameraPosition.y >= uWaterLevel);
  int steps = !detailPass ? 4 : (isUltra ? 13 : 8);

  float tStart = max(-b + sqrt(discInner), 0.0);
  float maxSpan = mix(1380.0, 860.0, smoothstep(0.06, 0.45, rayDir.y));
  float tEnd = min(-b + sqrt(discOuter), tStart + maxSpan);
  if (tEnd <= tStart + 1.0) {
    discard;
  }

  float stepSize = safeDiv(tEnd - tStart, float(steps));
  float jitter = cloudBlueJitter(gl_FragCoord.xy);

  float nightClear = 1.0 - smoothstep(-0.45, -0.08, uSunDir.y);
  float cosSun = dot(rayDir, uSunDir);
  float sunPhase0 = mix(hgPhase(cosSun, -0.22), hgPhase(cosSun, 0.78), 0.76);
  float sunPhase1 = mix(hgPhase(cosSun, -0.14), hgPhase(cosSun, 0.48), 0.76);
  float sunWeight = smoothstep(-0.09, 0.05, uSunDir.y);
  float sunGlowVis = smoothstep(-0.12, 0.14, uSunDir.y);
  float lowSun = 1.0 - smoothstep(0.04, 0.38, uSunDir.y);
  vec3 warmDawnGold = srgbToLinear(vec3(1.0, 0.7373, 0.5176)); // #FFBC84 luminous apricot-gold
  vec3 warmSunTint = mix(uSunColor, mix(uSunColor, warmDawnGold, 0.48), lowSun);

  float moonWeight = smoothstep(-0.04, 0.12, uMoonDir.y) * (1.0 - sunWeight);
  float cosMoon = dot(rayDir, uMoonDir);
  float moonPhase = mix(hgPhase(cosMoon, -0.20), hgPhase(cosMoon, 0.74), 0.74);
  vec3 moonColor = srgbToLinear(vec3(0.7843, 0.8627, 0.9490));

  // Clean Kappa periwinkle-indigo cloud undersides & creamy sunlit gouache tops (never murky grey-brown)
  vec3 kappaCloudShadow = srgbToLinear(vec3(0.2471, 0.2863, 0.5020)); // #3F4980 cool periwinkle-indigo
  vec3 cloudBaseKappa = mix(uAmbientSkyColor * 0.62, mix(uShadowTintColor * 1.25, kappaCloudShadow, 0.52), 0.60);
  vec3 cloudTopAmbient = mix(uAmbientSkyColor * 0.76, warmSunTint * 0.48 + uAmbientSkyColor * 0.48, sunGlowVis * 0.48);

  vec3 rayOrigin = vec3(cameraPosition.x, rayOriginY, cameraPosition.z);
  float sigmaScale = detailPass
    ? mix(0.0098, 0.0054, nightClear)
    : mix(0.0085, 0.0048, nightClear);

  vec3 accumColor = vec3(0.0);
  float transmittance = 1.0;

  for (int i = 0; i < 18; i++) {
    if (i >= steps) {
      break;
    }

    float t = tStart + (float(i) + jitter) * stepSize;
    vec3 p = rayOrigin + rayDir * t;
    vec2 dXZ = p.xz - cameraPosition.xz;
    float alt = p.y + dot(dXZ, dXZ) / (2.0 * EARTH_RADIUS);
    float hNorm = saturate((alt - CLOUD_BASE_ALT) / (CLOUD_TOP_ALT - CLOUD_BASE_ALT));

    float density = sampleCloudDensity(p, hNorm, nightClear, detailPass);
    if (density > 0.002) {
      float edgeRim = 1.0 - smoothstep(0.14, 0.72, density);
      vec3 directSunLight = vec3(0.0);

      if (sunWeight > 1e-3) {
        float sunOD = sampleLightOpticalDepth(p, hNorm, uSunDir, nightClear, detailPass);
        float beer0 = exp(-sunOD * 1.28);
        float beer1 = exp(-sunOD * 0.48);
        float scatter =
          beer0 * (0.20 + sunPhase0 * 1.30) +
          beer1 * (0.20 + sunPhase1 * 1.18) * 0.46;
        float powderRim = (1.0 - exp(-sunOD * 2.2)) * (0.62 + 0.82 * edgeRim);
        scatter *= mix(0.70, 1.44, powderRim);
        directSunLight = warmSunTint * clamp(uSunIntensity * 0.94, 0.38, 2.25) * sunWeight * scatter;
      }

      vec3 moonLight = vec3(0.0);
      if (moonWeight > 1e-3) {
        float moonOD = sampleLightOpticalDepth(p, hNorm, uMoonDir, nightClear, false);
        float moonBeer = max(exp(-moonOD * 0.95), 0.35 * exp(-moonOD * 0.25));
        moonLight = moonColor * moonWeight * (0.12 + moonPhase * 0.62) * moonBeer * (1.0 + 0.45 * edgeRim);
      }

      float heightAmbientFactor = (0.50 + 0.50 * hNorm) * mix(1.0, 0.48, nightClear);
      vec3 ambientLight =
        mix(cloudBaseKappa, cloudTopAmbient, smoothstep(0.12, 0.86, hNorm)) *
        heightAmbientFactor * mix(0.78, 1.02, sunGlowVis);

      float sigma = density * sigmaScale;
      float stepTrans = exp(-sigma * stepSize);
      float stepAlpha = 1.0 - stepTrans;
      vec3 stepColor = directSunLight + ambientLight + moonLight;

      accumColor += transmittance * stepColor * stepAlpha;
      transmittance *= stepTrans;
      if (transmittance < 0.02) {
        break;
      }
    }
  }

  // Painterly high-altitude cirrus streaks behind cumulus deck
  if (transmittance > 0.02 && detailPass) {
    float cCirrus = (r0 - R_CIRRUS) * (r0 + R_CIRRUS);
    float discCirrus = max(b * b - cCirrus, 0.0);
    float tCirrus = -b + sqrt(discCirrus);
    if (tCirrus > tStart) {
      vec3 pCirrus = rayOrigin + rayDir * tCirrus;
      vec2 cXZ = pCirrus.xz + uCirrusOffset;
      vec2 rawCWind = vec2(
        uWindDir.x * 0.94924 - uWindDir.y * 0.31457,
        uWindDir.x * 0.31457 + uWindDir.y * 0.94924
      );
      float cWindLen = length(rawCWind);
      vec2 cWind = cWindLen > 1e-4 ? rawCWind / cWindLen : vec2(1.0, 0.0);
      vec2 cPerp = vec2(-cWind.y, cWind.x);
      vec2 stretchUV = vec2(dot(cXZ, cWind) * 0.00024, dot(cXZ, cPerp) * 0.00088);

      float cWarp = noise2D(stretchUV * 2.1 + vec2(3.4, 9.2));
      float cMask = smoothstep(0.48, 0.74, fbm2DFast(cXZ * 0.00034 + vec2(cWarp * 0.30)));
      float streak = smoothstep(0.32, 0.82, noise2D(stretchUV * 3.4 + vec2(cWarp * 0.9)));
      float cirrusDensity = cMask * streak;

      float cirrusAlpha = saturate(cirrusDensity * 0.34) * smoothstep(0.05, 0.24, rayDir.y) * mix(1.0, 0.30, nightClear);
      if (cirrusAlpha > 1e-4) {
        float highSunVis = smoothstep(-0.14, 0.06, uSunDir.y);
        vec3 cirrusSun = warmSunTint * clamp(uSunIntensity * 0.58, 0.30, 1.45) * highSunVis * (0.45 + hgPhase(cosSun, 0.66) * 0.85);
        vec3 cirrusMoon = moonColor * moonWeight * (0.18 + hgPhase(cosMoon, 0.65) * 0.45);
        vec3 cirrusAmbient = mix(uAmbientSkyColor * 0.72, warmSunTint * 0.38 + uAmbientSkyColor * 0.48, highSunVis * 0.55) * mix(0.95, 0.45, nightClear);
        vec3 cirrusColor = cirrusSun + cirrusMoon + cirrusAmbient;

        accumColor += transmittance * cirrusColor * cirrusAlpha;
        transmittance *= (1.0 - cirrusAlpha);
      }
    }
  }

  float cloudAlpha = saturate(1.0 - transmittance);
  if (cloudAlpha <= 1e-4) {
    discard;
  }

  vec3 horizonScatter = computeFogScatterColor(rayDir);
  float aerialBlend = exp(-max(rayDir.y - 0.02, 0.0) * 18.0);
  vec3 blendedColor = mix(accumColor, horizonScatter * cloudAlpha, aerialBlend * 0.55);
  float horizonFade = smoothstep(0.02, 0.14, rayDir.y);

  gl_FragColor = vec4(max(blendedColor * horizonFade, vec3(0.0)), saturate(cloudAlpha * horizonFade));
}
