import { MatchHighlighter } from "../core/highlight/highlighter";
import { MutationJournal } from "../core/mutations";
import { ContextualOverlay, type OverlayContent } from "../core/reveal/contextual-overlay";
import { revealHiddenRange, type ActiveHiddenReveal } from "../core/reveal/hidden-content";
import { searchDocument, type SearchMatch } from "../core/search";
import { analyzeRangeVisibility } from "../core/visibility";
import { SearchBarView } from "../search-bar/view";
import { getMatchAnchor, scrollMatchIntoView } from "./scroll-match";

const SEARCH_DEBOUNCE_MS = 120;
const MUTATION_DEBOUNCE_MS = 180;
const MAX_INDEXED_TEXT = 2_000_000;
const MAX_RESULTS = 1_000;
const PAGE_CHANGES: MutationObserverInit = {
  subtree: true,
  childList: true,
  characterData: true,
  attributes: true,
  attributeFilter: [
    "class",
    "style",
    "hidden",
    "open",
    "id",
    "name",
    "role",
    "type",
    "autocomplete",
    "action",
    "inert",
    "popover",
    "popovertargetaction",
    "contenteditable",
    "href",
    "slot",
    "aria-expanded",
    "aria-hidden",
    "aria-controls",
    "aria-label",
    "aria-modal",
    "aria-haspopup",
    "aria-disabled",
    "disabled",
    "popovertarget",
  ],
};

function sameLocation(first: SearchMatch, second: SearchMatch): boolean {
  return (
    first.start.node === second.start.node &&
    first.start.offset === second.start.offset &&
    first.end.node === second.end.node &&
    first.end.offset === second.end.offset
  );
}

function isExtensionOwned(node: Node | null): boolean {
  let current: Node | null = node;
  while (current) {
    if (current instanceof Element && current.hasAttribute("data-unclip-find-owned")) {
      return true;
    }
    if (current.parentNode) {
      current = current.parentNode;
      continue;
    }
    const root = current.getRootNode();
    current = root instanceof ShadowRoot ? root.host : null;
  }
  return false;
}

function mutationTouchesPage(mutation: MutationRecord): boolean {
  if (isExtensionOwned(mutation.target)) return false;
  if (mutation.type !== "childList") return true;
  const changedNodes = [...mutation.addedNodes, ...mutation.removedNodes];
  return changedNodes.length === 0 || changedNodes.some((node) => !isExtensionOwned(node));
}

export class UnclipFindController {
  private readonly view: SearchBarView;
  private readonly highlighter = new MatchHighlighter();
  private readonly overlay = new ContextualOverlay();
  private readonly observer: MutationObserver;
  private readonly revealShadowObserver: MutationObserver;
  private revealJournal = new MutationJournal();
  private activeReveal: ActiveHiddenReveal | null = null;
  private matches: SearchMatch[] = [];
  private currentIndex = -1;
  private caseSensitive = false;
  private regularExpression = false;
  private includeHidden = false;
  private incomplete = false;
  private searchTimer: number | undefined;
  private mutationTimer: number | undefined;
  private searchGeneration = 0;
  private searchAbortController: AbortController | null = null;
  private presentationRestored = false;
  private destroyed = false;

  constructor(private readonly onDestroyed: () => void) {
    this.view = new SearchBarView({
      onQueryChange: () => this.scheduleSearch(SEARCH_DEBOUNCE_MS),
      onNext: () => this.move(1),
      onPrevious: () => this.move(-1),
      onCaseSensitiveChange: (enabled) => {
        this.caseSensitive = enabled;
        this.scheduleSearch(0);
      },
      onRegexChange: (enabled) => {
        this.regularExpression = enabled;
        this.scheduleSearch(0);
      },
      onIncludeHiddenChange: (enabled) => {
        this.includeHidden = enabled;
        this.scheduleSearch(0);
      },
      onRestore: () => {
        this.presentationRestored = true;
        this.restorePresentation("Page restored. Search results are retained.");
      },
      onClose: () => this.destroy(),
    });

    this.observer = new MutationObserver(this.handlePageMutations);
    this.revealShadowObserver = new MutationObserver(this.handlePageMutations);
    this.observer.observe(document.documentElement, PAGE_CHANGES);
    window.addEventListener("pagehide", this.handlePageHide, { once: true });
    this.view.focus();
  }

