import * as THREE from 'three';
import type { FootstepSurface } from '../audio/audioUtils';
import type { TerrainData } from '../core/TerrainData';
import type { WorldTreeAnchor } from '../world/WorldTree';
import {
  PLAYER_EYE_HEIGHT,
  WATER_LEVEL
} from '../core/WorldConstants';

export interface PlayerInputState {
  forward: number;
  right: number;
  brisk: boolean;
  stroll: boolean;
  ascend?: boolean;
  dive?: boolean;
  turn?: number;
  pitch?: number;
}

export interface PlayerStateSnapshot {
  enabled: boolean;
  menuOpen: boolean;
  locked: boolean;
  grounded: boolean;
  cameraSensitivity: number;
  isSwimming: boolean;
  isUnderwater: boolean;
  submersionDepth: number;
  position: { x: number; y: number; z: number };
  velocity: { x: number; y: number; z: number; speed: number };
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

const SWIM_SPEED = 3.8;
const SWIM_BRISK_SPEED = 5.6;
const SWIM_VERTICAL_SPEED = 3.1;
const SWIM_ENTER_DEPTH = 1.15;
const SWIM_EXIT_DEPTH = 1.0;
const SURFACE_EYE_OFFSET = 0.42;
const UNDERWATER_FLOOR_CLEARANCE = 0.55;
const DIVE_LOOK_PITCH_THRESHOLD = -0.42;
const RISE_LOOK_PITCH_THRESHOLD = 0.24;

const ACCEL_DAMPING = 10.5;
const DECEL_DAMPING = 8.5;
const SWIM_ACCEL_DAMPING = 5.0;
const SWIM_DECEL_DAMPING = 3.4;
const SWIM_VERTICAL_DAMPING = 4.6;
const SURFACE_BUOYANCY_DAMPING = 5.8;
const LOOK_DAMPING = 24.0;
const Y_GROUND_DAMPING = 16.0;
const BOB_DECAY_DAMPING = 12.0;

const SLOPE_LIMIT = 0.66;
const SOFT_PERIMETER_START_RADIUS = 720.0;
const SOFT_PERIMETER_MAX_RADIUS = 758.0;
const WATER_MIN_SPEED_FACTOR = 0.62;
const BASE_FOV_DEG = 65.0;
const MIN_LOOK_SENSITIVITY = 0.25;
const MAX_LOOK_SENSITIVITY = 2.5;
const DEFAULT_LOOK_SENSITIVITY = 1.0;
const MIN_POLAR_ANGLE = 0.08;
const MAX_POLAR_ANGLE = Math.PI - 0.08;
const MIN_PITCH_RAD = Math.PI * 0.5 - MAX_POLAR_ANGLE;
const MAX_PITCH_RAD = Math.PI * 0.5 - MIN_POLAR_ANGLE;
const KEY_YAW_SPEED = 1.55;
const KEY_PITCH_SPEED = 1.10;
const UNLOCKED_DRAG_SENSITIVITY = 0.0032;
const LOCKED_MOVE_SENSITIVITY = 0.002;
const WAKE_RIPPLE_INTERVAL = 0.28;
const SWIM_STROKE_INTERVAL_BASE = 0.92;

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

  private readonly basePointerSpeed = 0.85;
  private currentPointerSpeed = 0.85;
  private lookSensitivity = DEFAULT_LOOK_SENSITIVITY;
  private locked = false;
  private targetYaw = 0;
  private targetPitch = 0;
  private readonly lookTargetQuat = new THREE.Quaternion();

  private isDraggingLook = false;
  private dragLastX = 0;
  private dragLastY = 0;
  private dragTravelPx = 0;

  private terrainData: TerrainData | null = null;
  private worldTreeAnchor: WorldTreeAnchor | null = null;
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
  private velY = 0;
  private velZ = 0;
  private swimming = false;
  private wasUnderwater = false;
  private swimBobPhase = 0;
  private swimStrokeTimer = 0;

  private stepPhase = 0;
  private lastStepIndex = 0;
  private bobY = 0;
  private bobX = 0;
  private wakeTimer = 0;

  private readonly tmpEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly tmpForward = new THREE.Vector3();
  private readonly tmpForward3D = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();

