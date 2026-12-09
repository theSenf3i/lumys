import type { AudioVolumes } from '../audio/audioUtils';
import type { QualityPresetName } from '../core/QualityPresets';
import { generateReadableSeed } from '../core/SeedRNG';

const STORAGE_KEY_VOLUMES = 'lumyns:audioVolumes';
const STORAGE_KEY_QUALITY = 'lumyns:qualityPreset';
const STORAGE_KEY_CAMERA_SENSITIVITY = 'lumyns:cameraSensitivity';

export const MIN_CAMERA_SENSITIVITY = 0.25;
export const MAX_CAMERA_SENSITIVITY = 2.5;
export const DEFAULT_CAMERA_SENSITIVITY = 1.0;

export function clampCameraSensitivity(value: number): number {
  if (!Number.isFinite(value)) {
    return DEFAULT_CAMERA_SENSITIVITY;
  }
  const clamped = Math.max(
    MIN_CAMERA_SENSITIVITY,
    Math.min(MAX_CAMERA_SENSITIVITY, value)
  );
  return Math.round(clamped * 20) / 20;
}

export function loadPersistedCameraSensitivity(): number | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return null;
    }
    const raw = window.localStorage.getItem(STORAGE_KEY_CAMERA_SENSITIVITY);
    if (!raw) {
      return null;
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) {
      return null;
    }
    return clampCameraSensitivity(parsed);
  } catch {
    return null;
  }
}

export function savePersistedCameraSensitivity(value: number): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return;
    }
    const clamped = clampCameraSensitivity(value);
    window.localStorage.setItem(STORAGE_KEY_CAMERA_SENSITIVITY, clamped.toFixed(2));
  } catch {
    // Ignore storage quota / privacy restrictions
  }
}

export function loadPersistedVolumes(): Partial<AudioVolumes> | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return null;
    }
    const raw = window.localStorage.getItem(STORAGE_KEY_VOLUMES);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') {
      return null;
    }
    const out: Partial<AudioVolumes> = {};
    let hasAny = false;
    const keys: Array<keyof AudioVolumes> = ['master', 'music', 'ambience', 'colossals'];
    for (const k of keys) {
      const val = parsed[k];
      if (typeof val === 'number' && Number.isFinite(val)) {
        out[k] = Math.max(0, Math.min(1, val));
        hasAny = true;
      }
    }
    return hasAny ? out : null;
  } catch {
    return null;
  }
}

export function savePersistedVolumes(volumes: AudioVolumes): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return;
    }
    const payload: AudioVolumes = {
      master: Number.isFinite(volumes.master) ? Math.max(0, Math.min(1, volumes.master)) : 0.85,
      music: Number.isFinite(volumes.music) ? Math.max(0, Math.min(1, volumes.music)) : 0.78,
      ambience: Number.isFinite(volumes.ambience) ? Math.max(0, Math.min(1, volumes.ambience)) : 0.82,
      colossals: Number.isFinite(volumes.colossals) ? Math.max(0, Math.min(1, volumes.colossals)) : 0.88
    };
    window.localStorage.setItem(STORAGE_KEY_VOLUMES, JSON.stringify(payload));
  } catch {
    // Ignore storage quota / privacy restrictions
  }
}

export function loadPersistedQuality(): QualityPresetName | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return null;
    }
    const raw = window.localStorage.getItem(STORAGE_KEY_QUALITY);
    if (raw === 'Alto' || raw === 'Ultra') {
      return raw;
    }
    return null;
  } catch {
    return null;
  }
}

export function savePersistedQuality(quality: QualityPresetName): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return;
    }
    if (quality === 'Alto' || quality === 'Ultra') {
      window.localStorage.setItem(STORAGE_KEY_QUALITY, quality);
    }
  } catch {
    // Ignore storage quota / privacy restrictions
  }
}

export interface MinimalMenuOptions {
  container?: HTMLElement | null;
  initialSeed: string;
  initialQuality: QualityPresetName;
  initialTimeOfDay: number;
  initialTimeFormatted: string;
  initialTimePaused: boolean;
  initialVolumes: AudioVolumes;
  initialCameraSensitivity: number;
  onResume: () => void;
  onTimeOfDayChange: (value: number) => void;
  onToggleTimePause: () => boolean;
  onGenerateValley: (seed: string) => Promise<boolean>;
  onQualityChange: (quality: QualityPresetName) => void;
  onCameraSensitivityChange: (value: number) => void;
  onVolumesChange: (volumes: Partial<AudioVolumes>) => void;
}

export function getPtBrPhaseName(timeOfDay: number): string {
  const t = Number.isFinite(timeOfDay)
    ? ((timeOfDay % 1.0) + 1.0) % 1.0
    : 0.275;
  if (t < 0.21) return 'Madrugada';
  if (t < 0.29) return 'Amanhecer';
  if (t < 0.46) return 'Manhã';
  if (t < 0.56) return 'Meio-dia';
  if (t < 0.72) return 'Fim de Tarde';
  if (t < 0.82) return 'Crepúsculo';
  return 'Noite';
}

