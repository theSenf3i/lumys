export interface TitleOverlayOptions {
  container?: HTMLElement | null;
  initialReady?: boolean;
  onEnter: () => void;
}

export class TitleOverlay {
  private readonly container: HTMLElement;
  private readonly onEnter: () => void;
  private readonly styleEl: HTMLStyleElement;
  private readonly rootEl: HTMLDivElement;
  private readonly statusEl: HTMLDivElement;
  private readonly enterButton: HTMLButtonElement;

  private visible = true;
  private dismissing = false;
  private entered = false;
  private ready: boolean;
  private hideFallbackTimer: number | null = null;
  private disposed = false;

  private readonly onEnterClickBound: () => void;
  private readonly onTransitionEndBound: (event: TransitionEvent) => void;

  constructor(options: TitleOverlayOptions) {
    this.container =
      options.container ?? document.getElementById('app') ?? document.body;
    this.onEnter = options.onEnter;
    this.ready = options.initialReady ?? false;

    this.styleEl = document.createElement('style');
    this.styleEl.textContent = `
      .lumyns-title-overlay {
        position: absolute;
        inset: 0;
        z-index: 30;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 32px;
        background: radial-gradient(
          circle at 50% 48%,
          rgba(8, 13, 31, 0.10) 0%,
          rgba(8, 13, 31, 0.36) 58%,
          rgba(8, 13, 31, 0.58) 100%
        );
        opacity: 1;
        pointer-events: auto;
        transition: opacity 150ms ease-out;
      }
      .lumyns-title-overlay.is-hidden {
        opacity: 0;
        pointer-events: none;
      }
      .lumyns-title-overlay[hidden] {
        display: none !important;
      }
      .lumyns-title-stack {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 30px;
        text-align: center;
        transform: translateY(-10px);
        transition: transform 150ms ease-out;
      }
      .lumyns-title-overlay.is-hidden .lumyns-title-stack {
        transform: translateY(-16px);
      }
      .lumyns-title-heading {
        margin: 0;
        font-family: "Palatino Linotype", "Book Antiqua", Palatino, Georgia, serif;
        font-size: clamp(2.1rem, 4.8vw, 3.85rem);
        font-weight: 400;
        letter-spacing: 0.09em;
        line-height: 1.15;
        color: #F6F0E4;
        text-shadow:
          0 2px 24px rgba(8, 13, 31, 0.65),
          0 1px 6px rgba(43, 45, 84, 0.45);
      }
      .lumyns-title-action {
        position: relative;
        display: flex;
        align-items: center;
        justify-content: center;
        min-height: 48px;
        min-width: 220px;
      }
      .lumyns-title-status {
        position: absolute;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
        font-size: 0.86rem;
        font-weight: 400;
        letter-spacing: 0.12em;
        color: rgba(200, 220, 242, 0.82);
        text-shadow: 0 2px 14px rgba(8, 13, 31, 0.68);
        pointer-events: none;
        opacity: 1;
        transition: opacity 150ms ease-out;
      }
      .lumyns-title-status.is-hidden {
        opacity: 0;
      }
      .lumyns-title-enter {
        appearance: none;
        border: 1px solid rgba(255, 230, 190, 0.34);
        border-radius: 999px;
        padding: 12px 42px;
        background: rgba(18, 27, 54, 0.42);
        backdrop-filter: blur(12px);
        -webkit-backdrop-filter: blur(12px);
        color: #F6F0E4;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
        font-size: 0.94rem;
        font-weight: 500;
        letter-spacing: 0.16em;
        text-transform: uppercase;
        cursor: pointer;
        box-shadow:
          0 10px 32px rgba(8, 13, 31, 0.42),
          inset 0 1px 0 rgba(255, 243, 220, 0.14);
        opacity: 1;
        transition:
          opacity 150ms ease-out,
          background-color 150ms ease,
          border-color 150ms ease,
          box-shadow 150ms ease,
          transform 150ms ease,
          color 150ms ease;
      }
      .lumyns-title-enter.is-loading,
      .lumyns-title-enter:disabled {
        opacity: 0;
        pointer-events: none;
        cursor: default;
        transform: translateY(4px);
      }
      .lumyns-title-enter:hover:not(:disabled) {
        background: rgba(51, 69, 117, 0.56);
        border-color: rgba(255, 230, 190, 0.68);
        color: #FFF3DC;
        box-shadow:
          0 14px 38px rgba(8, 13, 31, 0.55),
          0 0 22px rgba(255, 198, 125, 0.18),
          inset 0 1px 0 rgba(255, 243, 220, 0.25);
        transform: translateY(-1px);
      }
      .lumyns-title-enter:active:not(:disabled) {
        transform: translateY(0);
      }
      .lumyns-title-enter:focus-visible {
        outline: 2px solid rgba(200, 220, 242, 0.72);
        outline-offset: 3px;
      }
    `;
    document.head.appendChild(this.styleEl);

    this.rootEl = document.createElement('div');
    this.rootEl.className = 'lumyns-title-overlay';
    this.rootEl.setAttribute('role', 'dialog');
    this.rootEl.setAttribute('aria-label', 'Lumyns - Another World');
    this.rootEl.setAttribute('aria-hidden', 'false');
    this.rootEl.hidden = false;

    const stackEl = document.createElement('div');
    stackEl.className = 'lumyns-title-stack';

    const titleEl = document.createElement('h1');
    titleEl.className = 'lumyns-title-heading';
    titleEl.textContent = 'Lumyns - Another World';

    const actionEl = document.createElement('div');
    actionEl.className = 'lumyns-title-action';

    this.statusEl = document.createElement('div');
    this.statusEl.className = 'lumyns-title-status';
    this.statusEl.setAttribute('role', 'status');
    this.statusEl.setAttribute('aria-live', 'polite');
    this.statusEl.textContent = 'Preparando vale...';

    this.enterButton = document.createElement('button');
    this.enterButton.type = 'button';
    this.enterButton.className = 'lumyns-title-enter';
    this.enterButton.textContent = 'Entrar';

    actionEl.appendChild(this.statusEl);
    actionEl.appendChild(this.enterButton);
    stackEl.appendChild(titleEl);
    stackEl.appendChild(actionEl);
    this.rootEl.appendChild(stackEl);
    this.container.appendChild(this.rootEl);

    this.syncReadyDom();

    this.onEnterClickBound = () => this.handleEnterClick();
    this.onTransitionEndBound = (event: TransitionEvent) => {
      if (event.target === this.rootEl && event.propertyName === 'opacity' && this.dismissing) {
        this.completeHide();
      }
    };
    this.enterButton.addEventListener('click', this.onEnterClickBound);
    this.rootEl.addEventListener('transitionend', this.onTransitionEndBound);
  }

