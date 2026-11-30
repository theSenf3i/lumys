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
  float res = (1.0 - g2) / (4.0 * PI * safePow(denom, 1.5));
  return res;
}

const mat3 CLOUD_ROT_1 = mat3(
   0.00,  0.80,  0.60,
  -0.80,  0.36, -0.48,
  -0.60, -0.48,  0.64
);

const mat3 CLOUD_ROT_2 = mat3(
   0.80, -0.36,  0.48,
   0.60,  0.48, -0.64,
   0.00,  0.80,  0.60
);

// Strictly monotonic C1-continuous puff shaping (zero folded ridge sheets or lattice creases)
float puff3D(vec3 p) {
  float res = smoothstep(0.20, 0.80, noise3D(p));
  return res;
}

float fbm2DFast(vec2 p) {
  float res = 0.667 * noise2D(p) + 0.333 * noise2D(p * 2.07 + vec2(17.13, 31.71));
  return res;
}

// Pure-float, bit-free, loop-free 4x4 toroidal blue-noise jitter with per-tile flip/shift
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

  float jitter = (b + hash12(cell)) * 0.0625;
  return jitter;
}

float sampleCloudDensity(vec3 p, float hNorm, float nightClear, float stepSize, bool isUltra, bool detailPass) {
  float density = 0.0;
  if (hNorm > 0.001 && hNorm < 0.94) {
    vec2 cloudXZ = p.xz + uCloudOffset;
    vec2 uv = cloudXZ * 0.00125;

    vec2 warp = vec2(
      noise2D(uv * 1.45 + vec2(uTime * 0.0018, 1.7)),
      noise2D(uv * 1.45 + vec2(8.4, -uTime * 0.0016))
    );
    float macroBase = fbm2DFast(uv + warp * 0.28) * 0.94;
    float macroSub = noise2D(uv * 2.35 - warp * 0.36 + vec2(13.2, 5.7));
    float macro = macroBase * 0.72 + macroSub * 0.28;

    // Sparser nocturnal coverage (~20%-30%) keeps night zenith stars & Milky Way open
    float covMin = mix(0.46, 0.53, nightClear);
    float covMax = mix(0.66, 0.74, nightClear);
    float coverage = smoothstep(covMin, covMax, macro);

    if (coverage > 1e-4) {
      float topCap = mix(0.42, 0.94, coverage);
      float cumulusProfile =
        smoothstep(0.0, 0.20, hNorm) *
        (1.0 - smoothstep(topCap * 0.48, topCap, hNorm));

      if (cumulusProfile > 1e-4) {
        vec2 shearedXZ = cloudXZ - uWindDir * (hNorm * 110.0);
        vec3 q = vec3(shearedXZ, p.y * 1.15 - uTime * 0.65);

        float n1 = puff3D(q * 0.0056);
        float n2 = puff3D((CLOUD_ROT_1 * q) * 0.0122 + vec3(2.3, 1.1, 4.7));
        float baseShape = coverage * cumulusProfile;

        if (isUltra && detailPass) {
          float edgeLow = 0.115;
          float edgeHigh = 0.265;
          float erodeStrength = mix(0.76, 0.60, coverage) * mix(0.88, 1.15, hNorm);

          float coarseBase = n1 * 0.42 + n2 * 0.28;
          float detailWeight = 0.30;
          float maxSculpted = baseShape - (1.0 - (coarseBase + detailWeight)) * erodeStrength;
          float minSculpted = baseShape - (1.0 - coarseBase) * erodeStrength;
          float shape3D = coarseBase + 0.5 * detailWeight;

          if (maxSculpted > edgeLow && minSculpted < edgeHigh) {
            vec3 qRot2 = CLOUD_ROT_2 * q;
            float n3 = puff3D(qRot2 * 0.0250 - vec3(3.9, 6.2, 1.5));
            float n4 = puff3D((CLOUD_ROT_1 * qRot2) * 0.0480 + vec3(7.1, 3.4, 9.2));
            float detailFade4 = 1.0 - smoothstep(34.0, 82.0, stepSize);
            shape3D = coarseBase + n3 * 0.19 + mix(0.5, n4, detailFade4) * 0.11;
          }

          float sculpted = baseShape - (1.0 - shape3D) * erodeStrength;
          density = smoothstep(edgeLow, edgeHigh, max(sculpted, 0.0)) * 1.28;
        } else {
          float shape3D = n1 * 0.62 + n2 * 0.38;
          float erodeStrength = mix(0.68, 0.52, coverage) * mix(0.76, 1.05, hNorm);
          float sculpted = baseShape - (1.0 - shape3D) * erodeStrength;
          density = smoothstep(0.055, 0.360, max(sculpted, 0.0)) * 1.25;
        }
      }
    }
  }

  return density;
}

