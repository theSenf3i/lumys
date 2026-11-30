import * as THREE from 'three';
import { PointerLockControls } from 'three/examples/jsm/controls/PointerLockControls.js';
import type { FootstepSurface } from '../audio/audioUtils';
import type { TerrainData } from '../core/TerrainData';
import {
  PLAYER_EYE_HEIGHT,
  WALKABLE_WATER_MAX_DEPTH,
  WATER_LEVEL
} from '../core/WorldConstants';

export interface PlayerInputState {
  forward: number;
  right: number;
  brisk: boolean;
  stroll: boolean;
}

export interface PlayerStateSnapshot {
  enabled: boolean;
  menuOpen: boolean;
  locked: boolean;
  grounded: boolean;
  position: { x: number; y: number; z: number };
  velocity: { x: number; z: number; speed: number };
  groundHeight: number;
  waterDepth: number;
  slope: number;
  surface: FootstepSurface;
}

export interface SyncFromCameraOptions {
  preserveCustomElevation?: boolean;
}

export interface FirstPersonControllerOptions {
  camera: THREE.PerspectiveCamera;
  domElement: HTMLElement;
  onFootstep?: (surface: FootstepSurface, speedNorm: number, waterDepth: number) => void;
  onWaterRipple?: (x: number, z: number, strength: number) => void;
  onLockChange?: (locked: boolean) => void;
}

const WALK_SPEED = 3.6;
const BRISK_SPEED = 6.2;
const STROLL_SPEED = 1.8;

const ACCEL_DAMPING = 10.5;
const DECEL_DAMPING = 8.5;
const LOOK_DAMPING = 24.0;
const Y_GROUND_DAMPING = 16.0;
const BOB_DECAY_DAMPING = 12.0;

const SLOPE_LIMIT = 0.66;
const RIM_BOUNDARY_RADIUS = 890.0;
const WATER_MIN_SPEED_FACTOR = 0.58;
const BASE_FOV_DEG = 65.0;
const MIN_POLAR_ANGLE = 0.08;
const MAX_POLAR_ANGLE = Math.PI - 0.08;
const WAKE_RIPPLE_INTERVAL = 0.28;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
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

export class FirstPersonController {
  private readonly camera: THREE.PerspectiveCamera;
  private readonly domElement: HTMLElement;
  private readonly onFootstep?: (
    surface: FootstepSurface,
    speedNorm: number,
    waterDepth: number
  ) => void;
  private readonly onWaterRipple?: (x: number, z: number, strength: number) => void;
  private readonly onLockChange?: (locked: boolean) => void;

  private readonly lookProxy: THREE.PerspectiveCamera;
  private readonly controls: PointerLockControls;
  private readonly basePointerSpeed = 0.85;

  private terrainData: TerrainData | null = null;
  private enabled = true;
  private menuOpen = false;
  private customCameraOverride = false;
  private disposed = false;

  private readonly pressedKeys = new Set<string>();
  private syntheticInput: PlayerInputState | null = null;

  private posX = 0;
  private posZ = 0;
  private currentBaseY = PLAYER_EYE_HEIGHT;
  private velX = 0;
  private velZ = 0;

  private stepPhase = 0;
  private lastStepIndex = 0;
  private bobY = 0;
  private bobX = 0;
  private wakeTimer = 0;

  private readonly tmpEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly tmpForward = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();

  private readonly onKeyDownBound: (event: KeyboardEvent) => void;
  private readonly onKeyUpBound: (event: KeyboardEvent) => void;
  private readonly onBlurBound: () => void;
  private readonly onCanvasClickBound: () => void;
  private readonly onControlsLockBound: () => void;
  private readonly onControlsUnlockBound: () => void;

