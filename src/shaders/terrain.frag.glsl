#include "./common.glsl"
#include "./fog.glsl"

uniform sampler2D uSlopeMap;
uniform sampler2D uMoistureMap;
uniform sampler2D uWaterDepthMap;

varying vec3 vWorldPos;
varying vec3 vNormal;
varying float vCurvature;

float triplanarFbm(vec3 p, vec3 triW, float scale, float yStretch) {
  vec2 uvX = vec2(p.z, p.y * yStretch) * scale;
  vec2 uvY = p.xz * scale;
  vec2 uvZ = vec2(p.x, p.y * yStretch) * scale;
  return fbm2D(uvX) * triW.x + fbm2D(uvY) * triW.y + fbm2D(uvZ) * triW.z;
}

float triplanarNoise(vec3 p, vec3 triW, float scale, float yStretch) {
  vec2 uvX = vec2(p.z, p.y * yStretch) * scale;
  vec2 uvY = p.xz * scale;
  vec2 uvZ = vec2(p.x, p.y * yStretch) * scale;
  return noise2D(uvX) * triW.x + noise2D(uvY) * triW.y + noise2D(uvZ) * triW.z;
}

void main() {
  vec3 N = normalize(vNormal);
  vec3 viewVec = cameraPosition - vWorldPos;
  float camDist = length(viewVec);
  vec3 V = camDist > 1e-4 ? viewVec / camDist : vec3(0.0, 1.0, 0.0);

  float slope = saturate(sampleTerrainR(uSlopeMap, vWorldPos.xz));
  float moisture = saturate(sampleTerrainR(uMoistureMap, vWorldPos.xz));
  float waterDepth = max(sampleTerrainR(uWaterDepthMap, vWorldPos.xz), 0.0);

  // Triplanar weights with sharp exponent to keep slopes crisp and tiling-free
  vec3 triW = pow(max(abs(N), vec3(1e-4)), vec3(4.0));
  triW /= max(dot(triW, vec3(1.0)), 1e-5);

  // Domain-warped macro variation (eliminates any large-scale repetition across 2048m)
  vec2 warp = vec2(
    fbm2D(vWorldPos.xz * 0.0045 + vec2(3.7, 9.1)),
    fbm2D(vWorldPos.xz * 0.0045 + vec2(21.4, 5.2))
  );
  float macroMeadow = fbm2D(vWorldPos.xz * 0.011 + warp * 1.35);
  float midPatch = fbm2D(vWorldPos.xz * 0.048 - warp * 0.65);
  float grassBrush = fbm2D(vWorldPos.xz * 0.36 + warp * 0.9);
  float clumpFine = fbm2D(vWorldPos.xz * 1.35 + warp * 1.5);
  float bladeTuft = noise2D(vWorldPos.xz * vec2(8.5, 13.5) + vec2(grassBrush * 1.8));
  float bladeCrisp = noise2D(vWorldPos.xz * vec2(21.0, 14.0) - vec2(clumpFine * 2.1));

  // Triplanar rock strata (compressed vertically on cliff faces)
  float rockStrata = triplanarFbm(vWorldPos + vec3(0.0, warp.x * 6.0, 0.0), triW, 0.085, 2.35);
  float rockDetail = triplanarFbm(vWorldPos, triW, 0.28, 1.45);

  // Distance-faded micro-grain to avoid far aliasing/shimmer
  float microFade = 1.0 - smoothstep(22.0, 115.0, camDist);
  float microGrain = triplanarNoise(vWorldPos, triW, 1.85, 1.0);
  float fineGrain = triplanarNoise(vWorldPos + vec3(13.7), triW, 4.1, 1.0);
  float microComposite = mix(0.5, mix(microGrain, fineGrain, 0.42), microFade);
  float tuftComposite = mix(0.5, clumpFine * 0.45 + bladeTuft * 0.35 + bladeCrisp * 0.20, microFade);
  float meadowDetail = mix(0.72, 1.30, grassBrush * 0.42 + tuftComposite * 0.40 + microComposite * 0.18);

  // Linear-space DESIGN_BIBLE.md palette
  vec3 colMossDeep = srgbToLinear(vec3(0.2235, 0.3294, 0.1961));      // #395432 FLORA_MOSS_DEEP
  vec3 colMeadowOlive = srgbToLinear(vec3(0.3686, 0.4706, 0.2588));   // #5E7842 FLORA_MEADOW_OLIVE
  vec3 colGoldenTip = srgbToLinear(vec3(0.6118, 0.6588, 0.3451));     // #9CA858 FLORA_GOLDEN_TIP
  vec3 colForestFloor = srgbToLinear(vec3(0.2549, 0.2314, 0.1725));   // #413B2C dark loam/humus
  vec3 colRiverSand = srgbToLinear(vec3(0.4510, 0.4157, 0.3333));     // #736A55 wet sand/silt
  vec3 colRiverSlate = srgbToLinear(vec3(0.3059, 0.3333, 0.3686));    // #4E555E ROCK_RIVER_SLATE
  vec3 colCliffOchre = srgbToLinear(vec3(0.4196, 0.3765, 0.3294));    // #6B6054 warm stratified rock
  vec3 colAlpineStone = srgbToLinear(vec3(0.5098, 0.5333, 0.5647));   // #828890 high weathered granite
  vec3 colKappaViolet = srgbToLinear(vec3(0.1686, 0.1765, 0.3294));   // #2B2D54 KAPPA_SHADOW_VIOLET
  vec3 colKappaIndigo = srgbToLinear(vec3(0.2000, 0.2706, 0.4588));   // #334575 KAPPA_SHADOW_INDIGO
  vec3 colKappaTwilight = srgbToLinear(vec3(0.3608, 0.3216, 0.5255)); // #5C5286 KAPPA_SHADOW_TWILIGHT
  vec3 colMoonSilver = srgbToLinear(vec3(0.7843, 0.8627, 0.9490));    // #C8DCF2 MOON_SILVER_CYAN

  // 1. Meadow & primordial forest floor (macro + crisp painterly brushstroke hue/value variation)
  vec3 grassBase = mix(colMeadowOlive, colGoldenTip, smoothstep(0.28, 0.72, macroMeadow * 0.55 + midPatch * 0.45));
  grassBase = mix(grassBase, colMossDeep, smoothstep(0.34, 0.84, moisture) * 0.78);
  grassBase = mix(grassBase, colMossDeep * 0.86, smoothstep(0.46, 0.80, clumpFine) * 0.45 * microFade);
  grassBase = mix(grassBase, colGoldenTip * 1.12, smoothstep(0.52, 0.84, bladeTuft * 0.6 + bladeCrisp * 0.4) * 0.42 * microFade);
  float forestClearing = smoothstep(0.60, 0.86, moisture) * smoothstep(0.52, 0.80, midPatch);
  grassBase = mix(grassBase, colForestFloor, forestClearing * 0.35);
  grassBase *= meadowDetail;

  // 2. Wet mossy riverbank & crisp fine multi-scale shoreline pebbles
  float bankZone = smoothstep(1.55, 0.05, vWorldPos.y - uWaterLevel);
  float bankMoisture = smoothstep(0.32, 0.78, moisture);
  vec3 bankColor = mix(colRiverSand, colMossDeep * 0.88, bankMoisture * smoothstep(0.38, 0.72, midPatch));
  float pebbleFade = 1.0 - smoothstep(14.0, 52.0, camDist);
  float pCoarse = noise2D(vWorldPos.xz * 6.5 + warp * 1.2);
  float pMed = noise2D(vWorldPos.xz * 14.5 + vec2(7.3, 19.1));
  float pFine = noise2D(vWorldPos.xz * 29.0 + vec2(3.1, 11.7));
  float pBlend = mix(0.5, pCoarse * 0.45 + pMed * 0.35 + pFine * 0.20, pebbleFade);
  float pStoneEdge = smoothstep(0.34, 0.66, pBlend);
  vec3 pebbleColor = mix(
    colRiverSlate * 0.56,
    mix(colRiverSlate * 0.84, colRiverSand * 1.06, pStoneEdge),
    smoothstep(0.24, 0.78, mix(0.5, pMed * 0.6 + pFine * 0.4, pebbleFade))
  );
  float pebbleMask = smoothstep(0.28, 0.72, pBlend) * 0.78 + 0.22;
  bankColor = mix(bankColor, pebbleColor, pebbleMask * 0.68);
  vec3 surfaceAlbedo = mix(grassBase, bankColor, bankZone * (0.45 + 0.55 * bankMoisture));

  // 3. Submerged riverbed (pebbles -> silt/slate)
  float submergedMask = smoothstep(0.0, 0.28, waterDepth);
  vec3 riverbedColor = mix(pebbleColor, colRiverSlate * 0.72, smoothstep(0.25, 2.2, waterDepth));
  riverbedColor = mix(riverbedColor, colMossDeep * 0.45, smoothstep(0.4, 1.8, waterDepth) * 0.35);
  surfaceAlbedo = mix(surfaceAlbedo, riverbedColor, submergedMask);

  // 4. Stratified cliff rock
  float slopeNoise = (rockStrata - 0.5) * 0.14 + (rockDetail - 0.5) * 0.08;
  float rockMask = smoothstep(0.28, 0.56, slope + slopeNoise);
  vec3 rockAlbedo = mix(colRiverSlate * 0.82, colCliffOchre, smoothstep(0.34, 0.68, rockStrata));
  rockAlbedo *= mix(0.82, 1.16, rockDetail) * mix(0.90, 1.10, microComposite);
  surfaceAlbedo = mix(surfaceAlbedo, rockAlbedo, rockMask);

  // 5. Alpine mountain amphitheater peaks
  float alpineMask = smoothstep(125.0, 225.0, vWorldPos.y + (macroMeadow - 0.5) * 28.0);
  vec3 alpineAlbedo = mix(colRiverSlate, colAlpineStone, smoothstep(0.35, 0.72, rockDetail));
  alpineAlbedo *= mix(0.88, 1.12, microComposite);
  surfaceAlbedo = mix(surfaceAlbedo, alpineAlbedo, alpineMask * (0.45 + 0.55 * rockMask));

  // Wet shoreline darkening & specular mask
  float wetness = smoothstep(0.65, -0.05, vWorldPos.y - uWaterLevel) * (1.0 - rockMask * 0.45);
  surfaceAlbedo *= mix(1.0, 0.68, wetness * 0.82);

  // Procedural micro-normal perturbation (tactile relief on turf, rock strata, and fine pebbles)
  float bumpEps = 0.22;
  float bumpStrength = mix(0.24, 0.52, max(rockMask, submergedMask * 0.65)) * (0.35 + 0.65 * microFade);
  float hC = triplanarFbm(vWorldPos, triW, 0.34, 1.4);
  float hX = triplanarFbm(vWorldPos + vec3(bumpEps, 0.0, 0.0), triW, 0.34, 1.4);
  float hZ = triplanarFbm(vWorldPos + vec3(0.0, 0.0, bumpEps), triW, 0.34, 1.4);
  vec3 microGrad = vec3(hC - hX, 0.0, hC - hZ) * (bumpStrength / bumpEps);
  vec3 perturbedN = normalize(N + microGrad);

  // Kappa painterly lighting: warm golden sun vs rich cool blue/violet ambient shadow
  float ndl = dot(perturbedN, uSunDir);
  float sunWrap = saturate((ndl + 0.30) / 1.30);
  float sunVis = smoothstep(-0.08, 0.02, uSunDir.y);
  float nightFactor = 1.0 - sunVis;
  float lowSun = 1.0 - smoothstep(0.05, 0.45, uSunDir.y);

  // Shift nocturnal flora toward cool moonlit deep blue-green so night foreground blends naturally
  float floraMask = (1.0 - rockMask) * (1.0 - submergedMask);
  vec3 nightFloraTint = vec3(max(luma(surfaceAlbedo), 0.02)) * vec3(0.45, 0.72, 1.05);
  surfaceAlbedo = mix(surfaceAlbedo, nightFloraTint, nightFactor * floraMask * 0.65);

  // Preserve warm golden-olive chlorophyll bounce on sunlit meadow at Dawn/Sunset without muddy brown/maroon crush
  float sunLuma = max(luma(uSunColor), 1e-4);
  vec3 sunGoldenFlora = vec3(sunLuma) * vec3(1.00, 1.12, 0.58);
  vec3 sunWarmRock = vec3(sunLuma) * vec3(1.18, 0.94, 0.56);
  vec3 balancedSunColor = mix(uSunColor, sunGoldenFlora, lowSun * 0.42 * floraMask);
  balancedSunColor = mix(balancedSunColor, sunWarmRock, lowSun * 0.28 * (1.0 - floraMask));
  vec3 directSun = balancedSunColor * uSunIntensity * sunWrap * sunVis * 0.84;

  // Nocturnal moonlight key + subtle ridge rim for readable mountain silhouettes
  float moonWrap = saturate((dot(perturbedN, uMoonDir) + 0.18) / 1.18);
  float moonVis = smoothstep(-0.05, 0.25, uMoonDir.y) * (1.0 - sunVis * 0.85);
  float moonRim = safePow(1.0 - saturate(dot(perturbedN, V)), 3.2) * (0.45 + 0.55 * rockMask);
  vec3 directMoon = colMoonSilver * (moonWrap * 0.16 + moonRim * 0.16) * moonVis;

  // Cool blue-violet Kappa shadow floor (never flat black or muddy brown)
  float skyHemi = 0.62 + 0.38 * perturbedN.y;
  float shadowSide = 1.0 - sunWrap * sunVis;
  vec3 coolShadowBase = mix(uShadowTintColor, colKappaIndigo, 0.38 * sunVis);
  coolShadowBase = mix(coolShadowBase, colKappaViolet, 0.34);
  coolShadowBase = mix(coolShadowBase, colKappaTwilight, smoothstep(30.0, 190.0, vWorldPos.y) * 0.45);

  // Keep green/olive meadow chroma intact while shifting shadow troughs gently toward cool blue-violet
  vec3 shadowAlbedo = mix(surfaceAlbedo, surfaceAlbedo * vec3(0.84, 0.98, 1.32), shadowSide * 0.45 * (1.0 - nightFactor));

  vec3 skyFill = uAmbientSkyColor * skyHemi * mix(0.55, 0.66, sunVis);
  vec3 shadowFill = coolShadowBase * (0.85 + 0.25 * skyHemi) * mix(0.75, 0.92, sunVis);
  vec3 ambientLight = mix(skyFill, shadowFill, shadowSide * 0.68);
  ambientLight += uAmbientSkyColor * (0.16 * lowSun * sunVis) + coolShadowBase * (0.18 * nightFactor);

  // Concave curvature & micro-crevice AO
  float curvatureAO = clamp(1.0 - max(vCurvature, 0.0) * 0.22, 0.58, 1.0);
  float microAO = mix(0.84, 1.0, rockDetail);
  float ao = curvatureAO * mix(1.0, microAO, rockMask * 0.65 + wetness * 0.25);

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
