# Lumyns - Another World | Design Bible (Single Source of Truth)

This document locks the visual, mathematical, coordinate, uniform, audio, and lifecycle contracts for **Lumyns - Another World**. Every milestone and specialist module MUST adhere to these exact specifications.

---

## 1. Visual Direction & Master Color Palette

### 1.1 Aesthetic Mandate (*Kappa: The World of Turtles* Reference)
- **Vibrant Illustrated Cel-Painterly Living Painting:** Bold, richly saturated gouache and cel-painterly world ("desenho cheio de cor") with broad sculpted brushstroke patches, crisp-yet-organic 3-to-4 band tonal ramps, and thin luminous Fresnel silhouette rim-outlines on Colossals.
- **Ultra-Dramatic Chiaroscuro Warm-Key vs. Deep Colored-Shadow Contrast:** Sunlit faces blaze with golden-amber, chartreuse-lime, and ochre light (`#B5E63D`, `#FFD066`, `#C98252`), while shadowed sides drop into **deep, velvety, richly colored cool indigo, midnight-teal, and dark emerald-violet** (`#0D2229`, `#132642`, `#1C1B45`) -- never muddy brown, flat grey, or horror black.
- **Dreamy *Kappa* Skies & Theatrical Volumetric God Rays:** Periwinkle-cobalt zenith (`#4B68C8`) blending through luminous lilac-lavender (`#A67EC8`) into glowing rose-pink and peach-apricot horizons (`#F59AB0`, `#FFCC84`), sliced by unmistakable diagonal volumetric sunbeams and mirrored cleanly in dark-glass emerald-indigo water.
- **Living Botanical Accents & Nocturnal Bioluminescence:** Vivid cobalt-ultramarine (`#2348F0`), orchid-magenta (`#E845C8`), and buttercup-yellow (`#FFE066`) wildflower clusters across meadows, pale-pink/white water lilies on emerald pads along calm shallow margins, and vibrant cyan/turquoise/amber bioluminescence awakening at twilight and night.

### 1.2 Master *Kappa* Illustrated Hex Palette

| # | Token Name | Hex | Role & Material Application |
|---|---|---|---|
| 1 | `SKY_NIGHT_ZENITH` | `#090E26` | Deep velvet cosmic indigo-violet night zenith |
| 2 | `SKY_NIGHT_HORIZON` | `#131E42` | Serene night horizon & moonlit valley mist target |
| 3 | `SKY_KAPPA_ZENITH` | `#4B68C8` | Dawn/twilight periwinkle-cobalt upper sky dome |
| 4 | `SKY_KAPPA_LILAC` | `#A67EC8` | Luminous lilac/lavender-violet mid-sky band |
| 5 | `SKY_KAPPA_ROSE` | `#F59AB0` | Glowing rose-pink twilight/dawn horizon belt |
| 6 | `SKY_KAPPA_APRICOT` | `#FFCC84` | Peach-apricot & golden-amber solar horizon glow |
| 7 | `SKY_NOON_AZURE` | `#2162CC` | Saturated azure-cerulean midday zenith |
| 8 | `SUN_DAWN_GOLD` | `#FFD066` | Blazing warm dawn/golden-hour key light & god rays |
| 9 | `SUN_NOON_LIMEGOLD` | `#FFF3B8` | Solar noon vibrant key light |
| 10 | `SUN_SUNSET_EMBER` | `#FF6B52` | Deep sunset low-elevation sun disk & rim scatter |
| 11 | `MOON_SILVER_CYAN` | `#C8DCF2` | Nocturnal moon disk, rim & soft silver-cyan shafts |
| 12 | `SHADOW_MIDNIGHT_TEAL` | `#0D2229` | Deep velvety cool teal-emerald shadow floor |
| 13 | `SHADOW_DEEP_INDIGO` | `#132642` | Chiaroscuro cool cobalt-indigo shadow fill |
| 14 | `SHADOW_EMERALD_VIOLET` | `#1C1B45` | Rich twilight/sunset shadow violet core |
| 15 | `FLORA_SHADOW_TEAL` | `#0C3638` | Deep cool teal-emerald foliage & canopy shadow pockets |
| 16 | `FLORA_EMERALD` | `#2E8F3E` | Lush vibrant emerald meadow & canopy midtone |
| 17 | `FLORA_CHARTREUSE_GOLD` | `#B5E63D` | Electric sunlit chartreuse-gold grass tips & backlit rims |
| 18 | `ROCK_SANDSTONE_OCHRE` | `#C98252` | Warm sunlit sandstone/ochre painted rock planes |
| 19 | `ROCK_COBALT_SLATE` | `#254470` | Cool painted cerulean/cobalt-slate cliff shadow planes |
| 20 | `ROCK_INDIGO_SHADOW` | `#1D2C54` | Deep cliff crevice & distant shadow plane |
| 21 | `FLOWER_COBALT` | `#2348F0` | Vivid cobalt-ultramarine wildflower clusters |
| 22 | `FLOWER_ORCHID` | `#E845C8` | Vivid orchid-magenta/pink wildflower clusters |
| 23 | `FLOWER_BUTTERCUP` | `#FFE066` | Warm buttercup-yellow wildflower clusters |
| 24 | `BIO_CYAN_GLOW` | `#49E6D4` | Nocturnal bioluminescent flora, Colossals & spores |
| 25 | `BIO_AMBER_SPORE` | `#F2A649` | Warm nocturnal amber spore & eye accent |

