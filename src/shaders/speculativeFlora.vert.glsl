#include "./common.glsl"

uniform float uSpecFadeStart;
uniform float uSpecFadeEnd;
uniform float uSpecBendable;

attribute vec4 aSpecMeta;

varying vec3 vWorldPos;
varying vec3 vNormal;
varying vec4 vSpecMeta;
varying float vFadeAlpha;
varying float vPartMask;

void main() {
  vWorldPos = vec3(0.0);
  vNormal = vec3(0.0, 1.0, 0.0);
  vSpecMeta = aSpecMeta;
  vFadeAlpha = 1.0;
  vPartMask = aSpecMeta.x;

  mat4 worldMat = modelMatrix;
  #ifdef USE_INSTANCING
    worldMat = modelMatrix * instanceMatrix;
  #endif

  vec4 instOrigin = worldMat * vec4(0.0, 0.0, 0.0, 1.0);
  float instHue = hash12(instOrigin.xz + vec2(19.3, 7.1));
  float instSeed = hash12(instOrigin.xz);
  vSpecMeta = vec4(instHue, aSpecMeta.y, aSpecMeta.z, instSeed);
  float camDist = length(instOrigin.xz - cameraPosition.xz);
  float distFade = 1.0 - smoothstep(uSpecFadeStart, uSpecFadeEnd, camDist);
  if (distFade <= 0.05) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vFadeAlpha = 0.0;
    return;
  }

  // Prevent sub-pixel dropout of distant glowing lantern pods & blossoms at night
  float nightBioScale = mix(
    1.0,
    1.58,
    smoothstep(45.0, 240.0, camDist) * smoothstep(0.25, 0.85, uBioluminescence)
  );
  vec3 localPos = position * smoothstep(0.05, 1.0, distFade);
  localPos.xz *= nightBioScale;
  localPos.y *= mix(1.0, 1.24, nightBioScale - 1.0);
  vec4 worldPos = worldMat * vec4(localPos, 1.0);

  if (aSpecMeta.z > 0.001) {
    float gust = fbm2D(instOrigin.xz * 0.045 - uWindDir * (uTime * (0.42 + uWindStrength * 0.45)));
    float flutter = sin(uTime * (2.2 + instSeed * 1.3) + instOrigin.x * 0.8 + instOrigin.z * 0.6) * 0.10;
    float windPush = ((gust * 0.8 + 0.2) + flutter) * uWindStrength;
    vec2 totalDispXZ = uWindDir * windPush * 0.38 * aSpecMeta.z;

    if (uSpecBendable > 0.5) {
      vec2 toPlayer = instOrigin.xz - uPlayerPos.xz;
      float pDist = length(toPlayer);
      vec2 pushDir = pDist > 1e-3 ? toPlayer / pDist : vec2(1.0, 0.0);
      float pMask = smoothstep(-0.5, 2.2, uPlayerPos.y - instOrigin.y + 1.8);
      float pBend = (1.0 - smoothstep(0.20, 1.65, pDist)) * pMask;
      totalDispXZ += pushDir * pBend * 0.82 * aSpecMeta.z;
    }

    float dispLen = length(totalDispXZ);
    worldPos.xz += totalDispXZ;
    worldPos.y -= min(dispLen * dispLen * 0.22, aSpecMeta.z * 0.35);
  }

  vec3 worldN = mat3(worldMat) * normal;
  float nLen = length(worldN);
  vNormal = nLen > 1e-4 ? worldN / nLen : vec3(0.0, 1.0, 0.0);
  vWorldPos = worldPos.xyz;
  vFadeAlpha = distFade;

  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
