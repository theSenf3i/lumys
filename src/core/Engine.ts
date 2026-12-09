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
import {
  SharedUniformsContext,
  PLAYER_EYE_HEIGHT,
  WATER_LEVEL
} from './SharedUniforms';
import {
  PainterlyGradingEffect,
  VolumetricGodRaysEffect
} from './PostProcessingEffects';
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
import { WorldTree } from '../world/WorldTree';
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
  startInGameplay?: boolean;
  onLockChange?: (locked: boolean) => void;
  onAfterUpdate?: () => void;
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
  private worldTree: WorldTree | null = null;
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
  private readonly godRaysEffect: VolumetricGodRaysEffect;
  private readonly bloomEffect: BloomEffect;
  private readonly painterlyGradingEffect: PainterlyGradingEffect;
  private readonly smaaEffect: SMAAEffect;
  private readonly toneMappingEffect: ToneMappingEffect;

  private titleActive: boolean;
  private titleOrbitTime = 0;
  private titleCameraOverridden = false;
  private onLockChangeCallback?: (locked: boolean) => void;
  private readonly onAfterUpdateCallback?: () => void;

  private rafId: number | null = null;
  private lastTimestampMs = 0;
  private smoothedFrameTimeMs = 16.67;
  private lastDrawCalls = 0;
  private lastTriangles = 0;
  private readonly rendererBackend: string;
  private readonly mainProjScreen = new THREE.Matrix4();
  private readonly mainFrustum = new THREE.Frustum();
  private disposed = false;

  private readonly handleResizeBound: () => void;

  constructor(options: EngineOptions) {
    this.canvas = options.canvas;
    const width = Math.max(1, this.canvas.clientWidth || window.innerWidth);
    const height = Math.max(1, this.canvas.clientHeight || window.innerHeight);

    this.qualityPreset = getQualityPreset(options.quality ?? 'Ultra');
    this.debugColossals = Boolean(options.debugColossals);
    this.titleActive = !options.startInGameplay;
    this.onLockChangeCallback = options.onLockChange;
    this.onAfterUpdateCallback = options.onAfterUpdate;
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
    this.renderer.info.autoReset = false;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.qualityPreset.pixelRatioCap));
    this.renderer.setSize(width, height, false);

    const gl = this.renderer.getContext();
    let backend = 'WebGL2';
    try {
      const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
      const unmasked = debugInfo ? gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) : null;
      const fallback = gl.getParameter(gl.RENDERER);
      if (typeof unmasked === 'string' && unmasked.trim().length > 0) {
        backend = unmasked.trim();
      } else if (typeof fallback === 'string' && fallback.trim().length > 0) {
        backend = fallback.trim();
      }
    } catch {
      // Keep default WebGL2 label when extension access is restricted
    }
    this.rendererBackend = backend;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(65, width / height, 0.2, 4500);
    this.camera.layers.enable(1);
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
      },
      onLockChange: (locked) => {
        this.onLockChangeCallback?.(locked);
      }
    });
    this.playerController.setEnabled(!this.titleActive);

    this.colossalFocus = new ColossalFocus({
      camera: this.camera,
      domElement: this.canvas,
      getTerrainData: () => this.terrainData,
      getColossalDirector: () => this.colossalDirector,
      onFocusTargetChange: (colossalId, focused) => {
        this.audioEngine.setFocusTarget(colossalId, focused);
      }
    });
    this.colossalFocus.setEnabled(!this.titleActive);

    this.composer = new EffectComposer(this.renderer, {
      frameBufferType: THREE.HalfFloatType,
      multisampling: 0
    });
    const renderPass = new RenderPass(this.scene, this.camera);
    this.godRaysEffect = new VolumetricGodRaysEffect(
      this.qualityPreset.name === 'Ultra' ? 20 : 12
    );
    this.bloomEffect = new BloomEffect({
      mipmapBlur: true,
      luminanceThreshold: 1.06,
      luminanceSmoothing: 0.22,
      intensity: 0.44
    });
    this.painterlyGradingEffect = new PainterlyGradingEffect();
    this.toneMappingEffect = new ToneMappingEffect({
      mode: ToneMappingMode.AGX
    });
    this.smaaEffect = new SMAAEffect({ preset: SMAAPreset.MEDIUM });

    const gradingPass = new EffectPass(
      this.camera,
      this.godRaysEffect,
      this.bloomEffect,
      this.painterlyGradingEffect,
      this.toneMappingEffect
    );
    const aaPass = new EffectPass(this.camera, this.smaaEffect);

    this.composer.addPass(renderPass);
    this.composer.addPass(gradingPass);
    this.composer.addPass(aaPass);

    if (this.titleActive) {
      this.updateTitleCamera();
    }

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
    const frustum = this.updateMainFrustum();
    this.foliage?.setQualityPreset(this.qualityPreset);
    this.foliage?.update(this.camera.position, true, frustum);
    this.speculativeFlora?.setQualityPreset(this.qualityPreset);
    this.speculativeFlora?.update(this.camera.position, frustum);
    this.worldTree?.setQualityPreset(this.qualityPreset);
    this.worldTree?.update(this.camera.position, frustum);
    this.godRaysEffect.setNumSteps(this.qualityPreset.name === 'Ultra' ? 20 : 12);
  }

  public isTitleActive(): boolean {
    return this.titleActive;
  }

  public setOnLockChange(callback: ((locked: boolean) => void) | undefined): void {
    this.onLockChangeCallback = callback;
  }

  public setTitleCameraOverridden(overridden: boolean): void {
    this.titleCameraOverridden = overridden;
  }

  public getLoadingIndicator(): LoadingIndicator {
    return this.loadingIndicator;
  }

  public enterGameplay(requestPointerLock = true): void {
    if (this.disposed) return;
    this.titleActive = false;
    this.titleCameraOverridden = false;

    if (this.terrainData && !this.terrainData.isDisposed()) {
      const spawn = this.terrainData.spawnPoint;
      this.camera.position.set(spawn.x, spawn.y + PLAYER_EYE_HEIGHT, spawn.z);
      this.camera.lookAt(spawn.lookAtX, spawn.lookAtY, spawn.lookAtZ);
      this.camera.updateMatrixWorld(true);
    }

    this.playerController.setEnabled(true);
    this.playerController.syncFromCamera();
    this.colossalFocus.setEnabled(true);
    this.colossalFocus.reset();
    this.shared.uniforms.uPlayerPos.value.copy(this.camera.position);
    this.syncUnderwaterUniforms();

    if (requestPointerLock) {
      this.playerController.lock();
    }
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

  public getWorldTree(): WorldTree | null {
    return this.worldTree;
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

  public getRendererBackend(): string {
    return this.rendererBackend;
  }

  public getFrameTimeMs(): number {
    return this.smoothedFrameTimeMs;
  }

  public getFps(): number {
    return 1000.0 / Math.max(0.5, this.smoothedFrameTimeMs);
  }

  public getDrawCalls(): number {
    return this.lastDrawCalls;
  }

  public getTriangles(): number {
    return this.lastTriangles;
  }

  public isReflectionSkipped(): boolean {
    return this.water?.isReflectionSkipped() ?? true;
  }

  public getVisibleTerrainChunkCount(): number {
    return this.terrain?.getVisibleChunkCount() ?? 0;
  }

  public getVisibleFoliageChunkCount(): number {
    return (
      (this.foliage?.getVisibleChunkCount() ?? 0) +
      (this.speculativeFlora?.getVisibleChunkCount() ?? 0)
    );
  }

  public getVisibleColossalCount(): number {
    return this.colossalDirector?.getVisibleColossalCount() ?? 0;
  }

  public updateMainFrustum(): THREE.Frustum {
    this.camera.updateMatrixWorld(false);
    this.mainProjScreen.multiplyMatrices(
      this.camera.projectionMatrix,
      this.camera.matrixWorldInverse
    );
    this.mainFrustum.setFromProjectionMatrix(this.mainProjScreen);
    return this.mainFrustum;
  }

  public syncUnderwaterUniforms(): void {
    const camY = this.camera.position.y;
    const waterY = this.shared.uniforms.uWaterLevel.value;
    const submerged = Number.isFinite(camY) && camY < waterY;
    this.shared.uniforms.uUnderwater.value = submerged ? 1.0 : 0.0;
    this.shared.uniforms.uSubmersionDepth.value = submerged
      ? Math.max(0.0, waterY - camY)
      : 0.0;
  }

  public syncCameraDiagnostics(): void {
    const frustum = this.updateMainFrustum();
    const pos = this.camera.position;
    this.syncUnderwaterUniforms();
    this.terrain?.update(pos, frustum);
    this.worldTree?.update(pos, frustum);
    this.foliage?.update(pos, true, frustum);
    this.speculativeFlora?.update(pos, frustum);
    this.colossalDirector?.update(0, this.shared.uniforms.uTime.value, pos);
    this.colossalDirector?.applyFrustumVisibility(frustum, pos, true);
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
            if (this.titleActive && !this.titleCameraOverridden) {
              this.updateTitleCamera();
            }
            this.shared.uniforms.uPlayerPos.value.copy(this.camera.position);
            this.syncUnderwaterUniforms();

            this.renderer.getDrawingBufferSize(this.drawingSize);
            const drawW = Math.max(1, this.drawingSize.x);
            const drawH = Math.max(1, this.drawingSize.y);

            const initFrustum = this.updateMainFrustum();
            this.terrain = new Terrain(nextTerrain, this.shared, this.qualityPreset);
            this.scene.add(this.terrain.group);
            this.terrain.update(this.camera.position, initFrustum);

            this.water = new Water(
              nextTerrain,
              this.shared,
              this.qualityPreset,
              drawW,
              drawH
            );
            this.scene.add(this.water.mesh);

            this.worldTree = new WorldTree(
              nextTerrain,
              this.seedRng.fork('world-tree'),
              this.shared,
              this.qualityPreset
            );
            this.scene.add(this.worldTree.group);
            this.worldTree.update(this.camera.position, initFrustum);

            const wtAnchor = this.worldTree.getAnchor();
            this.playerController.setWorldTreeAnchor(wtAnchor);
            this.playerController.syncFromCamera();

            this.foliage = new Foliage(
              nextTerrain,
              this.seedRng.fork('foliage'),
              this.shared,
              this.qualityPreset,
              wtAnchor
            );
            this.scene.add(this.foliage.group);
            this.foliage.update(this.camera.position, true, initFrustum);

            this.speculativeFlora = new SpeculativeFlora(
              nextTerrain,
              this.terrain,
              this.foliage.getTreeAnchors(),
              this.seedRng.fork('speculative-flora'),
              this.shared,
              this.qualityPreset,
              wtAnchor,
              this.foliage.getBoulderAnchors()
            );
            this.scene.add(this.speculativeFlora.group);
            this.speculativeFlora.update(this.camera.position, initFrustum);

            this.colossalDirector = new ColossalDirector({
              scene: this.scene,
              terrainData: nextTerrain,
              shared: this.shared,
              seedRng: this.seedRng.fork('colossals'),
              onRipple: (x, z, strength) => this.addRipple(x, z, strength),
              worldTreeExclusion: {
                x: wtAnchor.x,
                z: wtAnchor.z,
                radius: wtAnchor.colossalAvoidRadius
              },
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

            // Present one immediate frame of the newly built valley terrain, water, and flora
            // so the live canvas is guaranteed populated before valley-ready listeners fire
            this.render(1 / 60);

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
      const rawDeltaMs = nowMs - this.lastTimestampMs;
      this.lastTimestampMs = nowMs;
      if (Number.isFinite(rawDeltaMs)) {
        const clampedMs = Math.min(Math.max(rawDeltaMs, 0.5), 500.0);
        this.smoothedFrameTimeMs += (clampedMs - this.smoothedFrameTimeMs) * 0.15;
      }
      const rawDelta = rawDeltaMs * 0.001;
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

    if (this.titleActive) {
      if (!this.titleCameraOverridden) {
        this.titleOrbitTime += dt;
        this.updateTitleCamera();
      }
    } else {
      this.playerController.update(dt);
      this.colossalFocus.update(dt);
    }

    const frustum = this.updateMainFrustum();
    u.uPlayerPos.value.copy(this.camera.position);
    this.syncUnderwaterUniforms();
    this.terrain?.update(this.camera.position, frustum);
    this.worldTree?.update(this.camera.position, frustum);
    this.foliage?.update(this.camera.position, false, frustum);
    this.speculativeFlora?.update(this.camera.position, frustum);
    this.colossalDirector?.update(dt, u.uTime.value, this.camera.position);
    this.audioEngine.update({
      dt,
      camera: this.camera,
      timeOfDay: this.timeOfDay,
      shared: this.shared,
      terrainData: this.terrainData,
      colossalDirector: this.colossalDirector
    });

    const bio = Math.max(0.0, Math.min(1.0, u.uBioluminescence.value));
    this.bloomEffect.intensity = 0.38 + 0.14 * bio;
    this.bloomEffect.luminanceMaterial.threshold = 1.08 - 0.20 * bio;
    this.godRaysEffect.updateFromCamera(this.camera, this.shared, this.qualityPreset);
    this.painterlyGradingEffect.updateState(
      this.shared,
      this.titleActive ? 0.0 : this.colossalFocus.getFocusAmount()
    );
    this.onAfterUpdateCallback?.();
  }

  private updateTitleCamera(): void {
    const data = this.terrainData;
    if (!data || data.isDisposed()) {
      const t = this.titleOrbitTime * 0.04;
      this.camera.position.set(Math.sin(t) * 24.0, 28.0, 42.0 + Math.cos(t) * 12.0);
      this.camera.lookAt(Math.sin(t * 0.5) * 30.0, 12.0, -140.0);
      this.camera.updateMatrixWorld(true);
      return;
    }

    const spawn = data.spawnPoint;
    const dx = spawn.lookAtX - spawn.x;
    const dz = spawn.lookAtZ - spawn.z;
    const len = Math.hypot(dx, dz);
    const fwdX = len > 1e-4 ? dx / len : 0.0;
    const fwdZ = len > 1e-4 ? dz / len : -1.0;
    const rightX = -fwdZ;
    const rightZ = fwdX;

    const theta = this.titleOrbitTime * 0.045;
    const rawX =
      spawn.x +
      rightX * Math.sin(theta) * 34.0 +
      fwdX * (Math.cos(theta * 0.7) * 14.0 - 12.0);
    const rawZ =
      spawn.z +
      rightZ * Math.sin(theta) * 34.0 +
      fwdZ * (Math.cos(theta * 0.7) * 14.0 - 12.0);
    const cx = Math.max(-820, Math.min(820, rawX));
    const cz = Math.max(-820, Math.min(820, rawZ));
    const groundH = Math.max(data.sampleHeight(cx, cz), WATER_LEVEL);
    const cy = groundH + 14.5 + 3.5 * Math.sin(theta * 0.85);

    const lx = spawn.lookAtX + rightX * Math.sin(theta * 0.65) * 42.0;
    const lz = spawn.lookAtZ + rightZ * Math.sin(theta * 0.65) * 42.0;
    const ly = Math.max(data.sampleHeight(lx, lz), WATER_LEVEL) + 6.0;

    this.camera.position.set(cx, cy, cz);
    this.camera.lookAt(lx, ly, lz);
    this.camera.updateMatrixWorld(true);
  }

  private render(dt: number): void {
    const mainFrustum = this.updateMainFrustum();
    this.renderer.info.reset();
    this.water?.update(this.camera, this.renderer, this.scene, (reflFrustum, reflCamPos) => {
      this.colossalDirector?.applyFrustumVisibility(reflFrustum, reflCamPos, false);
    });
    this.colossalDirector?.applyFrustumVisibility(mainFrustum, this.camera.position, true);
    this.composer.render(dt);
    this.lastDrawCalls = this.renderer.info.render.calls;
    this.lastTriangles = this.renderer.info.render.triangles;
  }

  private disposeWorldMeshes(): void {
    this.colossalFocus.reset();
    this.playerController.setWorldTreeAnchor(null);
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
    if (this.worldTree) {
      this.scene.remove(this.worldTree.group);
      this.worldTree.dispose();
      this.worldTree = null;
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
