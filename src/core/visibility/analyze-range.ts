import { isCollapsedDisclosurePanel } from "./collapsed-disclosure";
import { areRectsOffscreen, classifyRectsAgainstBoundaries, createRect } from "./geometry";
import type { ClipBoundary, RectLike, VisibilityReport } from "./types";

const CLIPPING_OVERFLOW_VALUES = new Set(["auto", "clip", "hidden", "overlay", "scroll"]);

interface AncestorInspection {
  clippingBoundaries: ClipBoundary[];
  hiddenAncestors: Element[];
  reasons: string[];
  unsupportedReasons: string[];
}

export interface VisibilityAnalysisOptions {
  /** Reuse computed styles only for the duration of one read-only search pass. */
  readonly styleCache?: WeakMap<Element, CSSStyleDeclaration>;
}

function ownerWindow(node: Node): Window | null {
  return node.ownerDocument?.defaultView ?? null;
}

function nearestElement(node: Node | null): Element | null {
  if (!node) return null;
  if (node.nodeType === 1) return node as Element;
  if (node instanceof Text && node.assignedSlot) return node.assignedSlot;
  const parent = node.parentNode;
  return parent instanceof ShadowRoot ? parent.host : node.parentElement;
}

export function getComposedParent(element: Element): Element | null {
  if (element.assignedSlot) return element.assignedSlot;
  if (element.parentElement) return element.parentElement;

  const root = element.getRootNode();
  if (root.nodeType === 11 && "host" in root) {
    return (root as ShadowRoot).host;
  }

  return null;
}

/** Distinct text parents, including inline runs hidden between two visible endpoints. */
export function getRangeTextElements(range: Range): Element[] {
  const start = nearestElement(range.startContainer);
  const end = nearestElement(range.endContainer);
  if (!start || !end) return [];
  if (range.startContainer === range.endContainer) return [start];
  const elements = new Set([start, end]);
  if (
    range.startContainer.nodeType === Node.TEXT_NODE &&
    range.endContainer.nodeType === Node.TEXT_NODE
  ) {
    const walker = start.ownerDocument.createTreeWalker(
      range.commonAncestorContainer,
      NodeFilter.SHOW_TEXT,
    );
    walker.currentNode = range.startContainer;
    for (
      let node = walker.nextNode();
      node && node !== range.endContainer;
      node = walker.nextNode()
    ) {
      const element = nearestElement(node);
      if (element && node.textContent) elements.add(element);
    }
  }
  return [...elements];
}

function rangeAncestors(origins: readonly Element[]): Set<Element> {
  const seen = new Set<Element>();
  for (const origin of origins) {
    let ancestor: Element | null = origin;
    while (ancestor && !seen.has(ancestor)) {
      seen.add(ancestor);
      ancestor = getComposedParent(ancestor);
    }
  }
  return seen;
}

export function isClosedDetailsContent(details: Element, origins: readonly Element[]): boolean {
  if (details.localName !== "details" || details.hasAttribute("open")) return false;
  const summary = Array.from(details.children).find((child) => child.localName === "summary");
  return origins.some((origin) => {
    let current: Element | null = origin;
    while (current && current !== summary && current !== details)
      current = getComposedParent(current);
    return current === details;
  });
}

function hiddenReason(
  element: Element,
  style: CSSStyleDeclaration,
  origins: readonly Element[],
): string | null {
  if (element.hasAttribute("hidden") && style.display === "none") return "hidden attribute";
  if (isClosedDetailsContent(element, origins)) return "closed details element";
  if (style.display === "none") return "display: none";
  // Visibility is inherited, and a descendant can opt back in to being visible.
  if (
    origins.includes(element) &&
    (style.visibility === "hidden" || style.visibility === "collapse")
  ) {
    return `visibility: ${style.visibility}`;
  }

  const contentVisibility =
    style.getPropertyValue("content-visibility") ||
    (style as CSSStyleDeclaration & { contentVisibility?: string }).contentVisibility ||
    "";
  if (contentVisibility.trim() === "hidden") {
    return "content-visibility: hidden";
  }

  if (Number.parseFloat(style.opacity) === 0) return "opacity: 0";
  if (isCollapsedDisclosurePanel(element, style)) return "collapsed disclosure panel";
  return null;
}

function hasLineClamp(style: CSSStyleDeclaration): boolean {
  const webkitClamp =
    style.getPropertyValue("-webkit-line-clamp") ||
    (style as CSSStyleDeclaration & { webkitLineClamp?: string }).webkitLineClamp ||
    "";
  const standardClamp = style.getPropertyValue("line-clamp");

  return [webkitClamp, standardClamp].some((value) => {
    const normalized = value.trim().toLowerCase();
    return normalized !== "" && normalized !== "none" && normalized !== "auto";
  });
}

