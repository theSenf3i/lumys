#include "./common.glsl"
#include "./fog.glsl"

uniform float uTreeBaseY;

varying vec3 vWorldPos;
varying vec3 vNormal;
varying vec2 vUv;
varying float vVeinMask;
varying float vTreeProgress;
varying vec4 vTreeMeta;

vec3 applySkyMonumentFog(
  vec3 color,
  vec3 worldPos,
  vec3 camPos,
  float glowProtection
) {
  vec3 ray = worldPos - camPos;
  float dist = length(ray);
  if (dist < 1e-4) {
    return color;
  }
  vec3 rayDir = ray / dist;

  float safeCamY = camPos.y < uWaterLevel
    ? uWaterLevel + abs(camPos.y - uWaterLevel)
    : camPos.y;

  // Elevation blend: ground roots (y <= 45m) integrate seamlessly into Stage 8 valley fog;
  // upper sky-boughs (y > 45m) stay ethereally visible arching across clouds & sky.
  float elevMask = smoothstep(45.0, 128.0, worldPos.y);
  float avgElev = 0.5 * (safeCamY + worldPos.y);
  float altClear = 1.0 - mix(0.28, 0.72, elevMask) * smoothstep(32.0, 220.0, avgElev);
  float distRamp = smoothstep(38.0, mix(210.0, 420.0, elevMask), dist);
  float distOpticalDepth = dist * max(uFogDensity, 0.0011) * mix(1.45, 0.56, elevMask) * altClear * distRamp;

  float fogFalloff = 0.085;
  float y0 = max(safeCamY - uHeightFogBase, -6.0);
  float y1 = max(worldPos.y - uHeightFogBase, -6.0);
  float dyA = (y1 - y0) * fogFalloff;
  float heightAvg = abs(dyA) > 1e-3
    ? (exp(-fogFalloff * y0) - exp(-fogFalloff * y1)) / dyA
    : exp(-fogFalloff * y0) * (1.0 - 0.5 * dyA);

  float mistRamp = smoothstep(36.0, 195.0, dist);
  float basinMask = 1.0 - smoothstep(18.0, 44.0, worldPos.y);
  float valleyMistDepth = min(
    uHeightFogDensity * max(heightAvg, 0.0) * dist * mistRamp * (0.040 + 0.018 * basinMask),
    0.85
  ) * (1.0 - elevMask * 0.78);

  float baseFog = saturate(1.0 - exp(-(distOpticalDepth + valleyMistDepth)));

  float farStart = mix(220.0, 680.0, elevMask);
  float farEnd = mix(420.0, 1850.0, elevMask);
  float farRamp = smoothstep(farStart, farEnd, dist);
  float farClosure = mix(farRamp * farRamp, farRamp, 0.50) * mix(1.0, 0.48, elevMask);
  float fogFactor = saturate(max(baseFog, farClosure));

  // Keep luminous sap veins & glowing canopy curtains readable against distant dusk/night sky
  float maxVeil = mix(1.0, mix(0.54, 0.26, glowProtection), elevMask);
  fogFactor = min(fogFactor, maxVeil);

  vec3 horizonTarget = computeFogScatterColor(rayDir);
  vec3 kappaCoolFog = computeKappaCoolFog();
  float lowSunHorizon = smoothstep(-0.10, 0.04, uSunDir.y) * (1.0 - smoothstep(0.18, 0.52, uSunDir.y));
  float coolShiftWeight = lowSunHorizon * saturate((uFogColor.r - uFogColor.b) * 2.2);
  float sunVisScatter = smoothstep(-0.10, 0.12, uSunDir.y);
  float sunCone = safePow(saturate(dot(rayDir, uSunDir)), 7.5) * sunVisScatter;
  float ridgeCoolBlend = (1.0 - sunCone) * elevMask * mix(0.28, 0.52, coolShiftWeight) * (1.0 - farClosure);
  vec3 scatterColor = mix(horizonTarget, kappaCoolFog, ridgeCoolBlend);

  return mix(scatterColor, color, 1.0 - fogFactor);
}