// Fast rotated density tap for shadow optical depth (aligned macro + 1-2 octaves)
float sampleCloudDensityFast(vec3 p, float hNorm, float nightClear, bool useUltraShape, bool twoOctaves) {
  float density = 0.0;
  if (hNorm > 0.001 && hNorm < 0.94) {
    vec2 cloudXZ = p.xz + uCloudOffset;
    vec2 uv = cloudXZ * 0.00125;
    float macro = fbm2DFast(uv) * 0.94;
    float covMin = mix(0.46, 0.53, nightClear);
    float covMax = mix(0.66, 0.74, nightClear);
    float coverage = smoothstep(covMin, covMax, macro);

    if (coverage > 1e-4) {
      float topCap = mix(0.42, 0.94, coverage);
      float cumulusProfile =
        smoothstep(0.0, 0.20, hNorm) *
        (1.0 - smoothstep(topCap * 0.48, topCap, hNorm));

      if (cumulusProfile > 1e-4) {
        vec2 shearedXZ = cloudXZ - uWindDir * (hNorm * 110.0);
        vec3 q = vec3(shearedXZ, p.y * 1.15 - uTime * 0.65);
        float n1 = puff3D(q * 0.0056);
        float shape3D = n1;
        if (twoOctaves) {
          float n2 = puff3D((CLOUD_ROT_1 * q) * 0.0122 + vec3(2.3, 1.1, 4.7));
          shape3D = n1 * 0.62 + n2 * 0.38;
        }

        float baseShape = coverage * cumulusProfile;
        float erodeStrength = useUltraShape
          ? (mix(0.76, 0.60, coverage) * mix(0.88, 1.15, hNorm))
          : (mix(0.68, 0.52, coverage) * mix(0.76, 1.05, hNorm));
        float sculpted = baseShape - (1.0 - shape3D) * erodeStrength;
        float edgeLow = useUltraShape ? 0.115 : 0.055;
        float edgeHigh = useUltraShape ? 0.265 : 0.360;
        float densityGain = useUltraShape ? 1.28 : 1.25;
        density = smoothstep(edgeLow, edgeHigh, max(sculpted, 0.0)) * densityGain;
      }
    }
  }

  return density;
}

float sampleLightOpticalDepth(
  vec3 p,
  float hNorm,
  vec3 lightDir,
  float nightClear,
  bool isUltra,
  bool detailPass
) {
  float stepY = max(lightDir.y, 0.10);
  float invSlab = 1.0 / (CLOUD_TOP_ALT - CLOUD_BASE_ALT);
  float od = 0.0;

  if (!isUltra || !detailPass) {
    float d1 = sampleCloudDensityFast(p + lightDir * 50.0, saturate(hNorm + stepY * 50.0 * invSlab), nightClear, false, false);
    float d2 = sampleCloudDensityFast(p + lightDir * 140.0, saturate(hNorm + stepY * 140.0 * invSlab), nightClear, false, false);
    od = (d1 * 0.60 + d2 * 0.40) * 2.10;
  } else {
    float d1 = sampleCloudDensityFast(p + lightDir * 24.0, saturate(hNorm + stepY * 24.0 * invSlab), nightClear, true, true);
    float d2 = sampleCloudDensityFast(p + lightDir * 68.0, saturate(hNorm + stepY * 68.0 * invSlab), nightClear, true, true);
    float d3 = sampleCloudDensityFast(p + lightDir * 145.0, saturate(hNorm + stepY * 145.0 * invSlab), nightClear, true, false);
    od = (d1 * 0.45 + d2 * 0.35 + d3 * 0.20) * 2.35;
  }

  return od;
}

