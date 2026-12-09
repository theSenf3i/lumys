#include "./common.glsl"
#include "./fog.glsl"

uniform float uSpecies;
uniform float uAnimPhase;
uniform float uFadeAlpha;
uniform float uMistVeil;
uniform float uGlowHueMix;
uniform vec4 uEyeState;
uniform vec4 uShaderMaskA;
uniform vec4 uShaderMaskB;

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

float triplanarBrush(vec3 p, vec3 n) {
  vec3 w = abs(n);
  w = w * w;
  float wSum = max(w.x + w.y + w.z, 1e-4);
  w /= wSum;
  float res = 0.0;
  if (w.z > 0.03) res += kappaBrushPatch(p.xy) * w.z;
  if (w.x > 0.03) res += kappaBrushPatch(p.yz) * w.x;
  if (w.y > 0.03) res += kappaBrushPatch(p.xz) * w.y;
  return res;
}

float evalSkyRayWingBio(vec2 uvCoord, vec3 N, float vertexBio, float matZone) {
  float res = vertexBio;
  if (matZone >= 2.10 || vertexBio > 0.72) {
    return vertexBio;
  }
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
    float ventralVeins = max(ridgeA, ridgeB) * spanEnv * chordEnv * ventralMask * 0.86;
    float edgeRim = smoothstep(0.80, 0.98, chord) * smoothstep(0.18, 0.92, s) * 0.52;
    res = clamp(max(ventralVeins, edgeRim * mix(0.28, 0.68, ventralMask)), 0.0, 1.0);
  }
  return res;
}

