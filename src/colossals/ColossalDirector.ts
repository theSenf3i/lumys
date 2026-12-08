import * as THREE from 'three';
import type { SeedRNG } from '../core/SeedRNG';
import type { SharedUniformsContext } from '../core/SharedUniforms';
import type { TerrainData } from '../core/TerrainData';
import {
  ALL_COLOSSAL_SPECIES,
  COLOSSAL_METADATA,
  type ColossalBase,
  type ColossalMetadata,
  type ColossalSpawnContext,
  type ColossalSpecies,
  type WorldTreeExclusion
} from './ColossalBase';
import { DeepLeviathan } from './DeepLeviathan';
import { IslandTurtle } from './IslandTurtle';
import { SkyRay } from './SkyRay';
import { TallStrider } from './TallStrider';

export interface ColossalDirectorOptions {
  scene: THREE.Scene;
  terrainData: TerrainData;
  shared: SharedUniformsContext;
  seedRng: SeedRNG;
  onRipple?: (x: number, z: number, strength: number) => void;
  worldTreeExclusion?: WorldTreeExclusion | null;
  debugColossals?: boolean;
}

interface SpeciesSlotState {
  readonly species: ColossalSpecies;
  readonly rng: SeedRNG;
  active: ColossalBase | null;
  cooldown: number;
  checkTimer: number;
  spawnCount: number;
  readonly spawnProbability: number;
}

export const MAX_ACTIVE_COLOSSALS = 2;
const GLOBAL_STAGGER_MIN_SEC = 120.0;
const GLOBAL_STAGGER_MAX_SEC = 210.0;
const SPAWN_CHECK_INTERVAL_SEC = 8.0;

export class ColossalDirector {
  private readonly scene: THREE.Scene;
  private readonly terrainData: TerrainData;
  private readonly shared: SharedUniformsContext;
  private readonly onRipple?: (x: number, z: number, strength: number) => void;
  private readonly worldTreeExclusion: WorldTreeExclusion | null;
  private readonly debugMode: boolean;
  private readonly directorRng: SeedRNG;

  private readonly slots = new Map<ColossalSpecies, SpeciesSlotState>();
  private readonly activeList: ColossalBase[] = [];
  private readonly lastPlayerPos = new THREE.Vector3();
  private readonly cullSphere = new THREE.Sphere();
  private lastVisibleCount = 0;
  private globalSpawnCooldown = 0.0;
  private debugInitialized = false;
  private disposed = false;

  constructor(options: ColossalDirectorOptions) {
    this.scene = options.scene;
    this.terrainData = options.terrainData;
    this.shared = options.shared;
    this.onRipple = options.onRipple;
    this.worldTreeExclusion = options.worldTreeExclusion ?? null;
    this.debugMode = Boolean(options.debugColossals);

    this.directorRng = options.seedRng.fork('director');
    const earlySpecies = this.directorRng.pick(ALL_COLOSSAL_SPECIES);

    const probMap: Record<ColossalSpecies, number> = {
      island_turtle: 0.09,
      sky_ray: 0.14,
      tall_strider: 0.10,
      deep_leviathan: 0.11
    };

    for (const species of ALL_COLOSSAL_SPECIES) {
      const speciesRng = options.seedRng.fork(species);
      const initialCooldown = this.debugMode
        ? 0.0
        : species === earlySpecies
          ? speciesRng.range(60.0, 115.0)
          : speciesRng.range(160.0, 320.0);

      this.slots.set(species, {
        species,
        rng: speciesRng,
        active: null,
        cooldown: initialCooldown,
        checkTimer: speciesRng.range(0.0, SPAWN_CHECK_INTERVAL_SEC),
        spawnCount: 0,
        spawnProbability: probMap[species]
      });
    }

    const sp = this.terrainData.spawnPoint;
    this.lastPlayerPos.set(sp.x, sp.y + 1.7, sp.z);
  }

  public isDebugMode(): boolean {
    return this.debugMode;
  }

  public getActiveColossals(): readonly ColossalBase[] {
    return this.activeList;
  }

  public getVisibleColossalCount(): number {
    return this.lastVisibleCount;
  }

  public applyFrustumVisibility(
    frustum: THREE.Frustum,
    cameraPosition: THREE.Vector3,
    recordMainCount = true
  ): number {
    let visible = 0;
    for (let i = 0; i < this.activeList.length; i++) {
      const colossal = this.activeList[i];
      if (colossal.isDisposed()) {
        colossal.root.visible = false;
        continue;
      }
      const sphere = colossal.getWorldCullingSphere(this.cullSphere);
      const show =
        colossal.isWithinFogVisibility(cameraPosition, sphere) &&
        frustum.intersectsSphere(sphere);
      colossal.root.visible = show;
      if (show) {
        visible++;
      }
    }
    if (recordMainCount) {
      this.lastVisibleCount = visible;
    }
    return visible;
  }

  public getColossalBySpecies(species: ColossalSpecies): ColossalBase | null {
    return this.slots.get(species)?.active ?? null;
  }

  public getSpeciesMetadata(species: ColossalSpecies): ColossalMetadata {
    return COLOSSAL_METADATA[species];
  }

  public getSpeciesDisplayName(species: ColossalSpecies): string {
    return COLOSSAL_METADATA[species].displayName;
  }

  public getColossalByDisplayName(displayName: string): ColossalBase | null {
    const needle = displayName.trim().toLowerCase();
    for (let i = 0; i < this.activeList.length; i++) {
      if (this.activeList[i].displayName.toLowerCase() === needle) {
        return this.activeList[i];
      }
    }
    return null;
  }