  focus(): void {
    if (!this.destroyed) this.view.focus();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    window.clearTimeout(this.searchTimer);
    window.clearTimeout(this.mutationTimer);
    this.searchAbortController?.abort();
    this.observer.disconnect();
    window.removeEventListener("pagehide", this.handlePageHide);
    this.restoreInlineReveal();
    this.overlay.remove();
    this.highlighter.destroy();
    this.view.destroy();
    this.matches = [];
    this.onDestroyed();
  }

  private readonly handlePageHide = (): void => {
    this.destroy();
  };

  private readonly handlePageMutations = (mutations: MutationRecord[]): void => {
    if (!this.view.getQuery()) return;
    const pageChanges = mutations.filter(mutationTouchesPage);
    if (!pageChanges.length) return;
    if (this.activeReveal && pageChanges.some((change) => change.type !== "characterData")) {
      if (this.activeReveal.isSafe()) this.observeRevealShadowRoots();
      else this.restoreInlineReveal();
    }
    this.scheduleMutationSearch();
  };

  private observeRevealShadowRoots(): void {
    for (const root of this.activeReveal?.shadowRoots ?? []) {
      this.revealShadowObserver.observe(root, PAGE_CHANGES);
    }
  }

  private scheduleSearch(delay: number): void {
    this.presentationRestored = false;
    window.clearTimeout(this.searchTimer);
    window.clearTimeout(this.mutationTimer);
    this.mutationTimer = undefined;
    this.searchAbortController?.abort();
    this.searchTimer = window.setTimeout(() => {
      this.searchTimer = undefined;
      this.runSearch("query");
    }, delay);
  }

  private scheduleMutationSearch(): void {
    if (this.searchTimer !== undefined) return;
    window.clearTimeout(this.mutationTimer);
    this.mutationTimer = window.setTimeout(() => {
      this.mutationTimer = undefined;
      this.runSearch("refresh");
    }, MUTATION_DEBOUNCE_MS);
  }

  private runSearch(mode: "query" | "refresh", navigation?: -1 | 1): void {
    if (this.destroyed) return;
    const query = this.view.getQuery();
    const previousIndex = mode === "refresh" ? this.currentIndex : -1;
    const previous = this.matches[previousIndex];
    const generation = ++this.searchGeneration;
    this.searchAbortController?.abort();
    this.searchAbortController = new AbortController();
    const explicitSelection = mode === "query" || navigation !== undefined;
    if (explicitSelection) this.restoreInlineReveal();
    this.overlay.remove();
    this.highlighter.clear();
    this.matches = [];
    this.currentIndex = -1;
    this.incomplete = false;

    if (!query) {
      this.view.setState({ current: 0, total: 0, incomplete: false });
      return;
    }

    const results = searchDocument(document, query, {
      caseSensitive: this.caseSensitive,
      regularExpression: this.regularExpression,
      maxTextLength: MAX_INDEXED_TEXT,
      maxResults: MAX_RESULTS,
      contextCharacters: 120,
      signal: this.searchAbortController.signal,
    });
    if (generation !== this.searchGeneration || this.destroyed) return;
    if (results.error) {
      this.restoreInlineReveal();
      this.view.setState({ current: 0, total: 0, incomplete: false, message: results.error });
      return;
    }

    const matches: SearchMatch[] = [];
    const visibleRanges: Range[] = [];
    const styleCache = new WeakMap<Element, CSSStyleDeclaration>();
    for (const match of results.matches) {
      const range = match.createRange();
      if (!range) continue;
      const report = analyzeRangeVisibility(range, { styleCache });
      if (report.state === "hidden" && !this.includeHidden) continue;
      matches.push(match);
      if (report.state === "visible" || report.state === "offscreen") {
        visibleRanges.push(range);
      }
    }

    this.matches = matches;
    this.incomplete = results.incomplete;
    if (!this.presentationRestored) this.highlighter.setAll(visibleRanges);

    if (matches.length === 0) {
      this.restoreInlineReveal();
      this.view.setState({
        current: 0,
        total: 0,
        incomplete: results.incomplete,
        message:
          results.matches.length > 0 && !this.includeHidden
            ? "Matches exist only in hidden content. Enable Include hidden."
            : results.incomplete
              ? "No match found before the search limit was reached."
              : "No matches",
      });
      return;
    }

    const preservedIndex = previous
      ? matches.findIndex((match) => sameLocation(previous, match))
      : -1;
    if (!explicitSelection && preservedIndex < 0) this.restoreInlineReveal();
    if (navigation !== undefined && previousIndex >= 0) {
      // If a selected node disappeared, the next result took its old slot.
      const nextIndex =
        preservedIndex >= 0
          ? preservedIndex + navigation
          : Math.min(previousIndex, matches.length) + Math.min(navigation, 0);
      this.currentIndex = this.wrapIndex(nextIndex);
    } else {
      this.currentIndex =
        preservedIndex >= 0
          ? preservedIndex
          : Math.min(Math.max(0, previousIndex), matches.length - 1);
    }
    if (this.presentationRestored) {
      this.view.setState({
        current: this.currentIndex,
        total: matches.length,
        incomplete: this.incomplete,
      });
      return;
    }
    const range = matches[this.currentIndex]?.createRange();
    if (range) this.presentCurrent(range, explicitSelection);
  }

