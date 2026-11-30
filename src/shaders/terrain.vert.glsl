#include "./common.glsl"

uniform sampler2D uHeightMap;

varying vec3 vWorldPos;
varying vec3 vNormal;
varying float vCurvature;

void main() {
  vec4 worldPos = modelMatrix * vec4(position.x, 0.0, position.z, 1.0);
  float h = sampleTerrainR(uHeightMap, worldPos.xz);
  float skirtOffset = position.y < -0.5 ? position.y : 0.0;
  worldPos.y = h + skirtOffset;

  float e = TERRAIN_CELL_SIZE;
  float hL = sampleTerrainR(uHeightMap, worldPos.xz - vec2(e, 0.0));
  float hR = sampleTerrainR(uHeightMap, worldPos.xz + vec2(e, 0.0));
  float hD = sampleTerrainR(uHeightMap, worldPos.xz - vec2(0.0, e));
  float hU = sampleTerrainR(uHeightMap, worldPos.xz + vec2(0.0, e));

  vNormal = normalize(vec3(hL - hR, 2.0 * e, hD - hU));
  vCurvature = clamp((hL + hR + hD + hU) * 0.25 - h, -4.0, 4.0);
  vWorldPos = worldPos.xyz;

  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
