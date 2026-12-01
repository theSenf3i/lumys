#include "./common.glsl"
#include "./fog.glsl"

varying vec3 vWorldPos;
varying vec3 vNormal;
varying float vHeightNorm;
varying vec4 vBladeMeta;
varying float vFadeAlpha;
varying float vPatchBlend;

void main() {
  if (vFadeAlpha < 0.05) {
    discard;
  }

  vec3 N = normalize(vNormal);
  if (!gl_FrontFacing) {
    // Preserve upward +Y sky-hemisphere bias baked in grass.vert.glsl; mirror only horizontal facing
    N = normalize(vec3(-N.x, max(abs(N.y), 0.18), -N.z));
  }
  vec3 viewVec = cameraPosition - vWorldPos;
  float camDist = length(viewVec);
  vec3 V = camDist > 1e-4 ? viewVec / camDist : vec3(0.0, 1.0, 0.0);

  // Luminous Kappa palette harmonized seamlessly with terrain.frag.glsl root bed (lifted cool viridian-indigo gouache roots)
  vec3 colRootTeal = srgbToLinear(vec3(0.1020, 0.2392, 0.3059));      // #1A3D4E clean cool viridian-indigo gouache root
  vec3 colMossDeep = srgbToLinear(vec3(0.1333, 0.3137, 0.2157));      // #225037 lush viridian-emerald base
  vec3 colMeadowOlive = srgbToLinear(vec3(0.3059, 0.4941, 0.2157));   // #4E7E37 sunlit meadow green-olive
  vec3 colGoldenTip = srgbToLinear(vec3(0.6471, 0.7529, 0.2980));     // #A5C04C soft golden-chartreuse tip
  vec3 colReedBase = srgbToLinear(vec3(0.1333, 0.2902, 0.2353));      // #224A3C viridian-teal reed root
  vec3 colReedTip = srgbToLinear(vec3(0.6980, 0.6667, 0.3529));       // #B2AA5A sunlit golden-olive reed tip
  vec3 colKappaViolet = srgbToLinear(vec3(0.1686, 0.1882, 0.3765));   // #2B3060 KAPPA_SHADOW_VIOLET
  vec3 colKappaIndigo = srgbToLinear(vec3(0.1961, 0.2902, 0.5137));   // #324A83 KAPPA_SHADOW_INDIGO
  vec3 colKappaTwilight = srgbToLinear(vec3(0.3569, 0.3373, 0.5725)); // #5B5692 KAPPA_SHADOW_TWILIGHT
  vec3 colMoonSilver = srgbToLinear(vec3(0.7843, 0.8627, 0.9490));    // #C8DCF2 MOON_SILVER_CYAN

  float distSoft = smoothstep(8.0, 56.0, camDist);
  float bladeVar = mix(vBladeMeta.x, 0.5, distSoft * 0.72);

  // Zero fragment noise: use vertex-interpolated vPatchBlend for painterly meadow brushstroke grouping
  vec3 meadowBase = mix(colRootTeal, colMossDeep, 0.42 + 0.50 * vPatchBlend);
  vec3 meadowMid = mix(colMeadowOlive, colGoldenTip, 0.22 + 0.38 * bladeVar);
  vec3 meadowTop = mix(meadowMid, colGoldenTip * 1.05, smoothstep(0.38, 0.95, vHeightNorm));
  vec3 meadowAlbedo = mix(meadowBase, meadowTop, smoothstep(0.06, 0.86, vHeightNorm));

  vec3 reedMid = mix(colReedBase, colMeadowOlive, 0.48);
  vec3 reedAlbedo = mix(colReedBase, mix(reedMid, colReedTip, smoothstep(0.24, 0.92, vHeightNorm)), smoothstep(0.04, 0.74, vHeightNorm));

  float isReed = step(0.75, vBladeMeta.w);
  vec3 albedo = mix(meadowAlbedo, reedAlbedo, isReed);
  albedo *= mix(0.93, 1.08, bladeVar);

  float rootAO = mix(0.58, 1.0, smoothstep(0.02, 0.62, vHeightNorm));

  // Kappa painterly gouache lighting + soft chlorophyll backlit SSS
  float sunVis = smoothstep(-0.08, 0.02, uSunDir.y);
  float nightFactor = 1.0 - sunVis;
  float lowSun = 1.0 - smoothstep(0.05, 0.45, uSunDir.y);

  vec3 nightTint = vec3(max(luma(albedo), 0.024)) * vec3(0.46, 0.76, 1.10);
  albedo = mix(albedo, nightTint, nightFactor * 0.65);

  float ndl = dot(N, uSunDir);
  float rawSunWrap = saturate((ndl + 0.48) / 1.48);
  float gouacheSteps = smoothstep(0.16, 0.46, rawSunWrap) * 0.48 + smoothstep(0.48, 0.82, rawSunWrap) * 0.52;
  float gouacheSun = mix(gouacheSteps, rawSunWrap, mix(0.50, 0.80, distSoft));
  float backLight = safePow(saturate(dot(-V, uSunDir)), 2.15) * smoothstep(0.20, 0.95, vHeightNorm) * (1.0 - distSoft * 0.35);
  float backTransmit = saturate((-ndl + 0.22) / 1.22) * 0.28 * smoothstep(0.12, 0.90, vHeightNorm);

  float sunLuma = max(luma(uSunColor), 1e-4);
  vec3 sunGoldenFlora = vec3(sunLuma) * vec3(1.02, 1.15, 0.56);
  vec3 balancedSunColor = mix(uSunColor, sunGoldenFlora, lowSun * 0.44);
  vec3 directSun = balancedSunColor * min(uSunIntensity, 2.30) * gouacheSun * sunVis * 0.72;
  vec3 sssGlow = balancedSunColor * min(uSunIntensity, 1.95) * (backLight * 0.30 + backTransmit) * sunVis;

  float moonWrap = saturate((dot(N, uMoonDir) + 0.25) / 1.25);
  float moonVis = smoothstep(-0.05, 0.25, uMoonDir.y) * (1.0 - sunVis * 0.85);
  vec3 directMoon = colMoonSilver * moonWrap * 0.17 * moonVis;

  // Clean cool viridian-indigo grass root & trough shadows (never crushed near-black)
  float shadowWeight = saturate((1.0 - gouacheSun * sunVis) * 0.68 + (1.0 - vHeightNorm) * 0.26);
  vec3 coolShadowBase = mix(uShadowTintColor, colKappaIndigo, 0.50 * sunVis);
  coolShadowBase = mix(coolShadowBase, colKappaViolet, 0.30);
  coolShadowBase = mix(coolShadowBase, colKappaTwilight, smoothstep(30.0, 190.0, vWorldPos.y) * 0.38);

  vec3 shadowAlbedo = mix(albedo, albedo * vec3(0.78, 1.00, 1.38), shadowWeight * 0.46 * (1.0 - nightFactor));
  vec3 skyFill = uAmbientSkyColor * (0.72 + 0.28 * N.y) * mix(0.60, 0.72, sunVis);
  vec3 shadowFill = coolShadowBase * mix(0.88, 1.08, sunVis);
  vec3 ambientLight = mix(skyFill, shadowFill, (1.0 - gouacheSun * sunVis) * 0.64);
  ambientLight += uAmbientSkyColor * (0.16 * lowSun * sunVis) + coolShadowBase * (0.24 * nightFactor);

  vec3 litColor = shadowAlbedo * ((directSun + directMoon + ambientLight) * rootAO) + albedo * sssGlow * rootAO;

  // Cool viridian-indigo gouache floor prevents foreground grass root pockets from crushing to near-black
  vec3 rootShadowFloor = mix(colRootTeal, colKappaIndigo * 0.58, 0.36) * mix(0.22, 0.56, sunVis);
  litColor = max(litColor, rootShadowFloor * (1.0 - smoothstep(0.0, 0.58, vHeightNorm)));

  // Smooth highlight shoulder + strict Bloom threshold guard (< 1.05) to soften blade-edge aliasing
  float preShoulderL = luma(litColor);
  if (preShoulderL > 0.54) {
    float compressedL = 0.54 + (preShoulderL - 0.54) / (1.0 + (preShoulderL - 0.54) * 1.45);
    litColor *= compressedL / preShoulderL;
  }
  float peakL = luma(litColor);
  if (peakL > 0.92) {
    litColor *= 0.92 / peakL;
  }

  vec3 fogged = applyAtmosphericFog(litColor, vWorldPos, cameraPosition);
  gl_FragColor = vec4(max(fogged, vec3(0.0)), 1.0);
}
