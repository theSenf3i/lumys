#include "./common.glsl"

uniform float uGrassFadeStart;
uniform float uGrassFadeEnd;

attribute vec4 aBladeMeta;

varying vec3 vWorldPos;
varying vec3 vNormal;
varying float vHeightNorm;
varying vec4 vBladeMeta;
varying float vFadeAlpha;
varying float vPatchBlend;

float fbm2DGrassFast(vec2 p) {
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  return noise2D(p) * 0.68 + noise2D(rot * p * 2.04 + vec2(17.13, 31.71)) * 0.32;
}

void main() {
  vWorldPos = vec3(0.0);
  vNormal = vec3(0.0, 1.0, 0.0);
  vHeightNorm = saturate(position.y);
  vBladeMeta = aBladeMeta;
  vFadeAlpha = 0.0;
  vPatchBlend = 0.5;

  vec4 instOriginWorld = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
  float camDistXZ = length(instOriginWorld.xz - cameraPosition.xz);

  float fadeJitter = (aBladeMeta.x - 0.5) * 14.0;
  float fadeStart = max(8.0, uGrassFadeStart + fadeJitter);
  float fadeEnd = max(fadeStart + 6.0, uGrassFadeEnd + fadeJitter);
  float distFade = 1.0 - smoothstep(fadeStart, fadeEnd, camDistXZ);
  if (distFade <= 0.05) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }

  // Evaluate meadow brushstroke patch once per vertex instead of per fragment
  float macroMeadow = noise2D(instOriginWorld.xz * 0.011);
  float midPatch = noise2D(instOriginWorld.xz * 0.048 + vec2(7.1, 3.9));
  vPatchBlend = smoothstep(0.24, 0.76, macroMeadow * 0.56 + midPatch * 0.44);

  float bladeType = aBladeMeta.w;
  float isClover = step(0.18, bladeType) * (1.0 - step(0.36, bladeType));
  float isMossTuft = step(0.65, bladeType) * (1.0 - step(0.88, bladeType));
  float isReed = step(0.88, bladeType);

  float nearFullness = 1.12 + 0.24 * (1.0 - smoothstep(2.0, 28.0, camDistXZ));
  float scaleCurve = smoothstep(0.04, 1.0, distFade);
  float hScale = aBladeMeta.y * scaleCurve;
  float reedPlumeFlare = 1.0 + isReed * smoothstep(0.70, 1.0, saturate(position.y)) * 1.15;
  float rosetteFlare = mix(1.0, 1.75 + 0.85 * saturate(position.y), max(isClover, isMossTuft * 0.65));
  float wScale = aBladeMeta.z * mix(0.28, 1.15, scaleCurve) * nearFullness * rosetteFlare * reedPlumeFlare;

  // Flare clover & moss rosettes slightly outward horizontally for lush broadleaf groundcover
  vec3 spreadOffset = vec3(position.x * (rosetteFlare - 1.0) * 0.55, 0.0, position.z * (rosetteFlare - 1.0) * 0.55);
  vec3 localPos = vec3(position.x * wScale, position.y * hScale, position.z * wScale) + spreadOffset;

  vec4 worldPos = modelMatrix * instanceMatrix * vec4(localPos, 1.0);

  float hNorm = saturate(position.y);
  float bendWeight = hNorm * hNorm;

  // Smooth 2-octave wind waves synced to uWindDir & uWindStrength
  vec2 windUV = instOriginWorld.xz * 0.042 - uWindDir * (uTime * (0.45 + uWindStrength * 0.55));
  float gustWave = fbm2DGrassFast(windUV);
  float flutter = sin(uTime * (2.6 + aBladeMeta.x * 1.4) + instOriginWorld.x * 0.9 + instOriginWorld.z * 0.7) * 0.14;
  float stiffFactor = mix(1.0, 0.65, isReed) * mix(1.0, 0.42, max(isClover, isMossTuft));
  float windPush = ((gustWave * 0.85 + 0.15) * stiffFactor + flutter) * uWindStrength;

  // Radial player bending around uPlayerPos (bendRadius = 1.65m)
  vec2 toBlade = instOriginWorld.xz - uPlayerPos.xz;
  float playerDist = length(toBlade);
  vec2 pushDir = playerDist > 1e-3 ? toBlade / playerDist : vec2(1.0, 0.0);
  float playerHeightMask = smoothstep(-0.5, 2.2, uPlayerPos.y - instOriginWorld.y + 1.8);
  float playerBend = (1.0 - smoothstep(0.20, 1.65, playerDist)) * playerHeightMask;

  vec2 totalDispXZ = (uWindDir * windPush * 0.68 + pushDir * playerBend * 0.95) * bendWeight * hScale;
  float dispLen = length(totalDispXZ);
  worldPos.xz += totalDispXZ;
  worldPos.y -= min(dispLen * dispLen * 0.28, hNorm * hScale * 0.45);

  vec3 instNormal = mat3(modelMatrix) * mat3(instanceMatrix) * normal;
  float nLen = length(instNormal);
  vec3 baseWorldN = nLen > 1e-4 ? instNormal / nLen : vec3(0.0, 1.0, 0.0);
  vec3 bentN = baseWorldN + vec3(totalDispXZ.x * 0.22, 0.0, totalDispXZ.y * 0.22);
  vNormal = normalize(mix(bentN, vec3(0.0, 1.0, 0.0), mix(0.56, 0.78, max(isClover, isMossTuft))));

  vWorldPos = worldPos.xyz;
  vHeightNorm = hNorm;
  vFadeAlpha = distFade;

  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
