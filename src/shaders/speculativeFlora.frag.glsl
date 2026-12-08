#include "./common.glsl"
#include "./fog.glsl"

uniform float uSpecKind;

varying vec3 vWorldPos;
varying vec3 vNormal;
varying vec4 vSpecMeta;
varying float vFadeAlpha;
varying float vPartMask;

void main() {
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
  vec3 colDaisyWhite = srgbToLinear(vec3(0.9804, 0.9725, 0.9373));   // #FAF8EF
  vec3 colFlowerCobalt = srgbToLinear(vec3(0.1373, 0.2824, 0.9412)); // #2348F0
  vec3 colFlowerOrchid = srgbToLinear(vec3(0.9098, 0.2706, 0.7843)); // #E845C8
  vec3 colFlowerYellow = srgbToLinear(vec3(1.0000, 0.8784, 0.4000)); // #FFE066
  vec3 colFlowerCoral = srgbToLinear(vec3(0.9686, 0.5137, 0.4863));  // #F7837C
  vec3 colIrisViolet = srgbToLinear(vec3(0.3608, 0.2353, 0.8627));   // #5C3CDC
  vec3 colBellLavender = srgbToLinear(vec3(0.6863, 0.5686, 0.9686)); // #AF91F7
  vec3 colLotusPink = srgbToLinear(vec3(1.0000, 0.8549, 0.9412));    // #FFDFF0
  vec3 colLotusPeach = srgbToLinear(vec3(0.9922, 0.8196, 0.6863));   // #FDD1AF
  vec3 colToadCrimson = srgbToLinear(vec3(0.8471, 0.2667, 0.2431));  // #D8443E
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
    // Kind 0: Bracket / shelf fungi on trunks
    float ringBand = 0.5 + 0.5 * sin(fbm2D(vWorldPos.xz * 4.5 + vec2(vWorldPos.y * 2.5)) * 12.0);
    vec3 topCap = mix(colOchreBody, colEmerald * 0.92, 0.28 + 0.22 * ringBand);
    vec3 gillUnder = mix(colOchreBody * 1.12, colPetalIvory * 0.92, 0.55);
    dayAlbedo = mix(topCap, gillUnder, smoothstep(0.35, 0.75, vPartMask));
    sssFactor = 0.18;
  } else if (uSpecKind < 1.5) {
    // Kind 1: Luminous shoreline reeds
    dayAlbedo = mix(colEmerald, colOchreBody * 1.10, smoothstep(0.20, 0.85, vSpecMeta.y));
    sssFactor = 0.22;
  } else if (uSpecKind < 2.5) {
    // Kind 2: Enchanted spore blossoms
    vec3 leafCol = mix(colShadowTeal * 1.35, colEmerald, 0.35 + 0.40 * vSpecMeta.w);
    vec3 petalCol = mix(colOchreBody, colPetalIvory, smoothstep(0.18, 0.78, vSpecMeta.y));
    vec3 stamenCol = mix(colOchreBody * 1.20, colFlowerYellow, 0.55);
    float isPetal = smoothstep(0.20, 0.35, vPartMask) * (1.0 - smoothstep(0.70, 0.88, vPartMask));
    float isStamen = smoothstep(0.72, 0.92, vPartMask);
    dayAlbedo = mix(leafCol, petalCol, isPetal);
    dayAlbedo = mix(dayAlbedo, stamenCol, isStamen);
    sssFactor = mix(0.16, 0.38, isPetal);
  } else if (uSpecKind < 3.5) {
    // Kind 3: Rich Meadow Wildflowers & Daisies (5 vibrant hues)
    vec3 stemCol = mix(colShadowTeal * 1.35, colEmerald, 0.62);
    vec3 bloomCol = colDaisyWhite;
    if (vSpecMeta.x > 0.80) {
      bloomCol = colFlowerYellow;
    } else if (vSpecMeta.x > 0.60) {
      bloomCol = colFlowerCobalt;
    } else if (vSpecMeta.x > 0.40) {
      bloomCol = colFlowerOrchid;
    } else if (vSpecMeta.x > 0.22) {
      bloomCol = colFlowerCoral;
    }
    bloomCol = mix(bloomCol * 0.86, bloomCol * 1.14, smoothstep(0.35, 1.0, vSpecMeta.y));
    float isPetal = smoothstep(0.25, 0.45, vPartMask) * (1.0 - smoothstep(0.78, 0.92, vPartMask));
    float isCore = smoothstep(0.80, 0.94, vPartMask);
    dayAlbedo = mix(stemCol, bloomCol, isPetal);
    dayAlbedo = mix(dayAlbedo, colFlowerYellow * 1.15, isCore);
    sssFactor = mix(0.18, 0.48, isPetal);
    allowBio = 0.24;
  } else if (uSpecKind < 4.5) {
    // Kind 4: Varied Water-Lilies & Lotus (pale-pink, pure cream, golden-peach)
    vec3 padCol = mix(colEmerald, colChartreuse, 0.28 + 0.32 * vSpecMeta.y);
    vec3 baseLotus = vSpecMeta.x < 0.40
      ? colLotusPink
      : (vSpecMeta.x < 0.75 ? colDaisyWhite : colLotusPeach);
    vec3 lotusPetal = mix(baseLotus, vec3(1.0), smoothstep(0.45, 0.98, vSpecMeta.y));
    float isPetal = smoothstep(0.35, 0.55, vPartMask) * (1.0 - smoothstep(0.82, 0.95, vPartMask));
    float isCore = smoothstep(0.84, 0.96, vPartMask);
    dayAlbedo = mix(padCol, lotusPetal, isPetal);
    dayAlbedo = mix(dayAlbedo, colFlowerYellow * 1.12, isCore);
    sssFactor = mix(0.20, 0.50, isPetal);
    allowBio = 0.18;
  } else if (uSpecKind < 5.5) {
    // Kind 5: Clustered Forest-Floor Toadstools (multi-cap stems with spotted caps & gills)
    vec3 stemCol = mix(colPetalIvory * 0.88, colDaisyWhite * 0.94, vSpecMeta.y);
    vec3 capBase = vSpecMeta.x < 0.38
      ? colToadCrimson
      : (vSpecMeta.x < 0.74 ? colOchreBody * 1.06 : colBioAmber);
    float spotNoise = noise2D(vWorldPos.xz * 14.0 + vec2(vWorldPos.y * 8.0));
    float spots = smoothstep(0.72, 0.86, spotNoise);
    vec3 capCol = mix(capBase, colDaisyWhite, spots * 0.82);
    vec3 gillCol = mix(colPetalIvory, colBioAmber, 0.42);
    float isCap = smoothstep(0.28, 0.48, vPartMask) * (1.0 - smoothstep(0.74, 0.92, vPartMask));
    float isGill = smoothstep(0.76, 0.94, vPartMask);
    dayAlbedo = mix(stemCol, capCol, isCap);
    dayAlbedo = mix(dayAlbedo, gillCol, isGill);
    sssFactor = mix(0.14, 0.42, isCap);
    allowBio = 0.72;
  } else if (uSpecKind < 6.5) {
    // Kind 6: Tall Slender Parasol / Lantern Mushrooms (translucent fluted cap + luminous gills)
    vec3 stemCol = mix(colPetalIvory * 0.85, colBioTurq * 0.78, vSpecMeta.x * 0.45);
    vec3 capCol = vSpecMeta.x < 0.50
      ? mix(colBioAmber * 0.88, colPetalIvory, 0.52)
      : mix(colBioTurq * 0.92, colBioCyan * 0.86, 0.45);
    vec3 gillCol = vSpecMeta.x < 0.50 ? colBioAmber * 1.15 : colBioCyan * 1.12;
    float isCap = smoothstep(0.28, 0.48, vPartMask) * (1.0 - smoothstep(0.74, 0.92, vPartMask));
    float isGill = smoothstep(0.76, 0.94, vPartMask);
    dayAlbedo = mix(stemCol, capCol, isCap);
    dayAlbedo = mix(dayAlbedo, gillCol, isGill);
    sssFactor = mix(0.18, 0.58, isCap + isGill * 0.5);
    allowBio = 1.0;
  } else if (uSpecKind < 7.5) {
    // Kind 7: Low Mossy Mushroom Clusters (mossy cushion + tiny ochre/mint/lavender caps)
    float mossTex = kappaBrushPatch(vWorldPos.xz * 3.5);
    vec3 mossCol = mix(colShadowTeal * 1.25, mix(colEmerald, colChartreuse, 0.34), mossTex);
    vec3 tinyCap = vSpecMeta.x < 0.40
      ? colOchreBody
      : (vSpecMeta.x < 0.74 ? colBioTurq : colBellLavender);
    float isCap = smoothstep(0.36, 0.58, vPartMask);
    dayAlbedo = mix(mossCol, tinyCap, isCap);
    sssFactor = mix(0.10, 0.35, isCap);
    allowBio = 0.65;
  } else if (uSpecKind < 8.5) {
    // Kind 8: Tall Bellflower Spires & Star-Blossom Clusters
    vec3 stemCol = mix(colShadowTeal * 1.35, colEmerald, 0.68);
    vec3 bellCol = vSpecMeta.x < 0.32
      ? colIrisViolet
      : (vSpecMeta.x < 0.62 ? colBellLavender : (vSpecMeta.x < 0.84 ? colFlowerCoral : colFlowerYellow));
    float isPetal = smoothstep(0.25, 0.45, vPartMask) * (1.0 - smoothstep(0.78, 0.92, vPartMask));
    float isCore = smoothstep(0.80, 0.95, vPartMask);
    dayAlbedo = mix(stemCol, bellCol, isPetal);
    dayAlbedo = mix(dayAlbedo, colFlowerYellow * 1.15, isCore);
    sssFactor = mix(0.18, 0.48, isPetal);
    allowBio = 0.34;
  } else {
    // Kind 9: Shoreline Irises (emerald sword leaves + indigo-violet, yellow & cerulean iris blooms)
    vec3 leafCol = mix(colShadowTeal * 1.30, colEmerald, 0.58);
    vec3 irisCol = vSpecMeta.x < 0.48
      ? colIrisViolet
      : (vSpecMeta.x < 0.78 ? colFlowerCobalt : colFlowerYellow);
    float isPetal = smoothstep(0.28, 0.48, vPartMask) * (1.0 - smoothstep(0.80, 0.94, vPartMask));
    float isBeard = smoothstep(0.82, 0.96, vPartMask);
    dayAlbedo = mix(leafCol, irisCol, isPetal);
    dayAlbedo = mix(dayAlbedo, colFlowerYellow * 1.20, isBeard);
    sssFactor = mix(0.16, 0.45, isPetal);
    allowBio = 0.22;
  }

  float sunVis = smoothstep(-0.08, 0.03, uSunDir.y);
  float nightFactor = 1.0 - sunVis;
  float lowSun = 1.0 - smoothstep(0.06, 0.46, uSunDir.y);

  vec3 nightTint = vec3(max(luma(dayAlbedo), 0.02)) * vec3(0.42, 0.74, 1.12);
  vec3 albedo = mix(dayAlbedo, nightTint, nightFactor * (uSpecKind > 2.5 && uSpecKind < 5.0 ? 0.38 : 0.56));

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

  // Nocturnal / twilight bioluminescence
  float bioActivation = smoothstep(0.18, 0.85, uBioluminescence) * allowBio;
  if (bioActivation > 0.001) {
    float pulse = 0.82 + 0.18 * sin(uTime * (0.85 + vSpecMeta.w * 0.75) + vSpecMeta.w * TWO_PI);
    vec3 cyanTurq = mix(colBioTurq, colBioCyan, smoothstep(0.35, 0.95, vSpecMeta.y));
    vec3 bioColor = mix(colBioAmber, cyanTurq, step(0.45, vSpecMeta.x));
    if (uSpecKind > 0.5 && uSpecKind < 1.5) {
      bioColor = mix(colBioTurq, colBioCyan, smoothstep(0.25, 0.95, vSpecMeta.y));
    } else if (uSpecKind > 2.5 && uSpecKind < 4.5) {
      bioColor = mix(dayAlbedo * 1.2, colBioCyan, 0.35);
    } else if (uSpecKind >= 5.5 && uSpecKind < 6.5) {
      bioColor = mix(colBioAmber * 1.15, cyanTurq, step(0.50, vSpecMeta.x));
    } else if (uSpecKind >= 7.5) {
      bioColor = mix(dayAlbedo * 1.2, colBioCyan, 0.42);
    }

    float hdrBoost = mix(1.25, 2.85, smoothstep(0.28, 1.0, vSpecMeta.y));
    float nightRelief = mix(0.72, 1.10, saturate(dot(N, vec3(0.0, 1.0, 0.0)) * 0.5 + 0.5));
    litColor += bioColor * vSpecMeta.y * bioActivation * pulse * hdrBoost * nightRelief;
  }

  vec3 fogged = applyAtmosphericFog(litColor, vWorldPos, cameraPosition);
  gl_FragColor = vec4(max(fogged, vec3(0.0)), 1.0);
}