  constructor(options: FirstPersonControllerOptions) {
    this.camera = options.camera;
    this.domElement = options.domElement;
    this.onFootstep = options.onFootstep;
    this.onWaterRipple = options.onWaterRipple;
    this.onLockChange = options.onLockChange;

    this.lookProxy = new THREE.PerspectiveCamera();
    this.lookProxy.rotation.order = 'YXZ';
    this.controls = new PointerLockControls(this.lookProxy, this.domElement);
    this.controls.minPolarAngle = MIN_POLAR_ANGLE;
    this.controls.maxPolarAngle = MAX_POLAR_ANGLE;
    this.controls.pointerSpeed = this.basePointerSpeed;

    this.syncFromCamera();

    this.onKeyDownBound = (event: KeyboardEvent) => this.handleKeyDown(event);
    this.onKeyUpBound = (event: KeyboardEvent) => this.handleKeyUp(event);
    this.onBlurBound = () => this.resetInput();
    this.onCanvasClickBound = () => this.handleCanvasClick();
    this.onControlsLockBound = () => this.handleLock();
    this.onControlsUnlockBound = () => this.handleUnlock();

    window.addEventListener('keydown', this.onKeyDownBound);
    window.addEventListener('keyup', this.onKeyUpBound);
    window.addEventListener('blur', this.onBlurBound);
    this.domElement.addEventListener('click', this.onCanvasClickBound);
    this.controls.addEventListener('lock', this.onControlsLockBound);
    this.controls.addEventListener('unlock', this.onControlsUnlockBound);
  }

