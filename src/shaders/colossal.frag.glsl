#include "./common.glsl"
#include "./fog.glsl"

uniform float uSpecies;
uniform float uAnimPhase;
uniform float uFadeAlpha;
uniform float uMistVeil;
uniform float uGlowHueMix;

varying vec3 vWorldPos;
varying vec3 vNormal;
varying vec3 vLocalPos;
varying vec3 vLocalNormal;
varying vec4 vColossalData;
varying vec2 vUv;

float fbm2DPainterly(vec2 p) {
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  float a = noise2D(p);
  float b = noise2D(rot * p * 2.03 + vec2(17.13, 31.71));
  return a * 0.68 + b * 0.32;
}

float triplanarFbm(vec3 p, vec3 n) {
  vec3 w = abs(n);
  w = w * w;
  float wSum = max(w.x + w.y + w.z, 1e-4);
  w /= wSum;
  float res = 0.0;
  if (w.z > 0.03) res += fbm2DPainterly(p.xy) * w.z;
  if (w.x > 0.03) res += fbm2DPainterly(p.yz) * w.x;
  if (w.y > 0.03) res += fbm2DPainterly(p.xz) * w.y;
  return res;
}

float evalSkyRayWingBio(vec2 uvCoord, vec3 N, float vertexBio) {
  float res = vertexBio;
  if (uvCoord.y <= 1.5) {
    float s = clamp(uvCoord.x, 0.0, 1.0);
    float chord = clamp(uvCoord.y, 0.0, 1.0);
    float ventralMask = smoothstep(-0.32, 0.06, -N.y);

    vec2 veinP = vec2(s * 5.0, chord * 3.2);
    float warpA = fbm2D(veinP * 1.15 + vec2(1.7, 4.3));
    float warpB = fbm2D(veinP * 2.15 + vec2(8.2, 2.1));

    float branchA = abs(sin((s * 9.0 + warpA * 2.5 + chord * 1.3) * PI));
    float ridgeA = 1.0 - smoothstep(0.035, 0.16, branchA);
    float branchB = abs(sin((s * 17.5 + warpB * 3.0 - chord * 1.9) * PI));
    float ridgeB = (1.0 - smoothstep(0.025, 0.12, branchB)) * 0.52;

    float spanEnv = smoothstep(0.06, 0.28, s) * (1.0 - smoothstep(0.84, 0.99, s));
    float chordEnv = smoothstep(0.08, 0.24, chord) * (1.0 - smoothstep(0.90, 1.0, chord));
    float ventralVeins = max(ridgeA, ridgeB) * spanEnv * chordEnv * ventralMask * 0.84;
    float edgeRim = smoothstep(0.80, 0.98, chord) * smoothstep(0.18, 0.92, s) * 0.48;
    res = clamp(max(ventralVeins, edgeRim * mix(0.28, 0.65, ventralMask)), 0.0, 1.0);
  }
  return res;
}