function generateFallbackSeed(currentSeed: string): string {
  for (let i = 0; i < 6; i++) {
    const candidate = generateReadableSeed();
    if (candidate !== currentSeed) {
      return candidate;
    }
  }
  return generateReadableSeed(Date.now() + 137);
}

async function copyTextWithFallback(text: string): Promise<boolean> {
  if (
    typeof navigator !== 'undefined' &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === 'function'
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback
    }
  }

  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.left = '-9999px';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

export class MinimalMenu {
  private readonly container: HTMLElement;
  private readonly options: MinimalMenuOptions;
  private readonly styleEl: HTMLStyleElement;
  private readonly rootEl: HTMLDivElement;
  private readonly panelEl: HTMLDivElement;

  private readonly resumeBtn: HTMLButtonElement;
  private readonly timeValueEl: HTMLSpanElement;
  private readonly timePhaseEl: HTMLSpanElement;
  private readonly timeSlider: HTMLInputElement;
  private readonly pauseTimeBtn: HTMLButtonElement;

  private readonly seedBadgeEl: HTMLSpanElement;
  private readonly copySeedBtn: HTMLButtonElement;
  private readonly seedInput: HTMLInputElement;
  private readonly generateBtn: HTMLButtonElement;

  private readonly altoBtn: HTMLButtonElement;
  private readonly ultraBtn: HTMLButtonElement;

  private readonly sensitivitySlider: HTMLInputElement;
  private readonly sensitivityValueEl: HTMLSpanElement;

  private readonly masterSlider: HTMLInputElement;
  private readonly masterPctEl: HTMLSpanElement;
  private readonly musicSlider: HTMLInputElement;
  private readonly musicPctEl: HTMLSpanElement;
  private readonly ambienceSlider: HTMLInputElement;
  private readonly ambiencePctEl: HTMLSpanElement;
  private readonly colossalsSlider: HTMLInputElement;
  private readonly colossalsPctEl: HTMLSpanElement;

  private currentSeed: string;
  private lastVolumes: AudioVolumes;
  private lastCameraSensitivity: number;
  private open = false;
  private closing = false;
  private uiHidden = false;
  private generating = false;
  private scrubbingTime = false;
  private copyFeedbackTimer: number | null = null;
  private closeFallbackTimer: number | null = null;
  private disposed = false;

  private readonly cleanups: Array<() => void> = [];

