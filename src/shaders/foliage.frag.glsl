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

  vec3 colMossDeep = srgbToLinear(vec3(0.2235, 0.3294, 0.1961));     // #395432 FLORA_MOSS_DEEP
  vec3 colFernEmerald = srgbToLinear(vec3(0.1725, 0.2902, 0.1686));  // #2C4A2B deep fern emerald
  vec3 colFernJade = srgbToLinear(vec3(0.2824, 0.4196, 0.2275));     // #486B3A lush jade-moss
  vec3 colFernTip = srgbToLinear(vec3(0.4941, 0.6039, 0.2902));      // #7E9A4A sunlit fern pinna tip
  vec3 colMeadowOlive = srgbToLinear(vec3(0.3686, 0.4706, 0.2588));  // #5E7842 FLORA_MEADOW_OLIVE
  vec3 colGoldenTip = srgbToLinear(vec3(0.6118, 0.6588, 0.3451));    // #9CA858 FLORA_GOLDEN_TIP
  vec3 colBarkUmber = srgbToLinear(vec3(0.3490, 0.2902, 0.2196));    // #594A38 warm ancient bark
  vec3 colBarkGrey = srgbToLinear(vec3(0.4706, 0.4275, 0.3686));     // #786D5E weathered bark ridge
  vec3 colRiverSlate = srgbToLinear(vec3(0.3059, 0.3333, 0.3686));   // #4E555E ROCK_RIVER_SLATE
  vec3 colRockOchre = srgbToLinear(vec3(0.4196, 0.3765, 0.3294));    // #6B6054 warm stratified rock
  vec3 colAlpineStone = srgbToLinear(vec3(0.5098, 0.5333, 0.5647));  // #828890 weathered granite
  vec3 colKappaViolet = srgbToLinear(vec3(0.1686, 0.1765, 0.3294));  // #2B2D54 KAPPA_SHADOW_VIOLET
  vec3 colKappaIndigo = srgbToLinear(vec3(0.2000, 0.2706, 0.4588));  // #334575 KAPPA_SHADOW_INDIGO
  vec3 colKappaTwilight = srgbToLinear(vec3(0.3608, 0.3216, 0.5255));// #5C5286 KAPPA_SHADOW_TWILIGHT
  vec3 colMoonSilver = srgbToLinear(vec3(0.7843, 0.8627, 0.9490));   // #C8DCF2 MOON_SILVER_CYAN

  vec3 albedo = colMeadowOlive;
  float isFlora = 1.0;

  if (uSurfaceKind < 0.5) {
    // Ancient twisted bark + vertical fissure texture + root moss creep
    float barkGrain = fbm2D(vec2((vWorldPos.x + vWorldPos.z) * 2.4, vWorldPos.y * 0.62));
    float barkFissure = fbm2D(vec2((vWorldPos.x - vWorldPos.z) * 5.2, vWorldPos.y * 1.15));
    float grainMix = smoothstep(0.28, 0.74, barkGrain * 0.68 + barkFissure * 0.32);
    albedo = mix(colBarkUmber, colBarkGrey, grainMix);
    float rootMoss = (1.0 - smoothstep(0.35, 2.5, vLocalY)) * smoothstep(0.32, 0.72, N.y + barkGrain * 0.40);
    albedo = mix(albedo, colMossDeep, rootMoss * 0.82);
    isFlora = 0.28;
  } else if (uSurfaceKind < 1.5) {
    // Multi-cluster painterly organic canopy (dappled leaf-clump tonal mottling, zero pinholes)
    float canopyMacro = fbm2D(vWorldPos.xz * 0.48 + vec2(vWorldPos.y * 0.40));
    float leafTuft = fbm2D(vWorldPos.xz * 2.15 - vec2(vWorldPos.y * 1.75));
    float tuftRelief = smoothstep(0.26, 0.76, canopyMacro * 0.55 + leafTuft * 0.45);
    N = normalize(N + vec3((leafTuft - 0.5) * 0.28, (canopyMacro - 0.5) * 0.20, (leafTuft - 0.5) * 0.28));

    vec3 shadowLeaf = mix(colFernEmerald, colMossDeep, 0.55);
    vec3 midLeaf = mix(colMossDeep, colMeadowOlive, 0.65);
    vec3 sunlitLeaf = mix(colMeadowOlive, colGoldenTip, 0.52 + 0.30 * vInstanceSeed);
    float crownLight = saturate(vAO * 0.56 + N.y * 0.24 + tuftRelief * 0.30);
    albedo = mix(shadowLeaf, mix(midLeaf, sunlitLeaf, smoothstep(0.35, 0.88, crownLight)), smoothstep(0.18, 0.78, crownLight));
    isFlora = 1.0;
  } else if (uSurfaceKind < 2.5) {
    // Giant fern: deeper emerald/jade contrast against meadow grass + darker central rachis
    float rachisMask = smoothstep(0.06, 0.24, vEdgeMask);
    vec3 fernCore = mix(colFernEmerald * 0.85, colFernJade, smoothstep(0.10, 0.75, vFrondT));
    vec3 fernEdge = mix(colFernJade, colFernTip, smoothstep(0.30, 0.92, vFrondT) * (0.55 + 0.45 * vEdgeMask));
    albedo = mix(colFernEmerald * 0.78, mix(fernCore, fernEdge, 0.35 + 0.65 * vEdgeMask), rachisMask);
    albedo *= mix(0.90, 1.10, vInstanceSeed);
    isFlora = 1.0;
  } else {
    // Stratified craggy mossy boulder with mineral relief & irregular moss patches
    float rockStrata = fbm2D(vec2((vWorldPos.x + vWorldPos.z) * 0.45, vWorldPos.y * 2.15));
    float rockDetail = fbm2D(vWorldPos.xz * 1.55 + vec2(vWorldPos.y * 1.25));
    vec3 rockBase = mix(colRiverSlate * 0.82, colRockOchre, smoothstep(0.30, 0.70, rockStrata));
    rockBase = mix(rockBase, colAlpineStone * 0.92, smoothstep(0.56, 0.84, rockDetail) * 0.42);
    float mossPatch = fbm2D(vWorldPos.xz * 0.68 + vec2(vWorldPos.y * 0.38));
    float altDry = smoothstep(14.0, 58.0, vWorldPos.y);
    float mossThresh = mix(0.56, 0.80, altDry);
    float topMoss = smoothstep(mossThresh, mossThresh + 0.24, N.y + (mossPatch - 0.48) * 0.48) * mix(0.86, 0.40, altDry);
    vec3 mossColor = mix(colMossDeep, colMeadowOlive, smoothstep(0.32, 0.76, mossPatch));
    N = normalize(N + vec3((rockDetail - 0.5) * 0.32, (rockStrata - 0.5) * 0.24, (rockDetail - 0.5) * 0.32) * (1.0 - topMoss * 0.75));
    albedo = mix(rockBase, mossColor, topMoss * 0.90);
    float shoreWet = 1.0 - smoothstep(-0.05, 0.65, vWorldPos.y - uWaterLevel);
    albedo *= mix(1.0, 0.68, shoreWet * 0.82);
    isFlora = topMoss;
  }

  float sunVis = smoothstep(-0.08, 0.02, uSunDir.y);
  float nightFactor = 1.0 - sunVis;
  float lowSun = 1.0 - smoothstep(0.05, 0.45, uSunDir.y);

  vec3 nightTint = vec3(max(luma(albedo), 0.02)) * vec3(0.45, 0.72, 1.05);
  albedo = mix(albedo, nightTint, nightFactor * isFlora * 0.62);

  float ndl = dot(N, uSunDir);
  float sunWrap = saturate((ndl + 0.40) / 1.40);
  float sunLuma = max(luma(uSunColor), 1e-4);
  vec3 sunGoldenFlora = vec3(sunLuma) * vec3(1.00, 1.12, 0.58);
  vec3 balancedSunColor = mix(uSunColor, sunGoldenFlora, lowSun * 0.40 * isFlora);
  vec3 directSun = balancedSunColor * min(uSunIntensity, 2.35) * sunWrap * sunVis * 0.76;

  float frondTransmit = 0.0;
  if (isFern && !gl_FrontFacing) {
    float topSun = saturate((dot(N_raw, uSunDir) + 0.32) / 1.32);
    frondTransmit = topSun * (0.34 + 0.22 * vFrondT);
  }
  vec3 fernTransmitLight = balancedSunColor * min(uSunIntensity, 2.2) * frondTransmit * sunVis * 0.72;

  float sssWeight = (uSurfaceKind > 0.5 && uSurfaceKind < 1.5) ? 0.30 : ((uSurfaceKind >= 1.5 && uSurfaceKind < 2.5) ? 0.26 : 0.0);
  float backLight = safePow(saturate(dot(-V, uSunDir)), 2.8);
  float rimLight = safePow(1.0 - saturate(dot(N, V)), 2.6) * 0.35;
  vec3 sssGlow = balancedSunColor * min(uSunIntensity, 2.0) * (backLight + rimLight * sunWrap) * sunVis * sssWeight;

  float moonWrap = saturate((dot(N, uMoonDir) + 0.20) / 1.20);
  float moonVis = smoothstep(-0.05, 0.25, uMoonDir.y) * (1.0 - sunVis * 0.85);
  float moonRim = safePow(1.0 - saturate(dot(N, V)), 3.2) * 0.14;
  vec3 directMoon = colMoonSilver * (moonWrap * 0.16 + moonRim) * moonVis;

  float shadowSide = 1.0 - sunWrap * sunVis;
  float effectiveShadow = shadowSide * (1.0 - frondTransmit * 0.65);
  vec3 coolShadowBase = mix(uShadowTintColor, colKappaIndigo, 0.44 * sunVis);
  coolShadowBase = mix(coolShadowBase, colKappaViolet, 0.34);
  coolShadowBase = mix(coolShadowBase, colKappaTwilight, smoothstep(20.0, 140.0, vWorldPos.y) * 0.38);

  vec3 shadowAlbedo = mix(albedo, albedo * vec3(0.86, 0.98, 1.34), effectiveShadow * 0.42 * (1.0 - nightFactor));
  float skyHemi = (isFern && !gl_FrontFacing)
    ? 0.56
    : (uSurfaceKind < 0.5 ? (0.74 + 0.26 * max(N.y, -0.35)) : (0.64 + 0.36 * N.y));
  vec3 skyFill = uAmbientSkyColor * skyHemi * mix(0.55, 0.68, sunVis);
  vec3 shadowFill = coolShadowBase * mix(0.78, 0.98, sunVis) + uAmbientSkyColor * (0.16 * sunVis);
  vec3 ambientLight = mix(skyFill, shadowFill, effectiveShadow * 0.62);
  ambientLight += uAmbientSkyColor * (0.14 * lowSun * sunVis) + coolShadowBase * (0.18 * nightFactor);

  // Lift bark shadow floor into rich Kappa cool indigo/violet + sunlit meadow ground bounce
  float aoFloor = uSurfaceKind < 0.5 ? 0.62 : 0.42;
  float ao = clamp(vAO, aoFloor, 1.0);
  vec3 litColor = shadowAlbedo * (directSun * mix(0.74, 1.0, ao) + directMoon * ao + ambientLight * ao) + albedo * (sssGlow + fernTransmitLight) * ao;
  if (uSurfaceKind < 0.5) {
    vec3 groundBounceColor = mix(colMeadowOlive, colGoldenTip, 0.30);
    vec3 barkBounce = albedo * groundBounceColor * min(uSunIntensity, 2.0) * saturate(-N.y * 0.65 + 0.35) * sunVis * 0.24;
    litColor += coolShadowBase * shadowSide * (0.085 * sunVis + 0.018 * nightFactor) + barkBounce * ao;
  }

  // Bounded daytime radiance (< 0.96) so foliage never falsely triggers BloomEffect (1.05)
  float peakL = luma(litColor);
  if (peakL > 0.95) {
    litColor *= 0.95 / peakL;
  }

  vec3 fogged = applyAtmosphericFog(litColor, vWorldPos, cameraPosition);
  gl_FragColor = vec4(max(fogged, vec3(0.0)), 1.0);
}
