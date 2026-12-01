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
    sum += fbm2DPainterly(vec2(p.z, p.y * yStretch) * scale) * triW.x;
  }
  if (triW.y > 0.03) {
    sum += fbm2DPainterly(p.xz * scale) * triW.y;
  }
  if (triW.z > 0.03) {
    sum += fbm2DPainterly(vec2(p.x, p.y * yStretch) * scale) * triW.z;
  }
  return sum;
}

void main() {
  vec3 N = normalize(vNormal);
  vec3 viewVec = cameraPosition - vWorldPos;
  float camDist = length(viewVec);
  float camDistXZ = length(vWorldPos.xz - cameraPosition.xz);
  vec3 V = camDist > 1e-4 ? viewVec / camDist : vec3(0.0, 1.0, 0.0);
  bool isReflectionPass = cameraPosition.y < uWaterLevel;

  float slope = saturate(sampleTerrainR(uSlopeMap, vWorldPos.xz));
  float moisture = saturate(sampleTerrainR(uMoistureMap, vWorldPos.xz));
  float waterDepth = max(sampleTerrainR(uWaterDepthMap, vWorldPos.xz), 0.0);

  // Sharp triplanar weights keep horizontal valley floor single-plane while crisply projecting steep cliffs
  vec3 triW = pow(max(abs(N), vec3(1e-4)), vec3(4.0));
  triW /= max(dot(triW, vec3(1.0)), 1e-5);

  // Broad directional brushstroke flow warp across the 2km valley (zero tiling, cohesive painted patches)
  vec2 warp = isReflectionPass
    ? vec2(0.0)
    : vec2(
        noise2D(vWorldPos.xz * 0.0052 + vec2(3.7, 9.1)),
        noise2D(vWorldPos.xz * 0.0052 + vec2(21.4, 5.2))
      );
  float macroMeadow = fbm2DPainterly(vWorldPos.xz * 0.011 + warp * 1.25);
  float midPatch = isReflectionPass
    ? macroMeadow
    : fbm2DPainterly(vWorldPos.xz * 0.036 - warp * 0.60);

  // Directional gouache brushstroke patches (fade smoothly with distance to prevent shimmer)
  float brushFade = isReflectionPass ? 0.0 : (1.0 - smoothstep(28.0, 125.0, camDist));
  vec2 strokeUv = vec2(vWorldPos.x * 0.34 + vWorldPos.z * 0.15, vWorldPos.z * 0.56 - vWorldPos.x * 0.13);
  float grassStroke = brushFade > 0.01 ? noise2D(strokeUv + warp * 1.4) : 0.5;
  float fineStroke = brushFade > 0.04 ? noise2D(strokeUv * 2.55 + vec2(grassStroke * 1.3)) : 0.5;
  float strokeGroup = smoothstep(0.24, 0.76, mix(0.5, grassStroke * 0.68 + fineStroke * 0.32, brushFade));

  // Broad Kappa gouache mountain/cliff planes (50m-95m scale, zero small mottled blotches) + close cliff detail
  float rockPotential = smoothstep(0.18, 0.42, slope) + smoothstep(105.0, 180.0, vWorldPos.y);
  float rockBroadPlane = rockPotential > 0.01
    ? fbm2DPainterly(vec2((vWorldPos.x - vWorldPos.z) * 0.013, vWorldPos.y * 0.022) + warp * 0.55)
    : 0.5;
  float closeRockFade = isReflectionPass ? 0.0 : (1.0 - smoothstep(70.0, 240.0, camDist));
  float rockFacet = (rockPotential > 0.01 && closeRockFade > 0.02)
    ? mix(0.5, triplanarBrush(vWorldPos, triW, 0.14, 1.35), closeRockFade)
    : 0.5;

  // Luminous Kappa palette (sRGB -> linear)
  vec3 colRootTealBed = srgbToLinear(vec3(0.0588, 0.1608, 0.2078));    // #0F2935 deep teal-indigo grass bed
  vec3 colRootViridian = srgbToLinear(vec3(0.0824, 0.2353, 0.1569));   // #153C28 deep viridian-emerald moss bed
  vec3 colMossDeep = srgbToLinear(vec3(0.1373, 0.2980, 0.1804));       // #234C2E lush emerald moss
  vec3 colMeadowOlive = srgbToLinear(vec3(0.3255, 0.4980, 0.2157));    // #537F37 sunlit meadow green-olive
  vec3 colGoldenTip = srgbToLinear(vec3(0.6275, 0.7333, 0.2902));      // #A0BB4A luminous golden-chartreuse
  vec3 colRiverSand = srgbToLinear(vec3(0.4157, 0.3961, 0.3137));      // #6A6550 muted wet river silt
  vec3 colRiverSlate = srgbToLinear(vec3(0.2235, 0.3373, 0.4667));     // #395677 cool cerulean river/cliff slate
  vec3 colCliffCerulean = srgbToLinear(vec3(0.1882, 0.2824, 0.4510));  // #304873 Kappa cerulean-indigo rock shadow
  vec3 colAlpinePeriwinkle = srgbToLinear(vec3(0.3451, 0.4392, 0.6196));// #58709E clean periwinkle mountain plane
  vec3 colCliffOchre = srgbToLinear(vec3(0.6078, 0.5333, 0.3608));     // #9B885C warm sunlit ochre gouache plane
  vec3 colKappaViolet = srgbToLinear(vec3(0.1608, 0.1765, 0.3608));    // #292D5C KAPPA_SHADOW_VIOLET
  vec3 colKappaIndigo = srgbToLinear(vec3(0.1843, 0.2784, 0.4980));    // #2F477F KAPPA_SHADOW_INDIGO
  vec3 colKappaTwilight = srgbToLinear(vec3(0.3569, 0.3373, 0.5725));  // #5B5692 KAPPA_SHADOW_TWILIGHT
  vec3 colMoonSilver = srgbToLinear(vec3(0.7843, 0.8627, 0.9490));     // #C8DCF2 MOON_SILVER_CYAN

  // 1. Distant/unoccluded valley meadow vs deep viridian-indigo root bed beneath 3D grass blades (turtle_t388s)
  float patchTone = smoothstep(0.24, 0.76, macroMeadow * 0.60 + midPatch * 0.40);
  vec3 farMeadow = mix(colMossDeep, colMeadowOlive, 0.38 + 0.52 * patchTone);
  farMeadow = mix(farMeadow, colGoldenTip * 0.92, patchTone * 0.46);
  farMeadow = mix(farMeadow, colMossDeep * 0.88, smoothstep(0.40, 0.86, moisture) * 0.48);

  vec3 nearRootBed = mix(colRootTealBed, colRootViridian, 0.36 + 0.54 * patchTone);
  nearRootBed = mix(nearRootBed, colMossDeep * 0.86, strokeGroup * 0.44);

  float grassFadeDist = mix(106.0, 152.0, uQualityLevel);
  float alpineGrassCutoff = 1.0 - smoothstep(132.0, 172.0, vWorldPos.y);
  float slopeBedMask = 1.0 - smoothstep(0.24, 0.44, slope);
  float grassBedCover = isReflectionPass
    ? 0.0
    : (1.0 - smoothstep(grassFadeDist * 0.44, grassFadeDist * 0.96, camDistXZ)) * alpineGrassCutoff * slopeBedMask;

  vec3 grassBase = mix(farMeadow, nearRootBed, grassBedCover);

  // 2. Wet mossy riverbank & submerged pebbles (evaluated only near/below water level)
  float bankZone = smoothstep(1.35, 0.02, vWorldPos.y - uWaterLevel);
  float submergedMask = smoothstep(0.0, 0.28, waterDepth);
  vec3 surfaceAlbedo = grassBase;

  if (bankZone > 0.005 || submergedMask > 0.005) {
    float bankMoisture = smoothstep(0.26, 0.76, moisture);
    vec3 bankColor = mix(colRiverSlate * 0.86, colRootViridian * 1.12, bankMoisture * smoothstep(0.28, 0.72, midPatch));
    float pebbleFade = isReflectionPass ? 0.0 : (1.0 - smoothstep(14.0, 48.0, camDist));
    float pCoarse = pebbleFade > 0.02 ? noise2D(vWorldPos.xz * 6.4 + warp * 1.2) : 0.5;
    float pFine = pebbleFade > 0.02 ? noise2D(vWorldPos.xz * 14.5 + vec2(7.3, 19.1)) : 0.5;
    float pBlend = mix(0.5, pCoarse * 0.62 + pFine * 0.38, pebbleFade);
    vec3 pebbleColor = mix(
      colCliffCerulean * 0.76,
      mix(colRiverSlate, colRiverSand, smoothstep(0.38, 0.72, pBlend)),
      smoothstep(0.24, 0.78, pBlend)
    );
    bankColor = mix(bankColor, pebbleColor, (smoothstep(0.28, 0.72, pBlend) * 0.62 + 0.18) * 0.56);
    surfaceAlbedo = mix(surfaceAlbedo, bankColor, bankZone * (0.38 + 0.52 * submergedMask));

    vec3 riverbedColor = mix(pebbleColor * 0.88, colRiverSlate * 0.72, smoothstep(0.22, 2.0, waterDepth));
    riverbedColor = mix(riverbedColor, colRootViridian * 0.85, smoothstep(0.35, 1.8, waterDepth) * 0.36);
    surfaceAlbedo = mix(surfaceAlbedo, riverbedColor, submergedMask);
  }

  // 3. Clean Kappa gouache cliff & mountain planes (broad sweeping contours, zero small orange-grey mottling)
  float rockMask = smoothstep(0.29, 0.50, slope + (rockBroadPlane - 0.5) * 0.13);
  float gouachePlaneA = smoothstep(0.30, 0.48, rockBroadPlane);
  float gouachePlaneB = smoothstep(0.54, 0.72, rockBroadPlane * 0.75 + rockFacet * 0.25);
  float planeStep = gouachePlaneA * 0.55 + gouachePlaneB * 0.45;

  // Base rock & alpine planes stay in clean cool cerulean / periwinkle-slate; warm ochre applies to lit faces below
  vec3 coolRockPlane = mix(colCliffCerulean, colRiverSlate * 1.12, planeStep);
  float alpineMask = smoothstep(115.0, 215.0, vWorldPos.y + (macroMeadow - 0.5) * 32.0);
  vec3 coolAlpinePlane = mix(colRiverSlate, colAlpinePeriwinkle, planeStep);
  vec3 baseRockAlbedo = mix(coolRockPlane, coolAlpinePlane, alpineMask);

  // Broad mossy shelves on gentle lower/mid cliff benches
  float ledgeMoss = smoothstep(0.54, 0.76, N.y + (macroMeadow - 0.48) * 0.26) * (1.0 - smoothstep(95.0, 165.0, vWorldPos.y));
  baseRockAlbedo = mix(baseRockAlbedo, mix(colMossDeep, colMeadowOlive, 0.46), ledgeMoss * 0.68);

  float totalRockWeight = clamp(max(rockMask, alpineMask * 0.72), 0.0, 1.0);
  surfaceAlbedo = mix(surfaceAlbedo, baseRockAlbedo, totalRockWeight);

  // Wet shoreline darkening & specular mask
  float wetness = smoothstep(0.65, -0.05, vWorldPos.y - uWaterLevel) * (1.0 - totalRockWeight * 0.45);
  surfaceAlbedo *= mix(1.0, 0.68, wetness * 0.82);

  // Subtle close-range brushstroke relief (zero distant mountain shimmer)
  float reliefScalar = mix(grassStroke * 0.30, rockFacet * 0.70 + rockBroadPlane * 0.30, totalRockWeight);
  vec2 screenGrad = clamp(vec2(dFdx(reliefScalar), dFdy(reliefScalar)), vec2(-0.16), vec2(0.16));
  float reliefWeight = mix(0.18 * brushFade, 0.42 * closeRockFade, totalRockWeight);
  vec3 perturbedN = normalize(N + vec3(-screenGrad.x, 0.0, -screenGrad.y) * reliefWeight);

  // Kappa painterly gouache 3-band lighting: warm golden-olive/ochre sun vs clean cool cerulean/violet shadows
  float ndl = dot(perturbedN, uSunDir);
  float rawSunWrap = saturate((ndl + 0.26) / 1.26);
  float gouacheSun = mix(
    smoothstep(0.18, 0.40, rawSunWrap) * 0.48 + smoothstep(0.46, 0.72, rawSunWrap) * 0.52,
    rawSunWrap,
    0.34
  );
  float sunVis = smoothstep(-0.08, 0.02, uSunDir.y);
  float nightFactor = 1.0 - sunVis;
  float lowSun = 1.0 - smoothstep(0.05, 0.45, uSunDir.y);

  // Warm sunlit ochre & golden-olive gouache planes ONLY on sun-facing mountain/cliff planes
  vec3 sunlitRockAlbedo = mix(colCliffOchre * 0.94, mix(colCliffOchre * 1.12, colGoldenTip * 0.85, 0.25), planeStep);
  sunlitRockAlbedo = mix(sunlitRockAlbedo, mix(colMossDeep, colMeadowOlive, 0.55), ledgeMoss * 0.65);
  float rockSunPlaneMask = totalRockWeight * smoothstep(0.22, 0.68, gouacheSun) * sunVis;
  surfaceAlbedo = mix(surfaceAlbedo, sunlitRockAlbedo, rockSunPlaneMask * 0.78);

  // Nocturnal flora shifts cleanly into moonlit teal-blue
  float floraMask = (1.0 - totalRockWeight) * (1.0 - submergedMask);
  float effectiveGrassBed = grassBedCover * floraMask * (1.0 - bankZone * 0.65);
  vec3 nightFloraTint = vec3(max(luma(surfaceAlbedo), 0.015)) * vec3(0.44, 0.74, 1.08);
  surfaceAlbedo = mix(surfaceAlbedo, nightFloraTint, nightFactor * floraMask * 0.65);

  // Warm golden-olive chlorophyll bounce on sunlit meadow & warm amber-ochre on sunlit cliffs
  float sunLuma = max(luma(uSunColor), 1e-4);
  vec3 sunGoldenFlora = vec3(sunLuma) * vec3(1.02, 1.16, 0.54);
  vec3 sunWarmRock = vec3(sunLuma) * vec3(1.16, 0.96, 0.62);
  vec3 balancedSunColor = mix(uSunColor, sunGoldenFlora, lowSun * 0.46 * floraMask);
  balancedSunColor = mix(balancedSunColor, sunWarmRock, lowSun * 0.34 * (1.0 - floraMask));
  // Attenuate direct sunlight on the occluded soil/moss bed beneath 3D foreground grass blades
  float grassCanopySunTrans = mix(1.0, 0.24 + 0.14 * patchTone, effectiveGrassBed);
  vec3 directSun = balancedSunColor * uSunIntensity * gouacheSun * sunVis * 0.86 * grassCanopySunTrans;

  // Nocturnal moonlight key + subtle ridge rim
  float moonWrap = saturate((dot(perturbedN, uMoonDir) + 0.18) / 1.18);
  float moonVis = smoothstep(-0.05, 0.25, uMoonDir.y) * (1.0 - sunVis * 0.85);
  float moonRim = safePow(1.0 - saturate(dot(perturbedN, V)), 3.2) * (0.45 + 0.55 * totalRockWeight);
  vec3 directMoon = colMoonSilver * (moonWrap * 0.16 + moonRim * 0.16) * moonVis * mix(1.0, 0.55, effectiveGrassBed);

  // Saturated cool cerulean/indigo/violet Kappa shadow floor (never muddy grey-brown)
  float skyHemi = 0.62 + 0.38 * perturbedN.y;
  float shadowSide = saturate(max(1.0 - gouacheSun * sunVis, effectiveGrassBed * 0.72));
  vec3 coolShadowBase = mix(uShadowTintColor, colKappaIndigo, 0.52 * sunVis);
  coolShadowBase = mix(coolShadowBase, colKappaViolet, 0.30);
  coolShadowBase = mix(coolShadowBase, colKappaTwilight, smoothstep(26.0, 185.0, vWorldPos.y) * 0.50);

  vec3 shadowChromaShift = mix(vec3(0.72, 0.98, 1.42), vec3(0.68, 0.90, 1.48), totalRockWeight);
  vec3 shadowAlbedo = mix(surfaceAlbedo, surfaceAlbedo * shadowChromaShift, shadowSide * 0.52 * (1.0 - nightFactor));

  vec3 skyFill = uAmbientSkyColor * skyHemi * mix(0.56, 0.68, sunVis);
  vec3 shadowFill = coolShadowBase * (0.90 + 0.26 * skyHemi) * mix(0.82, 1.05, sunVis);
  vec3 ambientLight = mix(skyFill, shadowFill, shadowSide * 0.76);
  ambientLight += uAmbientSkyColor * (0.14 * lowSun * sunVis) + coolShadowBase * (0.20 * nightFactor);
  ambientLight *= mix(1.0, 0.68, effectiveGrassBed);

  // Concave curvature & rock plane AO
  float curvatureAO = clamp(1.0 - max(vCurvature, 0.0) * 0.22, 0.58, 1.0);
  float microAO = mix(0.88, 1.0, planeStep);
  float ao = curvatureAO * mix(1.0, microAO, totalRockWeight * 0.55 + wetness * 0.25);

  vec3 litColor = shadowAlbedo * (directSun * mix(0.78, 1.0, ao) + directMoon * ao + ambientLight * ao);

  // Wet shoreline specular glint
  if (wetness > 0.01) {
    vec3 halfSunRaw = uSunDir + V;
    float halfSunLen = length(halfSunRaw);
    vec3 halfSun = halfSunLen > 1e-4 ? halfSunRaw / halfSunLen : vec3(0.0, 1.0, 0.0);
    float specSun = safePow(saturate(dot(perturbedN, halfSun)), 44.0);
    float fresnelWet = 0.02 + 0.98 * safePow(1.0 - saturate(dot(perturbedN, V)), 4.0);
    litColor += uSunColor * uSunIntensity * sunVis * specSun * wetness * 0.38;
    litColor += uAmbientSkyColor * fresnelWet * wetness * 0.16;
  }

  vec3 foggedColor = applyAtmosphericFog(litColor, vWorldPos, cameraPosition);
  gl_FragColor = vec4(foggedColor, 1.0);
}