  constructor(options: MinimalMenuOptions) {
    this.options = options;
    this.container =
      options.container ?? document.getElementById('app') ?? document.body;
    this.currentSeed = options.initialSeed;
    this.lastVolumes = { ...options.initialVolumes };
    this.lastCameraSensitivity = clampCameraSensitivity(
      options.initialCameraSensitivity
    );

    this.styleEl = document.createElement('style');
    this.styleEl.textContent = `
      .lumyns-menu-backdrop {
        position: absolute;
        inset: 0;
        z-index: 35;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 20px;
        background: rgba(8, 13, 31, 0.34);
        backdrop-filter: blur(4px);
        -webkit-backdrop-filter: blur(4px);
        opacity: 0;
        pointer-events: none;
        transition: opacity 150ms ease-out;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
      }
      .lumyns-menu-backdrop.is-open {
        opacity: 1;
        pointer-events: auto;
        transition: opacity 150ms ease-out;
      }
      .lumyns-menu-backdrop[hidden] {
        display: none !important;
      }
      .lumyns-menu-backdrop.is-ui-hidden {
        opacity: 0 !important;
        pointer-events: none !important;
      }
      .lumyns-menu-panel {
        width: min(460px, calc(100vw - 28px));
        max-height: calc(100vh - 36px);
        overflow-y: auto;
        padding: 18px 22px 15px;
        border-radius: 18px;
        background: rgba(11, 17, 38, 0.78);
        border: 1px solid rgba(200, 220, 242, 0.17);
        box-shadow:
          0 24px 64px rgba(8, 13, 31, 0.62),
          inset 0 1px 0 rgba(255, 243, 220, 0.08);
        backdrop-filter: blur(18px);
        -webkit-backdrop-filter: blur(18px);
        color: #EBF1FA;
        transform: translateY(6px) scale(0.988);
        transition: transform 150ms cubic-bezier(0.22, 1, 0.36, 1);
      }
      .lumyns-menu-backdrop.is-open .lumyns-menu-panel {
        transform: translateY(0) scale(1);
      }
      .lumyns-menu-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding-bottom: 11px;
        margin-bottom: 12px;
        border-bottom: 1px solid rgba(200, 220, 242, 0.12);
      }
      .lumyns-menu-title {
        margin: 0;
        font-family: "Palatino Linotype", "Book Antiqua", Palatino, Georgia, serif;
        font-size: 1.18rem;
        font-weight: 400;
        letter-spacing: 0.05em;
        color: #F6F0E4;
      }
      .lumyns-btn {
        appearance: none;
        border: 1px solid rgba(200, 220, 242, 0.22);
        border-radius: 9px;
        padding: 7px 13px;
        background: rgba(51, 69, 117, 0.32);
        color: #EBF1FA;
        font-family: inherit;
        font-size: 0.8rem;
        font-weight: 500;
        letter-spacing: 0.02em;
        cursor: pointer;
        transition:
          background-color 180ms ease,
          border-color 180ms ease,
          color 180ms ease,
          opacity 180ms ease;
      }
      .lumyns-btn:hover:not(:disabled) {
        background: rgba(51, 69, 117, 0.60);
        border-color: rgba(255, 230, 190, 0.45);
        color: #FFF3DC;
      }
      .lumyns-btn:disabled {
        opacity: 0.5;
        cursor: default;
      }
      .lumyns-btn-primary {
        background: rgba(255, 176, 118, 0.16);
        border-color: rgba(255, 198, 125, 0.40);
        color: #FFE6BE;
      }
      .lumyns-btn-primary:hover:not(:disabled) {
        background: rgba(255, 176, 118, 0.28);
        border-color: rgba(255, 230, 190, 0.68);
        color: #FFF3DC;
      }
      .lumyns-btn.is-active {
        background: rgba(73, 230, 212, 0.16);
        border-color: rgba(73, 230, 212, 0.52);
        color: #DDFDF9;
      }
      .lumyns-menu-section {
        margin-bottom: 12px;
      }
      .lumyns-section-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        margin-bottom: 8px;
      }
      .lumyns-section-label {
        font-size: 0.74rem;
        font-weight: 600;
        letter-spacing: 0.08em;
        text-transform: uppercase;
        color: rgba(200, 220, 242, 0.72);
      }
      .lumyns-time-readout {
        display: inline-flex;
        align-items: baseline;
        gap: 8px;
        font-size: 0.84rem;
        color: #FFE6BE;
      }
      .lumyns-time-phase {
        font-size: 0.78rem;
        color: rgba(200, 220, 242, 0.82);
      }
      .lumyns-row {
        display: flex;
        align-items: center;
        gap: 10px;
      }
      .lumyns-slider {
        -webkit-appearance: none;
        appearance: none;
        width: 100%;
        height: 4px;
        border-radius: 999px;
        background: rgba(200, 220, 242, 0.18);
        outline: none;
        cursor: pointer;
      }
      .lumyns-slider::-webkit-slider-thumb {
        -webkit-appearance: none;
        appearance: none;
        width: 14px;
        height: 14px;
        border-radius: 50%;
        background: #FFE6BE;
        border: 1px solid rgba(8, 13, 31, 0.55);
        box-shadow: 0 2px 8px rgba(8, 13, 31, 0.55);
        cursor: pointer;
        transition: transform 140ms ease, background-color 140ms ease;
      }
      .lumyns-slider::-webkit-slider-thumb:hover {
        transform: scale(1.14);
        background: #FFF3DC;
      }
      .lumyns-slider::-moz-range-thumb {
        width: 14px;
        height: 14px;
        border-radius: 50%;
        background: #FFE6BE;
        border: 1px solid rgba(8, 13, 31, 0.55);
        cursor: pointer;
      }
      .lumyns-seed-current {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        margin-bottom: 8px;
        padding: 7px 10px;
        border-radius: 9px;
        background: rgba(8, 13, 31, 0.45);
        border: 1px solid rgba(200, 220, 242, 0.11);
      }
      .lumyns-seed-badge {
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 0.82rem;
        letter-spacing: 0.05em;
        color: #C8DCF2;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .lumyns-input {
        flex: 1 1 auto;
        min-width: 0;
        padding: 7px 11px;
        border-radius: 9px;
        border: 1px solid rgba(200, 220, 242, 0.2);
        background: rgba(8, 13, 31, 0.56);
        color: #F4F7FF;
        font-family: inherit;
        font-size: 0.82rem;
        outline: none;
        user-select: text;
        transition: border-color 180ms ease;
      }
      .lumyns-input::placeholder {
        color: rgba(200, 220, 242, 0.45);
      }
      .lumyns-input:focus {
        border-color: rgba(73, 230, 212, 0.55);
      }
      .lumyns-segmented {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 8px;
      }
      .lumyns-volumes-grid {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .lumyns-vol-row {
        display: grid;
        grid-template-columns: 108px 1fr 38px;
        align-items: center;
        gap: 10px;
      }
      .lumyns-vol-label {
        font-size: 0.82rem;
        color: rgba(235, 241, 250, 0.90);
      }
      .lumyns-vol-pct {
        font-size: 0.76rem;
        text-align: right;
        color: rgba(200, 220, 242, 0.72);
        font-variant-numeric: tabular-nums;
      }
      .lumyns-menu-footer {
        margin-top: 11px;
        padding-top: 10px;
        border-top: 1px solid rgba(200, 220, 242, 0.11);
        font-size: 0.73rem;
        line-height: 1.5;
        text-align: center;
        color: rgba(200, 220, 242, 0.65);
        letter-spacing: 0.015em;
      }
    `;
    document.head.appendChild(this.styleEl);

    this.rootEl = document.createElement('div');
    this.rootEl.className = 'lumyns-menu-backdrop';
    this.rootEl.setAttribute('role', 'dialog');
    this.rootEl.setAttribute('aria-modal', 'true');
    this.rootEl.setAttribute('aria-label', 'Menu de exploração');
    this.rootEl.setAttribute('aria-hidden', 'true');
    this.rootEl.hidden = true;
    this.rootEl.style.display = 'none';

    this.panelEl = document.createElement('div');
    this.panelEl.className = 'lumyns-menu-panel';
    this.rootEl.appendChild(this.panelEl);

    // Header
    const headerEl = document.createElement('div');
    headerEl.className = 'lumyns-menu-header';

    const titleEl = document.createElement('h2');
    titleEl.className = 'lumyns-menu-title';
    titleEl.textContent = 'Lumyns - Another World';

    this.resumeBtn = document.createElement('button');
    this.resumeBtn.type = 'button';
    this.resumeBtn.className = 'lumyns-btn lumyns-btn-primary';
    this.resumeBtn.textContent = 'Continuar';

    headerEl.appendChild(titleEl);
    headerEl.appendChild(this.resumeBtn);
    this.panelEl.appendChild(headerEl);

    // Section 1: Horário do dia
    const timeSection = document.createElement('div');
    timeSection.className = 'lumyns-menu-section';

    const timeHead = document.createElement('div');
    timeHead.className = 'lumyns-section-head';

    const timeLabel = document.createElement('span');
    timeLabel.className = 'lumyns-section-label';
    timeLabel.textContent = 'Horário do dia';

    const timeReadout = document.createElement('span');
    timeReadout.className = 'lumyns-time-readout';

    this.timeValueEl = document.createElement('span');
    this.timeValueEl.textContent = options.initialTimeFormatted;

    this.timePhaseEl = document.createElement('span');
    this.timePhaseEl.className = 'lumyns-time-phase';
    this.timePhaseEl.textContent = getPtBrPhaseName(options.initialTimeOfDay);

    timeReadout.appendChild(this.timeValueEl);
    timeReadout.appendChild(this.timePhaseEl);
    timeHead.appendChild(timeLabel);
    timeHead.appendChild(timeReadout);

    const timeRow = document.createElement('div');
    timeRow.className = 'lumyns-row';

    this.timeSlider = document.createElement('input');
    this.timeSlider.type = 'range';
    this.timeSlider.className = 'lumyns-slider';
    this.timeSlider.min = '0';
    this.timeSlider.max = '0.999';
    this.timeSlider.step = '0.001';
    this.timeSlider.value = options.initialTimeOfDay.toFixed(3);
    this.timeSlider.setAttribute('aria-label', 'Horário do dia');

    this.pauseTimeBtn = document.createElement('button');
    this.pauseTimeBtn.type = 'button';
    this.pauseTimeBtn.className = 'lumyns-btn';
    this.pauseTimeBtn.style.whiteSpace = 'nowrap';
    this.pauseTimeBtn.textContent = options.initialTimePaused
      ? 'Retomar ciclo'
      : 'Pausar ciclo';

    timeRow.appendChild(this.timeSlider);
    timeRow.appendChild(this.pauseTimeBtn);
    timeSection.appendChild(timeHead);
    timeSection.appendChild(timeRow);
    this.panelEl.appendChild(timeSection);

    // Section 2: Mundo / Seed
    const seedSection = document.createElement('div');
    seedSection.className = 'lumyns-menu-section';

    const seedHead = document.createElement('div');
    seedHead.className = 'lumyns-section-head';
    const seedLabel = document.createElement('span');
    seedLabel.className = 'lumyns-section-label';
    seedLabel.textContent = 'Mundo / Seed';
    seedHead.appendChild(seedLabel);

    const seedCurrentRow = document.createElement('div');
    seedCurrentRow.className = 'lumyns-seed-current';

    this.seedBadgeEl = document.createElement('span');
    this.seedBadgeEl.className = 'lumyns-seed-badge';
    this.seedBadgeEl.textContent = this.currentSeed;

    this.copySeedBtn = document.createElement('button');
    this.copySeedBtn.type = 'button';
    this.copySeedBtn.className = 'lumyns-btn';
    this.copySeedBtn.textContent = 'Copiar';

    seedCurrentRow.appendChild(this.seedBadgeEl);
    seedCurrentRow.appendChild(this.copySeedBtn);

    const seedInputRow = document.createElement('div');
    seedInputRow.className = 'lumyns-row';

    this.seedInput = document.createElement('input');
    this.seedInput.type = 'text';
    this.seedInput.className = 'lumyns-input';
    this.seedInput.placeholder = 'Digite uma seed ou deixe vazio';
    this.seedInput.maxLength = 48;
    this.seedInput.setAttribute('aria-label', 'Nova seed do vale');

    this.generateBtn = document.createElement('button');
    this.generateBtn.type = 'button';
    this.generateBtn.className = 'lumyns-btn lumyns-btn-primary';
    this.generateBtn.style.whiteSpace = 'nowrap';
    this.generateBtn.textContent = 'Gerar Novo Vale';

    seedInputRow.appendChild(this.seedInput);
    seedInputRow.appendChild(this.generateBtn);

    seedSection.appendChild(seedHead);
    seedSection.appendChild(seedCurrentRow);
    seedSection.appendChild(seedInputRow);
    this.panelEl.appendChild(seedSection);

    // Section 3: Qualidade Gráfica
    const qualitySection = document.createElement('div');
    qualitySection.className = 'lumyns-menu-section';

    const qualityHead = document.createElement('div');
    qualityHead.className = 'lumyns-section-head';
    const qualityLabel = document.createElement('span');
    qualityLabel.className = 'lumyns-section-label';
    qualityLabel.textContent = 'Qualidade Gráfica';
    qualityHead.appendChild(qualityLabel);

    const qualitySegmented = document.createElement('div');
    qualitySegmented.className = 'lumyns-segmented';

    this.altoBtn = document.createElement('button');
    this.altoBtn.type = 'button';
    this.altoBtn.className = 'lumyns-btn';
    this.altoBtn.textContent = 'Alto';

    this.ultraBtn = document.createElement('button');
    this.ultraBtn.type = 'button';
    this.ultraBtn.className = 'lumyns-btn';
    this.ultraBtn.textContent = 'Ultra';

    qualitySegmented.appendChild(this.altoBtn);
    qualitySegmented.appendChild(this.ultraBtn);
    qualitySection.appendChild(qualityHead);
    qualitySection.appendChild(qualitySegmented);
    this.panelEl.appendChild(qualitySection);
    this.setQualityPreset(options.initialQuality);

    // Section 3b: Sensibilidade da Camera
    const sensSection = document.createElement('div');
    sensSection.className = 'lumyns-menu-section';

    const sensHead = document.createElement('div');
    sensHead.className = 'lumyns-section-head';

    const sensLabel = document.createElement('span');
    sensLabel.className = 'lumyns-section-label';
    sensLabel.textContent = 'Sensibilidade da Camera';

    this.sensitivityValueEl = document.createElement('span');
    this.sensitivityValueEl.className = 'lumyns-vol-pct';
    this.sensitivityValueEl.textContent = `${this.lastCameraSensitivity.toFixed(2)}x`;

    sensHead.appendChild(sensLabel);
    sensHead.appendChild(this.sensitivityValueEl);

    const sensRow = document.createElement('div');
    sensRow.className = 'lumyns-row';

    this.sensitivitySlider = document.createElement('input');
    this.sensitivitySlider.type = 'range';
    this.sensitivitySlider.className = 'lumyns-slider';
    this.sensitivitySlider.min = MIN_CAMERA_SENSITIVITY.toFixed(2);
    this.sensitivitySlider.max = MAX_CAMERA_SENSITIVITY.toFixed(2);
    this.sensitivitySlider.step = '0.05';
    this.sensitivitySlider.value = this.lastCameraSensitivity.toFixed(2);
    this.sensitivitySlider.dataset.setting = 'camera-sensitivity';
    this.sensitivitySlider.setAttribute('aria-label', 'Sensibilidade da Camera');

    sensRow.appendChild(this.sensitivitySlider);
    sensSection.appendChild(sensHead);
    sensSection.appendChild(sensRow);
    this.panelEl.appendChild(sensSection);

    // Section 4: Volumes
    const volSection = document.createElement('div');
    volSection.className = 'lumyns-menu-section';

    const volHead = document.createElement('div');
    volHead.className = 'lumyns-section-head';
    const volLabel = document.createElement('span');
    volLabel.className = 'lumyns-section-label';
    volLabel.textContent = 'Volumes';
    volHead.appendChild(volLabel);

    const volGrid = document.createElement('div');
    volGrid.className = 'lumyns-volumes-grid';

    const masterRow = this.createVolumeRow('Geral', options.initialVolumes.master);
    this.masterSlider = masterRow.slider;
    this.masterPctEl = masterRow.pctEl;

    const musicRow = this.createVolumeRow('Música Etérea', options.initialVolumes.music);
    this.musicSlider = musicRow.slider;
    this.musicPctEl = musicRow.pctEl;

    const ambienceRow = this.createVolumeRow('Natureza', options.initialVolumes.ambience);
    this.ambienceSlider = ambienceRow.slider;
    this.ambiencePctEl = ambienceRow.pctEl;

    const colossalsRow = this.createVolumeRow('Colossais', options.initialVolumes.colossals);
    this.colossalsSlider = colossalsRow.slider;
    this.colossalsPctEl = colossalsRow.pctEl;

    volGrid.appendChild(masterRow.rowEl);
    volGrid.appendChild(musicRow.rowEl);
    volGrid.appendChild(ambienceRow.rowEl);
    volGrid.appendChild(colossalsRow.rowEl);

    volSection.appendChild(volHead);
    volSection.appendChild(volGrid);
    this.panelEl.appendChild(volSection);

    // Discreet pt-BR controls footer hint
    const footerEl = document.createElement('div');
    footerEl.className = 'lumyns-menu-footer';
    footerEl.textContent =
      'WASD Mover · Mouse/QE Olhar · Shift Acelerar · Espaço Subir (Água) · C/Ctrl Contemplar / Mergulhar · Botão Direito/F Focar · H Ocultar Interface';
    this.panelEl.appendChild(footerEl);

    this.container.appendChild(this.rootEl);
    this.bindEvents();
  }

