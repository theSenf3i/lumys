import * as THREE from 'three';
import type {
  AudioStateSnapshot,
  AudioVolumes,
  FootstepSurface
} from './audio/audioUtils';
import type { ColossalSpecies, ColossalState } from './colossals/ColossalBase';
import { Engine } from './core/Engine';
import type { QualityPresetName } from './core/QualityPresets';
import { generateReadableSeed, normalizeSeed } from './core/SeedRNG';
import type { DeepWaterZone, RiverPathNode, TerrainSpawnPoint } from './core/TerrainData';
import type { WorldTreeDiagnostics } from './world/WorldTree';
import type { FocusStateSnapshot } from './player/ColossalFocus';
import type { PlayerInputState, PlayerStateSnapshot } from './player/FirstPersonController';
import { FocusHint } from './ui/FocusHint';
import {
  DEFAULT_CAMERA_SENSITIVITY,
  MinimalMenu,
  getPtBrPhaseName,
  loadPersistedCameraSensitivity,
  loadPersistedQuality,
  loadPersistedVolumes,
  savePersistedCameraSensitivity,
  savePersistedQuality,
  savePersistedVolumes
} from './ui/MinimalMenu';
import { TitleOverlay } from './ui/TitleOverlay';

export interface UiStateSnapshot {
  titleVisible: boolean;
  titleReady: boolean;
  menuOpen: boolean;
  uiHidden: boolean;
  focusHintVisible: boolean;
  quality: QualityPresetName;
  seed: string;
  timeOfDay: number;
  timeFormatted: string;
  phaseName: string;
  timePaused: boolean;
  cameraSensitivity: number;
}

export interface LumynsDebugColossalSummary {
  id: string;
  species: ColossalSpecies;
  displayName: string;
  emotionPtBr: string;
  state: ColossalState;
  position: { x: number; y: number; z: number };
  headPosition: { x: number; y: number; z: number };
  focusTargetPosition: { x: number; y: number; z: number };
  distanceToCamera: number;
  boundingRadius: number;
  focused: boolean;
}

export interface LumynsDebugState {
  seed: string;
  quality: QualityPresetName;
  timeOfDay: number;
  waterCoverageRatio: number | null;
  geometries: number;
  textures: number;
  reflectionSize: { width: number; height: number } | null;
  spawnPoint: TerrainSpawnPoint | null;
  deepWaterZone: DeepWaterZone | null;
  riverMidpoint: RiverPathNode | null;
  worldTree: WorldTreeDiagnostics | null;
  visibleGrassInstances: number;
  rendererBackend: string;
  fps: number;
  frameTimeMs: number;
  drawCalls: number;
  triangles: number;
  reflectionSkipped: boolean;
  visibleTerrainChunks: number;
  visibleFoliageChunks: number;
  visibleColossals: number;
  debugColossals: boolean;
  activeColossals: LumynsDebugColossalSummary[];
  audio: AudioStateSnapshot;
  player: PlayerStateSnapshot;
  cameraSensitivity: number;
  isSwimming: boolean;
  isUnderwater: boolean;
  submersionDepth: number;
  focus: FocusStateSnapshot;
  ui: UiStateSnapshot;
}