  public getColossalById(id: string): ColossalBase | null {
    for (let i = 0; i < this.activeList.length; i++) {
      if (this.activeList[i].id === id) {
        return this.activeList[i];
      }
    }
    return null;
  }

  public setFocusedColossal(id: string | null): void {
    for (let i = 0; i < this.activeList.length; i++) {
      const c = this.activeList[i];
      c.setFocused(id !== null && c.id === id);
    }
  }

  public spawnSpecies(
    species: ColossalSpecies,
    playerPos?: THREE.Vector3
  ): ColossalBase | null {
    if (this.disposed) {
      return null;
    }
    const slot = this.slots.get(species);
    if (!slot) {
      return null;
    }

    // Strict invariant: max 1 active individual per species
    if (slot.active && !slot.active.isDisposed()) {
      return slot.active;
    }

    const refPos = playerPos ?? this.lastPlayerPos;
    const instanceIndex = ++slot.spawnCount;
    const id = `${species}_${instanceIndex}`;
    const ctx: ColossalSpawnContext = {
      id,
      terrainData: this.terrainData,
      shared: this.shared,
      rng: slot.rng.fork(`inst_${instanceIndex}`),
      playerPos: refPos.clone(),
      onRipple: this.onRipple,
      worldTreeExclusion: this.worldTreeExclusion,
      debugMode: this.debugMode
    };

    let created: ColossalBase;
    switch (species) {
      case 'island_turtle':
        created = new IslandTurtle(ctx);
        break;
      case 'sky_ray':
        created = new SkyRay(ctx);
        break;
      case 'tall_strider':
        created = new TallStrider(ctx);
        break;
      case 'deep_leviathan':
        created = new DeepLeviathan(ctx);
        break;
    }

    slot.active = created;
    this.scene.add(created.root);
    this.rebuildActiveList();
    return created;
  }

  public triggerGaze(species: ColossalSpecies, holdSeconds?: number): boolean {
    const active = this.getColossalBySpecies(species);
    if (!active || active.isDisposed()) {
      return false;
    }
    return active.triggerGaze(this.lastPlayerPos, holdSeconds);
  }

  public beginDeparture(species: ColossalSpecies): boolean {
    const active = this.getColossalBySpecies(species);
    if (!active || active.isDisposed()) {
      return false;
    }
    active.beginDeparture();
    return true;
  }

  public respawnDebugColossals(): void {
    if (this.disposed) {
      return;
    }
    for (const slot of this.slots.values()) {
      if (slot.active) {
        slot.active.dispose();
        slot.active = null;
      }
      slot.cooldown = 0.0;
    }
    this.rebuildActiveList();
    for (const species of ALL_COLOSSAL_SPECIES) {
      this.spawnSpecies(species, this.lastPlayerPos);
    }
    this.debugInitialized = true;
  }

  public update(dt: number, elapsedTime: number, playerPos: THREE.Vector3): void {
    if (this.disposed) {
      return;
    }

    this.lastPlayerPos.copy(playerPos);

    const safeDt = Number.isFinite(dt) ? Math.max(0.0, Math.min(dt, 0.1)) : 1 / 60;

    if (this.debugMode && !this.debugInitialized) {
      this.debugInitialized = true;
      for (const species of ALL_COLOSSAL_SPECIES) {
        this.spawnSpecies(species, playerPos);
      }
    }

    if (!this.debugMode && this.globalSpawnCooldown > 0) {
      this.globalSpawnCooldown = Math.max(0.0, this.globalSpawnCooldown - safeDt);
    }

    let listChanged = false;
    let activeCount = 0;

    // Pass 1: update all currently active Colossals & process disposals
    for (const slot of this.slots.values()) {
      if (slot.active) {
        slot.active.update(safeDt, elapsedTime, playerPos);
        if (slot.active.isDisposed()) {
          slot.active = null;
          slot.cooldown = this.debugMode ? 2.0 : slot.rng.range(190.0, 380.0);
          slot.checkTimer = 0.0;
          listChanged = true;
        } else {
          activeCount++;
        }
      }
    }

    // Pass 2: tick cooldowns and roll spawns respecting MAX_ACTIVE_COLOSSALS & global stagger
    for (const slot of this.slots.values()) {
      if (slot.active) {
        continue;
      }

      if (slot.cooldown > 0) {
        slot.cooldown = Math.max(0.0, slot.cooldown - safeDt);
        continue;
      }

      if (this.debugMode) {
        if (this.spawnSpecies(slot.species, playerPos)) {
          activeCount++;
          listChanged = true;
        }
      } else {
        if (activeCount >= MAX_ACTIVE_COLOSSALS || this.globalSpawnCooldown > 0) {
          continue;
        }
        slot.checkTimer += safeDt;
        if (slot.checkTimer >= SPAWN_CHECK_INTERVAL_SEC) {
          slot.checkTimer -= SPAWN_CHECK_INTERVAL_SEC;
          if (slot.rng.chance(slot.spawnProbability)) {
            const spawned = this.spawnSpecies(slot.species, playerPos);
            if (spawned) {
              activeCount++;
              this.globalSpawnCooldown = this.directorRng.range(
                GLOBAL_STAGGER_MIN_SEC,
                GLOBAL_STAGGER_MAX_SEC
              );
              listChanged = true;
            }
          }
        }
      }
    }

    if (listChanged) {
      this.rebuildActiveList();
    }
  }

  private rebuildActiveList(): void {
    this.activeList.length = 0;
    for (const slot of this.slots.values()) {
      if (slot.active && !slot.active.isDisposed()) {
        this.activeList.push(slot.active);
      }
    }
  }

  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    for (const slot of this.slots.values()) {
      if (slot.active) {
        slot.active.dispose();
        slot.active = null;
      }
    }
    this.activeList.length = 0;
  }
}
