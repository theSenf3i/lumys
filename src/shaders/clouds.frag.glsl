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
  return smoothstep(0.16, 0.84, noise3D(p));
}

float fbm2DFast(vec2 p) {
  return 0.667 * noise2D(p) + 0.333 * noise2D(p * 2.07 + vec2(17.13, 31.71));
}

float sampleCloudDensity(vec3 p, float hNorm, float nightClear, bool detailPass) {
  if (hNorm <= 0.001 || hNorm >= 0.98) {
    return 0.0;
  }

  vec2 cloudXZ = p.xz + uCloudOffset;
  vec2 uv = cloudXZ * 0.00118;

  // Cheap coarse 2D check first so empty sky skips warp & 3D noise immediately
  float coarseMacro = fbm2DFast(uv) * 0.95;
  float covMin = mix(0.48, 0.54, nightClear);
  if (coarseMacro < covMin - 0.13) {
    return 0.0;
  }

  float warp = detailPass ? noise2D(uv * 1.50 + vec2(uTime * 0.0018, 1.7)) : coarseMacro;
  float macro = coarseMacro * 0.78 + warp * 0.22;
  float covMax = mix(0.73, 0.79, nightClear);
  float coverage = smoothstep(covMin, covMax, macro);
  if (coverage <= 1e-4) {
    return 0.0;
  }

  float topCap = mix(0.48, 0.98, coverage);
  float relH = clamp(hNorm / max(topCap, 0.25), 0.0, 1.0);
  if (relH >= 0.999) {
    return 0.0;
  }
  // Smooth C2 arch profile prevents discrete terrace rings across billow domes
  float sinArch = sin(relH * PI);
  float cumulusProfile = sinArch * sinArch * smoothstep(0.0, 0.34, relH);

  vec2 shearedXZ = cloudXZ - uWindDir * (hNorm * 95.0);
  vec3 q = vec3(shearedXZ, p.y * 1.08 - uTime * 0.55);

  float n1 = puff3D(q * 0.0050);
  float shape3D = n1;
  if (detailPass && coverage * cumulusProfile > 0.08) {
    float n2 = puff3D((CLOUD_ROT_1 * q) * 0.0105 + vec3(2.3, 1.1, 4.7));
    shape3D = n1 * 0.68 + n2 * 0.32;
  }

  float baseShape = coverage * cumulusProfile;
  float erodeStrength = mix(0.54, 0.38, coverage) * mix(0.76, 1.02, relH);
  float sculpted = baseShape - (1.0 - shape3D) * erodeStrength;
  // Wide soft gouache ramp eliminates contour slicing without needing stipple jitter
  return smoothstep(0.0, 0.64, max(sculpted, 0.0)) * 1.10;
}