vec3 evalTurtleAlbedo(vec3 localPos, vec3 N, float matZone, float waveCoord, vec2 uvCoord, float vertAO) {
  vec3 colSlateCerulean = srgbToLinear(vec3(0.2471, 0.3451, 0.4510)); // #3F5873 cool Kappa cliff slate
  vec3 colBasaltDeep = srgbToLinear(vec3(0.1569, 0.2235, 0.3255));    // #283953 deep blue-indigo crevice stone
  vec3 colStrataOchre = srgbToLinear(vec3(0.5569, 0.4902, 0.3608));   // #8E7D5C warm sunlit sandstone ledge
  vec3 colMossDeep = srgbToLinear(vec3(0.1451, 0.3020, 0.1843));      // #254D2F rich viridian-emerald moss
  vec3 colMeadowOlive = srgbToLinear(vec3(0.3686, 0.5216, 0.2275));   // #5E853A sunlit meadow olive
  vec3 colGoldenTip = srgbToLinear(vec3(0.6784, 0.7647, 0.3059));     // #ADC34E luminous golden-chartreuse
  vec3 colScuteCrease = srgbToLinear(vec3(0.1098, 0.1647, 0.2431));   // #1C2A3E crisp dark dermal groove
  vec3 colScuteSlate = srgbToLinear(vec3(0.2824, 0.4000, 0.3882));    // #486663 weathered celadon-slate scute
  vec3 colScuteMoss = srgbToLinear(vec3(0.4157, 0.5647, 0.2941));     // #6A904B mossy dorsal neck/limb plate
  vec3 colScuteHighlight = srgbToLinear(vec3(0.5686, 0.6784, 0.3490));// #91AD59 sunlit moss-ochre plate edge
  vec3 colThroatSlate = srgbToLinear(vec3(0.1490, 0.2039, 0.2824));   // #263448 shaded ventral throat hide
  vec3 colBeakKeratin = srgbToLinear(vec3(0.3922, 0.4588, 0.3686));   // #64755E weathered chelonian horn beak
  vec3 colBeakRidge = srgbToLinear(vec3(0.5451, 0.5765, 0.4275));     // #8B936D sunlit keratin tomium shield
  vec3 colBarkUmber = srgbToLinear(vec3(0.3333, 0.2706, 0.2078));     // #554535 gnarled carapace bark
  vec3 colBarkRidge = srgbToLinear(vec3(0.4627, 0.4157, 0.3412));     // #766A57 weathered bark ridge
  vec3 colFlowerCobalt = srgbToLinear(vec3(0.1412, 0.3098, 0.9490));  // #244FF2 vibrant Kappa cobalt-ultramarine
  vec3 colFlowerCoral = srgbToLinear(vec3(0.9294, 0.5451, 0.5294));   // #ED8B87 coral-blossom / orchid rim petal
  vec3 colFlowerGold = srgbToLinear(vec3(0.9686, 0.8157, 0.3059));    // #F7D04E luminous primrose-gold spray

  float strata = fbm2DPainterly(vec2((localPos.x + localPos.z) * 0.11, localPos.y * 0.38));
  float brush = triplanarFbm(localPos * 0.24, N);

  if (matZone >= 2.5) {
    float irisRing = smoothstep(0.45, 0.90, abs(N.x));
    vec3 colAmberIris = srgbToLinear(vec3(0.92, 0.66, 0.24));
    vec3 colDeepPupil = srgbToLinear(vec3(0.14, 0.11, 0.10));
    return mix(colAmberIris, colDeepPupil, irisRing * 0.72);
  }

  if (matZone > 1.18 && matZone < 1.65) {
    // Botanical wildflower spires & rim blossoms (turtle_t388s / turtle_t400s)
    vec3 petalCol = colFlowerCobalt;
    if (matZone > 1.42) {
      petalCol = colFlowerGold;
    } else if (matZone > 1.31) {
      petalCol = mix(colFlowerCoral, srgbToLinear(vec3(0.82, 0.42, 0.88)), smoothstep(0.38, 0.68, brush));
    } else {
      petalCol = mix(colFlowerCobalt, srgbToLinear(vec3(0.29, 0.46, 1.0)), smoothstep(0.35, 0.75, brush));
    }
    return mix(colMeadowOlive, petalCol, smoothstep(0.12, 0.52, waveCoord));
  }

  if (matZone > 0.75 && matZone <= 1.18) {
    if (matZone < 0.90) {
      // Shaded hanging mossy rim draperies beneath carapace overhang (turtle_t400s / turtle_t412s)
      vec3 deepDrape = mix(colBasaltDeep * 0.56, colMossDeep * 0.88, smoothstep(0.20, 0.78, brush));
      vec3 leafVeil = mix(colMossDeep * 0.78, colScuteSlate * 0.76, smoothstep(0.45, 0.85, strata));
      return mix(deepDrape, leafVeil, saturate(waveCoord * 0.55 + brush * 0.35));
    }
    // Living island canopy crowns, understory shrubs & crown sword-grass
    vec3 shadowCrown = mix(colBasaltDeep * 0.62, colMossDeep, 0.78);
    vec3 midCrown = mix(colMossDeep, colMeadowOlive, smoothstep(0.18, 0.72, brush));
    vec3 litCrown = mix(colMeadowOlive, colGoldenTip, 0.60 + 0.36 * waveCoord);
    float tuft = saturate(waveCoord * 0.66 + brush * 0.44);
    return mix(shadowCrown, mix(midCrown, litCrown, smoothstep(0.28, 0.84, tuft)), smoothstep(0.06, 0.58, tuft));
  }

  if (matZone > 0.45 && matZone <= 0.75) {
    // Gnarled primordial tree trunks anchored on carapace terraces
    float barkGrain = fbm2DPainterly(vec2((localPos.x - localPos.z) * 1.45, localPos.y * 0.55));
    vec3 bark = mix(colBarkUmber, colBarkRidge, smoothstep(0.30, 0.74, barkGrain));
    float mossCreep = smoothstep(0.22, 0.68, N.y + (brush - 0.5) * 0.45);
    return mix(bark, colMossDeep, mossCreep * 0.66);
  }

  if (matZone > 0.34 && matZone <= 0.45) {
    // Chelonian keratinous beak shield, jaw rhamphotheca & stone-keratin toes (overview_t215s / turtle_t412s)
    vec3 keratin = mix(colBeakKeratin, colBeakRidge, smoothstep(0.30, 0.74, brush * 0.65 + strata * 0.35));
    keratin = mix(keratin, colScuteMoss * 0.92, smoothstep(0.35, 0.78, N.y) * 0.38);
    float mouthSeamMask = 1.0 - smoothstep(0.18, 0.42, vertAO);
    return mix(keratin, colScuteCrease * 0.55, mouthSeamMask * 0.88);
  }

  if (matZone > 0.31 && matZone <= 0.345) {
    // Cranial, supraorbital brow & jugal cheek dermal armor (organic plaques, zero neck brick tiling)
    float dorsalMask = smoothstep(-0.24, 0.38, N.y + (brush - 0.5) * 0.18);
    float plaque = smoothstep(0.24, 0.74, brush * 0.60 + strata * 0.40);
    vec3 cranialFace = mix(colScuteSlate, colScuteMoss, plaque);
    cranialFace = mix(cranialFace, colScuteHighlight, smoothstep(0.56, 0.86, brush) * dorsalMask * 0.44);
    float grooveAO = smoothstep(0.20, 0.58, vertAO);
    vec3 armoredSkull = mix(colScuteCrease * 0.80, cranialFace, 0.24 + 0.76 * grooveAO);
    vec3 jawUnderside = mix(colThroatSlate * 0.88, colScuteSlate * 0.76, smoothstep(0.28, 0.72, brush) * 0.42);
    return mix(jawUnderside, armoredSkull, dorsalMask);
  }

  if (matZone > 0.26 && matZone <= 0.31) {
    // Elongated Nohu neck armor synced in Z-origin (-3m), 15-row frequency (71m) & column phase with geometry
    float rowCoord = (localPos.z + 3.0) * (15.0 / 71.0) + (brush - 0.5) * 0.16;
    float rowIdx = floor(rowCoord);
    float rowFrac = abs(fract(rowCoord) - 0.5) * 2.0;
    float colStagger = mod(rowIdx, 2.0) * 0.5;
    float colFrac = abs(fract(uvCoord.x * 7.0 + 0.5 + colStagger + (strata - 0.5) * 0.14) - 0.5) * 2.0;
    float tileInterior = (1.0 - smoothstep(0.66, 0.92, rowFrac)) * (1.0 - smoothstep(0.64, 0.90, colFrac));

    float dorsalMask = smoothstep(-0.22, 0.36, N.y + (brush - 0.5) * 0.20);
    float mossTile = smoothstep(0.28, 0.72, brush * 0.62 + strata * 0.38);
    vec3 plateFace = mix(colScuteSlate, colScuteMoss, mossTile);
    plateFace = mix(plateFace, colScuteHighlight, smoothstep(0.58, 0.86, strata) * dorsalMask * 0.52);
    vec3 armoredHide = mix(colScuteCrease, plateFace, 0.16 + 0.84 * tileInterior);
    vec3 throatHide = mix(colThroatSlate * 0.88, colScuteSlate * 0.78, smoothstep(0.30, 0.75, brush) * 0.42);
    return mix(throatHide, armoredHide, dorsalMask);
  }

  if (matZone > 0.15 && matZone <= 0.26) {
    // Weighty pillar limbs & tail with bold polygonal stone-and-moss scute armor (turtle_t400s)
    float lRowIdx = floor(localPos.y * 0.42 + (brush - 0.5) * 0.22);
    float lRowFrac = abs(fract(localPos.y * 0.42 + (brush - 0.5) * 0.22) - 0.5) * 2.0;
    float lColFrac = abs(fract(uvCoord.x * 6.0 + mod(lRowIdx, 2.0) * 0.5 + (strata - 0.5) * 0.20) - 0.5) * 2.0;
    float limbTile = (1.0 - smoothstep(0.66, 0.92, lRowFrac)) * (1.0 - smoothstep(0.64, 0.90, lColFrac));
    float outerMask = smoothstep(-0.35, 0.35, N.y + 0.35);
    vec3 limbPlate = mix(colScuteSlate * 0.94, colScuteMoss, smoothstep(0.26, 0.70, brush));
    limbPlate = mix(limbPlate, colGoldenTip * 0.78, smoothstep(0.60, 0.88, strata * 0.55 + brush * 0.45) * 0.46);
    vec3 platedLimb = mix(colScuteCrease, limbPlate, 0.18 + 0.82 * limbTile);
    return mix(colThroatSlate, platedLimb, outerMask);
  }

  // Terraced island carapace rock facets + lush mossy upper plateaus (turtle_t388s / turtle_t400s)
  float strataStep = smoothstep(0.40, 0.58, strata);
  float facetStep = smoothstep(0.36, 0.62, brush);
  vec3 cliffStone = mix(colBasaltDeep, colSlateCerulean * 1.10, facetStep);
  cliffStone = mix(cliffStone, colStrataOchre, strataStep * smoothstep(0.02, 0.52, N.y) * 0.38);

  float mossNoise = fbm2DPainterly(localPos.xz * 0.14 + vec2(4.2, 9.7));
  float mossUp = smoothstep(0.26, 0.58, N.y + (mossNoise - 0.46) * 0.38);
  vec3 mossPatch = mix(colMossDeep, colMeadowOlive, smoothstep(0.26, 0.70, brush));
  mossPatch = mix(mossPatch, colGoldenTip * 0.94, smoothstep(0.58, 0.86, mossNoise * 0.55 + brush * 0.45) * 0.50);
  return mix(cliffStone, mossPatch, mossUp * 0.94);
}