function axisOverflow(style: CSSStyleDeclaration, axis: "x" | "y"): string {
  return (axis === "x" ? style.overflowX : style.overflowY) || style.overflow;
}

function overflowAppliesToViewport(
  element: Element,
  style: CSSStyleDeclaration,
  view: Window,
): boolean {
  const documentElement = element.ownerDocument.documentElement;
  if (element === documentElement) return true;

  if (
    element !== element.ownerDocument.body ||
    element.parentElement !== documentElement ||
    documentElement.localName !== "html" ||
    style.contain !== "none"
  ) {
    return false;
  }

  // With visible overflow on both root axes, HTML propagates the body's overflow to the
  // viewport. It does not clip at the body's own box in this configuration.
  const rootStyle = view.getComputedStyle(documentElement);
  return (
    rootStyle.contain === "none" &&
    axisOverflow(rootStyle, "x") === "visible" &&
    axisOverflow(rootStyle, "y") === "visible"
  );
}

function unsupportedStyleReason(style: CSSStyleDeclaration): string | null {
  const clipPath = style.clipPath || style.getPropertyValue("-webkit-clip-path") || "none";
  if (clipPath !== "none") return "clip-path geometry is not supported";

  const mask =
    style.getPropertyValue("mask-image") || style.getPropertyValue("-webkit-mask-image") || "none";
  if (mask !== "none") return "CSS mask geometry is not supported";

  const legacyClip = style.getPropertyValue("clip");
  if (legacyClip && legacyClip !== "auto") {
    return "legacy clip geometry is not supported";
  }

  if (
    style.contain
      .split(/\s+/u)
      .some((value) => value === "paint" || value === "strict" || value === "content")
  ) {
    return "paint containment clipping is not supported";
  }

  const transform = style.transform;
  if (transform && transform !== "none") {
    const matrix = transform.match(/^matrix\(([^)]+)\)$/u);
    if (matrix) {
      const values = matrix[1]?.split(",").map(Number);
      if (
        values &&
        values.length === 6 &&
        (Math.abs(values[1] ?? 0) > 0.0001 || Math.abs(values[2] ?? 0) > 0.0001)
      ) {
        return "rotated or skewed transforms are not supported";
      }
    } else if (transform.startsWith("matrix3d(")) {
      const values = transform.slice("matrix3d(".length, -1).split(",").map(Number);
      const allowedNonZeroIndexes = new Set([0, 5, 10, 12, 13, 14, 15]);
      if (
        values.length !== 16 ||
        values.some(
          (value, index) =>
            !Number.isFinite(value) ||
            (!allowedNonZeroIndexes.has(index) && Math.abs(value) > 0.0001),
        )
      ) {
        return "complex 3D transform geometry is not supported";
      }
    } else {
      return "complex transform geometry is not supported";
    }
  }

  return null;
}

function clientRectForElement(element: Element): RectLike {
  const rect = element.getBoundingClientRect();
  const htmlElement = element as HTMLElement;

  const offsetWidth = htmlElement.offsetWidth;
  const offsetHeight = htmlElement.offsetHeight;
  const scaleX = offsetWidth > 0 ? rect.width / offsetWidth : 1;
  const scaleY = offsetHeight > 0 ? rect.height / offsetHeight : 1;
  const clientLeft = htmlElement.clientLeft || 0;
  const clientTop = htmlElement.clientTop || 0;
  const clientWidth =
    typeof htmlElement.clientWidth === "number" ? htmlElement.clientWidth : rect.width;
  const clientHeight =
    typeof htmlElement.clientHeight === "number" ? htmlElement.clientHeight : rect.height;
  const left = rect.left + clientLeft * scaleX;
  const top = rect.top + clientTop * scaleY;

  return createRect(left, top, left + clientWidth * scaleX, top + clientHeight * scaleY);
}

/**
 * Returns an element's effective CSS clipping boundary. Root/body overflow
 * propagated to the viewport is intentionally excluded: leaving the viewport
 * is offscreen, not CSS clipping.
 */