  private readonly onKeyDownBound: (event: KeyboardEvent) => void;
  private readonly onKeyUpBound: (event: KeyboardEvent) => void;
  private readonly onBlurBound: () => void;
  private readonly onMouseDownBound: (event: MouseEvent) => void;
  private readonly onMouseMoveBound: (event: MouseEvent) => void;
  private readonly onMouseUpBound: (event: MouseEvent) => void;
  private readonly onCanvasClickBound: () => void;
  private readonly onPointerLockChangeBound: () => void;
  private readonly onPointerLockErrorBound: () => void;

  constructor(options: FirstPersonControllerOptions) {
    this.camera = options.camera;
    this.domElement = options.domElement;
    this.onFootstep = options.onFootstep;
    this.onWaterRipple = options.onWaterRipple;
    this.onLockChange = options.onLockChange;

    this.syncFromCamera();

    const doc = this.domElement.ownerDocument;
    this.locked = doc.pointerLockElement === this.domElement;

    this.onKeyDownBound = (event: KeyboardEvent) => this.handleKeyDown(event);
    this.onKeyUpBound = (event: KeyboardEvent) => this.handleKeyUp(event);
    this.onBlurBound = () => this.resetInput();
    this.onMouseDownBound = (event: MouseEvent) => this.handleMouseDown(event);
    this.onMouseMoveBound = (event: MouseEvent) => this.handleMouseMove(event);
    this.onMouseUpBound = (event: MouseEvent) => this.handleMouseUp(event);
    this.onCanvasClickBound = () => this.handleCanvasClick();
    this.onPointerLockChangeBound = () => this.handlePointerLockChange();
    this.onPointerLockErrorBound = () => this.handlePointerLockError();

    window.addEventListener('keydown', this.onKeyDownBound);
    window.addEventListener('keyup', this.onKeyUpBound);
    window.addEventListener('blur', this.onBlurBound);
    this.domElement.addEventListener('mousedown', this.onMouseDownBound);
    window.addEventListener('mousemove', this.onMouseMoveBound);
    window.addEventListener('mouseup', this.onMouseUpBound);
    this.domElement.addEventListener('click', this.onCanvasClickBound);
    doc.addEventListener('pointerlockchange', this.onPointerLockChangeBound);
    doc.addEventListener('pointerlockerror', this.onPointerLockErrorBound);
  }

  public setTerrainData(terrainData: TerrainData | null): void {
    this.terrainData = terrainData;
  }

  public setWorldTreeAnchor(anchor: WorldTreeAnchor | null): void {
    this.worldTreeAnchor = anchor;
  }

  public setLookSensitivity(value: number): number {
    if (!Number.isFinite(value)) {
      return this.lookSensitivity;
    }
    this.lookSensitivity = clamp(value, MIN_LOOK_SENSITIVITY, MAX_LOOK_SENSITIVITY);
    return this.lookSensitivity;
  }

  public getLookSensitivity(): number {
    return this.lookSensitivity;
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.resetInput();
      this.velX = 0;
      this.velY = 0;
      this.velZ = 0;
      if (this.locked) {
        this.unlock();
      }
    }
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setMenuOpen(menuOpen: boolean): void {
    this.menuOpen = menuOpen;
    if (menuOpen) {
      this.resetInput();
      if (this.locked) {
        this.unlock();
      }
    }
  }

  public isMenuOpen(): boolean {
    return this.menuOpen;
  }

  public isLocked(): boolean {
    return this.locked;
  }

  public lock(): void {
    if (this.disposed || !this.enabled || this.menuOpen) {
      return;
    }
    const doc = this.domElement.ownerDocument;
    if (!this.locked && doc.pointerLockElement !== this.domElement) {
      this.customCameraOverride = false;
      try {
        const p = this.domElement.requestPointerLock?.() as unknown as Promise<void> | void;
        if (p && typeof p.catch === 'function') {
          p.catch(() => {});
        }
      } catch {
        // Ignore synchronous Pointer Lock rejection in restricted contexts
      }
    }
  }

  public unlock(): void {
    if (this.disposed) {
      return;
    }
    const doc = this.domElement.ownerDocument;
    if (this.locked || doc.pointerLockElement === this.domElement) {
      try {
        doc.exitPointerLock?.();
      } catch {
        // Ignore browser pointer lock unlock errors
      }
    }
  }

