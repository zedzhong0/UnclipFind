import { RE2JS, RE2JSSyntaxException } from "re2js";

import type {
  MatchRoot,
  MatchSegment,
  SearchLimitReason,
  SearchMatch,
  SearchOptions,
  SearchResults,
} from "./types";

export const EXTENSION_OWNED_ATTRIBUTE = "data-unclip-find-owned";

const DEFAULT_MAX_TEXT_LENGTH = 1_000_000;
const DEFAULT_MAX_RESULTS = 10_000;
const DEFAULT_CONTEXT_CHARACTERS = 48;
const MAX_REGEX_LENGTH = 2_048;
const MAX_REGEX_INSTRUCTIONS = 4_096;
const REGEX_TIME_BUDGET_MS = 250;

const EXCLUDED_ELEMENTS = new Set([
  "script",
  "style",
  "template",
  "noscript",
  "input",
  "textarea",
  "select",
  "option",
]);

// Elements which introduce a rendered text boundary. This deliberately avoids
// layout reads; visibility and geometry belong to the visibility engine.
const TEXT_BOUNDARY_ELEMENTS = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "br",
  "caption",
  "dd",
  "details",
  "dialog",
  "div",
  "dl",
  "dt",
  "fieldset",
  "figcaption",
  "figure",
  "footer",
  "form",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hgroup",
  "hr",
  "li",
  "main",
  "menu",
  "nav",
  "ol",
  "p",
  "pre",
  "section",
  "summary",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "tr",
  "ul",
]);

interface IndexedSegment {
  readonly node: Text;
  readonly nodeStart: number;
  readonly nodeEnd: number;
  readonly streamStart: number;
  readonly streamEnd: number;
}

interface TextRun {
  readonly root: MatchRoot;
  readonly text: string;
  readonly segments: readonly IndexedSegment[];
}

interface NormalizedOptions {
  readonly caseSensitive: boolean;
  readonly maxTextLength: number;
  readonly maxResults: number;
  readonly contextCharacters: number;
  readonly extensionOwnedAttribute: string;
  readonly isExtensionOwned: ((element: Element) => boolean) | undefined;
  readonly signal: AbortSignal | undefined;
}

interface IndexState {
  readonly options: NormalizedOptions;
  readonly runs: TextRun[];
  readonly reasons: Set<SearchLimitReason>;
  indexedTextLength: number;
  stopped: boolean;
}

class RunBuilder {
  private text = "";
  private segments: IndexedSegment[] = [];

  public constructor(
    private readonly root: MatchRoot,
    private readonly output: TextRun[],
  ) {}

  public append(node: Text, nodeEnd: number): void {
    if (nodeEnd <= 0) return;

    const value = node.data.slice(0, nodeEnd);
    if (value.length === 0) return;

    const streamStart = this.text.length;
    this.text += value;
    this.segments.push({
      node,
      nodeStart: 0,
      nodeEnd,
      streamStart,
      streamEnd: this.text.length,
    });
  }

  public flush(): void {
    if (this.text.length > 0) {
      this.output.push({
        root: this.root,
        text: this.text,
        segments: this.segments,
      });
    }

    this.text = "";
    this.segments = [];
  }
}

/**
 * Searches eligible DOM text without modifying the page.
 *
 * Matches never span rendered block boundaries or tree scopes. Adjacent text
 * nodes within inline content are treated as one searchable stream.
 */
