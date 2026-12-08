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
  vec3 colFlowerOrchid = srgbToLinear(vec3(0.9098, 0.2706, 0.7843));   // #E845C8 vivid orchid-magenta
  vec3 colFlowerGold = srgbToLinear(vec3(1.0000, 0.8784, 0.4000));     // #FFE066 buttercup-yellow

  float strata = kappaBrushPatch(vec2((localPos.x + localPos.z) * 0.08, localPos.y * 0.26));
  float brush = triplanarBrush(localPos * 0.15, N);

  if (matZone >= 2.5) {
    float irisRing = smoothstep(0.45, 0.90, abs(N.x));
    vec3 colAmberIris = srgbToLinear(vec3(0.98, 0.72, 0.22));
    vec3 colDeepPupil = srgbToLinear(vec3(0.08, 0.08, 0.12));
    return mix(colAmberIris, colDeepPupil, irisRing * 0.72);
  }

  if (matZone > 1.18 && matZone < 1.65) {
    // Vivid wildflower spires on carapace (turtle_t400s / turtle_t428s)
    vec3 petalCol = colFlowerCobalt;
    if (matZone > 1.42) {
      petalCol = colFlowerGold;
    } else if (matZone > 1.31) {
      petalCol = mix(colFlowerOrchid, srgbToLinear(vec3(0.98, 0.56, 0.68)), smoothstep(0.35, 0.68, brush));
    } else {
      petalCol = mix(colFlowerCobalt, srgbToLinear(vec3(0.28, 0.52, 1.0)), smoothstep(0.32, 0.74, brush));
    }
    return mix(colEmerald, petalCol, smoothstep(0.10, 0.48, waveCoord));
  }

  if (matZone > 0.75 && matZone <= 1.18) {
    if (matZone < 0.90) {
      // Shaded hanging mossy rim draperies beneath carapace overhang (turtle_t400s)
      vec3 deepDrape = mix(colScuteCrease * 0.92, colShadowTeal * 1.25, smoothstep(0.22, 0.76, brush));
      vec3 leafVeil = mix(colShadowTeal * 1.35, colEmerald * 0.82, smoothstep(0.42, 0.84, strata));
      return mix(deepDrape, leafVeil, saturate(waveCoord * 0.55 + brush * 0.35));
    }
    // Vivid chartreuse & emerald island canopy crowns and crown sword-grass
    vec3 shadowCrown = mix(colScuteCrease, colShadowTeal * 1.30, 0.80);
    vec3 midCrown = mix(colShadowTeal * 1.25, colEmerald, smoothstep(0.18, 0.70, brush));
    vec3 litCrown = mix(colEmerald, colChartreuse, 0.58 + 0.38 * waveCoord);
    float tuft = saturate(waveCoord * 0.66 + brush * 0.42);
    return mix(shadowCrown, mix(midCrown, litCrown, smoothstep(0.28, 0.80, tuft)), smoothstep(0.06, 0.56, tuft));
  }

  if (matZone > 0.45 && matZone <= 0.75) {
    float barkGrain = kappaBrushPatch(vec2((localPos.x - localPos.z) * 0.85, localPos.y * 0.38));
    vec3 bark = mix(colBarkUmber, colBarkRidge, smoothstep(0.30, 0.72, barkGrain));
    float mossCreep = smoothstep(0.22, 0.66, N.y + (brush - 0.5) * 0.42);
    return mix(bark, colEmerald * 0.82, mossCreep * 0.70);
  }

  if (matZone > 0.34 && matZone <= 0.45) {
    vec3 keratin = mix(colBeakKeratin, colBeakRidge, smoothstep(0.30, 0.72, brush * 0.65 + strata * 0.35));
    keratin = mix(keratin, colScuteMoss * 0.92, smoothstep(0.35, 0.78, N.y) * 0.40);
    float mouthSeamMask = 1.0 - smoothstep(0.18, 0.42, vertAO);
    return mix(keratin, colScuteCrease * 0.55, mouthSeamMask * 0.88);
  }

  if (matZone > 0.31 && matZone <= 0.345) {
    float dorsalMask = smoothstep(-0.24, 0.38, N.y + (brush - 0.5) * 0.18);
    float plaque = smoothstep(0.24, 0.74, brush * 0.60 + strata * 0.40);
    vec3 cranialFace = mix(colScuteSlate, colScuteMoss, plaque);
    cranialFace = mix(cranialFace, colScuteHighlight, smoothstep(0.54, 0.84, brush) * dorsalMask * 0.52);
    float grooveAO = smoothstep(0.20, 0.58, vertAO);
    vec3 armoredSkull = mix(colScuteCrease * 0.85, cranialFace, 0.24 + 0.76 * grooveAO);
    vec3 jawUnderside = mix(colThroatSlate, colScuteSlate * 0.76, smoothstep(0.28, 0.72, brush) * 0.42);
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
    // Bold gouache-dappled limbs & tail (turtle_t400s)
    float lRowIdx = floor(localPos.y * 0.42 + (brush - 0.5) * 0.22);
    float lRowFrac = abs(fract(localPos.y * 0.42 + (brush - 0.5) * 0.22) - 0.5) * 2.0;
    float lColFrac = abs(fract(uvCoord.x * 6.0 + mod(lRowIdx, 2.0) * 0.5 + (strata - 0.5) * 0.20) - 0.5) * 2.0;
    float limbTile = (1.0 - smoothstep(0.66, 0.92, lRowFrac)) * (1.0 - smoothstep(0.64, 0.90, lColFrac));
    float outerMask = smoothstep(-0.35, 0.35, N.y + 0.35);
    vec3 limbPlate = mix(colScuteSlate, colScuteMoss, smoothstep(0.26, 0.70, brush));
    limbPlate = mix(limbPlate, colChartreuse * 0.85, smoothstep(0.56, 0.84, strata * 0.55 + brush * 0.45) * 0.54);
    vec3 platedLimb = mix(colScuteCrease, limbPlate, 0.18 + 0.82 * limbTile);
    return mix(colThroatSlate, platedLimb, outerMask);
  }

  // Terraced island carapace rock facets + vivid mossy upper plateaus
  float strataStep = smoothstep(0.38, 0.56, strata);
  float facetStep = smoothstep(0.34, 0.60, brush);
  vec3 cliffStone = mix(colIndigoDeep, colCobaltSlate * 1.15, facetStep);
  cliffStone = mix(cliffStone, colSandstoneOchre, strataStep * smoothstep(0.02, 0.52, N.y) * 0.48);

  float mossNoise = kappaBrushPatch(localPos.xz * 0.09 + vec2(4.2, 9.7));
  float mossUp = smoothstep(0.24, 0.56, N.y + (mossNoise - 0.46) * 0.38);
  vec3 mossPatch = mix(colShadowTeal * 1.35, colEmerald, smoothstep(0.24, 0.68, brush));
  mossPatch = mix(mossPatch, colChartreuse * 0.96, smoothstep(0.52, 0.82, mossNoise * 0.55 + brush * 0.45) * 0.58);
  return mix(cliffStone, mossPatch, mossUp * 0.94);
}

