import * as THREE from 'three';
import {
  BloomEffect,
  EffectComposer,
  EffectPass,
  RenderPass,
  SMAAEffect,
  SMAAPreset,
  ToneMappingEffect,
  ToneMappingMode
} from 'postprocessing';
import {
  getQualityPreset,
  applyQualityUniforms,
  type QualityPresetConfig,
  type QualityPresetName
} from './QualityPresets';
import { DEFAULT_SEED, SeedRNG, normalizeSeed } from './SeedRNG';
import { SharedUniformsContext, PLAYER_EYE_HEIGHT } from './SharedUniforms';
import {
  TerrainData,
  type TerrainWorkerRequest,
  type TerrainWorkerResponse
} from './TerrainData';
import { TimeOfDayController } from './TimeOfDay';
import { LoadingIndicator } from '../ui/LoadingIndicator';
import { Clouds } from '../world/Clouds';
import { Foliage } from '../world/Foliage';
import { SkyAtmosphere } from '../world/SkyAtmosphere';
import { SpeculativeFlora } from '../world/SpeculativeFlora';
import { Terrain } from '../world/Terrain';
import { Water } from '../world/Water';
import { ColossalDirector } from '../colossals/ColossalDirector';
import { AudioEngine } from '../audio/AudioEngine';
import { FirstPersonController } from '../player/FirstPersonController';
import { ColossalFocus } from '../player/ColossalFocus';

export interface EngineOptions {
  canvas: HTMLCanvasElement;
  seed?: string;
  quality?: QualityPresetName;
  loadingIndicator?: LoadingIndicator;
  debugColossals?: boolean;
}

export class Engine {
  public readonly canvas: HTMLCanvasElement;
  public readonly renderer: THREE.WebGLRenderer;
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;
  public readonly composer: EffectComposer;
  public readonly shared: SharedUniformsContext;
  public readonly timeOfDay: TimeOfDayController;

  private qualityPreset: QualityPresetConfig;
  private seed: string;
  private seedRng: SeedRNG;
  private readonly loadingIndicator: LoadingIndicator;
  private terrainData: TerrainData | null = null;
  private terrain: Terrain | null = null;
  private water: Water | null = null;
  private foliage: Foliage | null = null;
  private speculativeFlora: SpeculativeFlora | null = null;
  private colossalDirector: ColossalDirector | null = null;
  private readonly debugColossals: boolean;
  private terrainWorker: Worker | null = null;
  private generationId = 0;
  private pendingGenResolve: ((data: TerrainData | null) => void) | null = null;
  private readonly drawingSize = new THREE.Vector2();

  private readonly skyAtmosphere: SkyAtmosphere;
  private readonly clouds: Clouds;
  private readonly audioEngine: AudioEngine;
  private readonly playerController: FirstPersonController;
  private readonly colossalFocus: ColossalFocus;

  private rafId: number | null = null;
  private lastTimestampMs = 0;
  private disposed = false;

  private readonly handleResizeBound: () => void;