  public setTerrainData(terrainData: TerrainData | null): void {
    this.terrainData = terrainData;
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.controls.enabled = enabled && !this.menuOpen;
    if (!enabled) {
      this.resetInput();
      this.velX = 0;
      this.velZ = 0;
      if (this.controls.isLocked) {
        this.unlock();
      }
    }
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setMenuOpen(menuOpen: boolean): void {
    this.menuOpen = menuOpen;
    this.controls.enabled = this.enabled && !menuOpen;
    if (menuOpen) {
      this.resetInput();
      if (this.controls.isLocked) {
        this.unlock();
      }
    }
  }

  public isMenuOpen(): boolean {
    return this.menuOpen;
  }

  public isLocked(): boolean {
    return this.controls.isLocked;
  }

  public lock(): void {
    if (this.disposed || !this.enabled || this.menuOpen) {
      return;
    }
    const doc = this.domElement.ownerDocument;
    if (!this.controls.isLocked && doc.pointerLockElement !== this.domElement) {
      this.customCameraOverride = false;
      try {
        const req = this.domElement.requestPointerLock as unknown as (
          options?: { unadjustedMovement?: boolean }
        ) => Promise<void> | void;
        const maybePromise = req.call(this.domElement, {
          unadjustedMovement: false
        });
        if (maybePromise && typeof maybePromise.catch === 'function') {
          maybePromise.catch(() => {
            // Ignore browser pointer lock rejection on rapid Esc -> click or non-gesture calls
          });
        }
      } catch {
        try {
          const fallback =
            this.domElement.requestPointerLock() as unknown as Promise<void> | void;
          if (fallback && typeof fallback.catch === 'function') {
            fallback.catch(() => undefined);
          }
        } catch {
          // Ignore browser pointer lock rejection when not triggered by a valid gesture
        }
      }
    }
  }

  public unlock(): void {
    if (this.disposed) {
      return;
    }
    const doc = this.domElement.ownerDocument;
    if (this.controls.isLocked || doc.pointerLockElement === this.domElement) {
      try {
        this.controls.unlock();
      } catch {
        // Ignore browser pointer lock unlock errors
      }
    }
  }

  public syncFromCamera(options?: SyncFromCameraOptions): void {
    this.posX = Number.isFinite(this.camera.position.x) ? this.camera.position.x : 0;
    this.posZ = Number.isFinite(this.camera.position.z) ? this.camera.position.z : 0;

    if (this.terrainData && !options?.preserveCustomElevation) {
      const groundY = this.terrainData.sampleHeight(this.posX, this.posZ);
      this.currentBaseY = groundY + PLAYER_EYE_HEIGHT;
      this.customCameraOverride = false;
    } else {
      this.currentBaseY = Number.isFinite(this.camera.position.y)
        ? this.camera.position.y
        : PLAYER_EYE_HEIGHT;
      this.customCameraOverride = Boolean(options?.preserveCustomElevation);
    }

    this.tmpEuler.setFromQuaternion(this.camera.quaternion, 'YXZ');
    const minPitch = Math.PI * 0.5 - MAX_POLAR_ANGLE;
    const maxPitch = Math.PI * 0.5 - MIN_POLAR_ANGLE;
    this.tmpEuler.x = clamp(this.tmpEuler.x, minPitch, maxPitch);
    this.tmpEuler.z = 0;

    this.lookProxy.quaternion.setFromEuler(this.tmpEuler);
    this.camera.quaternion.copy(this.lookProxy.quaternion);

    this.velX = 0;
    this.velZ = 0;
    this.bobY = 0;
    this.bobX = 0;
    this.stepPhase = 0;
    this.lastStepIndex = 0;
    this.wakeTimer = 0;
  }

  public setSyntheticInput(input: Partial<PlayerInputState> | null): void {
    if (input === null) {
      this.syntheticInput = null;
      return;
    }
    this.syntheticInput = {
      forward: clamp(input.forward ?? 0, -1, 1),
      right: clamp(input.right ?? 0, -1, 1),
      brisk: Boolean(input.brisk),
      stroll: Boolean(input.stroll)
    };
  }

  public resetInput(): void {
    this.pressedKeys.clear();
    this.syntheticInput = null;
  }

  public update(dt: number): void {
    if (this.disposed || !this.enabled) {
      return;
    }
    const safeDt = Number.isFinite(dt) ? Math.min(Math.max(dt, 0.0), 0.1) : 1 / 60;
    if (safeDt <= 0) {
      return;
    }

    const terrain = this.terrainData;
    const input = this.readInputState();
    const hasMoveInput =
      Math.abs(input.forward) > 1e-4 || Math.abs(input.right) > 1e-4;

    if (hasMoveInput || this.controls.isLocked) {
      this.customCameraOverride = false;
    }

    if (this.customCameraOverride) {
      return;
    }

    // Scale look sensitivity smoothly during optical ColossalFocus zoom
    const fovScale = clamp(this.camera.fov / BASE_FOV_DEG, 0.35, 1.25);
    this.controls.pointerSpeed = this.basePointerSpeed * fovScale;

    // Smoothly damp camera orientation toward PointerLockControls target
    const lookAlpha = 1.0 - Math.exp(-LOOK_DAMPING * safeDt);
    this.camera.quaternion.slerp(this.lookProxy.quaternion, lookAlpha);

    if (!terrain || terrain.isDisposed()) {
      return;
    }

    // Extract horizontal basis from camera orientation
    this.tmpForward.set(0, 0, -1).applyQuaternion(this.camera.quaternion);
    this.tmpForward.y = 0;
    if (this.tmpForward.lengthSq() > 1e-6) {
      this.tmpForward.normalize();
    } else {
      this.tmpForward.set(0, 0, -1);
    }
    this.tmpRight.set(-this.tmpForward.z, 0, this.tmpForward.x);

    let dirX = this.tmpForward.x * input.forward + this.tmpRight.x * input.right;
    let dirZ = this.tmpForward.z * input.forward + this.tmpRight.z * input.right;
    const dirLen = Math.hypot(dirX, dirZ);
    if (dirLen > 1e-6) {
      dirX /= dirLen;
      dirZ /= dirLen;
    } else {
      dirX = 0;
      dirZ = 0;
    }

    const baseSpeed = input.stroll
      ? STROLL_SPEED
      : input.brisk
        ? BRISK_SPEED
        : WALK_SPEED;

    const currentDepth = terrain.sampleWaterDepth(this.posX, this.posZ);
    const depthNorm = clamp(currentDepth / WALKABLE_WATER_MAX_DEPTH, 0.0, 1.0);
    const waterSpeedFactor =
      currentDepth > 0.0
        ? 1.0 - (1.0 - WATER_MIN_SPEED_FACTOR) * smoothstep(0.02, 1.0, depthNorm)
        : 1.0;

    const targetVx = dirX * baseSpeed * waterSpeedFactor;
    const targetVz = dirZ * baseSpeed * waterSpeedFactor;

    const dampRate = dirLen > 1e-4 ? ACCEL_DAMPING : DECEL_DAMPING;
    const velAlpha = 1.0 - Math.exp(-dampRate * safeDt);
    this.velX += (targetVx - this.velX) * velAlpha;
    this.velZ += (targetVz - this.velZ) * velAlpha;

    if (!hasMoveInput && Math.hypot(this.velX, this.velZ) < 1e-3) {
      this.velX = 0;
      this.velZ = 0;
    }

    // Integrate candidate XZ with organic rim, cliff slope, and shallow water clamps
    const resolved = this.resolveMovement(safeDt, terrain);
    this.posX = resolved.x;
    this.posZ = resolved.z;

    const groundHeight = terrain.sampleHeight(this.posX, this.posZ);
    const waterDepth = terrain.sampleWaterDepth(this.posX, this.posZ);
    const slope = terrain.sampleSlope(this.posX, this.posZ);

    const speed = Math.hypot(this.velX, this.velZ);
    const speedNorm = clamp(speed / BRISK_SPEED, 0.0, 1.0);

    // Stride-synced head bob, footsteps & shallow water ripples
    if (speed > 0.2 && !this.customCameraOverride) {
      const strideFreq = 1.35 + speed * 0.28;
      this.stepPhase += strideFreq * Math.PI * safeDt;

      const bobAmp =
        (0.016 + 0.022 * speedNorm) * (waterDepth > 0.04 ? 0.72 : 1.0);
      const swayAmp = 0.011 * speedNorm;
      this.bobY = (Math.cos(2.0 * this.stepPhase) - 1.0) * 0.5 * bobAmp;
      this.bobX = Math.sin(this.stepPhase) * swayAmp;

      const stepIndex = Math.floor((this.stepPhase + Math.PI * 0.5) / Math.PI);
      if (stepIndex !== this.lastStepIndex) {
        this.lastStepIndex = stepIndex;
        const surface = this.detectSurface(groundHeight, slope, waterDepth, terrain);
        this.onFootstep?.(surface, speedNorm, waterDepth);
        if (waterDepth > 0.02) {
          const splashStrength = clamp(
            0.48 + 0.52 * speedNorm + waterDepth * 0.42,
            0.35,
            1.35
          );
          this.onWaterRipple?.(this.posX, this.posZ, splashStrength);
        }
      }

      if (waterDepth > 0.02 && speed > 0.35) {
        this.wakeTimer += safeDt;
        if (this.wakeTimer >= WAKE_RIPPLE_INTERVAL) {
          this.wakeTimer -= WAKE_RIPPLE_INTERVAL;
          this.onWaterRipple?.(
            this.posX,
            this.posZ,
            clamp(0.28 + 0.24 * speedNorm, 0.22, 0.65)
          );
        }
      } else {
        this.wakeTimer = 0;
      }
    } else {
      const bobDecay = 1.0 - Math.exp(-BOB_DECAY_DAMPING * safeDt);
      this.bobY += (0.0 - this.bobY) * bobDecay;
      this.bobX += (0.0 - this.bobX) * bobDecay;
      this.wakeTimer = 0;
    }

    if (!this.customCameraOverride) {
      const targetEyeY = groundHeight + PLAYER_EYE_HEIGHT;
      const yAlpha = 1.0 - Math.exp(-Y_GROUND_DAMPING * safeDt);
      this.currentBaseY += (targetEyeY - this.currentBaseY) * yAlpha;
      this.camera.position.set(
        this.posX + this.tmpRight.x * this.bobX,
        this.currentBaseY + this.bobY,
        this.posZ + this.tmpRight.z * this.bobX
      );
    }
  }

  public getState(): PlayerStateSnapshot {
    const terrain = this.terrainData;
    const groundHeight = terrain ? terrain.sampleHeight(this.posX, this.posZ) : 0;
    const waterDepth = terrain ? terrain.sampleWaterDepth(this.posX, this.posZ) : 0;
    const slope = terrain ? terrain.sampleSlope(this.posX, this.posZ) : 0;
    const surface = terrain
      ? this.detectSurface(groundHeight, slope, waterDepth, terrain)
      : 'grass';
    return {
      enabled: this.enabled,
      menuOpen: this.menuOpen,
      locked: this.controls.isLocked,
      grounded: !this.customCameraOverride,
      position: {
        x: this.camera.position.x,
        y: this.camera.position.y,
        z: this.camera.position.z
      },
      velocity: {
        x: this.velX,
        z: this.velZ,
        speed: Math.hypot(this.velX, this.velZ)
      },
      groundHeight,
      waterDepth,
      slope,
      surface
    };
  }

  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.resetInput();
    window.removeEventListener('keydown', this.onKeyDownBound);
    window.removeEventListener('keyup', this.onKeyUpBound);
    window.removeEventListener('blur', this.onBlurBound);
    this.domElement.removeEventListener('click', this.onCanvasClickBound);
    this.controls.removeEventListener('lock', this.onControlsLockBound);
    this.controls.removeEventListener('unlock', this.onControlsUnlockBound);
    this.controls.dispose();
  }

