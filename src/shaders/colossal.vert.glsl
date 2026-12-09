#include "./common.glsl"

uniform float uSpecies;
uniform float uAnimPhase;
uniform vec4 uNeckGaze;
uniform vec4 uShaderMaskA;
uniform float uUseSpineSkin;
uniform vec3 uSpinePos[8];
uniform vec4 uSpineQuat[8];

attribute vec4 aColossalData;

varying vec3 vWorldPos;
varying vec3 vNormal;
varying vec3 vLocalPos;
varying vec3 vLocalNormal;
varying vec4 vColossalData;
varying vec2 vUv;

float skyRayWingWave(float span, float chordZ, float phase) {
  float safeSpan = clamp(span, 0.0, 1.0);
  float amp = 7.6 * safePow(safeSpan, 1.45);
  float wave = sin(phase - safeSpan * 2.65 - chordZ * 0.075) * amp;
  return wave;
}

float leviathanFinWave(float finT, float posZ, float phase) {
  float safeT = clamp(finT, 0.0, 1.0);
  float primary = sin(phase * 1.45 - safeT * 3.4 - posZ * 0.24) * 1.05;
  float ripple = cos(phase * 2.25 - safeT * 5.2 - posZ * 0.34) * 0.28;
  return (primary + ripple) * safeT * safeT;
}

vec3 quatRotate(vec4 q, vec3 v) {
  vec3 t = 2.0 * cross(q.xyz, v);
  vec3 res = v + q.w * t + cross(q.xyz, t);
  return res;
}

float leviathanRestZ(int idx) {
  float rz = -37.5;
  if (idx == 0) rz = 7.5;
  else if (idx == 1) rz = 0.5;
  else if (idx == 2) rz = -6.0;
  else if (idx == 3) rz = -12.5;
  else if (idx == 4) rz = -19.0;
  else if (idx == 5) rz = -25.5;
  else if (idx == 6) rz = -31.8;
  return rz;
}