vec3 evalSkyRayAlbedo(vec3 localPos, vec3 N, float matZone, vec2 uvCoord, float bioMask) {
  vec3 colCeruleanSlate = srgbToLinear(vec3(0.1961, 0.2941, 0.4471)); // #324B72
  vec3 colDeepOcean = srgbToLinear(vec3(0.1098, 0.1882, 0.3098));     // #1C304F
  vec3 colVentralPearl = srgbToLinear(vec3(0.7137, 0.7843, 0.8549));  // #B6C8DA
  vec3 colTurquoiseEdge = srgbToLinear(vec3(0.2392, 0.5765, 0.6078)); // #3D939B

  float pattern = triplanarFbm(localPos * 0.14, N);
  float dorsalWeight = smoothstep(-0.25, 0.35, N.y);
  vec3 dorsalCol = mix(colDeepOcean, colCeruleanSlate, smoothstep(0.25, 0.78, pattern));
  vec3 ventralCol = mix(colVentralPearl * 0.84, colVentralPearl, smoothstep(0.25, 0.75, pattern));
  vec3 baseCol = mix(ventralCol, dorsalCol, dorsalWeight);

  // Subtle organic dappled spots across upper wings
  float spotNoise = noise3D(localPos * 0.24 + vec3(2.1, 0.0, 5.4));
  float spotMask = smoothstep(0.64, 0.82, spotNoise) * dorsalWeight * (1.0 - smoothstep(0.55, 0.95, uvCoord.x));
  baseCol = mix(baseCol, colTurquoiseEdge * 0.92, spotMask * 0.42);

  vec3 membraneCol = mix(baseCol, colTurquoiseEdge, 0.52);
  vec3 res = mix(baseCol, membraneCol, smoothstep(1.2, 2.2, matZone));
  res = mix(res, colTurquoiseEdge * 1.04, bioMask * 0.18);
  return res;
}