void main() {
  float dirLen = length(vViewDir);
  vec3 rayDir = dirLen > 1e-4 ? vViewDir / dirLen : vec3(0.0, 1.0, 0.0);
  if (rayDir.y <= 0.005) {
    discard;
  }

  // Clamp origin while preserving negative virtualCamera Y for accurate planar reflection parallax
  float rayOriginY = clamp(cameraPosition.y, -350.0, 450.0);
  float r0 = EARTH_RADIUS + rayOriginY;
  float b = r0 * rayDir.y;

  // Factored difference of squares avoids 32-bit float cancellation around Earth radius
  float cInner = (r0 - R_INNER) * (r0 + R_INNER);
  float cOuter = (r0 - R_OUTER) * (r0 + R_OUTER);
  float discInner = max(b * b - cInner, 0.0);
  float discOuter = max(b * b - cOuter, 0.0);

  bool isUltra = (uQualityLevel >= 0.5 || uCloudSteps >= 24.0);
  bool detailPass = (cameraPosition.y >= uWaterLevel);
  int steps = (isUltra && detailPass) ? 32 : 16;

  float tStart = max(-b + sqrt(discInner), 0.0);
  float maxSpan = (isUltra && detailPass)
    ? mix(2600.0, 1150.0, smoothstep(0.06, 0.45, rayDir.y))
    : mix(2600.0, 1450.0, smoothstep(0.06, 0.45, rayDir.y));
  float tEnd = min(-b + sqrt(discOuter), tStart + maxSpan);
  if (tEnd <= tStart + 1.0) {
    discard;
  }

  float stepSize = safeDiv(tEnd - tStart, float(steps));

  // Toroidal 4x4 blue-noise jitter eliminates sandy edge grain, IGN lines, R2 stripes, and slice rings
  float jitter = cloudBlueJitter(gl_FragCoord.xy);

  float nightClear = 1.0 - smoothstep(-0.45, -0.08, uSunDir.y);
  float cosSun = dot(rayDir, uSunDir);
  float sunPhase0 = mix(hgPhase(cosSun, -0.22), hgPhase(cosSun, 0.78), 0.76);
  float sunPhase1 = mix(hgPhase(cosSun, -0.143), hgPhase(cosSun, 0.507), 0.76);
  float sunPhase2 = mix(hgPhase(cosSun, -0.09295), hgPhase(cosSun, 0.32955), 0.76);
  float sunWeight = smoothstep(-0.09, 0.05, uSunDir.y);
  float sunGlowVis = smoothstep(-0.12, 0.14, uSunDir.y);
  float lowSun = 1.0 - smoothstep(0.04, 0.38, uSunDir.y);
  vec3 warmDawnGold = srgbToLinear(vec3(1.0, 0.6902, 0.4627)); // #FFB076 SUN_DAWN_GOLD
  vec3 warmSunTint = mix(uSunColor, mix(uSunColor, warmDawnGold, 0.42), lowSun);

  float moonWeight = smoothstep(-0.04, 0.12, uMoonDir.y) * (1.0 - sunWeight);
  float cosMoon = dot(rayDir, uMoonDir);
  float moonPhase = mix(hgPhase(cosMoon, -0.20), hgPhase(cosMoon, 0.74), 0.74);
  vec3 moonColor = srgbToLinear(vec3(0.7843, 0.8627, 0.9490)); // #C8DCF2 MOON_SILVER_CYAN

  // Harmonized with true-linear uAmbientSkyColor/uShadowTintColor for strong Kappa sun-vs-underside contrast
  vec3 cloudBaseKappa = mix(uAmbientSkyColor * 0.54, uShadowTintColor * 1.15, 0.55);
  vec3 cloudTopAmbient = mix(uAmbientSkyColor * 0.66, warmSunTint * 0.44 + uAmbientSkyColor * 0.42, sunGlowVis * 0.42);

  vec3 rayOrigin = vec3(cameraPosition.x, rayOriginY, cameraPosition.z);
  float sigmaScale = (isUltra && detailPass)
    ? mix(0.0105, 0.0056, nightClear)
    : mix(0.0082, 0.0048, nightClear);

  vec3 accumColor = vec3(0.0);
  float transmittance = 1.0;

  for (int i = 0; i < 32; i++) {
    if (i >= steps) {
      break;
    }

    float t = tStart + (float(i) + jitter) * stepSize;
    vec3 p = rayOrigin + rayDir * t;
    vec2 dXZ = p.xz - cameraPosition.xz;
    float alt = p.y + dot(dXZ, dXZ) / (2.0 * EARTH_RADIUS);
    float hNorm = saturate((alt - CLOUD_BASE_ALT) / (CLOUD_TOP_ALT - CLOUD_BASE_ALT));

    float density = sampleCloudDensity(p, hNorm, nightClear, stepSize, isUltra, detailPass);
    if (density > 0.002) {
      float edgeRim = isUltra
        ? (1.0 - smoothstep(0.12, 0.68, density))
        : (1.0 - smoothstep(0.16, 0.80, density));
      vec3 directSunLight = vec3(0.0);

      if (sunWeight > 1e-3) {
        float sunOD = sampleLightOpticalDepth(p, hNorm, uSunDir, nightClear, isUltra, detailPass);
        float scatter = 0.0;

        if (!isUltra) {
          float beer = max(exp(-sunOD * 1.25), 0.28 * exp(-sunOD * 0.26));
          float powder = 1.0 - exp(-sunOD * 1.8);
          float silver = mix(beer, beer * (0.65 + 0.85 * powder), 0.52);
          scatter = (0.22 + sunPhase0 * 1.15) * silver;
        } else {
          // 3-octave multi-scattering + crisp silver-lining edge highlight
          float beer0 = exp(-sunOD * 1.35);
          float beer1 = exp(-sunOD * 0.6075);
          float beer2 = exp(-sunOD * 0.273375);
          scatter =
            beer0 * (0.18 + sunPhase0 * 1.32) +
            beer1 * (0.18 + sunPhase1 * 1.32) * 0.48 +
            beer2 * (0.18 + sunPhase2 * 1.32) * 0.2304;
          float powderRim = (1.0 - exp(-sunOD * 2.5)) * (0.60 + 0.85 * edgeRim);
          scatter *= mix(0.65, 1.48, powderRim);
        }

        directSunLight = warmSunTint * clamp(uSunIntensity * 0.92, 0.35, 2.2) * sunWeight * scatter;
      }

      vec3 moonLight = vec3(0.0);
      if (moonWeight > 1e-3) {
        float moonOD = sampleLightOpticalDepth(p, hNorm, uMoonDir, nightClear, isUltra, detailPass);
        float moonBeer = max(exp(-moonOD * 0.95), 0.35 * exp(-moonOD * 0.25));
        float moonRimBoost = isUltra ? (1.0 + 0.55 * edgeRim) : 1.0;
        moonLight = moonColor * moonWeight * (0.12 + moonPhase * 0.62) * moonBeer * moonRimBoost;
      }

      float heightAmbientFactor = (0.48 + 0.52 * hNorm) * mix(1.0, 0.48, nightClear);
      vec3 ambientLight =
        mix(cloudBaseKappa, cloudTopAmbient, smoothstep(0.10, 0.88, hNorm)) *
        heightAmbientFactor * mix(0.76, 1.00, sunGlowVis);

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

  // Analytical high-altitude cirrus/altocumulus layer behind cumulus deck
  if (transmittance > 0.02) {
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

      vec2 cWarp = vec2(
        noise2D(stretchUV * 2.1 + vec2(3.4, 9.2)),
        noise2D(stretchUV * 2.1 + vec2(11.7, 2.8))
      );
      float cMask = smoothstep(0.46, 0.72, fbm2D(cXZ * 0.00034 + cWarp * 0.32));
      float streak1 = smoothstep(0.32, 0.82, noise2D(stretchUV * 3.2 + cWarp * 0.95));
      float streak2 = isUltra ? smoothstep(0.28, 0.84, noise2D(stretchUV * 7.4 - cWarp * 0.65 + vec2(4.7, 1.9))) : 0.55;
      float cirrusDensity = cMask * smoothstep(0.36, 0.82, streak1 * 0.68 + streak2 * 0.32);

      float cirrusAlpha = saturate(cirrusDensity * 0.36) * smoothstep(0.05, 0.24, rayDir.y) * mix(1.0, 0.30, nightClear);
      if (cirrusAlpha > 1e-4) {
        float highSunVis = smoothstep(-0.14, 0.06, uSunDir.y);
        vec3 cirrusSun = warmSunTint * clamp(uSunIntensity * 0.58, 0.30, 1.45) * highSunVis * (0.45 + hgPhase(cosSun, 0.66) * 0.85);
        vec3 cirrusMoon = moonColor * moonWeight * (0.18 + hgPhase(cosMoon, 0.65) * 0.45);
        vec3 cirrusAmbient = mix(uAmbientSkyColor * 0.68, warmSunTint * 0.35 + uAmbientSkyColor * 0.45, highSunVis * 0.55) * mix(0.95, 0.45, nightClear);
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