vec3 evalTurtleAlbedo(vec3 localPos, vec3 N, float matZone, float waveCoord, vec2 uvCoord, float vertAO) {
  vec3 colCobaltSlate = srgbToLinear(vec3(0.1451, 0.2667, 0.4392));    // #254470 cool Kappa cliff slate
  vec3 colIndigoDeep = srgbToLinear(vec3(0.1137, 0.1725, 0.3294));     // #1D2C54 deep indigo rock shadow
  vec3 colSandstoneOchre = srgbToLinear(vec3(0.7882, 0.5098, 0.3216)); // #C98252 warm sunlit sandstone ledge
  vec3 colShadowTeal = srgbToLinear(vec3(0.0471, 0.2118, 0.2196));     // #0C3638 deep cool teal-emerald
  vec3 colEmerald = srgbToLinear(vec3(0.1804, 0.5608, 0.2431));        // #2E8F3E vibrant emerald moss
  vec3 colChartreuse = srgbToLinear(vec3(0.7098, 0.9020, 0.2392));     // #B5E63D electric sunlit chartreuse
  vec3 colScuteCrease = srgbToLinear(vec3(0.0510, 0.1333, 0.1608));    // #0D2229 crisp dark dermal groove
  vec3 colScuteSlate = srgbToLinear(vec3(0.1647, 0.3490, 0.3882));     // #2A5963 rich teal-slate scute
  vec3 colScuteMoss = srgbToLinear(vec3(0.2431, 0.5804, 0.2863));      // #3E9449 vivid mossy dorsal plate
  vec3 colScuteHighlight = srgbToLinear(vec3(0.6471, 0.8549, 0.2941)); // #A5DA4B sunlit gouache plate highlight
  vec3 colThroatSlate = srgbToLinear(vec3(0.0745, 0.1490, 0.2588));    // #132642 shaded ventral hide
  vec3 colBeakKeratin = srgbToLinear(vec3(0.2980, 0.4078, 0.3294));    // #4C6854 chelonian horn beak
  vec3 colBeakRidge = srgbToLinear(vec3(0.5804, 0.6471, 0.3843));      // #94A562 sunlit keratin ridge
  vec3 colBarkUmber = srgbToLinear(vec3(0.3490, 0.2431, 0.1882));      // #593E30 gnarled carapace bark
  vec3 colBarkRidge = srgbToLinear(vec3(0.5490, 0.3922, 0.2824));      // #8C6448 weathered bark ridge
  vec3 colFlowerCobalt = srgbToLinear(vec3(0.1373, 0.2824, 0.9412));   // #2348F0 electric Kappa cobalt-ultramarine
  vec3 colFlowerCoral = srgbToLinear(vec3(0.9804, 0.5686, 0.4863));    // #FA917C vivid coral-peach blossom
  vec3 colFlowerOrchid = srgbToLinear(vec3(0.9098, 0.2706, 0.7843));   // #E845C8 vivid orchid-magenta
  vec3 colFlowerGold = srgbToLinear(vec3(1.0000, 0.8784, 0.4000));     // #FFE066 buttercup-yellow

  float strata = kappaBrushPatch(vec2((localPos.x + localPos.z) * 0.08, localPos.y * 0.26));
  float brush = triplanarBrush(localPos * 0.15, N);
  float fineGrain = fbm2DPainterly(vec2(localPos.x * 0.36 + localPos.z * 0.22, localPos.y * 0.44));

  if (matZone >= 2.5) {
    float irisRing = smoothstep(0.45, 0.90, abs(N.x));
    vec3 colAmberIris = srgbToLinear(vec3(0.98, 0.72, 0.22));
    vec3 colDeepPupil = srgbToLinear(vec3(0.08, 0.08, 0.12));
    return mix(colAmberIris, colDeepPupil, irisRing * 0.72);
  }

  if (matZone > 1.18 && matZone < 1.65) {
    // Vivid wildflower spires on carapace (turtle_t400s / turtle_t428s / extra_t382s)
    vec3 petalCol = colFlowerCobalt;
    if (matZone > 1.43) {
      petalCol = mix(colFlowerGold, srgbToLinear(vec3(1.0, 0.95, 0.62)), smoothstep(0.38, 0.78, brush));
    } else if (matZone > 1.365) {
      petalCol = mix(colFlowerOrchid, srgbToLinear(vec3(0.98, 0.56, 0.78)), smoothstep(0.35, 0.70, brush));
    } else if (matZone > 1.305) {
      petalCol = mix(colFlowerCoral, srgbToLinear(vec3(1.0, 0.78, 0.66)), smoothstep(0.32, 0.74, brush));
    } else {
      petalCol = mix(colFlowerCobalt, srgbToLinear(vec3(0.28, 0.52, 1.0)), smoothstep(0.32, 0.74, brush));
    }
    return mix(colEmerald, petalCol, smoothstep(0.08, 0.44, waveCoord));
  }

  if (matZone > 0.75 && matZone <= 1.18) {
    if (matZone < 0.90) {
      // Shaded hanging mossy rim draperies & mossy beard tufts with subtle epiphyte accents
      vec3 deepDrape = mix(colScuteCrease * 0.92, colShadowTeal * 1.28, smoothstep(0.20, 0.74, brush));
      vec3 leafVeil = mix(colShadowTeal * 1.38, colEmerald * 0.92, smoothstep(0.38, 0.80, strata));
      vec3 epiphyteWarm = mix(leafVeil, colSandstoneOchre * 0.78, smoothstep(0.68, 0.90, brush * 0.6 + strata * 0.4) * 0.28);
      return mix(deepDrape, epiphyteWarm, saturate(waveCoord * 0.52 + brush * 0.38));
    }
    // Vivid chartreuse & emerald island canopy crowns, moss cushions, ferns & sword-grass
    vec3 shadowCrown = mix(colScuteCrease, colShadowTeal * 1.32, 0.82);
    vec3 midCrown = mix(colShadowTeal * 1.28, colEmerald, smoothstep(0.16, 0.68, brush));
    vec3 litCrown = mix(colEmerald, colChartreuse, 0.60 + 0.38 * waveCoord);
    float tuft = saturate(waveCoord * 0.68 + brush * 0.42);
    return mix(shadowCrown, mix(midCrown, litCrown, smoothstep(0.26, 0.78, tuft)), smoothstep(0.05, 0.54, tuft));
  }

  if (matZone > 0.45 && matZone <= 0.75) {
    float barkGrain = kappaBrushPatch(vec2((localPos.x - localPos.z) * 0.85, localPos.y * 0.38));
    vec3 bark = mix(colBarkUmber, colBarkRidge, smoothstep(0.30, 0.72, barkGrain));
    float mossCreep = smoothstep(0.22, 0.66, N.y + (brush - 0.5) * 0.42);
    return mix(bark, colEmerald * 0.82, mossCreep * 0.70);
  }

  if (matZone > 0.34 && matZone <= 0.45) {
    // Fibrous keratin growth striations & weathered horn ridges on beak & claws
    float growthRing = 0.5 + 0.5 * sin(localPos.z * 2.4 + localPos.y * 1.6 + fineGrain * 3.0);
    vec3 keratin = mix(colBeakKeratin, colBeakRidge, smoothstep(0.28, 0.74, brush * 0.55 + strata * 0.25 + growthRing * 0.20));
    keratin = mix(keratin, colSandstoneOchre * 0.78, smoothstep(0.58, 0.88, growthRing) * 0.24);
    keratin = mix(keratin, colScuteMoss * 0.92, smoothstep(0.35, 0.78, N.y) * 0.36);
    float mouthSeamMask = 1.0 - smoothstep(0.18, 0.42, vertAO);
    return mix(keratin, colScuteCrease * 0.50, mouthSeamMask * 0.90);
  }

  if (matZone > 0.31 && matZone <= 0.345) {
    float dorsalMask = smoothstep(-0.24, 0.38, N.y + (brush - 0.5) * 0.18);
    float plaque = smoothstep(0.24, 0.74, brush * 0.55 + strata * 0.30 + fineGrain * 0.15);
    vec3 cranialFace = mix(colScuteSlate, colScuteMoss, plaque);
    cranialFace = mix(cranialFace, colScuteHighlight, smoothstep(0.54, 0.84, brush) * dorsalMask * 0.52);
    cranialFace = mix(cranialFace, colSandstoneOchre * 0.86, smoothstep(0.64, 0.90, fineGrain) * 0.18);
    float grooveAO = smoothstep(0.18, 0.62, vertAO);
    vec3 armoredSkull = mix(colScuteCrease * 0.80, cranialFace, 0.22 + 0.78 * grooveAO);
    vec3 jawUnderside = mix(colThroatSlate, colScuteSlate * 0.78, smoothstep(0.28, 0.72, brush) * 0.44);
    return mix(jawUnderside, armoredSkull, dorsalMask);
  }

  if (matZone > 0.26 && matZone <= 0.31) {
    // Elongated Nohu neck armor with bold gouache mottling (turtle_t400s / turtle_t428s)
    float rowCoord = (localPos.z + 3.0) * (15.0 / 71.0) + (brush - 0.5) * 0.16;
    float rowIdx = floor(rowCoord);
    float rowFrac = abs(fract(rowCoord) - 0.5) * 2.0;
    float colStagger = mod(rowIdx, 2.0) * 0.5;
    float colFrac = abs(fract(uvCoord.x * 7.0 + 0.5 + colStagger + (strata - 0.5) * 0.14) - 0.5) * 2.0;
    float tileInterior = (1.0 - smoothstep(0.66, 0.92, rowFrac)) * (1.0 - smoothstep(0.64, 0.90, colFrac));

    float dorsalMask = smoothstep(-0.22, 0.36, N.y + (brush - 0.5) * 0.20);
    float mossTile = smoothstep(0.26, 0.70, brush * 0.62 + strata * 0.38);
    vec3 plateFace = mix(colScuteSlate, colScuteMoss, mossTile);
    plateFace = mix(plateFace, colScuteHighlight, smoothstep(0.54, 0.82, strata) * dorsalMask * 0.58);
    vec3 armoredHide = mix(colScuteCrease, plateFace, 0.16 + 0.84 * tileInterior);
    vec3 throatHide = mix(colThroatSlate, colScuteSlate * 0.78, smoothstep(0.30, 0.75, brush) * 0.42);
    return mix(throatHide, armoredHide, dorsalMask);
  }

  if (matZone > 0.15 && matZone <= 0.26) {
    // Bold gouache-dappled limbs & tail with overlapping tortoise scale plates & mossy weathering
    float lRowCoord = localPos.y * 0.48 + (brush - 0.5) * 0.20;
    float lRowIdx = floor(lRowCoord);
    float lRowFrac = abs(fract(lRowCoord) - 0.5) * 2.0;
    float lColFrac = abs(fract(uvCoord.x * 6.0 + mod(lRowIdx, 2.0) * 0.5 + (strata - 0.5) * 0.18) - 0.5) * 2.0;
    float limbTile = (1.0 - smoothstep(0.60, 0.88, lRowFrac)) * (1.0 - smoothstep(0.58, 0.86, lColFrac));
    float plateEdgeLight = smoothstep(0.42, 0.74, lRowFrac) * limbTile * 0.24;
    float outerMask = smoothstep(-0.35, 0.35, N.y + 0.35);
    vec3 limbPlate = mix(colScuteSlate, colScuteMoss, smoothstep(0.24, 0.68, brush));
    limbPlate = mix(limbPlate, colChartreuse * 0.88, smoothstep(0.50, 0.82, strata * 0.55 + brush * 0.45) * 0.58);
    limbPlate = mix(limbPlate, colBeakRidge * 0.85, plateEdgeLight);
    float shoulderMoss = smoothstep(0.16, 0.58, N.y + (brush - 0.45) * 0.36);
    limbPlate = mix(limbPlate, colEmerald * 1.05, shoulderMoss * 0.55);
    vec3 platedLimb = mix(colScuteCrease * 0.82, limbPlate, 0.16 + 0.84 * limbTile);
    float recessAO = smoothstep(0.24, 0.70, vertAO);
    platedLimb = mix(colScuteCrease * 0.85, platedLimb, 0.32 + 0.68 * recessAO);
    return mix(colThroatSlate, platedLimb, outerMask);
  }

  // Terraced island carapace scutes + stone patina + lush velvety emerald-chartreuse mossy upper plateaus
  float strataStep = smoothstep(0.38, 0.56, strata);
  float facetStep = smoothstep(0.34, 0.60, brush);
  vec3 cliffStone = mix(colIndigoDeep, colCobaltSlate * 1.15, facetStep);
  cliffStone = mix(cliffStone, colSandstoneOchre, strataStep * smoothstep(0.02, 0.52, N.y) * 0.40);

  // Subtle polygonal scute crease accents across rocky slope & marginal shell
  float scuteGridX = abs(fract(localPos.x * 0.068 + (fineGrain - 0.5) * 0.22) - 0.5) * 2.0;
  float scuteGridZ = abs(fract(localPos.z * 0.056 + (strata - 0.5) * 0.22) - 0.5) * 2.0;
  float scuteSeam = max(smoothstep(0.84, 0.97, scuteGridX), smoothstep(0.84, 0.97, scuteGridZ));
  cliffStone = mix(cliffStone, colScuteCrease * 0.86, scuteSeam * 0.48);

  float mossNoise = kappaBrushPatch(localPos.xz * 0.085 + vec2(4.2, 9.7));
  float mossUp = smoothstep(0.06, 0.40, N.y + (mossNoise - 0.34) * 0.44);
  vec3 mossPatch = mix(colShadowTeal * 1.38, colEmerald * 1.06, smoothstep(0.18, 0.62, brush));
  mossPatch = mix(mossPatch, colChartreuse * 0.98, smoothstep(0.46, 0.78, mossNoise * 0.55 + brush * 0.45) * 0.64);
  vec3 carapaceCol = mix(cliffStone, mossPatch, mossUp * 0.95);
  return mix(colScuteCrease * 0.78, carapaceCol, 0.35 + 0.65 * smoothstep(0.28, 0.68, vertAO));
}