void main() {
  vec3 restPos = position;
  vec3 pos = position;
  vec3 nrm = normal;
  float matZone = aColossalData.x;
  float waveCoord = aColossalData.w;
  float deformEnabled = step(0.5, uShaderMaskA.x);

  if (deformEnabled > 0.5 && uSpecies < 0.5 && uUseSpineSkin > 0.5) {
    // IslandTurtle: continuous 8-node sinuous neck + ancient head spine skinning (restZ in [0..73.5]m)
    float spineT = clamp(pos.z / 73.5, 0.0, 1.0);
    float fIdx = spineT * 7.0;
    vec3 skinPos = vec3(0.0);
    vec3 skinNrm = vec3(0.0);
    float wSum = 0.0;

    for (int k = 0; k < 8; k++) {
      float distIdx = abs(fIdx - float(k));
      float w = max(0.0, 1.0 - distIdx);
      w = w * w * (3.0 - 2.0 * w);
      if (w > 0.0001) {
        float restZ = float(k) * 10.5;
        vec3 off = vec3(pos.x, pos.y, pos.z - restZ);
        skinPos += (uSpinePos[k] + quatRotate(uSpineQuat[k], off)) * w;
        skinNrm += quatRotate(uSpineQuat[k], nrm) * w;
        wSum += w;
      }
    }

    if (wSum > 1e-4) {
      pos = skinPos / wSum;
      float snLen = length(skinNrm);
      nrm = snLen > 1e-4 ? skinNrm / snLen : nrm;
    }
  } else if (deformEnabled > 0.5 && uSpecies > 0.5 && uSpecies < 1.5) {
    // SkyRay: uv.y > 1.5 marks trailing whip tail and wing streamers
    if (uv.y > 1.5) {
      float tailAlong = clamp(waveCoord, 0.0, 1.0);
      float tailWeight = tailAlong * tailAlong;
      float phaseSpread = pos.x * 0.045;
      float swayX = sin(uAnimPhase * 1.15 - tailAlong * 5.2 + phaseSpread) * 4.6 * tailWeight;
      float swayY = cos(uAnimPhase * 0.90 - tailAlong * 4.4 + phaseSpread * 0.7) * 2.4 * tailWeight;
      pos.x += swayX;
      pos.y += swayY;
    } else if (matZone > 2.28 && matZone < 2.48 && waveCoord > 0.001) {
      // Nephele delicate head sensory barbels & cheek whiskers rippling gently in sky breeze
      float bT = clamp(waveCoord, 0.0, 1.0);
      float bW = bT * bT;
      pos.x += sin(uAnimPhase * 1.45 - bT * 3.6 + pos.x * 0.35) * 0.34 * bW;
      pos.y += cos(uAnimPhase * 1.15 - bT * 3.0) * 0.22 * bW;
    } else if (waveCoord > 0.001) {
      float span = clamp(waveCoord, 0.0, 1.0);
      float dy = skyRayWingWave(span, pos.z, uAnimPhase);
      float sideSign = pos.x >= 0.0 ? 1.0 : -1.0;
      float wingFold = (1.0 - cos(clamp(dy * 0.032, -1.2, 1.2))) * 3.6 * span;
      pos.y += dy;
      pos.x -= sideSign * wingFold;

      // Analytical / finite-difference normal tilt across undulating wing
      float epsSpan = 0.02;
      float spanNext = clamp(span + epsSpan, 0.0, 1.0);
      float dySpan = skyRayWingWave(spanNext, pos.z, uAnimPhase) - dy;
      float dxSpan = max(abs(spanNext - span) * 52.0, 0.25);
      float dYdX = sideSign * safeDiv(dySpan, dxSpan);

      float epsZ = 0.35;
      float dyZ = skyRayWingWave(span, pos.z + epsZ, uAnimPhase) - dy;
      float dYdZ = safeDiv(dyZ, epsZ);

      float surfSign = nrm.y >= 0.0 ? 1.0 : -1.0;
      vec3 tilted = nrm + vec3(-dYdX, 0.0, -dYdZ) * (0.85 * surfSign);
      float tLen = length(tilted);
      nrm = tLen > 1e-4 ? tilted / tLen : nrm;
    }
  } else if (deformEnabled > 0.5 && uSpecies > 2.5) {
    // DeepLeviathan (Thaumas): continuous 8-node spine skinning + expressive sail/fin/barbel waves
    if (uUseSpineSkin > 0.5) {
      if (matZone > 1.5 && matZone < 2.5 && waveCoord > 0.001) {
        float sailT = clamp(waveCoord, 0.0, 1.0);
        float sailWave = sin(uAnimPhase * 1.55 - pos.z * 0.24) * 0.52 * sailT * sailT;
        pos.x += sailWave;
        pos.y += cos(uAnimPhase * 1.15 - pos.z * 0.18) * 0.14 * sailT;
      }

      float spineT = clamp((7.5 - pos.z) / 45.0, 0.0, 1.0);
      float fIdx = spineT * 7.0;
      vec3 skinPos = vec3(0.0);
      vec3 skinNrm = vec3(0.0);
      float wSum = 0.0;

      for (int k = 0; k < 8; k++) {
        float distIdx = abs(fIdx - float(k));
        float w = max(0.0, 1.0 - distIdx);
        w = w * w * (3.0 - 2.0 * w);
        if (w > 0.0001) {
          vec3 off = vec3(pos.x, pos.y, pos.z - leviathanRestZ(k));
          skinPos += (uSpinePos[k] + quatRotate(uSpineQuat[k], off)) * w;
          skinNrm += quatRotate(uSpineQuat[k], nrm) * w;
          wSum += w;
        }
      }

      if (wSum > 1e-4) {
        pos = skinPos / wSum;
        float snLen = length(skinNrm);
        nrm = snLen > 1e-4 ? skinNrm / snLen : nrm;
      }
    } else if (uv.y > 1.5 && waveCoord > 0.001) {
      // Flowing sensory barbels & whisker ribbons streaming cleanly in current
      float bT = clamp(waveCoord, 0.0, 1.0);
      float bW = bT * bT;
      pos.x += sin(uAnimPhase * 1.65 - bT * 4.4 + pos.x * 0.45) * 1.15 * bW;
      pos.y += cos(uAnimPhase * 1.35 - bT * 3.8) * 0.68 * bW;
    } else if (matZone > 1.5 && matZone < 2.5 && waveCoord > 0.001) {
      float finT = clamp(waveCoord, 0.0, 1.0);
      float fy = leviathanFinWave(finT, pos.z, uAnimPhase);
      pos.y += fy;

      float fyZ = leviathanFinWave(finT, pos.z + 0.35, uAnimPhase) - fy;
      float dYdZ = safeDiv(fyZ, 0.35);
      float surfSign = nrm.y >= 0.0 ? 1.0 : -1.0;
      vec3 tilted = nrm + vec3(0.0, 0.0, -dYdZ) * (0.72 * surfSign);
      float tLen = length(tilted);
      nrm = tLen > 1e-4 ? tilted / tLen : nrm;
    }
  } else if (deformEnabled > 0.5 && uSpecies > 1.5 && uSpecies < 2.5) {
    // TallStrider (Penthos): continuous GPU neck bend + graceful weeping-willow mourning ribbons
    if (matZone > 1.5 && matZone < 2.5 && waveCoord > 0.001) {
      float plumeT = clamp(waveCoord, 0.0, 1.0);
      float bendW = plumeT * plumeT;
      if (matZone > 2.12) {
        // Long weeping-willow tendrils draping softly in wind
        float phase = uTime * 1.15 + pos.x * 0.42 + pos.z * 0.36;
        float gust = 0.65 + 0.35 * sin(uTime * 0.48 + pos.y * 0.14);
        pos.x += sin(phase - plumeT * 3.2) * 0.68 * bendW * gust;
        pos.z += (cos(phase * 0.82 - plumeT * 2.6) * 0.58 - 0.35 * uWindStrength) * bendW * gust;
        pos.y += sin(phase * 0.65 - plumeT * 2.2) * 0.18 * bendW;
      } else {
        // Ceremonial crown crest plumes & cheek ribbons
        float flutter = sin(uAnimPhase * 1.25 - plumeT * 3.2) * 0.36 * bendW;
        pos.y += flutter;
        pos.x += cos(uAnimPhase * 0.95 - plumeT * 2.6) * 0.24 * bendW;
      }
    } else if (matZone < 1.5 && waveCoord > 0.001) {
      float w = clamp(waveCoord, 0.0, 1.0);
      vec3 neckBase = vec3(0.0, 2.6, 4.6);
      vec3 rel = pos - neckBase;

      float swayEnv = w * smoothstep(0.0, 0.30, w);
      float swayX = cos(uNeckGaze.z * 0.42 - w * 2.2) * 0.72 * swayEnv * uNeckGaze.w;
      float swayZ = sin(uNeckGaze.z * 0.68 - w * 2.8) * 1.15 * swayEnv * uNeckGaze.w;
      rel.x += swayX;
      rel.z += swayZ;

      float wBend = safePow(w, 1.25);
      float angX = uNeckGaze.y * wBend;
      float angY = uNeckGaze.x * wBend;
      float cx = cos(angX);
      float sx = sin(angX);
      float cy = cos(angY);
      float sy = sin(angY);

      float ry1 = rel.y * cx - rel.z * sx;
      float rz1 = rel.y * sx + rel.z * cx;
      float rx2 = rel.x * cy + rz1 * sy;
      float rz2 = -rel.x * sy + rz1 * cy;
      pos = neckBase + vec3(rx2, ry1, rz2);

      float ny1 = nrm.y * cx - nrm.z * sx;
      float nz1 = nrm.y * sx + nrm.z * cx;
      float nx2 = nrm.x * cy + nz1 * sy;
      float nz2 = -nrm.x * sy + nz1 * cy;
      nrm = vec3(nx2, ny1, nz2);
    }
  }

  vec4 localWorldOrigin = modelMatrix * vec4(0.0, 0.0, 0.0, 1.0);
  vec4 worldPos = modelMatrix * vec4(pos, 1.0);

  // IslandTurtle: carapace miniature trees, cliff ferns, wildflowers & hanging rim vines sway gently in valley wind
  if (deformEnabled > 0.5 && uSpecies < 0.5 && matZone > 0.75 && matZone < 1.65 && waveCoord > 0.001) {
    vec2 gustUv = localWorldOrigin.xz * 0.018 - uWindDir * (uTime * 0.32);
    float gust = noise2D(gustUv) * 0.68 + noise2D(gustUv * 2.1 + vec2(4.7, 8.3)) * 0.32;
    float sway = (gust * 0.7 + 0.3) * uWindStrength;
    float flutter = sin(uTime * 1.85 + pos.x * 0.45 + pos.z * 0.45) * 0.22;
    vec2 windOff = (uWindDir * sway * 0.55 + vec2(-uWindDir.y, uWindDir.x) * flutter * uWindStrength) * waveCoord;
    worldPos.xz += windOff;
    worldPos.y -= min(dot(windOff, windOff) * 0.08, waveCoord * 0.18);
  }

  vec3 worldN = mat3(modelMatrix) * nrm;
  float wnLen = length(worldN);
  vNormal = wnLen > 1e-4 ? worldN / wnLen : vec3(0.0, 1.0, 0.0);
  float lnLen = length(normal);
  vLocalNormal = lnLen > 1e-4 ? normal / lnLen : vec3(0.0, 1.0, 0.0);
  vWorldPos = worldPos.xyz;
  vLocalPos = restPos;
  vColossalData = aColossalData;
  vUv = uv;

  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
