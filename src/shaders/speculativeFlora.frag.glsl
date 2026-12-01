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

  vec3 colMossDeep = srgbToLinear(vec3(0.2235, 0.3294, 0.1961));     // #395432 FLORA_MOSS_DEEP
  vec3 colJadeLeaf = srgbToLinear(vec3(0.1725, 0.2902, 0.1686));     // #2C4A2B deep jade rosette leaf
  vec3 colMeadowOlive = srgbToLinear(vec3(0.3686, 0.4706, 0.2588));  // #5E7842 FLORA_MEADOW_OLIVE
  vec3 colOchreBody = srgbToLinear(vec3(0.5294, 0.4510, 0.2980));    // #87734C warm earthy ochre
  vec3 colPetalIvory = srgbToLinear(vec3(0.7686, 0.7020, 0.5294));   // #C4B387 warm ivory-ochre petal
  vec3 colBioCyan = srgbToLinear(vec3(0.2863, 0.9020, 0.8314));      // #49E6D4 BIO_CYAN_GLOW
  vec3 colBioTurq = srgbToLinear(vec3(0.1804, 0.7216, 0.6745));      // #2EB8AC turquoise
  vec3 colBioAmber = srgbToLinear(vec3(0.9490, 0.6510, 0.2863));     // #F2A649 BIO_AMBER_SPORE
  vec3 colKappaIndigo = srgbToLinear(vec3(0.2000, 0.2706, 0.4588));  // #334575 KAPPA_SHADOW_INDIGO
  vec3 colKappaViolet = srgbToLinear(vec3(0.1686, 0.1765, 0.3294));  // #2B2D54 KAPPA_SHADOW_VIOLET
  vec3 colMoonSilver = srgbToLinear(vec3(0.7843, 0.8627, 0.9490));   // #C8DCF2 MOON_SILVER_CYAN

  // Natural earthy/olive/ivory-ochre albedo by day
  vec3 dayAlbedo = colMeadowOlive;
  float sssFactor = 0.0;
  if (uSpecKind < 0.5) {
    // Tree-trunk shelf fungi: concentric ochre-moss top cap, warm cream-ochre gill underside
    float ringBand = 0.5 + 0.5 * sin(fbm2D(vWorldPos.xz * 4.5 + vec2(vWorldPos.y * 2.5)) * 12.0);
    vec3 topCap = mix(colOchreBody, colMossDeep * 1.18, 0.28 + 0.22 * ringBand);
    vec3 gillUnder = mix(colOchreBody * 1.15, colPetalIvory * 0.90, 0.55);
    dayAlbedo = mix(topCap, gillUnder, smoothstep(0.35, 0.75, vPartMask));
    sssFactor = 0.14;
  } else if (uSpecKind < 1.5) {
    // Luminous riverbank reed: olive stalk with muted ochre pod
    dayAlbedo = mix(colMeadowOlive, colOchreBody * 1.12, smoothstep(0.20, 0.85, vSpecMeta.y));
    sssFactor = 0.16;
  } else {
    // Ancient spore blossom: deep moss-jade rosette leaves, warm ochre-ivory translucent petals, golden stamen
    vec3 leafCol = mix(colJadeLeaf, colMeadowOlive, 0.35 + 0.35 * vSpecMeta.w);
    vec3 petalCol = mix(colOchreBody, colPetalIvory, smoothstep(0.18, 0.78, vSpecMeta.y));
    vec3 stamenCol = mix(colOchreBody * 1.20, colPetalIvory * 1.05, 0.45);
    float isPetal = smoothstep(0.20, 0.35, vPartMask) * (1.0 - smoothstep(0.70, 0.88, vPartMask));
    float isStamen = smoothstep(0.72, 0.92, vPartMask);
    dayAlbedo = mix(leafCol, petalCol, isPetal);
    dayAlbedo = mix(dayAlbedo, stamenCol, isStamen);
    sssFactor = mix(0.14, 0.34, isPetal);
  }

  float sunVis = smoothstep(-0.08, 0.02, uSunDir.y);
  float nightFactor = 1.0 - sunVis;
  float lowSun = 1.0 - smoothstep(0.05, 0.45, uSunDir.y);

  vec3 nightTint = vec3(max(luma(dayAlbedo), 0.02)) * vec3(0.45, 0.72, 1.05);
  vec3 albedo = mix(dayAlbedo, nightTint, nightFactor * 0.60);

  float ndl = dot(N, uSunDir);
  float sunWrap = saturate((ndl + 0.44) / 1.44);
  vec3 directSun = uSunColor * min(uSunIntensity, 2.35) * sunWrap * sunVis * 0.74;

  float backLight = safePow(saturate(dot(-V, uSunDir)), 2.4);
  float rimTrans = safePow(1.0 - saturate(dot(N, V)), 2.2) * 0.38;
  float backPetalTransmit = (!gl_FrontFacing && uSpecKind > 1.5)
    ? saturate((dot(N_raw, uSunDir) + 0.35) / 1.35) * 0.36 * sssFactor
    : 0.0;
  vec3 sssGlow = uSunColor * min(uSunIntensity, 2.0) * ((backLight + rimTrans * sunWrap) * sssFactor + backPetalTransmit) * sunVis;

  float moonWrap = saturate((dot(N, uMoonDir) + 0.22) / 1.22);
  float moonVis = smoothstep(-0.05, 0.25, uMoonDir.y) * (1.0 - sunVis * 0.85);
  vec3 directMoon = colMoonSilver * moonWrap * 0.16 * moonVis;

  float shadowSide = 1.0 - sunWrap * sunVis;
  vec3 coolShadowBase = mix(mix(uShadowTintColor, colKappaIndigo, 0.42 * sunVis), colKappaViolet, 0.34);
  float skyN_y = (!gl_FrontFacing && uSpecKind > 1.5) ? max(N.y, -0.30) : N.y;
  vec3 skyFill = uAmbientSkyColor * (0.68 + 0.32 * skyN_y) * mix(0.56, 0.70, sunVis);
  vec3 shadowFill = coolShadowBase * mix(0.78, 0.96, sunVis) + uAmbientSkyColor * (0.14 * sunVis);
  vec3 ambientLight = mix(skyFill, shadowFill, shadowSide * 0.60) + uAmbientSkyColor * (0.14 * lowSun * sunVis);

  vec3 litColor = albedo * (directSun + directMoon + ambientLight) + albedo * sssGlow;

  // Strict daytime non-bloom guard before adding nocturnal bioluminescence
  float peakDayL = luma(litColor);
  if (peakDayL > 0.92) {
    litColor *= 0.92 / peakDayL;
  }

  // Nocturnal / twilight bioluminescence (zero at midday, trace at dawn, luminous at twilight/night)
  float bioActivation = smoothstep(0.18, 0.85, uBioluminescence);
  float pulse = 0.82 + 0.18 * sin(uTime * (0.85 + vSpecMeta.w * 0.75) + vSpecMeta.w * TWO_PI);

  vec3 cyanTurq = mix(colBioTurq, colBioCyan, smoothstep(0.35, 0.95, vSpecMeta.y));
  vec3 bioColor = mix(colBioAmber, cyanTurq, step(0.45, vSpecMeta.x));
  if (uSpecKind > 0.5 && uSpecKind < 1.5) {
    // Riverbank reeds glow cyan-turquoise
    bioColor = mix(colBioTurq, colBioCyan, smoothstep(0.25, 0.95, vSpecMeta.y));
  }

  float hdrBoost = mix(1.18, 2.75, smoothstep(0.28, 1.0, vSpecMeta.y));
  // Preserve subtle 3D normal shading on nocturnal bioluminescence so shelf caps retain form
  float nightRelief = mix(0.72, 1.10, saturate(dot(N, vec3(0.0, 1.0, 0.0)) * 0.5 + 0.5));
  litColor += bioColor * vSpecMeta.y * bioActivation * pulse * hdrBoost * nightRelief;

  vec3 fogged = applyAtmosphericFog(litColor, vWorldPos, cameraPosition);
  gl_FragColor = vec4(max(fogged, vec3(0.0)), 1.0);
}
