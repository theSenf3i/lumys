#include "./common.glsl"

uniform float uSurfaceKind;
uniform float uArchetype;
uniform float uFoliageFadeStart;
uniform float uFoliageFadeEnd;

attribute vec3 aClusterCenter;
attribute float aWindWeight;
attribute float aAO;
attribute float aEdgeMask;

varying vec3 vWorldPos;
varying vec3 vNormal;
varying float vAO;
varying float vEdgeMask;
varying float vLocalY;
varying float vInstanceSeed;
varying float vFadeAlpha;
varying float vFrondT;

void main() {
  vWorldPos = vec3(0.0);
  vNormal = vec3(0.0, 1.0, 0.0);
  vAO = aAO;
  vEdgeMask = aEdgeMask;
  vLocalY = position.y;
  vInstanceSeed = 0.5;
  vFadeAlpha = 1.0;
  vFrondT = aClusterCenter.x;

  mat4 worldMat = modelMatrix;
  #ifdef USE_INSTANCING
    worldMat = modelMatrix * instanceMatrix;
  #endif

  vec4 instOrigin = worldMat * vec4(0.0, 0.0, 0.0, 1.0);
  float instSeed = hash12(instOrigin.xz);
  vInstanceSeed = instSeed;

  // Distance shrink & fade for giant ferns (uSurfaceKind == 2.0) and shrubs (uSurfaceKind == 4.0)
  float camDist = length(instOrigin.xz - cameraPosition.xz);
  float isFern = step(1.5, uSurfaceKind) * (1.0 - step(2.5, uSurfaceKind));
  float isShrub = step(3.5, uSurfaceKind);
  float isSmallPlant = clamp(isFern + isShrub, 0.0, 1.0);
  float distFade = 1.0 - smoothstep(uFoliageFadeStart, uFoliageFadeEnd, camDist);
  float plantScale = mix(1.0, mix(0.18, 1.0, distFade), isSmallPlant);
  vFadeAlpha = mix(1.0, distFade, isSmallPlant);

  if (vFadeAlpha <= 0.01) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }

  vec3 localPos = position * plantScale;

  vec3 localN = normal;
  if (uSurfaceKind > 0.5 && uSurfaceKind < 1.5) {
    // Sphere-projected smoothed normals for canopy clouds (skip for willow hanging curtains where aEdgeMask > 0.72)
    float isCurtain = step(0.72, aEdgeMask) * step(0.5, uArchetype) * (1.0 - step(1.5, uArchetype));
    vec3 radialRaw = position - aClusterCenter;
    float rLen = length(radialRaw);
    vec3 radialDir = rLen > 1e-4 ? radialRaw / rLen : normal;
    localN = normalize(mix(normal, radialDir, 0.58 * (1.0 - isCurtain)));
  } else if (uSurfaceKind > 1.5 && uSurfaceKind < 2.5) {
    localN = normalize(mix(normal, vec3(0.0, 1.0, 0.0), 0.32));
  } else if (uSurfaceKind > 3.5) {
    vec3 radialRaw = position - aClusterCenter;
    float rLen = length(radialRaw);
    vec3 radialDir = rLen > 1e-4 ? radialRaw / rLen : normal;
    localN = normalize(mix(normal, radialDir, 0.45));
  }

  vec4 worldPos = worldMat * vec4(localPos, 1.0);

  if (aWindWeight > 0.001) {
    float gust = fbm2D(instOrigin.xz * 0.032 - uWindDir * (uTime * 0.36));
    float sway = (gust * 0.7 + 0.3) * uWindStrength;
    float flutter = sin(uTime * (2.0 + instSeed * 1.1) + worldPos.x * 0.8 + worldPos.z * 0.7) * 0.16;
    float isWillowCurtain = step(0.5, uSurfaceKind) * (1.0 - step(1.5, uSurfaceKind)) * step(0.5, uArchetype) * (1.0 - step(1.5, uArchetype)) * step(0.72, aEdgeMask);
    float curtainSwing = sin(uTime * (1.55 + instSeed * 0.8) + worldPos.y * 0.65 + instOrigin.x * 0.3) * 0.22 * isWillowCurtain;
    vec2 windOffset = (uWindDir * (sway * 0.42 + curtainSwing) + vec2(-uWindDir.y, uWindDir.x) * flutter * uWindStrength) * aWindWeight;
    worldPos.xz += windOffset;
    worldPos.y -= min(dot(windOffset, windOffset) * 0.14, aWindWeight * 0.25);
  }

  vec3 worldN = mat3(worldMat) * localN;
  float wnLen = length(worldN);
  vNormal = wnLen > 1e-4 ? worldN / wnLen : vec3(0.0, 1.0, 0.0);
  vWorldPos = worldPos.xyz;

  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
