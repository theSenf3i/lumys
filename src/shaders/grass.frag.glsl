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

  // Luminous Kappa palette harmonized seamlessly with terrain.frag.glsl root bed
  vec3 colRootTeal = srgbToLinear(vec3(0.0627, 0.1686, 0.2118));      // #102B36 deep cool teal-indigo root
  vec3 colMossDeep = srgbToLinear(vec3(0.0863, 0.2471, 0.1608));      // #163F29 deep viridian-emerald base
  vec3 colMeadowOlive = srgbToLinear(vec3(0.2941, 0.4902, 0.2078));   // #4B7D35 lush sunlit meadow green-olive
  vec3 colGoldenTip = srgbToLinear(vec3(0.6667, 0.7765, 0.2902));     // #AAC64A luminous golden-chartreuse tip
  vec3 colReedBase = srgbToLinear(vec3(0.1098, 0.2588, 0.2039));      // #1C4234 deep viridian-teal reed root
  vec3 colReedTip = srgbToLinear(vec3(0.7137, 0.6784, 0.3451));       // #B6AD58 sunlit golden-olive reed tip
  vec3 colKappaViolet = srgbToLinear(vec3(0.1608, 0.1765, 0.3608));   // #292D5C KAPPA_SHADOW_VIOLET
  vec3 colKappaIndigo = srgbToLinear(vec3(0.1843, 0.2784, 0.4980));   // #2F477F KAPPA_SHADOW_INDIGO
  vec3 colKappaTwilight = srgbToLinear(vec3(0.3569, 0.3373, 0.5725)); // #5B5692 KAPPA_SHADOW_TWILIGHT
  vec3 colMoonSilver = srgbToLinear(vec3(0.7843, 0.8627, 0.9490));    // #C8DCF2 MOON_SILVER_CYAN

  // Zero fragment noise: use vertex-interpolated vPatchBlend for painterly meadow brushstroke grouping
  vec3 meadowBase = mix(colRootTeal, colMossDeep, 0.42 + 0.50 * vPatchBlend);
  vec3 meadowMid = mix(colMeadowOlive, colGoldenTip, 0.24 + 0.42 * vBladeMeta.x);
  vec3 meadowTop = mix(meadowMid, colGoldenTip * 1.12, smoothstep(0.36, 0.94, vHeightNorm));
  vec3 meadowAlbedo = mix(meadowBase, meadowTop, smoothstep(0.08, 0.86, vHeightNorm));

  vec3 reedMid = mix(colReedBase, colMeadowOlive, 0.46);
  vec3 reedAlbedo = mix(colReedBase, mix(reedMid, colReedTip, smoothstep(0.24, 0.92, vHeightNorm)), smoothstep(0.04, 0.72, vHeightNorm));

  float isReed = step(0.75, vBladeMeta.w);
  vec3 albedo = mix(meadowAlbedo, reedAlbedo, isReed);
  albedo *= mix(0.90, 1.12, vBladeMeta.x);

  float rootAO = mix(0.30, 1.0, smoothstep(0.02, 0.68, vHeightNorm));

  // Kappa painterly gouache lighting + golden chlorophyll backlit SSS
  float sunVis = smoothstep(-0.08, 0.02, uSunDir.y);
  float nightFactor = 1.0 - sunVis;
  float lowSun = 1.0 - smoothstep(0.05, 0.45, uSunDir.y);

  vec3 nightTint = vec3(max(luma(albedo), 0.02)) * vec3(0.44, 0.74, 1.08);
  albedo = mix(albedo, nightTint, nightFactor * 0.65);

  float ndl = dot(N, uSunDir);
  float rawSunWrap = saturate((ndl + 0.44) / 1.44);
  float gouacheSun = mix(
    smoothstep(0.18, 0.46, rawSunWrap) * 0.48 + smoothstep(0.50, 0.80, rawSunWrap) * 0.52,
    rawSunWrap,
    0.45
  );
  float backLight = safePow(saturate(dot(-V, uSunDir)), 2.8) * smoothstep(0.18, 0.94, vHeightNorm);
  float backTransmit = saturate((-ndl + 0.18) / 1.18) * 0.32 * smoothstep(0.10, 0.90, vHeightNorm);

  float sunLuma = max(luma(uSunColor), 1e-4);
  vec3 sunGoldenFlora = vec3(sunLuma) * vec3(1.02, 1.16, 0.54);
  vec3 balancedSunColor = mix(uSunColor, sunGoldenFlora, lowSun * 0.46);
  vec3 directSun = balancedSunColor * min(uSunIntensity, 2.40) * gouacheSun * sunVis * 0.76;
  vec3 sssGlow = balancedSunColor * min(uSunIntensity, 2.05) * (backLight * 0.36 + backTransmit) * sunVis;

  float moonWrap = saturate((dot(N, uMoonDir) + 0.25) / 1.25);
  float moonVis = smoothstep(-0.05, 0.25, uMoonDir.y) * (1.0 - sunVis * 0.85);
  vec3 directMoon = colMoonSilver * moonWrap * 0.16 * moonVis;

  // Cool emerald-indigo grass root & trough shadows (never khaki-grey)
  float shadowWeight = saturate((1.0 - gouacheSun * sunVis) * 0.72 + (1.0 - vHeightNorm) * 0.28);
  vec3 coolShadowBase = mix(uShadowTintColor, colKappaIndigo, 0.48 * sunVis);
  coolShadowBase = mix(coolShadowBase, colKappaViolet, 0.34);
  coolShadowBase = mix(coolShadowBase, colKappaTwilight, smoothstep(30.0, 190.0, vWorldPos.y) * 0.38);

  vec3 shadowAlbedo = mix(albedo, albedo * vec3(0.76, 0.98, 1.38), shadowWeight * 0.48 * (1.0 - nightFactor));
  vec3 skyFill = uAmbientSkyColor * (0.68 + 0.32 * N.y) * mix(0.56, 0.68, sunVis);
  vec3 shadowFill = coolShadowBase * mix(0.82, 1.02, sunVis);
  vec3 ambientLight = mix(skyFill, shadowFill, (1.0 - gouacheSun * sunVis) * 0.68);
  ambientLight += uAmbientSkyColor * (0.15 * lowSun * sunVis) + coolShadowBase * (0.20 * nightFactor);

  vec3 litColor = shadowAlbedo * ((directSun + directMoon + ambientLight) * rootAO) + albedo * sssGlow * rootAO;

  // Strict Bloom threshold guard (< 1.05) so daytime grass never falsely blooms
  float peakL = luma(litColor);
  if (peakL > 0.95) {
    litColor *= 0.95 / peakL;
  }

  vec3 fogged = applyAtmosphericFog(litColor, vWorldPos, cameraPosition);
  gl_FragColor = vec4(max(fogged, vec3(0.0)), 1.0);
}
