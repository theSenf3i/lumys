#include "./common.glsl"
#include "./fog.glsl"

uniform float uFadeAlpha;

varying vec3 vWorldPos;
varying vec2 vUv;
varying float vMistSeed;

void main() {
  if (uFadeAlpha <= 0.005) {
    discard;
  }

  vec2 flowUv = vec2(vUv.x * 2.4 - uTime * 0.055 + vMistSeed * 3.1, vUv.y * 1.8 + sin(uTime * 0.18 + vMistSeed) * 0.12);
  float nA = fbm2D(flowUv);
  float nB = fbm2D(flowUv * 1.9 + vec2(5.7, 2.3));
  float wisp = smoothstep(0.28, 0.78, nA * 0.62 + nB * 0.38);

  float edgeX = smoothstep(0.0, 0.24, vUv.x) * (1.0 - smoothstep(0.58, 1.0, vUv.x));
  float edgeY = smoothstep(0.0, 0.30, vUv.y) * (1.0 - smoothstep(0.66, 1.0, vUv.y));
  float alpha = wisp * edgeX * edgeY * 0.36 * saturate(uFadeAlpha);

  if (alpha <= 0.004) {
    discard;
  }

  vec3 ray = vWorldPos - cameraPosition;
  float rLen = length(ray);
  vec3 rayDir = rLen > 1e-4 ? ray / rLen : vec3(0.0, 0.0, -1.0);

  vec3 scatter = computeFogScatterColor(rayDir);
  float sunVis = smoothstep(-0.08, 0.12, uSunDir.y);
  vec3 mistCol = mix(scatter, uAmbientSkyColor * 0.88 + uSunColor * min(uSunIntensity, 1.5) * sunVis * 0.18, 0.32);
  mistCol = applyAtmosphericFog(mistCol, vWorldPos, cameraPosition);

  gl_FragColor = vec4(max(mistCol, vec3(0.0)), alpha);
}
