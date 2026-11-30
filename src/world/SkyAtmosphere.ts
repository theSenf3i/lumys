import * as THREE from 'three';
import skyVertGlsl from '../shaders/sky.vert.glsl';
import skyFragGlsl from '../shaders/sky.frag.glsl';
import type { SharedUniformsContext, SharedUniformsMap } from '../core/SharedUniforms';
import type { TimeOfDayController } from '../core/TimeOfDay';

interface SkyAtmosphereUniforms extends SharedUniformsMap {
  uSkyZenithColor: THREE.IUniform<THREE.Color>;
}

export class SkyAtmosphere {
  private readonly geometry: THREE.SphereGeometry;
  private readonly material: THREE.ShaderMaterial;
  private readonly mesh: THREE.Mesh;
  private readonly timeOfDay: TimeOfDayController;
  private readonly skyZenithUniform: THREE.IUniform<THREE.Color>;
  private disposed = false;

  constructor(shared: SharedUniformsContext, timeOfDay: TimeOfDayController) {
    this.timeOfDay = timeOfDay;
    this.skyZenithUniform = { value: timeOfDay.getSkyZenithColor() };

    this.geometry = new THREE.SphereGeometry(100, 48, 32);

    const uniforms: SkyAtmosphereUniforms = {
      ...shared.uniforms,
      uSkyZenithColor: this.skyZenithUniform
    };

    this.material = new THREE.ShaderMaterial({
      uniforms,
      vertexShader: skyVertGlsl,
      fragmentShader: skyFragGlsl,
      side: THREE.BackSide,
      transparent: false,
      depthWrite: false,
      depthTest: true,
      depthFunc: THREE.LessEqualDepth
    });

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.name = 'LumynsSkyAtmosphere';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -10;
  }

  public getMesh(): THREE.Mesh {
    return this.mesh;
  }

  public update(timeOfDay: TimeOfDayController = this.timeOfDay): void {
    if (this.disposed) return;
    timeOfDay.getSkyZenithColor(this.skyZenithUniform.value);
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
