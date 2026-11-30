import {
  createRect,
  getComposedParent,
  getElementClipBoundary,
  type ClipBoundary,
  type RectLike,
  type VisibilityReport,
} from "../core/visibility";

const SCROLLABLE_OVERFLOW = new Set(["auto", "overlay", "scroll"]);
const EDGE_EPSILON = 1;

function finiteRect(rect: Pick<DOMRect, "left" | "top" | "right" | "bottom">): RectLike | null {
  const values = [rect.left, rect.top, rect.right, rect.bottom];
  if (!values.every(Number.isFinite)) return null;
  return createRect(rect.left, rect.top, rect.right, rect.bottom);
}

function rangeRects(range: Range): RectLike[] {
  try {
    return Array.from(range.getClientRects())
      .map(finiteRect)
      .filter((rect): rect is RectLike => rect !== null && (rect.width > 0 || rect.height > 0));
  } catch {
    return [];
  }
}

function elementForRange(range: Range): Element | null {
  let node: Node | null = range.startContainer;
  if (node.nodeType !== Node.ELEMENT_NODE) node = node.parentElement;
  if (node instanceof Element) return node;

  const root = range.startContainer.getRootNode();
  return root instanceof ShadowRoot ? root.host : null;
}

function projectRect(rect: RectLike, boundary: ClipBoundary): RectLike {
  const left = boundary.clipX
    ? Math.min(Math.max(rect.left, boundary.rect.left), boundary.rect.right)
    : rect.left;
  const right = boundary.clipX
    ? Math.min(Math.max(rect.right, boundary.rect.left), boundary.rect.right)
    : rect.right;
  const top = boundary.clipY
    ? Math.min(Math.max(rect.top, boundary.rect.top), boundary.rect.bottom)
    : rect.top;
  const bottom = boundary.clipY
    ? Math.min(Math.max(rect.bottom, boundary.rect.top), boundary.rect.bottom)
    : rect.bottom;

  return createRect(
    Math.min(left, right),
    Math.min(top, bottom),
    Math.max(left, right),
    Math.max(top, bottom),
  );
}

function currentBoundaries(report: VisibilityReport): ClipBoundary[] {
  const seen = new Set<Element>();
  const boundaries: ClipBoundary[] = [];

  for (const element of report.clippingAncestors) {
    if (!element.isConnected || seen.has(element)) continue;
    seen.add(element);
    const boundary = getElementClipBoundary(element);
    if (boundary) boundaries.push(boundary);
  }

  return boundaries;
}

function fallbackAnchor(range: Range, boundaries: readonly ClipBoundary[]): RectLike | null {
  let element = elementForRange(range);
  let anchor: RectLike | null = null;
  while (
    element &&
    element !== element.ownerDocument.documentElement &&
    element !== element.ownerDocument.body
  ) {
    const rect = finiteRect(element.getBoundingClientRect());
    if (rect && rect.width > 0 && rect.height > 0) {
      anchor = rect;
      break;
    }
    element = getComposedParent(element);
  }
  if (!anchor && boundaries.length > 0) anchor = boundaries[0]?.rect ?? null;
  if (!anchor) return null;

  for (const boundary of boundaries) anchor = projectRect(anchor, boundary);
  return anchor;
}

/**
 * Returns the exact match rectangle projected onto its current visible clipping
 * edges. Horizontal ellipsis therefore keeps the match's y-coordinate, while a
 * vertically clamped match anchors at the clamp edge. All geometry is re-read.
 */
export function getMatchAnchor(range: Range, report: VisibilityReport): RectLike | null {
  if (report.state === "hidden") return null;

  const boundaries = currentBoundaries(report);
  const rects = rangeRects(range);
  if (rects.length === 0) return fallbackAnchor(range, boundaries);

  const projected = rects.map((rect) => {
    let anchor = rect;
    for (const boundary of boundaries) anchor = projectRect(anchor, boundary);
    return anchor;
  });

  // Prefer a rectangle that retains visible area. For a fully clipped match,
  // the first projected edge remains a stable document-order anchor.
  return projected.find((rect) => rect.width > 0 && rect.height > 0) ?? projected[0] ?? null;
}

