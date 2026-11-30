#include "./common.glsl"

attribute float aMistSeed;

varying vec3 vWorldPos;
varying vec2 vUv;
varying float vMistSeed;

void main() {
  vec3 pos = position;
  float edgeX = smoothstep(0.0, 0.35, uv.x);
  float drift = sin(uTime * 0.45 + aMistSeed * TWO_PI + uv.x * 2.5) * 0.85 * edgeX;
  pos.y += drift * 0.55;
  pos.x += drift * 0.45;

  vec4 worldPos = modelMatrix * vec4(pos, 1.0);
  vWorldPos = worldPos.xyz;
  vUv = uv;
  vMistSeed = aMistSeed;

  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