vec3 evalSkyRayAlbedo(vec3 localPos, vec3 N, float matZone, vec2 uvCoord, float bioMask) {
  vec3 colCeruleanSlate = srgbToLinear(vec3(0.1647, 0.3137, 0.5882)); // #2A5096 vivid cerulean
  vec3 colDeepOcean = srgbToLinear(vec3(0.0745, 0.1490, 0.3098));     // #13264F deep cobalt-indigo
  vec3 colVentralPearl = srgbToLinear(vec3(0.7686, 0.8471, 0.9412));  // #C4D8F0 luminous pearl
  vec3 colTurquoiseEdge = srgbToLinear(vec3(0.1804, 0.7451, 0.7255)); // #2EBEC0 electric turquoise

  float pattern = triplanarBrush(localPos * 0.10, N);
  float dorsalWeight = smoothstep(-0.25, 0.35, N.y);
  vec3 dorsalCol = mix(colDeepOcean, colCeruleanSlate, smoothstep(0.25, 0.76, pattern));
  vec3 ventralCol = mix(colVentralPearl * 0.84, colVentralPearl, smoothstep(0.25, 0.75, pattern));
  vec3 baseCol = mix(ventralCol, dorsalCol, dorsalWeight);

  float spotNoise = noise3D(localPos * 0.24 + vec3(2.1, 0.0, 5.4));
  float spotMask = smoothstep(0.62, 0.80, spotNoise) * dorsalWeight * (1.0 - smoothstep(0.55, 0.95, uvCoord.x));
  baseCol = mix(baseCol, colTurquoiseEdge * 0.96, spotMask * 0.48);

  vec3 membraneCol = mix(baseCol, colTurquoiseEdge, 0.56);
  vec3 res = mix(baseCol, membraneCol, smoothstep(1.2, 2.2, matZone));
  res = mix(res, colTurquoiseEdge * 1.08, bioMask * 0.22);
  return res;
}