export interface LumynsDebugApi {
  setCamera: (
    x: number,
    y: number,
    z: number,
    lookAtX: number,
    lookAtY: number,
    lookAtZ: number
  ) => void;
  setTimeOfDay: (value: number, pauseCycle?: boolean) => void;
  setQualityPreset: (name: QualityPresetName) => void;
  setCameraSensitivity: (value: number) => number;
  addRipple: (x: number, z: number, strength?: number) => void;
  generateValley: (seed?: string) => Promise<boolean>;
  sampleHeight: (x: number, z: number) => number | null;
  sampleWaterDepth: (x: number, z: number) => number | null;
  findNearestWater: (
    x: number,
    z: number
  ) => { x: number; z: number; distance: number; depth: number } | null;
  spawnColossal: (species: ColossalSpecies) => boolean;
  triggerColossalGaze: (species: ColossalSpecies, holdSeconds?: number) => boolean;
  departColossal: (species: ColossalSpecies) => boolean;
  setFocusedColossal: (id: string | null) => void;
  respawnDebugColossals: () => void;
  unlockAudio: () => Promise<boolean>;
  setAudioVolumes: (volumes: Partial<AudioVolumes>) => AudioVolumes;
  triggerFootstep: (
    surface: FootstepSurface,
    speedNorm?: number,
    waterDepth?: number
  ) => boolean;
  triggerColossalVoice: (species: ColossalSpecies) => boolean;
  setFocusTarget: (id: string | null, focused?: boolean) => void;
  setPlayerInput: (input: Partial<PlayerInputState> | null) => void;
  setFocusInput: (held: boolean) => void;
  getPlayerState: () => PlayerStateSnapshot;
  getFocusState: () => FocusStateSnapshot;
  getAudioState: () => AudioStateSnapshot;
  dismissTitle: () => void;
  openMenu: (open: boolean) => void;
  getUiState: () => UiStateSnapshot;
  getSeed: () => string;
  getState: () => LumynsDebugState;
}

declare global {
  interface Window {
    __lumynsDebug?: LumynsDebugApi;
  }
}

