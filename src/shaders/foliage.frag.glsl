#include "./common.glsl"
#include "./fog.glsl"

uniform float uSurfaceKind;
uniform float uArchetype;

varying vec3 vWorldPos;
varying vec3 vNormal;
varying float vAO;
varying float vEdgeMask;
varying float vLocalY;
varying float vInstanceSeed;
varying float vFadeAlpha;
varying float vFrondT;

void main() {
#ifdef FOLIAGE_ALPHA_CUTOUT
  if (vFadeAlpha < 0.05) {
    discard;
  }

  // Smooth organic pinnae shaping for giant ferns (uSurfaceKind == 2.0)
  if (uSurfaceKind > 1.5 && uSurfaceKind < 2.5) {
    float pinnaWave = abs(sin(vFrondT * 40.0));
    float pinnaShape = safePow(pinnaWave, 0.48);
    float frondTaper = 1.0 - smoothstep(0.84, 1.0, vFrondT);
    float allowedWidth = mix(0.16, 0.96, pinnaShape) * mix(0.35, 1.0, frondTaper);
    if (vEdgeMask > allowedWidth) {
      discard;
    }
  }
#endif

  vec3 N_raw = normalize(vNormal);
  bool isFern = (uSurfaceKind > 1.5 && uSurfaceKind < 2.5);
  vec3 N = gl_FrontFacing ? N_raw : -N_raw;
  vec3 viewVec = cameraPosition - vWorldPos;
  float camDist = length(viewVec);
  vec3 V = camDist > 1e-4 ? viewVec / camDist : vec3(0.0, 1.0, 0.0);

  // Vibrant illustrated Kappa foliage & boulder palette
  vec3 colShadowTeal = srgbToLinear(vec3(0.0471, 0.2118, 0.2196));      // #0C3638 deep cool teal-emerald
  vec3 colRootMidnight = srgbToLinear(vec3(0.0510, 0.1333, 0.1608));    // #0D2229 velvety midnight-teal
  vec3 colEmerald = srgbToLinear(vec3(0.1804, 0.5608, 0.2431));         // #2E8F3E lush vibrant emerald
  vec3 colFernJade = srgbToLinear(vec3(0.1569, 0.4902, 0.2667));        // #287D44 rich fern emerald-jade
  vec3 colChartreuse = srgbToLinear(vec3(0.7098, 0.9020, 0.2392));      // #B5E63D electric sunlit chartreuse-gold
  vec3 colWillowSage = srgbToLinear(vec3(0.2431, 0.6000, 0.3451));      // #3E9958 soft willow sage-jade
  vec3 colWillowLime = srgbToLinear(vec3(0.5569, 0.8510, 0.2824));      // #8ED948 luminous willow curtain lime
  vec3 colAlpineDeep = srgbToLinear(vec3(0.0784, 0.2902, 0.2392));      // #144A3D deep spruce-viridian
  vec3 colAlpineBlue = srgbToLinear(vec3(0.1412, 0.4314, 0.3529));      // #246E5A cool alpine blue-pine
  vec3 colAlpineTip = srgbToLinear(vec3(0.2706, 0.6588, 0.4314));       // #45A86E crisp sunlit cypress tip
  vec3 colBlossomCoral = srgbToLinear(vec3(0.9686, 0.5490, 0.6353));    // #F78CA2 warm coral-pink blossom
  vec3 colBlossomCream = srgbToLinear(vec3(0.9882, 0.9098, 0.8353));    // #FCE8D5 sakura ivory-cream
  vec3 colBlossomGold = srgbToLinear(vec3(0.9608, 0.7804, 0.4196));     // #F5C76B golden-apricot blossom
  vec3 colBlossomShadow = srgbToLinear(vec3(0.3216, 0.1451, 0.2824));   // #522548 painterly blossom shadow pocket
  vec3 colBarkUmber = srgbToLinear(vec3(0.3490, 0.2431, 0.1882));       // #593E30 rich painted bark umber
  vec3 colBarkOchre = srgbToLinear(vec3(0.5490, 0.3922, 0.2824));       // #8C6448 warm sunlit bark ridge
  vec3 colBarkSilver = srgbToLinear(vec3(0.6000, 0.5490, 0.5216));      // #998C85 smooth pale blossom-grove bark
  vec3 colCobaltSlate = srgbToLinear(vec3(0.1451, 0.2667, 0.4392));     // #254470 cool painted cerulean/cobalt-slate
  vec3 colIndigoRock = srgbToLinear(vec3(0.1137, 0.1725, 0.3294));      // #1D2C54 deep rock shadow plane
  vec3 colSandstoneOchre = srgbToLinear(vec3(0.7882, 0.5098, 0.3216));  // #C98252 warm sunlit sandstone/ochre
  vec3 colShadowIndigo = srgbToLinear(vec3(0.0745, 0.1490, 0.2588));    // #132642 chiaroscuro indigo
  vec3 colShadowViolet = srgbToLinear(vec3(0.1098, 0.1059, 0.2706));    // #1C1B45 chiaroscuro violet
  vec3 colMoonSilver = srgbToLinear(vec3(0.7843, 0.8627, 0.9490));      // #C8DCF2 moonlight silver-cyan

  vec3 albedo = colEmerald;
  float isFlora = 1.0;
  float brushTerm = 0.5;
  float isBlossomHue = 0.0;

  if (uSurfaceKind < 0.5) {
    // Sculpted ancient bark tinted per archetype + emerald root moss
    float barkBrush = kappaBrushPatch(vec2((vWorldPos.x + vWorldPos.z) * 1.1, vWorldPos.y * 0.45));
    brushTerm = barkBrush;
    vec3 barkDark = colBarkUmber;
    vec3 barkLight = colBarkOchre;
    if (uArchetype > 1.5 && uArchetype < 2.5) {
      barkDark = colBarkUmber * 0.82;
      barkLight = mix(colBarkOchre, colSandstoneOchre, 0.35);
    } else if (uArchetype >= 2.5) {
      barkDark = mix(colBarkUmber, colBarkSilver, 0.42);
      barkLight = colBarkSilver * 1.10;
    }
    albedo = mix(barkDark, barkLight, smoothstep(0.28, 0.72, barkBrush));
    float rootMoss = (1.0 - smoothstep(0.35, 2.8, vLocalY)) * smoothstep(0.26, 0.68, N.y + barkBrush * 0.42);
    albedo = mix(albedo, colEmerald * 0.78, rootMoss * 0.88);
    isFlora = 0.28;
  } else if (uSurfaceKind < 1.5) {
    float canopyDab = kappaBrushPatch(vWorldPos.xz * 0.32 + vec2(vWorldPos.y * 0.28));
    brushTerm = canopyDab;
    N = normalize(N + vec3((canopyDab - 0.5) * 0.22, (canopyDab - 0.5) * 0.14, (canopyDab - 0.5) * 0.22));
    float crownLight = saturate(vAO * 0.54 + N.y * 0.26 + canopyDab * 0.28);

    if (uArchetype < 0.5) {
      // Archetype 0: Broad Ancient Hearthwood / Oak
      vec3 deepPocket = mix(colRootMidnight, colShadowTeal, 0.68);
      vec3 midLeaf = mix(colShadowTeal * 1.35, colEmerald, 0.74);
      vec3 sunlitLeaf = mix(colEmerald, colChartreuse, 0.58 + 0.34 * vInstanceSeed);
      albedo = mix(deepPocket, mix(midLeaf, sunlitLeaf, smoothstep(0.36, 0.80, crownLight)), smoothstep(0.14, 0.66, crownLight));
    } else if (uArchetype < 1.5) {
      // Archetype 1: Graceful Weeping Willow (luminous sage & hanging lime curtains)
      vec3 deepPocket = mix(colRootMidnight, colShadowTeal, 0.75);
      vec3 midLeaf = mix(colShadowTeal * 1.30, colWillowSage, 0.78);
      vec3 sunlitLeaf = mix(colWillowSage, colWillowLime, 0.54 + 0.36 * vInstanceSeed);
      albedo = mix(deepPocket, mix(midLeaf, sunlitLeaf, smoothstep(0.32, 0.78, crownLight)), smoothstep(0.14, 0.64, crownLight));
      if (vEdgeMask > 0.72) {
        albedo = mix(colWillowSage * 0.92, colWillowLime * 1.05, smoothstep(0.25, 0.85, vAO * 0.6 + canopyDab * 0.4));
      }
    } else if (uArchetype < 2.5) {
      // Archetype 2: Tall Alpine Spire / Cypress-Pine
      vec3 deepPocket = mix(colRootMidnight, colAlpineDeep, 0.72);
      vec3 midLeaf = mix(colAlpineDeep, colAlpineBlue, 0.72);
      vec3 sunlitLeaf = mix(colAlpineBlue, colAlpineTip, 0.58 + 0.34 * vInstanceSeed);
      albedo = mix(deepPocket, mix(midLeaf, sunlitLeaf, smoothstep(0.36, 0.82, crownLight)), smoothstep(0.16, 0.68, crownLight));
    } else {
      // Archetype 3: Flowering Blossom Grove Tree (coral-pink, cream & golden blossoms)
      isBlossomHue = 1.0;
      vec3 blossomMain = vInstanceSeed < 0.44
        ? colBlossomCoral
        : (vInstanceSeed < 0.78 ? colBlossomCream : colBlossomGold);
      vec3 deepPocket = mix(colBlossomShadow, blossomMain * 0.48, 0.46);
      vec3 midBlossom = mix(blossomMain * 0.82, blossomMain, 0.72);
      vec3 litBlossom = mix(blossomMain, colBlossomCream * 1.08, 0.42);
      albedo = mix(deepPocket, mix(midBlossom, litBlossom, smoothstep(0.36, 0.80, crownLight)), smoothstep(0.14, 0.66, crownLight));
    }
    isFlora = 1.0;
  } else if (uSurfaceKind < 2.5) {
    // Giant fern & broadleaf fern rosette
    brushTerm = vFrondT;
    float rachisMask = smoothstep(0.06, 0.24, vEdgeMask);
    vec3 fernCore = mix(colShadowTeal * 1.25, colFernJade, smoothstep(0.10, 0.72, vFrondT));
    vec3 fernEdge = mix(colEmerald, colChartreuse, smoothstep(0.28, 0.90, vFrondT) * (0.50 + 0.50 * vEdgeMask));
    albedo = mix(colShadowTeal, mix(fernCore, fernEdge, 0.35 + 0.65 * vEdgeMask), rachisMask);
    albedo *= mix(0.92, 1.12, vInstanceSeed);
    isFlora = 1.0;
  } else if (uSurfaceKind < 3.5) {
    // Painted Kappa boulder: cool cobalt-slate shadow planes vs warm sandstone/ochre + emerald moss caps
    float rockPlane = kappaBrushPatch(vec2((vWorldPos.x + vWorldPos.z) * 0.28, vWorldPos.y * 0.85));
    brushTerm = rockPlane;
    float sunFacingRock = smoothstep(-0.05, 0.52, dot(N, uSunDir));
    vec3 coolStone = mix(colIndigoRock, colCobaltSlate * 1.18, smoothstep(0.28, 0.72, rockPlane));
    vec3 warmStone = mix(colCobaltSlate * 0.95, colSandstoneOchre, smoothstep(0.30, 0.74, rockPlane));
    vec3 rockBase = mix(coolStone, warmStone, sunFacingRock * smoothstep(-0.06, 0.05, uSunDir.y) * 0.82);

    float mossPatch = kappaBrushPatch(vWorldPos.xz * 0.42 + vec2(vWorldPos.y * 0.25));
    float altDry = smoothstep(14.0, 58.0, vWorldPos.y);
    float mossThresh = mix(0.48, 0.76, altDry);
    float topMoss = smoothstep(mossThresh, mossThresh + 0.22, N.y + (mossPatch - 0.48) * 0.46) * mix(0.92, 0.45, altDry);
    vec3 mossColor = mix(colShadowTeal * 1.35, mix(colEmerald, colChartreuse, 0.38), smoothstep(0.28, 0.74, mossPatch));
    N = normalize(N + vec3((rockPlane - 0.5) * 0.24, (rockPlane - 0.5) * 0.16, (rockPlane - 0.5) * 0.24) * (1.0 - topMoss * 0.75));
    albedo = mix(rockBase, mossColor, topMoss * 0.92);
    float shoreWet = 1.0 - smoothstep(-0.05, 0.65, vWorldPos.y - uWaterLevel);
    albedo *= mix(1.0, 0.65, shoreWet * 0.82);
    isFlora = topMoss;
  } else {
    // uSurfaceKind == 4.0: Woodland & Flowering Shrubs (leafy emerald dome + vibrant flower tufts where vEdgeMask > 0.65)
    float shrubDab = kappaBrushPatch(vWorldPos.xz * 0.65 + vec2(vWorldPos.y * 0.45));
    brushTerm = shrubDab;
    float lightTerm = saturate(vAO * 0.55 + N.y * 0.25 + shrubDab * 0.25);
    vec3 leafCol = mix(
      mix(colRootMidnight, colShadowTeal, 0.75),
      mix(colFernJade, colChartreuse, 0.36 + 0.28 * vInstanceSeed),
      smoothstep(0.20, 0.78, lightTerm)
    );
    vec3 flowerTint = vInstanceSeed < 0.36
      ? colBlossomCoral
      : (vInstanceSeed < 0.70 ? srgbToLinear(vec3(0.6863, 0.5098, 0.9804)) : colBlossomGold);
    float flowerMask = smoothstep(0.62, 0.82, vEdgeMask);
    albedo = mix(leafCol, flowerTint, flowerMask);
    isBlossomHue = flowerMask;
    isFlora = 1.0;
  }

  float sunVis = smoothstep(-0.08, 0.03, uSunDir.y);
  float nightFactor = 1.0 - sunVis;
  float lowSun = 1.0 - smoothstep(0.06, 0.46, uSunDir.y);

  vec3 nightTint = vec3(max(luma(albedo), 0.02)) * mix(vec3(0.36, 0.76, 1.16), vec3(0.58, 0.68, 1.14), isBlossomHue);
  albedo = mix(albedo, nightTint, nightFactor * isFlora * mix(0.64, 0.46, isBlossomHue));

  // ULTRA-DRAMATIC Kappa 4-band cel-painterly lighting
  float ndl = dot(N, uSunDir);
  float celSun = kappaCelRamp(ndl + (isFlora * 0.08), brushTerm);

  float sunLuma = max(luma(uSunColor), 1e-4);
  vec3 sunGoldenFlora = vec3(sunLuma) * mix(vec3(1.06, 1.18, 0.46), vec3(1.12, 1.02, 0.88), isBlossomHue);
  vec3 balancedSunColor = mix(uSunColor, sunGoldenFlora, (0.28 + 0.42 * lowSun) * isFlora);
  vec3 directSun = balancedSunColor * min(uSunIntensity, 2.80) * celSun * sunVis * 0.98;

  float frondTransmit = 0.0;
  if (isFern && !gl_FrontFacing) {
    float topSun = saturate((dot(N_raw, uSunDir) + 0.32) / 1.32);
    frondTransmit = topSun * (0.42 + 0.28 * vFrondT);
  }
  vec3 fernTransmitLight = balancedSunColor * min(uSunIntensity, 2.40) * frondTransmit * sunVis * 0.82;

  // Strong luminous backlit canopy, shrub & fern SSS rim glow
  float sssWeight = (uSurfaceKind > 0.5 && uSurfaceKind < 1.5)
    ? 0.52
    : ((uSurfaceKind >= 1.5 && uSurfaceKind < 2.5) ? 0.46 : (uSurfaceKind >= 3.5 ? 0.40 : 0.0));
  float backLight = safePow(saturate(dot(-V, uSunDir)), 2.2);
  float rimEdge = kappaRimOutline(N, V, uSunDir, 0.20, 0.14);
  vec3 sssGlow = balancedSunColor * min(uSunIntensity, 2.35) * (backLight * 0.85 + rimEdge * 0.72) * sunVis * sssWeight;

  float moonCel = kappaCelRamp(dot(N, uMoonDir), brushTerm);
  float moonVis = smoothstep(-0.05, 0.24, uMoonDir.y) * (1.0 - sunVis * 0.86);
  float moonRim = kappaRimOutline(N, V, uMoonDir, 0.18, 0.14) * 0.28;
  vec3 directMoon = colMoonSilver * (moonCel * 0.24 + moonRim) * moonVis;

  float shadowSide = 1.0 - celSun * sunVis;
  float effectiveShadow = shadowSide * (1.0 - frondTransmit * 0.65);
  vec3 deepShadow = mix(colRootMidnight, colShadowIndigo, 0.54);
  deepShadow = mix(deepShadow, colShadowViolet, 0.36 + 0.26 * lowSun);
  deepShadow = mix(deepShadow, uShadowTintColor * 1.32, 0.38);

  vec3 shadowAlbedo = mix(albedo, albedo * mix(vec3(0.60, 0.94, 1.48), vec3(0.76, 0.68, 1.30), isBlossomHue), effectiveShadow * 0.56 * (1.0 - nightFactor));
  float skyHemi = (isFern && !gl_FrontFacing)
    ? 0.52
    : (uSurfaceKind < 0.5 ? (0.62 + 0.38 * max(N.y, -0.35)) : (0.50 + 0.50 * N.y));
  vec3 skyFill = uAmbientSkyColor * skyHemi * mix(0.32, 0.46, sunVis);
  vec3 shadowFill = deepShadow * mix(0.76, 1.02, sunVis) + uAmbientSkyColor * (0.08 * sunVis);
  vec3 ambientLight = mix(skyFill, shadowFill, effectiveShadow * 0.78);
  ambientLight += uAmbientSkyColor * (0.08 * lowSun * sunVis) + deepShadow * (0.24 * nightFactor);

  float aoFloor = uSurfaceKind < 0.5 ? 0.54 : 0.36;
  float ao = clamp(vAO, aoFloor, 1.0);
  vec3 litColor = shadowAlbedo * (directSun * mix(0.74, 1.0, ao) + directMoon * ao + ambientLight * ao) +
    mix(albedo, colChartreuse, 0.28 * isFlora * (1.0 - isBlossomHue)) * (sssGlow + fernTransmitLight) * ao;
  if (uSurfaceKind < 0.5) {
    vec3 groundBounceColor = mix(colEmerald, colChartreuse, 0.34);
    vec3 barkBounce = albedo * groundBounceColor * min(uSunIntensity, 2.2) * saturate(-N.y * 0.65 + 0.35) * sunVis * 0.22;
    litColor += deepShadow * shadowSide * (0.08 * sunVis + 0.02 * nightFactor) + barkBounce * ao;
  }

  float peakL = luma(litColor);
  if (peakL > 0.96) {
    litColor *= 0.96 / peakL;
  }

  vec3 fogged = applyAtmosphericFog(litColor, vWorldPos, cameraPosition);
  gl_FragColor = vec4(max(fogged, vec3(0.0)), 1.0);
}
