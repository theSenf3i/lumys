# Lumyns - Another World | Design Bible (Single Source of Truth)

This document locks the visual, mathematical, coordinate, uniform, audio, and lifecycle contracts for **Lumyns - Another World**. Every milestone and specialist module MUST adhere to these exact specifications.

---

## 1. Visual Direction & Master Color Palette

### 1.1 Aesthetic Mandate (*Kappa: The World of Turtles* Reference)
- **Painterly Naturalistic-Primordial Tone:** Grounded, organic nature rendered with painterly tonal richness rather than flat plastic CGI or overly clean cartoon shading.
- **Warm Sun vs. Cool Shadow Contrast:** Sunlit surfaces carry warm golden-amber bounce (`#FFE6BE` to `#FFC67D`), while occluded slopes, undersides, and distant ridges hold **rich cool blue/violet shadow undertones** (`#334575`, `#5C5286`, `#2B2D54`) — never flat black (`#000000`) or muddy neutral grey.
- **Wildlife-Documentary Scale:** Strong aerial perspective separating mountain ridges, dappled canopy illumination, clear-to-deep Beer-Lambert river/lake absorption, and monumental distance framing for all 4 Colossals.
- **Speculative Biology & Bioluminescence:** Alien/primordial flora blends naturally into earthy greens and ochres during daylight, awakening softly with cyan, turquoise, and warm-amber bioluminescence at twilight and night.

### 1.2 Master 22-Color Hex Palette

| # | Token Name | Hex | Role & Material Application |
|---|---|---|---|
| 1 | `SKY_NIGHT_ZENITH` | `#080D1F` | Deep night sky zenith, HTML/canvas backdrop, dark starfield base |
| 2 | `SKY_NIGHT_HORIZON` | `#121B36` | Night horizon & night valley fog target |
| 3 | `SKY_DAWN_ZENITH` | `#3B5F94` | Misty dawn upper sky dome |
| 4 | `SKY_NOON_ZENITH` | `#316AB0` | Solar midday upper sky dome |
| 5 | `SKY_SUNSET_ZENITH` | `#2B3B6E` | Sunset upper sky dome |
| 6 | `FOG_DAWN_MIST` | `#D9B69C` | Misty Golden Dawn horizon & valley height-fog scatter |
| 7 | `FOG_GOLDEN_HOUR` | `#DFBC95` | Golden afternoon aerial perspective haze |
| 8 | `FOG_SUNSET_ROSE` | `#D46F5A` | Sunset horizon glow & low-cloud scatter |
| 9 | `SUN_DAWN_GOLD` | `#FFB076` | Early dawn sun tint |
| 10 | `SUN_NOON_WARM` | `#FFF3DC` | Solar noon direct key light |
| 11 | `SUN_SUNSET_EMBER` | `#FF7D4D` | Sunset low-elevation sun disk & rim scatter |
| 12 | `MOON_SILVER_CYAN` | `#C8DCF2` | Nocturnal moon disk & soft night key |
| 13 | `KAPPA_SHADOW_VIOLET` | `#2B2D54` | Deep ambient shadow floor & cliff crevice cool tint |
| 14 | `KAPPA_SHADOW_INDIGO` | `#334575` | Dawn/golden-hour cool shadow undertone |
| 15 | `KAPPA_SHADOW_TWILIGHT` | `#5C5286` | Distant ridge & foliage shadow violet lift |
| 16 | `FLORA_MOSS_DEEP` | `#395432` | Shaded forest floor, wet riverbank moss, turtle carapace moss |
| 17 | `FLORA_MEADOW_OLIVE` | `#5E7842` | Sun-warmed meadow grass & reed base |
| 18 | `FLORA_GOLDEN_TIP` | `#9CA858` | Subsurface-scattered grass tips & backlit canopy highlights |
| 19 | `ROCK_RIVER_SLATE` | `#4E555E` | Wet shoreline pebbles, stratified cliffs, alpine stone |
| 20 | `WATER_DEEP_TEAL` | `#0A2D38` | Mid-depth Beer-Lambert river/lake absorption |
| 21 | `BIO_CYAN_GLOW` | `#49E6D4` | Nocturnal speculative flora, Leviathan veins, firefly/spore glow |
| 22 | `BIO_AMBER_SPORE` | `#F2A649` | Warm nocturnal tree-fungi & spore-blossom accent |

### 1.3 Time-of-Day Color Keyframes (`uTimeOfDay in [0.0, 1.0)`)

`uTimeOfDay` maps a 24-hour cycle onto `[0.0, 1.0)` (`0.00 = 00:00`, `0.25 = 06:00`, `0.50 = 12:00`, `0.75 = 18:00`). Default cycle duration is **`1200.0s` (20 real minutes)** starting at **`0.275` (Misty Golden Dawn)**.

| `uTimeOfDay` | Phase | Sun/Moon Hex | Sky Zenith Hex | Horizon / Fog Hex | Ambient Sky Hex | Shadow Tint Hex | `uSunIntensity` | `uFogDensity` | `uHeightFogDensity` | `uBioluminescence` |
|---|---|---|---|---|---|---|---|---|---|---|
| `0.00` | Deep Night | `#3A547A` | `#080D1F` | `#121B36` | `#162244` | `#101730` | `0.22` | `0.00085` | `0.014` | `1.00` |
| `0.22` | Pre-Dawn | `#5E5B8C` | `#161E3D` | `#3A3D63` | `#2D355C` | `#1D244A` | `0.38` | `0.00145` | `0.028` | `0.75` |
| `0.26` | Misty Dawn | `#FFB076` | `#3B5F94` | `#D9B69C` | `#6A7DA6` | `#334575` | `1.65` | `0.00165` | `0.036` | `0.25` |
| `0.35` | Morning | `#FFE6BE` | `#4078B8` | `#B8CDE0` | `#7DA4CC` | `#3D5A8A` | `2.45` | `0.00095` | `0.016` | `0.00` |
| `0.50` | Solar Noon | `#FFF3DC` | `#316AB0` | `#ABC6DF` | `#84ADD6` | `#385585` | `2.85` | `0.00065` | `0.007` | `0.00` |
| `0.68` | Golden Hour | `#FFC67D` | `#3D689E` | `#DFBC95` | `#748BB0` | `#334678` | `2.15` | `0.00090` | `0.015` | `0.05` |
| `0.75` | Sunset | `#FF7D4D` | `#2B3B6E` | `#D46F5A` | `#575680` | `#2B305C` | `1.40` | `0.00120` | `0.022` | `0.55` |
| `0.81` | Twilight | `#886194` | `#131B3B` | `#433D66` | `#282E54` | `#1B2045` | `0.42` | `0.00105` | `0.018` | `0.95` |
| `0.90` | Starlight | `#3A547A` | `#080D1F` | `#121B36` | `#162244` | `#101730` | `0.22` | `0.00085` | `0.014` | `1.00` |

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