### 1.3 Time-of-Day Color Keyframes (`uTimeOfDay in [0.0, 1.0)`)

`uTimeOfDay` maps a 24-hour cycle onto `[0.0, 1.0)` (`0.00 = 00:00`, `0.25 = 06:00`, `0.50 = 12:00`, `0.75 = 18:00`). Default cycle duration is **`1200.0s` (20 real minutes)** starting at **`0.275` (Misty Golden Dawn)**.

| `uTimeOfDay` | Phase | Sun/Moon Hex | Sky Zenith Hex | Horizon / Fog Hex | Ambient Sky Hex | Shadow Tint Hex | `uSunIntensity` | `uFogDensity` | `uHeightFogDensity` | `uBioluminescence` |
|---|---|---|---|---|---|---|---|---|---|---|
| `0.00` | Deep Night | `#3D5B8C` | `#090E26` | `#131E42` | `#14204A` | `#0D1633` | `0.24` | `0.00110` | `0.022` | `1.00` |
| `0.22` | Pre-Dawn | `#6E63A6` | `#1B2252` | `#4A437A` | `#2E356B` | `#151B42` | `0.45` | `0.00155` | `0.036` | `0.75` |
| `0.26` | Misty Dawn | `#FFD066` | `#4B68C8` | `#F2A8AE` | `#6E76BA` | `#18234A` | `2.45` | `0.00175` | `0.044` | `0.22` |
| `0.35` | Morning | `#FFE88E` | `#2D6FD8` | `#A8CFF2` | `#679BE0` | `#142B52` | `2.95` | `0.00115` | `0.024` | `0.00` |
| `0.50` | Solar Noon | `#FFF3B8` | `#2162CC` | `#9BC7F0` | `#6EA4E8` | `#12284E` | `3.15` | `0.00095` | `0.015` | `0.00` |
| `0.68` | Golden Hour | `#FFBC4A` | `#455EC0` | `#F5B484` | `#7E6EA8` | `#1A214A` | `2.75` | `0.00120` | `0.025` | `0.05` |
| `0.73` | Early Sunset | `#FF943D` | `#3B49A6` | `#F58F94` | `#8D5D88` | `#1C1B45` | `2.50` | `0.00132` | `0.028` | `0.28` |
| `0.77` | Deep Sunset | `#FF6B52` | `#2E3484` | `#E87482` | `#75477A` | `#191840` | `1.95` | `0.00142` | `0.031` | `0.60` |
| `0.82` | Twilight | `#9C6BC2` | `#171B4A` | `#4E427A` | `#2B2E66` | `#111538` | `0.52` | `0.00130` | `0.028` | `0.95` |
| `0.90` | Starlight | `#3D5B8C` | `#090E26` | `#131E42` | `#14204A` | `#0D1633` | `0.24` | `0.00110` | `0.022` | `1.00` |