vec3 evalStriderAlbedo(vec3 localPos, vec3 N, float matZone) {
  vec3 colPaleStone = srgbToLinear(vec3(0.5098, 0.5216, 0.5412));  // #82858A
  vec3 colLichenBark = srgbToLinear(vec3(0.4196, 0.3882, 0.3373)); // #6B6356
  vec3 colMossDeep = srgbToLinear(vec3(0.2235, 0.3294, 0.1961));   // #395432
  vec3 colPlumeSage = srgbToLinear(vec3(0.4392, 0.5412, 0.4667));  // #708A77

  float grain = fbm2D(vec2((localPos.x + localPos.z) * 0.32, localPos.y * 0.18));
  float lichen = triplanarFbm(localPos * 0.26, N);
  vec3 hideCol = mix(colLichenBark, colPaleStone, smoothstep(0.28, 0.74, grain * 0.65 + lichen * 0.35));

  // Mossy lower joints and upward-facing back saddle
  float mossMask = smoothstep(0.42, 0.80, N.y + (lichen - 0.5) * 0.35);
  vec3 res = mix(hideCol, colMossDeep * 1.08, mossMask * 0.48);
  if (matZone > 0.75 && matZone < 1.5) {
    res = mix(colMossDeep, colPlumeSage, 0.55);
  } else if (matZone >= 1.5) {
    res = mix(colPlumeSage, colPaleStone, 0.40);
  }
  return res;
}

