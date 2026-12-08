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
  type ColossalSpecies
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

export class ColossalDirector {
  private readonly scene: THREE.Scene;
  private readonly terrainData: TerrainData;
  private readonly shared: SharedUniformsContext;
  private readonly onRipple?: (x: number, z: number, strength: number) => void;
  private readonly debugMode: boolean;

  private readonly slots = new Map<ColossalSpecies, SpeciesSlotState>();
  private readonly activeList: ColossalBase[] = [];
  private readonly lastPlayerPos = new THREE.Vector3();
  private debugInitialized = false;
  private disposed = false;

  constructor(options: ColossalDirectorOptions) {
    this.scene = options.scene;
    this.terrainData = options.terrainData;
    this.shared = options.shared;
    this.onRipple = options.onRipple;
    this.debugMode = Boolean(options.debugColossals);

    const directorRng = options.seedRng.fork('director');
    const earlySpecies = directorRng.pick(ALL_COLOSSAL_SPECIES);

    const probMap: Record<ColossalSpecies, number> = {
      island_turtle: 0.16,
      sky_ray: 0.24,
      tall_strider: 0.18,
      deep_leviathan: 0.20
    };

    for (const species of ALL_COLOSSAL_SPECIES) {
      const speciesRng = options.seedRng.fork(species);
      const initialCooldown = this.debugMode
        ? 0.0
        : species === earlySpecies
          ? speciesRng.range(8.0, 18.0)
          : speciesRng.range(28.0, 92.0);

      this.slots.set(species, {
        species,
        rng: speciesRng,
        active: null,
        cooldown: initialCooldown,
        checkTimer: speciesRng.range(0.0, 3.5),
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

    let listChanged = false;

    for (const slot of this.slots.values()) {
      if (slot.active) {
        slot.active.update(safeDt, elapsedTime, playerPos);
        if (slot.active.isDisposed()) {
          slot.active = null;
          slot.cooldown = this.debugMode ? 2.0 : slot.rng.range(65.0, 155.0);
          slot.checkTimer = 0.0;
          listChanged = true;
        }
        continue;
      }

      if (slot.cooldown > 0) {
        slot.cooldown = Math.max(0.0, slot.cooldown - safeDt);
        continue;
      }

      if (this.debugMode) {
        this.spawnSpecies(slot.species, playerPos);
        listChanged = true;
      } else {
        slot.checkTimer += safeDt;
        if (slot.checkTimer >= 4.0) {
          slot.checkTimer -= 4.0;
          if (slot.rng.chance(slot.spawnProbability)) {
            this.spawnSpecies(slot.species, playerPos);
            listChanged = true;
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
