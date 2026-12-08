#include "./common.glsl"
#include "./fog.glsl"

uniform float uSpecKind;

varying vec3 vWorldPos;
varying vec3 vNormal;
varying vec4 vSpecMeta;
varying float vFadeAlpha;
varying float vPartMask;

void main() {
  if (vFadeAlpha < 0.05) {
    discard;
  }

  vec3 N_raw = normalize(vNormal);
  vec3 N = gl_FrontFacing ? N_raw : -N_raw;
  vec3 viewVec = cameraPosition - vWorldPos;
  float camDist = length(viewVec);
  vec3 V = camDist > 1e-4 ? viewVec / camDist : vec3(0.0, 1.0, 0.0);

  vec3 colShadowTeal = srgbToLinear(vec3(0.0471, 0.2118, 0.2196));   // #0C3638
  vec3 colEmerald = srgbToLinear(vec3(0.1804, 0.5608, 0.2431));      // #2E8F3E
  vec3 colChartreuse = srgbToLinear(vec3(0.7098, 0.9020, 0.2392));   // #B5E63D
  vec3 colOchreBody = srgbToLinear(vec3(0.7882, 0.5098, 0.3216));    // #C98252
  vec3 colPetalIvory = srgbToLinear(vec3(0.9216, 0.8549, 0.7059));   // #EBDAB4
  vec3 colFlowerCobalt = srgbToLinear(vec3(0.1373, 0.2824, 0.9412)); // #2348F0 cobalt-ultramarine
  vec3 colFlowerOrchid = srgbToLinear(vec3(0.9098, 0.2706, 0.7843)); // #E845C8 orchid-magenta
  vec3 colFlowerYellow = srgbToLinear(vec3(1.0000, 0.8784, 0.4000)); // #FFE066 buttercup-yellow
  vec3 colLotusPink = srgbToLinear(vec3(1.0000, 0.8549, 0.9412));    // #FFDFF0 pale-pink/white water lily
  vec3 colBioCyan = srgbToLinear(vec3(0.2863, 0.9020, 0.8314));      // #49E6D4
  vec3 colBioTurq = srgbToLinear(vec3(0.1804, 0.7216, 0.6745));      // #2EB8AC
  vec3 colBioAmber = srgbToLinear(vec3(0.9490, 0.6510, 0.2863));     // #F2A649
  vec3 colShadowIndigo = srgbToLinear(vec3(0.0745, 0.1490, 0.2588)); // #132642
  vec3 colShadowViolet = srgbToLinear(vec3(0.1098, 0.1059, 0.2706)); // #1C1B45
  vec3 colMoonSilver = srgbToLinear(vec3(0.7843, 0.8627, 0.9490));   // #C8DCF2

  vec3 dayAlbedo = colEmerald;
  float sssFactor = 0.0;
  float allowBio = 1.0;

  if (uSpecKind < 0.5) {
    float ringBand = 0.5 + 0.5 * sin(fbm2D(vWorldPos.xz * 4.5 + vec2(vWorldPos.y * 2.5)) * 12.0);
    vec3 topCap = mix(colOchreBody, colEmerald * 0.92, 0.28 + 0.22 * ringBand);
    vec3 gillUnder = mix(colOchreBody * 1.12, colPetalIvory * 0.92, 0.55);
    dayAlbedo = mix(topCap, gillUnder, smoothstep(0.35, 0.75, vPartMask));
    sssFactor = 0.18;
  } else if (uSpecKind < 1.5) {
    dayAlbedo = mix(colEmerald, colOchreBody * 1.10, smoothstep(0.20, 0.85, vSpecMeta.y));
    sssFactor = 0.22;
  } else if (uSpecKind < 2.5) {
    vec3 leafCol = mix(colShadowTeal * 1.35, colEmerald, 0.35 + 0.40 * vSpecMeta.w);
    vec3 petalCol = mix(colOchreBody, colPetalIvory, smoothstep(0.18, 0.78, vSpecMeta.y));
    vec3 stamenCol = mix(colOchreBody * 1.20, colFlowerYellow, 0.55);
    float isPetal = smoothstep(0.20, 0.35, vPartMask) * (1.0 - smoothstep(0.70, 0.88, vPartMask));
    float isStamen = smoothstep(0.72, 0.92, vPartMask);
    dayAlbedo = mix(leafCol, petalCol, isPetal);
    dayAlbedo = mix(dayAlbedo, stamenCol, isStamen);
    sssFactor = mix(0.16, 0.38, isPetal);
  } else if (uSpecKind < 3.5) {
    // Kind 3: Vivid Kappa wildflower clusters (extra_t382s / turtle_t400s)
    vec3 stemCol = mix(colShadowTeal * 1.35, colEmerald, 0.62);
    vec3 bloomCol = colFlowerCobalt;
    if (vSpecMeta.x > 0.68) {
      bloomCol = colFlowerYellow;
    } else if (vSpecMeta.x > 0.35) {
      bloomCol = colFlowerOrchid;
    }
    bloomCol = mix(bloomCol * 0.86, bloomCol * 1.15, smoothstep(0.35, 1.0, vSpecMeta.y));
    float isPetal = smoothstep(0.25, 0.45, vPartMask) * (1.0 - smoothstep(0.78, 0.92, vPartMask));
    float isCore = smoothstep(0.80, 0.94, vPartMask);
    dayAlbedo = mix(stemCol, bloomCol, isPetal);
    dayAlbedo = mix(dayAlbedo, colFlowerYellow * 1.15, isCore);
    sssFactor = mix(0.18, 0.48, isPetal);
    allowBio = 0.24;
  } else {
    // Kind 4: Floating pale-pink/white water lilies resting on vivid emerald pads (extra_t382s)
    vec3 padCol = mix(colEmerald, colChartreuse, 0.28 + 0.32 * vSpecMeta.y);
    vec3 lotusPetal = mix(colLotusPink, vec3(1.0), smoothstep(0.45, 0.98, vSpecMeta.y));
    float isPetal = smoothstep(0.35, 0.55, vPartMask) * (1.0 - smoothstep(0.82, 0.95, vPartMask));
    float isCore = smoothstep(0.84, 0.96, vPartMask);
    dayAlbedo = mix(padCol, lotusPetal, isPetal);
    dayAlbedo = mix(dayAlbedo, colFlowerYellow * 1.12, isCore);
    sssFactor = mix(0.20, 0.50, isPetal);
    allowBio = 0.18;
  }

  float sunVis = smoothstep(-0.08, 0.03, uSunDir.y);
  float nightFactor = 1.0 - sunVis;
  float lowSun = 1.0 - smoothstep(0.06, 0.46, uSunDir.y);

  vec3 nightTint = vec3(max(luma(dayAlbedo), 0.02)) * vec3(0.42, 0.74, 1.12);
  vec3 albedo = mix(dayAlbedo, nightTint, nightFactor * (uSpecKind > 2.5 ? 0.38 : 0.60));

  float ndl = dot(N, uSunDir);
  float celSun = kappaCelRamp(ndl + 0.14, vSpecMeta.w);
  vec3 directSun = uSunColor * min(uSunIntensity, 2.70) * celSun * sunVis * 0.94;

  float backLight = safePow(saturate(dot(-V, uSunDir)), 2.2);
  float rimTrans = kappaRimOutline(N, V, uSunDir, 0.22, 0.14) * 0.55;
  float backPetalTransmit = (!gl_FrontFacing && uSpecKind > 1.5)
    ? saturate((dot(N_raw, uSunDir) + 0.35) / 1.35) * 0.42 * sssFactor
    : 0.0;
  vec3 sssGlow = uSunColor * min(uSunIntensity, 2.25) * ((backLight + rimTrans) * sssFactor + backPetalTransmit) * sunVis;

  float moonCel = kappaCelRamp(dot(N, uMoonDir), vSpecMeta.w);
  float moonVis = smoothstep(-0.05, 0.24, uMoonDir.y) * (1.0 - sunVis * 0.86);
  vec3 directMoon = colMoonSilver * moonCel * 0.24 * moonVis;

  float shadowSide = 1.0 - celSun * sunVis;
  vec3 coolShadowBase = mix(mix(uShadowTintColor * 1.30, colShadowIndigo, 0.48 * sunVis), colShadowViolet, 0.36);
  float skyN_y = (!gl_FrontFacing && uSpecKind > 1.5) ? max(N.y, -0.30) : N.y;
  vec3 skyFill = uAmbientSkyColor * (0.58 + 0.42 * skyN_y) * mix(0.38, 0.54, sunVis);
  vec3 shadowFill = coolShadowBase * mix(0.74, 0.98, sunVis) + uAmbientSkyColor * (0.10 * sunVis);
  vec3 ambientLight = mix(skyFill, shadowFill, shadowSide * 0.68) + uAmbientSkyColor * (0.09 * lowSun * sunVis);

  vec3 litColor = albedo * (directSun + directMoon + ambientLight) + albedo * sssGlow;

  float peakDayL = luma(litColor);
  if (peakDayL > 0.96) {
    litColor *= 0.96 / peakDayL;
  }

  // Nocturnal / twilight bioluminescence (subtle firefly-kiss on wildflowers & lilies, full on speculative flora)
  float bioActivation = smoothstep(0.18, 0.85, uBioluminescence) * allowBio;
  if (bioActivation > 0.001) {
    float pulse = 0.82 + 0.18 * sin(uTime * (0.85 + vSpecMeta.w * 0.75) + vSpecMeta.w * TWO_PI);
    vec3 cyanTurq = mix(colBioTurq, colBioCyan, smoothstep(0.35, 0.95, vSpecMeta.y));
    vec3 bioColor = mix(colBioAmber, cyanTurq, step(0.45, vSpecMeta.x));
    if (uSpecKind > 0.5 && uSpecKind < 1.5) {
      bioColor = mix(colBioTurq, colBioCyan, smoothstep(0.25, 0.95, vSpecMeta.y));
    } else if (uSpecKind > 2.5) {
      bioColor = mix(dayAlbedo * 1.2, colBioCyan, 0.35);
    }

    float hdrBoost = mix(1.25, 2.85, smoothstep(0.28, 1.0, vSpecMeta.y));
    float nightRelief = mix(0.72, 1.10, saturate(dot(N, vec3(0.0, 1.0, 0.0)) * 0.5 + 0.5));
    litColor += bioColor * vSpecMeta.y * bioActivation * pulse * hdrBoost * nightRelief;
  }

  vec3 fogged = applyAtmosphericFog(litColor, vWorldPos, cameraPosition);
  gl_FragColor = vec4(max(fogged, vec3(0.0)), 1.0);
}