  public isOpen(): boolean {
    return this.open && !this.disposed;
  }

  public setOpen(nextOpen: boolean, immediate = false): void {
    if (this.disposed) return;

    if (nextOpen) {
      if (this.open && !this.closing) {
        return;
      }
      this.clearCloseTimer();
      this.closing = false;
      this.open = true;
      if (!this.uiHidden) {
        this.rootEl.hidden = false;
        this.rootEl.style.display = 'flex';
        this.rootEl.setAttribute('aria-hidden', 'false');
        if (!immediate) {
          void this.rootEl.offsetWidth;
        }
      }
      this.rootEl.classList.add('is-open');
      return;
    }

    if (!this.open && !this.closing) {
      if (immediate && !this.rootEl.hidden) {
        this.completeClose();
      }
      return;
    }

    if (this.open) {
      this.flushSliderVolumesIfChanged();
      this.flushSensitivityIfChanged();
    }
    this.open = false;

    if (
      typeof document !== 'undefined' &&
      document.activeElement instanceof HTMLElement &&
      this.rootEl.contains(document.activeElement)
    ) {
      document.activeElement.blur();
    }

    this.rootEl.classList.remove('is-open');

    if (immediate || this.uiHidden || this.rootEl.hidden) {
      this.completeClose();
      return;
    }

    if (!this.closing) {
      this.closing = true;
      this.clearCloseTimer();
      this.closeFallbackTimer = window.setTimeout(() => {
        this.closeFallbackTimer = null;
        this.completeClose();
      }, 170);
    }
  }