  private wrapIndex(index: number): number {
    return ((index % this.matches.length) + this.matches.length) % this.matches.length;
  }

  private move(delta: -1 | 1): void {
    this.presentationRestored = false;
    if (this.searchTimer !== undefined) {
      window.clearTimeout(this.searchTimer);
      this.searchTimer = undefined;
      this.runSearch("query");
      return;
    }
    if (this.matches.length === 0) return;
    const nextIndex = this.wrapIndex(this.currentIndex + delta);
    const range = this.matches[nextIndex]?.createRange();
    if (!range) {
      this.runSearch("refresh", delta);
      return;
    }
    this.restoreInlineReveal();
    this.currentIndex = nextIndex;
    this.presentCurrent(range, true);
  }

  private presentCurrent(range: Range, shouldScroll: boolean): void {
    const selected = this.matches[this.currentIndex];
    if (!selected) return;

    this.highlighter.clearCurrent();
    this.overlay.remove();
    let report = analyzeRangeVisibility(range);
    // A passive refresh may follow a user closing a section we opened. Only an
    // explicit search or navigation request may open it again.
    if (shouldScroll && this.includeHidden && report.state === "hidden") {
      this.activeReveal = revealHiddenRange(range, this.revealJournal);
      if (this.activeReveal) {
        this.observeRevealShadowRoots();
        report = analyzeRangeVisibility(range);
      }
    }
    if (shouldScroll) {
      scrollMatchIntoView(range, report);
      report = analyzeRangeVisibility(range);
    }
    if (this.activeReveal && report.state !== "visible" && report.state !== "offscreen") {
      this.restoreInlineReveal();
      report = analyzeRangeVisibility(range);
    }

    if (report.state === "visible" || report.state === "offscreen") {
      this.highlighter.setCurrent(range);
    } else {
      const content: OverlayContent = {
        text: selected.context,
        matchStart: selected.contextMatchStart,
        matchLength: selected.contextMatchEnd - selected.contextMatchStart,
        label:
          report.state === "hidden"
            ? "Hidden match — page left unchanged"
            : report.state === "unknown"
              ? "Match visibility uncertain"
              : "Clipped match",
      };
      this.overlay.show(() => getMatchAnchor(range, report), content);
    }

    this.view.setState({
      current: this.currentIndex,
      total: this.matches.length,
      incomplete: this.incomplete,
      message:
        report.state === "hidden"
          ? "Shown safely in an overlay; the hidden page component was not opened."
          : undefined,
    });
  }

  private restoreInlineReveal(): void {
    this.activeReveal = null;
    this.revealShadowObserver.disconnect();
    this.revealJournal.restore();
    this.revealJournal = new MutationJournal();
  }

  private restorePresentation(message?: string): void {
    this.restoreInlineReveal();
    this.overlay.remove();
    this.highlighter.clear();
    this.view.setState({
      current: Math.max(0, this.currentIndex),
      total: this.matches.length,
      incomplete: this.incomplete,
      message,
    });
  }
}
