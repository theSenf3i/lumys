#include "./common.glsl"
#include "./fog.glsl"

varying vec3 vWorldPos;
varying vec3 vNormal;
varying float vHeightNorm;
varying vec4 vBladeMeta;
varying float vFadeAlpha;

void main() {
  if (vFadeAlpha < 0.05) {
    discard;
  }

  vec3 N = normalize(vNormal);
  if (!gl_FrontFacing) {
    // Preserve upward +Y sky-hemisphere bias baked in grass.vert.glsl:72; mirror only horizontal facing
    N = normalize(vec3(-N.x, max(abs(N.y), 0.15), -N.z));
  }
  vec3 viewVec = cameraPosition - vWorldPos;
  float camDist = length(viewVec);
  vec3 V = camDist > 1e-4 ? viewVec / camDist : vec3(0.0, 1.0, 0.0);

  // Palette colors matching DESIGN_BIBLE.md and terrain.frag.glsl
  vec3 colMossDeep = srgbToLinear(vec3(0.2235, 0.3294, 0.1961));     // #395432 FLORA_MOSS_DEEP
  vec3 colMeadowOlive = srgbToLinear(vec3(0.3686, 0.4706, 0.2588));  // #5E7842 FLORA_MEADOW_OLIVE
  vec3 colGoldenTip = srgbToLinear(vec3(0.6118, 0.6588, 0.3451));    // #9CA858 FLORA_GOLDEN_TIP
  vec3 colReedBase = srgbToLinear(vec3(0.2941, 0.3686, 0.2039));     // #4B5E34 deep olive reed
  vec3 colReedTip = srgbToLinear(vec3(0.6980, 0.6431, 0.3686));      // #B2A45E golden-wheat reed
  vec3 colKappaViolet = srgbToLinear(vec3(0.1686, 0.1765, 0.3294));  // #2B2D54 KAPPA_SHADOW_VIOLET
  vec3 colKappaIndigo = srgbToLinear(vec3(0.2000, 0.2706, 0.4588));  // #334575 KAPPA_SHADOW_INDIGO
  vec3 colKappaTwilight = srgbToLinear(vec3(0.3608, 0.3216, 0.5255));// #5C5286 KAPPA_SHADOW_TWILIGHT
  vec3 colMoonSilver = srgbToLinear(vec3(0.7843, 0.8627, 0.9490));   // #C8DCF2 MOON_SILVER_CYAN

  // Macro terrain patch coherence so grass roots blend seamlessly into Terrain
  float macroMeadow = fbm2D(vWorldPos.xz * 0.011);
  float midPatch = fbm2D(vWorldPos.xz * 0.048);
  float patchBlend = smoothstep(0.26, 0.74, macroMeadow * 0.55 + midPatch * 0.45);

  vec3 meadowBase = mix(colMossDeep, colMeadowOlive, 0.45 + 0.55 * patchBlend);
  vec3 meadowMid = mix(colMeadowOlive, colGoldenTip, 0.32 + 0.38 * vBladeMeta.x);
  vec3 meadowTop = mix(meadowMid, colGoldenTip * 1.10, smoothstep(0.35, 0.95, vHeightNorm));
  vec3 meadowAlbedo = mix(meadowBase, meadowTop, smoothstep(0.05, 0.85, vHeightNorm));

  vec3 reedMid = mix(colReedBase, colMeadowOlive, 0.38);
  vec3 reedAlbedo = mix(reedMid, colReedTip, smoothstep(0.32, 0.94, vHeightNorm));

  float isReed = step(0.75, vBladeMeta.w);
  vec3 albedo = mix(meadowAlbedo, reedAlbedo, isReed);
  albedo *= mix(0.88, 1.12, vBladeMeta.x);

  float rootAO = mix(0.42, 1.0, smoothstep(0.0, 0.65, vHeightNorm));

  // Kappa painterly lighting + backlit SSS
  float sunVis = smoothstep(-0.08, 0.02, uSunDir.y);
  float nightFactor = 1.0 - sunVis;
  float lowSun = 1.0 - smoothstep(0.05, 0.45, uSunDir.y);

  vec3 nightTint = vec3(max(luma(albedo), 0.02)) * vec3(0.45, 0.72, 1.05);
  albedo = mix(albedo, nightTint, nightFactor * 0.65);

  float ndl = dot(N, uSunDir);
  float sunWrap = saturate((ndl + 0.45) / 1.45);
  float backLight = safePow(saturate(dot(-V, uSunDir)), 3.2) * smoothstep(0.22, 0.95, vHeightNorm);
  float backTransmit = saturate((-ndl + 0.15) / 1.15) * 0.28 * smoothstep(0.12, 0.90, vHeightNorm);

  float sunLuma = max(luma(uSunColor), 1e-4);
  vec3 sunGoldenFlora = vec3(sunLuma) * vec3(1.00, 1.12, 0.58);
  vec3 balancedSunColor = mix(uSunColor, sunGoldenFlora, lowSun * 0.42);
  vec3 directSun = balancedSunColor * min(uSunIntensity, 2.35) * sunWrap * sunVis * 0.74;
  vec3 sssGlow = balancedSunColor * min(uSunIntensity, 2.0) * (backLight * 0.30 + backTransmit) * sunVis;

  float moonWrap = saturate((dot(N, uMoonDir) + 0.25) / 1.25);
  float moonVis = smoothstep(-0.05, 0.25, uMoonDir.y) * (1.0 - sunVis * 0.85);
  vec3 directMoon = colMoonSilver * moonWrap * 0.16 * moonVis;

  float shadowSide = 1.0 - sunWrap * sunVis;
  vec3 coolShadowBase = mix(uShadowTintColor, colKappaIndigo, 0.38 * sunVis);
  coolShadowBase = mix(coolShadowBase, colKappaViolet, 0.34);
  coolShadowBase = mix(coolShadowBase, colKappaTwilight, smoothstep(30.0, 190.0, vWorldPos.y) * 0.35);

  vec3 shadowAlbedo = mix(albedo, albedo * vec3(0.84, 0.98, 1.32), shadowSide * 0.42 * (1.0 - nightFactor));
  vec3 skyFill = uAmbientSkyColor * (0.68 + 0.32 * N.y) * mix(0.55, 0.66, sunVis);
  vec3 shadowFill = coolShadowBase * mix(0.75, 0.92, sunVis);
  vec3 ambientLight = mix(skyFill, shadowFill, shadowSide * 0.64);
  ambientLight += uAmbientSkyColor * (0.14 * lowSun * sunVis) + coolShadowBase * (0.18 * nightFactor);

  vec3 litColor = shadowAlbedo * ((directSun + directMoon + ambientLight) * rootAO) + albedo * sssGlow * rootAO;

  // Strict Bloom threshold guard (< 1.05) so daytime grass never falsely blooms
  float peakL = luma(litColor);
  if (peakL > 0.95) {
    litColor *= 0.95 / peakL;
  }

  vec3 fogged = applyAtmosphericFog(litColor, vWorldPos, cameraPosition);
  gl_FragColor = vec4(max(fogged, vec3(0.0)), 1.0);
}
