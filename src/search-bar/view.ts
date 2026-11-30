export interface SearchBarState {
  current: number;
  total: number;
  incomplete: boolean;
  message?: string | undefined;
}

export interface SearchBarHandlers {
  onQueryChange(query: string): void;
  onNext(): void;
  onPrevious(): void;
  onCaseSensitiveChange(enabled: boolean): void;
  onRegexChange(enabled: boolean): void;
  onIncludeHiddenChange(enabled: boolean): void;
  onRestore(): void;
  onClose(): void;
}

const OWNED_ATTRIBUTE = "data-unclip-find-owned";

function createButton(owner: Document, label: string, title: string): HTMLButtonElement {
  const button = owner.createElement("button");
  button.type = "button";
  button.className = "icon-button";
  button.setAttribute("aria-label", title);
  button.title = title;
  button.textContent = label;
  return button;
}

export class SearchBarView {
  readonly host: HTMLDivElement;

  private readonly input: HTMLInputElement;
  private readonly count: HTMLOutputElement;
  private readonly status: HTMLDivElement;
  private readonly caseButton: HTMLButtonElement;
  private readonly hiddenButton: HTMLButtonElement;
  private readonly abortController = new AbortController();

  constructor(private readonly handlers: SearchBarHandlers) {
    this.host = document.createElement("div");
    this.host.id = "unclip-find-root";
    this.host.setAttribute(OWNED_ATTRIBUTE, "true");
    this.host.style.setProperty("all", "initial", "important");
    this.host.style.setProperty("position", "fixed", "important");
    this.host.style.setProperty("inset", "0", "important");
    this.host.style.setProperty("z-index", "2147483647", "important");
    this.host.style.setProperty("pointer-events", "none", "important");

    const shadow = this.host.attachShadow({ mode: "open" });
    const frame = document.createElement("iframe");
    frame.title = "UnclipFind";
    frame.className = navigator.userAgent.includes("Firefox")
      ? "toolbar firefox"
      : "toolbar chrome";
    this.status = document.createElement("div");
    this.status.className = "status";
    this.status.setAttribute("role", "status");
    this.status.setAttribute("aria-live", "polite");
    shadow.append(this.createHostStyles(), frame, this.status);
    (document.documentElement ?? document.body).append(this.host);

    // The initial blank document shares the page's origin for DOM access, but
    // events inside it never bubble or capture through the embedding page.
    const frameDocument = frame.contentDocument;
    if (!frameDocument) {
      this.host.remove();
      throw new Error("UnclipFind could not open its search frame");
    }
    frameDocument.head.append(this.createControlsStyles(frameDocument));

    const wrapper = frameDocument.createElement("section");
    wrapper.className = "search-bar";
    wrapper.setAttribute("role", "search");
    wrapper.setAttribute("aria-label", "UnclipFind");

    const brand = frameDocument.createElement("span");
    brand.className = "brand";
    brand.textContent = "UnclipFind";

    this.input = frameDocument.createElement("input");
    this.input.type = "search";
    this.input.autocomplete = "off";
    this.input.spellcheck = false;
    const literalPlaceholder = "Find hidden or clipped text";
    this.input.placeholder = literalPlaceholder;
    this.input.setAttribute("aria-label", "Search this page");

    this.count = frameDocument.createElement("output");
    this.count.className = "count";
    this.count.setAttribute("aria-live", "polite");
    this.count.textContent = "0/0";

    const previousButton = createButton(frameDocument, "↑", "Previous match (Shift+Enter)");
    const nextButton = createButton(frameDocument, "↓", "Next match (Enter)");
    this.caseButton = createButton(frameDocument, "Aa", "Match case");
    this.caseButton.classList.add("toggle-button");
    this.caseButton.setAttribute("aria-pressed", "false");
    const regexButton = createButton(frameDocument, ".*", "Use regular expression");
    regexButton.setAttribute("aria-pressed", "false");
    this.hiddenButton = createButton(frameDocument, "◐", "Include hidden content");
    this.hiddenButton.classList.add("toggle-button");
    this.hiddenButton.setAttribute("aria-pressed", "false");

    const restoreButton = createButton(frameDocument, "↺", "Restore page");
    const closeButton = createButton(frameDocument, "×", "Close UnclipFind (Escape)");
    closeButton.classList.add("close-button");

    wrapper.append(
      brand,
      this.input,
      this.count,
      previousButton,
      nextButton,
      this.caseButton,
      regexButton,
      this.hiddenButton,
      restoreButton,
      closeButton,
    );

    frameDocument.body.append(wrapper);

    const signal = this.abortController.signal;
    const focusOnFind = (event: KeyboardEvent): void => {
      if (
        event.key.toLowerCase() !== "f" ||
        event.ctrlKey === event.metaKey ||
        event.altKey ||
        event.shiftKey ||
        event.isComposing ||
        !event.cancelable
      ) {
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      this.focus();
    };
    // The page and toolbar receive keyboard events in separate documents.
    window.addEventListener("keydown", focusOnFind, { capture: true, signal });
    frameDocument.addEventListener("keydown", focusOnFind, { capture: true, signal });
    this.input.addEventListener("input", () => this.handlers.onQueryChange(this.input.value), {
      signal,
    });
    this.input.addEventListener(
      "keydown",
      (event) => {
        if (event.key === "Enter" && !event.isComposing) {
          event.preventDefault();
          if (event.shiftKey) this.handlers.onPrevious();
          else this.handlers.onNext();
        }
      },
      { signal },
    );
    frameDocument.addEventListener(
      "keydown",
      (event) => {
        if (event.key === "Escape" && !event.isComposing) {
          event.preventDefault();
          this.handlers.onClose();
        }
      },
      { signal },
    );
    previousButton.addEventListener("click", () => this.handlers.onPrevious(), { signal });
    nextButton.addEventListener("click", () => this.handlers.onNext(), { signal });
    this.caseButton.addEventListener(
      "click",
      () => {
        const enabled = this.togglePressed(this.caseButton);
        this.handlers.onCaseSensitiveChange(enabled);
      },
      { signal },
    );
    regexButton.addEventListener(
      "click",
      () => {
        const enabled = this.togglePressed(regexButton);
        this.input.placeholder = enabled ? "Pattern, e.g. PKG-\\d+" : literalPlaceholder;
        this.handlers.onRegexChange(enabled);
      },
      { signal },
    );
    this.hiddenButton.addEventListener(
      "click",
      () => {
        const enabled = this.togglePressed(this.hiddenButton);
        this.handlers.onIncludeHiddenChange(enabled);
      },
      { signal },
    );
    restoreButton.addEventListener("click", () => this.handlers.onRestore(), { signal });
    closeButton.addEventListener("click", () => this.handlers.onClose(), { signal });
  }

  focus(): void {
    this.input.focus({ preventScroll: true });
    this.input.select();
  }

  setState(state: SearchBarState): void {
    const count = state.total === 0 ? "0/0" : `${state.current + 1}/${state.total}`;
    this.count.textContent = state.incomplete ? `${count}+` : count;
    this.count.title = state.incomplete
      ? "Result limit reached; additional matches may exist"
      : `${state.total} matches`;
    this.status.textContent = state.message ?? "";
    this.status.classList.toggle("status--visible", Boolean(state.message));
  }

  getQuery(): string {
    return this.input.value;
  }

  destroy(): void {
    this.abortController.abort();
    this.host.remove();
  }

  private togglePressed(button: HTMLButtonElement): boolean {
    const enabled = button.getAttribute("aria-pressed") !== "true";
    button.setAttribute("aria-pressed", String(enabled));
    return enabled;
  }

  private createHostStyles(): HTMLStyleElement {
    const style = document.createElement("style");
    style.textContent = `
      .toolbar {
        position: fixed;
        right: 14px;
        width: min(680px, calc(100vw - 28px));
        height: 44px;
        pointer-events: auto;
        border: 0;
        border-radius: 9px;
        box-shadow: 0 5px 18px rgba(0, 0, 0, .22);
        color-scheme: light dark;
      }
      .chrome { top: 12px; }
      .firefox { bottom: 12px; }
      .status {
        position: fixed;
        right: 18px;
        max-width: min(440px, calc(100vw - 36px));
        padding: 5px 9px;
        pointer-events: none;
        color: #fff;
        background: rgba(31, 35, 41, .92);
        border-radius: 5px;
        opacity: 0;
        transform: translateY(-4px);
        transition: opacity .12s ease, transform .12s ease;
        font: 12px/1.35 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      }
      .chrome + .status { top: 62px; }
      .firefox + .status { bottom: 62px; }
      .status--visible { opacity: 1; transform: translateY(0); }
      @media (max-width: 600px) {
        .toolbar { right: 6px; width: calc(100vw - 12px); }
      }
    `;
    return style;
  }

  private createControlsStyles(owner: Document): HTMLStyleElement {
    const style = owner.createElement("style");
    style.textContent = `
      html, body { margin: 0; overflow: hidden; background: transparent; color-scheme: light dark; }
      * { box-sizing: border-box; }
      .search-bar {
        display: flex;
        align-items: center;
        gap: 4px;
        min-height: 44px;
        padding: 6px;
        color: #202124;
        background: #fff;
        border: 1px solid #d9dce1;
        border-radius: 9px;
        font: 13px/1.25 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      }
      .brand {
        flex: 0 0 auto;
        padding: 0 5px;
        color: #335fba;
        font-weight: 650;
        white-space: nowrap;
      }
      input {
        min-width: 0;
        flex: 1 1 260px;
        height: 30px;
        margin: 0;
        padding: 4px 8px;
        color: #171717;
        background: #fff;
        border: 1px solid #b8bdc7;
        border-radius: 5px;
        outline: none;
        font: inherit;
      }
      input:focus { border-color: #356ac3; box-shadow: 0 0 0 2px rgba(53, 106, 195, .2); }
      .count {
        min-width: 48px;
        color: #59616d;
        text-align: center;
        font-variant-numeric: tabular-nums;
      }
      button {
        height: 30px;
        min-width: 30px;
        margin: 0;
        padding: 3px 7px;
        color: #202124;
        background: transparent;
        border: 1px solid transparent;
        border-radius: 5px;
        cursor: pointer;
        font: 600 14px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      }
      button:hover { background: #eef1f6; }
      button:focus-visible { outline: 2px solid #356ac3; outline-offset: 1px; }
      button[aria-pressed="true"] { color: #174ea6; background: #dbe8ff; border-color: #a9c7fa; }
      .close-button { font-size: 20px; font-weight: 400; }
      @media (max-width: 570px) {
        .brand { display: none; }
      }
      @media (max-width: 400px) {
        .search-bar { gap: 2px; padding-inline: 4px; }
        .count { min-width: 32px; }
        button { min-width: 24px; padding-inline: 3px; }
      }
      @media (prefers-color-scheme: dark) {
        .search-bar { color: #e8eaed; background: #292a2d; border-color: #4b4d51; }
        .brand { color: #8ab4f8; }
        input { color: #e8eaed; background: #202124; border-color: #666a70; }
        .count { color: #bdc1c6; }
        button { color: #e8eaed; }
        button:hover { background: #3c4043; }
        button[aria-pressed="true"] { color: #aecbfa; background: #3d577c; border-color: #5d7eaa; }
      }
    `;
    return style;
  }
}

export { OWNED_ATTRIBUTE };