  private resolveMovement(
    dt: number,
    terrain: TerrainData
  ): { x: number; z: number } {
    let nx = this.posX + this.velX * dt;
    let nz = this.posZ + this.velZ * dt;

    // 1. Mountain amphitheater rim boundary (~890m) with smooth tangential slide
    const distFromCenter = Math.hypot(nx, nz);
    if (distFromCenter > RIM_BOUNDARY_RADIUS && distFromCenter > 1e-6) {
      const rx = nx / distFromCenter;
      const rz = nz / distFromCenter;
      nx = rx * RIM_BOUNDARY_RADIUS;
      nz = rz * RIM_BOUNDARY_RADIUS;
      const outwardDot = this.velX * rx + this.velZ * rz;
      if (outwardDot > 0) {
        this.velX -= outwardDot * rx;
        this.velZ -= outwardDot * rz;
      }
    }

    // 2. Steep cliff blocking (slope > 0.66 uphill) with tangential contour slide
    const currHeight = terrain.sampleHeight(this.posX, this.posZ);
    const nextHeight = terrain.sampleHeight(nx, nz);
    const nextSlope = terrain.sampleSlope(nx, nz);
    if (nextSlope > SLOPE_LIMIT && nextHeight > currHeight) {
      const eps = 1.0;
      const dhx =
        (terrain.sampleHeight(nx + eps, nz) - terrain.sampleHeight(nx - eps, nz)) /
        (2.0 * eps);
      const dhz =
        (terrain.sampleHeight(nx, nz + eps) - terrain.sampleHeight(nx, nz - eps)) /
        (2.0 * eps);
      const gradLen = Math.hypot(dhx, dhz);
      if (gradLen > 1e-5) {
        const gx = dhx / gradLen;
        const gz = dhz / gradLen;
        const uphillDot = this.velX * gx + this.velZ * gz;
        if (uphillDot > 0) {
          this.velX -= uphillDot * gx;
          this.velZ -= uphillDot * gz;
        }
        nx = this.posX + this.velX * dt;
        nz = this.posZ + this.velZ * dt;
      }
      if (
        terrain.sampleSlope(nx, nz) > SLOPE_LIMIT &&
        terrain.sampleHeight(nx, nz) > currHeight
      ) {
        nx = this.posX;
        nz = this.posZ;
        this.velX *= 0.25;
        this.velZ *= 0.25;
      }
    }

    // 3. Soft walkable shallow water clamp (depth <= 0.75m) with contour slide
    const currDepth = terrain.sampleWaterDepth(this.posX, this.posZ);
    const nextDepth = terrain.sampleWaterDepth(nx, nz);
    if (
      nextDepth > WALKABLE_WATER_MAX_DEPTH &&
      nextDepth >= currDepth
    ) {
      const eps = 0.75;
      const ddx =
        (terrain.sampleWaterDepth(nx + eps, nz) -
          terrain.sampleWaterDepth(nx - eps, nz)) /
        (2.0 * eps);
      const ddz =
        (terrain.sampleWaterDepth(nx, nz + eps) -
          terrain.sampleWaterDepth(nx, nz - eps)) /
        (2.0 * eps);
      const gradLen = Math.hypot(ddx, ddz);
      if (gradLen > 1e-5) {
        const gx = ddx / gradLen;
        const gz = ddz / gradLen;
        const deeperDot = this.velX * gx + this.velZ * gz;
        if (deeperDot > 0) {
          this.velX -= deeperDot * gx;
          this.velZ -= deeperDot * gz;
        }
        nx = this.posX + this.velX * dt;
        nz = this.posZ + this.velZ * dt;

        // Gently ease back along -grad if candidate still nudged over 0.75m
        const slideDepth = terrain.sampleWaterDepth(nx, nz);
        if (slideDepth > WALKABLE_WATER_MAX_DEPTH) {
          const excess = slideDepth - WALKABLE_WATER_MAX_DEPTH;
          const pushDist = Math.min(0.45, excess / Math.max(gradLen, 0.25));
          const pushedX = nx - gx * pushDist;
          const pushedZ = nz - gz * pushDist;
          if (terrain.sampleWaterDepth(pushedX, pushedZ) <= slideDepth) {
            nx = pushedX;
            nz = pushedZ;
          } else {
            nx = this.posX;
            nz = this.posZ;
          }
        }
      } else {
        nx = this.posX;
        nz = this.posZ;
        this.velX = 0;
        this.velZ = 0;
      }
    }

    // Safety rim clamp after contour slide
    const finalR = Math.hypot(nx, nz);
    if (finalR > RIM_BOUNDARY_RADIUS && finalR > 1e-6) {
      nx = (nx / finalR) * RIM_BOUNDARY_RADIUS;
      nz = (nz / finalR) * RIM_BOUNDARY_RADIUS;
    }

    return { x: nx, z: nz };
  }

