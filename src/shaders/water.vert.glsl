#include "./common.glsl"

uniform mat4 uTextureMatrix;
uniform sampler2D uWaterDepthMap;

varying vec3 vWorldPos;
varying vec4 vReflectionCoord;

void main() {
  vec4 baseWorld = modelMatrix * vec4(position.x, 0.0, position.z, 1.0);
  baseWorld.y = uWaterLevel;

  float waterDepth = max(texture2D(uWaterDepthMap, terrainDataUV(baseWorld.xz)).r, 0.0);
  float waveMask = smoothstep(0.15, 0.85, waterDepth);

  float swellA = sin(baseWorld.x * 0.19 + baseWorld.z * 0.13 + uTime * 1.15);
  float swellB = cos(baseWorld.x * 0.11 - baseWorld.z * 0.23 + uTime * 0.85);
  float disp = (swellA * 0.016 + swellB * 0.012) * waveMask;

  for (int i = 0; i < MAX_RIPPLES; i++) {
    vec4 r = uRipples[i];
    float age = uTime - r.z;
    if (r.w > 0.001 && age > 0.0 && age < 4.5) {
      float d = length(baseWorld.xz - r.xy);
      float radius = age * 2.8;
      float dr = d - radius;
      float env = exp(-(dr * dr) * 1.2) * exp(-age * 0.85) * r.w;
      disp += sin(dr * 7.5) * env * 0.025 * waveMask;
    }
  }

  vec4 displacedWorld = vec4(baseWorld.x, uWaterLevel + clamp(disp, -0.045, 0.045), baseWorld.z, 1.0);
  vWorldPos = displacedWorld.xyz;
  vReflectionCoord = uTextureMatrix * vec4(baseWorld.x, uWaterLevel, baseWorld.z, 1.0);

  gl_Position = projectionMatrix * viewMatrix * displacedWorld;
}