vec3 evalStriderAlbedo(vec3 localPos, vec3 N, float matZone) {
  vec3 colPaleStone = srgbToLinear(vec3(0.5882, 0.5686, 0.5098));    // #969182 warm painted stone
  vec3 colIndigoSlate = srgbToLinear(vec3(0.1804, 0.2667, 0.4392));  // #2E4470 cool painted leg slate
  vec3 colEmerald = srgbToLinear(vec3(0.1804, 0.5608, 0.2431));      // #2E8F3E saddle moss
  vec3 colPlumeSage = srgbToLinear(vec3(0.4902, 0.7059, 0.5294));    // #7DB487 luminous plume

  float brush = triplanarBrush(localPos * 0.16, N);
  vec3 hideCol = mix(colIndigoSlate, colPaleStone, smoothstep(0.28, 0.72, brush));

  float mossMask = smoothstep(0.42, 0.78, N.y + (brush - 0.5) * 0.35);
  vec3 res = mix(hideCol, colEmerald * 1.04, mossMask * 0.54);
  if (matZone > 0.75 && matZone < 1.5) {
    res = mix(colEmerald, colPlumeSage, 0.58);
  } else if (matZone >= 1.5) {
    res = mix(colPlumeSage, colPaleStone, 0.38);
  }
  return res;
}

