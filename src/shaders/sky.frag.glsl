#include "./common.glsl"
#include "./fog.glsl"

uniform vec3 uSkyZenithColor;

varying vec3 vViewDir;

float hgPhase(float cosTheta, float g) {
  float g2 = g * g;
  float denom = max(1.0 + g2 - 2.0 * g * cosTheta, 1e-4);
  return (1.0 - g2) / (4.0 * PI * safePow(denom, 1.5));
}

vec3 starLayer(vec3 dir, float scale, float threshold) {
  vec3 p = dir * scale;
  vec3 cell = floor(p);
  vec3 f = fract(p);

  float rnd1 = hash13(cell);
  if (rnd1 < threshold) {
    return vec3(0.0);
  }

  float rnd2 = hash13(cell + vec3(37.1, 91.7, 13.3));
  float rnd3 = hash13(cell + vec3(71.9, 17.4, 53.8));

  // Keep star center in [0.25..0.75] so disk radius <= 0.24 never clips voxel edges
  vec3 starCenter = vec3(0.25) + 0.5 * vec3(rnd1, rnd2, rnd3);
  float d = length(f - starCenter);
  float mag = smoothstep(threshold, 1.0, rnd1);
  float radius = mix(0.16, 0.24, mag);
  float core = smoothstep(radius, 0.0, d);
  core *= core;

  float twinkle = 0.84 + 0.16 * sin(uTime * (1.1 + rnd2 * 2.4) + rnd3 * TWO_PI);

  vec3 warmStar = srgbToLinear(vec3(1.0, 0.90, 0.76));
  vec3 coolStar = srgbToLinear(vec3(0.76, 0.87, 1.0));
  vec3 starTint = mix(warmStar, coolStar, rnd2);

  return starTint * core * (0.45 + 1.35 * mag * mag) * twinkle;
}

