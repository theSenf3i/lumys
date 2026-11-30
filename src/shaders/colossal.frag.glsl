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
varying vec4 vColossalData;
varying vec2 vUv;

float triplanarFbm(vec3 p, vec3 n) {
  vec3 w = abs(n);
  w = safePow(w.x, 2.0) * vec3(1.0, 0.0, 0.0)
    + safePow(w.y, 2.0) * vec3(0.0, 1.0, 0.0)
    + safePow(w.z, 2.0) * vec3(0.0, 0.0, 1.0);
  float wSum = max(w.x + w.y + w.z, 1e-4);
  w /= wSum;
  float xy = fbm2D(p.xy);
  float yz = fbm2D(p.yz);
  float xz = fbm2D(p.xz);
  float res = xy * w.z + yz * w.x + xz * w.y;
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

vec3 evalTurtleAlbedo(vec3 localPos, vec3 N, float matZone, float waveCoord) {
  vec3 colRockSlate = srgbToLinear(vec3(0.3059, 0.3333, 0.3686));   // #4E555E
  vec3 colRockOchre = srgbToLinear(vec3(0.4196, 0.3765, 0.3294));   // #6B6054
  vec3 colMossDeep = srgbToLinear(vec3(0.2235, 0.3294, 0.1961));    // #395432
  vec3 colMeadowOlive = srgbToLinear(vec3(0.3686, 0.4706, 0.2588)); // #5E7842
  vec3 colGoldenTip = srgbToLinear(vec3(0.6118, 0.6588, 0.3451));   // #9CA858
  vec3 colHideEarth = srgbToLinear(vec3(0.2824, 0.2667, 0.2392));   // #48443D

  float strata = fbm2D(vec2((localPos.x + localPos.z) * 0.14, localPos.y * 0.42));
  float micro = triplanarFbm(localPos * 0.32, N);
  vec3 shellRock = mix(colRockSlate * 0.85, colRockOchre, smoothstep(0.28, 0.72, strata));
  shellRock = mix(shellRock, colHideEarth, (1.0 - smoothstep(0.15, 0.70, micro)) * 0.35);

  float mossNoise = fbm2D(localPos.xz * 0.18 + vec2(4.2, 9.7));
  float mossUp = smoothstep(0.30, 0.76, N.y + (mossNoise - 0.5) * 0.42);
  vec3 mossCol = mix(colMossDeep, colMeadowOlive, smoothstep(0.28, 0.78, micro));
  vec3 rockMossBlend = mix(shellRock, mossCol, mossUp * 0.75);

  vec3 canopyCol = mix(colMossDeep, mix(colMeadowOlive, colGoldenTip, 0.45), smoothstep(0.20, 0.82, micro + waveCoord * 0.25));
  vec3 eyeAmber = srgbToLinear(vec3(0.72, 0.56, 0.34));

  vec3 res = rockMossBlend;
  if (matZone > 0.75 && matZone < 1.5) {
    res = mix(mossCol, canopyCol, smoothstep(0.0, 0.55, waveCoord));
  } else if (matZone >= 2.5) {
    res = eyeAmber;
  }
  return res;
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

  float matZone = vColossalData.x;
  float rawBioMask = saturate(vColossalData.y);
  float ao = clamp(vColossalData.z, 0.36, 1.0);
  float waveCoord = saturate(vColossalData.w);

  float skyRayBio = uSpecies > 0.5 && uSpecies < 1.5
    ? evalSkyRayWingBio(vUv, N, rawBioMask)
    : rawBioMask;

  vec3 albedo = vec3(0.5);
  if (uSpecies < 0.5) {
    albedo = evalTurtleAlbedo(vLocalPos, N, matZone, waveCoord);
  } else if (uSpecies < 1.5) {
    albedo = evalSkyRayAlbedo(vLocalPos, N, matZone, vUv, skyRayBio);
  } else if (uSpecies < 2.5) {
    albedo = evalStriderAlbedo(vLocalPos, N, matZone);
  } else {
    albedo = evalLeviathanAlbedo(vLocalPos, N, matZone, rawBioMask);
  }

  // Subtle surface micro-normal relief anchored in rest object-local coordinates
  float microA = noise3D(vLocalPos * 0.75);
  float microB = noise3D(vLocalPos * 0.75 + vec3(7.3, 3.1, 11.7));
  float reliefScale = uSpecies < 0.5 ? 0.18 : 0.09;
  vec3 perturbedN = N + vec3(microA - 0.5, 0.0, microB - 0.5) * reliefScale;
  float pLen = length(perturbedN);
  N = pLen > 1e-4 ? perturbedN / pLen : N;

  // Kappa warm-sun / cool-violet-shadow lighting
  vec3 colKappaViolet = srgbToLinear(vec3(0.1686, 0.1765, 0.3294));   // #2B2D54
  vec3 colKappaIndigo = srgbToLinear(vec3(0.2000, 0.2706, 0.4588));   // #334575
  vec3 colKappaTwilight = srgbToLinear(vec3(0.3608, 0.3216, 0.5255)); // #5C5286
  vec3 colMoonSilver = srgbToLinear(vec3(0.7843, 0.8627, 0.9490));    // #C8DCF2

  float sunVis = smoothstep(-0.08, 0.02, uSunDir.y);
  float nightFactor = 1.0 - sunVis;
  float lowSun = 1.0 - smoothstep(0.05, 0.45, uSunDir.y);

  float ndl = dot(N, uSunDir);
  float sunWrap = saturate((ndl + 0.36) / 1.36);
  vec3 directSun = uSunColor * min(uSunIntensity, 2.35) * sunWrap * sunVis * 0.76;

  // Backlit subsurface scattering on translucent wing/fin membranes & carapace foliage
  float isMembrane = smoothstep(1.35, 1.85, matZone) * (1.0 - smoothstep(2.35, 2.85, matZone));
  float isCarapaceFoliage = step(uSpecies, 0.5) * smoothstep(0.75, 1.05, matZone) * (1.0 - smoothstep(1.35, 1.65, matZone));
  float sssWeight = isMembrane * 0.44 + isCarapaceFoliage * 0.26;
  float backScatter = safePow(saturate(dot(-V, uSunDir)), 2.5);
  float fresnelRim = safePow(1.0 - saturate(dot(N, V)), 2.6) * 0.38;
  vec3 sssGlow = uSunColor * min(uSunIntensity, 2.0) * (backScatter + fresnelRim * sunWrap) * sunVis * sssWeight;

  // Nocturnal moonlight key & rim so silhouettes remain readable at night
  float moonWrap = saturate((dot(N, uMoonDir) + 0.22) / 1.22);
  float moonVis = smoothstep(-0.05, 0.25, uMoonDir.y) * (1.0 - sunVis * 0.85);
  float moonRim = safePow(1.0 - saturate(dot(N, V)), 3.0) * 0.22;
  vec3 directMoon = colMoonSilver * (moonWrap * 0.22 + moonRim) * moonVis;

  // Cool blue-violet shadow floor
  float shadowSide = 1.0 - sunWrap * sunVis;
  vec3 coolShadowBase = mix(uShadowTintColor, colKappaIndigo, 0.46 * sunVis);
  coolShadowBase = mix(coolShadowBase, colKappaViolet, 0.34);
  coolShadowBase = mix(coolShadowBase, colKappaTwilight, smoothstep(20.0, 180.0, vWorldPos.y) * 0.42);

  vec3 shadowAlbedo = mix(albedo, albedo * vec3(0.84, 0.96, 1.32), shadowSide * 0.40 * (1.0 - nightFactor));
  vec3 skyFill = uAmbientSkyColor * (0.64 + 0.36 * N.y) * mix(0.54, 0.70, sunVis);
  vec3 shadowFill = coolShadowBase * mix(0.80, 1.02, sunVis) + uAmbientSkyColor * (0.16 * sunVis);
  vec3 ambientLight = mix(skyFill, shadowFill, shadowSide * 0.62);
  ambientLight += uAmbientSkyColor * (0.14 * lowSun * sunVis) + coolShadowBase * (0.20 * nightFactor);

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
    + wetSpec;

  // Strict daytime luma guard <= 0.94 BEFORE adding nocturnal uBioluminescence
  float peakDayLuma = luma(litColor);
  if (peakDayLuma > 0.94) {
    litColor *= 0.94 / peakDayLuma;
  }

  // Nocturnal per-fragment uBioluminescence (#49E6D4 cyan / #F2A649 amber HDR markings)
  vec3 colBioCyan = srgbToLinear(vec3(0.2863, 0.9020, 0.8314));   // #49E6D4
  vec3 colBioTurq = srgbToLinear(vec3(0.1804, 0.7216, 0.6745));   // #2EB8AC
  vec3 colBioAmber = srgbToLinear(vec3(0.9490, 0.6510, 0.2863));  // #F2A649

  float effectiveBio = rawBioMask;
  float amberShift = 0.0;

  if (uSpecies < 0.5) {
    // IslandTurtle: fine delicate mossy/lichen bioluminescent speckles + warm amber eyes
    float lichenMacro = triplanarFbm(vLocalPos * 0.24, N);
    float lichenPatch = smoothstep(0.52, 0.80, lichenMacro);
    float lichenFleck = smoothstep(0.68, 0.88, noise3D(vLocalPos * 1.55));
    float treeFleck = step(0.75, matZone) * step(matZone, 1.5)
      * smoothstep(0.62, 0.90, noise3D(vLocalPos * 1.25));
    float carapaceBio = rawBioMask * (lichenPatch * 0.14 + lichenFleck * 0.36) + treeFleck * 0.22;
    effectiveBio = mix(carapaceBio, rawBioMask, step(2.5, matZone));
    amberShift = step(2.5, matZone);
  } else if (uSpecies < 1.5) {
    // SkyRay: smooth fragment-evaluated branching ventral veins & filament tips
    effectiveBio = skyRayBio;
  } else if (uSpecies < 2.5) {
    // TallStrider: delicate longitudinal upper-neck/dorsal flecks + plume tips + eyes
    float longFleck = smoothstep(0.64, 0.85, noise3D(vec3(vLocalPos.x * 1.6, vLocalPos.y * 0.26, vLocalPos.z * 1.2)));
    float fineStreak = 1.0 - smoothstep(0.04, 0.16, abs(fbm2D(vec2(vLocalPos.y * 0.22, vLocalPos.x * 1.3)) - 0.5));
    float dorsalFacing = smoothstep(-0.15, 0.55, N.y + abs(N.z) * 0.25);
    float neckFlecks = rawBioMask * (longFleck * 0.48 + fineStreak * 0.28) * dorsalFacing;
    float plumeAndEye = rawBioMask * smoothstep(1.5, 2.5, matZone);
    effectiveBio = max(neckFlecks, plumeAndEye);
  } else {
    // DeepLeviathan: delicate lateral spots/ribbons, thin dorsal ridge rim, warm flank sensory dots
    if (matZone < 0.75) {
      float latBand = 1.0 - smoothstep(0.08, 0.48, abs(N.y));
      float latDots = smoothstep(0.67, 0.84, noise3D(vec3(vLocalPos.x * 0.62, vLocalPos.y * 0.95, vLocalPos.z * 0.44))) * latBand;
      float ribbonNoise = fbm2D(vec2(vLocalPos.z * 0.15, vLocalPos.y * 0.62));
      float latRibbon = (1.0 - smoothstep(0.03, 0.12, abs(ribbonNoise - 0.5))) * latBand * 0.52;
      float sensoryDots = smoothstep(0.75, 0.90, noise3D(vLocalPos * 0.90 + vec3(3.1, 1.4, 7.2))) * latBand;
      effectiveBio = rawBioMask * max(max(latDots * 0.72, latRibbon), sensoryDots * 0.82);
      amberShift = smoothstep(0.25, 0.75, sensoryDots);
    } else if (matZone < 2.5) {
      float crestRim = smoothstep(0.86, 0.99, rawBioMask) * 0.72;
      float finVeins = (1.0 - smoothstep(0.025, 0.11, abs(fbm2D(vLocalPos.zy * 0.36) - 0.5))) * rawBioMask * 0.14;
      effectiveBio = max(crestRim, finVeins);
    } else {
      effectiveBio = rawBioMask;
    }
  }

  float bioAct = smoothstep(0.16, 0.85, uBioluminescence);
  float bioPulse = 0.82 + 0.18 * sin(uTime * 0.72 + vLocalPos.z * 0.11 + vLocalPos.x * 0.08);
  vec3 cyanMix = mix(colBioTurq, colBioCyan, saturate(0.35 + 0.65 * effectiveBio));
  vec3 bioTint = mix(cyanMix, colBioAmber, saturate(uGlowHueMix * 0.65 + amberShift));
  float hdrBoost = mix(0.90, 1.55, effectiveBio) * mix(0.78, 1.05, saturate(dot(N, vec3(0.0, 1.0, 0.0)) * 0.5 + 0.5));
  litColor += bioTint * effectiveBio * bioAct * bioPulse * hdrBoost;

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
