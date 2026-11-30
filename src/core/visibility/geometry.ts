import type { ClipBoundary, ClipClassification, RectLike } from "./types";

const DEFAULT_EPSILON = 0.5;

interface MutableRect {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

function hasArea(rect: MutableRect, epsilon: number): boolean {
  return rect.right - rect.left > epsilon && rect.bottom - rect.top > epsilon;
}

function differs(first: MutableRect, second: MutableRect, epsilon: number): boolean {
  return (
    Math.abs(first.left - second.left) > epsilon ||
    Math.abs(first.right - second.right) > epsilon ||
    Math.abs(first.top - second.top) > epsilon ||
    Math.abs(first.bottom - second.bottom) > epsilon
  );
}

function asMutableRect(rect: RectLike): MutableRect {
  return {
    top: rect.top,
    right: rect.right,
    bottom: rect.bottom,
    left: rect.left,
  };
}

/**
 * Classifies match rectangles against CSS clipping boundaries. A boundary can
 * clip either axis independently, which matters for overflow-x/overflow-y.
 * Viewport bounds must not be passed here: viewport visibility is a separate
 * state from CSS clipping.
 */
export function classifyRectsAgainstBoundaries(
  rects: readonly RectLike[],
  boundaries: readonly ClipBoundary[],
  epsilon = DEFAULT_EPSILON,
): ClipClassification {
  if (rects.length === 0) {
    return "fully-clipped";
  }

  let hasVisiblePart = false;
  let hasClippedPart = false;

  for (const sourceRect of rects) {
    const original = asMutableRect(sourceRect);
    const visible = { ...original };

    if (!hasArea(original, epsilon)) {
      hasClippedPart = true;
      continue;
    }

    for (const boundary of boundaries) {
      if (boundary.clipX) {
        visible.left = Math.max(visible.left, boundary.rect.left);
        visible.right = Math.min(visible.right, boundary.rect.right);
      }

      if (boundary.clipY) {
        visible.top = Math.max(visible.top, boundary.rect.top);
        visible.bottom = Math.min(visible.bottom, boundary.rect.bottom);
      }

      if (!hasArea(visible, epsilon)) {
        break;
      }
    }

    if (hasArea(visible, epsilon)) {
      hasVisiblePart = true;
      if (differs(original, visible, epsilon)) {
        hasClippedPart = true;
      }
    } else {
      hasClippedPart = true;
    }
  }

  if (!hasVisiblePart) {
    return "fully-clipped";
  }

  return hasClippedPart ? "partially-clipped" : "visible";
}

export function rectsIntersect(
  first: RectLike,
  second: RectLike,
  epsilon = DEFAULT_EPSILON,
): boolean {
  return (
    Math.min(first.right, second.right) - Math.max(first.left, second.left) > epsilon &&
    Math.min(first.bottom, second.bottom) - Math.max(first.top, second.top) > epsilon
  );
}

/** Returns true only when every rectangle is entirely outside the viewport. */
export function areRectsOffscreen(
  rects: readonly RectLike[],
  viewport: RectLike,
  epsilon = DEFAULT_EPSILON,
): boolean {
  return rects.length > 0 && rects.every((rect) => !rectsIntersect(rect, viewport, epsilon));
}

export function createRect(left: number, top: number, right: number, bottom: number): RectLike {
  return {
    left,
    top,
    right,
    bottom,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  };
}