function parseQualityParam(raw: string | null): QualityPresetName {
  if (raw && raw.toLowerCase() === 'alto') {
    return 'Alto';
  }
  return 'Ultra';
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

function syncUrlSeed(seed: string, debugColossals: boolean): void {
  try {
    const url = new URL(window.location.href);
    url.searchParams.set('seed', seed);
    if (debugColossals) {
      url.searchParams.set('debugColossals', '1');
    } else {
      url.searchParams.delete('debugColossals');
    }
    window.history.replaceState(
      window.history.state,
      '',
      `${url.pathname}${url.search}${url.hash}`
    );
  } catch {
    // Ignore history.replaceState errors in restricted origins
  }
}

function bootstrap(): void {
  const canvas = document.getElementById('lumyns-canvas');
  if (!(canvas instanceof HTMLCanvasElement)) {
    throw new Error('Canvas #lumyns-canvas not found');
  }

  const appContainer = canvas.parentElement ?? document.body;
  const params = new URLSearchParams(window.location.search);
  const seedParam = params.get('seed');
  const initialSeed =
    seedParam && seedParam.trim().length > 0
      ? normalizeSeed(seedParam)
      : generateReadableSeed();
  const initialQuality = params.has('quality')
    ? parseQualityParam(params.get('quality'))
    : (loadPersistedQuality() ?? 'Ultra');
  const debugColossals = params.get('debugColossals') === '1';

  let uiHidden = false;
  let suppressNextTitleLock = false;
  let menuRef: MinimalMenu | null = null;
  let focusHintRef: FocusHint | null = null;

  const engine = new Engine({
    canvas,
    seed: initialSeed,
    quality: initialQuality,
    debugColossals,
    startInGameplay: false,
    onLockChange: (locked) => {
      if (engine.isTitleActive() || !menuRef) return;
      if (locked && menuRef.isOpen()) {
        setMenuOpen(false, false);
      } else if (!locked && !menuRef.isOpen() && !uiHidden) {
        setMenuOpen(true, false);
      }
    },
    onAfterUpdate: () => {
      if (!focusHintRef || !menuRef) return;
      const showFocusHint =
        !engine.isTitleActive() &&
        !menuRef.isOpen() &&
        !uiHidden &&
        engine.getColossalFocus().getAimedColossal() !== null &&
        !engine.getColossalFocus().isFocusing();
      focusHintRef.setVisible(showFocusHint);

      if (menuRef.isOpen()) {
        menuRef.updateLiveTime(
          engine.timeOfDay.getTimeOfDay(),
          engine.timeOfDay.getFormattedTime(),
          engine.timeOfDay.isPaused()
        );
      }
    }
  });

  const persistedVolumes = loadPersistedVolumes();
  if (persistedVolumes) {
    engine.getAudioEngine().setVolumes(persistedVolumes);
  }
  const persistedSensitivity = loadPersistedCameraSensitivity();
  engine
    .getPlayerController()
    .setLookSensitivity(persistedSensitivity ?? DEFAULT_CAMERA_SENSITIVITY);

  const timeParam = params.get('t');
  if (timeParam !== null) {
    const parsedTime = Number(timeParam);
    if (Number.isFinite(parsedTime)) {
      engine.setTimeOfDay(parsedTime);
    }
  }

  const titleOverlay = new TitleOverlay({
    container: appContainer,
    initialReady: false,
    onEnter: () => {
      void engine.unlockAudio();
      engine.enterGameplay(!suppressNextTitleLock);
    }
  });

  const focusHint = new FocusHint(appContainer);
  focusHintRef = focusHint;

  const setMenuOpen = (
    open: boolean,
    requestLockOnClose = false,
    immediate = false
  ): void => {
    if (!menuRef) return;
    if (engine.isTitleActive()) {
      menuRef.setOpen(false, true);
      return;
    }
    menuRef.setOpen(open, immediate);
    engine.getPlayerController().setMenuOpen(open);
    engine.getColossalFocus().setMenuOpen(open);
    if (open) {
      menuRef.setCurrentSeed(engine.getSeed());
      menuRef.setQualityPreset(engine.getQualityPreset().name);
      menuRef.setCameraSensitivity(engine.getPlayerController().getLookSensitivity());
      menuRef.setVolumes(engine.getAudioEngine().getVolumes());
      menuRef.updateLiveTime(
        engine.timeOfDay.getTimeOfDay(),
        engine.timeOfDay.getFormattedTime(),
        engine.timeOfDay.isPaused()
      );
      focusHint.setVisible(false);
    } else if (requestLockOnClose && !uiHidden) {
      engine.getPlayerController().lock();
    }
  };

  const minimalMenu = new MinimalMenu({
    container: appContainer,
    initialSeed: engine.getSeed(),
    initialQuality: engine.getQualityPreset().name,
    initialTimeOfDay: engine.timeOfDay.getTimeOfDay(),
    initialTimeFormatted: engine.timeOfDay.getFormattedTime(),
    initialTimePaused: engine.timeOfDay.isPaused(),
    initialVolumes: engine.getAudioEngine().getVolumes(),
    initialCameraSensitivity: engine.getPlayerController().getLookSensitivity(),
    onResume: () => {
      setMenuOpen(false, true);
    },
    onTimeOfDayChange: (value) => {
      engine.setTimeOfDay(value);
      minimalMenu.updateLiveTime(
        engine.timeOfDay.getTimeOfDay(),
        engine.timeOfDay.getFormattedTime(),
        engine.timeOfDay.isPaused()
      );
    },
    onToggleTimePause: () => {
      const paused = engine.timeOfDay.togglePause();
      minimalMenu.updateLiveTime(
        engine.timeOfDay.getTimeOfDay(),
        engine.timeOfDay.getFormattedTime(),
        paused
      );
      return paused;
    },
    onGenerateValley: async (seed) => {
      const result = await engine.generateValley(seed);
      const activeSeed = engine.getSeed();
      minimalMenu.setCurrentSeed(activeSeed);
      syncUrlSeed(activeSeed, debugColossals);
      if (result !== null) {
        setMenuOpen(false, false);
      }
      return result !== null;
    },
    onQualityChange: (quality) => {
      engine.setQualityPreset(quality);
      savePersistedQuality(quality);
    },
    onCameraSensitivityChange: (value) => {
      const applied = engine.getPlayerController().setLookSensitivity(value);
      savePersistedCameraSensitivity(applied);
    },
    onVolumesChange: (volumes) => {
      const next = engine.getAudioEngine().setVolumes(volumes);
      savePersistedVolumes(next);
    }
  });
  menuRef = minimalMenu;

  const getUiState = (): UiStateSnapshot => {
    const tod = engine.timeOfDay.getTimeOfDay();
    return {
      titleVisible: titleOverlay.isVisible(),
      titleReady: titleOverlay.isReady(),
      menuOpen: minimalMenu.isOpen(),
      uiHidden,
      focusHintVisible: focusHint.isVisible(),
      quality: engine.getQualityPreset().name,
      seed: engine.getSeed(),
      timeOfDay: tod,
      timeFormatted: engine.timeOfDay.getFormattedTime(),
      phaseName: getPtBrPhaseName(tod),
      timePaused: engine.timeOfDay.isPaused(),
      cameraSensitivity: engine.getPlayerController().getLookSensitivity()
    };
  };

  const handleValleyReady = (): void => {
    minimalMenu.setCurrentSeed(engine.getSeed());
    if (!titleOverlay.isReady()) {
      titleOverlay.setReady(true);
    }
  };
  canvas.addEventListener('lumyns:valley-ready', handleValleyReady);

  const handleUiKeyDown = (event: KeyboardEvent): void => {
    if (event.repeat || engine.isTitleActive()) {
      return;
    }

    if (event.code === 'Escape') {
      if (minimalMenu.isOpen()) {
        event.preventDefault();
        if (document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }
        setMenuOpen(false, false);
        return;
      }
      if (!engine.getPlayerController().isLocked() && !uiHidden) {
        event.preventDefault();
        setMenuOpen(true, false);
      }
      return;
    }

    if (isEditableTarget(event.target)) {
      return;
    }

    if (event.code === 'KeyH') {
      event.preventDefault();
      uiHidden = !uiHidden;
      minimalMenu.setUiHidden(uiHidden);
      focusHint.setUiHidden(uiHidden);
      engine.getLoadingIndicator().setUiHidden(uiHidden);
      return;
    }

    if (event.code === 'KeyM' && !uiHidden) {
      event.preventDefault();
      setMenuOpen(!minimalMenu.isOpen(), false);
    }
  };
  window.addEventListener('keydown', handleUiKeyDown);

  window.__lumynsDebug = {
    setCamera(
      x: number,
      y: number,
      z: number,
      lookAtX: number,
      lookAtY: number,
      lookAtZ: number
    ): void {
      engine.setTitleCameraOverridden(true);
      const cam = engine.getCamera();
      cam.position.set(x, y, z);
      cam.lookAt(lookAtX, lookAtY, lookAtZ);
      cam.updateMatrixWorld(true);
      engine.getPlayerController().syncFromCamera({ preserveCustomElevation: true });
      engine.shared.uniforms.uPlayerPos.value.copy(cam.position);
      engine.syncCameraDiagnostics();
      engine.getAudioEngine().syncListener(cam);
    },
    setTimeOfDay(value: number, pauseCycle = false): void {
      engine.setTimeOfDay(value);
      if (pauseCycle) {
        engine.timeOfDay.pause();
      } else {
        engine.timeOfDay.resume();
      }
      if (minimalMenu.isOpen()) {
        minimalMenu.updateLiveTime(
          engine.timeOfDay.getTimeOfDay(),
          engine.timeOfDay.getFormattedTime(),
          engine.timeOfDay.isPaused()
        );
      }
    },
    setQualityPreset(name: QualityPresetName): void {
      engine.setQualityPreset(name);
      minimalMenu.setQualityPreset(name);
      savePersistedQuality(name);
    },
    setCameraSensitivity(value: number): number {
      const applied = engine.getPlayerController().setLookSensitivity(value);
      minimalMenu.setCameraSensitivity(applied);
      savePersistedCameraSensitivity(applied);
      return applied;
    },
    addRipple(x: number, z: number, strength = 1.0): void {
      engine.addRipple(x, z, strength);
    },
    async generateValley(seed?: string): Promise<boolean> {
      const result = await engine.generateValley(seed);
      const activeSeed = engine.getSeed();
      minimalMenu.setCurrentSeed(activeSeed);
      syncUrlSeed(activeSeed, debugColossals);
      return result !== null;
    },
    sampleHeight(x: number, z: number): number | null {
      const data = engine.getTerrainData();
      return data ? data.sampleHeight(x, z) : null;
    },
    sampleWaterDepth(x: number, z: number): number | null {
      const data = engine.getTerrainData();
      return data ? data.sampleWaterDepth(x, z) : null;
    },
    findNearestWater(x: number, z: number) {
      const data = engine.getTerrainData();
      return data ? data.findNearestWater(x, z) : null;
    },
    spawnColossal(species: ColossalSpecies): boolean {
      const director = engine.getColossalDirector();
      if (!director) return false;
      const existing = director.getColossalBySpecies(species);
      if (existing && !existing.isDisposed()) {
        return false;
      }
      return director.spawnSpecies(species, engine.getCamera().position) !== null;
    },
    triggerColossalGaze(species: ColossalSpecies, holdSeconds?: number): boolean {
      return engine.getColossalDirector()?.triggerGaze(species, holdSeconds) ?? false;
    },
    departColossal(species: ColossalSpecies): boolean {
      return engine.getColossalDirector()?.beginDeparture(species) ?? false;
    },
    setFocusedColossal(id: string | null): void {
      engine.getColossalDirector()?.setFocusedColossal(id);
      engine.getAudioEngine().setFocusTarget(id, id !== null);
    },
    respawnDebugColossals(): void {
      engine.getColossalDirector()?.respawnDebugColossals();
    },
    async unlockAudio(): Promise<boolean> {
      return engine.unlockAudio();
    },
    setAudioVolumes(volumes: Partial<AudioVolumes>): AudioVolumes {
      const next = engine.getAudioEngine().setVolumes(volumes);
      minimalMenu.setVolumes(next);
      savePersistedVolumes(next);
      return next;
    },
    triggerFootstep(
      surface: FootstepSurface,
      speedNorm = 0.65,
      waterDepth = 0.0
    ): boolean {
      return engine.getAudioEngine().triggerFootstep(surface, speedNorm, waterDepth);
    },
    triggerColossalVoice(species: ColossalSpecies): boolean {
      return engine.getAudioEngine().triggerColossalVoice(species);
    },
    setFocusTarget(id: string | null, focused = id !== null): void {
      const activeFocus = Boolean(focused && id !== null);
      engine.getColossalDirector()?.setFocusedColossal(activeFocus ? id : null);
      engine.getAudioEngine().setFocusTarget(id, activeFocus);
    },
    setPlayerInput(input: Partial<PlayerInputState> | null): void {
      engine.getPlayerController().setSyntheticInput(input);
    },
    setFocusInput(held: boolean): void {
      engine.getColossalFocus().setSyntheticFocus(held);
    },
    getPlayerState(): PlayerStateSnapshot {
      return engine.getPlayerController().getState();
    },
    getFocusState(): FocusStateSnapshot {
      return engine.getColossalFocus().getState();
    },
    getAudioState(): AudioStateSnapshot {
      return engine.getAudioEngine().getState();
    },
    dismissTitle(): void {
      if (titleOverlay.isVisible()) {
        suppressNextTitleLock = true;
        titleOverlay.dismiss(true);
        suppressNextTitleLock = false;
      } else if (engine.isTitleActive()) {
        engine.enterGameplay(false);
      }
    },
    openMenu(open: boolean): void {
      if (open && engine.isTitleActive()) {
        suppressNextTitleLock = true;
        titleOverlay.dismiss(true);
        suppressNextTitleLock = false;
      }
      setMenuOpen(open, false, true);
    },
    getUiState(): UiStateSnapshot {
      return getUiState();
    },
    getSeed(): string {
      return engine.getSeed();
    },
    getState(): LumynsDebugState {
      const data = engine.getTerrainData();
      const water = engine.getWater();
      const rt = water ? water.getReflectionTarget() : null;
      const info = engine.getRenderer().info.memory;
      const river = data?.riverPath;
      const riverMid =
        river && river.length > 0 ? river[Math.floor(river.length * 0.5)] : null;
      const camPos = engine.getCamera().position;
      const tmpPos = new THREE.Vector3();
      const tmpHead = new THREE.Vector3();
      const tmpFocus = new THREE.Vector3();
      const activeColossals: LumynsDebugColossalSummary[] = (
        engine.getColossalDirector()?.getActiveColossals() ?? []
      ).map((colossal) => {
        colossal.getPosition(tmpPos);
        colossal.getHeadPosition(tmpHead);
        colossal.getFocusTargetPosition(tmpFocus);
        return {
          id: colossal.id,
          species: colossal.species,
          displayName: colossal.displayName,
          emotionPtBr: colossal.metadata.emotionPtBr,
          state: colossal.getState(),
          position: { x: tmpPos.x, y: tmpPos.y, z: tmpPos.z },
          headPosition: { x: tmpHead.x, y: tmpHead.y, z: tmpHead.z },
          focusTargetPosition: { x: tmpFocus.x, y: tmpFocus.y, z: tmpFocus.z },
          distanceToCamera: camPos.distanceTo(tmpPos),
          boundingRadius: colossal.boundingRadius,
          focused: colossal.isFocused()
        };
      });
      const playerState = engine.getPlayerController().getState();
      return {
        seed: engine.getSeed(),
        quality: engine.getQualityPreset().name,
        timeOfDay: engine.timeOfDay.getTimeOfDay(),
        waterCoverageRatio: data ? data.waterCoverageRatio : null,
        geometries: info.geometries,
        textures: info.textures,
        reflectionSize: rt ? { width: rt.width, height: rt.height } : null,
        spawnPoint: data ? data.spawnPoint : null,
        deepWaterZone: data ? data.deepWaterZone : null,
        riverMidpoint: riverMid,
        worldTree: engine.getWorldTree()?.getDiagnostics() ?? null,
        visibleGrassInstances: engine.getFoliage()?.getVisibleGrassInstanceCount() ?? 0,
        rendererBackend: engine.getRendererBackend(),
        fps: Number(engine.getFps().toFixed(1)),
        frameTimeMs: Number(engine.getFrameTimeMs().toFixed(2)),
        drawCalls: engine.getDrawCalls(),
        triangles: engine.getTriangles(),
        reflectionSkipped: engine.isReflectionSkipped(),
        visibleTerrainChunks: engine.getVisibleTerrainChunkCount(),
        visibleFoliageChunks: engine.getVisibleFoliageChunkCount(),
        visibleColossals: engine.getVisibleColossalCount(),
        debugColossals: engine.isDebugColossals(),
        activeColossals,
        audio: engine.getAudioEngine().getState(),
        player: playerState,
        cameraSensitivity: playerState.cameraSensitivity,
        isSwimming: playerState.isSwimming,
        isUnderwater: playerState.isUnderwater,
        submersionDepth: playerState.submersionDepth,
        focus: engine.getColossalFocus().getState(),
        ui: getUiState()
      };
    }
  };

  const removeGestureUnlock = (): void => {
    window.removeEventListener('pointerdown', handleGestureUnlock);
    window.removeEventListener('keydown', handleGestureUnlock);
  };

  const handleGestureUnlock = (): void => {
    void engine.unlockAudio().then((ok) => {
      if (ok) {
        removeGestureUnlock();
      }
    });
  };

  window.addEventListener('pointerdown', handleGestureUnlock, { passive: true });
  window.addEventListener('keydown', handleGestureUnlock, { passive: true });

  engine.start();
  void engine.generateValley(initialSeed).catch(() => undefined);

  window.addEventListener('beforeunload', () => {
    removeGestureUnlock();
    window.removeEventListener('keydown', handleUiKeyDown);
    canvas.removeEventListener('lumyns:valley-ready', handleValleyReady);
    delete window.__lumynsDebug;
    titleOverlay.dispose();
    minimalMenu.dispose();
    focusHint.dispose();
    engine.dispose();
  });
}

bootstrap();
