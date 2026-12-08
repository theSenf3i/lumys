#include "./common.glsl"

#ifdef WORLD_TREE_SPORES
attribute vec4 aSporeData;
attribute vec4 aSporeParams;

varying vec2 vUV;
varying vec3 vColor;
varying float vAlpha;
varying float vCamDist;
varying float vElevY;
#else
attribute vec4 aStreamMeta;

varying vec3 vWorldPos;
varying vec4 vStreamMeta;
#endif

void main() {
#ifdef WORLD_TREE_SPORES
  vUV = uv;
  vColor = vec3(0.0);
  vAlpha = 0.0;
  vCamDist = 0.0;
  vElevY = 0.0;

  float phase = aSporeData.w;
  float orbitRadius = aSporeParams.x;
  float riseHeight = aSporeParams.y;
  float sizeM = aSporeParams.z;
  float hueSeed = aSporeParams.w;

  float speed = 0.048 + hueSeed * 0.036;
  float life = fract(uTime * speed + phase);
  float angle = life * TWO_PI * 1.75 + phase * TWO_PI;
  float radialSpread = orbitRadius * (0.55 + 0.65 * life);

  vec3 centerWorld = vec3(
    aSporeData.x + cos(angle) * radialSpread + uWindDir.x * (life * 6.5 * uWindStrength),
    aSporeData.y + life * riseHeight + sin(uTime * 0.9 + phase * 13.0) * 0.85,
    aSporeData.z + sin(angle) * radialSpread + uWindDir.y * (life * 6.5 * uWindStrength)
  );

  float camDist = length(centerWorld - cameraPosition);
  float elevMask = smoothstep(45.0, 140.0, centerWorld.y);
  float maxFadeDist = mix(360.0, 1250.0, elevMask);
  float distFade = 1.0 - smoothstep(maxFadeDist * 0.45, maxFadeDist, camDist);
  float lifeEnv = sin(life * PI);
  float twinkle = 0.68 + 0.32 * sin(uTime * 2.1 + phase * 19.0);
  float totalAlpha = lifeEnv * distFade * twinkle;

  if (totalAlpha <= 0.015) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }

  vec3 colCyan = srgbToLinear(vec3(0.2980, 0.9098, 0.7843));   // #4CE8C8
  vec3 colGold = srgbToLinear(vec3(0.9608, 0.8118, 0.4196));   // #F5CF6B
  vec3 colViolet = srgbToLinear(vec3(0.5412, 0.4863, 1.0000)); // #8A7CFF
  vec3 baseCol = hueSeed < 0.42
    ? colCyan
    : (hueSeed < 0.76 ? colGold : colViolet);
  float dayNightScale = mix(1.15, 2.35, smoothstep(0.15, 0.80, uBioluminescence));
  vColor = baseCol * dayNightScale;

  float effectiveSize = max(sizeM, min(camDist * 0.0032, sizeM * 2.8));
  vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  vec3 worldPos = centerWorld + (camRight * position.x + camUp * position.y) * effectiveSize;

  vAlpha = totalAlpha;
  vCamDist = camDist;
  vElevY = centerWorld.y;

  gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
#else
  vStreamMeta = aStreamMeta;
  float along = aStreamMeta.x;
  float streamKind = aStreamMeta.y;
  float phaseSeed = aStreamMeta.z;

  vec4 worldPos = modelMatrix * vec4(position, 1.0);
  float env = sin(along * PI);
  float waveA = sin(along * 5.0 - uTime * (streamKind < 0.5 ? 0.95 : 1.15) + phaseSeed * TWO_PI);
  float waveB = cos(along * 3.2 - uTime * 0.65 + phaseSeed * 11.3);
  float swayAmp = streamKind < 0.5 ? 3.8 * env : 0.75 * env;
  worldPos.x += waveA * swayAmp * 0.55;
  worldPos.y += waveB * swayAmp * (streamKind < 0.5 ? 0.52 : 0.18);
  worldPos.z += waveB * swayAmp * 0.55;

  vWorldPos = worldPos.xyz;
  gl_Position = projectionMatrix * viewMatrix * worldPos;
#endif
}