export function searchDom(
  root: ParentNode,
  query: string,
  options: SearchOptions = {},
): SearchResults {
  const normalized = normalizeOptions(options);
  const state: IndexState = {
    options: normalized,
    runs: [],
    reasons: new Set<SearchLimitReason>(),
    indexedTextLength: 0,
    stopped: false,
  };

  if (normalized.signal?.aborted) {
    state.reasons.add("aborted");
    return makeResults([], state);
  }

  let expression: RE2JS | RegExp;
  if (options.regularExpression) {
    if (query.length > MAX_REGEX_LENGTH) {
      return { ...makeResults([], state), error: "Regular expression is too long." };
    }
    try {
      expression = RE2JS.compile(query, normalized.caseSensitive ? 0 : RE2JS.CASE_INSENSITIVE);
      if (expression.programSize() > MAX_REGEX_INSTRUCTIONS) {
        return { ...makeResults([], state), error: "Regular expression is too complex." };
      }
    } catch (error) {
      const reason =
        error instanceof RE2JSSyntaxException ? error.getDescription() : "pattern is too complex";
      return { ...makeResults([], state), error: `Invalid regular expression: ${reason}.` };
    }
  } else {
    expression = new RegExp(escapeRegExp(query), normalized.caseSensitive ? "gu" : "giu");
  }

  const rootNode = root as unknown as Node;
  const builder = new RunBuilder(getMatchRoot(rootNode), state.runs);
  visitNode(rootNode, builder, state, true);
  builder.flush();

  if (query.length === 0 || state.reasons.has("aborted")) {
    return makeResults([], state);
  }

  const matches = findMatches(state.runs, expression, normalized, state.reasons);
  return makeResults(matches, state);
}

/** Alias for consumers that name their root explicitly as a document. */
export const searchDocument = searchDom;

/**
 * Recreates a Range from stable Text-node references.
 *
 * Every participating text slice and tree root is verified so callers can
 * safely discard stale results after dynamic page updates.
 */
export function createRangeFromMatch(match: SearchMatch): Range | null {
  if (match.segments.length === 0) return null;

  for (const segment of match.segments) {
    if (
      segment.startOffset < 0 ||
      segment.endOffset < segment.startOffset ||
      segment.endOffset > segment.node.data.length ||
      segment.node.data.slice(segment.startOffset, segment.endOffset) !== segment.text ||
      getMatchRoot(segment.node) !== match.root
    ) {
      return null;
    }
  }

  const ownerDocument = match.start.node.ownerDocument;
  if (!ownerDocument || match.end.node.ownerDocument !== ownerDocument) {
    return null;
  }

  try {
    const range = ownerDocument.createRange();
    range.setStart(match.start.node, match.start.offset);
    range.setEnd(match.end.node, match.end.offset);

    return range.toString() === match.text ? range : null;
  } catch {
    return null;
  }
}

/** Short integration-friendly alias. */
export const createRange = createRangeFromMatch;

function visitNode(node: Node, builder: RunBuilder, state: IndexState, isSearchRoot = false): void {
  if (state.stopped || abortIfNeeded(state)) return;

  if (node.nodeType === node.TEXT_NODE) {
    indexText(node as Text, builder, state);
    return;
  }

  if (node.nodeType === node.ELEMENT_NODE) {
    const element = node as Element;
    if (shouldExcludeElement(element, state.options)) {
      builder.flush();
      return;
    }

    const createsBoundary = TEXT_BOUNDARY_ELEMENTS.has(element.localName.toLowerCase());
    if (createsBoundary) builder.flush();

    // An open shadow tree occupies the host's position in the composed tree.
    // It is a separate Range scope, so matches cannot cross its boundary.
    const shadowRoot = element.shadowRoot;
    if (shadowRoot) {
      builder.flush();
      const shadowBuilder = new RunBuilder(shadowRoot, state.runs);
      visitChildren(shadowRoot, shadowBuilder, state);
      shadowBuilder.flush();
    }

    visitChildren(element, builder, state);

    if (shadowRoot || createsBoundary) builder.flush();
    return;
  }

  if (
    isSearchRoot ||
    node.nodeType === node.DOCUMENT_NODE ||
    node.nodeType === node.DOCUMENT_FRAGMENT_NODE
  ) {
    visitChildren(node as ParentNode, builder, state);
  }
}

function visitChildren(parent: ParentNode, builder: RunBuilder, state: IndexState): void {
  for (let child = parent.firstChild; child; child = child.nextSibling) {
    visitNode(child, builder, state);
    if (state.stopped) return;
  }
}

