#include "./common.glsl"
#include "./fog.glsl"

varying vec3 vWorldPos;
varying vec3 vNormal;
varying float vHeightNorm;
varying vec4 vBladeMeta;
varying float vFadeAlpha;
varying float vPatchBlend;

void main() {
  vec3 N = normalize(vNormal);
  if (!gl_FrontFacing) {
    N = normalize(vec3(-N.x, max(abs(N.y), 0.18), -N.z));
  }
  vec3 viewVec = cameraPosition - vWorldPos;
  float camDist = length(viewVec);
  vec3 V = camDist > 1e-4 ? viewVec / camDist : vec3(0.0, 1.0, 0.0);

  // Vibrant illustrated Kappa grass & groundcover palette harmonized seamlessly with terrain.frag.glsl
  vec3 colRootMidnight = srgbToLinear(vec3(0.0510, 0.1333, 0.1608));   // #0D2229 velvety teal-indigo root
  vec3 colShadowTeal = srgbToLinear(vec3(0.0471, 0.2118, 0.2196));     // #0C3638 deep cool teal-emerald base
  vec3 colEmerald = srgbToLinear(vec3(0.1804, 0.5608, 0.2431));        // #2E8F3E lush vibrant emerald
  vec3 colChartreuse = srgbToLinear(vec3(0.7098, 0.9020, 0.2392));     // #B5E63D electric sunlit chartreuse-gold
  vec3 colCloverLeaf = srgbToLinear(vec3(0.1373, 0.4863, 0.2784));     // #237C47 rich broadleaf clover green
  vec3 colCloverBloom = srgbToLinear(vec3(0.9765, 0.9333, 0.9451));    // #F9EEF1 delicate clover blossom fleck
  vec3 colMossVelvet = srgbToLinear(vec3(0.0941, 0.3686, 0.2353));     // #185E3C deep woodland moss cushion
  vec3 colReedBase = srgbToLinear(vec3(0.0706, 0.2667, 0.2353));       // #12443C deep viridian reed base
  vec3 colReedTip = srgbToLinear(vec3(0.7686, 0.7843, 0.2824));        // #C4C848 sunlit golden reed tip
  vec3 colReedPlume = srgbToLinear(vec3(0.9216, 0.8588, 0.6471));      // #EBDBA5 feathery riverbank reed plume
  vec3 colShadowIndigo = srgbToLinear(vec3(0.0745, 0.1490, 0.2588));   // #132642 chiaroscuro indigo
  vec3 colShadowViolet = srgbToLinear(vec3(0.1098, 0.1059, 0.2706));   // #1C1B45 chiaroscuro violet
  vec3 colMoonSilver = srgbToLinear(vec3(0.7843, 0.8627, 0.9490));     // #C8DCF2 moonlight silver-cyan

  float distSoft = smoothstep(10.0, 62.0, camDist);
  float bladeVar = mix(vBladeMeta.x, 0.5, distSoft * 0.68);
  float bladeType = vBladeMeta.w;
  float isClover = step(0.18, bladeType) * (1.0 - step(0.36, bladeType));
  float isMossTuft = step(0.65, bladeType) * (1.0 - step(0.88, bladeType));
  float isReed = step(0.88, bladeType);

  // Stepped gouache blade gradient from cool teal root -> lush emerald -> blazing chartreuse tip
  vec3 meadowBase = mix(colShadowTeal * 0.86, colShadowTeal * 1.26, 0.36 + 0.58 * vPatchBlend);
  vec3 meadowMid = mix(colEmerald, colChartreuse, 0.24 + 0.42 * bladeVar);
  vec3 meadowTop = mix(meadowMid, colChartreuse * 1.10, smoothstep(0.34, 0.92, vHeightNorm));
  vec3 meadowAlbedo = mix(meadowBase, meadowTop, smoothstep(0.06, 0.82, vHeightNorm));

  // Clover rosette albedo with subtle blossom fleck at tips
  vec3 cloverAlbedo = mix(colShadowTeal * 1.05, mix(colCloverLeaf, colChartreuse, 0.28), smoothstep(0.10, 0.78, vHeightNorm));
  float cloverFleck = step(0.82, vBladeMeta.x) * smoothstep(0.78, 0.96, vHeightNorm);
  cloverAlbedo = mix(cloverAlbedo, colCloverBloom, cloverFleck * 0.75);

  // Woodland moss tuft albedo
  vec3 mossAlbedo = mix(colRootMidnight * 1.35, mix(colMossVelvet, colChartreuse * 0.82, 0.42), smoothstep(0.08, 0.85, vHeightNorm));

  // Tall riverbank feather-reed albedo with feathery cream-gold plume head
  vec3 reedMid = mix(colReedBase, colEmerald, 0.52);
  vec3 reedHead = mix(colReedTip, colReedPlume, smoothstep(0.74, 0.96, vHeightNorm));
  vec3 reedAlbedo = mix(colReedBase, mix(reedMid, reedHead, smoothstep(0.24, 0.86, vHeightNorm)), smoothstep(0.04, 0.72, vHeightNorm));

  vec3 albedo = meadowAlbedo;
  albedo = mix(albedo, cloverAlbedo, isClover);
  albedo = mix(albedo, mossAlbedo, isMossTuft);
  albedo = mix(albedo, reedAlbedo, isReed);
  albedo *= mix(0.92, 1.10, bladeVar);

  float rootAO = mix(0.56, 1.0, smoothstep(0.02, 0.58, vHeightNorm));

  // Dramatic Kappa cel-painterly lighting + blazing backlit chartreuse SSS glow
  float sunVis = smoothstep(-0.08, 0.03, uSunDir.y);
  float nightFactor = 1.0 - sunVis;
  float lowSun = 1.0 - smoothstep(0.06, 0.46, uSunDir.y);

  vec3 nightTint = vec3(max(luma(albedo), 0.020)) * vec3(0.36, 0.76, 1.16);
  albedo = mix(albedo, nightTint, nightFactor * 0.66);

  float ndl = dot(N, uSunDir);
  float celSun = mix(kappaCelRamp(ndl + 0.14, vPatchBlend), saturate((ndl + 0.36) / 1.36), distSoft * 0.42);
  float backLight = safePow(saturate(dot(-V, uSunDir)), 2.0) * smoothstep(0.16, 0.94, vHeightNorm) * (1.0 - distSoft * 0.28);
  float backTransmit = saturate((-ndl + 0.26) / 1.26) * 0.42 * smoothstep(0.14, 0.92, vHeightNorm);
  float tipRim = kappaRimOutline(N, V, uSunDir, 0.24, 0.16) * smoothstep(0.32, 0.96, vHeightNorm);

  float sunLuma = max(luma(uSunColor), 1e-4);
  vec3 sunGoldenFlora = vec3(sunLuma) * vec3(1.06, 1.18, 0.46);
  vec3 balancedSunColor = mix(uSunColor, sunGoldenFlora, 0.28 + 0.42 * lowSun);
  vec3 directSun = balancedSunColor * min(uSunIntensity, 2.75) * celSun * sunVis * 0.92;
  vec3 sssGlow = balancedSunColor * min(uSunIntensity, 2.35) * (backLight * 0.58 + backTransmit + tipRim * 0.45) * sunVis;

  float moonWrap = kappaCelRamp(dot(N, uMoonDir), vPatchBlend);
  float moonVis = smoothstep(-0.05, 0.24, uMoonDir.y) * (1.0 - sunVis * 0.86);
  float moonTipRim = kappaRimOutline(N, V, uMoonDir, 0.22, 0.14) * smoothstep(0.40, 0.96, vHeightNorm);
  vec3 directMoon = colMoonSilver * (moonWrap * 0.22 + moonTipRim * 0.26) * moonVis;

  float shadowWeight = saturate((1.0 - celSun * sunVis) * 0.72 + (1.0 - vHeightNorm) * 0.30);
  vec3 deepShadow = mix(colRootMidnight, colShadowIndigo, 0.56);
  deepShadow = mix(deepShadow, colShadowViolet, 0.34 + 0.25 * lowSun);
  deepShadow = mix(deepShadow, uShadowTintColor * 1.30, 0.38);

  vec3 shadowAlbedo = mix(albedo, albedo * vec3(0.62, 0.94, 1.48), shadowWeight * 0.54 * (1.0 - nightFactor));
  vec3 skyFill = uAmbientSkyColor * (0.58 + 0.42 * N.y) * mix(0.36, 0.48, sunVis);
  vec3 shadowFill = deepShadow * mix(0.76, 1.04, sunVis);
  vec3 ambientLight = mix(skyFill, shadowFill, (1.0 - celSun * sunVis) * 0.76);
  ambientLight += uAmbientSkyColor * (0.09 * lowSun * sunVis) + deepShadow * (0.26 * nightFactor);

  vec3 litColor = shadowAlbedo * ((directSun + directMoon + ambientLight) * rootAO) +
    mix(albedo, colChartreuse, 0.35) * sssGlow * rootAO;

  vec3 rootShadowFloor = mix(colShadowTeal * 1.15, colShadowIndigo * 0.92, 0.32) * mix(0.36, 0.72, max(sunVis, 0.28));
  litColor = max(litColor, rootShadowFloor * (1.0 - smoothstep(0.0, 0.62, vHeightNorm)));

  float preShoulderL = luma(litColor);
  if (preShoulderL > 0.62) {
    float compressedL = 0.62 + (preShoulderL - 0.62) / (1.0 + (preShoulderL - 0.62) * 1.35);
    litColor *= compressedL / preShoulderL;
  }
  float peakL = luma(litColor);
  if (peakL > 0.96) {
    litColor *= 0.96 / peakL;
  }

  vec3 fogged = applyAtmosphericFog(litColor, vWorldPos, cameraPosition);
  gl_FragColor = vec4(max(fogged, vec3(0.0)), 1.0);
}