vec3 evalSkyRayAlbedo(vec3 localPos, vec3 N, float matZone, vec2 uvCoord, float bioMask) {
  if (matZone >= 2.5) {
    vec3 colEyeGlow = srgbToLinear(vec3(0.48, 0.94, 0.92));
    vec3 colEyeCore = srgbToLinear(vec3(0.95, 0.98, 1.0));
    return mix(colEyeGlow, colEyeCore, smoothstep(0.35, 0.85, abs(N.x)));
  }

  vec3 colCeruleanSlate = srgbToLinear(vec3(0.1569, 0.3373, 0.6353)); // #2856A2 vivid Kappa cerulean
  vec3 colDeepOcean = srgbToLinear(vec3(0.0667, 0.1451, 0.3176));     // #112551 deep cobalt-indigo
  vec3 colVentralPearl = srgbToLinear(vec3(0.8157, 0.8824, 0.9608));  // #D0E1F5 luminous pearl
  vec3 colVentralWarm = srgbToLinear(vec3(0.8784, 0.8549, 0.9294));   // #E0DAED soft atmospheric lavender-pearl
  vec3 colTurquoiseEdge = srgbToLinear(vec3(0.1686, 0.7961, 0.7843)); // #2BCBC8 electric turquoise membrane
  vec3 colCrestGold = srgbToLinear(vec3(0.8588, 0.8980, 0.6471));     // #DBE5A5 sunlit dorsal accent

  float pattern = triplanarBrush(localPos * 0.095, N);
  float dorsalWeight = smoothstep(-0.22, 0.34, N.y);
  vec3 dorsalCol = mix(colDeepOcean, colCeruleanSlate, smoothstep(0.22, 0.74, pattern));
  vec3 ventralCol = mix(colVentralWarm * 0.86, colVentralPearl, smoothstep(0.24, 0.76, pattern));
  vec3 baseCol = mix(ventralCol, dorsalCol, dorsalWeight);

  // Broad painterly Kappa turquoise mottling & dorsal chevron highlights
  float spotNoise = kappaBrushPatch(localPos.xz * 0.11 + vec2(2.1, 5.4));
  float spotMask = smoothstep(0.56, 0.80, spotNoise) * dorsalWeight * (1.0 - smoothstep(0.58, 0.96, uvCoord.x));
  baseCol = mix(baseCol, colTurquoiseEdge * 0.98, spotMask * 0.52);

  // Subtle radial cartilage wing ribs shimmering underneath translucent membrane
  if (uvCoord.y <= 1.5 && matZone < 2.10) {
    float wingSpanEnv = smoothstep(0.08, 0.24, uvCoord.x) * (1.0 - smoothstep(0.84, 0.98, uvCoord.x));
    float ribArc = abs(sin((uvCoord.x * 7.2 - uvCoord.y * 1.35) * PI));
    float ribLine = (1.0 - smoothstep(0.03, 0.15, ribArc)) * wingSpanEnv * smoothstep(0.08, 0.36, uvCoord.y);
    vec3 ribTint = mix(colVentralPearl, colTurquoiseEdge * 1.08, dorsalWeight * 0.45);
    baseCol = mix(baseCol, ribTint, ribLine * 0.36);
  }

  // Smooth continuous membrane & trailing ribbon gradient
  float memMix = smoothstep(0.45, 1.92, matZone);
  vec3 membraneCol = mix(colCeruleanSlate * 1.12, colTurquoiseEdge, 0.64 + 0.20 * smoothstep(0.4, 0.95, uvCoord.y));
  membraneCol = mix(membraneCol, colCrestGold, smoothstep(0.76, 0.98, uvCoord.y) * 0.24);
  vec3 res = mix(baseCol, membraneCol, memMix);

  // Dedicated luminous pearl-aqua accent zone (constellation wingtip nodes, gill lumens, barbel tips)
  if (matZone >= 2.10 && matZone < 2.50) {
    vec3 pearlAqua = mix(colTurquoiseEdge * 1.06, colVentralPearl * 1.08, 0.45 + 0.35 * bioMask);
    res = mix(res, pearlAqua, smoothstep(2.08, 2.24, matZone) * 0.84);
  }

  res = mix(res, colTurquoiseEdge * 1.12, bioMask * 0.28);
  return res;
}