function indexText(node: Text, builder: RunBuilder, state: IndexState): void {
  if (node.data.length === 0) return;

  const remaining = state.options.maxTextLength - state.indexedTextLength;
  if (remaining <= 0) {
    state.reasons.add("max-text");
    state.stopped = true;
    return;
  }

  let length = Math.min(node.data.length, remaining);
  // Do not index half of a surrogate pair when a text cap is reached.
  if (
    length < node.data.length &&
    length > 0 &&
    isHighSurrogate(node.data.charCodeAt(length - 1)) &&
    isLowSurrogate(node.data.charCodeAt(length))
  ) {
    length -= 1;
  }

  if (length > 0) {
    builder.append(node, length);
    state.indexedTextLength += length;
  }

  if (length < node.data.length) {
    state.reasons.add("max-text");
    state.stopped = true;
  }
}

function* matchOffsets(expression: RE2JS | RegExp, text: string): Generator<[number, number]> {
  if (expression instanceof RE2JS) {
    const matcher = expression.matcher(text);
    while (matcher.find()) yield [matcher.start(), matcher.end()];
  } else {
    expression.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = expression.exec(text)) !== null) {
      yield [match.index, match.index + match[0].length];
    }
  }
}

function findMatches(
  runs: readonly TextRun[],
  expression: RE2JS | RegExp,
  options: NormalizedOptions,
  reasons: Set<SearchLimitReason>,
): SearchMatch[] {
  const matches: SearchMatch[] = [];
  const regexDeadline =
    expression instanceof RE2JS ? performance.now() + REGEX_TIME_BUDGET_MS : null;

  outer: for (const run of runs) {
    if (regexDeadline !== null && performance.now() >= regexDeadline) {
      reasons.add("regex-time");
      break;
    }
    for (const [start, end] of matchOffsets(expression, run.text)) {
      if (options.signal?.aborted) {
        reasons.add("aborted");
        break outer;
      }
      if (regexDeadline !== null && performance.now() >= regexDeadline) {
        reasons.add("regex-time");
        break outer;
      }
      // RE2 advances over empty matches by Unicode code point. Only nonempty
      // spans can be highlighted or counted.
      if (start === end) continue;

      // The extra match proves that truncation occurred. If the result count is
      // exactly the cap, the complete result is correctly reported as complete.
      if (matches.length >= options.maxResults) {
        reasons.add("max-results");
        break outer;
      }

      const match = makeMatch(run, start, end - start, matches.length, options);
      if (match) matches.push(match);
    }
  }

  return matches;
}

function makeMatch(
  run: TextRun,
  startIndex: number,
  length: number,
  ordinal: number,
  options: NormalizedOptions,
): SearchMatch | null {
  const endIndex = startIndex + length;
  const startSegmentIndex = run.segments.findIndex(
    (segment) => startIndex >= segment.streamStart && startIndex < segment.streamEnd,
  );
  const endSegmentIndex = run.segments.findIndex(
    (segment) => endIndex > segment.streamStart && endIndex <= segment.streamEnd,
  );

  if (startSegmentIndex < 0 || endSegmentIndex < startSegmentIndex) return null;

  const indexedSegments = run.segments.slice(startSegmentIndex, endSegmentIndex + 1);
  const segments: MatchSegment[] = indexedSegments.map((segment, index) => {
    const startOffset =
      index === 0 ? segment.nodeStart + startIndex - segment.streamStart : segment.nodeStart;
    const endOffset =
      index === indexedSegments.length - 1
        ? segment.nodeStart + endIndex - segment.streamStart
        : segment.nodeEnd;

    return {
      node: segment.node,
      startOffset,
      endOffset,
      text: segment.node.data.slice(startOffset, endOffset),
    };
  });

  const first = segments[0];
  const last = segments[segments.length - 1];
  if (!first || !last) return null;

  const text = run.text.slice(startIndex, endIndex);
  const context = makeContext(run.text, startIndex, endIndex, options.contextCharacters);
  const match: SearchMatch = {
    id: `unclip-find-match-${ordinal + 1}`,
    text,
    context: context.text,
    contextMatchStart: context.matchStart,
    contextMatchEnd: context.matchEnd,
    start: { node: first.node, offset: first.startOffset },
    end: { node: last.node, offset: last.endOffset },
    segments,
    root: run.root,
    createRange() {
      return createRangeFromMatch(this);
    },
  };

  return match;
}

