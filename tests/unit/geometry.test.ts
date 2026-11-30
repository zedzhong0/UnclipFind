import { describe, expect, it } from "vitest";

import {
  areRectsOffscreen,
  classifyRectsAgainstBoundaries,
  createRect,
  rectsIntersect,
} from "../../src/core/visibility/geometry";
import type { ClipBoundary } from "../../src/core/visibility/types";

function boundary(rect: ReturnType<typeof createRect>, clipX = true, clipY = true): ClipBoundary {
  return {
    element: {} as Element,
    rect,
    clipX,
    clipY,
    reason: "test boundary",
  };
}

describe("classifyRectsAgainstBoundaries", () => {
  it("leaves a match inside all boundaries visible", () => {
    const result = classifyRectsAgainstBoundaries(
      [createRect(20, 20, 40, 30)],
      [boundary(createRect(0, 0, 100, 100))],
    );

    expect(result).toBe("visible");
  });

  it("detects a partially clipped rectangle", () => {
    const result = classifyRectsAgainstBoundaries(
      [createRect(90, 20, 120, 30)],
      [boundary(createRect(0, 0, 100, 100))],
    );

    expect(result).toBe("partially-clipped");
  });

  it("detects a fully clipped rectangle", () => {
    const result = classifyRectsAgainstBoundaries(
      [createRect(110, 20, 140, 30)],
      [boundary(createRect(0, 0, 100, 100))],
    );

    expect(result).toBe("fully-clipped");
  });

  it("respects axis-specific overflow", () => {
    const match = createRect(110, 20, 140, 30);
    const box = createRect(0, 0, 100, 100);

    expect(classifyRectsAgainstBoundaries([match], [boundary(box, false, true)])).toBe("visible");
    expect(classifyRectsAgainstBoundaries([match], [boundary(box, true, false)])).toBe(
      "fully-clipped",
    );
  });

  it("combines nested boundaries and multiple line rectangles", () => {
    const result = classifyRectsAgainstBoundaries(
      [createRect(20, 20, 80, 30), createRect(20, 45, 80, 55)],
      [boundary(createRect(0, 0, 100, 100)), boundary(createRect(10, 10, 90, 40))],
    );

    expect(result).toBe("partially-clipped");
  });
});

describe("viewport helpers", () => {
  const viewport = createRect(0, 0, 100, 100);

  it("keeps viewport visibility separate from clipping", () => {
    expect(areRectsOffscreen([createRect(10, 150, 20, 160)], viewport)).toBe(true);
    expect(areRectsOffscreen([createRect(10, 90, 20, 110)], viewport)).toBe(false);
  });

  it("uses positive-area intersection", () => {
    expect(rectsIntersect(createRect(0, 0, 10, 10), createRect(5, 5, 15, 15))).toBe(true);
    expect(rectsIntersect(createRect(0, 0, 10, 10), createRect(10, 0, 20, 10))).toBe(false);
  });
});