function axisOverflow(style: CSSStyleDeclaration, axis: "x" | "y"): string {
  return (axis === "x" ? style.overflowX : style.overflowY) || style.overflow;
}

function viewportDelta(
  start: number,
  end: number,
  boundaryStart: number,
  boundaryEnd: number,
): number {
  if (
    start >= boundaryStart + EDGE_EPSILON &&
    end <= boundaryEnd - EDGE_EPSILON &&
    end > boundaryStart &&
    start < boundaryEnd
  ) {
    return 0;
  }
  return (start + end) / 2 - (boundaryStart + boundaryEnd) / 2;
}

function scrollNestedContainers(range: Range, report: VisibilityReport): void {
  const boundaries = currentBoundaries(report);
  let projected = rangeRects(range)[0] ?? fallbackAnchor(range, []);
  if (!projected) return;

  for (let index = 0; index < boundaries.length; index += 1) {
    const boundary = boundaries[index];
    if (!boundary) continue;

    const element = boundary.element;
    const style = element.ownerDocument.defaultView?.getComputedStyle(element);
    if (!style) {
      projected = projectRect(projected, boundary);
      continue;
    }

    const canScrollX =
      boundary.clipX &&
      SCROLLABLE_OVERFLOW.has(axisOverflow(style, "x")) &&
      element.scrollWidth > element.clientWidth + EDGE_EPSILON;
    const canScrollY =
      boundary.clipY &&
      SCROLLABLE_OVERFLOW.has(axisOverflow(style, "y")) &&
      element.scrollHeight > element.clientHeight + EDGE_EPSILON;
    const deltaX = canScrollX
      ? viewportDelta(projected.left, projected.right, boundary.rect.left, boundary.rect.right)
      : 0;
    const deltaY = canScrollY
      ? viewportDelta(projected.top, projected.bottom, boundary.rect.top, boundary.rect.bottom)
      : 0;

    if (deltaX !== 0 || deltaY !== 0) {
      const scaleX = element.clientWidth > 0 ? boundary.rect.width / element.clientWidth : 1;
      const scaleY = element.clientHeight > 0 ? boundary.rect.height / element.clientHeight : 1;
      element.scrollBy({
        left: scaleX > 0 ? deltaX / scaleX : deltaX,
        top: scaleY > 0 ? deltaY / scaleY : deltaY,
        behavior: "instant",
      });

      // Scrolling changes range geometry. Replay all inner projections before
      // considering an outer container.
      projected = rangeRects(range)[0] ?? projected;
      for (let innerIndex = 0; innerIndex < index; innerIndex += 1) {
        const innerElement = boundaries[innerIndex]?.element;
        const refreshed = innerElement && getElementClipBoundary(innerElement);
        if (refreshed) projected = projectRect(projected, refreshed);
      }
    }

    const refreshedBoundary = getElementClipBoundary(element) ?? boundary;
    projected = projectRect(projected, refreshedBoundary);
  }
}

/** Scrolls safely to a match without invoking scrollIntoView on clipping wrappers. */
export function scrollMatchIntoView(range: Range, report: VisibilityReport): void {
  if (report.state === "hidden") return;

  scrollNestedContainers(range, report);
  const anchor = getMatchAnchor(range, report);
  if (!anchor) return;

  const view = range.startContainer.ownerDocument?.defaultView;
  if (!view) return;
  const deltaX = viewportDelta(anchor.left, anchor.right, 0, view.innerWidth);
  const deltaY = viewportDelta(anchor.top, anchor.bottom, 0, view.innerHeight);
  if (deltaX === 0 && deltaY === 0) return;

  view.scrollBy({ left: deltaX, top: deltaY, behavior: "instant" });
}