function makeContext(
  text: string,
  start: number,
  end: number,
  contextCharacters: number,
): { text: string; matchStart: number; matchEnd: number } {
  let contextStart = Math.max(0, start - contextCharacters);
  let contextEnd = Math.min(text.length, end + contextCharacters);

  if (
    contextStart > 0 &&
    isLowSurrogate(text.charCodeAt(contextStart)) &&
    isHighSurrogate(text.charCodeAt(contextStart - 1))
  ) {
    contextStart -= 1;
  }
  if (
    contextEnd < text.length &&
    contextEnd > 0 &&
    isHighSurrogate(text.charCodeAt(contextEnd - 1)) &&
    isLowSurrogate(text.charCodeAt(contextEnd))
  ) {
    contextEnd += 1;
  }

  return {
    text: text.slice(contextStart, contextEnd),
    matchStart: start - contextStart,
    matchEnd: end - contextStart,
  };
}

function shouldExcludeElement(element: Element, options: NormalizedOptions): boolean {
  const localName = element.localName.toLowerCase();
  if (EXCLUDED_ELEMENTS.has(localName)) return true;

  const editable = element.getAttribute("contenteditable");
  if (editable !== null && editable.toLowerCase() !== "false") return true;

  if (element.hasAttribute(options.extensionOwnedAttribute)) return true;

  // Recognize the canonical marker even when a consumer configures another
  // attribute, so the extension can never search its own interface.
  if (
    options.extensionOwnedAttribute !== EXTENSION_OWNED_ATTRIBUTE &&
    element.hasAttribute(EXTENSION_OWNED_ATTRIBUTE)
  ) {
    return true;
  }

  return options.isExtensionOwned?.(element) ?? false;
}

function normalizeOptions(options: SearchOptions): NormalizedOptions {
  return {
    caseSensitive: options.caseSensitive ?? false,
    maxTextLength: normalizeLimit(options.maxTextLength, DEFAULT_MAX_TEXT_LENGTH),
    maxResults: normalizeLimit(options.maxResults, DEFAULT_MAX_RESULTS),
    contextCharacters: normalizeLimit(options.contextCharacters, DEFAULT_CONTEXT_CHARACTERS),
    extensionOwnedAttribute: options.extensionOwnedAttribute ?? EXTENSION_OWNED_ATTRIBUTE,
    isExtensionOwned: options.isExtensionOwned,
    signal: options.signal,
  };
}

function normalizeLimit(value: number | undefined, fallback: number): number {
  if (value === undefined || Number.isNaN(value)) return fallback;
  if (value === Infinity) return Number.MAX_SAFE_INTEGER;
  return Math.max(0, Math.floor(value));
}

function makeResults(matches: readonly SearchMatch[], state: IndexState): SearchResults {
  const limitReasons = [...state.reasons];
  return {
    matches,
    incomplete: limitReasons.length > 0,
    limitReasons,
    indexedTextLength: state.indexedTextLength,
  };
}

function abortIfNeeded(state: IndexState): boolean {
  if (!state.options.signal?.aborted) return false;
  state.reasons.add("aborted");
  state.stopped = true;
  return true;
}

function getMatchRoot(node: Node): MatchRoot {
  return node.getRootNode() as MatchRoot;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isHighSurrogate(value: number): boolean {
  return value >= 0xd800 && value <= 0xdbff;
}

function isLowSurrogate(value: number): boolean {
  return value >= 0xdc00 && value <= 0xdfff;
}
