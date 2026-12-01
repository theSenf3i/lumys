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
  vec3 V = camDist > 1e-4 ? viewVec / camDist : vec3(0.0, 1.0, 0.0);

  float slope = saturate(sampleTerrainR(uSlopeMap, vWorldPos.xz));
  float moisture = saturate(sampleTerrainR(uMoistureMap, vWorldPos.xz));
  float waterDepth = max(sampleTerrainR(uWaterDepthMap, vWorldPos.xz), 0.0);

  // Sharp triplanar weights keep horizontal valley floor single-plane while crisply projecting steep cliffs
  vec3 triW = pow(max(abs(N), vec3(1e-4)), vec3(4.0));
  triW /= max(dot(triW, vec3(1.0)), 1e-5);

  // Broad directional brushstroke flow warp across the 2km valley (zero tiling, cohesive painted patches)
  vec2 warp = vec2(
    noise2D(vWorldPos.xz * 0.0052 + vec2(3.7, 9.1)),
    noise2D(vWorldPos.xz * 0.0052 + vec2(21.4, 5.2))
  );
  float macroMeadow = fbm2DPainterly(vWorldPos.xz * 0.011 + warp * 1.25);
  float midPatch = fbm2DPainterly(vWorldPos.xz * 0.048 - warp * 0.60);

  // Directional gouache brushstroke patches (fade smoothly with distance to prevent shimmer)
  float brushFade = 1.0 - smoothstep(28.0, 135.0, camDist);
  vec2 strokeUv = vec2(vWorldPos.x * 0.38 + vWorldPos.z * 0.16, vWorldPos.z * 0.62 - vWorldPos.x * 0.14);
  float grassStroke = noise2D(strokeUv + warp * 1.4);
  float fineStroke = brushFade > 0.02 ? noise2D(strokeUv * 2.85 + vec2(grassStroke * 1.4)) : 0.5;
  float strokeGroup = smoothstep(0.24, 0.76, mix(0.5, grassStroke * 0.65 + fineStroke * 0.35, brushFade));

  // Stratified cliff & boulder brush facets (evaluated only where slope or elevation demands rock)
  float rockPotential = smoothstep(0.18, 0.42, slope) + smoothstep(105.0, 180.0, vWorldPos.y);
  float rockStrata = rockPotential > 0.01
    ? triplanarBrush(vWorldPos + vec3(0.0, warp.x * 5.5, 0.0), triW, 0.082, 2.25)
    : 0.5;
  float rockFacet = rockPotential > 0.01
    ? triplanarBrush(vWorldPos, triW, 0.25, 1.35)
    : 0.5;

  // Luminous Kappa palette (sRGB -> linear)
  vec3 colMossDeep = srgbToLinear(vec3(0.1608, 0.3059, 0.1843));      // #294E2F deep viridian-emerald moss
  vec3 colMeadowOlive = srgbToLinear(vec3(0.3647, 0.5098, 0.2275));   // #5D823A sunlit meadow olive
  vec3 colGoldenTip = srgbToLinear(vec3(0.6588, 0.7451, 0.3059));     // #A8BE4E luminous golden-chartreuse
  vec3 colForestFloor = srgbToLinear(vec3(0.2196, 0.2588, 0.1804));   // #38422E mossy forest loam
  vec3 colRiverSand = srgbToLinear(vec3(0.4784, 0.4353, 0.3373));     // #7A6F56 warm wet river silt
  vec3 colRiverSlate = srgbToLinear(vec3(0.2471, 0.3373, 0.4275));    // #3F566D cool cerulean river slate
  vec3 colCliffBasalt = srgbToLinear(vec3(0.1843, 0.2510, 0.3490));   // #2F4059 deep blue-slate cliff
  vec3 colCliffOchre = srgbToLinear(vec3(0.5569, 0.4863, 0.3608));    // #8E7C5C warm sunlit sandstone strata
  vec3 colAlpineStone = srgbToLinear(vec3(0.4863, 0.5333, 0.6000));   // #7C8899 cool alpine granite
  vec3 colKappaViolet = srgbToLinear(vec3(0.1608, 0.1765, 0.3608));   // #292D5C KAPPA_SHADOW_VIOLET
  vec3 colKappaIndigo = srgbToLinear(vec3(0.1843, 0.2784, 0.4980));   // #2F477F KAPPA_SHADOW_INDIGO
  vec3 colKappaTwilight = srgbToLinear(vec3(0.3569, 0.3373, 0.5725)); // #5B5692 KAPPA_SHADOW_TWILIGHT
  vec3 colMoonSilver = srgbToLinear(vec3(0.7843, 0.8627, 0.9490));    // #C8DCF2 MOON_SILVER_CYAN

  // 1. Meadow & primordial forest floor with grouped painterly brushstroke values
  float patchTone = smoothstep(0.26, 0.74, macroMeadow * 0.56 + midPatch * 0.44);
  vec3 grassBase = mix(colMeadowOlive, colGoldenTip * 0.96, patchTone * 0.72);
  grassBase = mix(grassBase, colMossDeep, smoothstep(0.32, 0.82, moisture) * 0.74);
  grassBase = mix(grassBase * 0.88, mix(grassBase, colGoldenTip * 1.04, 0.36), strokeGroup);
  float forestClearing = smoothstep(0.62, 0.88, moisture) * smoothstep(0.54, 0.82, midPatch);
  grassBase = mix(grassBase, colForestFloor, forestClearing * 0.28);

  // 2. Wet mossy riverbank & submerged pebbles (evaluated only near/below water level)
  float bankZone = smoothstep(1.55, 0.05, vWorldPos.y - uWaterLevel);
  float submergedMask = smoothstep(0.0, 0.28, waterDepth);
  vec3 surfaceAlbedo = grassBase;

  if (bankZone > 0.005 || submergedMask > 0.005) {
    float bankMoisture = smoothstep(0.30, 0.78, moisture);
    vec3 bankColor = mix(colRiverSand, colMossDeep * 0.94, bankMoisture * smoothstep(0.36, 0.72, midPatch));
    float pebbleFade = 1.0 - smoothstep(14.0, 52.0, camDist);
    float pCoarse = pebbleFade > 0.02 ? noise2D(vWorldPos.xz * 6.8 + warp * 1.2) : 0.5;
    float pFine = pebbleFade > 0.02 ? noise2D(vWorldPos.xz * 15.5 + vec2(7.3, 19.1)) : 0.5;
    float pBlend = mix(0.5, pCoarse * 0.60 + pFine * 0.40, pebbleFade);
    vec3 pebbleColor = mix(
      colCliffBasalt * 0.82,
      mix(colRiverSlate, colRiverSand * 1.04, smoothstep(0.34, 0.68, pBlend)),
      smoothstep(0.24, 0.78, pBlend)
    );
    bankColor = mix(bankColor, pebbleColor, (smoothstep(0.28, 0.72, pBlend) * 0.72 + 0.20) * 0.66);
    surfaceAlbedo = mix(surfaceAlbedo, bankColor, bankZone * (0.45 + 0.55 * bankMoisture));

    vec3 riverbedColor = mix(pebbleColor, colRiverSlate * 0.76, smoothstep(0.25, 2.2, waterDepth));
    riverbedColor = mix(riverbedColor, colMossDeep * 0.52, smoothstep(0.4, 1.8, waterDepth) * 0.32);
    surfaceAlbedo = mix(surfaceAlbedo, riverbedColor, submergedMask);
  }

  // 3. Chiseled Kappa cliff rock (cool cerulean-slate facets + warm sunlit sandstone strata + mossy shelves)
  float slopeNoise = (rockStrata - 0.5) * 0.14 + (rockFacet - 0.5) * 0.08;
  float rockMask = smoothstep(0.28, 0.55, slope + slopeNoise);
  float strataBand = smoothstep(0.36, 0.66, rockStrata);
  float facetPlane = smoothstep(0.24, 0.76, rockFacet);
  vec3 rockAlbedo = mix(colCliffBasalt, colRiverSlate * 1.08, facetPlane);
  rockAlbedo = mix(rockAlbedo, colCliffOchre, strataBand * (0.42 + 0.36 * saturate(N.y)));
  // Creeping emerald-olive moss on upward-facing cliff benches
  float ledgeMoss = smoothstep(0.52, 0.78, N.y + (midPatch - 0.48) * 0.30) * (1.0 - smoothstep(95.0, 175.0, vWorldPos.y));
  rockAlbedo = mix(rockAlbedo, mix(colMossDeep, colMeadowOlive, 0.45), ledgeMoss * 0.62);
  surfaceAlbedo = mix(surfaceAlbedo, rockAlbedo, rockMask);

  // 4. Alpine mountain amphitheater peaks
  float alpineMask = smoothstep(125.0, 225.0, vWorldPos.y + (macroMeadow - 0.5) * 28.0);
  vec3 alpineAlbedo = mix(colRiverSlate, colAlpineStone, facetPlane);
  alpineAlbedo = mix(alpineAlbedo, colCliffOchre * 0.96, strataBand * 0.26);
  surfaceAlbedo = mix(surfaceAlbedo, alpineAlbedo, alpineMask * (0.48 + 0.52 * rockMask));

  // Wet shoreline darkening & specular mask
  float wetness = smoothstep(0.65, -0.05, vWorldPos.y - uWaterLevel) * (1.0 - rockMask * 0.45);
  surfaceAlbedo *= mix(1.0, 0.68, wetness * 0.82);

  // Zero-extra-noise screen-space brushstroke relief (clamped cleanly to prevent distant aliasing)
  float reliefScalar = mix(grassStroke * 0.35, rockFacet * 0.65 + rockStrata * 0.35, rockMask);
  vec2 screenGrad = clamp(vec2(dFdx(reliefScalar), dFdy(reliefScalar)), vec2(-0.18), vec2(0.18));
  float reliefWeight = mix(0.22, 0.48, rockMask) * brushFade;
  vec3 perturbedN = normalize(N + vec3(-screenGrad.x, 0.0, -screenGrad.y) * reliefWeight);

  // Kappa painterly gouache 3-band lighting: warm golden-olive sun vs clean cool blue/violet shadows
  float ndl = dot(perturbedN, uSunDir);
  float rawSunWrap = saturate((ndl + 0.28) / 1.28);
  float gouacheSun = mix(
    smoothstep(0.16, 0.42, rawSunWrap) * 0.48 + smoothstep(0.46, 0.76, rawSunWrap) * 0.52,
    rawSunWrap,
    0.40
  );
  float sunVis = smoothstep(-0.08, 0.02, uSunDir.y);
  float nightFactor = 1.0 - sunVis;
  float lowSun = 1.0 - smoothstep(0.05, 0.45, uSunDir.y);

  // Nocturnal flora shifts cleanly into moonlit teal-blue
  float floraMask = (1.0 - rockMask) * (1.0 - submergedMask);
  vec3 nightFloraTint = vec3(max(luma(surfaceAlbedo), 0.02)) * vec3(0.44, 0.74, 1.08);
  surfaceAlbedo = mix(surfaceAlbedo, nightFloraTint, nightFactor * floraMask * 0.65);

  // Warm golden-olive chlorophyll bounce on sunlit meadow & warm amber-ochre on sunlit cliffs
  float sunLuma = max(luma(uSunColor), 1e-4);
  vec3 sunGoldenFlora = vec3(sunLuma) * vec3(1.02, 1.16, 0.54);
  vec3 sunWarmRock = vec3(sunLuma) * vec3(1.16, 0.96, 0.60);
  vec3 balancedSunColor = mix(uSunColor, sunGoldenFlora, lowSun * 0.46 * floraMask);
  balancedSunColor = mix(balancedSunColor, sunWarmRock, lowSun * 0.32 * (1.0 - floraMask));
  vec3 directSun = balancedSunColor * uSunIntensity * gouacheSun * sunVis * 0.86;

  // Nocturnal moonlight key + subtle ridge rim
  float moonWrap = saturate((dot(perturbedN, uMoonDir) + 0.18) / 1.18);
  float moonVis = smoothstep(-0.05, 0.25, uMoonDir.y) * (1.0 - sunVis * 0.85);
  float moonRim = safePow(1.0 - saturate(dot(perturbedN, V)), 3.2) * (0.45 + 0.55 * rockMask);
  vec3 directMoon = colMoonSilver * (moonWrap * 0.16 + moonRim * 0.16) * moonVis;

  // Saturated cool cerulean/indigo/violet Kappa shadow floor (never muddy grey-brown)
  float skyHemi = 0.62 + 0.38 * perturbedN.y;
  float shadowSide = 1.0 - gouacheSun * sunVis;
  vec3 coolShadowBase = mix(uShadowTintColor, colKappaIndigo, 0.48 * sunVis);
  coolShadowBase = mix(coolShadowBase, colKappaViolet, 0.34);
  coolShadowBase = mix(coolShadowBase, colKappaTwilight, smoothstep(26.0, 185.0, vWorldPos.y) * 0.48);

  vec3 shadowChromaShift = mix(vec3(0.76, 0.96, 1.38), vec3(0.70, 0.88, 1.44), rockMask);
  vec3 shadowAlbedo = mix(surfaceAlbedo, surfaceAlbedo * shadowChromaShift, shadowSide * 0.54 * (1.0 - nightFactor));

  vec3 skyFill = uAmbientSkyColor * skyHemi * mix(0.56, 0.68, sunVis);
  vec3 shadowFill = coolShadowBase * (0.88 + 0.26 * skyHemi) * mix(0.80, 1.02, sunVis);
  vec3 ambientLight = mix(skyFill, shadowFill, shadowSide * 0.72);
  ambientLight += uAmbientSkyColor * (0.15 * lowSun * sunVis) + coolShadowBase * (0.20 * nightFactor);

  // Concave curvature & rock facet AO
  float curvatureAO = clamp(1.0 - max(vCurvature, 0.0) * 0.22, 0.58, 1.0);
  float microAO = mix(0.85, 1.0, facetPlane);
  float ao = curvatureAO * mix(1.0, microAO, rockMask * 0.60 + wetness * 0.25);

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