  public setUiHidden(hidden: boolean): void {
    if (this.disposed) return;
    this.uiHidden = hidden;
    this.rootEl.classList.toggle('is-ui-hidden', hidden);
    if (hidden) {
      this.clearCloseTimer();
      this.closing = false;
      this.rootEl.hidden = true;
      this.rootEl.style.display = 'none';
      this.rootEl.setAttribute('aria-hidden', 'true');
    } else if (this.open) {
      this.rootEl.hidden = false;
      this.rootEl.style.display = 'flex';
      this.rootEl.setAttribute('aria-hidden', 'false');
      this.rootEl.classList.add('is-open');
    }
  }

  public setCurrentSeed(seed: string): void {
    if (this.disposed) return;
    this.currentSeed = seed;
    this.seedBadgeEl.textContent = seed;
  }

  public setGenerating(generating: boolean): void {
    if (this.disposed) return;
    this.generating = generating;
    this.generateBtn.disabled = generating;
    this.seedInput.disabled = generating;
    this.generateBtn.textContent = generating ? 'Gerando...' : 'Gerar Novo Vale';
  }

  public setQualityPreset(quality: QualityPresetName): void {
    if (this.disposed) return;
    const isAlto = quality === 'Alto';
    this.altoBtn.classList.toggle('is-active', isAlto);
    this.altoBtn.setAttribute('aria-pressed', isAlto ? 'true' : 'false');
    this.ultraBtn.classList.toggle('is-active', !isAlto);
    this.ultraBtn.setAttribute('aria-pressed', !isAlto ? 'true' : 'false');
  }