float sampleCloudDensityFast(vec3 p, float hNorm, float nightClear) {
  if (hNorm <= 0.001 || hNorm >= 0.98) {
    return 0.0;
  }

  vec2 cloudXZ = p.xz + uCloudOffset;
  vec2 uv = cloudXZ * 0.00118;
  float macro = fbm2DFast(uv) * 0.95;
  float covMin = mix(0.48, 0.54, nightClear);
  float covMax = mix(0.73, 0.79, nightClear);
  float coverage = smoothstep(covMin, covMax, macro);
  if (coverage <= 1e-4) {
    return 0.0;
  }

  float topCap = mix(0.48, 0.98, coverage);
  float relH = clamp(hNorm / max(topCap, 0.25), 0.0, 1.0);
  if (relH >= 0.999) {
    return 0.0;
  }
  float cumulusProfile = sin(relH * PI) * smoothstep(0.0, 0.28, relH);

  vec2 shearedXZ = cloudXZ - uWindDir * (hNorm * 95.0);
  vec3 q = vec3(shearedXZ, p.y * 1.08 - uTime * 0.55);
  float n1 = puff3D(q * 0.0050);
  float baseShape = coverage * cumulusProfile;
  float erodeStrength = mix(0.56, 0.40, coverage) * mix(0.76, 1.02, relH);
  float sculpted = baseShape - (1.0 - n1) * erodeStrength;
  return smoothstep(0.0, 0.52, max(sculpted, 0.0)) * 1.08;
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

  bool isUltra = (uQualityLevel >= 0.5 || uCloudSteps >= 20.0);
  bool detailPass = (cameraPosition.y >= uWaterLevel);
  int steps = !detailPass ? 4 : (isUltra ? 24 : 12);

  // Span the full cloud shell smoothly [R_INNER..R_OUTER] with zero per-pixel jitter (100% stipple-free)
  float tStart = max(-b + sqrt(discInner), 0.0);
  float tEnd = -b + sqrt(discOuter);
  float rawSpan = tEnd - tStart;
  if (rawSpan <= 1.0) {
    discard;
  }

  float stepSize = rawSpan / float(steps);
  float opticalStepSize = min(stepSize, 128.0);

  float nightClear = 1.0 - smoothstep(-0.45, -0.08, uSunDir.y);
  float cosSun = dot(rayDir, uSunDir);
  float sunPhase0 = mix(hgPhase(cosSun, -0.20), hgPhase(cosSun, 0.72), 0.74);
  float sunWeight = smoothstep(-0.10, 0.05, uSunDir.y);
  float sunGlowVis = smoothstep(-0.14, 0.14, uSunDir.y);
  float lowSun = smoothstep(-0.14, 0.02, uSunDir.y) * (1.0 - smoothstep(0.08, 0.42, uSunDir.y));
  vec3 warmDawnGold = srgbToLinear(vec3(1.0, 0.7451, 0.5490));  // #FFBE8C luminous apricot-gold
  vec3 warmRoseEdge = srgbToLinear(vec3(0.9686, 0.6196, 0.5686));// #F79E91 soft Kappa rose-peach
  vec3 warmSunTint = mix(uSunColor, mix(warmDawnGold, warmRoseEdge, 0.35), lowSun * 0.62);

  float moonWeight = smoothstep(-0.04, 0.12, uMoonDir.y) * (1.0 - sunWeight);
  float cosMoon = dot(rayDir, uMoonDir);
  float moonPhase = mix(hgPhase(cosMoon, -0.20), hgPhase(cosMoon, 0.72), 0.72);
  vec3 moonColor = srgbToLinear(vec3(0.7843, 0.8627, 0.9490));

  // Luminous Kappa periwinkle / cerulean-lavender cloud undersides & rose-apricot twilight washes (zero muddy grey)
  vec3 colKappaPeriwinkle = srgbToLinear(vec3(0.4235, 0.5020, 0.7451)); // #6C80BE clean cerulean-periwinkle
  vec3 colKappaLavender = srgbToLinear(vec3(0.4941, 0.4392, 0.6902));   // #7E70B0 soft twilight lavender-violet
  vec3 dayShadowWash = mix(uAmbientSkyColor * 0.90, colKappaPeriwinkle, 0.58);
  vec3 twilightShadowWash = mix(colKappaLavender, warmRoseEdge * 0.78 + colKappaLavender * 0.42, 0.46 + 0.34 * saturate(cosSun * 0.5 + 0.5));
  vec3 nightShadowWash = mix(uAmbientSkyColor * 0.82, srgbToLinear(vec3(0.11, 0.17, 0.34)), 0.55);

  vec3 cloudBaseKappa = mix(dayShadowWash, twilightShadowWash, lowSun * 0.82);
  cloudBaseKappa = mix(cloudBaseKappa, nightShadowWash, nightClear);

  vec3 cloudTopAmbient = mix(
    uAmbientSkyColor * 1.06,
    warmSunTint * 0.54 + uAmbientSkyColor * 0.62,
    sunGlowVis * (0.46 + 0.34 * lowSun)
  );
  cloudTopAmbient = mix(cloudTopAmbient, nightShadowWash * 1.25, nightClear);

  vec3 rayOrigin = vec3(cameraPosition.x, rayOriginY, cameraPosition.z);
  float sigmaScale = detailPass
    ? mix(0.0080, 0.0046, nightClear)
    : mix(0.0074, 0.0042, nightClear);
  float invSlab = 1.0 / (CLOUD_TOP_ALT - CLOUD_BASE_ALT);
  float sunStepY = max(uSunDir.y, 0.12) * 72.0 * invSlab;

  vec3 accumColor = vec3(0.0);
  float transmittance = 1.0;

  for (int i = 0; i < 24; i++) {
    if (i >= steps) {
      break;
    }

    float s = (float(i) + 0.5) / float(steps);
    float t = tStart + s * rawSpan;
    vec3 p = rayOrigin + rayDir * t;
    vec2 dXZ = p.xz - cameraPosition.xz;
    float alt = p.y + dot(dXZ, dXZ) / (2.0 * EARTH_RADIUS);
    float hNorm = saturate((alt - CLOUD_BASE_ALT) / (CLOUD_TOP_ALT - CLOUD_BASE_ALT));

    float density = detailPass
      ? sampleCloudDensity(p, hNorm, nightClear, true)
      : sampleCloudDensityFast(p, hNorm, nightClear);

    if (density > 1e-4) {
      float edgeRim = 1.0 - smoothstep(0.08, 0.68, density);
      vec3 directSunLight = vec3(0.0);

      if (sunWeight > 1e-3) {
        float sunOcc = detailPass
          ? sampleCloudDensityFast(p + uSunDir * 72.0, saturate(hNorm + sunStepY), nightClear) * 1.45
          : (1.0 - hNorm) * 0.85;
        // Soft painterly Beer-powder illumination keeping shaded bases luminous rather than dark grey
        float sunTrans = mix(0.28, 1.0, exp(-sunOcc * 1.05));
        float scatter = sunTrans * (0.34 + sunPhase0 * 1.12) * (0.88 + 0.34 * edgeRim);
        // Warm apricot/rose under-lighting at dawn & sunset along lower cloud rims
        float underGlow = lowSun * (1.0 - smoothstep(0.0, 0.48, hNorm)) * (0.35 + 0.65 * edgeRim) * 0.42;
        directSunLight = warmSunTint * clamp(uSunIntensity * 0.78, 0.34, 1.85) * sunWeight * (scatter + underGlow);
      }

      vec3 moonLight = vec3(0.0);
      if (moonWeight > 1e-3) {
        float moonTrans = mix(0.42, 1.0, hNorm);
        moonLight = moonColor * moonWeight * (0.16 + moonPhase * 0.56) * moonTrans * (1.0 + 0.35 * edgeRim);
      }

      vec3 ambientLight = mix(cloudBaseKappa, cloudTopAmbient, smoothstep(0.08, 0.82, hNorm));

      float sigma = density * sigmaScale;
      float stepTrans = exp(-sigma * opticalStepSize);
      float stepAlpha = 1.0 - stepTrans;
      vec3 stepColor = directSunLight + ambientLight + moonLight;

      accumColor += transmittance * stepColor * stepAlpha;
      transmittance *= stepTrans;
      if (transmittance < 0.025) {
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