  private detectSurface(
    groundHeight: number,
    slope: number,
    waterDepth: number,
    terrain: TerrainData
  ): FootstepSurface {
    if (waterDepth > 0.02) {
      return 'water';
    }
    if (slope > 0.34 || groundHeight > 125.0) {
      return 'rock';
    }
    const moisture = terrain.sampleMoisture(this.posX, this.posZ);
    if ((groundHeight - WATER_LEVEL < 1.35 && moisture > 0.32) || moisture < 0.30) {
      return 'earth';
    }
    return 'grass';
  }

  private readInputState(): PlayerInputState {
    if (this.syntheticInput) {
      return this.syntheticInput;
    }

    let forward = 0;
    let right = 0;

    if (this.pressedKeys.has('KeyW') || this.pressedKeys.has('ArrowUp')) {
      forward += 1;
    }
    if (this.pressedKeys.has('KeyS') || this.pressedKeys.has('ArrowDown')) {
      forward -= 1;
    }
    if (this.pressedKeys.has('KeyD') || this.pressedKeys.has('ArrowRight')) {
      right += 1;
    }
    if (this.pressedKeys.has('KeyA') || this.pressedKeys.has('ArrowLeft')) {
      right -= 1;
    }

    const brisk =
      this.pressedKeys.has('ShiftLeft') || this.pressedKeys.has('ShiftRight');
    const stroll =
      this.pressedKeys.has('ControlLeft') ||
      this.pressedKeys.has('ControlRight') ||
      this.pressedKeys.has('KeyC');

    return { forward, right, brisk, stroll };
  }

  private handleKeyDown(event: KeyboardEvent): void {
    if (this.disposed || !this.enabled || this.menuOpen) {
      return;
    }
    if (isEditableElement(event.target)) {
      return;
    }
    const code = event.code;
    if (
      code === 'ArrowUp' ||
      code === 'ArrowDown' ||
      code === 'ArrowLeft' ||
      code === 'ArrowRight'
    ) {
      event.preventDefault();
    }
    this.pressedKeys.add(code);
  }

  private handleKeyUp(event: KeyboardEvent): void {
    this.pressedKeys.delete(event.code);
  }

  private handleCanvasClick(): void {
    if (this.disposed || !this.enabled || this.menuOpen) {
      return;
    }
    if (!this.controls.isLocked) {
      this.lock();
    }
  }

  private handleLock(): void {
    this.customCameraOverride = false;
    this.onLockChange?.(true);
  }

  private handleUnlock(): void {
    this.resetInput();
    this.onLockChange?.(false);
  }
}