  public updateLiveTime(
    timeOfDay: number,
    formattedTime: string,
    paused: boolean
  ): void {
    if (this.disposed) return;
    this.timeValueEl.textContent = formattedTime;
    this.timePhaseEl.textContent = getPtBrPhaseName(timeOfDay);
    this.pauseTimeBtn.textContent = paused ? 'Retomar ciclo' : 'Pausar ciclo';
    if (!this.scrubbingTime) {
      this.timeSlider.value = Math.max(0, Math.min(0.999, timeOfDay)).toFixed(3);
    }
  }

  public setCameraSensitivity(value: number): void {
    if (this.disposed) return;
    const clamped = clampCameraSensitivity(value);
    this.lastCameraSensitivity = clamped;
    this.sensitivitySlider.value = clamped.toFixed(2);
    this.sensitivityValueEl.textContent = `${clamped.toFixed(2)}x`;
  }

  public setVolumes(volumes: AudioVolumes): void {
    if (this.disposed) return;
    this.lastVolumes = {
      master: Number.isFinite(volumes.master) ? Math.max(0, Math.min(1, volumes.master)) : this.lastVolumes.master,
      music: Number.isFinite(volumes.music) ? Math.max(0, Math.min(1, volumes.music)) : this.lastVolumes.music,
      ambience: Number.isFinite(volumes.ambience) ? Math.max(0, Math.min(1, volumes.ambience)) : this.lastVolumes.ambience,
      colossals: Number.isFinite(volumes.colossals) ? Math.max(0, Math.min(1, volumes.colossals)) : this.lastVolumes.colossals
    };
    this.syncVolumeControl(this.masterSlider, this.masterPctEl, this.lastVolumes.master);
    this.syncVolumeControl(this.musicSlider, this.musicPctEl, this.lastVolumes.music);
    this.syncVolumeControl(this.ambienceSlider, this.ambiencePctEl, this.lastVolumes.ambience);
    this.syncVolumeControl(this.colossalsSlider, this.colossalsPctEl, this.lastVolumes.colossals);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearCloseTimer();
    if (this.copyFeedbackTimer !== null) {
      window.clearTimeout(this.copyFeedbackTimer);
      this.copyFeedbackTimer = null;
    }
    for (const cleanup of this.cleanups) {
      cleanup();
    }
    this.cleanups.length = 0;
    this.rootEl.remove();
    this.styleEl.remove();
  }