vec3 evalLeviathanAlbedo(vec3 localPos, vec3 N, float matZone, float bioMask) {
  vec3 colAbyssTeal = srgbToLinear(vec3(0.0392, 0.1765, 0.2196));   // #0A2D38 WATER_DEEP_TEAL
  vec3 colIndigoSlate = srgbToLinear(vec3(0.2000, 0.2706, 0.4588)); // #334575
  vec3 colRiverSlate = srgbToLinear(vec3(0.3059, 0.3333, 0.3686));  // #4E555E
  vec3 colBellyMist = srgbToLinear(vec3(0.4902, 0.5804, 0.6392));   // #7D94A3
  vec3 colFinTeal = srgbToLinear(vec3(0.1412, 0.4196, 0.4392));     // #246B70

  float swirl = triplanarFbm(localPos * 0.22, N);
  float topMask = smoothstep(-0.30, 0.40, N.y);
  vec3 dorsalCol = mix(colAbyssTeal, colIndigoSlate, smoothstep(0.25, 0.78, swirl));
  dorsalCol = mix(dorsalCol, colRiverSlate, smoothstep(0.55, 0.88, swirl) * 0.38);
  vec3 ventralCol = mix(colRiverSlate, colBellyMist, 0.55);

  vec3 res = mix(ventralCol, dorsalCol, topMask);
  if (matZone > 0.75 && matZone < 1.5) {
    res = mix(colIndigoSlate, colFinTeal, 0.60);
  } else if (matZone >= 1.5 && matZone < 2.5) {
    res = mix(colAbyssTeal, colFinTeal, 0.72);
  } else if (matZone >= 2.5) {
    res = mix(colFinTeal, colBellyMist, 0.45);
  }
  res = mix(res, colFinTeal * 1.10, bioMask * 0.12);
  return res;
}