void main() {
  vec3 N_raw = normalize(vNormal);
  vec3 N = gl_FrontFacing ? N_raw : -N_raw;
  vec3 viewVec = cameraPosition - vWorldPos;
  float camDist = length(viewVec);
  vec3 V = camDist > 1e-4 ? viewVec / camDist : vec3(0.0, 1.0, 0.0);

  float partKind = vTreeMeta.x;
  float vertAO = vTreeMeta.y;
  float seed = vTreeMeta.w;

  vec3 colRootMidnight = srgbToLinear(vec3(0.0510, 0.1333, 0.1608));   // #0D2229
  vec3 colShadowTeal = srgbToLinear(vec3(0.0471, 0.2118, 0.2196));     // #0C3638
  vec3 colEmerald = srgbToLinear(vec3(0.1804, 0.5608, 0.2431));        // #2E8F3E
  vec3 colChartreuse = srgbToLinear(vec3(0.7098, 0.9020, 0.2392));     // #B5E63D
  vec3 colBarkUmber = srgbToLinear(vec3(0.2784, 0.1922, 0.1569));      // #473128 deep ancient hearthwood
  vec3 colBarkOchre = srgbToLinear(vec3(0.5647, 0.4275, 0.3294));      // #906D54 sunlit silver-ochre bark
  vec3 colBarkSilver = srgbToLinear(vec3(0.4902, 0.4863, 0.5451));     // #7D7C8B high sky-bough patina
  vec3 colBlossomCoral = srgbToLinear(vec3(0.9725, 0.5686, 0.5333));   // #F89188 warm coral-blossom
  vec3 colBlossomCream = srgbToLinear(vec3(0.9804, 0.9216, 0.7882));   // #FAEBCA cream ivory blossom
  vec3 colBlossomGold = srgbToLinear(vec3(0.9608, 0.8118, 0.4196));    // #F5CF6B sunlit gold
  vec3 colVeinCyan = srgbToLinear(vec3(0.2980, 0.9098, 0.7843));       // #4CE8C8 cyan-emerald sap
  vec3 colVeinGold = srgbToLinear(vec3(0.9608, 0.8118, 0.4196));       // #F5CF6B sunlit gold sap
  vec3 colVeinViolet = srgbToLinear(vec3(0.5412, 0.4863, 1.0000));     // #8A7CFF spirit violet sap
  vec3 colShadowIndigo = srgbToLinear(vec3(0.0745, 0.1490, 0.2588));   // #132642
  vec3 colShadowViolet = srgbToLinear(vec3(0.1098, 0.1059, 0.2706));   // #1C1B45
  vec3 colMoonSilver = srgbToLinear(vec3(0.7843, 0.8627, 0.9490));     // #C8DCF2

  vec3 albedo = colBarkUmber;
  float isFlora = 1.0;
  float brushTerm = 0.5;
  float sssWeight = 0.0;

  if (partKind < 0.5) {
    // Ancient gnarled World Tree bark, moss-covered roots, and silvered sky-boughs
    vec2 barkUV = vec2(vUv.x * 16.0, vTreeProgress * 22.0);
    float barkBrush = kappaBrushPatch(barkUV * 0.55 + vec2(vWorldPos.x + vWorldPos.z) * 0.05);
    float furrow = fbm2D(vec2(vUv.x * 24.0 + sin(vTreeProgress * 8.0) * 1.4, vTreeProgress * 14.0));
    brushTerm = mix(barkBrush, furrow, 0.42);
    vec3 highBark = mix(colBarkUmber * 1.15, colBarkSilver, smoothstep(0.45, 0.95, vTreeProgress));
    albedo = mix(colBarkUmber, mix(colBarkOchre, highBark, smoothstep(0.38, 0.88, vTreeProgress)), smoothstep(0.28, 0.74, brushTerm));
    float relRootY = vWorldPos.y - uTreeBaseY;
    float rootMoss = (1.0 - smoothstep(2.0, 28.0, relRootY)) * smoothstep(0.18, 0.66, N.y + barkBrush * 0.40);
    albedo = mix(albedo, colEmerald * 0.82, rootMoss * 0.86);
    isFlora = 0.24 + rootMoss * 0.45;
  } else if (partKind < 1.5) {
    // Monumental sky-bough painterly leaf clouds
    float canopyDab = kappaBrushPatch(vWorldPos.xz * 0.08 + vec2(vWorldPos.y * 0.07));
    brushTerm = canopyDab;
    N = normalize(N + vec3((canopyDab - 0.5) * 0.22, (canopyDab - 0.5) * 0.14, (canopyDab - 0.5) * 0.22));
    vec3 deepPocket = mix(colRootMidnight, colShadowTeal, 0.70);
    vec3 midLeaf = mix(colShadowTeal * 1.35, colEmerald, 0.76);
    vec3 sunlitLeaf = mix(colEmerald, colChartreuse, 0.48 + 0.36 * seed);
    float crownLight = saturate(vertAO * 0.54 + N.y * 0.28 + canopyDab * 0.26);
    albedo = mix(deepPocket, mix(midLeaf, sunlitLeaf, smoothstep(0.34, 0.80, crownLight)), smoothstep(0.14, 0.66, crownLight));
    sssWeight = 0.56;
  } else if (partKind < 2.5) {
    // Canopy luminous blossoms
    float dab = kappaBrushPatch(vWorldPos.xz * 0.25 + vec2(seed * 7.0));
    brushTerm = dab;
    vec3 blossomTint = seed < 0.38 ? colBlossomCoral : (seed < 0.74 ? colBlossomCream : colBlossomGold);
    albedo = mix(colBlossomCoral * 0.82, blossomTint * 1.08, smoothstep(0.24, 0.78, dab * 0.5 + vertAO * 0.5));
    sssWeight = 0.65;
  } else {
    // Hanging Pandoran curtains & glowing willow tendrils
    float lenT = saturate(vUv.y);
    brushTerm = kappaBrushPatch(vec2(vUv.x * 4.0 + seed * 10.0, lenT * 6.0));
    vec3 baseCurtain = mix(colShadowTeal * 1.35, colEmerald, smoothstep(0.1, 0.55, brushTerm));
    vec3 tipCurtain = mix(colVeinCyan, colVeinViolet, smoothstep(0.35, 0.95, seed));
    albedo = mix(baseCurtain, tipCurtain, smoothstep(0.35, 0.98, lenT) * 0.75);
    sssWeight = 0.62;
  }

  float sunVis = smoothstep(-0.08, 0.03, uSunDir.y);
  float nightFactor = 1.0 - sunVis;
  float lowSun = 1.0 - smoothstep(0.06, 0.46, uSunDir.y);

  vec3 nightTint = vec3(max(luma(albedo), 0.024)) * vec3(0.38, 0.76, 1.18);
  albedo = mix(albedo, nightTint, nightFactor * isFlora * 0.58);

  float ndl = dot(N, uSunDir);
  float celSun = kappaCelRamp(ndl + (isFlora * 0.08), brushTerm);
  float sunLuma = max(luma(uSunColor), 1e-4);
  vec3 sunGoldenFlora = vec3(sunLuma) * vec3(1.06, 1.16, 0.52);
  vec3 balancedSunColor = mix(uSunColor, sunGoldenFlora, (0.24 + 0.38 * lowSun) * isFlora);
  vec3 directSun = balancedSunColor * min(uSunIntensity, 2.75) * celSun * sunVis * 0.96;

  float backLight = safePow(saturate(dot(-V, uSunDir)), 2.1);
  float rimEdge = kappaRimOutline(N, V, uSunDir, 0.22, 0.15);
  vec3 sssGlow = balancedSunColor * min(uSunIntensity, 2.30) * (backLight * 0.84 + rimEdge * 0.68) * sunVis * sssWeight;

  float moonCel = kappaCelRamp(dot(N, uMoonDir), brushTerm);
  float moonVis = smoothstep(-0.05, 0.24, uMoonDir.y) * (1.0 - sunVis * 0.86);
  float moonRim = kappaRimOutline(N, V, uMoonDir, 0.20, 0.14) * 0.34;
  vec3 directMoon = colMoonSilver * (moonCel * 0.26 + moonRim) * moonVis;

  float shadowSide = 1.0 - celSun * sunVis;
  vec3 deepShadow = mix(colRootMidnight, colShadowIndigo, 0.52);
  deepShadow = mix(deepShadow, colShadowViolet, 0.38 + 0.24 * lowSun);
  deepShadow = mix(deepShadow, uShadowTintColor * 1.28, 0.36);

  vec3 shadowAlbedo = mix(albedo, albedo * vec3(0.62, 0.94, 1.44), shadowSide * 0.50 * (1.0 - nightFactor));
  float skyHemi = partKind < 0.5 ? (0.60 + 0.40 * max(N.y, -0.35)) : (0.50 + 0.50 * N.y);
  vec3 skyFill = uAmbientSkyColor * skyHemi * mix(0.36, 0.50, sunVis);
  vec3 shadowFill = deepShadow * mix(0.76, 1.04, sunVis) + uAmbientSkyColor * (0.10 * sunVis);
  vec3 ambientLight = mix(skyFill, shadowFill, shadowSide * 0.74);
  ambientLight += uAmbientSkyColor * (0.09 * lowSun * sunVis) + deepShadow * (0.28 * nightFactor);

  float aoFloor = partKind < 0.5 ? 0.50 : 0.38;
  float ao = clamp(vertAO, aoFloor, 1.0);
  vec3 litColor = shadowAlbedo * (directSun * mix(0.74, 1.0, ao) + directMoon * ao + ambientLight * ao)
    + mix(albedo, colChartreuse, 0.24 * isFlora) * sssGlow * ao;

  // Prevent daytime non-emissive bloom blowout
  float peakL = luma(litColor);
  if (peakL > 0.96) {
    litColor *= 0.96 / peakL;
  }

  // Living bioluminescent sap veins & energy pulses traveling upward from roots to sky-boughs
  float harmonicPhase = 0.5 + 0.5 * sin(uTimeOfDay * TWO_PI * 2.0 + uTime * 0.18 + vTreeProgress * 3.1);
  vec3 dayPalette = mix(colVeinGold, colVeinCyan, 0.38 + 0.42 * harmonicPhase);
  vec3 nightPalette = mix(colVeinCyan, colVeinViolet, smoothstep(0.25, 0.85, harmonicPhase));
  vec3 veinColor = mix(dayPalette, nightPalette, smoothstep(0.18, 0.78, uBioluminescence));
  veinColor = mix(veinColor, colVeinGold, lowSun * sunVis * 0.42);

  float glowProtection = 0.0;
  if (partKind < 0.5) {
    float branchDetail = fbm2D(vec2(vUv.x * 14.0 + vTreeProgress * 6.0, vTreeProgress * 18.0));
    float fineVein = 1.0 - smoothstep(0.05, 0.22, abs(branchDetail - 0.5));
    float veinStrength = saturate(vVeinMask * 0.92 + fineVein * smoothstep(0.18, 0.82, vVeinMask) * 0.55);
    float flowWave = 0.5 + 0.5 * sin(vTreeProgress * 20.0 - uTime * 1.45 + branchDetail * 2.8);
    float secondaryPulse = 0.5 + 0.5 * sin(vTreeProgress * 7.5 - uTime * 0.62 + vUv.x * TWO_PI);
    float pulse = 0.42 + 0.58 * safePow(flowWave * 0.72 + secondaryPulse * 0.28, 1.6);
    float timeGlow = mix(0.68, 1.88, smoothstep(0.15, 0.85, uBioluminescence)) + lowSun * sunVis * 0.34;
    litColor += veinColor * veinStrength * pulse * timeGlow;
    glowProtection = veinStrength * 0.85;
  } else if (partKind >= 1.5 && partKind < 2.5) {
    float blossomPulse = 0.75 + 0.25 * sin(uTime * 1.1 + seed * TWO_PI);
    float bioGain = mix(0.28, 1.15, smoothstep(0.16, 0.85, uBioluminescence));
    litColor += mix(colVeinGold, veinColor, 0.55) * bioGain * blossomPulse * (0.45 + 0.55 * vertAO);
    glowProtection = 0.65;
  } else if (partKind >= 2.5) {
    float lenT = saturate(vUv.y);
    float curtainWave = 0.5 + 0.5 * sin(lenT * 9.0 - uTime * 1.35 + seed * TWO_PI);
    float tipGlow = smoothstep(0.28, 0.96, lenT) * (0.55 + 0.45 * curtainWave);
    float bioGain = mix(0.32, 1.45, smoothstep(0.14, 0.82, uBioluminescence));
    litColor += veinColor * tipGlow * bioGain;
    glowProtection = tipGlow * 0.85;
  } else {
    // Subtle canopy underside bioluminescent dappling at night
    float canopyRim = smoothstep(0.55, 0.95, 1.0 - N.y * 0.5) * smoothstep(0.22, 0.85, uBioluminescence);
    litColor += colVeinCyan * canopyRim * 0.24 * (0.5 + 0.5 * sin(vWorldPos.x * 0.08 + uTime * 0.8));
    glowProtection = 0.35;
  }

  vec3 fogged = applySkyMonumentFog(litColor, vWorldPos, cameraPosition, glowProtection);
  gl_FragColor = vec4(max(fogged, vec3(0.0)), 1.0);
}