  public syncFromCamera(options?: SyncFromCameraOptions): void {
    this.posX = Number.isFinite(this.camera.position.x) ? this.camera.position.x : 0;
    this.posZ = Number.isFinite(this.camera.position.z) ? this.camera.position.z : 0;

    if (this.worldTreeAnchor && !options?.preserveCustomElevation) {
      const dx = this.posX - this.worldTreeAnchor.x;
      const dz = this.posZ - this.worldTreeAnchor.z;
      const dist = Math.hypot(dx, dz);
      const minR = this.worldTreeAnchor.trunkCollisionRadius + 1.0;
      if (dist < minR) {
        const nx = dist > 1e-4 ? dx / dist : 1.0;
        const nz = dist > 1e-4 ? dz / dist : 0.0;
        this.posX = this.worldTreeAnchor.x + nx * minR;
        this.posZ = this.worldTreeAnchor.z + nz * minR;
        this.camera.position.x = this.posX;
        this.camera.position.z = this.posZ;
      }
    }

    if (this.terrainData && !options?.preserveCustomElevation) {
      const groundY = this.terrainData.sampleHeight(this.posX, this.posZ);
      const depth = this.terrainData.sampleWaterDepth(this.posX, this.posZ);
      if (depth >= SWIM_ENTER_DEPTH) {
        this.swimming = true;
        this.currentBaseY = Math.max(
          groundY + UNDERWATER_FLOOR_CLEARANCE,
          WATER_LEVEL + SURFACE_EYE_OFFSET
        );
      } else {
        this.swimming = false;
        this.currentBaseY = groundY + PLAYER_EYE_HEIGHT;
      }
      this.customCameraOverride = false;
    } else {
      this.currentBaseY = Number.isFinite(this.camera.position.y)
        ? this.camera.position.y
        : PLAYER_EYE_HEIGHT;
      const depth = this.terrainData
        ? this.terrainData.sampleWaterDepth(this.posX, this.posZ)
        : 0;
      this.swimming =
        depth >= SWIM_ENTER_DEPTH &&
        this.currentBaseY <= WATER_LEVEL + SURFACE_EYE_OFFSET + 0.8;
      this.customCameraOverride = Boolean(options?.preserveCustomElevation);
    }

    this.tmpEuler.setFromQuaternion(this.camera.quaternion, 'YXZ');
    this.targetPitch = clamp(this.tmpEuler.x, MIN_PITCH_RAD, MAX_PITCH_RAD);
    this.targetYaw = Number.isFinite(this.tmpEuler.y) ? this.tmpEuler.y : 0;
    this.tmpEuler.set(this.targetPitch, this.targetYaw, 0, 'YXZ');

    this.lookTargetQuat.setFromEuler(this.tmpEuler);
    this.camera.quaternion.copy(this.lookTargetQuat);

    this.velX = 0;
    this.velY = 0;
    this.velZ = 0;
    this.wasUnderwater = this.currentBaseY < WATER_LEVEL;
    this.swimBobPhase = 0;
    this.swimStrokeTimer = 0;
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
      stroll: Boolean(input.stroll),
      ascend: Boolean(input.ascend),
      dive: Boolean(input.dive),
      turn: clamp(input.turn ?? 0, -1, 1),
      pitch: clamp(input.pitch ?? 0, -1, 1)
    };
  }

  public resetInput(): void {
    this.pressedKeys.clear();
    this.syntheticInput = null;
    this.isDraggingLook = false;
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
      Math.abs(input.forward) > 1e-4 ||
      Math.abs(input.right) > 1e-4 ||
      Boolean(input.ascend) ||
      Boolean(input.dive);
    const keyTurn = input.turn ?? 0;
    const keyPitch = input.pitch ?? 0;
    const hasKeyLookInput =
      Math.abs(keyTurn) > 1e-4 || Math.abs(keyPitch) > 1e-4;

    if (hasMoveInput || hasKeyLookInput || this.isDraggingLook || this.locked) {
      this.customCameraOverride = false;
    }

    if (this.customCameraOverride) {
      return;
    }

    // Scale look sensitivity smoothly during optical ColossalFocus zoom
    const fovScale = clamp(this.camera.fov / BASE_FOV_DEG, 0.35, 1.25);
    this.currentPointerSpeed = this.basePointerSpeed * fovScale;

    if (hasKeyLookInput && !this.menuOpen) {
      this.applyLookDelta(
        keyTurn * KEY_YAW_SPEED * fovScale * this.lookSensitivity * safeDt,
        -keyPitch * KEY_PITCH_SPEED * fovScale * this.lookSensitivity * safeDt
      );
    }

    // Smoothly damp camera orientation toward target look quaternion
    const lookAlpha = 1.0 - Math.exp(-LOOK_DAMPING * safeDt);
    this.camera.quaternion.slerp(this.lookTargetQuat, lookAlpha);

    if (!terrain || terrain.isDisposed()) {
      return;
    }

    // Extract 3D and horizontal camera basis
    this.tmpForward3D.set(0, 0, -1).applyQuaternion(this.camera.quaternion).normalize();
    this.tmpForward.set(this.tmpForward3D.x, 0, this.tmpForward3D.z);
    if (this.tmpForward.lengthSq() > 1e-6) {
      this.tmpForward.normalize();
    } else {
      this.tmpForward.set(0, 0, -1);
    }
    this.tmpRight.set(-this.tmpForward.z, 0, this.tmpForward.x);

    const currentDepth = terrain.sampleWaterDepth(this.posX, this.posZ);
    if (!this.swimming && currentDepth >= SWIM_ENTER_DEPTH) {
      this.swimming = true;
      this.velY = 0;
      this.swimStrokeTimer = 0.25;
      this.onWaterRipple?.(this.posX, this.posZ, 0.72);
    } else if (this.swimming && currentDepth < SWIM_EXIT_DEPTH) {
      this.swimming = false;
      this.velY = 0;
      this.swimStrokeTimer = 0;
    }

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

    if (this.swimming) {
      const swimMoveSpeed = input.brisk ? SWIM_BRISK_SPEED : SWIM_SPEED;
      const isSubmerged = this.currentBaseY < WATER_LEVEL - 0.02;
      const ascendHeld = Boolean(input.ascend);
      const diveHeld = Boolean(input.dive);
      const pitchDiveActive =
        input.forward > 0.08 &&
        (isSubmerged || this.targetPitch < DIVE_LOOK_PITCH_THRESHOLD);
      const pitchRiseActive =
        isSubmerged &&
        input.forward > 0.08 &&
        this.targetPitch > RISE_LOOK_PITCH_THRESHOLD;

      // In 3D diving, project forward thrust along look pitch so looking down dives smoothly
      const horizPitchScale =
        pitchDiveActive || pitchRiseActive
          ? clamp(Math.cos(this.targetPitch), 0.35, 1.0)
          : 1.0;

      const targetVx = dirX * swimMoveSpeed * horizPitchScale;
      const targetVz = dirZ * swimMoveSpeed * horizPitchScale;

      const swimDamp = dirLen > 1e-4 ? SWIM_ACCEL_DAMPING : SWIM_DECEL_DAMPING;
      const velAlpha = 1.0 - Math.exp(-swimDamp * safeDt);
      this.velX += (targetVx - this.velX) * velAlpha;
      this.velZ += (targetVz - this.velZ) * velAlpha;

      if (dirLen <= 1e-4 && Math.hypot(this.velX, this.velZ) < 1e-3) {
        this.velX = 0;
        this.velZ = 0;
      }

      // Vertical swim velocity: Space rises, C/Ctrl/Alt dives, or look-pitch steers smoothly
      const explicitVertical = (ascendHeld ? 1 : 0) - (diveHeld ? 1 : 0);
      let targetVy = 0;
      let activeVerticalControl = false;

      if (explicitVertical !== 0) {
        targetVy = explicitVertical * SWIM_VERTICAL_SPEED;
        activeVerticalControl = true;
      } else if (pitchDiveActive && this.targetPitch < -0.08) {
        targetVy = Math.sin(this.targetPitch) * swimMoveSpeed * input.forward * 0.92;
        activeVerticalControl = true;
      } else if (pitchRiseActive) {
        targetVy = Math.sin(this.targetPitch) * swimMoveSpeed * input.forward * 0.92;
        activeVerticalControl = true;
      }

      const vyAlpha = 1.0 - Math.exp(-SWIM_VERTICAL_DAMPING * safeDt);
      this.velY += (targetVy - this.velY) * vyAlpha;
      if (!activeVerticalControl && Math.abs(this.velY) < 1e-3) {
        this.velY = 0;
      }

      const resolved = this.resolveMovement(safeDt, terrain, true);
      this.posX = resolved.x;
      this.posZ = resolved.z;

      const groundHeight = terrain.sampleHeight(this.posX, this.posZ);
      const waterDepth = terrain.sampleWaterDepth(this.posX, this.posZ);
      const surfaceTargetY = WATER_LEVEL + SURFACE_EYE_OFFSET;
      const minFloorY = groundHeight + UNDERWATER_FLOOR_CLEARANCE;

      if (waterDepth < SWIM_EXIT_DEPTH) {
        this.swimming = false;
        this.velY = 0;
      }

      if (this.swimming) {
        this.currentBaseY += this.velY * safeDt;

        // Gentle surface buoyancy when floating near the waterline and not actively diving down
        const nearSurface = this.currentBaseY >= WATER_LEVEL - 0.12;
        if (nearSurface && !diveHeld && !(pitchDiveActive && this.targetPitch < DIVE_LOOK_PITCH_THRESHOLD)) {
          const buoyAlpha = 1.0 - Math.exp(-SURFACE_BUOYANCY_DAMPING * safeDt);
          this.currentBaseY += (surfaceTargetY - this.currentBaseY) * buoyAlpha;
          if (this.currentBaseY > surfaceTargetY) {
            this.currentBaseY = surfaceTargetY;
            if (this.velY > 0) this.velY = 0;
          }
        } else if (this.currentBaseY > surfaceTargetY) {
          this.currentBaseY = surfaceTargetY;
          if (this.velY > 0) this.velY = 0;
        }

        // Hard clearance above lakebed so the camera never clips below terrain
        if (this.currentBaseY < minFloorY) {
          this.currentBaseY = minFloorY;
          if (this.velY < 0) this.velY = 0;
        }

        const speed3D = Math.hypot(this.velX, this.velY, this.velZ);
        const speedNorm = clamp(speed3D / SWIM_BRISK_SPEED, 0.0, 1.0);
        const nowUnderwater = this.currentBaseY < WATER_LEVEL;

        // Waterline crossing feedback (calm splash ripple & swoosh)
        if (nowUnderwater !== this.wasUnderwater) {
          this.wasUnderwater = nowUnderwater;
          this.onWaterRipple?.(this.posX, this.posZ, 0.92);
          this.onFootstep?.('swim', Math.max(0.45, speedNorm), waterDepth);
        }

        // Calm gentle aquatic buoyancy bob (subtle float at surface, ultra-soft drift underwater)
        this.swimBobPhase += safeDt * (1.45 + speedNorm * 0.85);
        const targetBobY = nowUnderwater
          ? Math.sin(this.swimBobPhase * 0.72) * 0.022
          : Math.sin(this.swimBobPhase) * (0.048 + 0.016 * speedNorm);
        const targetBobX = Math.cos(this.swimBobPhase * 0.5) * 0.016 * speedNorm;
        const bobAlpha = 1.0 - Math.exp(-6.5 * safeDt);
        this.bobY += (targetBobY - this.bobY) * bobAlpha;
        this.bobX += (targetBobX - this.bobX) * bobAlpha;

        // Calm swim strokes audio replacing land footsteps
        if (speed3D > 0.32) {
          this.swimStrokeTimer += safeDt;
          const strokeInterval = SWIM_STROKE_INTERVAL_BASE / (0.85 + 0.65 * speedNorm);
          if (this.swimStrokeTimer >= strokeInterval) {
            this.swimStrokeTimer -= strokeInterval;
            this.onFootstep?.('swim', speedNorm, waterDepth);
            if (this.currentBaseY > WATER_LEVEL - 0.75) {
              this.onWaterRipple?.(
                this.posX,
                this.posZ,
                clamp(0.42 + 0.48 * speedNorm, 0.35, 1.05)
              );
            }
          }

          if (this.currentBaseY > WATER_LEVEL - 0.55) {
            this.wakeTimer += safeDt;
            if (this.wakeTimer >= WAKE_RIPPLE_INTERVAL) {
              this.wakeTimer -= WAKE_RIPPLE_INTERVAL;
              this.onWaterRipple?.(
                this.posX,
                this.posZ,
                clamp(0.32 + 0.28 * speedNorm, 0.26, 0.72)
              );
            }
          } else {
            this.wakeTimer = 0;
          }
        } else {
          this.swimStrokeTimer = Math.min(this.swimStrokeTimer, 0.25);
          this.wakeTimer = 0;
        }

        const safeEyeY = Math.max(minFloorY, this.currentBaseY + this.bobY);
        this.camera.position.set(
          this.posX + this.tmpRight.x * this.bobX,
          safeEyeY,
          this.posZ + this.tmpRight.z * this.bobX
        );
        return;
      }
    }

    // Grounded walking & shallow wading (waterDepth < SWIM_ENTER_DEPTH)
    this.velY = 0;
    this.wasUnderwater = false;
    const baseSpeed = input.stroll
      ? STROLL_SPEED
      : input.brisk
        ? BRISK_SPEED
        : WALK_SPEED;

    const depthNorm = clamp(currentDepth / SWIM_ENTER_DEPTH, 0.0, 1.0);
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

    if (dirLen <= 1e-4 && Math.hypot(this.velX, this.velZ) < 1e-3) {
      this.velX = 0;
      this.velZ = 0;
    }

    // Integrate candidate XZ with organic rim and cliff slope clamps
    const resolved = this.resolveMovement(safeDt, terrain, false);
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
    const camY = this.camera.position.y;
    const isUnderwater = camY < WATER_LEVEL;
    const submersionDepth = isUnderwater ? Math.max(0.0, WATER_LEVEL - camY) : 0.0;
    const isSwimming =
      this.swimming ||
      isUnderwater ||
      (waterDepth >= SWIM_ENTER_DEPTH && camY <= WATER_LEVEL + SURFACE_EYE_OFFSET + 0.8);
    const surface: FootstepSurface = isSwimming
      ? 'swim'
      : terrain
        ? this.detectSurface(groundHeight, slope, waterDepth, terrain)
        : 'grass';
    return {
      enabled: this.enabled,
      menuOpen: this.menuOpen,
      locked: this.locked,
      grounded: !this.customCameraOverride && !isSwimming,
      cameraSensitivity: this.lookSensitivity,
      isSwimming,
      isUnderwater,
      submersionDepth,
      position: {
        x: this.camera.position.x,
        y: camY,
        z: this.camera.position.z
      },
      velocity: {
        x: this.velX,
        y: this.velY,
        z: this.velZ,
        speed: Math.hypot(this.velX, this.velY, this.velZ)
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
    const doc = this.domElement.ownerDocument;
    window.removeEventListener('keydown', this.onKeyDownBound);
    window.removeEventListener('keyup', this.onKeyUpBound);
    window.removeEventListener('blur', this.onBlurBound);
    this.domElement.removeEventListener('mousedown', this.onMouseDownBound);
    window.removeEventListener('mousemove', this.onMouseMoveBound);
    window.removeEventListener('mouseup', this.onMouseUpBound);
    this.domElement.removeEventListener('click', this.onCanvasClickBound);
    doc.removeEventListener('pointerlockchange', this.onPointerLockChangeBound);
    doc.removeEventListener('pointerlockerror', this.onPointerLockErrorBound);
    if (doc.pointerLockElement === this.domElement) {
      try {
        doc.exitPointerLock?.();
      } catch {
        // Ignore unlock errors on dispose
      }
    }
  }

  private resolveMovement(
    dt: number,
    terrain: TerrainData,
    isSwimming: boolean
  ): { x: number; z: number } {
    // 1. Soft horizon-mist perimeter damping (720..758m): calm deceleration along outward normal,
    // full unconstrained tangential sliding parallel to the mist, zero jarring bounce or teleport.
    const currR = Math.hypot(this.posX, this.posZ);
    if (currR > SOFT_PERIMETER_START_RADIUS && currR > 1e-6) {
      const rx = this.posX / currR;
      const rz = this.posZ / currR;
      const outwardDot = this.velX * rx + this.velZ * rz;
      if (outwardDot > 0) {
        const dampT = smoothstep(
          SOFT_PERIMETER_START_RADIUS,
          SOFT_PERIMETER_MAX_RADIUS,
          currR
        );
        const dampedOutward = outwardDot * (1.0 - dampT);
        const delta = outwardDot - dampedOutward;
        this.velX -= delta * rx;
        this.velZ -= delta * rz;
      }
    }

    let nx = this.posX + this.velX * dt;
    let nz = this.posZ + this.velZ * dt;

    const distFromCenter = Math.hypot(nx, nz);
    if (distFromCenter > SOFT_PERIMETER_MAX_RADIUS && distFromCenter > 1e-6) {
      const rx = nx / distFromCenter;
      const rz = nz / distFromCenter;
      nx = rx * SOFT_PERIMETER_MAX_RADIUS;
      nz = rz * SOFT_PERIMETER_MAX_RADIUS;
      const outwardDot = this.velX * rx + this.velZ * rz;
      if (outwardDot > 0) {
        this.velX -= outwardDot * rx;
        this.velZ -= outwardDot * rz;
      }
    }

    // 2. Steep cliff blocking (slope > 0.66 uphill) with tangential contour slide.
    // While swimming/diving, underwater slopes can be swum over freely; only dry cliffs above water block.
    const currHeight = terrain.sampleHeight(this.posX, this.posZ);
    const nextHeight = terrain.sampleHeight(nx, nz);
    const nextSlope = terrain.sampleSlope(nx, nz);
    const blockedByCliff =
      nextSlope > SLOPE_LIMIT &&
      nextHeight > currHeight &&
      (!isSwimming || nextHeight > WATER_LEVEL);
    if (blockedByCliff) {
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
      const postHeight = terrain.sampleHeight(nx, nz);
      if (
        terrain.sampleSlope(nx, nz) > SLOPE_LIMIT &&
        postHeight > currHeight &&
        (!isSwimming || postHeight > WATER_LEVEL)
      ) {
        nx = this.posX;
        nz = this.posZ;
        this.velX *= 0.25;
        this.velZ *= 0.25;
      }
    }

    // 3. Smooth radial trunk + inner buttress root collision around central World Tree
    if (this.worldTreeAnchor) {
      const wt = this.worldTreeAnchor;
      const tdx = nx - wt.x;
      const tdz = nz - wt.z;
      const tDist = Math.hypot(tdx, tdz);
      const minR = wt.trunkCollisionRadius;
      if (tDist < minR) {
        const rx = tDist > 1e-4 ? tdx / tDist : 1.0;
        const rz = tDist > 1e-4 ? tdz / tDist : 0.0;
        nx = wt.x + rx * minR;
        nz = wt.z + rz * minR;
        const inwardDot = this.velX * rx + this.velZ * rz;
        if (inwardDot < 0) {
          this.velX -= inwardDot * rx;
          this.velZ -= inwardDot * rz;
        }
      }

      // Inner tall buttress shoulders (keep outer low/buried root paths walkable)
      for (let i = 0; i < wt.roots.length; i++) {
        const seg = wt.roots[i];
        const segDx = seg.endX - seg.startX;
        const segDz = seg.endZ - seg.startZ;
        const segLenSq = segDx * segDx + segDz * segDz;
        if (segLenSq < 1e-4) continue;
        const projT = clamp(((nx - seg.startX) * segDx + (nz - seg.startZ) * segDz) / segLenSq, 0.0, 1.0);
        const cx = seg.startX + segDx * projT;
        const cz = seg.startZ + segDz * projT;
        const rdx = nx - cx;
        const rdz = nz - cz;
        const rDist = Math.hypot(rdx, rdz);
        const segColR = seg.radius * (1.0 - projT * 0.45) + 0.45;
        if (rDist < segColR) {
          const rx = rDist > 1e-4 ? rdx / rDist : -segDz / Math.sqrt(segLenSq);
          const rz = rDist > 1e-4 ? rdz / rDist : segDx / Math.sqrt(segLenSq);
          nx = cx + rx * segColR;
          nz = cz + rz * segColR;
          const inwardDot = this.velX * rx + this.velZ * rz;
          if (inwardDot < 0) {
            this.velX -= inwardDot * rx;
            this.velZ -= inwardDot * rz;
          }
        }
      }
    }

    // Safety soft-perimeter clamp after contour slide
    const finalR = Math.hypot(nx, nz);
    if (finalR > SOFT_PERIMETER_MAX_RADIUS && finalR > 1e-6) {
      nx = (nx / finalR) * SOFT_PERIMETER_MAX_RADIUS;
      nz = (nz / finalR) * SOFT_PERIMETER_MAX_RADIUS;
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
    let turn = 0;
    let pitch = 0;

    if (!this.menuOpen) {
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
      if (this.pressedKeys.has('KeyE')) {
        turn += 1;
      }
      if (this.pressedKeys.has('KeyQ')) {
        turn -= 1;
      }
      if (this.pressedKeys.has('KeyR') || this.pressedKeys.has('PageUp')) {
        pitch += 1;
      }
      if (this.pressedKeys.has('KeyG') || this.pressedKeys.has('PageDown')) {
        pitch -= 1;
      }
    }

    const brisk =
      !this.menuOpen &&
      (this.pressedKeys.has('ShiftLeft') || this.pressedKeys.has('ShiftRight'));
    const stroll =
      !this.menuOpen &&
      (this.pressedKeys.has('ControlLeft') ||
        this.pressedKeys.has('ControlRight') ||
        this.pressedKeys.has('KeyC'));
    const ascend = !this.menuOpen && this.pressedKeys.has('Space');
    const dive =
      !this.menuOpen &&
      (this.pressedKeys.has('ControlLeft') ||
        this.pressedKeys.has('ControlRight') ||
        this.pressedKeys.has('KeyC') ||
        this.pressedKeys.has('AltLeft') ||
        this.pressedKeys.has('AltRight'));

    return { forward, right, brisk, stroll, ascend, dive, turn, pitch };
  }

  private applyLookDelta(deltaYawRad: number, deltaPitchRad: number): void {
    if (!Number.isFinite(deltaYawRad) || !Number.isFinite(deltaPitchRad)) {
      return;
    }
    this.customCameraOverride = false;
    this.targetYaw -= deltaYawRad;
    this.targetPitch = clamp(
      this.targetPitch - deltaPitchRad,
      MIN_PITCH_RAD,
      MAX_PITCH_RAD
    );
    this.tmpEuler.set(this.targetPitch, this.targetYaw, 0, 'YXZ');
    this.lookTargetQuat.setFromEuler(this.tmpEuler);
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
      code === 'ArrowRight' ||
      code === 'PageUp' ||
      code === 'PageDown' ||
      code === 'Space'
    ) {
      event.preventDefault();
    }
    this.pressedKeys.add(code);
  }

  private handleKeyUp(event: KeyboardEvent): void {
    this.pressedKeys.delete(event.code);
  }

  private handleMouseDown(event: MouseEvent): void {
    if (this.disposed || !this.enabled || this.menuOpen) {
      return;
    }
    if (event.button === 0 && !this.locked) {
      this.isDraggingLook = true;
      this.dragLastX = event.clientX;
      this.dragLastY = event.clientY;
      this.dragTravelPx = 0;
    }
  }

  private handleMouseMove(event: MouseEvent): void {
    if (this.disposed || !this.enabled || this.menuOpen) {
      return;
    }
    if (this.locked) {
      const mx = Number.isFinite(event.movementX) ? event.movementX : 0;
      const my = Number.isFinite(event.movementY) ? event.movementY : 0;
      if (mx !== 0 || my !== 0) {
        const sens =
          LOCKED_MOVE_SENSITIVITY * this.currentPointerSpeed * this.lookSensitivity;
        this.applyLookDelta(mx * sens, my * sens);
      }
      return;
    }
    if (this.isDraggingLook) {
      let dx = event.clientX - this.dragLastX;
      let dy = event.clientY - this.dragLastY;
      if (dx === 0 && dy === 0) {
        dx = Number.isFinite(event.movementX) ? event.movementX : 0;
        dy = Number.isFinite(event.movementY) ? event.movementY : 0;
      }
      this.dragLastX = event.clientX;
      this.dragLastY = event.clientY;
      if (dx !== 0 || dy !== 0) {
        this.dragTravelPx += Math.hypot(dx, dy);
        const sens =
          UNLOCKED_DRAG_SENSITIVITY * this.currentPointerSpeed * this.lookSensitivity;
        this.applyLookDelta(dx * sens, dy * sens);
      }
    }
  }

  private handleMouseUp(event: MouseEvent): void {
    if (event.button === 0) {
      this.isDraggingLook = false;
    }
  }

  private handleCanvasClick(): void {
    if (this.disposed || !this.enabled || this.menuOpen) {
      return;
    }
    if (!this.locked && this.dragTravelPx < 5.0) {
      this.lock();
    }
    this.dragTravelPx = 0;
  }

  private handlePointerLockChange(): void {
    if (this.disposed) {
      return;
    }
    const doc = this.domElement.ownerDocument;
    const nowLocked = doc.pointerLockElement === this.domElement;
    if (nowLocked === this.locked) {
      return;
    }
    this.locked = nowLocked;
    if (nowLocked) {
      this.isDraggingLook = false;
      this.customCameraOverride = false;
      this.onLockChange?.(true);
    } else {
      this.resetInput();
      this.onLockChange?.(false);
    }
  }

  private handlePointerLockError(): void {
    // Silent fallback: Pointer Lock may be denied in restricted webviews or rapid Esc->click;
    // unlocked drag-look + Q/E rotation + WASD exploration stays active without console noise.
  }
}