  constructor(options: EngineOptions) {
    this.canvas = options.canvas;
    const width = Math.max(1, this.canvas.clientWidth || window.innerWidth);
    const height = Math.max(1, this.canvas.clientHeight || window.innerHeight);

    this.qualityPreset = getQualityPreset(options.quality ?? 'Ultra');
    this.debugColossals = Boolean(options.debugColossals);
    this.seed = normalizeSeed(options.seed ?? DEFAULT_SEED);
    this.seedRng = new SeedRNG(this.seed);
    this.loadingIndicator =
      options.loadingIndicator ??
      new LoadingIndicator(this.canvas.parentElement ?? document.body);

    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: false,
      powerPreference: 'high-performance'
    });
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.qualityPreset.pixelRatioCap));
    this.renderer.setSize(width, height, false);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(65, width / height, 0.2, 4500);
    this.camera.position.set(0, PLAYER_EYE_HEIGHT, 0);

    const drawingSize = new THREE.Vector2();
    this.renderer.getDrawingBufferSize(drawingSize);
    this.shared = new SharedUniformsContext(drawingSize.x, drawingSize.y);
    applyQualityUniforms(this.qualityPreset, this.shared);

    this.timeOfDay = new TimeOfDayController();
    this.timeOfDay.update(0, this.shared);

    this.skyAtmosphere = new SkyAtmosphere(this.shared, this.timeOfDay);
    this.scene.add(this.skyAtmosphere.getMesh());

    this.clouds = new Clouds(this.shared, this.qualityPreset);
    this.scene.add(this.clouds.getMesh());

    this.audioEngine = new AudioEngine({ seedRng: this.seedRng.fork('audio') });

    this.playerController = new FirstPersonController({
      camera: this.camera,
      domElement: this.canvas,
      onFootstep: (surface, speedNorm, waterDepth) => {
        this.audioEngine.triggerFootstep(surface, speedNorm, waterDepth);
      },
      onWaterRipple: (x, z, strength) => {
        this.addRipple(x, z, strength);
      }
    });

    this.colossalFocus = new ColossalFocus({
      camera: this.camera,
      domElement: this.canvas,
      getTerrainData: () => this.terrainData,
      getColossalDirector: () => this.colossalDirector,
      onFocusTargetChange: (colossalId, focused) => {
        this.audioEngine.setFocusTarget(colossalId, focused);
      }
    });

    this.composer = new EffectComposer(this.renderer, {
      frameBufferType: THREE.HalfFloatType,
      multisampling: 0
    });
    const renderPass = new RenderPass(this.scene, this.camera);
    const bloomEffect = new BloomEffect({
      mipmapBlur: true,
      luminanceThreshold: 1.05,
      luminanceSmoothing: 0.2,
      intensity: 0.42
    });
    const smaaEffect = new SMAAEffect({ preset: SMAAPreset.HIGH });
    const toneMappingEffect = new ToneMappingEffect({
      mode: ToneMappingMode.AGX
    });
    const effectPass = new EffectPass(
      this.camera,
      bloomEffect,
      smaaEffect,
      toneMappingEffect
    );
    this.composer.addPass(renderPass);
    this.composer.addPass(effectPass);

    this.handleResizeBound = () => this.resize();
    window.addEventListener('resize', this.handleResizeBound);
  }

  public getSeed(): string {
    return this.seed;
  }

  public getSeedRNG(): SeedRNG {
    return this.seedRng;
  }

  public getQualityPreset(): QualityPresetConfig {
    return this.qualityPreset;
  }

  public setQualityPreset(name: QualityPresetName): void {
    this.qualityPreset = getQualityPreset(name);
    applyQualityUniforms(this.qualityPreset, this.shared);
    this.renderer.setPixelRatio(
      Math.min(window.devicePixelRatio || 1, this.qualityPreset.pixelRatioCap)
    );
    this.resize();
    this.clouds.setQualityPreset(this.qualityPreset);
    this.terrain?.setQualityPreset(this.qualityPreset);
    this.water?.setQualityPreset(
      this.qualityPreset,
      Math.max(1, this.drawingSize.x),
      Math.max(1, this.drawingSize.y)
    );
    this.foliage?.setQualityPreset(this.qualityPreset);
    this.foliage?.update(this.camera.position, true);
    this.speculativeFlora?.setQualityPreset(this.qualityPreset);
  }

  public setTimeOfDay(value: number): void {
    this.timeOfDay.setTimeOfDay(value);
    this.timeOfDay.update(0, this.shared);
    this.skyAtmosphere.update(this.timeOfDay);
  }

  public addRipple(x: number, z: number, strength = 1.0): void {
    if (this.water) {
      this.water.addRipple(x, z, strength);
    } else {
      this.shared.pushRipple(x, z, strength);
    }
  }

  public getTerrainData(): TerrainData | null {
    return this.terrainData;
  }

  public getTerrain(): Terrain | null {
    return this.terrain;
  }

  public getWater(): Water | null {
    return this.water;
  }

  public getFoliage(): Foliage | null {
    return this.foliage;
  }

  public getSpeculativeFlora(): SpeculativeFlora | null {
    return this.speculativeFlora;
  }

  public getColossalDirector(): ColossalDirector | null {
    return this.colossalDirector;
  }

  public getAudioEngine(): AudioEngine {
    return this.audioEngine;
  }

  public getPlayerController(): FirstPersonController {
    return this.playerController;
  }

  public getColossalFocus(): ColossalFocus {
    return this.colossalFocus;
  }

  public unlockAudio(): Promise<boolean> {
    return this.audioEngine.unlock();
  }

  public isDebugColossals(): boolean {
    return this.debugColossals;
  }

  public getCamera(): THREE.PerspectiveCamera {
    return this.camera;
  }

  public getRenderer(): THREE.WebGLRenderer {
    return this.renderer;
  }

  public getScene(): THREE.Scene {
    return this.scene;
  }

  public setSeed(nextSeed: string): void {
    this.seed = normalizeSeed(nextSeed);
    this.seedRng = new SeedRNG(this.seed);
    this.shared.resetRipples();
  }

  public async generateValley(seed?: string): Promise<TerrainData | null> {
    if (this.disposed) {
      return null;
    }

    const genId = ++this.generationId;
    this.cancelActiveGeneration();

    this.setSeed(seed ?? this.seed);
    this.canvas.dataset.lumynsSeed = this.seed;
    this.canvas.dataset.lumynsState = 'generating';
    this.loadingIndicator.show(this.seed);

    return new Promise<TerrainData | null>((resolve) => {
      if (this.disposed || genId !== this.generationId) {
        resolve(null);
        return;
      }

      this.pendingGenResolve = resolve;
      let worker: Worker | null = null;

      const finish = (result: TerrainData | null): void => {
        if (worker && this.terrainWorker === worker) {
          worker.onmessage = null;
          worker.onerror = null;
          worker.onmessageerror = null;
          worker.terminate();
          this.terrainWorker = null;
        }
        if (this.pendingGenResolve === resolve) {
          this.pendingGenResolve = null;
        }
        resolve(result);
      };

      try {
        worker = new Worker(
          new URL('../workers/terrainWorker.ts', import.meta.url),
          { type: 'module' }
        );
        this.terrainWorker = worker;

        worker.onmessage = (event: MessageEvent<TerrainWorkerResponse>) => {
          if (this.disposed || genId !== this.generationId) {
            return;
          }
          const msg = event.data;
          if (!msg || msg.requestId !== genId) {
            return;
          }

          if (msg.type === 'progress') {
            this.loadingIndicator.setProgress(msg.progress, msg.stage);
            return;
          }

          if (msg.type === 'complete') {
            this.disposeWorldMeshes();
            if (this.terrainData) {
              this.terrainData.dispose();
            }
            const nextTerrain = new TerrainData(msg.data);
            this.terrainData = nextTerrain;

            const spawn = nextTerrain.spawnPoint;
            this.camera.position.set(
              spawn.x,
              spawn.y + PLAYER_EYE_HEIGHT,
              spawn.z
            );
            this.camera.lookAt(spawn.lookAtX, spawn.lookAtY, spawn.lookAtZ);
            this.camera.updateMatrixWorld(true);
            this.playerController.setTerrainData(nextTerrain);
            this.playerController.syncFromCamera();
            this.colossalFocus.reset();
            this.shared.uniforms.uPlayerPos.value.copy(this.camera.position);

            this.renderer.getDrawingBufferSize(this.drawingSize);
            const drawW = Math.max(1, this.drawingSize.x);
            const drawH = Math.max(1, this.drawingSize.y);

            this.terrain = new Terrain(nextTerrain, this.shared, this.qualityPreset);
            this.scene.add(this.terrain.group);
            this.terrain.update(this.camera.position);

            this.water = new Water(
              nextTerrain,
              this.shared,
              this.qualityPreset,
              drawW,
              drawH
            );
            this.scene.add(this.water.mesh);

            this.foliage = new Foliage(
              nextTerrain,
              this.seedRng.fork('foliage'),
              this.shared,
              this.qualityPreset
            );
            this.scene.add(this.foliage.group);
            this.foliage.update(this.camera.position, true);

            this.speculativeFlora = new SpeculativeFlora(
              nextTerrain,
              this.terrain,
              this.foliage.getTreeAnchors(),
              this.seedRng.fork('speculative-flora'),
              this.shared,
              this.qualityPreset
            );
            this.scene.add(this.speculativeFlora.group);
            this.speculativeFlora.update(this.camera.position);

            this.colossalDirector = new ColossalDirector({
              scene: this.scene,
              terrainData: nextTerrain,
              shared: this.shared,
              seedRng: this.seedRng.fork('colossals'),
              onRipple: (x, z, strength) => this.addRipple(x, z, strength),
              debugColossals: this.debugColossals
            });
            this.colossalDirector.update(
              0,
              this.shared.uniforms.uTime.value,
              this.camera.position
            );
            this.audioEngine.update({
              dt: 0,
              camera: this.camera,
              timeOfDay: this.timeOfDay,
              shared: this.shared,
              terrainData: nextTerrain,
              colossalDirector: this.colossalDirector
            });

            this.loadingIndicator.setProgress(1, 'Vale pronto');
            this.loadingIndicator.hide(280);

            this.canvas.dataset.lumynsSeed = nextTerrain.seed;
            this.canvas.dataset.lumynsState = 'ready';
            this.canvas.dispatchEvent(
              new CustomEvent('lumyns:valley-ready', {
                bubbles: true,
                detail: {
                  seed: nextTerrain.seed,
                  waterCoverageRatio: nextTerrain.waterCoverageRatio,
                  spawnPoint: nextTerrain.spawnPoint
                }
              })
            );

            finish(nextTerrain);
            return;
          }

          if (msg.type === 'error') {
            this.canvas.dataset.lumynsState = 'error';
            this.loadingIndicator.setError(
              msg.message || 'Não foi possível gerar o vale.'
            );
            finish(null);
          }
        };

        worker.onerror = () => {
          if (this.disposed || genId !== this.generationId) {
            return;
          }
          this.canvas.dataset.lumynsState = 'error';
          this.loadingIndicator.setError('Não foi possível gerar o vale.');
          finish(null);
        };

        worker.onmessageerror = () => {
          if (this.disposed || genId !== this.generationId) {
            return;
          }
          this.canvas.dataset.lumynsState = 'error';
          this.loadingIndicator.setError('Não foi possível gerar o vale.');
          finish(null);
        };

        const request: TerrainWorkerRequest = {
          type: 'generate',
          requestId: genId,
          seed: this.seed
        };
        worker.postMessage(request);
      } catch {
        if (!this.disposed && genId === this.generationId) {
          this.canvas.dataset.lumynsState = 'error';
          this.loadingIndicator.setError('Não foi possível gerar o vale.');
        }
        finish(null);
      }
    });
  }

  private cancelActiveGeneration(): void {
    if (this.terrainWorker) {
      this.terrainWorker.onmessage = null;
      this.terrainWorker.onerror = null;
      this.terrainWorker.onmessageerror = null;
      this.terrainWorker.terminate();
      this.terrainWorker = null;
    }
    if (this.pendingGenResolve) {
      const resolvePending = this.pendingGenResolve;
      this.pendingGenResolve = null;
      resolvePending(null);
    }
  }

  public resize(): void {
    if (this.disposed) return;
    const width = Math.max(1, this.canvas.clientWidth || window.innerWidth);
    const height = Math.max(1, this.canvas.clientHeight || window.innerHeight);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
    this.composer.setSize(width, height);

    this.renderer.getDrawingBufferSize(this.drawingSize);
    const drawW = Math.max(1, this.drawingSize.x);
    const drawH = Math.max(1, this.drawingSize.y);
    this.shared.uniforms.uResolution.value.set(drawW, drawH);
    this.water?.resize(drawW, drawH);
  }

  public start(): void {
    if (this.disposed || this.rafId !== null) return;
    this.lastTimestampMs = performance.now();
    const tick = (nowMs: number): void => {
      if (this.disposed) return;
      const rawDelta = (nowMs - this.lastTimestampMs) * 0.001;
      this.lastTimestampMs = nowMs;
      const dt = Number.isFinite(rawDelta) ? Math.min(Math.max(rawDelta, 1e-4), 0.1) : 1 / 60;
      this.update(dt);
      this.render(dt);
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  public stop(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private update(dt: number): void {
    const u = this.shared.uniforms;
    u.uDeltaTime.value = dt;
    u.uTime.value += dt;

    const elapsed = u.uTime.value;
    const windAngle = 0.56 + Math.sin(elapsed * 0.015) * 0.18;
    u.uWindDir.value.set(Math.cos(windAngle), Math.sin(windAngle)).normalize();
    u.uWindStrength.value = 0.52 + 0.18 * Math.sin(elapsed * 0.09) + 0.08 * Math.sin(elapsed * 0.23);

    this.timeOfDay.update(dt, this.shared);
    this.skyAtmosphere.update(this.timeOfDay);
    this.clouds.update(dt);

    this.playerController.update(dt);
    this.colossalFocus.update(dt);

    u.uPlayerPos.value.copy(this.camera.position);
    this.terrain?.update(this.camera.position);
    this.foliage?.update(this.camera.position);
    this.speculativeFlora?.update(this.camera.position);
    this.colossalDirector?.update(dt, u.uTime.value, this.camera.position);
    this.audioEngine.update({
      dt,
      camera: this.camera,
      timeOfDay: this.timeOfDay,
      shared: this.shared,
      terrainData: this.terrainData,
      colossalDirector: this.colossalDirector
    });
  }

  private render(dt: number): void {
    this.water?.update(this.camera, this.renderer, this.scene);
    this.composer.render(dt);
  }

  private disposeWorldMeshes(): void {
    this.colossalFocus.reset();
    this.playerController.setTerrainData(null);
    if (this.colossalDirector) {
      this.colossalDirector.dispose();
      this.colossalDirector = null;
    }
    if (!this.disposed) {
      this.audioEngine.resetForNewWorld(this.seed);
    }
    if (this.speculativeFlora) {
      this.scene.remove(this.speculativeFlora.group);
      this.speculativeFlora.dispose();
      this.speculativeFlora = null;
    }
    if (this.foliage) {
      this.scene.remove(this.foliage.group);
      this.foliage.dispose();
      this.foliage = null;
    }
    if (this.water) {
      this.scene.remove(this.water.mesh);
      this.water.dispose();
      this.water = null;
    }
    if (this.terrain) {
      this.scene.remove(this.terrain.group);
      this.terrain.dispose();
      this.terrain = null;
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.generationId++;
    this.cancelActiveGeneration();
    this.stop();
    window.removeEventListener('resize', this.handleResizeBound);

    this.disposeWorldMeshes();
    this.colossalFocus.dispose();
    this.playerController.dispose();
    this.audioEngine.dispose();
    if (this.terrainData) {
      this.terrainData.dispose();
      this.terrainData = null;
    }
    this.loadingIndicator.dispose();

    this.scene.remove(this.clouds.getMesh());
    this.clouds.dispose();
    this.scene.remove(this.skyAtmosphere.getMesh());
    this.skyAtmosphere.dispose();
    this.composer.dispose();
    this.renderer.dispose();
  }
}