Interpolation between keyframes MUST use periodic cubic/Hermite `smoothstep` on `uTimeOfDay` (wrapping cleanly across `1.0 -> 0.0` between `0.90` and `0.00`) in **linear color space** (`THREE.Color.convertSRGBToLinear()`), never raw sRGB channel blending.

---

## 2. Fog & Sun Elevation Curves

### 2.1 Solar & Lunar Orbit Equations
Let `TWO_PI = Math.PI * 2.0`:
- `sunAngle = (uTimeOfDay - 0.25) * TWO_PI`
- `uSunDir = normalize(vec3(cos(sunAngle) * 0.92, sin(sunAngle), 0.34))`
- `uMoonDir = normalize(vec3(-uSunDir.x * 0.85, -uSunDir.y * 0.90 + 0.12, -uSunDir.z))`

Notice:
- At `uTimeOfDay = 0.25` (06:00), `sin(sunAngle) = 0.0` (horizon sunrise).
- At `uTimeOfDay = 0.275` (default start, 06:36), `sin(sunAngle) ~ +0.156` (low golden rays skimming through valley mist).
- At `uTimeOfDay = 0.50` (12:00), `sin(sunAngle) = +1.0` (high solar zenith).
- At `uTimeOfDay = 0.75` (18:00), `sin(sunAngle) = 0.0` (horizon sunset).
- At night (`sin(sunAngle) < 0`), `uMoonDir.y > 0`, driving subtle `#C8DCF2` rim lighting and night sky visibility.

### 2.2 Height Fog & Distance Aerial Perspective (`src/shaders/fog.glsl`)
Every opaque/transparent world shader (Terrain, Water, Grass, Foliage, Speculative Flora, Particles, and all 4 Colossals) MUST call `applyAtmosphericFog(vec3 color, vec3 worldPos, vec3 camPos)` defined in `src/shaders/fog.glsl`:
- `uHeightFogBase = 18.0` (meters above `WATER_LEVEL = 0.0`).
- Distance aerial perspective exponential optical depth: `dist * uFogDensity`.
- Height-dependent valley mist optical depth integrating exponential falloff from `uHeightFogBase` along the camera-to-fragment ray, modulated by `uHeightFogDensity` (peaking at Misty Dawn `0.036` and dipping at Solar Noon `0.007`).
- Subtle forward Mie solar in-scattering (`pow(saturate(dot(viewDir, uSunDir)), 6.0) * smoothstep(-0.08, 0.25, uSunDir.y)`) warming fog toward `uSunColor` in the sun's direction and cooling toward `uFogColor` elsewhere.
- Sky dome blends `viewDir.y <= 0.04` directly into `uFogColor` so distant ridges dissolve seamlessly with zero horizon seam.

---

## 3. Coordinate System & World Conventions

- **Axes & Scale:** Right-handed **Y-up**, `1.0 unit = 1.0 meter`, `-Z` forward.
- **Valley Dimensions:** `2048m x 2048m` centered at `(0, 0)` (`X, Z in [-1024, +1024]`).
- **Terrain Grid:** `1024 x 1024` texels (`2.0m / texel`), generated deterministically in `terrainWorker.ts`.
- **Elevation & Depth Reference:**
  - `WATER_LEVEL = 0.0m`.
  - **Walkable Shallow Water:** `0.0m < waterDepth <= 0.75m` (player velocity smoothly damped down to `0.58x`, soft invisible depth clamp prevents entering `waterDepth > 0.75m`).
  - **Deep Leviathan Lake Basin:** Floor `-14.0m .. -3.5m` (`waterDepth >= 3.5m` inside `deepWaterZone`, `180m .. 300m` across).
  - **Rolling Valley Floor & Foothills:** `+0.5m .. +58.0m`.
  - **Mountain Amphitheater Rim:** `+95.0m .. +280.0m` encircling the outer valley (`r in [0.58, 0.96]`), acting as an organic visual and physical boundary without artificial invisible walls.
