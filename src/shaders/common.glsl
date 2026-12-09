#ifndef LUMYNS_COMMON_GLSL
#define LUMYNS_COMMON_GLSL

#define MAX_RIPPLES 16
#define PI 3.14159265359
#define TWO_PI 6.28318530718
#define HALF_PI 1.57079632679

uniform float uTime;
uniform float uDeltaTime;
uniform float uTimeOfDay;
uniform vec3 uSunDir;
uniform vec3 uMoonDir;
uniform vec3 uSunColor;
uniform float uSunIntensity;
uniform vec3 uAmbientSkyColor;
uniform vec3 uShadowTintColor;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uHeightFogDensity;
uniform float uHeightFogBase;
uniform float uBioluminescence;
uniform vec2 uWindDir;
uniform float uWindStrength;
uniform vec3 uPlayerPos;
uniform float uWaterLevel;
uniform float uUnderwater;
uniform float uSubmersionDepth;
uniform vec2 uResolution;
uniform float uQualityLevel;
uniform vec4 uRipples[MAX_RIPPLES];

float saturate(float x) {
  return clamp(x, 0.0, 1.0);
}

vec2 saturate(vec2 x) {
  return clamp(x, vec2(0.0), vec2(1.0));
}

vec3 saturate(vec3 x) {
  return clamp(x, vec3(0.0), vec3(1.0));
}

float safePow(float base, float exponent) {
  return pow(max(base, 1e-6), exponent);
}

float safeDiv(float num, float den) {
  return num / (den >= 0.0 ? max(den, 1e-5) : min(den, -1e-5));
}

float remap(float value, float inMin, float inMax, float outMin, float outMax) {
  float t = saturate(safeDiv(value - inMin, inMax - inMin));
  return mix(outMin, outMax, t);
}

float luma(vec3 color) {
  return dot(color, vec3(0.2126, 0.7152, 0.0722));
}

vec3 srgbToLinear(vec3 c) {
  vec3 safeC = max(c, vec3(0.0));
  vec3 low = safeC / 12.92;
  vec3 high = pow(max((safeC + 0.055) / 1.055, vec3(1e-6)), vec3(2.4));
  return mix(low, high, step(vec3(0.04045), safeC));
}

#define TERRAIN_WORLD_SIZE 2048.0
#define TERRAIN_HALF_SIZE 1024.0
#define TERRAIN_GRID_SIZE 1024.0
#define TERRAIN_MAX_IDX 1023.0
#define TERRAIN_CELL_SIZE (2048.0 / 1023.0)

vec2 terrainDataUV(vec2 worldXZ) {
  vec2 gridCoord = clamp((worldXZ + TERRAIN_HALF_SIZE) / TERRAIN_WORLD_SIZE, 0.0, 1.0) * TERRAIN_MAX_IDX;
  return (gridCoord + 0.5) / TERRAIN_GRID_SIZE;
}

vec2 terrainGridCoord(vec2 worldXZ) {
  return clamp(
    ((worldXZ + TERRAIN_HALF_SIZE) / TERRAIN_WORLD_SIZE) * TERRAIN_MAX_IDX,
    vec2(0.0),
    vec2(TERRAIN_MAX_IDX)
  );
}

float sampleTerrainR(sampler2D mapTex, vec2 worldXZ) {
  vec2 g = terrainGridCoord(worldXZ);
  ivec2 i0 = min(ivec2(floor(g)), ivec2(1022));
  vec2 f = g - vec2(i0);
  float v00 = texelFetch(mapTex, i0, 0).r;
  float v10 = texelFetch(mapTex, i0 + ivec2(1, 0), 0).r;
  float v01 = texelFetch(mapTex, i0 + ivec2(0, 1), 0).r;
  float v11 = texelFetch(mapTex, i0 + ivec2(1, 1), 0).r;
  return mix(mix(v00, v10, f.x), mix(v01, v11, f.x), f.y);
}

