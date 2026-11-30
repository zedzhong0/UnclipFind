export type VisibilityState =
  "visible" | "partially-clipped" | "fully-clipped" | "hidden" | "offscreen" | "unknown";

export type VisibilityConfidence = "high" | "medium" | "low";

export interface VisibilityReport {
  state: VisibilityState;
  reasons: string[];
  clippingAncestors: Element[];
  hiddenAncestors: Element[];
  confidence: VisibilityConfidence;
}

export interface RectLike {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
}

export interface ClipBoundary {
  readonly element: Element;
  readonly rect: RectLike;
  readonly clipX: boolean;
  readonly clipY: boolean;
  readonly reason: string;
}

export type ClipClassification = "visible" | "partially-clipped" | "fully-clipped";