  private completeClose(): void {
    this.clearCloseTimer();
    if (this.disposed || this.open) {
      return;
    }
    this.closing = false;
    this.rootEl.hidden = true;
    this.rootEl.style.display = 'none';
    this.rootEl.setAttribute('aria-hidden', 'true');
  }

  private clearCloseTimer(): void {
    if (this.closeFallbackTimer !== null) {
      window.clearTimeout(this.closeFallbackTimer);
      this.closeFallbackTimer = null;
    }
  }

  private createVolumeRow(
    labelText: string,
    initialValue: number
  ): {
    rowEl: HTMLDivElement;
    slider: HTMLInputElement;
    pctEl: HTMLSpanElement;
  } {
    const rowEl = document.createElement('div');
    rowEl.className = 'lumyns-vol-row';

    const labelEl = document.createElement('span');
    labelEl.className = 'lumyns-vol-label';
    labelEl.textContent = labelText;

    const slider = document.createElement('input');
    slider.type = 'range';
    slider.className = 'lumyns-slider';
    slider.min = '0';
    slider.max = '1';
    slider.step = '0.01';
    slider.setAttribute('aria-label', labelText);

    const pctEl = document.createElement('span');
    pctEl.className = 'lumyns-vol-pct';

    this.syncVolumeControl(slider, pctEl, initialValue);

    rowEl.appendChild(labelEl);
    rowEl.appendChild(slider);
    rowEl.appendChild(pctEl);
    return { rowEl, slider, pctEl };
  }

  private syncVolumeControl(
    slider: HTMLInputElement,
    pctEl: HTMLSpanElement,
    value: number
  ): void {
    const clamped = Number.isFinite(value)
      ? Math.max(0, Math.min(1, value))
      : 0;
    slider.value = clamped.toFixed(2);
    pctEl.textContent = `${Math.round(clamped * 100)}%`;
  }

  private addListener<K extends keyof HTMLElementEventMap>(
    el: HTMLElement,
    type: K,
    handler: (ev: HTMLElementEventMap[K]) => void
  ): void {
    el.addEventListener(type, handler);
    this.cleanups.push(() => el.removeEventListener(type, handler));
  }