vec3 evalLeviathanAlbedo(vec3 localPos, vec3 N, float matZone, float bioMask) {
  vec3 colAbyssTeal = srgbToLinear(vec3(0.0392, 0.1765, 0.2392));    // #0A2D3D rich abyss teal
  vec3 colCobalt = srgbToLinear(vec3(0.1451, 0.2941, 0.5686));       // #254B91 bold Kappa cobalt-blue
  vec3 colBellyMist = srgbToLinear(vec3(0.5294, 0.6863, 0.7686));    // #87AFC4 luminous underbelly
  vec3 colFinAqua = srgbToLinear(vec3(0.1569, 0.6275, 0.6471));      // #28A0A5 electric fin aqua

  float swirl = triplanarBrush(localPos * 0.14, N);
  float topMask = smoothstep(-0.30, 0.40, N.y);
  vec3 dorsalCol = mix(colAbyssTeal, colCobalt, smoothstep(0.24, 0.74, swirl));
  dorsalCol = mix(dorsalCol, colFinAqua, smoothstep(0.56, 0.86, swirl) * 0.42);
  vec3 ventralCol = mix(colCobalt * 0.72, colBellyMist, 0.58);

  vec3 res = mix(ventralCol, dorsalCol, topMask);
  if (matZone > 0.75 && matZone < 1.5) {
    res = mix(colCobalt, colFinAqua, 0.62);
  } else if (matZone >= 1.5 && matZone < 2.5) {
    res = mix(colAbyssTeal, colFinAqua, 0.76);
  } else if (matZone >= 2.5) {
    res = mix(colFinAqua, colBellyMist, 0.48);
  }
  res = mix(res, colFinAqua * 1.15, bioMask * 0.16);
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
  float aoFloor = uSpecies < 0.5 ? 0.14 : 0.32;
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

  // Broad painted brushstroke relief (replaces high-freq CG noise)
  float brushPatch = triplanarBrush(vLocalPos * 0.18, localN);
  float reliefScale = uSpecies < 0.5 ? 0.14 : 0.08;
  vec3 perturbedN = N + vec3(brushPatch - 0.5, 0.0, (1.0 - brushPatch) - 0.5) * reliefScale;
  float pLen = length(perturbedN);
  N = pLen > 1e-4 ? perturbedN / pLen : N;

  // Deep velvety chiaroscuro shadow palette (#0D2229 / #132642 / #1C1B45)
  vec3 colShadowTeal = srgbToLinear(vec3(0.0510, 0.1333, 0.1608));   // #0D2229
  vec3 colShadowIndigo = srgbToLinear(vec3(0.0745, 0.1490, 0.2588)); // #132642
  vec3 colShadowViolet = srgbToLinear(vec3(0.1098, 0.1059, 0.2706)); // #1C1B45
  vec3 colMoonSilver = srgbToLinear(vec3(0.7843, 0.8627, 0.9490));   // #C8DCF2

  float sunVis = smoothstep(-0.08, 0.03, uSunDir.y);
  float nightFactor = 1.0 - sunVis;
  float lowSun = 1.0 - smoothstep(0.06, 0.46, uSunDir.y);

  float ndl = dot(N, uSunDir);
  float celSun = kappaCelRamp(ndl + 0.06, brushPatch);

  float isCarapaceFoliage = step(uSpecies, 0.5) * smoothstep(0.90, 1.05, matZone) * (1.0 - smoothstep(1.55, 1.75, matZone));
  float sunLuma = max(luma(uSunColor), 1e-4);
  vec3 sunGoldenFlora = vec3(sunLuma) * vec3(1.06, 1.18, 0.48);
  vec3 balancedSun = mix(uSunColor, sunGoldenFlora, (0.25 + 0.40 * lowSun) * isCarapaceFoliage);
  vec3 directSun = balancedSun * min(uSunIntensity, 2.75) * celSun * sunVis * 1.02;

  // Backlit subsurface scattering on membranes & carapace foliage
  float isMembrane = smoothstep(1.35, 1.85, matZone) * (1.0 - smoothstep(2.35, 2.85, matZone));
  float sssWeight = isMembrane * 0.54 + isCarapaceFoliage * 0.44;
  float backScatter = safePow(saturate(dot(-V, uSunDir)), 2.2);
  float grazing = 1.0 - saturate(dot(N, V));
  vec3 sssGlow = balancedSun * min(uSunIntensity, 2.30) * (backScatter + safePow(grazing, 2.4) * 0.45 * celSun) * sunVis * sssWeight;

  // SIGNATURE KAPPA THIN LUMINOUS FRESNEL SILHOUETTE RIM-OUTLINE (turtle_t400s / extra_t030s / extra_t462s)
  vec3 activeRimDir = mix(uMoonDir, uSunDir, sunVis);
  float thinRim = kappaRimOutline(N, V, activeRimDir, 0.11, 0.045);
  float wideHalo = kappaRimOutline(N, V, activeRimDir, 0.22, 0.12) * 0.30;
  vec3 colLimeRim = srgbToLinear(vec3(0.7686, 0.9804, 0.3451));    // #C4FA58 crisp luminous chartreuse-lime outline
  vec3 colGoldRim = srgbToLinear(vec3(1.0000, 0.8941, 0.4588));    // #FFE475 pale golden outline
  vec3 colAquaRim = srgbToLinear(vec3(0.2863, 0.9608, 0.8745));    // #49F5DF electric aquamarine outline
  vec3 dayRimTint = uSpecies < 0.5
    ? mix(colLimeRim, colGoldRim, lowSun * 0.42)
    : (uSpecies < 2.5 ? mix(colGoldRim, colAquaRim, step(0.5, uSpecies) * (1.0 - step(1.5, uSpecies)) * 0.76) : colAquaRim);
  vec3 nightRimTint = mix(colAquaRim, colMoonSilver, 0.36);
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

  vec3 litColor = shadowAlbedo * (directSun * mix(0.74, 1.0, ao) + directMoon * ao + ambientLight * ao)
    + albedo * sssGlow * ao
    + wetSpec;

  // Daytime luma guard BEFORE luminous Kappa rim-outline and nocturnal bioluminescence
  float peakDayLuma = luma(litColor);
  if (peakDayLuma > 0.94) {
    litColor *= 0.94 / peakDayLuma;
  }

  // Add signature Kappa crisp silhouette rim-outline
  litColor += kappaOutlineGlow * mix(0.55, 1.0, ao);

  // Nocturnal per-fragment uBioluminescence (#49E6D4 cyan / #F2A649 amber HDR markings)
  float bioAct = smoothstep(0.16, 0.85, uBioluminescence);
  if (bioAct > 0.001) {
    vec3 colBioCyan = srgbToLinear(vec3(0.2863, 0.9020, 0.8314));   // #49E6D4
    vec3 colBioTurq = srgbToLinear(vec3(0.1804, 0.7216, 0.6745));   // #2EB8AC
    vec3 colBioAmber = srgbToLinear(vec3(0.9490, 0.6510, 0.2863));  // #F2A649

    float effectiveBio = rawBioMask;
    float amberShift = 0.0;

    if (uSpecies < 0.5) {
      float lichenMacro = triplanarBrush(vLocalPos * 0.22, N);
      float lichenPatch = smoothstep(0.52, 0.80, lichenMacro);
      float lichenFleck = smoothstep(0.66, 0.86, noise3D(vLocalPos * 1.55));
      float treeFleck = step(0.75, matZone) * step(matZone, 1.65)
        * smoothstep(0.58, 0.86, noise3D(vLocalPos * 1.25));
      float carapaceBio = rawBioMask * (lichenPatch * 0.16 + lichenFleck * 0.42) + treeFleck * 0.30;
      effectiveBio = mix(carapaceBio, rawBioMask, step(2.5, matZone));
      amberShift = max(step(2.5, matZone), step(1.36, matZone) * step(matZone, 1.65) * 0.75);
    } else if (uSpecies < 1.5) {
      effectiveBio = skyRayBio;
    } else if (uSpecies < 2.5) {
      float longFleck = smoothstep(0.64, 0.85, noise3D(vec3(vLocalPos.x * 1.6, vLocalPos.y * 0.26, vLocalPos.z * 1.2)));
      float fineStreak = 1.0 - smoothstep(0.04, 0.16, abs(fbm2DPainterly(vec2(vLocalPos.y * 0.22, vLocalPos.x * 1.3)) - 0.5));
      float dorsalFacing = smoothstep(-0.15, 0.55, N.y + abs(N.z) * 0.25);
      float neckFlecks = rawBioMask * (longFleck * 0.50 + fineStreak * 0.32) * dorsalFacing;
      float plumeAndEye = rawBioMask * smoothstep(1.5, 2.5, matZone);
      effectiveBio = max(neckFlecks, plumeAndEye);
    } else {
      if (matZone < 0.75) {
        float latBand = 1.0 - smoothstep(0.08, 0.48, abs(N.y));
        float latDots = smoothstep(0.67, 0.84, noise3D(vec3(vLocalPos.x * 0.62, vLocalPos.y * 0.95, vLocalPos.z * 0.44))) * latBand;
        float ribbonNoise = fbm2DPainterly(vec2(vLocalPos.z * 0.15, vLocalPos.y * 0.62));
        float latRibbon = (1.0 - smoothstep(0.03, 0.12, abs(ribbonNoise - 0.5))) * latBand * 0.55;
        float sensoryDots = smoothstep(0.75, 0.90, noise3D(vLocalPos * 0.90 + vec3(3.1, 1.4, 7.2))) * latBand;
        effectiveBio = rawBioMask * max(max(latDots * 0.74, latRibbon), sensoryDots * 0.84);
        amberShift = smoothstep(0.25, 0.75, sensoryDots);
      } else if (matZone < 2.5) {
        float crestRim = smoothstep(0.86, 0.99, rawBioMask) * 0.74;
        float finVeins = (1.0 - smoothstep(0.025, 0.11, abs(fbm2DPainterly(vLocalPos.zy * 0.36) - 0.5))) * rawBioMask * 0.16;
        effectiveBio = max(crestRim, finVeins);
      } else {
        effectiveBio = rawBioMask;
      }
    }

    float bioPulse = 0.82 + 0.18 * sin(uTime * 0.72 + vLocalPos.z * 0.11 + vLocalPos.x * 0.08);
    vec3 cyanMix = mix(colBioTurq, colBioCyan, saturate(0.35 + 0.65 * effectiveBio));
    vec3 bioTint = mix(cyanMix, colBioAmber, saturate(uGlowHueMix * 0.65 + amberShift));
    float hdrBoost = mix(1.05, 1.85, effectiveBio) * mix(0.78, 1.05, saturate(dot(N, vec3(0.0, 1.0, 0.0)) * 0.5 + 0.5));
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
