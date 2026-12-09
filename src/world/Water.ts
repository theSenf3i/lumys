import * as THREE from 'three';
import waterVertGlsl from '../shaders/water.vert.glsl';
import waterFragGlsl from '../shaders/water.frag.glsl';
import type { QualityPresetConfig } from '../core/QualityPresets';
import type { SharedUniformsContext, SharedUniformsMap } from '../core/SharedUniforms';
import { TERRAIN_GRID_SIZE, WORLD_SIZE } from '../core/WorldConstants';
import type { TerrainData } from '../core/TerrainData';

const WATER_SEGMENTS = 160;
const OBLIQUE_CLIP_BIAS = 0.003;
const WATER_BOUNDS_GRID = 16;
const WATER_VISIBLE_HORIZON_SQ = 460.0 * 460.0;

interface WaterUniforms extends SharedUniformsMap {
  uTextureMatrix: THREE.IUniform<THREE.Matrix4>;
  tReflection: THREE.IUniform<THREE.Texture>;
  uWaterDepthMap: THREE.IUniform<THREE.DataTexture>;
  uRiverFlowMap: THREE.IUniform<THREE.DataTexture>;
}

function packHalfFloatScalarTexture(src: Float32Array): THREE.DataTexture {
  const packed = new Uint16Array(src.length);
  for (let i = 0; i < src.length; i++) {
    const val = Number.isFinite(src[i]) ? src[i] : 0.0;
    packed[i] = THREE.DataUtils.toHalfFloat(val);
  }
  const tex = new THREE.DataTexture(
    packed,
    TERRAIN_GRID_SIZE,
    TERRAIN_GRID_SIZE,
    THREE.RedFormat,
    THREE.HalfFloatType
  );
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.flipY = false;
  tex.unpackAlignment = 1;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function packHalfFloatRGTexture(src: Float32Array): THREE.DataTexture {
  const packed = new Uint16Array(src.length);
  for (let i = 0; i < src.length; i++) {
    const val = Number.isFinite(src[i]) ? src[i] : 0.0;
    packed[i] = THREE.DataUtils.toHalfFloat(val);
  }
  const tex = new THREE.DataTexture(
    packed,
    TERRAIN_GRID_SIZE,
    TERRAIN_GRID_SIZE,
    THREE.RGFormat,
    THREE.HalfFloatType
  );
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.flipY = false;
  tex.unpackAlignment = 1;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export class Water {
  public readonly mesh: THREE.Mesh;

  private readonly shared: SharedUniformsContext;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.ShaderMaterial;
  private readonly reflectionTarget: THREE.WebGLRenderTarget;
  private readonly waterDepthTexture: THREE.DataTexture;
  private readonly riverFlowTexture: THREE.DataTexture;

  private reflectionScale: number;
  private renderingReflection = false;
  private lastReflectionSkipped = false;
  private disposed = false;

  private readonly waterBounds: THREE.Box3[] = [];
  private readonly virtualCamera = new THREE.PerspectiveCamera();
  private readonly mainProjScreen = new THREE.Matrix4();
  private readonly mainFrustum = new THREE.Frustum();
  private readonly reflProjScreen = new THREE.Matrix4();
  private readonly reflFrustum = new THREE.Frustum();
  private readonly textureMatrix = new THREE.Matrix4();
  private readonly reflectorPlane = new THREE.Plane();
  private readonly normal = new THREE.Vector3(0, 1, 0);
  private readonly reflectorWorldPos = new THREE.Vector3();
  private readonly camWorldPos = new THREE.Vector3();
  private readonly lookAtPos = new THREE.Vector3();
  private readonly view = new THREE.Vector3();
  private readonly target = new THREE.Vector3();
  private readonly rotMat = new THREE.Matrix4();
  private readonly clipPlane = new THREE.Vector4();
  private readonly q = new THREE.Vector4();
  private readonly savedViewport = new THREE.Vector4();
  private readonly savedScissor = new THREE.Vector4();

  constructor(
    terrainData: TerrainData,
    shared: SharedUniformsContext,
    preset: QualityPresetConfig,
    drawingWidth: number,
    drawingHeight: number
  ) {
    const depthData = terrainData.getWaterDepthMap();
    const flowData = terrainData.getRiverFlowMap();
    if (!depthData || !flowData) {
      throw new Error('Cannot initialize Water from disposed TerrainData');
    }

    this.shared = shared;
    this.reflectionScale = preset.waterReflectionScale;

    const rtWidth = Math.min(640, Math.max(2, Math.round(drawingWidth * this.reflectionScale)));
    const rtHeight = Math.min(360, Math.max(2, Math.round(drawingHeight * this.reflectionScale)));
    this.reflectionTarget = new THREE.WebGLRenderTarget(rtWidth, rtHeight, {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      wrapS: THREE.ClampToEdgeWrapping,
      wrapT: THREE.ClampToEdgeWrapping,
      depthBuffer: true,
      stencilBuffer: false,
      generateMipmaps: false,
      samples: 0
    });

    this.waterDepthTexture = packHalfFloatScalarTexture(depthData);
    this.riverFlowTexture = packHalfFloatRGTexture(flowData);

    this.geometry = new THREE.PlaneGeometry(
      WORLD_SIZE,
      WORLD_SIZE,
      WATER_SEGMENTS,
      WATER_SEGMENTS
    );
    this.geometry.rotateX(-Math.PI / 2);

    const uniforms: WaterUniforms = {
      ...shared.uniforms,
      uTextureMatrix: { value: this.textureMatrix },
      tReflection: { value: this.reflectionTarget.texture },
      uWaterDepthMap: { value: this.waterDepthTexture },
      uRiverFlowMap: { value: this.riverFlowTexture }
    };

    this.material = new THREE.ShaderMaterial({
      uniforms,
      vertexShader: waterVertGlsl,
      fragmentShader: waterFragGlsl,
      transparent: true,
      depthTest: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
      side: THREE.DoubleSide
    });

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.name = 'LumynsWater';
    this.mesh.position.set(0, shared.uniforms.uWaterLevel.value, 0);
    this.mesh.renderOrder = 1;
    this.mesh.frustumCulled = false;

    // Reflection pass renders Sky, Clouds, Terrain, Trees, Boulders, and Colossals (Layer 0 only)
    this.virtualCamera.layers.set(0);

    // Precompute tight water-bearing world cells from waterDepthMap for per-frame reflection skipping
    const waterY = shared.uniforms.uWaterLevel.value;
    const halfWorld = WORLD_SIZE * 0.5;
    const cellStep = WORLD_SIZE / (TERRAIN_GRID_SIZE - 1);
    const texelsPerCell = Math.floor((TERRAIN_GRID_SIZE - 1) / WATER_BOUNDS_GRID);
    for (let gz = 0; gz < WATER_BOUNDS_GRID; gz++) {
      const izStart = Math.max(0, gz * texelsPerCell - 1);
      const izEnd = Math.min(
        TERRAIN_GRID_SIZE - 1,
        gz === WATER_BOUNDS_GRID - 1 ? TERRAIN_GRID_SIZE - 1 : (gz + 1) * texelsPerCell + 1
      );
      for (let gx = 0; gx < WATER_BOUNDS_GRID; gx++) {
        const ixStart = Math.max(0, gx * texelsPerCell - 1);
        const ixEnd = Math.min(
          TERRAIN_GRID_SIZE - 1,
          gx === WATER_BOUNDS_GRID - 1 ? TERRAIN_GRID_SIZE - 1 : (gx + 1) * texelsPerCell + 1
        );

        let minWx = Number.POSITIVE_INFINITY;
        let maxWx = Number.NEGATIVE_INFINITY;
        let minWz = Number.POSITIVE_INFINITY;
        let maxWz = Number.NEGATIVE_INFINITY;
        let hasWater = false;

        for (let iz = izStart; iz <= izEnd; iz++) {
          const wz = -halfWorld + iz * cellStep;
          const row = iz * TERRAIN_GRID_SIZE;
          for (let ix = ixStart; ix <= ixEnd; ix++) {
            if (depthData[row + ix] > 0.015) {
              const wx = -halfWorld + ix * cellStep;
              if (wx < minWx) minWx = wx;
              if (wx > maxWx) maxWx = wx;
              if (wz < minWz) minWz = wz;
              if (wz > maxWz) maxWz = wz;
              hasWater = true;
            }
          }
        }

        if (hasWater) {
          this.waterBounds.push(
            new THREE.Box3(
              new THREE.Vector3(minWx - 4.0, waterY - 0.5, minWz - 4.0),
              new THREE.Vector3(maxWx + 4.0, waterY + 0.5, maxWz + 4.0)
            )
          );
        }
      }
    }
  }

  public isReflectionSkipped(): boolean {
    return this.lastReflectionSkipped;
  }

  public getReflectionTarget(): THREE.WebGLRenderTarget {
    return this.reflectionTarget;
  }

  public addRipple(x: number, z: number, strength = 1.0): void {
    if (this.disposed) return;
    this.shared.pushRipple(x, z, strength);
  }

  public resize(
    drawingWidth: number,
    drawingHeight: number,
    reflectionScale = this.reflectionScale
  ): void {
    if (this.disposed) return;
    this.reflectionScale = reflectionScale;
    const w = Math.min(640, Math.max(2, Math.round(drawingWidth * this.reflectionScale)));
    const h = Math.min(360, Math.max(2, Math.round(drawingHeight * this.reflectionScale)));
    if (this.reflectionTarget.width !== w || this.reflectionTarget.height !== h) {
      this.reflectionTarget.setSize(w, h);
    }
  }

  public setQualityPreset(
    preset: QualityPresetConfig,
    drawingWidth: number,
    drawingHeight: number
  ): void {
    this.resize(drawingWidth, drawingHeight, preset.waterReflectionScale);
  }

  public update(
    camera: THREE.PerspectiveCamera,
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    onBeforeReflectionRender?: (reflFrustum: THREE.Frustum, reflCamPos: THREE.Vector3) => void
  ): void {
    if (this.disposed || this.renderingReflection) {
      return;
    }

    camera.updateMatrixWorld(true);
    this.camWorldPos.setFromMatrixPosition(camera.matrixWorld);

    const waterY = this.shared.uniforms.uWaterLevel.value;
    this.mesh.position.y = waterY;

    // When camera is submerged below WATER_LEVEL, skip the planar reflection pass to save GPU
    // while keeping the DoubleSide water mesh visible so the rippled underside / Snell's window renders cleanly.
    if (this.camWorldPos.y < waterY) {
      this.lastReflectionSkipped = true;
      this.mesh.visible = true;
      return;
    }

    if (this.camWorldPos.y <= waterY + 1e-3) {
      this.lastReflectionSkipped = true;
      this.mesh.visible = true;
      return;
    }

    this.mainProjScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.mainFrustum.setFromProjectionMatrix(this.mainProjScreen);

    let anyWaterVisible = false;
    const camX = this.camWorldPos.x;
    const camZ = this.camWorldPos.z;
    for (let i = 0; i < this.waterBounds.length; i++) {
      const box = this.waterBounds[i];
      const nearX = camX < box.min.x ? box.min.x : camX > box.max.x ? box.max.x : camX;
      const nearZ = camZ < box.min.z ? box.min.z : camZ > box.max.z ? box.max.z : camZ;
      const dx = camX - nearX;
      const dz = camZ - nearZ;
      if (dx * dx + dz * dz <= WATER_VISIBLE_HORIZON_SQ && this.mainFrustum.intersectsBox(box)) {
        anyWaterVisible = true;
        break;
      }
    }

    if (!anyWaterVisible) {
      this.lastReflectionSkipped = true;
      this.mesh.visible = false;
      return;
    }

    this.reflectorWorldPos.set(0, waterY, 0);
    this.normal.set(0, 1, 0);

    this.view.subVectors(this.reflectorWorldPos, this.camWorldPos);
    if (this.view.dot(this.normal) > 0) {
      this.lastReflectionSkipped = true;
      this.mesh.visible = false;
      return;
    }

    this.view.reflect(this.normal).negate().add(this.reflectorWorldPos);

    this.rotMat.extractRotation(camera.matrixWorld);
    this.lookAtPos.set(0, 0, -1).applyMatrix4(this.rotMat).add(this.camWorldPos);
    this.target
      .subVectors(this.reflectorWorldPos, this.lookAtPos)
      .reflect(this.normal)
      .negate()
      .add(this.reflectorWorldPos);

    this.virtualCamera.position.copy(this.view);
    this.virtualCamera.up.set(0, 1, 0).applyMatrix4(this.rotMat).reflect(this.normal);
    this.virtualCamera.lookAt(this.target);
    this.virtualCamera.fov = camera.fov;
    this.virtualCamera.aspect = camera.aspect;
    this.virtualCamera.near = camera.near;
    this.virtualCamera.far = camera.far;
    this.virtualCamera.zoom = camera.zoom;
    this.virtualCamera.updateMatrixWorld(true);
    this.virtualCamera.projectionMatrix.copy(camera.projectionMatrix);

    // Compute virtual reflection frustum BEFORE oblique near-plane replacement
    this.reflProjScreen.multiplyMatrices(
      this.virtualCamera.projectionMatrix,
      this.virtualCamera.matrixWorldInverse
    );
    this.reflFrustum.setFromProjectionMatrix(this.reflProjScreen);

    // Texture projection matrix before oblique near-plane replacement
    this.textureMatrix.set(
      0.5, 0.0, 0.0, 0.5,
      0.0, 0.5, 0.0, 0.5,
      0.0, 0.0, 0.5, 0.5,
      0.0, 0.0, 0.0, 1.0
    );
    this.textureMatrix.multiply(this.virtualCamera.projectionMatrix);
    this.textureMatrix.multiply(this.virtualCamera.matrixWorldInverse);

    // Eric Lengyel oblique near-plane clipping (clipBias = 0.003)
    this.reflectorPlane.setFromNormalAndCoplanarPoint(this.normal, this.reflectorWorldPos);
    this.reflectorPlane.applyMatrix4(this.virtualCamera.matrixWorldInverse);
    this.clipPlane.set(
      this.reflectorPlane.normal.x,
      this.reflectorPlane.normal.y,
      this.reflectorPlane.normal.z,
      this.reflectorPlane.constant
    );

    const proj = this.virtualCamera.projectionMatrix;
    const m = proj.elements;
    this.q.x = (Math.sign(this.clipPlane.x) + m[8]) / m[0];
    this.q.y = (Math.sign(this.clipPlane.y) + m[9]) / m[5];
    this.q.z = -1.0;
    this.q.w = (1.0 + m[10]) / m[14];

    const cq = this.clipPlane.dot(this.q);
    if (!Number.isFinite(cq) || cq <= 1e-5) {
      this.lastReflectionSkipped = true;
      this.mesh.visible = false;
      return;
    }

    this.clipPlane.multiplyScalar(2.0 / cq);
    m[2] = this.clipPlane.x;
    m[6] = this.clipPlane.y;
    m[10] = this.clipPlane.z + 1.0 - OBLIQUE_CLIP_BIAS;
    m[14] = this.clipPlane.w;

    this.lastReflectionSkipped = false;

    const currentRenderTarget = renderer.getRenderTarget();
    const currentXrEnabled = renderer.xr.enabled;
    const currentShadowAutoUpdate = renderer.shadowMap.autoUpdate;
    const currentAutoClear = renderer.autoClear;
    const currentScissorTest = renderer.getScissorTest();
    const currentToneMapping = renderer.toneMapping;
    renderer.getViewport(this.savedViewport);
    renderer.getScissor(this.savedScissor);

    this.renderingReflection = true;
    this.mesh.visible = false;
    try {
      onBeforeReflectionRender?.(this.reflFrustum, this.virtualCamera.position);

      renderer.xr.enabled = false;
      renderer.shadowMap.autoUpdate = false;
      renderer.autoClear = true;
      renderer.setScissorTest(false);
      renderer.toneMapping = THREE.NoToneMapping;

      renderer.setRenderTarget(this.reflectionTarget);
      renderer.state.buffers.depth.setMask(true);
      renderer.clear(true, true, true);
      renderer.render(scene, this.virtualCamera);
    } finally {
      renderer.setRenderTarget(currentRenderTarget);
      renderer.xr.enabled = currentXrEnabled;
      renderer.shadowMap.autoUpdate = currentShadowAutoUpdate;
      renderer.autoClear = currentAutoClear;
      renderer.setViewport(this.savedViewport);
      renderer.setScissor(this.savedScissor);
      renderer.setScissorTest(currentScissorTest);
      renderer.toneMapping = currentToneMapping;
      this.mesh.visible = true;
      this.renderingReflection = false;
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.mesh.parent) {
      this.mesh.parent.remove(this.mesh);
    }
    this.geometry.dispose();
    this.material.dispose();
    this.reflectionTarget.dispose();
    this.waterDepthTexture.dispose();
    this.riverFlowTexture.dispose();
    this.shared.resetRipples();
  }
}