vec3 evalStriderAlbedo(vec3 localPos, vec3 N, float matZone, float waveCoord, float vertAO) {
  // Penthos: serene elegiac forest spirit — sculpted pale silver-stone, cool indigo shadows, lush moss & willow veils
  vec3 colIvoryStone = srgbToLinear(vec3(0.6902, 0.6784, 0.6314));    // #B0ADA1 pale weathered alabaster-stone
  vec3 colIndigoSlate = srgbToLinear(vec3(0.1490, 0.2275, 0.3961));   // #263A65 deep Kappa twilight indigo
  vec3 colCarvedCrease = srgbToLinear(vec3(0.0863, 0.1294, 0.2431));  // #16213E sculpted armor recess
  vec3 colMossDeep = srgbToLinear(vec3(0.0745, 0.3176, 0.2588));      // #135142 deep viridian forest moss
  vec3 colMossLit = srgbToLinear(vec3(0.2431, 0.6196, 0.3373));       // #3E9E56 sunlit moss mantle
  vec3 colWillowSage = srgbToLinear(vec3(0.4863, 0.7255, 0.6392));    // #7CB9A3 weeping willow veil
  vec3 colWillowLavender = srgbToLinear(vec3(0.7216, 0.7686, 0.9098));// #B8C4E8 poetic lavender-silver tip

  if (matZone >= 2.5) {
    vec3 colGentleEye = srgbToLinear(vec3(0.68, 0.90, 0.98));
    vec3 colEyeHalo = srgbToLinear(vec3(0.84, 0.80, 0.98));
    return mix(colEyeHalo, colGentleEye, smoothstep(0.25, 0.80, abs(N.x)));
  }

  float brush = triplanarBrush(localPos * 0.14, N);
  float strata = kappaBrushPatch(vec2(localPos.y * 0.16, (localPos.x + localPos.z) * 0.14));

  if (matZone > 2.32 && matZone < 2.48) {
    // Luminous pale silver-lavender/cyan tear-channel markings descending beneath Penthos's eyes
    return mix(colWillowLavender * 1.16, srgbToLinear(vec3(0.76, 0.95, 1.0)), 0.45);
  }

  if (matZone > 1.5 && matZone < 2.5) {
    // Weeping-willow mourning tendrils & ceremonial crown plumes
    vec3 veilBase = mix(colMossDeep * 1.25, colWillowSage, smoothstep(0.18, 0.74, brush));
    vec3 veilTip = mix(colWillowSage, colWillowLavender, 0.55 + 0.35 * smoothstep(0.35, 0.85, strata));
    return mix(veilBase, veilTip, smoothstep(0.08, 0.88, waveCoord));
  }

  if (matZone > 1.25 && matZone <= 1.48) {
    // Softly glowing heart-core moss nestled inside Penthos's rib-cage cavity
    vec3 coreMoss = mix(colMossLit, colWillowSage, smoothstep(0.20, 0.72, strata));
    return mix(coreMoss, colWillowLavender * 1.12, smoothstep(0.25, 0.78, brush));
  }

  if (matZone > 0.75 && matZone <= 1.5) {
    // Mossy ceremonial shoulder mantle, ribbed dorsal carapace & ornamental knee collars
    vec3 plateStone = mix(colIndigoSlate * 1.15, colIvoryStone * 0.94, smoothstep(0.24, 0.74, brush));
    float mossCover = smoothstep(0.08, 0.56, N.y + (strata - 0.42) * 0.45);
    vec3 mossCol = mix(colMossDeep, colMossLit, smoothstep(0.22, 0.76, brush));
    vec3 layered = mix(plateStone, mossCol, mossCover * 0.82);
    return mix(colCarvedCrease, layered, 0.32 + 0.68 * smoothstep(0.22, 0.70, vertAO));
  }

  // Sculpted pale-stone body & stilt legs with indigo shadow transitions
  vec3 hideCol = mix(colIndigoSlate, colIvoryStone, smoothstep(0.26, 0.72, brush * 0.72 + strata * 0.28));
  float dorsalMoss = smoothstep(0.32, 0.72, N.y + (brush - 0.48) * 0.38);
  vec3 res = mix(hideCol, mix(colMossDeep, colMossLit, brush), dorsalMoss * 0.58);
  return mix(colCarvedCrease, res, 0.38 + 0.62 * smoothstep(0.24, 0.68, vertAO));
}

vec3 evalLeviathanAlbedo(vec3 localPos, vec3 N, float matZone, float bioMask, float waveCoord, float vertAO) {
  // Thaumas: awe-inspiring monumental sea spirit matching Kappa overview_t040s painterly palette
  vec3 colAbyssTeal = srgbToLinear(vec3(0.0314, 0.1490, 0.2353));    // #08263C rich abyss teal
  vec3 colCobalt = srgbToLinear(vec3(0.1176, 0.3020, 0.6196));       // #1E4D9E bold Kappa cobalt-blue
  vec3 colCerulean = srgbToLinear(vec3(0.1804, 0.5255, 0.7255));     // #2E86B9 sunlit water-dappled cerulean
  vec3 colWarmSand = srgbToLinear(vec3(0.8902, 0.7490, 0.4902));     // #E3BF7D sunlit painterly gold-cream dab (overview_t040s)
  vec3 colBellyMist = srgbToLinear(vec3(0.5686, 0.7373, 0.8196));    // #91BCD1 luminous underbelly
  vec3 colPlateSlate = srgbToLinear(vec3(0.0627, 0.1961, 0.3137));   // #103250 armored dermal mineral plate
  vec3 colFinAqua = srgbToLinear(vec3(0.1451, 0.7216, 0.7137));      // #25B8B6 electric translucent sail aqua

  if (matZone >= 2.5) {
    vec3 colAmberEye = srgbToLinear(vec3(0.98, 0.78, 0.30));
    vec3 colCyanRim = srgbToLinear(vec3(0.32, 0.94, 0.88));
    return mix(colCyanRim, colAmberEye, smoothstep(0.18, 0.72, abs(N.x) + 0.2));
  }

  float swirl = triplanarBrush(localPos * 0.12, N);
  float dab = kappaBrushPatch(vec2(localPos.z * 0.09, localPos.y * 0.18));
  float topMask = smoothstep(-0.28, 0.38, N.y);

  if (matZone > 0.75 && matZone < 1.5) {
    // Layered mineral dorsal & cranial armor plates
    vec3 plate = mix(colPlateSlate, colCobalt * 1.12, smoothstep(0.24, 0.74, swirl));
    plate = mix(plate, colCerulean, smoothstep(0.50, 0.82, dab) * topMask * 0.52);
    plate = mix(plate, colWarmSand * 0.92, smoothstep(0.68, 0.90, swirl * 0.55 + dab * 0.45) * topMask * 0.32);
    return mix(colAbyssTeal * 0.72, plate, 0.30 + 0.70 * smoothstep(0.22, 0.70, vertAO));
  }

  if (matZone >= 1.5 && matZone < 2.5) {
    // Swept translucent dorsal sails, ribbed wing fins, caudal fluke & sensory barbels
    vec3 sailBase = mix(colAbyssTeal * 1.15, colCobalt, smoothstep(0.18, 0.68, swirl));
    vec3 sailEdge = mix(colFinAqua, colWarmSand * 1.04, smoothstep(0.62, 0.96, waveCoord) * 0.26);
    vec3 sailCol = mix(sailBase, sailEdge, smoothstep(0.08, 0.86, waveCoord * 0.72 + dab * 0.36));
    return mix(sailCol, colFinAqua * 1.18, bioMask * 0.22);
  }

  vec3 dorsalCol = mix(colAbyssTeal, colCobalt, smoothstep(0.20, 0.70, swirl));
  dorsalCol = mix(dorsalCol, colCerulean, smoothstep(0.46, 0.80, dab) * 0.56);
  dorsalCol = mix(dorsalCol, colWarmSand, smoothstep(0.70, 0.90, swirl * 0.5 + dab * 0.5) * smoothstep(0.05, 0.65, N.y) * 0.34);
  vec3 ventralCol = mix(colCobalt * 0.74, colBellyMist, 0.62 + 0.22 * swirl);

  vec3 res = mix(ventralCol, dorsalCol, topMask);
  res = mix(res, colFinAqua * 1.12, bioMask * 0.16);
  return res;
}

