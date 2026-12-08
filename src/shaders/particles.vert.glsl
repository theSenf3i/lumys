#include "./common.glsl"

uniform sampler2D uHeightMap;
uniform sampler2D uWaterDepthMap;

attribute vec4 aParticleData;
attribute vec4 aParticleParams;

varying vec2 vUV;
varying vec3 vColor;
varying float vAlpha;
varying float vCamDist;
varying float vShapeKind;

void main() {
  vUV = uv;
  vColor = vec3(0.0);
  vAlpha = 0.0;
  vCamDist = 0.0;
  vShapeKind = 0.0;

  float kind = aParticleData.w;
  float phase = aParticleData.z;
  float sizeM = aParticleParams.x;
  float speed = aParticleParams.y;
  float hueMix = aParticleParams.z;
  float heightSeed = aParticleParams.w;

  vec2 worldXZ = aParticleData.xy;
  float worldY = 0.0;
  float activeWeight = 0.0;
  float sizeBoost = 1.0;

  vec3 colPollenGold = srgbToLinear(vec3(1.0000, 0.9098, 0.4706));     // #FFE878 sunlit golden-lime mote
  vec3 colPollenLime = srgbToLinear(vec3(0.7686, 0.9608, 0.3451));     // #C4F558 chartreuse sunbeam spark
  vec3 colPetalCobalt = srgbToLinear(vec3(0.2196, 0.3922, 1.0000));    // #3864FF Kappa butterfly/petal blue
  vec3 colPetalOrchid = srgbToLinear(vec3(1.0000, 0.3608, 0.8392));    // #FF5CD6 orchid-magenta petal
  vec3 colPetalMonarch = srgbToLinear(vec3(1.0000, 0.5961, 0.2196));   // #FF9838 monarch butterfly orange
  vec3 colBioAmber = srgbToLinear(vec3(0.9490, 0.6510, 0.2863));       // #F2A649 amber firefly
  vec3 colBioCyan = srgbToLinear(vec3(0.2863, 0.9020, 0.8314));        // #49E6D4 cyan spore
  vec3 colBioEmerald = srgbToLinear(vec3(0.2196, 0.9490, 0.6039));     // #38F29A emerald spore
  vec3 colBioOrchid = srgbToLinear(vec3(0.9098, 0.3451, 0.8471));      // #E858D8 twilight orchid spore

  if (kind < 0.5) {
    // Kind 0: Daytime golden-lime sunbeam motes + drifting colorful meadow petals/butterflies (extra_t382s)
    bool isButterflyPetal = hueMix >= 0.66;
    vec2 drift = uWindDir * (uTime * (0.65 + uWindStrength * 0.95) * speed);
    vec2 flutter = isButterflyPetal
      ? vec2(sin(uTime * (1.8 + speed) + phase * TWO_PI), cos(uTime * (1.5 + speed * 0.8) + phase * 11.7)) * 1.45
      : vec2(0.0);
    vec2 rel = mod((aParticleData.xy + drift + flutter) - uPlayerPos.xz + 48.0, 96.0) - 48.0;
    worldXZ = uPlayerPos.xz + rel;

    float groundY = sampleTerrainR(uHeightMap, worldXZ);
    float wDepth = sampleTerrainR(uWaterDepthMap, worldXZ);
    float bob = isButterflyPetal
      ? sin(uTime * (2.6 + speed) + phase * TWO_PI) * 0.52
      : sin(uTime * 0.95 + phase * TWO_PI) * 0.36;
    worldY = groundY + 0.55 + heightSeed * (isButterflyPetal ? 4.2 : 7.0) + bob;

    float dayVis = (1.0 - smoothstep(0.18, 0.58, uBioluminescence)) * smoothstep(-0.02, 0.10, uSunDir.y);
    float dryMask = 1.0 - smoothstep(0.12, 0.55, wDepth);
    float sunGlint = 0.72 + 0.55 * safePow(0.5 + 0.5 * sin(uTime * 1.9 + phase * TWO_PI), 2.0);
    activeWeight = dayVis * dryMask * 0.94 * sunGlint;

    if (isButterflyPetal) {
      vShapeKind = 1.0;
      sizeBoost = 1.55;
      float pSel = fract(hueMix * 9.37);
      vec3 pCol = pSel < 0.34
        ? colPetalMonarch
        : (pSel < 0.67 ? colPetalCobalt : colPetalOrchid);
      float wingFlap = 0.72 + 0.28 * abs(sin(uTime * (7.5 + speed * 3.0) + phase * 19.0));
      vColor = pCol * (1.28 * wingFlap);
    } else {
      vColor = mix(colPollenGold * 1.32, colPollenLime * 1.28, hueMix * 1.5);
    }
  } else if (kind < 1.5) {
    // Kind 1: Nocturnal vibrant fireflies (cyan, emerald, orchid & amber)
    vec2 wander = vec2(
      sin(uTime * 0.45 * speed + phase * TWO_PI),
      cos(uTime * 0.38 * speed + phase * 9.13)
    ) * 3.8;
    vec2 rel = mod((aParticleData.xy + wander) - uPlayerPos.xz + 52.0, 104.0) - 52.0;
    worldXZ = uPlayerPos.xz + rel;

    float groundY = sampleTerrainR(uHeightMap, worldXZ);
    worldY = max(groundY, uWaterLevel) + 0.45 + heightSeed * 4.0 + sin(uTime * 1.1 + phase * 11.3) * 0.45;

    float blink = safePow(0.5 + 0.5 * sin(uTime * (1.2 + speed * 0.9) + phase * TWO_PI), 2.8);
    activeWeight = smoothstep(0.18, 0.78, uBioluminescence) * (0.18 + 0.82 * blink);
    vec3 fCol = hueMix < 0.38
      ? colBioCyan
      : (hueMix < 0.66 ? colBioAmber : (hueMix < 0.84 ? colBioEmerald : colBioOrchid));
    vColor = fCol * 2.95;
  } else {
    // Kind 2: Rising nocturnal luminescent water spores
    float life = fract(uTime * 0.11 * speed + phase);
    worldXZ = aParticleData.xy
      + uWindDir * (life * 2.2 * uWindStrength)
      + vec2(sin(life * TWO_PI + phase * 7.0), cos(life * TWO_PI + phase * 5.0)) * 0.45;

    float groundY = sampleTerrainR(uHeightMap, worldXZ);
    worldY = max(groundY, uWaterLevel) + 0.08 + life * 5.5;

    float env = sin(life * PI);
    activeWeight = smoothstep(0.18, 0.78, uBioluminescence) * env;
    vColor = mix(colBioEmerald, colBioCyan, hueMix) * 2.55;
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

  float effectiveSize = (kind > 1.5
    ? max(sizeM, min(camDist * 0.0021, 0.44))
    : sizeM) * sizeBoost;

  vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  vec3 worldPos = centerWorld + (camRight * position.x + camUp * position.y) * effectiveSize;

  vAlpha = totalAlpha;
  vCamDist = camDist;

  gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
}