export function getElementClipBoundary(
  element: Element,
  suppliedStyle?: CSSStyleDeclaration,
): ClipBoundary | null {
  const view = ownerWindow(element);
  if (!view) return null;

  const style = suppliedStyle ?? view.getComputedStyle(element);
  const overflowX = axisOverflow(style, "x");
  const overflowY = axisOverflow(style, "y");
  const lineClamp = hasLineClamp(style);
  const overflowClipsX = CLIPPING_OVERFLOW_VALUES.has(overflowX);
  const overflowClipsY = CLIPPING_OVERFLOW_VALUES.has(overflowY);
  const viewportOverflow =
    (overflowClipsX || overflowClipsY) && overflowAppliesToViewport(element, style, view);
  const clipX = overflowClipsX && !viewportOverflow;
  const clipY = (overflowClipsY && !viewportOverflow) || lineClamp;
  if (!clipX && !clipY) return null;

  const reasons: string[] = [];
  if (clipX) reasons.push(`overflow-x: ${overflowX}`);
  if (clipY && !lineClamp) reasons.push(`overflow-y: ${overflowY}`);
  if (lineClamp) reasons.push("line clamp");

  return {
    element,
    rect: clientRectForElement(element),
    clipX,
    clipY,
    reason: reasons.join(", "),
  };
}

function inspectAncestors(
  origins: readonly Element[],
  view: Window,
  styleCache?: WeakMap<Element, CSSStyleDeclaration>,
): AncestorInspection {
  const clippingBoundaries: ClipBoundary[] = [];
  const hiddenAncestors: Element[] = [];
  const reasons: string[] = [];
  const unsupportedReasons: string[] = [];

  for (const element of rangeAncestors(origins)) {
    let style = styleCache?.get(element);
    if (!style) {
      style = view.getComputedStyle(element);
      styleCache?.set(element, style);
    }
    const reason = hiddenReason(element, style, origins);
    if (reason) {
      hiddenAncestors.push(element);
      reasons.push(reason);
    }

    const unsupported = unsupportedStyleReason(style);
    if (unsupported) unsupportedReasons.push(unsupported);

    const boundary = getElementClipBoundary(element, style);
    if (boundary) clippingBoundaries.push(boundary);
  }

  return {
    clippingBoundaries,
    hiddenAncestors,
    reasons,
    unsupportedReasons: [...new Set(unsupportedReasons)],
  };
}

function rangeRects(range: Range): RectLike[] {
  try {
    return Array.from(range.getClientRects()).map((rect) =>
      createRect(rect.left, rect.top, rect.right, rect.bottom),
    );
  } catch {
    return [];
  }
}

function unknownReport(reason: string): VisibilityReport {
  return {
    state: "unknown",
    reasons: [reason],
    clippingAncestors: [],
    hiddenAncestors: [],
    confidence: "low",
  };
}

export function analyzeRangeVisibility(
  range: Range,
  options: VisibilityAnalysisOptions = {},
): VisibilityReport {
  if (range.collapsed) return unknownReport("The range is collapsed");

  const view = ownerWindow(range.startContainer);
  const origins = getRangeTextElements(range);
  if (!view || origins.length === 0) {
    return unknownReport("The range is not attached to a rendered document");
  }

  if (!range.startContainer.isConnected || !range.endContainer.isConnected) {
    return unknownReport("The range contains stale or disconnected nodes");
  }

  const inspection = inspectAncestors(origins, view, options.styleCache);
  const clippingAncestors = inspection.clippingBoundaries.map((boundary) => boundary.element);

  if (inspection.hiddenAncestors.length > 0) {
    return {
      state: "hidden",
      reasons: [...new Set(inspection.reasons)],
      clippingAncestors,
      hiddenAncestors: inspection.hiddenAncestors,
      confidence: "high",
    };
  }

  if (inspection.unsupportedReasons.length > 0) {
    return {
      state: "unknown",
      reasons: inspection.unsupportedReasons,
      clippingAncestors,
      hiddenAncestors: [],
      confidence: "low",
    };
  }

  const rects = rangeRects(range);
  if (rects.length === 0) {
    return {
      state: "unknown",
      reasons: ["The range has no measurable rendering rectangles"],
      clippingAncestors,
      hiddenAncestors: [],
      confidence: "low",
    };
  }

  const clippingState = classifyRectsAgainstBoundaries(rects, inspection.clippingBoundaries);
  if (clippingState !== "visible") {
    return {
      state: clippingState,
      reasons: inspection.clippingBoundaries.map((boundary) => boundary.reason),
      clippingAncestors,
      hiddenAncestors: [],
      confidence: "high",
    };
  }

  const viewport = createRect(0, 0, view.innerWidth, view.innerHeight);
  if (areRectsOffscreen(rects, viewport)) {
    return {
      state: "offscreen",
      reasons: ["The range is outside the viewport but is not CSS-clipped"],
      clippingAncestors,
      hiddenAncestors: [],
      confidence: "high",
    };
  }

  return {
    state: "visible",
    reasons: ["The range intersects all known clipping boundaries; occlusion is not evaluated"],
    clippingAncestors,
    hiddenAncestors: [],
    confidence: "medium",
  };
}
