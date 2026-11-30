import * as THREE from 'three';
import cloudsVertGlsl from '../shaders/clouds.vert.glsl';
import cloudsFragGlsl from '../shaders/clouds.frag.glsl';
import type { QualityPresetConfig } from '../core/QualityPresets';
import type { SharedUniformsContext, SharedUniformsMap } from '../core/SharedUniforms';

const CLOUD_OFFSET_WRAP = 1048576.0;

interface CloudsUniforms extends SharedUniformsMap {
  uCloudOffset: THREE.IUniform<THREE.Vector2>;
  uCirrusOffset: THREE.IUniform<THREE.Vector2>;
  uCloudSteps: THREE.IUniform<number>;
}

export class Clouds {
  private readonly shared: SharedUniformsContext;
  private readonly geometry: THREE.IcosahedronGeometry;
  private readonly material: THREE.ShaderMaterial;
  private readonly mesh: THREE.Mesh;
  private readonly cloudOffsetUniform: THREE.IUniform<THREE.Vector2>;
  private readonly cirrusOffsetUniform: THREE.IUniform<THREE.Vector2>;
  private readonly cloudStepsUniform: THREE.IUniform<number>;
  private disposed = false;

  constructor(shared: SharedUniformsContext, preset: QualityPresetConfig) {
    this.shared = shared;
    this.cloudOffsetUniform = { value: new THREE.Vector2(0, 0) };
    this.cirrusOffsetUniform = { value: new THREE.Vector2(0, 0) };
    this.cloudStepsUniform = { value: preset.cloudSteps };

    this.geometry = new THREE.IcosahedronGeometry(100, 4);

    const uniforms: CloudsUniforms = {
      ...shared.uniforms,
      uCloudOffset: this.cloudOffsetUniform,
      uCirrusOffset: this.cirrusOffsetUniform,
      uCloudSteps: this.cloudStepsUniform
    };

    this.material = new THREE.ShaderMaterial({
      uniforms,
      vertexShader: cloudsVertGlsl,
      fragmentShader: cloudsFragGlsl,
      side: THREE.BackSide,
      transparent: true,
      premultipliedAlpha: true,
      blending: THREE.NormalBlending,
      depthWrite: false,
      depthTest: true,
      depthFunc: THREE.LessEqualDepth
    });

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.name = 'LumynsClouds';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -1;
  }

  public getMesh(): THREE.Mesh {
    return this.mesh;
  }

  public setQualityPreset(preset: QualityPresetConfig): void {
    if (this.disposed) return;
    this.cloudStepsUniform.value = preset.cloudSteps;
  }

  public update(deltaSeconds: number): void {
    if (this.disposed || !Number.isFinite(deltaSeconds) || deltaSeconds <= 0) {
      return;
    }
    const windDir = this.shared.uniforms.uWindDir.value;
    const windStrength = Math.max(0.0, this.shared.uniforms.uWindStrength.value);
    const speed = 7.5 + windStrength * 5.5;

    const offset = this.cloudOffsetUniform.value;
    offset.x = (offset.x + windDir.x * speed * deltaSeconds) % CLOUD_OFFSET_WRAP;
    offset.y = (offset.y + windDir.y * speed * deltaSeconds) % CLOUD_OFFSET_WRAP;
    if (offset.x < 0) offset.x += CLOUD_OFFSET_WRAP;
    if (offset.y < 0) offset.y += CLOUD_OFFSET_WRAP;

    // Sheared high-altitude jet-stream drift (+0.32 rad, 1.45x speed)
    const cosS = 0.94924;
    const sinS = 0.31457;
    const shearX = windDir.x * cosS - windDir.y * sinS;
    const shearY = windDir.x * sinS + windDir.y * cosS;
    const cirrusSpeed = speed * 1.45;
    const cirrus = this.cirrusOffsetUniform.value;
    cirrus.x = (cirrus.x + shearX * cirrusSpeed * deltaSeconds) % CLOUD_OFFSET_WRAP;
    cirrus.y = (cirrus.y + shearY * cirrusSpeed * deltaSeconds) % CLOUD_OFFSET_WRAP;
    if (cirrus.x < 0) cirrus.x += CLOUD_OFFSET_WRAP;
    if (cirrus.y < 0) cirrus.y += CLOUD_OFFSET_WRAP;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.mesh.parent) {
      this.mesh.parent.remove(this.mesh);
    }
    this.geometry.dispose();
    this.material.dispose();
  }
}
