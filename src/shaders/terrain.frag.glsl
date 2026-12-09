#include "./common.glsl"
#include "./fog.glsl"

uniform sampler2D uSlopeMap;
uniform sampler2D uMoistureMap;
uniform sampler2D uWaterDepthMap;

varying vec3 vWorldPos;
varying vec3 vNormal;
varying float vCurvature;

float fbm2DPainterly(vec2 p) {
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  float a = noise2D(p);
  float b = noise2D(rot * p * 2.04 + vec2(17.13, 31.71));
  return a * 0.68 + b * 0.32;
}

float triplanarBrush(vec3 p, vec3 triW, float scale, float yStretch) {
  float sum = 0.0;
  if (triW.x > 0.03) {
    sum += kappaBrushPatch(vec2(p.z, p.y * yStretch) * scale) * triW.x;
  }
  if (triW.y > 0.03) {
    sum += kappaBrushPatch(p.xz * scale) * triW.y;
  }
  if (triW.z > 0.03) {
    sum += kappaBrushPatch(vec2(p.x, p.y * yStretch) * scale) * triW.z;
  }
  return sum;
}

void main() {
  vec3 N = normalize(vNormal);
  vec3 viewVec = cameraPosition - vWorldPos;
  float camDist = length(viewVec);
  float camDistXZ = length(vWorldPos.xz - cameraPosition.xz);
  vec3 V = camDist > 1e-4 ? viewVec / camDist : vec3(0.0, 1.0, 0.0);
  bool isReflectionPass = (cameraPosition.y < uWaterLevel) && (uUnderwater < 0.5);

  float edgeDist = max(abs(vWorldPos.x), abs(vWorldPos.z));
  if (edgeDist >= 995.0 || (camDist >= 422.0 && vWorldPos.y < 275.0)) {
    vec3 farCol = uUnderwater > 0.5
      ? computeUnderwaterFogColor(-V)
      : computeFogScatterColor(-V);
    gl_FragColor = vec4(farCol, 1.0);
    return;
  }

  float slope = saturate(sampleTerrainR(uSlopeMap, vWorldPos.xz));
  float moisture = saturate(sampleTerrainR(uMoistureMap, vWorldPos.xz));
  float waterDepth = max(sampleTerrainR(uWaterDepthMap, vWorldPos.xz), 0.0);

  vec3 triW = pow(max(abs(N), vec3(1e-4)), vec3(4.0));
  triW /= max(dot(triW, vec3(1.0)), 1e-5);

  float farPatchGate = isReflectionPass ? 0.0 : (1.0 - smoothstep(220.0, 440.0, camDist));

  // Broad directional gouache/oil painted value patches (zero noisy per-pixel CG grit)
  vec2 warp = farPatchGate > 0.02
    ? vec2(
        noise2D(vWorldPos.xz * 0.0052 + vec2(3.7, 9.1)),
        noise2D(vWorldPos.xz * 0.0052 + vec2(21.4, 5.2))
      ) * farPatchGate
    : vec2(0.0);
  float macroMeadow = fbm2DPainterly(vWorldPos.xz * 0.011 + warp * 1.35);
  float midPatch = farPatchGate > 0.02
    ? mix(macroMeadow, kappaBrushPatch(vWorldPos.xz * 0.038 - warp * 0.55), farPatchGate)
    : macroMeadow;

  // Broad painted brushstroke dabs (clean gouache bands rather than fine high-freq grain)
  float brushFade = isReflectionPass ? 0.0 : (1.0 - smoothstep(32.0, 145.0, camDist));
  float strokePatch = brushFade > 0.01
    ? mix(0.5, kappaBrushPatch(vWorldPos.xz * 0.14 + warp * 0.9), brushFade)
    : 0.5;
  float strokeGroup = smoothstep(0.22, 0.78, strokePatch);

  // Broad Kappa sculpted cliff & mountain planes
  float rockPotential = smoothstep(0.18, 0.42, slope) + smoothstep(95.0, 175.0, vWorldPos.y);
  float rockBroadPlane = rockPotential > 0.01
    ? (farPatchGate > 0.02
        ? mix(
            noise2D(vec2((vWorldPos.x - vWorldPos.z) * 0.014, vWorldPos.y * 0.024)),
            kappaBrushPatch(vec2((vWorldPos.x - vWorldPos.z) * 0.014, vWorldPos.y * 0.024) + warp * 0.45),
            farPatchGate
          )
        : noise2D(vec2((vWorldPos.x - vWorldPos.z) * 0.014, vWorldPos.y * 0.024)))
    : 0.5;
  float closeRockFade = isReflectionPass ? 0.0 : (1.0 - smoothstep(75.0, 260.0, camDist));
  float rockFacet = (rockPotential > 0.01 && closeRockFade > 0.02)
    ? mix(0.5, triplanarBrush(vWorldPos, triW, 0.075, 1.25), closeRockFade)
    : 0.5;

  // Vibrant illustrated Kappa hex palette (sRGB -> linear)
  vec3 colShadowTeal = srgbToLinear(vec3(0.0471, 0.2118, 0.2196));      // #0C3638 deep cool teal-emerald shadow
  vec3 colRootMidnight = srgbToLinear(vec3(0.0510, 0.1333, 0.1608));    // #0D2229 velvety midnight-teal bed
  vec3 colEmerald = srgbToLinear(vec3(0.1804, 0.5608, 0.2431));         // #2E8F3E lush vibrant emerald
  vec3 colMossSoil = srgbToLinear(vec3(0.1412, 0.3686, 0.2157));        // #245E37 lush shaded emerald-moss earth
  vec3 colWarmMeadowEarth = srgbToLinear(vec3(0.2863, 0.4314, 0.2078)); // #496E35 rich mossy olive meadow-soil
  vec3 colReadableShadowTeal = srgbToLinear(vec3(0.1176, 0.2667, 0.3294)); // #1E4454 luminous shaded teal-indigo
  vec3 colChartreuse = srgbToLinear(vec3(0.7098, 0.9020, 0.2392));      // #B5E63D electric sunlit chartreuse-gold
  vec3 colRiverSand = srgbToLinear(vec3(0.5490, 0.4314, 0.2980));       // #8C6E4C warm riverbank earth
  vec3 colCobaltSlate = srgbToLinear(vec3(0.1451, 0.2667, 0.4392));     // #254470 cool painted cerulean/cobalt-slate
  vec3 colIndigoRock = srgbToLinear(vec3(0.1137, 0.1725, 0.3294));      // #1D2C54 deep painted rock shadow plane
  vec3 colAlpineLilac = srgbToLinear(vec3(0.3255, 0.4157, 0.6784));     // #536AAD alpine cerulean-periwinkle
  vec3 colSandstoneOchre = srgbToLinear(vec3(0.7882, 0.5098, 0.3216));  // #C98252 warm sunlit sandstone/ochre
  vec3 colShadowIndigo = srgbToLinear(vec3(0.0745, 0.1490, 0.2588));    // #132642 chiaroscuro indigo fill
  vec3 colShadowViolet = srgbToLinear(vec3(0.1098, 0.1059, 0.2706));    // #1C1B45 chiaroscuro emerald-violet
  vec3 colMoonSilver = srgbToLinear(vec3(0.7843, 0.8627, 0.9490));      // #C8DCF2 moonlight silver-cyan

  // 1. Rich emerald & chartreuse painted meadow vs deep teal-emerald root bed beneath 3D grass
  float patchTone = smoothstep(0.22, 0.78, macroMeadow * 0.58 + midPatch * 0.42);
  float dabStep = smoothstep(0.32, 0.68, patchTone);
  vec3 farMeadow = mix(colMossSoil, colEmerald, 0.38 + 0.62 * dabStep);
  farMeadow = mix(farMeadow, colChartreuse * 0.90, smoothstep(0.52, 0.88, patchTone) * 0.54);
  farMeadow = mix(farMeadow, colMossSoil * 1.05, smoothstep(0.45, 0.88, moisture) * 0.38);

  vec3 nearRootBed = mix(colMossSoil * 0.92, colWarmMeadowEarth, 0.30 + 0.50 * patchTone);
  nearRootBed = mix(nearRootBed, colEmerald * 0.92, strokeGroup * 0.48);
  nearRootBed = mix(nearRootBed, colRiverSand * 0.62, (1.0 - moisture) * (1.0 - strokeGroup) * 0.22);

  float grassFadeDist = mix(106.0, 152.0, uQualityLevel);
  float alpineGrassCutoff = 1.0 - smoothstep(132.0, 172.0, vWorldPos.y);
  float slopeBedMask = 1.0 - smoothstep(0.24, 0.44, slope);
  float grassBedCover = isReflectionPass
    ? 0.0
    : (1.0 - smoothstep(grassFadeDist * 0.44, grassFadeDist * 0.96, camDistXZ)) * alpineGrassCutoff * slopeBedMask;

  vec3 grassBase = mix(farMeadow, nearRootBed, grassBedCover);

  // 2. Wet mossy riverbank & painted shallow bed stones
  float bankZone = smoothstep(1.35, 0.02, vWorldPos.y - uWaterLevel);
  float submergedMask = smoothstep(0.0, 0.28, waterDepth);
  vec3 surfaceAlbedo = grassBase;

  if (bankZone > 0.005 || submergedMask > 0.005) {
    float bankMoisture = smoothstep(0.26, 0.76, moisture);
    vec3 bankColor = mix(colCobaltSlate * 0.92, mix(colMossSoil, colRiverSand * 0.85, 0.35), bankMoisture * smoothstep(0.28, 0.72, midPatch));
    float stoneFade = isReflectionPass ? 0.0 : (1.0 - smoothstep(16.0, 56.0, camDist));
    float pBlend = stoneFade > 0.02
      ? mix(0.5, kappaBrushPatch(vWorldPos.xz * 2.1 + warp * 0.8), stoneFade)
      : 0.5;
    vec3 pebbleColor = mix(
      colIndigoRock,
      mix(colCobaltSlate, colRiverSand, smoothstep(0.38, 0.72, pBlend)),
      smoothstep(0.24, 0.78, pBlend)
    );
    bankColor = mix(bankColor, pebbleColor, (smoothstep(0.28, 0.72, pBlend) * 0.58 + 0.16) * 0.54);
    surfaceAlbedo = mix(surfaceAlbedo, bankColor, bankZone * (0.40 + 0.50 * submergedMask));

    vec3 riverbedColor = mix(pebbleColor * 0.90, colMossSoil * 0.72, smoothstep(0.22, 2.0, waterDepth));
    surfaceAlbedo = mix(surfaceAlbedo, riverbedColor, submergedMask);
  }

  // 3. Sculpted Kappa gouache cliff & mountain planes: cool cobalt-slate shadows vs warm sandstone/ochre lit faces
  float rockMask = smoothstep(0.28, 0.48, slope + (rockBroadPlane - 0.5) * 0.14);
  float planeStep = smoothstep(0.28, 0.46, rockBroadPlane) * 0.55 +
    smoothstep(0.54, 0.72, rockBroadPlane * 0.72 + rockFacet * 0.28) * 0.45;

  vec3 coolRockPlane = mix(colIndigoRock, colCobaltSlate * 1.15, planeStep);
  float alpineMask = smoothstep(110.0, 210.0, vWorldPos.y + (macroMeadow - 0.5) * 30.0);
  vec3 coolAlpinePlane = mix(colCobaltSlate, colAlpineLilac, planeStep);
  vec3 baseRockAlbedo = mix(coolRockPlane, coolAlpinePlane, alpineMask);

  float ledgeMoss = smoothstep(0.54, 0.76, N.y + (macroMeadow - 0.48) * 0.26) * (1.0 - smoothstep(95.0, 165.0, vWorldPos.y));
  baseRockAlbedo = mix(baseRockAlbedo, mix(colShadowTeal * 1.35, colEmerald, 0.55), ledgeMoss * 0.72);

  float totalRockWeight = clamp(max(rockMask, alpineMask * 0.74), 0.0, 1.0);
  surfaceAlbedo = mix(surfaceAlbedo, baseRockAlbedo, totalRockWeight);

  // Wet shoreline darkening
  float wetness = smoothstep(0.65, -0.05, vWorldPos.y - uWaterLevel) * (1.0 - totalRockWeight * 0.45);
  surfaceAlbedo *= mix(1.0, 0.76, wetness * 0.78);

  // Broad painted brushstroke normal perturbation (zero fine noisy shimmer)
  float reliefScalar = mix(strokePatch * 0.35, rockFacet * 0.65 + rockBroadPlane * 0.35, totalRockWeight);
  vec2 screenGrad = clamp(vec2(dFdx(reliefScalar), dFdy(reliefScalar)), vec2(-0.14), vec2(0.14));
  float reliefWeight = mix(0.14 * brushFade, 0.38 * closeRockFade, totalRockWeight);
  vec3 perturbedN = normalize(N + vec3(-screenGrad.x, 0.0, -screenGrad.y) * reliefWeight);

  // ULTRA-DRAMATIC Kappa 4-band cel-painterly chiaroscuro lighting
  float ndl = dot(perturbedN, uSunDir);
  float brushTerm = mix(midPatch, rockBroadPlane, totalRockWeight);
  float celSun = kappaCelRamp(ndl, brushTerm);
  float sunVis = smoothstep(-0.08, 0.03, uSunDir.y);
  float nightFactor = 1.0 - sunVis;
  float lowSun = 1.0 - smoothstep(0.06, 0.46, uSunDir.y);

  // Warm sunlit sandstone/ochre planes breaking crisply out of cool cobalt-slate shadows
  vec3 sunlitRockAlbedo = mix(colSandstoneOchre * 0.90, mix(colSandstoneOchre * 1.18, colChartreuse * 0.75, 0.18), planeStep);
  sunlitRockAlbedo = mix(sunlitRockAlbedo, mix(colEmerald, colChartreuse, 0.35), ledgeMoss * 0.65);
  float rockSunPlaneMask = totalRockWeight * smoothstep(0.28, 0.62, celSun) * sunVis;
  surfaceAlbedo = mix(surfaceAlbedo, sunlitRockAlbedo, rockSunPlaneMask * 0.86);

  // Nocturnal flora shifts smoothly into rich moonlit cyan-indigo
  float floraMask = (1.0 - totalRockWeight) * (1.0 - submergedMask);
  float effectiveGrassBed = grassBedCover * floraMask * (1.0 - bankZone * 0.65);
  vec3 nightFloraTint = vec3(max(luma(surfaceAlbedo), 0.045)) * vec3(0.42, 0.82, 1.24);
  surfaceAlbedo = mix(surfaceAlbedo, nightFloraTint, nightFactor * floraMask * 0.66);

  // Blazing warm golden-lime sunlit key on meadows & warm amber-ochre on cliffs
  float sunLuma = max(luma(uSunColor), 1e-4);
  vec3 sunGoldenFlora = vec3(sunLuma) * vec3(1.06, 1.18, 0.48);
  vec3 sunWarmRock = vec3(sunLuma) * vec3(1.20, 0.94, 0.56);
  vec3 balancedSunColor = mix(uSunColor, sunGoldenFlora, (0.28 + 0.44 * lowSun) * floraMask);
  balancedSunColor = mix(balancedSunColor, sunWarmRock, (0.22 + 0.36 * lowSun) * (1.0 - floraMask));
  float grassCanopySunTrans = mix(1.0, 0.58 + 0.24 * patchTone, effectiveGrassBed);
  vec3 directSun = balancedSunColor * uSunIntensity * celSun * sunVis * 1.04 * grassCanopySunTrans;

  // Dramatic nocturnal moonlight key + crisp ridge rim
  float moonNdl = dot(perturbedN, uMoonDir);
  float moonCel = kappaCelRamp(moonNdl, brushTerm);
  float moonVis = smoothstep(-0.05, 0.24, uMoonDir.y) * (1.0 - sunVis * 0.86);
  float moonRim = kappaRimOutline(perturbedN, V, uMoonDir, 0.18, 0.14) * (0.45 + 0.55 * totalRockWeight);
  vec3 directMoon = colMoonSilver * (moonCel * 0.32 + moonRim * 0.28) * moonVis * mix(1.0, 0.78, effectiveGrassBed);

  // Deep, velvety, richly colored chiaroscuro shadow fill (NO flat washed-out ambient!)
  float skyHemi = 0.48 + 0.52 * perturbedN.y;
  float shadowSide = saturate(max(1.0 - celSun * sunVis, effectiveGrassBed * 0.28));
  vec3 deepColoredShadow = mix(colReadableShadowTeal, colShadowIndigo * 1.55, 0.48);
  deepColoredShadow = mix(deepColoredShadow, colShadowViolet * 1.45, 0.28 + 0.24 * lowSun);
  deepColoredShadow = mix(deepColoredShadow, uShadowTintColor * 1.85, 0.36);

  vec3 shadowChromaShift = mix(vec3(0.70, 0.96, 1.32), vec3(0.68, 0.88, 1.44), totalRockWeight);
  vec3 shadowAlbedo = mix(surfaceAlbedo, surfaceAlbedo * shadowChromaShift, shadowSide * 0.42 * (1.0 - nightFactor));

  vec3 skyFill = uAmbientSkyColor * skyHemi * mix(0.46, 0.58, sunVis);
  vec3 shadowFill = deepColoredShadow * (0.85 + 0.30 * skyHemi) * mix(0.92, 1.18, sunVis) + uAmbientSkyColor * (0.14 * skyHemi);
  vec3 ambientLight = mix(skyFill, shadowFill, shadowSide * 0.72);
  ambientLight += uAmbientSkyColor * (0.12 * lowSun * sunVis) + deepColoredShadow * (0.42 * nightFactor) + uAmbientSkyColor * (0.28 * nightFactor);
  ambientLight *= mix(1.0, 0.85, effectiveGrassBed);

  // Concave curvature & rock plane AO
  float curvatureAO = clamp(1.0 - max(vCurvature, 0.0) * 0.28, 0.48, 1.0);
  float microAO = mix(0.84, 1.0, planeStep);
  float ao = curvatureAO * mix(1.0, microAO, totalRockWeight * 0.58 + wetness * 0.25);

  vec3 litColor = shadowAlbedo * (directSun * mix(0.76, 1.0, ao) + directMoon * ao + ambientLight * ao);

  // Wet shoreline specular glint
  if (wetness > 0.01) {
    vec3 halfSunRaw = uSunDir + V;
    float halfSunLen = length(halfSunRaw);
    vec3 halfSun = halfSunLen > 1e-4 ? halfSunRaw / halfSunLen : vec3(0.0, 1.0, 0.0);
    float specSun = safePow(saturate(dot(perturbedN, halfSun)), 48.0);
    float fresnelWet = 0.02 + 0.98 * safePow(1.0 - saturate(dot(perturbedN, V)), 4.0);
    litColor += uSunColor * uSunIntensity * sunVis * specSun * wetness * 0.44;
    litColor += uAmbientSkyColor * fresnelWet * wetness * 0.16;
  }

  vec3 foggedColor = applyAtmosphericFog(litColor, vWorldPos, cameraPosition);
  gl_FragColor = vec4(foggedColor, 1.0);
}
