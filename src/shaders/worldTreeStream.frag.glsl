#include "./common.glsl"

#ifdef WORLD_TREE_SPORES
varying vec2 vUV;
varying vec3 vColor;
varying float vAlpha;
varying float vCamDist;
varying float vElevY;

void main() {
  if (vAlpha <= 0.015) {
    discard;
  }
  float r2 = dot(vUV, vUV);
  if (r2 > 1.0) {
    discard;
  }
  float radial = exp(-r2 * 4.2) * (1.0 - smoothstep(0.52, 1.0, r2));
  float elevClear = mix(1.0, 0.35, smoothstep(45.0, 125.0, vElevY));
  float transmittance = exp(-vCamDist * uFogDensity * 0.45 * elevClear);
  vec3 col = vColor * radial * vAlpha * transmittance;
  gl_FragColor = vec4(max(col, vec3(0.0)), 1.0);
}
#else
varying vec3 vWorldPos;
varying vec4 vStreamMeta;

void main() {
  float along = saturate(vStreamMeta.x);
  float streamKind = vStreamMeta.y;
  float phaseSeed = vStreamMeta.z;
  float crossV = clamp(vStreamMeta.w, -1.0, 1.0);

  vec3 colCyan = srgbToLinear(vec3(0.2980, 0.9098, 0.7843));   // #4CE8C8
  vec3 colGold = srgbToLinear(vec3(0.9608, 0.8118, 0.4196));   // #F5CF6B
  vec3 colViolet = srgbToLinear(vec3(0.5412, 0.4863, 1.0000)); // #8A7CFF

  float flowSpeed = streamKind < 0.5 ? 0.24 : 0.32;
  float flowCoord = along * 3.2 - uTime * flowSpeed + phaseSeed * 5.0;
  float centerShift = (fbm2D(vec2(flowCoord, phaseSeed * 7.0)) - 0.5) * 0.24;
  float dCross = abs(crossV - centerShift);
  float coreBand = safePow(max(1.0 - dCross, 0.0), 2.3);
  float innerCore = safePow(max(1.0 - dCross, 0.0), 5.8);

  float filamentA = 0.5 + 0.5 * sin(along * 10.0 - uTime * 1.65 + phaseSeed * TWO_PI);
  float filamentB = 0.5 + 0.5 * sin(along * 5.0 - uTime * 0.95 + phaseSeed * 3.7);
  float streamPattern = smoothstep(0.10, 0.94, filamentA * 0.58 + filamentB * 0.42);

  float endTaper = smoothstep(0.0, 0.12, along) * (1.0 - smoothstep(0.68, 1.0, along));
  float energyMask = endTaper * coreBand * (0.42 + 0.58 * streamPattern);

  float cyclePhase = 0.5 + 0.5 * sin(uTimeOfDay * TWO_PI * 2.0 + along * 4.0 - uTime * 0.35 + phaseSeed * 3.1);
  vec3 dayCol = mix(colGold, colCyan, saturate(0.45 + 0.45 * cyclePhase));
  vec3 nightCol = mix(colCyan, colViolet, saturate(0.20 + 0.70 * cyclePhase));
  vec3 streamCol = mix(dayCol, nightCol, smoothstep(0.16, 0.78, uBioluminescence));
  streamCol = mix(streamCol, vec3(1.0), innerCore * 0.32);

  // Sky-monument atmospheric visibility curve for streams above canopy height (y > 45m)
  float camDist = length(vWorldPos - cameraPosition);
  float elevMask = smoothstep(45.0, 120.0, vWorldPos.y);
  float fadeStart = mix(170.0, 560.0, elevMask);
  float fadeEnd = mix(410.0, 1180.0, elevMask);
  float distFade = 1.0 - smoothstep(fadeStart, fadeEnd, camDist);

  float skyBoost = streamKind < 0.5 ? 1.18 : 0.92;
  float timeStrength = mix(0.62, 1.48, smoothstep(0.15, 0.80, uBioluminescence));
  vec3 finalCol = streamCol * energyMask * distFade * skyBoost * timeStrength;

  gl_FragColor = vec4(max(finalCol, vec3(0.0)), 1.0);
}
#endif
