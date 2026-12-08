#include "./common.glsl"

attribute float aVeinMask;
attribute float aTreeProgress;
attribute vec4 aTreeMeta;

varying vec3 vWorldPos;
varying vec3 vNormal;
varying vec2 vUv;
varying float vVeinMask;
varying float vTreeProgress;
varying vec4 vTreeMeta;

void main() {
  vUv = uv;
  vVeinMask = aVeinMask;
  vTreeProgress = aTreeProgress;
  vTreeMeta = aTreeMeta;

  float partKind = aTreeMeta.x;
  float windWeight = aTreeMeta.z;
  float seed = aTreeMeta.w;

  vec4 worldPos = modelMatrix * vec4(position, 1.0);

  if (windWeight > 0.001) {
    float gust = fbm2D(worldPos.xz * 0.014 - uWindDir * (uTime * 0.24));
    float sway = (gust * 0.65 + 0.35) * uWindStrength;

    if (partKind > 2.5) {
      // Pandoran hanging curtains: graceful multi-frequency pendulum sway
      float curtainWave = sin(uTime * (1.25 + seed * 0.65) + worldPos.x * 0.14 + worldPos.z * 0.12 - uv.y * 3.8);
      float crossWave = cos(uTime * (0.92 + seed * 0.5) + worldPos.z * 0.18 + uv.y * 2.4);
      vec2 perpWind = vec2(-uWindDir.y, uWindDir.x);
      vec2 dispXZ = (uWindDir * (sway * 1.45 + curtainWave * 0.72) + perpWind * crossWave * 0.58) * windWeight;
      worldPos.xz += dispXZ;
      worldPos.y += abs(curtainWave) * 0.25 * windWeight;
    } else if (partKind > 0.5) {
      // Sky-bough leaf clouds & glowing canopy blossoms
      float flutter = sin(uTime * (1.35 + seed * 0.75) + worldPos.x * 0.12 + worldPos.z * 0.11) * 0.42;
      vec2 perpWind = vec2(-uWindDir.y, uWindDir.x);
      vec2 dispXZ = (uWindDir * sway * 1.25 + perpWind * flutter * uWindStrength) * windWeight;
      worldPos.xz += dispXZ;
      worldPos.y += sin(uTime * 0.85 + seed * TWO_PI) * 0.24 * windWeight;
    } else {
      // Subtle monumental breath along high sky-bough tips
      float breath = sin(uTime * 0.42 + worldPos.x * 0.03 + worldPos.z * 0.03) * 0.48;
      worldPos.xz += uWindDir * (sway * 0.45 + breath * 0.25) * windWeight;
      worldPos.y += breath * 0.35 * windWeight;
    }
  }

  vec3 worldN = mat3(modelMatrix) * normal;
  float nLen = length(worldN);
  vNormal = nLen > 1e-4 ? worldN / nLen : vec3(0.0, 1.0, 0.0);
  vWorldPos = worldPos.xyz;

  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
