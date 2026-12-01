export class FocusHint {
  private readonly container: HTMLElement;
  private readonly styleEl: HTMLStyleElement;
  private readonly rootEl: HTMLDivElement;

  private visible = false;
  private uiHidden = false;
  private disposed = false;

  constructor(container?: HTMLElement | null) {
    this.container =
      container ?? document.getElementById('app') ?? document.body;

    this.styleEl = document.createElement('style');
    this.styleEl.textContent = `
      .lumyns-focus-hint {
        position: absolute;
        left: 50%;
        bottom: 40px;
        transform: translateX(-50%) translateY(6px);
        z-index: 20;
        padding: 8px 18px;
        border-radius: 999px;
        background: rgba(8, 13, 31, 0.46);
        border: 1px solid rgba(200, 220, 242, 0.18);
        backdrop-filter: blur(10px);
        -webkit-backdrop-filter: blur(10px);
        box-shadow: 0 8px 24px rgba(8, 13, 31, 0.34);
        color: rgba(244, 247, 255, 0.88);
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
        font-size: 0.81rem;
        font-weight: 400;
        letter-spacing: 0.04em;
        white-space: nowrap;
        pointer-events: none;
        opacity: 0;
        transition: opacity 280ms ease, transform 280ms ease;
      }
      .lumyns-focus-hint.is-visible {
        opacity: 1;
        transform: translateX(-50%) translateY(0);
      }
    `;
    document.head.appendChild(this.styleEl);

    this.rootEl = document.createElement('div');
    this.rootEl.className = 'lumyns-focus-hint';
    this.rootEl.setAttribute('aria-live', 'polite');
    this.rootEl.textContent = 'Segure Botão Direito ou F para focar';
    this.container.appendChild(this.rootEl);
  }

  public setVisible(shouldShow: boolean): void {
    if (this.disposed) return;
    const next = shouldShow && !this.uiHidden;
    if (this.visible === next) return;
    this.visible = next;
    this.rootEl.classList.toggle('is-visible', next);
  }

  public setUiHidden(hidden: boolean): void {
    if (this.disposed) return;
    this.uiHidden = hidden;
    if (hidden && this.visible) {
      this.visible = false;
      this.rootEl.classList.remove('is-visible');
    }
  }

  public isVisible(): boolean {
    return this.visible && !this.disposed;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.rootEl.remove();
    this.styleEl.remove();
  }
}