  private bindEvents(): void {
    this.addListener(this.rootEl, 'transitionend', (event: TransitionEvent) => {
      if (event.target === this.rootEl && event.propertyName === 'opacity' && this.closing) {
        this.completeClose();
      }
    });

    this.addListener(this.rootEl, 'click', (event: MouseEvent) => {
      if (event.target === this.rootEl && this.open && !this.uiHidden) {
        this.options.onResume();
      }
    });

    this.addListener(this.resumeBtn, 'click', () => {
      this.options.onResume();
    });

    this.addListener(this.timeSlider, 'pointerdown', () => {
      this.scrubbingTime = true;
    });
    const endScrub = (): void => {
      this.scrubbingTime = false;
    };
    window.addEventListener('pointerup', endScrub);
    this.cleanups.push(() => window.removeEventListener('pointerup', endScrub));

    const handleTimeChange = (): void => {
      const val = Number(this.timeSlider.value);
      if (Number.isFinite(val)) {
        this.options.onTimeOfDayChange(val);
      }
    };
    this.addListener(this.timeSlider, 'input', handleTimeChange);
    this.addListener(this.timeSlider, 'change', handleTimeChange);

    this.addListener(this.pauseTimeBtn, 'click', () => {
      const paused = this.options.onToggleTimePause();
      this.pauseTimeBtn.textContent = paused ? 'Retomar ciclo' : 'Pausar ciclo';
    });

    this.addListener(this.copySeedBtn, 'click', () => {
      void copyTextWithFallback(this.currentSeed).then((ok) => {
        if (this.disposed || !ok) return;
        this.copySeedBtn.textContent = 'Copiado';
        if (this.copyFeedbackTimer !== null) {
          window.clearTimeout(this.copyFeedbackTimer);
        }
        this.copyFeedbackTimer = window.setTimeout(() => {
          this.copyFeedbackTimer = null;
          if (!this.disposed) {
            this.copySeedBtn.textContent = 'Copiar';
          }
        }, 1800);
      });
    });

    const triggerGenerate = (): void => {
      if (this.generating || this.disposed) return;
      const raw = this.seedInput.value.trim();
      const targetSeed = raw.length > 0 ? raw : generateFallbackSeed(this.currentSeed);
      this.setGenerating(true);
      void this.options
        .onGenerateValley(targetSeed)
        .then((ok) => {
          if (!this.disposed && ok) {
            this.seedInput.value = '';
            this.setOpen(false);
          }
        })
        .finally(() => {
          if (!this.disposed) {
            this.setGenerating(false);
          }
        });
    };

    this.addListener(this.generateBtn, 'click', triggerGenerate);
    this.addListener(this.seedInput, 'keydown', (event: KeyboardEvent) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        triggerGenerate();
      }
    });

    this.addListener(this.altoBtn, 'click', () => {
      this.setQualityPreset('Alto');
      savePersistedQuality('Alto');
      this.options.onQualityChange('Alto');
    });
    this.addListener(this.ultraBtn, 'click', () => {
      this.setQualityPreset('Ultra');
      savePersistedQuality('Ultra');
      this.options.onQualityChange('Ultra');
    });

    const applySensitivityValue = (): void => {
      const val = Number(this.sensitivitySlider.value);
      if (!Number.isFinite(val)) return;
      const clamped = clampCameraSensitivity(val);
      this.lastCameraSensitivity = clamped;
      this.sensitivityValueEl.textContent = `${clamped.toFixed(2)}x`;
      savePersistedCameraSensitivity(clamped);
      this.options.onCameraSensitivityChange(clamped);
    };
    this.addListener(this.sensitivitySlider, 'input', applySensitivityValue);
    this.addListener(this.sensitivitySlider, 'change', applySensitivityValue);

    const bindVolumeSlider = (
      slider: HTMLInputElement,
      pctEl: HTMLSpanElement,
      key: keyof AudioVolumes
    ): void => {
      const applySliderValue = (): void => {
        const val = Number(slider.value);
        if (!Number.isFinite(val)) return;
        const clamped = Math.max(0, Math.min(1, val));
        this.lastVolumes[key] = clamped;
        pctEl.textContent = `${Math.round(clamped * 100)}%`;
        savePersistedVolumes(this.lastVolumes);
        this.options.onVolumesChange({ [key]: clamped });
      };
      this.addListener(slider, 'input', applySliderValue);
      this.addListener(slider, 'change', applySliderValue);
    };

    bindVolumeSlider(this.masterSlider, this.masterPctEl, 'master');
    bindVolumeSlider(this.musicSlider, this.musicPctEl, 'music');
    bindVolumeSlider(this.ambienceSlider, this.ambiencePctEl, 'ambience');
    bindVolumeSlider(this.colossalsSlider, this.colossalsPctEl, 'colossals');
  }

  private flushSliderVolumesIfChanged(): void {
    const entries: Array<[keyof AudioVolumes, HTMLInputElement, HTMLSpanElement]> = [
      ['master', this.masterSlider, this.masterPctEl],
      ['music', this.musicSlider, this.musicPctEl],
      ['ambience', this.ambienceSlider, this.ambiencePctEl],
      ['colossals', this.colossalsSlider, this.colossalsPctEl]
    ];
    const diff: Partial<AudioVolumes> = {};
    let hasDiff = false;
    for (const [key, slider, pctEl] of entries) {
      const val = Number(slider.value);
      if (!Number.isFinite(val)) continue;
      const clamped = Math.max(0, Math.min(1, val));
      if (Math.abs(clamped - this.lastVolumes[key]) > 0.002) {
        this.lastVolumes[key] = clamped;
        pctEl.textContent = `${Math.round(clamped * 100)}%`;
        diff[key] = clamped;
        hasDiff = true;
      }
    }
    if (hasDiff) {
      savePersistedVolumes(this.lastVolumes);
      this.options.onVolumesChange(diff);
    }
  }

  private flushSensitivityIfChanged(): void {
    const val = Number(this.sensitivitySlider.value);
    if (!Number.isFinite(val)) return;
    const clamped = clampCameraSensitivity(val);
    if (Math.abs(clamped - this.lastCameraSensitivity) > 0.002) {
      this.lastCameraSensitivity = clamped;
      this.sensitivityValueEl.textContent = `${clamped.toFixed(2)}x`;
      savePersistedCameraSensitivity(clamped);
      this.options.onCameraSensitivityChange(clamped);
    }
  }
}