vec3 evalExpressiveEye(
  vec2 uvCoord,
  vec3 N,
  vec3 V,
  vec3 sunDir,
  vec3 moonDir,
  float sunVis,
  float species,
  vec4 eyeState,
  out float outIrisEmit,
  out vec3 outSpecGlow
) {
  vec2 p = (uvCoord - 0.5) * 2.0;
  float r = length(p);

  float lidArch = -0.14 * p.x * p.x;
  float openEdgeY = 0.78 - eyeState.w * 0.78 + 0.06 * eyeState.y + lidArch;
  float lidY = mix(openEdgeY, -0.85, clamp(eyeState.x, 0.0, 1.0));
  float upperLidMask = smoothstep(lidY - 0.05, lidY + 0.04, p.y);
  float lowerLidY = -0.78 + (species > 0.5 && species < 1.5 ? 0.22 : 0.10) * p.x * p.x;
  float lowerMask = smoothstep(lowerLidY + 0.05, lowerLidY - 0.04, p.y);
  float lidMask = max(upperLidMask, lowerMask);
  float lidShadow = 1.0 - smoothstep(lidY - 0.30, lidY + 0.02, p.y) * 0.56;
  float lashLine = smoothstep(0.065, 0.015, abs(p.y - lidY));

  float ang = atan(p.y, p.x);
  float fiber = 0.5 + 0.5 * noise2D(vec2(cos(ang) * 4.5 + r * 6.0, sin(ang) * 4.5 + species * 3.1));
  float spoke = 0.5 + 0.5 * sin(ang * 14.0 + fiber * 3.5);

  vec3 colOuterIris;
  vec3 colMidIris;
  vec3 colInnerIris;
  vec3 colPupil;
  vec3 colLimbal;
  vec3 colSclera;
  vec3 colLid;

  if (species < 0.5) {
    colOuterIris = srgbToLinear(vec3(0.9490, 0.7137, 0.2667)); // #F2B644 warm ancient amber
    colMidIris = srgbToLinear(vec3(0.2471, 0.6588, 0.4706));   // #3FA878 serene mossy emerald
    colInnerIris = srgbToLinear(vec3(1.0000, 0.8549, 0.4784)); // #FFDA7A honey-gold ring
    colPupil = srgbToLinear(vec3(0.0706, 0.0824, 0.1098));     // #12151C calm deep pupil
    colLimbal = srgbToLinear(vec3(0.1137, 0.2314, 0.2275));    // #1D3B3A dark slate limbal
    colSclera = srgbToLinear(vec3(0.2824, 0.3490, 0.2980));    // #48594C deep soft olive-slate
    colLid = mix(srgbToLinear(vec3(0.1647, 0.3490, 0.3882)), srgbToLinear(vec3(0.2431, 0.5804, 0.2863)), 0.48);
  } else if (species < 1.5) {
    colOuterIris = srgbToLinear(vec3(0.7451, 0.9216, 1.0000)); // #BEEBFF luminous pearl-sky
    colMidIris = srgbToLinear(vec3(0.2196, 0.8392, 0.8863));   // #38D6E2 serene cerulean-aqua
    colInnerIris = srgbToLinear(vec3(0.9098, 0.9843, 1.0000)); // #E8FBFF pearlescent inner halo
    colPupil = srgbToLinear(vec3(0.0706, 0.1294, 0.2745));     // #122146 twilight sapphire pupil
    colLimbal = srgbToLinear(vec3(0.1020, 0.3059, 0.5412));    // #1A4E8A soft cerulean limbal
    colSclera = srgbToLinear(vec3(0.3686, 0.4980, 0.6588));    // #5E7FA8 soft sky-slate
    colLid = mix(srgbToLinear(vec3(0.1569, 0.3373, 0.6353)), srgbToLinear(vec3(0.8157, 0.8824, 0.9608)), 0.55);
  } else if (species < 2.5) {
    colOuterIris = srgbToLinear(vec3(0.7216, 0.7686, 0.9098));
    colMidIris = srgbToLinear(vec3(0.4549, 0.7255, 0.8471));
    colInnerIris = srgbToLinear(vec3(0.9098, 0.9255, 0.9725));
    colPupil = srgbToLinear(vec3(0.0824, 0.0941, 0.1882));
    colLimbal = srgbToLinear(vec3(0.1490, 0.2275, 0.3961));
    colSclera = srgbToLinear(vec3(0.3608, 0.4157, 0.5490));
    colLid = mix(srgbToLinear(vec3(0.6902, 0.6784, 0.6314)), srgbToLinear(vec3(0.1490, 0.2275, 0.3961)), 0.45);
  } else {
    colOuterIris = srgbToLinear(vec3(0.1451, 0.4902, 0.8627));
    colMidIris = srgbToLinear(vec3(0.2471, 0.9216, 0.8471));
    colInnerIris = srgbToLinear(vec3(1.0000, 0.8431, 0.4471));
    colPupil = srgbToLinear(vec3(0.0314, 0.0941, 0.1490));
    colLimbal = srgbToLinear(vec3(0.0627, 0.1961, 0.3137));
    colSclera = srgbToLinear(vec3(0.2431, 0.3882, 0.4706));
    colLid = srgbToLinear(vec3(0.0627, 0.1961, 0.3137));
  }

  float irisBand = smoothstep(0.30, 0.72, r);
  float collarette = smoothstep(0.32, 0.40, r) * (1.0 - smoothstep(0.42, 0.52, r));
  vec3 irisCol = mix(colInnerIris, colMidIris, smoothstep(0.32, 0.52, r));
  irisCol = mix(irisCol, colOuterIris, smoothstep(0.46, 0.70, r) * (0.45 + 0.55 * fiber));
  irisCol = mix(irisCol, colInnerIris * 1.08, collarette * 0.28);
  irisCol *= 0.84 + 0.28 * mix(fiber, spoke, 0.45) * irisBand;

  float irisMask = (1.0 - smoothstep(0.68, 0.76, r)) * smoothstep(0.28, 0.36, r);
  float pupilMask = 1.0 - smoothstep(0.28, 0.36, r);
  float limbalMask = smoothstep(0.64, 0.72, r) * (1.0 - smoothstep(0.74, 0.82, r));

  vec3 scleraShaded = mix(colSclera * 0.72, colSclera, smoothstep(0.98, 0.62, r));
  vec3 eyeSurface = mix(scleraShaded, irisCol, irisMask);
  eyeSurface = mix(eyeSurface, colLimbal, limbalMask * 0.82);
  eyeSurface = mix(eyeSurface, colPupil, pupilMask);
  eyeSurface *= lidShadow;

  vec3 rawKey = mix(moonDir, sunDir, sunVis);
  float keyLen = length(rawKey);
  vec3 keyDir = keyLen > 1e-4 ? rawKey / keyLen : vec3(0.0, 1.0, 0.0);
  vec3 halfRaw = keyDir + V;
  float halfLen = length(halfRaw);
  vec3 halfVec = halfLen > 1e-4 ? halfRaw / halfLen : vec3(0.0, 1.0, 0.0);
  float corSpec = safePow(saturate(dot(N, halfVec)), 76.0) * (1.0 - lidMask);
  float corFresnel = safePow(1.0 - saturate(dot(N, V)), 3.2) * 0.22 * (1.0 - lidMask);
  float tearSheen = (species > 1.5 && species < 2.5)
    ? (1.0 - lidMask) * smoothstep(-0.18, -0.56, p.y) * (1.0 - smoothstep(0.58, 0.88, abs(p.x))) * 0.24
    : 0.0;
  float catch1 = 1.0 - smoothstep(0.05, 0.14, length(p - vec2(0.18, 0.16)));
  float catch2 = (1.0 - smoothstep(0.03, 0.08, length(p - vec2(-0.18, -0.18)))) * 0.55;
  vec3 catchTint = mix(srgbToLinear(vec3(0.78, 0.88, 1.0)), srgbToLinear(vec3(1.0, 0.96, 0.88)), sunVis);
  outSpecGlow = catchTint * (corSpec * 0.95 + corFresnel + tearSheen + (catch1 + catch2) * 0.72) * (1.0 - lidMask);

  outIrisEmit = (0.24 + 0.20 * eyeState.y + 0.08 * eyeState.z) * (1.0 - lidMask) * irisMask;

  vec3 closedCol = mix(colLid, colLimbal * 0.65, lashLine * 0.75);
  return mix(eyeSurface, closedCol, lidMask);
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
  float aoFloor = uSpecies < 0.5 ? 0.14 : 0.32;
  float ao = clamp(vColossalData.z, aoFloor, 1.0);
  float waveCoord = saturate(vColossalData.w);

  float skyRayBio = uSpecies > 0.5 && uSpecies < 1.5
    ? evalSkyRayWingBio(vUv, localN, rawBioMask, matZone)
    : rawBioMask;

  float eyeIrisEmit = 0.0;
  vec3 eyeSpecGlow = vec3(0.0);
  vec3 albedo = vec3(0.5);
  if (matZone >= 3.15) {
    albedo = evalExpressiveEye(vUv, N, V, uSunDir, uMoonDir, smoothstep(-0.08, 0.03, uSunDir.y), uSpecies, uEyeState, eyeIrisEmit, eyeSpecGlow);
  } else if (uSpecies < 0.5) {
    albedo = evalTurtleAlbedo(vLocalPos, localN, matZone, waveCoord, vUv, ao);
  } else if (uSpecies < 1.5) {
    albedo = evalSkyRayAlbedo(vLocalPos, localN, matZone, vUv, skyRayBio);
  } else if (uSpecies < 2.5) {
    albedo = evalStriderAlbedo(vLocalPos, localN, matZone, waveCoord, ao);
  } else {
    albedo = evalLeviathanAlbedo(vLocalPos, localN, matZone, rawBioMask, waveCoord, ao);
  }

  // Broad painted brushstroke relief + near-field micro-relief (suppressed on glass-smooth cornea)
  float brushPatch = triplanarBrush(vLocalPos * 0.18, localN);
  float nearDetail = smoothstep(280.0, 40.0, camDist);
  float fineRelief = fbm2DPainterly(vLocalPos.xz * 0.52 + vLocalPos.yy * 0.38);
  float reliefHeight = mix(brushPatch, fineRelief, nearDetail * 0.45);
  float reliefScale = (matZone >= 3.15 ? 0.0 : (uSpecies < 0.5 ? 0.14 + 0.05 * nearDetail : 0.08 + 0.04 * nearDetail)) * uShaderMaskA.w;
  vec3 perturbedN = N + vec3(reliefHeight - 0.5, (fineRelief - 0.5) * 0.35, (1.0 - reliefHeight) - 0.5) * reliefScale;
  float pLen = length(perturbedN);
  N = pLen > 1e-4 ? perturbedN / pLen : N;

  float useAlbedo = step(0.5, uShaderMaskA.y);
  float useCel = step(0.5, uShaderMaskA.z);
  float useSSS = saturate(uShaderMaskB.x);
  float useRim = saturate(uShaderMaskB.y);
  float useBio = saturate(uShaderMaskB.z);
  float useFog = step(0.5, uShaderMaskB.w);

  vec3 clayAlbedo = srgbToLinear(vec3(0.54, 0.55, 0.58));
  albedo = mix(clayAlbedo, albedo, useAlbedo);
  eyeIrisEmit *= useAlbedo;
  eyeSpecGlow *= useAlbedo;

  // Deep velvety chiaroscuro shadow palette (#0D2229 / #132642 / #1C1B45)
  vec3 colShadowTeal = srgbToLinear(vec3(0.0510, 0.1333, 0.1608));   // #0D2229
  vec3 colShadowIndigo = srgbToLinear(vec3(0.0745, 0.1490, 0.2588)); // #132642
  vec3 colShadowViolet = srgbToLinear(vec3(0.1098, 0.1059, 0.2706)); // #1C1B45
  vec3 colMoonSilver = srgbToLinear(vec3(0.7843, 0.8627, 0.9490));   // #C8DCF2

  float sunVis = smoothstep(-0.08, 0.03, uSunDir.y);
  float nightFactor = 1.0 - sunVis;
  float lowSun = 1.0 - smoothstep(0.06, 0.46, uSunDir.y);

  float ndl = dot(N, uSunDir);
  float celSun = mix(saturate(ndl * 0.55 + 0.45), kappaCelRamp(ndl + 0.06, brushPatch), useCel);

  float isCarapaceFoliage = step(uSpecies, 0.5) * smoothstep(0.90, 1.05, matZone) * (1.0 - smoothstep(1.55, 1.75, matZone));
  float sunLuma = max(luma(uSunColor), 1e-4);
  vec3 sunGoldenFlora = vec3(sunLuma) * vec3(1.06, 1.18, 0.48);
  vec3 balancedSun = mix(uSunColor, sunGoldenFlora, (0.25 + 0.40 * lowSun) * isCarapaceFoliage);
  vec3 directSun = balancedSun * min(uSunIntensity, 2.75) * celSun * sunVis * 1.02;

  // Backlit subsurface scattering on membranes, willow veils, leviathan sails & carapace foliage
  float isMembrane = smoothstep(1.20, 1.80, matZone) * (1.0 - smoothstep(2.38, 2.85, matZone));
  float isSkyRay = step(0.5, uSpecies) * (1.0 - step(1.5, uSpecies));
  float sssWeight = isMembrane * (0.58 + 0.24 * isSkyRay) + isCarapaceFoliage * 0.46;
  float backScatter = safePow(saturate(dot(-V, uSunDir)), 2.0);
  float grazing = 1.0 - saturate(dot(N, V));
  vec3 sssGlow = balancedSun * min(uSunIntensity, 2.35) * (backScatter + safePow(grazing, 2.2) * (0.48 + 0.25 * isSkyRay) * celSun) * sunVis * sssWeight;

  // SIGNATURE KAPPA THIN LUMINOUS FRESNEL SILHOUETTE RIM-OUTLINE (turtle_t400s / overview_t040s)
  vec3 activeRimDir = mix(uMoonDir, uSunDir, sunVis);
  float thinRim = kappaRimOutline(N, V, activeRimDir, 0.11, 0.045);
  float wideHalo = kappaRimOutline(N, V, activeRimDir, 0.22, 0.12) * 0.30;
  vec3 colLimeRim = srgbToLinear(vec3(0.7686, 0.9804, 0.3451));     // #C4FA58 crisp luminous chartreuse-lime outline
  vec3 colGoldRim = srgbToLinear(vec3(1.0000, 0.8941, 0.4588));     // #FFE475 pale golden outline
  vec3 colAquaRim = srgbToLinear(vec3(0.2863, 0.9608, 0.8745));     // #49F5DF electric aquamarine outline
  vec3 colLavenderRim = srgbToLinear(vec3(0.7686, 0.8235, 0.9882)); // #C4D2FC poetic lavender-silver outline (Penthos)
  vec3 dayRimTint = uSpecies < 0.5
    ? mix(colLimeRim, colGoldRim, lowSun * 0.42)
    : (uSpecies < 1.5
      ? mix(colAquaRim, colGoldRim, 0.26 + lowSun * 0.34)
      : (uSpecies < 2.5
        ? mix(colLavenderRim, colGoldRim, 0.42 + lowSun * 0.30)
        : mix(colAquaRim, colLimeRim, 0.24)));
  vec3 nightRimTint = uSpecies > 1.5 && uSpecies < 2.5
    ? mix(colLavenderRim, colAquaRim, 0.38)
    : mix(colAquaRim, colMoonSilver, 0.36);
  vec3 rimTint = mix(nightRimTint, dayRimTint, sunVis);
  float distRimPop = mix(0.95, 1.35, smoothstep(60.0, 380.0, camDist));
  vec3 kappaOutlineGlow = rimTint * (thinRim * 1.25 + wideHalo) * mix(0.72, 1.08, sunVis) * distRimPop;

  // Nocturnal moonlight key
  float moonCel = kappaCelRamp(dot(N, uMoonDir), brushPatch);
  float moonVis = smoothstep(-0.05, 0.24, uMoonDir.y) * (1.0 - sunVis * 0.86);
  vec3 directMoon = colMoonSilver * moonCel * 0.28 * moonVis;

  // Deep velvety cool indigo/teal chiaroscuro core shadow (separates silhouette crisply from glowing mist!)
  float shadowSide = 1.0 - celSun * sunVis;
  vec3 coolShadowBase = mix(colShadowTeal, colShadowIndigo, 0.54);
  coolShadowBase = mix(coolShadowBase, colShadowViolet, 0.34 + 0.28 * lowSun);
  coolShadowBase = mix(coolShadowBase, uShadowTintColor * 1.32, 0.38);

  vec3 shadowAlbedo = mix(albedo, albedo * vec3(0.58, 0.92, 1.48), shadowSide * 0.56 * (1.0 - nightFactor));
  vec3 skyFill = uAmbientSkyColor * (0.50 + 0.50 * N.y) * mix(0.32, 0.46, sunVis);
  vec3 shadowFill = coolShadowBase * mix(0.74, 1.02, sunVis) + uAmbientSkyColor * (0.08 * sunVis);
  vec3 ambientLight = mix(skyFill, shadowFill, shadowSide * 0.80);
  ambientLight += uAmbientSkyColor * (0.08 * lowSun * sunVis) + coolShadowBase * (0.24 * nightFactor);

  // Subtle wet specular sheen on DeepLeviathan near/above water
  vec3 wetSpec = vec3(0.0);
  if (uSpecies > 2.5) {
    float wetMask = smoothstep(-1.2, 2.5, vWorldPos.y - uWaterLevel);
    vec3 halfSunRaw = uSunDir + V;
    float halfLen = length(halfSunRaw);
    vec3 halfSun = halfLen > 1e-4 ? halfSunRaw / halfLen : vec3(0.0, 1.0, 0.0);
    float spec = safePow(saturate(dot(N, halfSun)), 44.0) * 0.48 * wetMask * sunVis;
    wetSpec = uSunColor * min(uSunIntensity, 2.2) * spec;
  }

  float penthosDayShimmer = (uSpecies > 1.5 && uSpecies < 2.5)
    ? (step(2.32, matZone) * step(matZone, 2.48) + 0.65 * step(1.25, matZone) * step(matZone, 1.48)) * 0.18 * useAlbedo
    : 0.0;

  vec3 litColor = shadowAlbedo * (directSun * mix(0.74, 1.0, ao) + directMoon * ao + ambientLight * ao)
    + albedo * sssGlow * ao * useSSS
    + albedo * (eyeIrisEmit + penthosDayShimmer)
    + eyeSpecGlow
    + wetSpec;

  // Daytime luma guard BEFORE luminous Kappa rim-outline and nocturnal bioluminescence
  float peakDayLuma = luma(litColor);
  if (peakDayLuma > 0.94) {
    litColor *= 0.94 / peakDayLuma;
  }

  // Add signature Kappa crisp silhouette rim-outline
  litColor += kappaOutlineGlow * mix(0.55, 1.0, ao) * useRim;

  // Nocturnal per-fragment uBioluminescence (#49E6D4 cyan / #C2C8FA lavender-silver / #F2A649 amber HDR markings)
  float bioAct = smoothstep(0.16, 0.85, uBioluminescence) * useBio;
  if (bioAct > 0.001) {
    vec3 colBioCyan = srgbToLinear(vec3(0.2863, 0.9020, 0.8314));     // #49E6D4
    vec3 colBioTurq = srgbToLinear(vec3(0.1804, 0.7216, 0.6745));     // #2EB8AC
    vec3 colBioLavender = srgbToLinear(vec3(0.7608, 0.7843, 0.9804)); // #C2C8FA elegiac Penthos silver-lavender
    vec3 colBioAmber = srgbToLinear(vec3(0.9490, 0.6510, 0.2863));    // #F2A649

    float effectiveBio = rawBioMask;
    float amberShift = 0.0;
    float lavenderShift = 0.0;

    if (uSpecies < 0.5) {
      float lichenMacro = triplanarBrush(vLocalPos * 0.22, N);
      float lichenPatch = smoothstep(0.52, 0.80, lichenMacro);
      float lichenFleck = smoothstep(0.66, 0.86, noise3D(vLocalPos * 1.55));
      float treeFleck = step(0.75, matZone) * step(matZone, 1.65)
        * smoothstep(0.58, 0.86, noise3D(vLocalPos * 1.25));
      float carapaceBio = rawBioMask * (lichenPatch * 0.16 + lichenFleck * 0.42) + treeFleck * 0.30;
      float eyeBlinkOpen = matZone >= 3.15 ? (1.0 - uEyeState.x) * (0.75 + 0.25 * uEyeState.y + 0.12 * uEyeState.z) : 1.0;
      effectiveBio = mix(carapaceBio, rawBioMask * eyeBlinkOpen, step(2.5, matZone));
      amberShift = max(step(2.5, matZone), step(1.36, matZone) * step(matZone, 1.65) * 0.75);
    } else if (uSpecies < 1.5) {
      float eyeBlinkOpen = matZone >= 3.15 ? (1.0 - uEyeState.x) * (0.80 + 0.14 * uEyeState.z) : 1.0;
      effectiveBio = skyRayBio * eyeBlinkOpen;
    } else if (uSpecies < 2.5) {
      // Penthos: delicate teardrop pale cyan & lavender-silver veining along neck, crown, tear channels & weeping willow tendrils
      float tearDrop = smoothstep(0.60, 0.84, noise3D(vec3(vLocalPos.x * 1.8, vLocalPos.y * 0.24 - uTime * 0.08, vLocalPos.z * 1.4)));
      float fineStreak = 1.0 - smoothstep(0.03, 0.15, abs(fbm2DPainterly(vec2(vLocalPos.y * 0.22, vLocalPos.x * 1.25)) - 0.5));
      float dorsalFacing = smoothstep(-0.20, 0.55, N.y + abs(N.z) * 0.30);
      float neckFlecks = rawBioMask * (tearDrop * 0.56 + fineStreak * 0.40) * dorsalFacing;
      float willowGlow = rawBioMask * smoothstep(1.45, 2.35, matZone) * (0.45 + 0.55 * waveCoord);
      float tearChannelGlow = rawBioMask * step(2.32, matZone) * step(matZone, 2.48) * 0.92;
      float heartCoreGlow = rawBioMask * step(1.25, matZone) * step(matZone, 1.48) * 0.78;
      float eyeBlinkOpen = matZone >= 3.15 ? (1.0 - uEyeState.x) * (0.78 + 0.22 * uEyeState.y + 0.10 * uEyeState.z) : 1.0;
      float eyeGlow = rawBioMask * step(2.5, matZone) * eyeBlinkOpen;
      effectiveBio = max(max(max(neckFlecks, willowGlow), max(tearChannelGlow, heartCoreGlow)), eyeGlow);
      lavenderShift = smoothstep(0.15, 0.85, waveCoord) * 0.68 + 0.28;
    } else {
      // Thaumas: constellation flank bands, glowing barbel tips, ribbed sail edges & serene sapphire-gold eyes
      if (matZone < 0.75) {
        float latBand = 1.0 - smoothstep(0.06, 0.52, abs(N.y));
        float latDots = smoothstep(0.62, 0.82, noise3D(vec3(vLocalPos.x * 0.58, vLocalPos.y * 0.90, vLocalPos.z * 0.42))) * latBand;
        float ribbonNoise = fbm2DPainterly(vec2(vLocalPos.z * 0.14, vLocalPos.y * 0.58));
        float latRibbon = (1.0 - smoothstep(0.03, 0.13, abs(ribbonNoise - 0.5))) * latBand * 0.62;
        float sensoryDots = smoothstep(0.72, 0.88, noise3D(vLocalPos * 0.85 + vec3(3.1, 1.4, 7.2))) * latBand;
        effectiveBio = rawBioMask * max(max(latDots * 0.80, latRibbon), sensoryDots * 0.88);
        amberShift = smoothstep(0.22, 0.72, sensoryDots) * 0.82;
      } else if (matZone < 2.5) {
        float crestRim = smoothstep(0.72, 0.98, rawBioMask) * 0.84;
        float finVeins = (1.0 - smoothstep(0.025, 0.12, abs(fbm2DPainterly(vLocalPos.zy * 0.32) - 0.5))) * rawBioMask * 0.32;
        effectiveBio = max(crestRim, finVeins);
        amberShift = smoothstep(0.75, 0.98, waveCoord) * 0.36;
      } else {
        float eyeBlinkOpen = matZone >= 3.15 ? (1.0 - uEyeState.x) * (0.80 + 0.24 * uEyeState.y + 0.12 * uEyeState.z) : 1.0;
        effectiveBio = rawBioMask * eyeBlinkOpen;
        amberShift = 0.52 + 0.25 * uEyeState.y;
      }
    }

    float bioPulse = 0.82 + 0.18 * sin(uTime * 0.72 + vLocalPos.z * 0.11 + vLocalPos.x * 0.08);
    vec3 cyanMix = mix(colBioTurq, colBioCyan, saturate(0.35 + 0.65 * effectiveBio));
    cyanMix = mix(cyanMix, colBioLavender, saturate(lavenderShift));
    vec3 bioTint = mix(cyanMix, colBioAmber, saturate(uGlowHueMix * 0.55 + amberShift));
    float hdrBoost = mix(1.05, 1.85, effectiveBio) * mix(0.78, 1.05, saturate(dot(N, vec3(0.0, 1.0, 0.0)) * 0.5 + 0.5));
    litColor += bioTint * effectiveBio * bioAct * bioPulse * hdrBoost;
  }

  vec3 fogged = useFog > 0.5 ? applyAtmosphericFog(litColor, vWorldPos, cameraPosition) : litColor;

  if (uMistVeil > 0.001) {
    vec3 ray = vWorldPos - cameraPosition;
    float rLen = length(ray);
    vec3 rayDir = rLen > 1e-4 ? ray / rLen : vec3(0.0, 0.1, -1.0);
    vec3 veilColor = computeFogScatterColor(rayDir);
    fogged = mix(fogged, veilColor, saturate(uMistVeil));
  }

  gl_FragColor = vec4(max(fogged, vec3(0.0)), saturate(uFadeAlpha));
}