void main() {
  float viewLen = length(vViewDir);
  vec3 viewDir = viewLen > 1e-4 ? vViewDir / viewLen : vec3(0.0, 1.0, 0.0);

  float elev = max(viewDir.y, 0.0);
  float sunCos = dot(viewDir, uSunDir);
  float sunCosSat = saturate(sunCos);

  float sunVis = smoothstep(-0.14, 0.14, uSunDir.y);
  float nightVis = 1.0 - smoothstep(-0.17, -0.025, uSunDir.y);

  // Physical Rayleigh dome gradient harmonized with DESIGN_BIBLE zenith & ambient sky
  float airmass = safeDiv(1.0, elev + 0.14);
  float rayleighDome = 1.0 - exp(-airmass * 0.24);
  float rayleighPhase = 0.75 * (1.0 + sunCos * sunCos);

  vec3 midSkyColor = mix(uAmbientSkyColor * 0.94, uSkyZenithColor, 0.36);
  vec3 upperSkyColor = mix(uSkyZenithColor, midSkyColor, saturate(rayleighDome * 0.78));
  upperSkyColor *= mix(0.90, 1.08, saturate(rayleighPhase * 0.35 + 0.40));

  vec3 horizonBase = computeFogScatterColor(normalize(vec3(viewDir.x, 1e-4, viewDir.z)));
  float sunsetPhase = smoothstep(0.65, 0.72, uTimeOfDay) * (1.0 - smoothstep(0.79, 0.85, uTimeOfDay));
  // Vivid Kappa sky gradient (extra_t382s): periwinkle-cobalt zenith (#4B68C8) -> luminous lilac/lavender (#A67EC8) -> glowing rose-pink/apricot (#F59AB0 -> #FFCC84)
  float lowSunKappa = smoothstep(-0.18, 0.04, uSunDir.y) * (1.0 - smoothstep(0.18, 0.50, uSunDir.y));
  vec3 kappaZenithCobalt = srgbToLinear(vec3(0.2941, 0.4078, 0.7843)); // #4B68C8 periwinkle-cobalt
  vec3 kappaLilacMid = srgbToLinear(vec3(0.6510, 0.4941, 0.7843));     // #A67EC8 luminous lilac-lavender
  vec3 sunsetVioletMid = srgbToLinear(vec3(0.7451, 0.4314, 0.6863));   // #BE6EAF twilight orchid-rose mid-sky
  vec3 zenithTarget = mix(upperSkyColor, mix(upperSkyColor, kappaZenithCobalt, 0.45), lowSunKappa);
  vec3 midBandColor = mix(kappaLilacMid, sunsetVioletMid, sunsetPhase * 0.62);
  float midArch = smoothstep(0.06, 0.26, elev) * (1.0 - smoothstep(0.32, 0.68, elev));
  vec3 midDomeTarget = mix(zenithTarget, midBandColor, lowSunKappa * midArch * 0.76);
  vec3 skyColor = mix(horizonBase, midDomeTarget, smoothstep(0.032, 0.52, elev));

  // Luminous Kappa rose-pink / peach-apricot / golden-amber horizon transition belt (extra_t382s)
  float twilightWeight = smoothstep(-0.22, -0.02, uSunDir.y) * (1.0 - smoothstep(0.18, 0.50, uSunDir.y));
  if (twilightWeight > 1e-4) {
    float viewXZLen = length(viewDir.xz);
    vec2 viewDirH = viewXZLen > 1e-4 ? viewDir.xz / viewXZLen : vec2(0.0, 1.0);
    float sunXZLen = length(uSunDir.xz);
    vec2 sunDirH = sunXZLen > 1e-4 ? uSunDir.xz / sunXZLen : vec2(1.0, 0.0);
    float sunAzimuth = saturate(0.5 + 0.5 * dot(viewDirH, sunDirH));

    vec3 kappaRosePink = srgbToLinear(vec3(0.9608, 0.6039, 0.6902));    // #F59AB0 glowing Kappa rose-pink
    vec3 kappaPeachGold = srgbToLinear(vec3(1.0, 0.8000, 0.5176));      // #FFCC84 luminous peach-apricot gold
    vec3 dawnLilac = srgbToLinear(vec3(0.5686, 0.5098, 0.8039));        // #9182CD luminous dawn periwinkle-lilac
    vec3 dawnBand = mix(mix(dawnLilac, kappaRosePink, smoothstep(0.10, 0.62, sunAzimuth)), kappaPeachGold, smoothstep(0.55, 0.96, sunAzimuth));

    vec3 sunsetEmberGold = mix(srgbToLinear(vec3(1.0, 0.6588, 0.2980)), uSunColor, 0.42); // #FFA84C golden-amber
    vec3 sunsetRoseBelt = mix(kappaRosePink, srgbToLinear(vec3(0.9216, 0.4275, 0.5098)), 0.45);
    vec3 sunsetBand = mix(sunsetRoseBelt, sunsetEmberGold, smoothstep(0.08, 0.86, sunAzimuth));

    vec3 twilightBand = mix(dawnBand, sunsetBand, sunsetPhase);
    float bandFalloff = mix(4.2, 3.2, sunsetPhase);
    float bandMask = exp(-elev * bandFalloff) * smoothstep(-0.01, 0.055, viewDir.y) * twilightWeight;
    skyColor = mix(skyColor, max(skyColor, twilightBand * mix(1.04, 1.18, sunsetPhase)), bandMask * mix(0.76, 0.88, sunsetPhase));
  }

  // Mie scattering (g = 0.80 tight solar aureole + g = 0.42 wide glow)
  float mieTight = hgPhase(sunCosSat, 0.80);
  float mieWide = hgPhase(sunCosSat, 0.42);
  float mieVis = smoothstep(-0.12, 0.14, uSunDir.y) * smoothstep(-0.04, 0.08, viewDir.y);
  vec3 mieScatter = uSunColor * clamp(uSunIntensity * 0.36, 0.15, 0.95) * (mieTight * 0.085 + mieWide * 0.13) * mieVis;
  skyColor += mieScatter;

  // Soft solar disk & inner corona (calibrated HDR radiance for BloomEffect threshold 1.05)
  float sunHorizonMask = smoothstep(-0.03, 0.05, viewDir.y) * smoothstep(-0.08, 0.06, uSunDir.y);
  float sunDisk = smoothstep(0.99945, 0.99985, sunCos);
  float sunCorona = safePow(sunCosSat, 96.0) * 0.52 + safePow(sunCosSat, 24.0) * 0.14;
  vec3 sunRadiance = uSunColor * clamp(uSunIntensity * 1.12, 0.55, 3.1) * (sunDisk * 1.45 + sunCorona * 0.52) * sunHorizonMask;
  skyColor += sunRadiance;

  // Nocturnal sky: 3D hash starfield, tilted Milky Way band, and #C8DCF2 moonlight
  float moonVis = smoothstep(-0.06, 0.22, uMoonDir.y) * (1.0 - sunVis * 0.88);
  vec3 moonColor = srgbToLinear(vec3(0.7843, 0.8627, 0.9490)); // #C8DCF2 MOON_SILVER_CYAN
  float moonCos = dot(viewDir, uMoonDir);
  float moonCosSat = saturate(moonCos);
  float moonHalo = (hgPhase(moonCosSat, 0.72) * 0.045 + safePow(moonCosSat, 18.0) * 0.10) * moonVis;

  if (nightVis > 1e-4) {
    float starFade = smoothstep(0.03, 0.24, viewDir.y) * nightVis;
    float moonGlareMask = 1.0 - saturate(moonHalo * 2.4) * 0.65;

    // Tilted galactic coordinates for subtle Milky Way band
    mat3 galRot = mat3(
      0.8660254, -0.3535534,  0.3535534,
      0.5000000,  0.6123724, -0.6123724,
      0.0000000,  0.7071068,  0.7071068
    );
    vec3 galDir = galRot * viewDir;
    float galLat = galDir.y;
    float bandEnv = exp(-galLat * galLat * 16.0);
    float dustRift = exp(-galLat * galLat * 110.0);
    float mwMacro = noise3D(galDir * 3.8 + vec3(2.1, 5.4, 1.7));
    float mwDetail = noise3D(galDir * 11.5 - vec3(4.3, 1.2, 8.9));
    float mwCloud = smoothstep(0.28, 0.82, mwMacro * 0.65 + mwDetail * 0.35);
    float mwDust = smoothstep(0.36, 0.72, noise3D(galDir * 7.2 + vec3(9.1, 3.3, 6.2)));
    float mwDensity = bandEnv * mwCloud * (1.0 - dustRift * mwDust * 0.72);
    vec3 mwCool = srgbToLinear(vec3(0.2275, 0.3294, 0.4784));
    vec3 milkyWay = mix(mwCool, moonColor, mwDetail * 0.55) * mwDensity * 0.095;

    vec3 stars = starLayer(viewDir, 135.0, 0.92) + starLayer(viewDir + vec3(0.37, 0.71, 0.19), 245.0, 0.955) * 0.65;
    skyColor += (milkyWay + stars) * starFade * moonGlareMask;
  }

  if (moonVis > 1e-4) {
    float moonHorizonMask = smoothstep(-0.02, 0.06, viewDir.y);
    float moonDisk = smoothstep(0.99955, 0.99985, moonCos);
    float mare = mix(0.74, 1.06, smoothstep(0.30, 0.75, noise3D(viewDir * 55.0 + vec3(1.7))));
    skyColor += moonColor * (moonHalo + moonDisk * 1.15 * mare) * moonVis * moonHorizonMask;
  }

  // Seamless dense mist horizon blend matching fog.glsl 420m closure across low-to-mid horizon angles
  vec3 horizonColor = computeFogScatterColor(viewDir);
  float horizonBlend = smoothstep(0.12, 0.30, viewDir.y);
  vec3 finalSky = mix(horizonColor, skyColor, horizonBlend);
  // Keep a soft mist-veiled trace of solar radiance glowing through low-elevation dawn/sunset mist
  finalSky += sunRadiance * (1.0 - horizonBlend) * 0.32 * smoothstep(-0.02, 0.10, viewDir.y);

  // When submerged underwater, blend horizon/below-surface rays into serene underwater fog
  if (uUnderwater > 0.001) {
    vec3 uwSkyFog = computeUnderwaterFogColor(viewDir);
    float uwSnell = smoothstep(0.45, 0.78, viewDir.y);
    vec3 uwSkyTinted = mix(uwSkyFog, finalSky * vec3(0.58, 0.88, 0.94), uwSnell * 0.72);
    finalSky = mix(finalSky, uwSkyTinted, uUnderwater);
  }

  gl_FragColor = vec4(max(finalSky, vec3(0.0)), 1.0);
}
