import * as THREE from 'three';
import {
  PLAYER_EYE_HEIGHT,
  TERRAIN_GRID_SIZE,
  WALKABLE_WATER_MAX_DEPTH,
  WATER_LEVEL,
  WORLD_SIZE
} from './WorldConstants';

export const MAX_RIPPLES = 16;
export {
  PLAYER_EYE_HEIGHT,
  TERRAIN_GRID_SIZE,
  WALKABLE_WATER_MAX_DEPTH,
  WATER_LEVEL,
  WORLD_SIZE
};

export interface SharedUniformsMap {
  [uniform: string]: THREE.IUniform<unknown>;
  uTime: THREE.IUniform<number>;
  uDeltaTime: THREE.IUniform<number>;
  uTimeOfDay: THREE.IUniform<number>;
  uSunDir: THREE.IUniform<THREE.Vector3>;
  uMoonDir: THREE.IUniform<THREE.Vector3>;
  uSunColor: THREE.IUniform<THREE.Color>;
  uSunIntensity: THREE.IUniform<number>;
  uAmbientSkyColor: THREE.IUniform<THREE.Color>;
  uShadowTintColor: THREE.IUniform<THREE.Color>;
  uFogColor: THREE.IUniform<THREE.Color>;
  uFogDensity: THREE.IUniform<number>;
  uHeightFogDensity: THREE.IUniform<number>;
  uHeightFogBase: THREE.IUniform<number>;
  uBioluminescence: THREE.IUniform<number>;
  uWindDir: THREE.IUniform<THREE.Vector2>;
  uWindStrength: THREE.IUniform<number>;
  uPlayerPos: THREE.IUniform<THREE.Vector3>;
  uWaterLevel: THREE.IUniform<number>;
  uUnderwater: THREE.IUniform<number>;
  uSubmersionDepth: THREE.IUniform<number>;
  uResolution: THREE.IUniform<THREE.Vector2>;
  uQualityLevel: THREE.IUniform<number>;
  uRipples: THREE.IUniform<THREE.Vector4[]>;
}

export class SharedUniformsContext {
  public readonly uniforms: SharedUniformsMap;
  private rippleCursor = 0;

  constructor(width: number, height: number) {
    const ripples: THREE.Vector4[] = [];
    for (let i = 0; i < MAX_RIPPLES; i++) {
      ripples.push(new THREE.Vector4(0, 0, -1000, 0));
    }

    this.uniforms = {
      uTime: { value: 0.0 },
      uDeltaTime: { value: 1 / 60 },
      uTimeOfDay: { value: 0.275 },
      uSunDir: { value: new THREE.Vector3(0.9, 0.16, 0.34).normalize() },
      uMoonDir: { value: new THREE.Vector3(-0.85, -0.02, -0.34).normalize() },
      uSunColor: { value: new THREE.Color().setStyle('#FFB076', THREE.SRGBColorSpace) },
      uSunIntensity: { value: 1.65 },
      uAmbientSkyColor: { value: new THREE.Color().setStyle('#6A7DA6', THREE.SRGBColorSpace) },
      uShadowTintColor: { value: new THREE.Color().setStyle('#334575', THREE.SRGBColorSpace) },
      uFogColor: { value: new THREE.Color().setStyle('#D9B69C', THREE.SRGBColorSpace) },
      uFogDensity: { value: 0.00165 },
      uHeightFogDensity: { value: 0.036 },
      uHeightFogBase: { value: 18.0 },
      uBioluminescence: { value: 0.25 },
      uWindDir: { value: new THREE.Vector2(0.84, 0.54).normalize() },
      uWindStrength: { value: 0.55 },
      uPlayerPos: { value: new THREE.Vector3(0, PLAYER_EYE_HEIGHT, 0) },
      uWaterLevel: { value: WATER_LEVEL },
      uUnderwater: { value: 0.0 },
      uSubmersionDepth: { value: 0.0 },
      uResolution: { value: new THREE.Vector2(Math.max(1, width), Math.max(1, height)) },
      uQualityLevel: { value: 1.0 },
      uRipples: { value: ripples }
    };
  }

  public pushRipple(x: number, z: number, strength: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(strength)) {
      return;
    }
    const clampedStrength = Math.max(0.0, Math.min(2.0, strength));
    const slot = this.uniforms.uRipples.value[this.rippleCursor];
    slot.set(x, z, this.uniforms.uTime.value, clampedStrength);
    this.rippleCursor = (this.rippleCursor + 1) % MAX_RIPPLES;
  }

  public resetRipples(): void {
    const ripples = this.uniforms.uRipples.value;
    for (let i = 0; i < MAX_RIPPLES; i++) {
      ripples[i].set(0, 0, -1000, 0);
    }
    this.rippleCursor = 0;
  }
}
