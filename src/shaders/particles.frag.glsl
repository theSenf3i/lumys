#include "./common.glsl"
#include "./fog.glsl"

varying vec2 vUV;
varying vec3 vColor;
varying float vAlpha;
varying float vCamDist;
varying float vShapeKind;

void main() {
  if (vAlpha <= 0.015) {
    discard;
  }

  float radial = 0.0;
  if (vShapeKind > 0.5) {
    // Stylized fluttering butterfly / drifting petal silhouette
    vec2 p = abs(vUV);
    float wing = length(vec2((p.x - 0.34) * 1.45, p.y * 1.25));
    float d = min(wing, length(vec2(p.x * 2.4, p.y * 1.1)));
    if (d > 0.72) {
      discard;
    }
    radial = smoothstep(0.72, 0.18, d);
  } else {
    float r2 = dot(vUV, vUV);
    if (r2 > 1.0) {
      discard;
    }
    radial = exp(-r2 * 3.8) * (1.0 - smoothstep(0.55, 1.0, r2));
  }

  float transmittance = exp(-vCamDist * uFogDensity * 0.55);
  vec3 col = vColor * radial * vAlpha * transmittance;

  gl_FragColor = vec4(max(col, vec3(0.0)), 1.0);
}