void main() {
  if (uFadeAlpha <= 0.005) {
    discard;
  }

  float nLen = length(vNormal);
  vec3 N_raw = nLen > 1e-4 ? vNormal / nLen : vec3(0.0, 1.0, 0.0);
  vec3 N = gl_FrontFacing ? N_raw : -N_raw;

  vec3 viewVec = cameraPosition - vWorldPos;
  float camDist = length(viewVec);
  vec3 V = camDist > 1e-4 ? viewVec / camDist : vec3(0.0, 1.0, 0.0);

  float lnLen = length(vLocalNormal);
  vec3 localN_raw = lnLen > 1e-4 ? vLocalNormal / lnLen : N_raw;
  vec3 localN = gl_FrontFacing ? localN_raw : -localN_raw;

  float matZone = vColossalData.x;
  float rawBioMask = saturate(vColossalData.y);
  float aoFloor = uSpecies < 0.5 ? 0.16 : 0.36;
  float ao = clamp(vColossalData.z, aoFloor, 1.0);
  float waveCoord = saturate(vColossalData.w);

  float skyRayBio = uSpecies > 0.5 && uSpecies < 1.5
    ? evalSkyRayWingBio(vUv, localN, rawBioMask)
    : rawBioMask;

  vec3 albedo = vec3(0.5);
  if (uSpecies < 0.5) {
    albedo = evalTurtleAlbedo(vLocalPos, localN, matZone, waveCoord, vUv, ao);
  } else if (uSpecies < 1.5) {
    albedo = evalSkyRayAlbedo(vLocalPos, localN, matZone, vUv, skyRayBio);
  } else if (uSpecies < 2.5) {
    albedo = evalStriderAlbedo(vLocalPos, localN, matZone);
  } else {
    albedo = evalLeviathanAlbedo(vLocalPos, localN, matZone, rawBioMask);
  }

  // Painterly brushstroke relief anchored in rest object-local coordinates
  float microA = noise2D(vLocalPos.xz * 0.55 + vec2(vLocalPos.y * 0.35));
  float microB = noise2D(vLocalPos.zy * 0.55 + vec2(7.3, 11.7));
  float reliefScale = uSpecies < 0.5 ? 0.16 : 0.08;
  vec3 perturbedN = N + vec3(microA - 0.5, 0.0, microB - 0.5) * reliefScale;
  float pLen = length(perturbedN);
  N = pLen > 1e-4 ? perturbedN / pLen : N;

  // Kappa warm-sun / cool-violet-shadow gouache lighting
  vec3 colKappaViolet = srgbToLinear(vec3(0.1608, 0.1765, 0.3608));   // #292D5C
  vec3 colKappaIndigo = srgbToLinear(vec3(0.1843, 0.2784, 0.4980));   // #2F477F
  vec3 colKappaTwilight = srgbToLinear(vec3(0.3569, 0.3294, 0.5569)); // #5B548E
  vec3 colMoonSilver = srgbToLinear(vec3(0.7843, 0.8627, 0.9490));    // #C8DCF2

  float sunVis = smoothstep(-0.08, 0.02, uSunDir.y);
  float nightFactor = 1.0 - sunVis;
  float lowSun = 1.0 - smoothstep(0.05, 0.45, uSunDir.y);

  float ndl = dot(N, uSunDir);
  float rawSunWrap = saturate((ndl + 0.34) / 1.34);
  float gouacheSun = mix(
    smoothstep(0.18, 0.44, rawSunWrap) * 0.50 + smoothstep(0.48, 0.78, rawSunWrap) * 0.50,
    rawSunWrap,
    0.38
  );

  float isCarapaceFoliage = step(uSpecies, 0.5) * smoothstep(0.90, 1.05, matZone) * (1.0 - smoothstep(1.55, 1.75, matZone));
  float sunLuma = max(luma(uSunColor), 1e-4);
  vec3 sunGoldenFlora = vec3(sunLuma) * vec3(1.02, 1.14, 0.56);
  vec3 balancedSun = mix(uSunColor, sunGoldenFlora, lowSun * 0.38 * isCarapaceFoliage);
  vec3 directSun = balancedSun * min(uSunIntensity, 2.40) * gouacheSun * sunVis * 0.82;

  // Backlit subsurface scattering & crisp Kappa painterly silhouette rim light
  float isMembrane = smoothstep(1.35, 1.85, matZone) * (1.0 - smoothstep(2.35, 2.85, matZone));
  float sssWeight = isMembrane * 0.44 + isCarapaceFoliage * 0.34;
  float backScatter = safePow(saturate(dot(-V, uSunDir)), 2.5);
  float grazing = 1.0 - saturate(dot(N, V));
  float fresnelRim = safePow(grazing, 2.6) * 0.40;
  vec3 sssGlow = balancedSun * min(uSunIntensity, 2.05) * (backScatter + fresnelRim * gouacheSun) * sunVis * sssWeight;

  // Subtle Kappa illustration rim highlight separating monumental silhouettes against mist
  float kappaRimMask = smoothstep(0.56, 0.90, grazing) * (0.35 + 0.65 * gouacheSun) * sunVis;
  vec3 kappaRimColor = mix(uAmbientSkyColor * 1.15, balancedSun * 0.85, gouacheSun) * kappaRimMask * 0.24;

  // Nocturnal moonlight key & rim so silhouettes remain readable at night
  float moonWrap = saturate((dot(N, uMoonDir) + 0.22) / 1.22);
  float moonVis = smoothstep(-0.05, 0.25, uMoonDir.y) * (1.0 - sunVis * 0.85);
  float moonRim = safePow(grazing, 3.0) * 0.24;
  vec3 directMoon = colMoonSilver * (moonWrap * 0.22 + moonRim) * moonVis;

  // Clean cool cerulean/indigo/violet shadow floor (never muddy grey-brown)
  float shadowSide = 1.0 - gouacheSun * sunVis;
  vec3 coolShadowBase = mix(uShadowTintColor, colKappaIndigo, 0.52 * sunVis);
  coolShadowBase = mix(coolShadowBase, colKappaViolet, 0.36);
  coolShadowBase = mix(coolShadowBase, colKappaTwilight, smoothstep(20.0, 180.0, vWorldPos.y) * 0.44);

  vec3 shadowAlbedo = mix(albedo, albedo * vec3(0.76, 0.94, 1.38), shadowSide * 0.48 * (1.0 - nightFactor));
  vec3 skyFill = uAmbientSkyColor * (0.64 + 0.36 * N.y) * mix(0.56, 0.72, sunVis);
  vec3 shadowFill = coolShadowBase * mix(0.84, 1.08, sunVis) + uAmbientSkyColor * (0.18 * sunVis);
  vec3 ambientLight = mix(skyFill, shadowFill, shadowSide * 0.68);
  ambientLight += uAmbientSkyColor * (0.14 * lowSun * sunVis) + coolShadowBase * (0.22 * nightFactor);

  // Subtle wet specular sheen on DeepLeviathan near/above water
  vec3 wetSpec = vec3(0.0);
  if (uSpecies > 2.5) {
    float wetMask = smoothstep(-1.2, 2.5, vWorldPos.y - uWaterLevel);
    vec3 halfSunRaw = uSunDir + V;
    float halfLen = length(halfSunRaw);
    vec3 halfSun = halfLen > 1e-4 ? halfSunRaw / halfLen : vec3(0.0, 1.0, 0.0);
    float spec = safePow(saturate(dot(N, halfSun)), 44.0) * 0.42 * wetMask * sunVis;
    wetSpec = uSunColor * min(uSunIntensity, 2.0) * spec;
  }

  vec3 litColor = shadowAlbedo * (directSun * mix(0.76, 1.0, ao) + directMoon * ao + ambientLight * ao)
    + albedo * sssGlow * ao
    + kappaRimColor * ao
    + wetSpec;

  // Strict daytime luma guard <= 0.94 BEFORE adding nocturnal uBioluminescence
  float peakDayLuma = luma(litColor);
  if (peakDayLuma > 0.94) {
    litColor *= 0.94 / peakDayLuma;
  }

  // Nocturnal per-fragment uBioluminescence (#49E6D4 cyan / #F2A649 amber HDR markings)
  float bioAct = smoothstep(0.16, 0.85, uBioluminescence);
  if (bioAct > 0.001) {
    vec3 colBioCyan = srgbToLinear(vec3(0.2863, 0.9020, 0.8314));   // #49E6D4
    vec3 colBioTurq = srgbToLinear(vec3(0.1804, 0.7216, 0.6745));   // #2EB8AC
    vec3 colBioAmber = srgbToLinear(vec3(0.9490, 0.6510, 0.2863));  // #F2A649

    float effectiveBio = rawBioMask;
    float amberShift = 0.0;

    if (uSpecies < 0.5) {
      // IslandTurtle: fine delicate mossy/lichen bioluminescent speckles, wildflower glow + warm amber eyes
      float lichenMacro = triplanarFbm(vLocalPos * 0.24, N);
      float lichenPatch = smoothstep(0.52, 0.80, lichenMacro);
      float lichenFleck = smoothstep(0.68, 0.88, noise3D(vLocalPos * 1.55));
      float treeFleck = step(0.75, matZone) * step(matZone, 1.65)
        * smoothstep(0.60, 0.88, noise3D(vLocalPos * 1.25));
      float carapaceBio = rawBioMask * (lichenPatch * 0.14 + lichenFleck * 0.36) + treeFleck * 0.26;
      effectiveBio = mix(carapaceBio, rawBioMask, step(2.5, matZone));
      amberShift = max(step(2.5, matZone), step(1.36, matZone) * step(matZone, 1.65) * 0.75);
    } else if (uSpecies < 1.5) {
      effectiveBio = skyRayBio;
    } else if (uSpecies < 2.5) {
      float longFleck = smoothstep(0.64, 0.85, noise3D(vec3(vLocalPos.x * 1.6, vLocalPos.y * 0.26, vLocalPos.z * 1.2)));
      float fineStreak = 1.0 - smoothstep(0.04, 0.16, abs(fbm2DPainterly(vec2(vLocalPos.y * 0.22, vLocalPos.x * 1.3)) - 0.5));
      float dorsalFacing = smoothstep(-0.15, 0.55, N.y + abs(N.z) * 0.25);
      float neckFlecks = rawBioMask * (longFleck * 0.48 + fineStreak * 0.28) * dorsalFacing;
      float plumeAndEye = rawBioMask * smoothstep(1.5, 2.5, matZone);
      effectiveBio = max(neckFlecks, plumeAndEye);
    } else {
      if (matZone < 0.75) {
        float latBand = 1.0 - smoothstep(0.08, 0.48, abs(N.y));
        float latDots = smoothstep(0.67, 0.84, noise3D(vec3(vLocalPos.x * 0.62, vLocalPos.y * 0.95, vLocalPos.z * 0.44))) * latBand;
        float ribbonNoise = fbm2DPainterly(vec2(vLocalPos.z * 0.15, vLocalPos.y * 0.62));
        float latRibbon = (1.0 - smoothstep(0.03, 0.12, abs(ribbonNoise - 0.5))) * latBand * 0.52;
        float sensoryDots = smoothstep(0.75, 0.90, noise3D(vLocalPos * 0.90 + vec3(3.1, 1.4, 7.2))) * latBand;
        effectiveBio = rawBioMask * max(max(latDots * 0.72, latRibbon), sensoryDots * 0.82);
        amberShift = smoothstep(0.25, 0.75, sensoryDots);
      } else if (matZone < 2.5) {
        float crestRim = smoothstep(0.86, 0.99, rawBioMask) * 0.72;
        float finVeins = (1.0 - smoothstep(0.025, 0.11, abs(fbm2DPainterly(vLocalPos.zy * 0.36) - 0.5))) * rawBioMask * 0.14;
        effectiveBio = max(crestRim, finVeins);
      } else {
        effectiveBio = rawBioMask;
      }
    }

    float bioPulse = 0.82 + 0.18 * sin(uTime * 0.72 + vLocalPos.z * 0.11 + vLocalPos.x * 0.08);
    vec3 cyanMix = mix(colBioTurq, colBioCyan, saturate(0.35 + 0.65 * effectiveBio));
    vec3 bioTint = mix(cyanMix, colBioAmber, saturate(uGlowHueMix * 0.65 + amberShift));
    float hdrBoost = mix(0.90, 1.55, effectiveBio) * mix(0.78, 1.05, saturate(dot(N, vec3(0.0, 1.0, 0.0)) * 0.5 + 0.5));
    litColor += bioTint * effectiveBio * bioAct * bioPulse * hdrBoost;
  }

  vec3 fogged = applyAtmosphericFog(litColor, vWorldPos, cameraPosition);

  if (uMistVeil > 0.001) {
    vec3 ray = vWorldPos - cameraPosition;
    float rLen = length(ray);
    vec3 rayDir = rLen > 1e-4 ? ray / rLen : vec3(0.0, 0.1, -1.0);
    vec3 veilColor = computeFogScatterColor(rayDir);
    fogged = mix(fogged, veilColor, saturate(uMistVeil));
  }

  gl_FragColor = vec4(max(fogged, vec3(0.0)), saturate(uFadeAlpha));
}
