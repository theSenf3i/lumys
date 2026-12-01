#include "./common.glsl"

uniform sampler2D uHeightMap;
uniform sampler2D uWaterDepthMap;

attribute vec4 aParticleData;
attribute vec4 aParticleParams;

varying vec2 vUV;
varying vec3 vColor;
varying float vAlpha;
varying float vCamDist;

void main() {
  vUV = uv;
  vColor = vec3(0.0);
  vAlpha = 0.0;
  vCamDist = 0.0;

  float kind = aParticleData.w;
  float phase = aParticleData.z;
  float sizeM = aParticleParams.x;
  float speed = aParticleParams.y;
  float hueMix = aParticleParams.z;
  float heightSeed = aParticleParams.w;

  vec2 worldXZ = aParticleData.xy;
  float worldY = 0.0;
  float activeWeight = 0.0;

  vec3 colPollen = srgbToLinear(vec3(1.0, 0.9020, 0.7451));     // #FFE6BE warm sunlight pollen
  vec3 colBioAmber = srgbToLinear(vec3(0.9490, 0.6510, 0.2863)); // #F2A649 BIO_AMBER_SPORE
  vec3 colBioCyan = srgbToLinear(vec3(0.2863, 0.9020, 0.8314));  // #49E6D4 BIO_CYAN_GLOW
  vec3 colBioTurq = srgbToLinear(vec3(0.1804, 0.7216, 0.6745));  // #2EB8AC turquoise

  if (kind < 0.5) {
    // Kind 0: Daytime golden pollen drifting in sunbeams
    vec2 drift = uWindDir * (uTime * (0.65 + uWindStrength * 0.95) * speed);
    vec2 rel = mod((aParticleData.xy + drift) - uPlayerPos.xz + 48.0, 96.0) - 48.0;
    worldXZ = uPlayerPos.xz + rel;

    float groundY = sampleTerrainR(uHeightMap, worldXZ);
    float wDepth = sampleTerrainR(uWaterDepthMap, worldXZ);
    worldY = groundY + 0.45 + heightSeed * 6.5 + sin(uTime * 0.9 + phase * TWO_PI) * 0.35;

    float dayVis = (1.0 - smoothstep(0.15, 0.55, uBioluminescence)) * smoothstep(-0.02, 0.10, uSunDir.y);
    float dryMask = 1.0 - smoothstep(0.08, 0.45, wDepth);
    float sunGlint = 0.65 + 0.55 * safePow(0.5 + 0.5 * sin(uTime * 1.6 + phase * TWO_PI), 2.0);
    activeWeight = dayVis * dryMask * 0.88 * sunGlint;
    vColor = mix(colPollen * 1.18, colBioAmber * 1.15, hueMix * 0.50);
  } else if (kind < 1.5) {
    // Kind 1: Nocturnal fireflies
    vec2 wander = vec2(
      sin(uTime * 0.45 * speed + phase * TWO_PI),
      cos(uTime * 0.38 * speed + phase * 9.13)
    ) * 3.8;
    vec2 rel = mod((aParticleData.xy + wander) - uPlayerPos.xz + 52.0, 104.0) - 52.0;
    worldXZ = uPlayerPos.xz + rel;

    float groundY = sampleTerrainR(uHeightMap, worldXZ);
    worldY = max(groundY, uWaterLevel) + 0.45 + heightSeed * 3.8 + sin(uTime * 1.1 + phase * 11.3) * 0.45;

    float blink = safePow(0.5 + 0.5 * sin(uTime * (1.2 + speed * 0.9) + phase * TWO_PI), 3.0);
    activeWeight = smoothstep(0.20, 0.80, uBioluminescence) * (0.14 + 0.86 * blink);
    vColor = mix(colBioCyan, colBioAmber, hueMix) * 2.65;
  } else {
    // Kind 2: Rising nocturnal luminescent spores near water
    float life = fract(uTime * 0.11 * speed + phase);
    worldXZ = aParticleData.xy
      + uWindDir * (life * 2.2 * uWindStrength)
      + vec2(sin(life * TWO_PI + phase * 7.0), cos(life * TWO_PI + phase * 5.0)) * 0.45;

    float groundY = sampleTerrainR(uHeightMap, worldXZ);
    worldY = max(groundY, uWaterLevel) + 0.08 + life * 5.2;

    float env = sin(life * PI);
    activeWeight = smoothstep(0.20, 0.80, uBioluminescence) * env;
    vColor = mix(colBioTurq, colBioCyan, hueMix) * 2.25;
  }

  vec3 centerWorld = vec3(worldXZ.x, worldY, worldXZ.y);
  float camDist = length(centerWorld - cameraPosition);
  float distFade = kind > 1.5
    ? (1.0 - smoothstep(170.0, 350.0, camDist))
    : (1.0 - smoothstep(46.0, 98.0, camDist));
  float totalAlpha = activeWeight * distFade;

  if (totalAlpha <= 0.015) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }

  float effectiveSize = kind > 1.5
    ? max(sizeM, min(camDist * 0.0021, 0.44))
    : sizeM;

  // Camera-facing world-meter quad (resolution & reflection-RT independent)
  vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  vec3 worldPos = centerWorld + (camRight * position.x + camUp * position.y) * effectiveSize;

  vAlpha = totalAlpha;
  vCamDist = camDist;

  gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
}
