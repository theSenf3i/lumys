export class LoadingIndicator {
  private readonly container: HTMLElement;
  private readonly rootEl: HTMLDivElement;
  private readonly seedEl: HTMLDivElement;
  private readonly stageEl: HTMLDivElement;
  private readonly barFillEl: HTMLDivElement;
  private readonly styleEl: HTMLStyleElement;

  private hideTimerId: number | null = null;
  private disposed = false;

  constructor(container?: HTMLElement | null) {
    this.container =
      container ?? document.getElementById('app') ?? document.body;

    this.styleEl = document.createElement('style');
    this.styleEl.textContent = `
      .lumyns-loading-overlay {
        position: absolute;
        left: 50%;
        top: 24px;
        bottom: auto;
        transform: translateX(-50%) translateY(-6px);
        z-index: 40;
        min-width: 280px;
        max-width: min(380px, calc(100vw - 32px));
        padding: 12px 18px 14px;
        border-radius: 14px;
        background: rgba(8, 13, 31, 0.72);
        border: 1px solid rgba(200, 220, 242, 0.16);
        box-shadow: 0 12px 36px rgba(8, 13, 31, 0.48);
        backdrop-filter: blur(12px);
        -webkit-backdrop-filter: blur(12px);
        color: #C8DCF2;
        pointer-events: none;
        opacity: 0;
        transition: opacity 320ms ease, transform 320ms ease;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
      }
      .lumyns-loading-overlay.is-visible {
        opacity: 1;
        transform: translateX(-50%) translateY(0);
      }
      .lumyns-loading-overlay.is-ui-hidden {
        opacity: 0 !important;
        pointer-events: none !important;
      }
      .lumyns-loading-overlay.is-error {
        border-color: rgba(255, 176, 118, 0.42);
      }
      .lumyns-loading-header {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 12px;
        margin-bottom: 10px;
      }
      .lumyns-loading-stage {
        font-size: 13px;
        font-weight: 500;
        letter-spacing: 0.02em;
        color: #C8DCF2;
      }
      .lumyns-loading-seed {
        font-size: 11px;
        font-weight: 500;
        letter-spacing: 0.06em;
        color: rgba(200, 220, 242, 0.68);
        text-transform: uppercase;
        white-space: nowrap;
      }
      .lumyns-loading-track {
        width: 100%;
        height: 3px;
        border-radius: 999px;
        overflow: hidden;
        background: rgba(200, 220, 242, 0.14);
      }
      .lumyns-loading-fill {
        width: 0%;
        height: 100%;
        border-radius: 999px;
        background: linear-gradient(90deg, #FFB076 0%, #49E6D4 100%);
        transition: width 160ms ease-out;
      }
      .lumyns-loading-overlay.is-error .lumyns-loading-fill {
        background: #FFB076;
      }
    `;
    document.head.appendChild(this.styleEl);

    this.rootEl = document.createElement('div');
    this.rootEl.className = 'lumyns-loading-overlay';
    this.rootEl.setAttribute('role', 'status');
    this.rootEl.setAttribute('aria-live', 'polite');

    const headerEl = document.createElement('div');
    headerEl.className = 'lumyns-loading-header';

    this.stageEl = document.createElement('div');
    this.stageEl.className = 'lumyns-loading-stage';
    this.stageEl.textContent = 'Preparando o vale...';

    this.seedEl = document.createElement('div');
    this.seedEl.className = 'lumyns-loading-seed';

    headerEl.appendChild(this.stageEl);
    headerEl.appendChild(this.seedEl);

    const trackEl = document.createElement('div');
    trackEl.className = 'lumyns-loading-track';

    this.barFillEl = document.createElement('div');
    this.barFillEl.className = 'lumyns-loading-fill';
    trackEl.appendChild(this.barFillEl);

    this.rootEl.appendChild(headerEl);
    this.rootEl.appendChild(trackEl);
    this.container.appendChild(this.rootEl);
  }

  public show(seed?: string): void {
    if (this.disposed) return;
    this.clearHideTimer();
    this.rootEl.classList.remove('is-error');
    this.stageEl.textContent = 'Preparando o vale...';
    this.seedEl.textContent = seed && seed.trim().length > 0 ? seed : '';
    this.barFillEl.style.width = '4%';
    this.rootEl.classList.add('is-visible');
  }

  public setProgress(progress: number, stage: string): void {
    if (this.disposed) return;
    const clamped = Number.isFinite(progress)
      ? Math.max(0, Math.min(1, progress))
      : 0;
    this.barFillEl.style.width = `${Math.round(clamped * 100)}%`;
    if (stage.trim().length > 0) {
      this.stageEl.textContent = stage;
    }
  }

  public hide(delayMs = 260): void {
    if (this.disposed) return;
    this.clearHideTimer();
    if (delayMs <= 0) {
      this.rootEl.classList.remove('is-visible');
      return;
    }
    this.hideTimerId = window.setTimeout(() => {
      this.hideTimerId = null;
      if (!this.disposed) {
        this.rootEl.classList.remove('is-visible');
      }
    }, delayMs);
  }

  public setError(message = 'Não foi possível gerar o vale.'): void {
    if (this.disposed) return;
    this.clearHideTimer();
    this.rootEl.classList.add('is-visible', 'is-error');
    this.stageEl.textContent = message;
    this.barFillEl.style.width = '100%';
  }

  public setUiHidden(hidden: boolean): void {
    if (this.disposed) return;
    this.rootEl.classList.toggle('is-ui-hidden', hidden);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearHideTimer();
    this.rootEl.remove();
    this.styleEl.remove();
  }

  private clearHideTimer(): void {
    if (this.hideTimerId !== null) {
      window.clearTimeout(this.hideTimerId);
      this.hideTimerId = null;
    }
  }
}
