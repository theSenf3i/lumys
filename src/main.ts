import * as THREE from 'three';
import type {
  AudioStateSnapshot,
  AudioVolumes,
  FootstepSurface
} from './audio/audioUtils';
import type { ColossalSpecies, ColossalState } from './colossals/ColossalBase';
import { Engine } from './core/Engine';
import type { QualityPresetName } from './core/QualityPresets';
import type { DeepWaterZone, RiverPathNode, TerrainSpawnPoint } from './core/TerrainData';
import type { FocusStateSnapshot } from './player/ColossalFocus';
import type { PlayerInputState, PlayerStateSnapshot } from './player/FirstPersonController';

export interface LumynsDebugColossalSummary {
  id: string;
  species: ColossalSpecies;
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
  visibleGrassInstances: number;
  debugColossals: boolean;
  activeColossals: LumynsDebugColossalSummary[];
  audio: AudioStateSnapshot;
  player: PlayerStateSnapshot;
  focus: FocusStateSnapshot;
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

function bootstrap(): void {
  const canvas = document.getElementById('lumyns-canvas');
  if (!(canvas instanceof HTMLCanvasElement)) {
    throw new Error('Canvas #lumyns-canvas not found');
  }

  const params = new URLSearchParams(window.location.search);
  const seedParam = params.get('seed');
  const initialSeed = seedParam && seedParam.trim().length > 0 ? seedParam : undefined;
  const initialQuality = parseQualityParam(params.get('quality'));
  const debugColossals = params.get('debugColossals') === '1';

  const engine = new Engine({
    canvas,
    seed: initialSeed,
    quality: initialQuality,
    debugColossals
  });

  const timeParam = params.get('t');
  if (timeParam !== null) {
    const parsedTime = Number(timeParam);
    if (Number.isFinite(parsedTime)) {
      engine.setTimeOfDay(parsedTime);
    }
  }

  window.__lumynsDebug = {
    setCamera(
      x: number,
      y: number,
      z: number,
      lookAtX: number,
      lookAtY: number,
      lookAtZ: number
    ): void {
      const cam = engine.getCamera();
      cam.position.set(x, y, z);
      cam.lookAt(lookAtX, lookAtY, lookAtZ);
      cam.updateMatrixWorld(true);
      engine.getPlayerController().syncFromCamera({ preserveCustomElevation: true });
      engine.shared.uniforms.uPlayerPos.value.copy(cam.position);
      engine.getTerrain()?.update(cam.position);
      engine.getFoliage()?.update(cam.position, true);
      engine.getSpeculativeFlora()?.update(cam.position);
      engine.getColossalDirector()?.update(
        0,
        engine.shared.uniforms.uTime.value,
        cam.position
      );
      engine.getAudioEngine().syncListener(cam);
    },
    setTimeOfDay(value: number, pauseCycle = false): void {
      engine.setTimeOfDay(value);
      if (pauseCycle) {
        engine.timeOfDay.pause();
      } else {
        engine.timeOfDay.resume();
      }
    },
    setQualityPreset(name: QualityPresetName): void {
      engine.setQualityPreset(name);
    },
    addRipple(x: number, z: number, strength = 1.0): void {
      engine.addRipple(x, z, strength);
    },
    async generateValley(seed?: string): Promise<boolean> {
      const result = await engine.generateValley(seed);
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
      return engine.getAudioEngine().setVolumes(volumes);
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
          state: colossal.getState(),
          position: { x: tmpPos.x, y: tmpPos.y, z: tmpPos.z },
          headPosition: { x: tmpHead.x, y: tmpHead.y, z: tmpHead.z },
          focusTargetPosition: { x: tmpFocus.x, y: tmpFocus.y, z: tmpFocus.z },
          distanceToCamera: camPos.distanceTo(tmpPos),
          boundingRadius: colossal.boundingRadius,
          focused: colossal.isFocused()
        };
      });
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
        visibleGrassInstances: engine.getFoliage()?.getVisibleGrassInstanceCount() ?? 0,
        debugColossals: engine.isDebugColossals(),
        activeColossals,
        audio: engine.getAudioEngine().getState(),
        player: engine.getPlayerController().getState(),
        focus: engine.getColossalFocus().getState()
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
    delete window.__lumynsDebug;
    engine.dispose();
  });
}

bootstrap();
