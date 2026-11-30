import type { RectLike } from "../visibility";

const OWNED_ATTRIBUTE = "data-unclip-find-owned";
const MAX_CONTEXT_LENGTH = 2_000;

export interface OverlayContent {
  text: string;
  matchStart: number;
  matchLength: number;
  label: string;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(Math.max(value, minimum), maximum);
}

export function contextFromRange(range: Range, matchText: string): OverlayContent {
  const container =
    range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
      ? (range.commonAncestorContainer as Element)
      : range.commonAncestorContainer.parentElement;
  const source = container?.textContent?.replace(/\s+/gu, " ").trim() ?? matchText;
  const directIndex = source.indexOf(matchText);
  if (source.length <= MAX_CONTEXT_LENGTH) {
    return {
      text: source,
      matchStart: directIndex >= 0 ? directIndex : 0,
      matchLength: matchText.length,
      label: "Clipped match",
    };
  }

  const found = directIndex >= 0 ? directIndex : 0;
  const start = Math.max(0, found - Math.floor(MAX_CONTEXT_LENGTH / 2));
  const end = Math.min(source.length, start + MAX_CONTEXT_LENGTH);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < source.length ? "…" : "";
  return {
    text: `${prefix}${source.slice(start, end)}${suffix}`,
    matchStart: found - start + prefix.length,
    matchLength: matchText.length,
    label: "Clipped match",
  };
}

export class ContextualOverlay {
  private readonly host: HTMLDivElement;
  private readonly panel: HTMLElement;
  private readonly label: HTMLDivElement;
  private readonly content: HTMLDivElement;
  private getAnchor: (() => RectLike | null) | null = null;
  private readonly repositionBound = () => this.reposition();

  constructor() {
    this.host = document.createElement("div");
    this.host.setAttribute(OWNED_ATTRIBUTE, "true");
    this.host.style.setProperty("all", "initial", "important");
    this.host.style.setProperty("position", "fixed", "important");
    this.host.style.setProperty("inset", "0", "important");
    this.host.style.setProperty("z-index", "2147483646", "important");
    this.host.style.setProperty("pointer-events", "none", "important");

    const shadow = this.host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = `
      * { box-sizing: border-box; }
      .panel {
        position: fixed;
        visibility: hidden;
        width: max-content;
        max-width: min(480px, calc(100vw - 24px));
        max-height: min(45vh, 360px);
        overflow: auto;
        padding: 10px 12px 12px;
        color: #171717;
        background: #fffdf5;
        border: 1px solid #c7ad45;
        border-radius: 7px;
        box-shadow: 0 8px 28px rgba(0, 0, 0, .28);
        pointer-events: auto;
        white-space: normal;
        overflow-wrap: anywhere;
        font: 14px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      }
      .label {
        margin-bottom: 5px;
        color: #68570f;
        font-size: 11px;
        font-weight: 700;
        letter-spacing: .03em;
        text-transform: uppercase;
      }
      mark {
        padding: 1px 0;
        color: #171717;
        background: #ffcf33;
        border-radius: 2px;
        box-shadow: 0 0 0 1px rgba(128, 88, 0, .22);
      }
      @media (prefers-color-scheme: dark) {
        .panel { color: #f2f2f2; background: #29281f; border-color: #9d8530; }
        .label { color: #ebce69; }
      }
    `;
    this.panel = document.createElement("aside");
    this.panel.className = "panel";
    this.panel.setAttribute("role", "note");
    this.panel.setAttribute("aria-live", "polite");
    this.label = document.createElement("div");
    this.label.className = "label";
    this.content = document.createElement("div");
    this.panel.append(this.label, this.content);
    shadow.append(style, this.panel);
  }

  show(getAnchor: () => RectLike | null, overlay: OverlayContent): void {
    this.remove();
    this.getAnchor = getAnchor;
    this.label.textContent = overlay.label;
    this.content.replaceChildren();

    const safeStart = clamp(overlay.matchStart, 0, overlay.text.length);
    const safeEnd = clamp(safeStart + overlay.matchLength, safeStart, overlay.text.length);
    this.content.append(document.createTextNode(overlay.text.slice(0, safeStart)));
    const mark = document.createElement("mark");
    mark.textContent = overlay.text.slice(safeStart, safeEnd);
    this.content.append(mark, document.createTextNode(overlay.text.slice(safeEnd)));

    (document.documentElement ?? document.body).append(this.host);
    window.addEventListener("scroll", this.repositionBound, true);
    window.addEventListener("resize", this.repositionBound);
    this.reposition();
  }

  remove(): void {
    window.removeEventListener("scroll", this.repositionBound, true);
    window.removeEventListener("resize", this.repositionBound);
    this.host.remove();
    this.getAnchor = null;
  }

  private reposition(): void {
    if (!this.getAnchor) return;
    const anchor = this.getAnchor();
    this.panel.style.visibility = "hidden";
    this.panel.style.left = "12px";
    this.panel.style.top = "12px";

    // Reading after the initial write lets the browser calculate the wrapped size.
    const panelRect = this.panel.getBoundingClientRect();
    const margin = 12;
    const width = panelRect.width || Math.min(480, window.innerWidth - margin * 2);
    const height = panelRect.height || 120;
    const anchorLeft = anchor?.left ?? window.innerWidth / 2;
    const anchorTop = anchor?.top ?? 70;
    const anchorBottom = anchor?.bottom ?? anchorTop;
    const left = clamp(anchorLeft, margin, Math.max(margin, window.innerWidth - width - margin));
    const roomBelow = window.innerHeight - anchorBottom;
    const top = clamp(
      roomBelow >= height + margin ? anchorBottom + 8 : anchorTop - height - 8,
      margin,
      Math.max(margin, window.innerHeight - height - margin),
    );

    this.panel.style.left = `${Math.round(left)}px`;
    this.panel.style.top = `${Math.round(top)}px`;
    this.panel.style.visibility = "visible";
  }
}
