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
  float sunsetPhase = smoothstep(0.67, 0.72, uTimeOfDay) * (1.0 - smoothstep(0.79, 0.84, uTimeOfDay));
  // Painterly lavender-periwinkle mid-sky at Dawn vs warm copper-mauve mid-sky at Sunset
  float lowSunLavender = smoothstep(-0.18, 0.04, uSunDir.y) * (1.0 - smoothstep(0.16, 0.46, uSunDir.y));
  vec3 kappaLavenderMid = srgbToLinear(vec3(0.5608, 0.5020, 0.7255)); // #8F80B9 soft painterly mauve-periwinkle
  vec3 sunsetCopperMid = srgbToLinear(vec3(0.7843, 0.4667, 0.4902));  // #C8777D warm copper-rose mid-sky
  vec3 midTint = mix(kappaLavenderMid, sunsetCopperMid, sunsetPhase * 0.76);
  vec3 midDomeTarget = mix(upperSkyColor, mix(upperSkyColor, midTint, 0.46), lowSunLavender * (1.0 - smoothstep(0.10, 0.48, elev)));
  vec3 skyColor = mix(horizonBase, midDomeTarget, smoothstep(0.035, 0.54, elev));

  // Luminous horizon transition band: cool misty peach-lavender at Dawn vs golden-amber & copper-rose at Sunset
  float twilightWeight = smoothstep(-0.22, -0.02, uSunDir.y) * (1.0 - smoothstep(0.16, 0.46, uSunDir.y));
  if (twilightWeight > 1e-4) {
    float viewXZLen = length(viewDir.xz);
    vec2 viewDirH = viewXZLen > 1e-4 ? viewDir.xz / viewXZLen : vec2(0.0, 1.0);
    float sunXZLen = length(uSunDir.xz);
    vec2 sunDirH = sunXZLen > 1e-4 ? uSunDir.xz / sunXZLen : vec2(1.0, 0.0);
    float sunAzimuth = saturate(0.5 + 0.5 * dot(viewDirH, sunDirH));

    vec3 dawnApricot = mix(srgbToLinear(vec3(0.9098, 0.7608, 0.7098)), uSunColor, 0.42); // #E8C2B5 misty pearl-apricot
    vec3 dawnViolet = srgbToLinear(vec3(0.4157, 0.4471, 0.6667));                        // #6A72AA cool morning lavender
    vec3 dawnBand = mix(dawnViolet, dawnApricot, smoothstep(0.18, 0.88, sunAzimuth));

    vec3 sunsetGoldAmber = mix(srgbToLinear(vec3(1.0, 0.6235, 0.3020)), uSunColor, 0.45); // #FF9F4D molten golden-amber
    vec3 sunsetCopperRose = srgbToLinear(vec3(0.8471, 0.4196, 0.3882));                   // #D86B63 copper-rose belt
    vec3 sunsetBand = mix(sunsetCopperRose, sunsetGoldAmber, smoothstep(0.05, 0.84, sunAzimuth));

    vec3 twilightBand = mix(dawnBand, sunsetBand, sunsetPhase);
    float bandFalloff = mix(4.6, 3.4, sunsetPhase);
    float bandMask = exp(-elev * bandFalloff) * smoothstep(-0.01, 0.06, viewDir.y) * twilightWeight;
    skyColor = mix(skyColor, max(skyColor, twilightBand * mix(0.96, 1.12, sunsetPhase)), bandMask * mix(0.64, 0.80, sunsetPhase));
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

  // Seamless horizon blend matching fog.glsl scatter target at viewDir.y <= 0.04
  vec3 horizonColor = computeFogScatterColor(viewDir);
  float horizonBlend = smoothstep(0.04, 0.15, viewDir.y);
  vec3 finalSky = mix(horizonColor, skyColor, horizonBlend);

  gl_FragColor = vec4(max(finalSky, vec3(0.0)), 1.0);
}
