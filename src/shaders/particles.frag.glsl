#include "./common.glsl"
#include "./fog.glsl"

varying vec2 vUV;
varying vec3 vColor;
varying float vAlpha;
varying float vCamDist;

void main() {
  if (vAlpha <= 0.015) {
    discard;
  }

  float r2 = dot(vUV, vUV);
  if (r2 > 1.0) {
    discard;
  }

  float radial = exp(-r2 * 4.0) * (1.0 - smoothstep(0.55, 1.0, r2));
  float transmittance = exp(-vCamDist * uFogDensity * 0.55);
  vec3 col = vColor * radial * vAlpha * transmittance;

  gl_FragColor = vec4(max(col, vec3(0.0)), 1.0);
}