  public isVisible(): boolean {
    return this.visible && !this.disposed;
  }

  public isReady(): boolean {
    return this.ready && !this.disposed;
  }

  public setReady(ready: boolean): void {
    if (this.disposed || this.ready === ready) {
      return;
    }
    this.ready = ready;
    this.syncReadyDom();
  }

  public dismiss(force = false): void {
    if (this.disposed || (!this.visible && !this.dismissing)) {
      return;
    }
    if (!force && !this.ready) {
      return;
    }

    this.rootEl.classList.add('is-hidden');
    this.enterButton.disabled = true;
    this.enterButton.blur();
    this.enterButton.tabIndex = -1;

    if (!this.entered) {
      this.entered = true;
      this.onEnter();
    }

    if (force) {
      this.completeHide();
      return;
    }

    if (this.dismissing) {
      return;
    }

    this.dismissing = true;
    this.clearHideTimer();
    this.hideFallbackTimer = window.setTimeout(() => {
      this.hideFallbackTimer = null;
      this.completeHide();
    }, 170);
  }

  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.clearHideTimer();
    this.enterButton.removeEventListener('click', this.onEnterClickBound);
    this.rootEl.removeEventListener('transitionend', this.onTransitionEndBound);
    this.rootEl.remove();
    this.styleEl.remove();
  }

  private completeHide(): void {
    this.clearHideTimer();
    if (this.disposed) {
      return;
    }
    this.dismissing = false;
    this.visible = false;
    this.rootEl.hidden = true;
    this.rootEl.style.display = 'none';
    this.rootEl.setAttribute('aria-hidden', 'true');
  }

  private clearHideTimer(): void {
    if (this.hideFallbackTimer !== null) {
      window.clearTimeout(this.hideFallbackTimer);
      this.hideFallbackTimer = null;
    }
  }

  private syncReadyDom(): void {
    if (this.dismissing || !this.visible) {
      return;
    }
    this.enterButton.disabled = !this.ready;
    this.enterButton.classList.toggle('is-loading', !this.ready);
    if (this.ready) {
      this.enterButton.removeAttribute('aria-busy');
    } else {
      this.enterButton.setAttribute('aria-busy', 'true');
    }
    this.statusEl.classList.toggle('is-hidden', this.ready);
  }

  private handleEnterClick(): void {
    if (!this.ready || this.dismissing || !this.visible) {
      return;
    }
    this.dismiss();
  }
}
