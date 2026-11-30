export {
  analyzeRangeVisibility,
  getComposedParent,
  getElementClipBoundary,
  getRangeTextElements,
  isClosedDetailsContent,
} from "./analyze-range";
export type { VisibilityAnalysisOptions } from "./analyze-range";
export {
  areRectsOffscreen,
  classifyRectsAgainstBoundaries,
  createRect,
  rectsIntersect,
} from "./geometry";
export type {
  ClipBoundary,
  ClipClassification,
  RectLike,
  VisibilityConfidence,
  VisibilityReport,
  VisibilityState,
} from "./types";
