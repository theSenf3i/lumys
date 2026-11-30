/// <reference lib="webworker" />

import type {
  TerrainWorkerRequest,
  TerrainWorkerResponse
} from '../core/TerrainData.ts';
import { generateValleyTerrain } from './terrainGenerator.ts';

const maybeScope = globalThis as unknown;
const workerScope: DedicatedWorkerGlobalScope | null =
  typeof DedicatedWorkerGlobalScope !== 'undefined' &&
  maybeScope instanceof DedicatedWorkerGlobalScope
    ? maybeScope
    : null;

if (workerScope !== null) {
  workerScope.addEventListener('message', (event: MessageEvent<TerrainWorkerRequest>) => {
    const payload = event.data;
    if (!payload || payload.type !== 'generate') {
      return;
    }

    const { requestId, seed } = payload;
    let lastProgress = -1;
    let lastStage = '';

    try {
      const data = generateValleyTerrain(seed, (progress: number, stage: string) => {
        const clampedProgress = Math.max(0, Math.min(1, progress));
        if (
          lastProgress < 0 ||
          clampedProgress >= 1 ||
          stage !== lastStage ||
          clampedProgress - lastProgress >= 0.04
        ) {
          lastProgress = clampedProgress;
          lastStage = stage;
          const progressMsg: TerrainWorkerResponse = {
            type: 'progress',
            requestId,
            progress: clampedProgress,
            stage
          };
          workerScope.postMessage(progressMsg);
        }
      });

      const transferables: Transferable[] = [
        data.heightMap.buffer,
        data.slopeMap.buffer,
        data.moistureMap.buffer,
        data.waterDepthMap.buffer,
        data.riverFlowMap.buffer
      ];

      const completeMsg: TerrainWorkerResponse = {
        type: 'complete',
        requestId,
        data
      };
      workerScope.postMessage(completeMsg, transferables);
    } catch (err: unknown) {
      const message =
        err instanceof Error && err.message.trim().length > 0
          ? err.message
          : 'Não foi possível gerar o vale.';
      const errorMsg: TerrainWorkerResponse = {
        type: 'error',
        requestId,
        message
      };
      workerScope.postMessage(errorMsg);
    }
  });
}
