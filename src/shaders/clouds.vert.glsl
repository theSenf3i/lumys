varying vec3 vViewDir;

void main() {
  vViewDir = normalize(position);
  vec4 worldPos = vec4(cameraPosition + vViewDir * 100.0, 1.0);
  vec4 clipPos = projectionMatrix * viewMatrix * worldPos;
  gl_Position = vec4(clipPos.xy, clipPos.w * 0.999995, clipPos.w);
}