vec2 sampleTerrainRG(sampler2D mapTex, vec2 worldXZ) {
  vec2 g = terrainGridCoord(worldXZ);
  ivec2 i0 = min(ivec2(floor(g)), ivec2(1022));
  vec2 f = g - vec2(i0);
  vec2 v00 = texelFetch(mapTex, i0, 0).rg;
  vec2 v10 = texelFetch(mapTex, i0 + ivec2(1, 0), 0).rg;
  vec2 v01 = texelFetch(mapTex, i0 + ivec2(0, 1), 0).rg;
  vec2 v11 = texelFetch(mapTex, i0 + ivec2(1, 1), 0).rg;
  return mix(mix(v00, v10, f.x), mix(v01, v11, f.x), f.y);
}

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float hash13(vec3 p3) {
  p3 = fract(p3 * 0.1031);
  p3 += dot(p3, p3.zyx + 31.32);
  return fract((p3.x + p3.y) * p3.z);
}

float noise2D(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash12(i);
  float b = hash12(i + vec2(1.0, 0.0));
  float c = hash12(i + vec2(0.0, 1.0));
  float d = hash12(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float noise3D(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  vec3 u = f * f * (3.0 - 2.0 * f);
  float n000 = hash13(i);
  float n100 = hash13(i + vec3(1.0, 0.0, 0.0));
  float n010 = hash13(i + vec3(0.0, 1.0, 0.0));
  float n110 = hash13(i + vec3(1.0, 1.0, 0.0));
  float n001 = hash13(i + vec3(0.0, 0.0, 1.0));
  float n101 = hash13(i + vec3(1.0, 0.0, 1.0));
  float n011 = hash13(i + vec3(0.0, 1.0, 1.0));
  float n111 = hash13(i + vec3(1.0, 1.0, 1.0));
  float nx00 = mix(n000, n100, u.x);
  float nx10 = mix(n010, n110, u.x);
  float nx01 = mix(n001, n101, u.x);
  float nx11 = mix(n011, n111, u.x);
  float nxy0 = mix(nx00, nx10, u.y);
  float nxy1 = mix(nx01, nx11, u.y);
  return mix(nxy0, nxy1, u.z);
}

float fbm2D(vec2 p) {
  float sum = 0.0;
  float amp = 0.5;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 4; i++) {
    sum += amp * noise2D(p);
    p = rot * p * 2.02 + vec2(17.13, 31.71);
    amp *= 0.5;
  }
  return sum;
}

// Broad directional gouache brushstroke dab field (replaces noisy high-frequency micro-grain)
float kappaBrushPatch(vec2 uv) {
  vec2 warp = vec2(
    noise2D(uv * 0.45 + vec2(3.1, 7.9)),
    noise2D(uv * 0.45 + vec2(19.4, 2.7))
  );
  vec2 stroked = vec2(uv.x * 1.15 + uv.y * 0.35, uv.y * 0.72 - uv.x * 0.28) + (warp - 0.5) * 1.35;
  float broad = noise2D(stroked);
  float dab = noise2D(stroked * 2.05 + vec2(11.3, 5.7));
  return smoothstep(0.18, 0.82, broad * 0.68 + dab * 0.32);
}

// Soft-stepped 4-band gouache/cel painterly terminator warped gently by brushstroke noise
float kappaCelRamp(float ndl, float brushNoise) {
  float wrapped = saturate((ndl + 0.18) / 1.18);
  float w = clamp(wrapped + (brushNoise - 0.5) * 0.14, 0.0, 1.0);
  float band1 = smoothstep(0.16, 0.28, w) * 0.24;
  float band2 = smoothstep(0.38, 0.52, w) * 0.36;
  float band3 = smoothstep(0.66, 0.80, w) * 0.40;
  return mix(band1 + band2 + band3, wrapped, 0.18);
}

// Signature Kappa crisp thin luminous Fresnel silhouette rim-outline modulated by key light
float kappaRimOutline(vec3 N, vec3 V, vec3 L, float width, float soft) {
  float ndv = saturate(dot(N, V));
  float edge = 1.0 - ndv;
  float lo = clamp(1.0 - width - soft, 0.05, 0.96);
  float hi = clamp(1.0 - width, lo + 0.015, 0.995);
  float rim = smoothstep(lo, hi, edge);
  float keyAlign = smoothstep(-0.35, 0.55, dot(N, L)) * 0.65 + 0.35;
  return rim * keyAlign;
}

#endif