- **Land-Dominant Hydrology Rule:** Dry land MUST cover `>= 78%` of the valley (`water coverage < 22%`). Whenever water generates, it forms a single wide monumental meandering river (`45m .. 95m` total width) flowing into a spacious deep lake basin.
- **Player Metrics:** Strictly first-person invisible body, eye height **`1.70m`**. Speeds: `1.8 m/s` (`Ctrl` / `C` contemplative stroll), `3.6 m/s` (default walk), `6.2 m/s` (`Shift` brisk pace).
- **Quality Presets (`src/core/QualityPresets.ts`):**
  - `Alto`: `grassChunkRadius = 112m`, `grassDensityScale = 0.55`, `waterReflectionScale = 0.5`, `cloudSteps = 16`, `terrainSegments = 256`, `shadowMapSize = 1024`.
  - `Ultra`: `grassChunkRadius = 160m`, `grassDensityScale = 1.0`, `waterReflectionScale = 1.0`, `cloudSteps = 32`, `terrainSegments = 512`, `shadowMapSize = 2048`.

---

## 4. Exact `SharedUniforms` Contract (`src/core/SharedUniforms.ts` <-> `src/shaders/common.glsl`)

All custom `ShaderMaterial`s share references to these exact **21 uniforms**. All custom shaders output **linear HDR color** and MUST omit `#include <tonemapping_fragment>` and `#include <colorspace_fragment>` because `EffectComposer` runs `HalfFloatType` (`multisampling: 0`) with `ToneMappingEffect(ToneMappingMode.AGX)` as the final pass.

| # | Uniform Name | GLSL Type | Three.js / TS Value Type | Range / Units | Owner |
|---|---|---|---|---|---|
| 1 | `uTime` | `float` | `number` | `[0, +inf)` seconds | `Engine.ts` |
| 2 | `uDeltaTime` | `float` | `number` | `(0, 0.1]` seconds | `Engine.ts` |
| 3 | `uTimeOfDay` | `float` | `number` | `[0.0, 1.0)` normalized 24h | `TimeOfDay.ts` |
| 4 | `uSunDir` | `vec3` | `THREE.Vector3` | unit direction | `TimeOfDay.ts` |
| 5 | `uMoonDir` | `vec3` | `THREE.Vector3` | unit direction | `TimeOfDay.ts` |
| 6 | `uSunColor` | `vec3` | `THREE.Color` | linear RGB | `TimeOfDay.ts` |
| 7 | `uSunIntensity` | `float` | `number` | `[0.0, 3.2]` | `TimeOfDay.ts` |
| 8 | `uAmbientSkyColor` | `vec3` | `THREE.Color` | linear RGB | `TimeOfDay.ts` |
| 9 | `uShadowTintColor` | `vec3` | `THREE.Color` | linear RGB (*Kappa* cool blue-violet) | `TimeOfDay.ts` |
| 10 | `uFogColor` | `vec3` | `THREE.Color` | linear RGB | `TimeOfDay.ts` |
| 11 | `uFogDensity` | `float` | `number` | `[0.0004, 0.0025]` | `TimeOfDay.ts` |
| 12 | `uHeightFogDensity` | `float` | `number` | `[0.0, 0.045]` | `TimeOfDay.ts` |
| 13 | `uHeightFogBase` | `float` | `number` | `18.0` meters | `TimeOfDay.ts` |
| 14 | `uBioluminescence` | `float` | `number` | `[0.0, 1.0]` | `TimeOfDay.ts` |
| 15 | `uWindDir` | `vec2` | `THREE.Vector2` | unit XZ vector | `Engine.ts` |
| 16 | `uWindStrength` | `float` | `number` | `[0.15, 1.4]` | `Engine.ts` |
| 17 | `uPlayerPos` | `vec3` | `THREE.Vector3` | world meters | `FirstPersonController.ts` |
| 18 | `uWaterLevel` | `float` | `number` | `0.0` meters | `SharedUniforms.ts` |
| 19 | `uResolution` | `vec2` | `THREE.Vector2` | framebuffer pixels `(w, h)` | `Engine.ts` |
| 20 | `uQualityLevel` | `float` | `number` | `0.0` (`Alto`) / `1.0` (`Ultra`) | `QualityPresets.ts` |
| 21 | `uRipples` | `vec4[16]` | `THREE.Vector4[]` (len 16) | `(x, z, startTime, strength)` | `Water.ts` / `SharedUniforms.ts` |

