const ALL_NAME = "unclip-find-all";
const CURRENT_NAME = "unclip-find-current";
const OWNED_ATTRIBUTE = "data-unclip-find-owned";
const HIGHLIGHT_STYLES = `
  ::highlight(${ALL_NAME}) { background-color: rgba(255, 226, 86, .58); color: inherit; }
  ::highlight(${CURRENT_NAME}) { background-color: #ffcf33; color: #171717; }
`;

interface HighlightRegistry {
  set(name: string, highlight: unknown): void;
  delete(name: string): boolean;
}

interface HighlightConstructor {
  new (...ranges: Range[]): unknown;
}

function highlightApi(): { registry: HighlightRegistry; Highlight: HighlightConstructor } | null {
  const css = CSS as typeof CSS & { highlights?: HighlightRegistry };
  const ctor = (globalThis as typeof globalThis & { Highlight?: HighlightConstructor }).Highlight;
  return css.highlights && ctor ? { registry: css.highlights, Highlight: ctor } : null;
}

function validRange(range: Range): boolean {
  const root = range.startContainer.getRootNode();
  return range.startContainer.isConnected && root === range.endContainer.getRootNode();
}

export class MatchHighlighter {
  private readonly style: HTMLStyleElement;
  private readonly fallbackHost: HTMLDivElement;
  private readonly fallbackRoot: ShadowRoot;
  private readonly shadowStyles = new Map<ShadowRoot, HTMLStyleElement>();
  private allRanges: Range[] = [];
  private currentRange: Range | null = null;
  private readonly refreshBound = () => this.renderFallback();

  constructor() {
    this.style = document.createElement("style");
    this.style.setAttribute(OWNED_ATTRIBUTE, "true");
    this.style.textContent = HIGHLIGHT_STYLES;

    this.fallbackHost = document.createElement("div");
    this.fallbackHost.setAttribute(OWNED_ATTRIBUTE, "true");
    this.fallbackHost.style.setProperty("all", "initial", "important");
    this.fallbackHost.style.setProperty("position", "fixed", "important");
    this.fallbackHost.style.setProperty("inset", "0", "important");
    this.fallbackHost.style.setProperty("pointer-events", "none", "important");
    this.fallbackHost.style.setProperty("z-index", "2147483645", "important");
    this.fallbackRoot = this.fallbackHost.attachShadow({ mode: "closed" });
    (document.documentElement ?? document.body).append(this.fallbackHost);
  }

  setAll(ranges: Range[]): void {
    this.allRanges = ranges.filter(validRange).map((range) => range.cloneRange());
    this.apply();
  }

  setCurrent(range: Range | null): void {
    this.currentRange = range && validRange(range) ? range.cloneRange() : null;
    this.apply();
  }

  clearCurrent(): void {
    this.currentRange = null;
    const api = highlightApi();
    api?.registry.delete(CURRENT_NAME);
    if (api) this.syncHighlightStyles();
    else this.renderFallback();
  }

  clear(): void {
    this.allRanges = [];
    this.currentRange = null;
    const api = highlightApi();
    api?.registry.delete(ALL_NAME);
    api?.registry.delete(CURRENT_NAME);
    this.removeHighlightStyles();
    this.fallbackRoot.replaceChildren();
    window.removeEventListener("scroll", this.refreshBound, true);
    window.removeEventListener("resize", this.refreshBound);
  }

  destroy(): void {
    this.clear();
    this.style.remove();
    this.fallbackHost.remove();
  }

  private apply(): void {
    const api = highlightApi();
    if (api) {
      this.syncHighlightStyles();
      if (this.allRanges.length > 0) {
        api.registry.set(ALL_NAME, new api.Highlight(...this.allRanges));
      } else {
        api.registry.delete(ALL_NAME);
      }
      if (this.currentRange) {
        api.registry.set(CURRENT_NAME, new api.Highlight(this.currentRange));
      } else {
        api.registry.delete(CURRENT_NAME);
      }
      return;
    }

    window.addEventListener("scroll", this.refreshBound, true);
    window.addEventListener("resize", this.refreshBound);
    this.renderFallback();
  }

  private renderFallback(): void {
    if (highlightApi()) return;
    const fragment = document.createDocumentFragment();
    const current = this.currentRange;
    const ranges = [...this.allRanges, ...(current ? [current] : [])];
    ranges.forEach((range, index) => {
      if (!validRange(range)) return;
      const isCurrent = Boolean(current) && index === ranges.length - 1;
      for (const rect of Array.from(range.getClientRects())) {
        if (rect.width <= 0 || rect.height <= 0) continue;
        const marker = document.createElement("span");
        marker.style.cssText = [
          "position:fixed",
          `left:${rect.left}px`,
          `top:${rect.top}px`,
          `width:${rect.width}px`,
          `height:${rect.height}px`,
          `background:${isCurrent ? "rgba(255,207,51,.78)" : "rgba(255,226,86,.45)"}`,
          `outline:${isCurrent ? "1px solid rgba(128,88,0,.4)" : "none"}`,
          "border-radius:2px",
        ].join(";");
        fragment.append(marker);
      }
    });
    this.fallbackRoot.replaceChildren(fragment);
  }

  private syncHighlightStyles(): void {
    const ranges = [...this.allRanges, ...(this.currentRange ? [this.currentRange] : [])].filter(
      validRange,
    );

    if (ranges.length === 0) {
      this.removeHighlightStyles();
      return;
    }

    if (!this.style.isConnected) {
      (document.head ?? document.documentElement).append(this.style);
    }

    const activeRoots = new Set<ShadowRoot>();
    for (const range of ranges) {
      const root = range.startContainer.getRootNode();
      if (!(root instanceof ShadowRoot)) continue;
      activeRoots.add(root);
      const existing = this.shadowStyles.get(root);
      if (existing?.isConnected) continue;
      const style = document.createElement("style");
      style.setAttribute(OWNED_ATTRIBUTE, "true");
      style.textContent = HIGHLIGHT_STYLES;
      root.append(style);
      this.shadowStyles.set(root, style);
    }

    for (const [root, style] of this.shadowStyles) {
      if (activeRoots.has(root)) continue;
      style.remove();
      this.shadowStyles.delete(root);
    }
  }

  private removeHighlightStyles(): void {
    this.style.remove();
    for (const style of this.shadowStyles.values()) style.remove();
    this.shadowStyles.clear();
  }
}
