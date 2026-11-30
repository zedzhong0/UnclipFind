/** A location in a DOM Text node. Offsets use the DOM's UTF-16 convention. */
export interface TextPosition {
  readonly node: Text;
  readonly offset: number;
}

/** The portion of one Text node occupied by a match. */
export interface MatchSegment {
  readonly node: Text;
  readonly startOffset: number;
  readonly endOffset: number;
  /** A snapshot used to reject ranges after the page has changed. */
  readonly text: string;
}

export type MatchRoot = Document | DocumentFragment | Element;

export interface SearchMatch {
  readonly id: string;
  readonly text: string;
  readonly context: string;
  /** Match offsets within `context`, in UTF-16 code units. */
  readonly contextMatchStart: number;
  readonly contextMatchEnd: number;
  readonly start: TextPosition;
  readonly end: TextPosition;
  readonly segments: readonly MatchSegment[];
  readonly root: MatchRoot;
  /**
   * Recreates the DOM Range while the referenced nodes are still valid.
   * Returns null when text or tree structure changed after the search.
   */
  readonly createRange: () => Range | null;
}

export type SearchLimitReason = "max-text" | "max-results" | "regex-time" | "aborted";

export interface SearchResults {
  readonly matches: readonly SearchMatch[];
  /** User-facing explanation when a regular expression cannot be searched. */
  readonly error?: string;
  /** True when a configured limit or AbortSignal prevented a complete search. */
  readonly incomplete: boolean;
  readonly limitReasons: readonly SearchLimitReason[];
  /** Number of searchable UTF-16 code units included in this search pass. */
  readonly indexedTextLength: number;
}

export interface SearchOptions {
  /** Treat the query as an RE2 regular expression. Defaults to literal search. */
  readonly regularExpression?: boolean;
  /** Matching is case-insensitive by default. */
  readonly caseSensitive?: boolean;
  /** Maximum searchable UTF-16 code units to index. Defaults to 1,000,000. */
  readonly maxTextLength?: number;
  /** Maximum matches to return. Defaults to 10,000. */
  readonly maxResults?: number;
  /** UTF-16 code units of surrounding text to retain on either side. */
  readonly contextCharacters?: number;
  /** Attribute placed on extension-owned UI roots. */
  readonly extensionOwnedAttribute?: string;
  /** Optional additional exclusion hook for extension-owned elements. */
  readonly isExtensionOwned?: (element: Element) => boolean;
  /** Allows callers to cancel a stale search pass. */
  readonly signal?: AbortSignal;
}