---

## 5. Audio Bus Topology (`src/audio/AudioEngine.ts`)

100% real-time Web Audio API synthesis (zero external MP3/WAV files, zero looping recordings), unlocked cleanly on the `Entrar` user click.

### 5.1 Signal Routing Graph
```text
[EtherealMusic] ---------> MusicBus --------+--> DryGain ----------------------+
                                            +--> ValleySendGain (0.45) --------+
                                            +--> ShimmerSendGain (0.35) ---+   |
                                                                           v   |
[Ambience3D + Footsteps] -> AmbienceBus ----+--> DryGain ----------------------+--> PreMasterSumGain (0.75)
                                            +--> ValleySendGain (0.28) --------+        |
                                                                               v        v
[ColossalVoices (HRTF)] --> ColossalBus ----+--> DryGain ----------------------+   ValleyConvolverNode (4.2s stereo IR)
                                            +--> ValleySendGain (0.70) --------+        |
                                            +--> ShimmerSendGain (0.25) ---+   +--------+
                                                                           |
                                                                           v
                                                 ShimmerFeedbackLoop:
                                                 HPF (260 Hz) -> LPF (3600 Hz) -> WaveShaper (tanh soft-clip)
                                                 -> PitchShifter (+12st +5th AudioWorklet / dual-DelayNode quadrature fallback)
                                                 -> FeedbackGain (<= 0.42) -> loop & send into ValleyConvolverNode

PreMasterSumGain (0.75)
  -> BiquadFilterNode (highpass, 24 Hz)
  -> DynamicsCompressorNode (GlueCompressor: threshold -14 dB, knee 18, ratio 2.2, attack 0.025s, release 0.25s)
  -> DynamicsCompressorNode (BrickwallLimiter: threshold -1.5 dB, knee 0.0, ratio 20.0, attack 0.001s, release 0.06s)
  -> MasterGain (user Geral volume)
  -> AudioContext.destination
```

### 5.2 Click-Free & Safety Rules
- **No Raw Live `.value` Assignment:** Every dynamic parameter change MUST use `setTargetAtTime(target, now, tau)` (`tau in [0.04, 0.35]`), `linearRampToValueAtTime`, or `exponentialRampToValueAtTime(Math.max(val, 0.0001), end)`.
- **Finite Guard:** Validate every numeric value with `Number.isFinite()` before passing to any `AudioParam`.
- **Perceptual Sliders:** UI volume controls (`Geral`, `Música Etérea`, `Natureza`, `Colossais`) map slider `[0..1]` via quadratic curve `v * v`.
- **Focus Audio Swell:** During `ColossalFocus`, targeted Colossal voice gain swells smoothly (`1.0 -> 1.45x`) while `MusicBus` ducks gently by `-2.5 dB`.

---

## 6. Resource Lifecycle & Disposal Rules

Regenerating a valley Seed or changing quality presets MUST NOT leak GPU memory, Web Workers, or Web Audio nodes:
1. Every subsystem (`Terrain`, `Water`, `SkyAtmosphere`, `Clouds`, `Foliage`, `SpeculativeFlora`, `ColossalBase`, `ColossalDirector`, `AudioEngine`, `EffectComposer`) MUST implement `dispose(): void`.
2. On Seed regeneration:
   - Terminate any in-flight `terrainWorker` and drop references to old `Float32Array` buffers.
   - Dispose all `Terrain` chunk geometries and `DataTexture`s (`heightMap`, `slopeMap`, `moistureMap`, `waterDepthMap`, `riverFlowMap`).
   - Dispose `Water` reflection `WebGLRenderTarget` and geometry/material, and reset `uRipples[16]`.
   - Dispose every `Foliage` and `SpeculativeFlora` chunk `InstancedMesh` geometry, material, and instance matrix/attribute buffers.
   - Dispose all active and departing Colossals in `ColossalDirector` along with their 3D `ColossalVoices` emitters/timers.
   - Remove disposed meshes from `Scene` so zero orphaned `Object3D` nodes remain.
