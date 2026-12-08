import type { SharedUniformsContext } from './SharedUniforms';

export type QualityPresetName = 'Alto' | 'Ultra';

export interface QualityPresetConfig {
  readonly name: QualityPresetName;
  readonly qualityLevel: number;
  readonly grassChunkRadius: number;
  readonly grassDensityScale: number;
  readonly foliageDensityScale: number;
  readonly floraDensityScale: number;
  readonly worldTreeSporeScale: number;
  readonly waterReflectionScale: number;
  readonly cloudSteps: number;
  readonly terrainSegments: number;
  readonly shadowMapSize: number;
  readonly pixelRatioCap: number;
}

export const QUALITY_PRESETS: Record<QualityPresetName, QualityPresetConfig> = {
  Alto: {
    name: 'Alto',
    qualityLevel: 0.0,
    grassChunkRadius: 112,
    grassDensityScale: 0.60,
    foliageDensityScale: 0.70,
    floraDensityScale: 0.68,
    worldTreeSporeScale: 0.65,
    waterReflectionScale: 0.5,
    cloudSteps: 16,
    terrainSegments: 256,
    shadowMapSize: 1024,
    pixelRatioCap: 1.5
  },
  Ultra: {
    name: 'Ultra',
    qualityLevel: 1.0,
    grassChunkRadius: 160,
    grassDensityScale: 1.0,
    foliageDensityScale: 1.0,
    floraDensityScale: 1.0,
    worldTreeSporeScale: 1.0,
    waterReflectionScale: 1.0,
    cloudSteps: 32,
    terrainSegments: 512,
    shadowMapSize: 2048,
    pixelRatioCap: 2.0
  }
};

export function getQualityPreset(name: QualityPresetName): QualityPresetConfig {
  return QUALITY_PRESETS[name];
}

export function applyQualityUniforms(
  preset: QualityPresetConfig,
  shared: SharedUniformsContext
): void {
  shared.uniforms.uQualityLevel.value = preset.qualityLevel;
}
