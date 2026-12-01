#include "./common.glsl"
#include "./fog.glsl"

uniform float uSurfaceKind;

varying vec3 vWorldPos;
varying vec3 vNormal;
varying float vAO;
varying float vEdgeMask;
varying float vLocalY;
varying float vInstanceSeed;
varying float vFadeAlpha;
varying float vFrondT;

float fbm2DPainterly(vec2 p) {
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  return noise2D(p) * 0.68 + noise2D(rot * p * 2.03 + vec2(17.13, 31.71)) * 0.32;
}

void main() {
  if (vFadeAlpha < 0.05) {
    discard;
  }

  // Smooth organic pinnae shaping for giant ferns (uSurfaceKind == 2.0); zero pinhole discard on canopies
  if (uSurfaceKind > 1.5 && uSurfaceKind < 2.5) {
    float pinnaWave = abs(sin(vFrondT * 40.0));
    float pinnaShape = safePow(pinnaWave, 0.48);
    float frondTaper = 1.0 - smoothstep(0.84, 1.0, vFrondT);
    float allowedWidth = mix(0.16, 0.96, pinnaShape) * mix(0.35, 1.0, frondTaper);
    if (vEdgeMask > allowedWidth) {
      discard;
    }
  }

  vec3 N_raw = normalize(vNormal);
  bool isFern = (uSurfaceKind > 1.5 && uSurfaceKind < 2.5);
  vec3 N = gl_FrontFacing ? N_raw : -N_raw;
  vec3 viewVec = cameraPosition - vWorldPos;
  float camDist = length(viewVec);
  vec3 V = camDist > 1e-4 ? viewVec / camDist : vec3(0.0, 1.0, 0.0);

  vec3 colMossDeep = srgbToLinear(vec3(0.1569, 0.3059, 0.1843));     // #284E2F deep viridian moss
  vec3 colFernEmerald = srgbToLinear(vec3(0.1255, 0.2667, 0.1765));  // #20442D rich fern viridian
  vec3 colFernJade = srgbToLinear(vec3(0.2549, 0.4353, 0.2196));     // #416F38 lush jade-moss
  vec3 colFernTip = srgbToLinear(vec3(0.5333, 0.6549, 0.2863));      // #88A749 sunlit fern pinna tip
  vec3 colMeadowOlive = srgbToLinear(vec3(0.3647, 0.5137, 0.2275));  // #5D833A sunlit meadow olive
  vec3 colGoldenTip = srgbToLinear(vec3(0.6745, 0.7569, 0.3059));    // #ACC14E luminous golden-chartreuse
  vec3 colBarkUmber = srgbToLinear(vec3(0.3333, 0.2706, 0.2078));    // #554535 warm ancient bark
  vec3 colBarkGrey = srgbToLinear(vec3(0.4549, 0.4275, 0.3882));     // #746D63 weathered bark ridge
  vec3 colRiverSlate = srgbToLinear(vec3(0.2471, 0.3373, 0.4275));   // #3F566D cool cerulean rock slate
  vec3 colCliffBasalt = srgbToLinear(vec3(0.1804, 0.2471, 0.3451));  // #2E3F58 deep blue-grey stone
  vec3 colRockOchre = srgbToLinear(vec3(0.5490, 0.4824, 0.3608));    // #8C7B5C warm sunlit strata
  vec3 colAlpineStone = srgbToLinear(vec3(0.4863, 0.5333, 0.6000));  // #7C8899 weathered granite
  vec3 colKappaViolet = srgbToLinear(vec3(0.1608, 0.1765, 0.3608));  // #292D5C KAPPA_SHADOW_VIOLET
  vec3 colKappaIndigo = srgbToLinear(vec3(0.1843, 0.2784, 0.4980));  // #2F477F KAPPA_SHADOW_INDIGO
  vec3 colKappaTwilight = srgbToLinear(vec3(0.3569, 0.3373, 0.5725));// #5B5692 KAPPA_SHADOW_TWILIGHT
  vec3 colMoonSilver = srgbToLinear(vec3(0.7843, 0.8627, 0.9490));   // #C8DCF2 MOON_SILVER_CYAN

  vec3 albedo = colMeadowOlive;
  float isFlora = 1.0;

  if (uSurfaceKind < 0.5) {
    // Ancient twisted bark + vertical painterly fissure strokes + root moss creep
    float barkGrain = fbm2DPainterly(vec2((vWorldPos.x + vWorldPos.z) * 2.2, vWorldPos.y * 0.58));
    float grainMix = smoothstep(0.28, 0.74, barkGrain);
    albedo = mix(colBarkUmber, colBarkGrey, grainMix);
    float rootMoss = (1.0 - smoothstep(0.35, 2.8, vLocalY)) * smoothstep(0.28, 0.70, N.y + barkGrain * 0.42);
    albedo = mix(albedo, colMossDeep, rootMoss * 0.85);
    isFlora = 0.28;
  } else if (uSurfaceKind < 1.5) {
    // Multi-cluster painterly organic canopy (clustered gouache leaf tufts, zero pinholes)
    float canopyMacro = fbm2DPainterly(vWorldPos.xz * 0.45 + vec2(vWorldPos.y * 0.38));
    float leafTuft = noise2D(vWorldPos.xz * 1.95 - vec2(vWorldPos.y * 1.55));
    float tuftRelief = smoothstep(0.24, 0.78, canopyMacro * 0.62 + leafTuft * 0.38);
    N = normalize(N + vec3((leafTuft - 0.5) * 0.26, (canopyMacro - 0.5) * 0.20, (leafTuft - 0.5) * 0.26));

    vec3 shadowLeaf = mix(colFernEmerald, colRiverSlate * 0.72, 0.28);
    vec3 midLeaf = mix(colMossDeep, colMeadowOlive, 0.68);
    vec3 sunlitLeaf = mix(colMeadowOlive, colGoldenTip, 0.58 + 0.32 * vInstanceSeed);
    float crownLight = saturate(vAO * 0.54 + N.y * 0.26 + tuftRelief * 0.30);
    albedo = mix(shadowLeaf, mix(midLeaf, sunlitLeaf, smoothstep(0.34, 0.86, crownLight)), smoothstep(0.16, 0.74, crownLight));
    isFlora = 1.0;
  } else if (uSurfaceKind < 2.5) {
    // Giant fern: rich viridian-jade contrast against meadow grass + sunlit golden-green pinna tips
    float rachisMask = smoothstep(0.06, 0.24, vEdgeMask);
    vec3 fernCore = mix(colFernEmerald * 0.88, colFernJade, smoothstep(0.10, 0.75, vFrondT));
    vec3 fernEdge = mix(colFernJade, colFernTip, smoothstep(0.28, 0.92, vFrondT) * (0.55 + 0.45 * vEdgeMask));
    albedo = mix(colFernEmerald * 0.78, mix(fernCore, fernEdge, 0.35 + 0.65 * vEdgeMask), rachisMask);
    albedo *= mix(0.92, 1.10, vInstanceSeed);
    isFlora = 1.0;
  } else {
    // Chiseled Kappa mossy boulder with cool cerulean-slate planes & lush moss caps (turtle_t388s)
    float rockStrata = fbm2DPainterly(vec2((vWorldPos.x + vWorldPos.z) * 0.42, vWorldPos.y * 1.95));
    float rockDetail = noise2D(vWorldPos.xz * 1.45 + vec2(vWorldPos.y * 1.15));
    vec3 rockBase = mix(colCliffBasalt, colRiverSlate * 1.08, smoothstep(0.26, 0.74, rockDetail));
    rockBase = mix(rockBase, colRockOchre, smoothstep(0.38, 0.70, rockStrata) * 0.46);
    rockBase = mix(rockBase, colAlpineStone * 0.94, smoothstep(0.58, 0.86, rockDetail) * 0.36);

    float mossPatch = fbm2DPainterly(vWorldPos.xz * 0.62 + vec2(vWorldPos.y * 0.35));
    float altDry = smoothstep(14.0, 58.0, vWorldPos.y);
    float mossThresh = mix(0.50, 0.76, altDry);
    float topMoss = smoothstep(mossThresh, mossThresh + 0.24, N.y + (mossPatch - 0.48) * 0.48) * mix(0.90, 0.44, altDry);
    vec3 mossColor = mix(colMossDeep, mix(colMeadowOlive, colGoldenTip, 0.32), smoothstep(0.30, 0.76, mossPatch));
    N = normalize(N + vec3((rockDetail - 0.5) * 0.28, (rockStrata - 0.5) * 0.22, (rockDetail - 0.5) * 0.28) * (1.0 - topMoss * 0.75));
    albedo = mix(rockBase, mossColor, topMoss * 0.92);
    float shoreWet = 1.0 - smoothstep(-0.05, 0.65, vWorldPos.y - uWaterLevel);
    albedo *= mix(1.0, 0.68, shoreWet * 0.82);
    isFlora = topMoss;
  }

  float sunVis = smoothstep(-0.08, 0.02, uSunDir.y);
  float nightFactor = 1.0 - sunVis;
  float lowSun = 1.0 - smoothstep(0.05, 0.45, uSunDir.y);

  vec3 nightTint = vec3(max(luma(albedo), 0.02)) * vec3(0.44, 0.74, 1.08);
  albedo = mix(albedo, nightTint, nightFactor * isFlora * 0.62);

  // Cohesive Kappa gouache 3-band lighting
  float ndl = dot(N, uSunDir);
  float rawSunWrap = saturate((ndl + 0.38) / 1.38);
  float gouacheSun = mix(
    smoothstep(0.18, 0.44, rawSunWrap) * 0.48 + smoothstep(0.48, 0.78, rawSunWrap) * 0.52,
    rawSunWrap,
    0.40
  );
  float sunLuma = max(luma(uSunColor), 1e-4);
  vec3 sunGoldenFlora = vec3(sunLuma) * vec3(1.02, 1.16, 0.54);
  vec3 balancedSunColor = mix(uSunColor, sunGoldenFlora, lowSun * 0.44 * isFlora);
  vec3 directSun = balancedSunColor * min(uSunIntensity, 2.40) * gouacheSun * sunVis * 0.80;

  float frondTransmit = 0.0;
  if (isFern && !gl_FrontFacing) {
    float topSun = saturate((dot(N_raw, uSunDir) + 0.32) / 1.32);
    frondTransmit = topSun * (0.36 + 0.24 * vFrondT);
  }
  vec3 fernTransmitLight = balancedSunColor * min(uSunIntensity, 2.25) * frondTransmit * sunVis * 0.74;

  float sssWeight = (uSurfaceKind > 0.5 && uSurfaceKind < 1.5) ? 0.34 : ((uSurfaceKind >= 1.5 && uSurfaceKind < 2.5) ? 0.28 : 0.0);
  float backLight = safePow(saturate(dot(-V, uSunDir)), 2.6);
  float grazing = 1.0 - saturate(dot(N, V));
  float rimLight = safePow(grazing, 2.5) * 0.40;
  vec3 sssGlow = balancedSunColor * min(uSunIntensity, 2.05) * (backLight + rimLight * gouacheSun) * sunVis * sssWeight;

  float moonWrap = saturate((dot(N, uMoonDir) + 0.20) / 1.20);
  float moonVis = smoothstep(-0.05, 0.25, uMoonDir.y) * (1.0 - sunVis * 0.85);
  float moonRim = safePow(grazing, 3.2) * 0.15;
  vec3 directMoon = colMoonSilver * (moonWrap * 0.16 + moonRim) * moonVis;

  // Saturated cool cerulean/indigo/violet shadow undersides
  float shadowSide = 1.0 - gouacheSun * sunVis;
  float effectiveShadow = shadowSide * (1.0 - frondTransmit * 0.65);
  vec3 coolShadowBase = mix(uShadowTintColor, colKappaIndigo, 0.50 * sunVis);
  coolShadowBase = mix(coolShadowBase, colKappaViolet, 0.34);
  coolShadowBase = mix(coolShadowBase, colKappaTwilight, smoothstep(20.0, 140.0, vWorldPos.y) * 0.42);

  vec3 shadowAlbedo = mix(albedo, albedo * vec3(0.76, 0.96, 1.38), effectiveShadow * 0.50 * (1.0 - nightFactor));
  float skyHemi = (isFern && !gl_FrontFacing)
    ? 0.56
    : (uSurfaceKind < 0.5 ? (0.74 + 0.26 * max(N.y, -0.35)) : (0.64 + 0.36 * N.y));
  vec3 skyFill = uAmbientSkyColor * skyHemi * mix(0.56, 0.70, sunVis);
  vec3 shadowFill = coolShadowBase * mix(0.82, 1.04, sunVis) + uAmbientSkyColor * (0.18 * sunVis);
  vec3 ambientLight = mix(skyFill, shadowFill, effectiveShadow * 0.68);
  ambientLight += uAmbientSkyColor * (0.15 * lowSun * sunVis) + coolShadowBase * (0.20 * nightFactor);

  float aoFloor = uSurfaceKind < 0.5 ? 0.62 : 0.44;
  float ao = clamp(vAO, aoFloor, 1.0);
  vec3 litColor = shadowAlbedo * (directSun * mix(0.76, 1.0, ao) + directMoon * ao + ambientLight * ao) + albedo * (sssGlow + fernTransmitLight) * ao;
  if (uSurfaceKind < 0.5) {
    vec3 groundBounceColor = mix(colMeadowOlive, colGoldenTip, 0.34);
    vec3 barkBounce = albedo * groundBounceColor * min(uSunIntensity, 2.0) * saturate(-N.y * 0.65 + 0.35) * sunVis * 0.24;
    litColor += coolShadowBase * shadowSide * (0.095 * sunVis + 0.020 * nightFactor) + barkBounce * ao;
  }

  // Bounded daytime radiance (< 0.96) so foliage never falsely triggers BloomEffect (1.05)
  float peakL = luma(litColor);
  if (peakL > 0.95) {
    litColor *= 0.95 / peakL;
  }

  vec3 fogged = applyAtmosphericFog(litColor, vWorldPos, cameraPosition);
  gl_FragColor = vec4(max(fogged, vec3(0.0)), 1.0);
}
