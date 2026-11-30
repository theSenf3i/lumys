import * as THREE from 'three';
import type { ColossalBase, ColossalSpecies } from '../colossals/ColossalBase';
import type { ColossalDirector } from '../colossals/ColossalDirector';
import type { TerrainData } from '../core/TerrainData';
import { WATER_LEVEL } from '../core/WorldConstants';

export interface ColossalFocusOptions {
  camera: THREE.PerspectiveCamera;
  domElement: HTMLElement;
  getTerrainData: () => TerrainData | null;
  getColossalDirector: () => ColossalDirector | null;
  onFocusTargetChange?: (colossalId: string | null, focused: boolean) => void;
}

export interface FocusStateSnapshot {
  enabled: boolean;
  menuOpen: boolean;
  aimedId: string | null;
  aimedSpecies: ColossalSpecies | null;
  focusedId: string | null;
  focusedSpecies: ColossalSpecies | null;
  focusAmount: number;
  fov: number;
  inputHeld: boolean;
}

const BASE_FOV_DEG = 65.0;
const FOCUSED_FOV_DEG = 39.0;
const FOV_DAMP_IN = 6.2;
const FOV_DAMP_OUT = 5.0;
const FOCUS_AMOUNT_DAMP = 6.5;

const ACQUIRE_HALF_ANGLE_RAD = THREE.MathUtils.degToRad(13.0);
const HOLD_HALF_ANGLE_RAD = THREE.MathUtils.degToRad(20.0);
const MAX_ANGULAR_RADIUS_BONUS_RAD = THREE.MathUtils.degToRad(6.0);
const TERRAIN_OCCLUSION_TOLERANCE_M = 0.8;
const LEVIATHAN_MIN_TARGET_Y = WATER_LEVEL - 0.6;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function isEditableElement(target: EventTarget | null): boolean {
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

export class ColossalFocus {
  private readonly camera: THREE.PerspectiveCamera;
  private readonly domElement: HTMLElement;
  private readonly getTerrainData: () => TerrainData | null;
  private readonly getColossalDirector: () => ColossalDirector | null;
  private readonly onFocusTargetChange?: (
    colossalId: string | null,
    focused: boolean
  ) => void;

  private enabled = true;
  private menuOpen = false;
  private disposed = false;

  private rmbHeld = false;
  private fKeyHeld = false;
  private syntheticFocusHeld = false;

  private aimedColossal: ColossalBase | null = null;
  private focusedColossal: ColossalBase | null = null;
  private lastReportedFocusedId: string | null = null;
  private focusAmount = 0.0;
  private currentFov = BASE_FOV_DEG;

  private readonly tmpCamForward = new THREE.Vector3();
  private readonly tmpTargetPos = new THREE.Vector3();
  private readonly tmpToTarget = new THREE.Vector3();

  private readonly onMouseDownBound: (event: MouseEvent) => void;
  private readonly onMouseUpBound: (event: MouseEvent) => void;
  private readonly onContextMenuBound: (event: MouseEvent) => void;
  private readonly onKeyDownBound: (event: KeyboardEvent) => void;
  private readonly onKeyUpBound: (event: KeyboardEvent) => void;
  private readonly onBlurBound: () => void;

  constructor(options: ColossalFocusOptions) {
    this.camera = options.camera;
    this.domElement = options.domElement;
    this.getTerrainData = options.getTerrainData;
    this.getColossalDirector = options.getColossalDirector;
    this.onFocusTargetChange = options.onFocusTargetChange;

    this.currentFov = Number.isFinite(this.camera.fov)
      ? this.camera.fov
      : BASE_FOV_DEG;

    this.onMouseDownBound = (event: MouseEvent) => this.handleMouseDown(event);
    this.onMouseUpBound = (event: MouseEvent) => this.handleMouseUp(event);
    this.onContextMenuBound = (event: MouseEvent) => this.handleContextMenu(event);
    this.onKeyDownBound = (event: KeyboardEvent) => this.handleKeyDown(event);
    this.onKeyUpBound = (event: KeyboardEvent) => this.handleKeyUp(event);
    this.onBlurBound = () => this.clearHoldInputs();

    window.addEventListener('mousedown', this.onMouseDownBound);
    window.addEventListener('mouseup', this.onMouseUpBound);
    this.domElement.addEventListener('contextmenu', this.onContextMenuBound);
    window.addEventListener('keydown', this.onKeyDownBound);
    window.addEventListener('keyup', this.onKeyUpBound);
    window.addEventListener('blur', this.onBlurBound);
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.clearHoldInputs();
    }
  }

  public setMenuOpen(menuOpen: boolean): void {
    this.menuOpen = menuOpen;
    if (menuOpen) {
      this.clearHoldInputs();
    }
  }

  public setSyntheticFocus(held: boolean): void {
    this.syntheticFocusHeld = held;
  }

  public getAimedColossal(): ColossalBase | null {
    return this.aimedColossal;
  }

  public getFocusedColossal(): ColossalBase | null {
    return this.focusedColossal;
  }

  public getFocusAmount(): number {
    return this.focusAmount;
  }

  public isFocusing(): boolean {
    return this.focusedColossal !== null;
  }

  public reset(): void {
    this.clearHoldInputs();
    this.syntheticFocusHeld = false;
    this.aimedColossal = null;
    this.focusedColossal = null;
    this.focusAmount = 0.0;
    this.currentFov = BASE_FOV_DEG;

    if (Math.abs(this.camera.fov - BASE_FOV_DEG) > 1e-4) {
      this.camera.fov = BASE_FOV_DEG;
      this.camera.updateProjectionMatrix();
    }

    this.syncFocusNotifications(null);
  }

  public update(dt: number): void {
    if (this.disposed) {
      return;
    }
    const safeDt = Number.isFinite(dt) ? Math.min(Math.max(dt, 0.0), 0.1) : 1 / 60;
    if (safeDt <= 0) {
      return;
    }

    const director = this.getColossalDirector();
    const terrainData = this.getTerrainData();
    const inputHeld =
      this.enabled &&
      !this.menuOpen &&
      (this.rmbHeld || this.fKeyHeld || this.syntheticFocusHeld);

    const candidate =
      this.enabled && !this.menuOpen && director && terrainData
        ? this.findBestUnobstructedTarget(director, terrainData, inputHeld)
        : null;

    this.aimedColossal = candidate;

    if (inputHeld) {
      if (
        this.focusedColossal &&
        !this.focusedColossal.isDisposed() &&
        this.focusedColossal.getState() !== 'departing' &&
        candidate === this.focusedColossal
      ) {
        // Keep holding current focused target smoothly
      } else {
        this.focusedColossal = candidate;
      }
    } else {
      this.focusedColossal = null;
    }

    const activeId = this.focusedColossal ? this.focusedColossal.id : null;
    this.syncFocusNotifications(activeId);

    const isFocused = activeId !== null;
    const targetFov = isFocused ? FOCUSED_FOV_DEG : BASE_FOV_DEG;
    const fovRate = isFocused ? FOV_DAMP_IN : FOV_DAMP_OUT;
    const fovAlpha = 1.0 - Math.exp(-fovRate * safeDt);
    this.currentFov += (targetFov - this.currentFov) * fovAlpha;

    if (Math.abs(this.camera.fov - this.currentFov) > 1e-4) {
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
    }

    const targetAmount = isFocused ? 1.0 : 0.0;
    const amountAlpha = 1.0 - Math.exp(-FOCUS_AMOUNT_DAMP * safeDt);
    this.focusAmount = clamp(
      this.focusAmount + (targetAmount - this.focusAmount) * amountAlpha,
      0.0,
      1.0
    );
  }

  public getState(): FocusStateSnapshot {
    return {
      enabled: this.enabled,
      menuOpen: this.menuOpen,
      aimedId: this.aimedColossal ? this.aimedColossal.id : null,
      aimedSpecies: this.aimedColossal ? this.aimedColossal.species : null,
      focusedId: this.focusedColossal ? this.focusedColossal.id : null,
      focusedSpecies: this.focusedColossal ? this.focusedColossal.species : null,
      focusAmount: this.focusAmount,
      fov: this.camera.fov,
      inputHeld: this.rmbHeld || this.fKeyHeld || this.syntheticFocusHeld
    };
  }

  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.reset();
    this.disposed = true;
    window.removeEventListener('mousedown', this.onMouseDownBound);
    window.removeEventListener('mouseup', this.onMouseUpBound);
    this.domElement.removeEventListener('contextmenu', this.onContextMenuBound);
    window.removeEventListener('keydown', this.onKeyDownBound);
    window.removeEventListener('keyup', this.onKeyUpBound);
    window.removeEventListener('blur', this.onBlurBound);
  }

  private findBestUnobstructedTarget(
    director: ColossalDirector,
    terrainData: TerrainData,
    inputHeld: boolean
  ): ColossalBase | null {
    const active = director.getActiveColossals();
    if (active.length === 0) {
      return null;
    }

    this.tmpCamForward
      .set(0, 0, -1)
      .applyQuaternion(this.camera.quaternion)
      .normalize();

    const camPos = this.camera.position;
    let bestTarget: ColossalBase | null = null;
    let bestScore = Number.POSITIVE_INFINITY;

    for (let i = 0; i < active.length; i++) {
      const colossal = active[i];
      if (colossal.isDisposed() || colossal.getState() === 'departing') {
        continue;
      }

      colossal.getFocusTargetPosition(this.tmpTargetPos);
      if (
        !Number.isFinite(this.tmpTargetPos.x) ||
        !Number.isFinite(this.tmpTargetPos.y) ||
        !Number.isFinite(this.tmpTargetPos.z)
      ) {
        continue;
      }

      if (
        colossal.species === 'deep_leviathan' &&
        this.tmpTargetPos.y <= LEVIATHAN_MIN_TARGET_Y
      ) {
        continue;
      }

      this.tmpToTarget.subVectors(this.tmpTargetPos, camPos);
      const dist = this.tmpToTarget.length();
      if (dist < 1.0 || !Number.isFinite(dist)) {
        continue;
      }

      const cosAngle = clamp(
        this.tmpCamForward.dot(this.tmpToTarget) / dist,
        -1.0,
        1.0
      );
      const angle = Math.acos(cosAngle);

      const isHeldCurrent = inputHeld && this.focusedColossal === colossal;
      const baseHalfAngle = isHeldCurrent
        ? HOLD_HALF_ANGLE_RAD
        : ACQUIRE_HALF_ANGLE_RAD;
      const radiusBonus = Math.min(
        MAX_ANGULAR_RADIUS_BONUS_RAD,
        Math.atan2(colossal.boundingRadius * 0.45, dist)
      );
      const maxAngle = baseHalfAngle + radiusBonus;

      if (angle > maxAngle) {
        continue;
      }

      if (!this.isLineOfSightClear(camPos, this.tmpTargetPos, dist, terrainData)) {
        continue;
      }

      const stickyFactor =
        colossal === this.focusedColossal || colossal === this.aimedColossal
          ? 0.82
          : 1.0;
      const score = angle * stickyFactor;
      if (score < bestScore) {
        bestScore = score;
        bestTarget = colossal;
      }
    }

    return bestTarget;
  }

  private isLineOfSightClear(
    origin: THREE.Vector3,
    target: THREE.Vector3,
    dist: number,
    terrainData: TerrainData
  ): boolean {
    if (terrainData.isDisposed()) {
      return false;
    }

    const steps = Math.max(24, Math.min(36, Math.ceil(dist / 24.0)));
    const dx = target.x - origin.x;
    const dy = target.y - origin.y;
    const dz = target.z - origin.z;

    for (let i = 1; i < steps; i++) {
      const t = 0.015 + (0.955 * i) / steps;
      const sx = origin.x + dx * t;
      const sy = origin.y + dy * t;
      const sz = origin.z + dz * t;
      const terrainH = terrainData.sampleHeight(sx, sz);
      if (terrainH > sy + TERRAIN_OCCLUSION_TOLERANCE_M) {
        return false;
      }
    }

    return true;
  }

  private syncFocusNotifications(activeId: string | null): void {
    if (this.lastReportedFocusedId === activeId) {
      return;
    }
    this.lastReportedFocusedId = activeId;
    const director = this.getColossalDirector();
    if (director) {
      director.setFocusedColossal(activeId);
    }
    this.onFocusTargetChange?.(activeId, activeId !== null);
  }

  private clearHoldInputs(): void {
    this.rmbHeld = false;
    this.fKeyHeld = false;
  }

  private handleMouseDown(event: MouseEvent): void {
    if (this.disposed || !this.enabled || this.menuOpen) {
      return;
    }
    if (event.button === 2) {
      this.rmbHeld = true;
    }
  }

  private handleMouseUp(event: MouseEvent): void {
    if (event.button === 2) {
      this.rmbHeld = false;
    }
  }

  private handleContextMenu(event: MouseEvent): void {
    if (!this.disposed && this.enabled && !this.menuOpen) {
      event.preventDefault();
    }
  }

  private handleKeyDown(event: KeyboardEvent): void {
    if (this.disposed || !this.enabled || this.menuOpen) {
      return;
    }
    if (event.repeat || isEditableElement(event.target)) {
      return;
    }
    if (event.code === 'KeyF') {
      this.fKeyHeld = true;
    }
  }

  private handleKeyUp(event: KeyboardEvent): void {
    if (event.code === 'KeyF') {
      this.fKeyHeld = false;
    }
  }
}
