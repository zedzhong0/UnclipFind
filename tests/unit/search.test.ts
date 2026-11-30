// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";

import { createRange, EXTENSION_OWNED_ATTRIBUTE, searchDocument } from "../../src/core/search";

describe("searchDocument", () => {
  beforeEach(() => {
    document.body.replaceChildren();
  });

  it("performs literal case-insensitive search by default", () => {
    document.body.innerHTML = "<p>Alpha aLPHa A.*B aXb</p>";

    const letters = searchDocument(document, "alpha");
    const punctuation = searchDocument(document, "A.*B");

    expect(letters.matches.map((match) => match.text)).toEqual(["Alpha", "aLPHa"]);
    expect(punctuation.matches.map((match) => match.text)).toEqual(["A.*B"]);
    expect(letters.incomplete).toBe(false);
  });

  it("supports case-sensitive search", () => {
    document.body.innerHTML = "<p>Needle needle NEEDLE</p>";

    const result = searchDocument(document, "needle", {
      caseSensitive: true,
    });

    expect(result.matches.map((match) => match.text)).toEqual(["needle"]);
  });

  it("maps regular expression matches across inline text, respecting case and block boundaries", () => {
    document.body.innerHTML =
      "<p>😀Order <b>AB</b>-21</p><p>order XY-07</p><p>Order </p><p>ZZ-98</p>";
    const query = String.raw`Order [A-Z]{2}-\d{2}`;
    const options = { regularExpression: true };

    const matches = searchDocument(document, query, options).matches;
    expect(matches.map((match) => match.createRange()?.toString())).toEqual([
      "Order AB-21",
      "order XY-07",
    ]);
    expect(matches[0]?.start.offset).toBe(2);
    expect(matches[0]?.segments).toHaveLength(3);
    expect(
      searchDocument(document, query, { ...options, caseSensitive: true }).matches,
    ).toHaveLength(1);
    expect(searchDocument(document, query).matches).toHaveLength(0);
  });

  it("skips empty spans and keeps Unicode offsets and result caps accurate", () => {
    document.body.innerHTML = "<p>😀🦊</p><p>🦊</p>";
    const options = { regularExpression: true, maxResults: 2 };
    const exact = searchDocument(document, "🦊?", options);
    expect(exact.incomplete).toBe(false);
    expect(exact.matches.map((match) => [match.start.offset, match.end.offset])).toEqual([
      [2, 4],
      [0, 2],
    ]);
    expect(searchDocument(document, "^|$", options).matches).toHaveLength(0);
    expect(searchDocument(document, "🦊?", { ...options, maxResults: 1 }).limitReasons).toContain(
      "max-results",
    );
  });

  it.each(["[", "(?=yes)", String.raw`(yes)\1`])(
    "reports an invalid or unsupported regex %s",
    (query) => {
      const result = searchDocument(document, query, { regularExpression: true });
      expect(result.matches).toHaveLength(0);
      expect(result.error).toMatch(/invalid regular expression/i);
    },
  );

  it("reports partial regex results when its search budget is exhausted", () => {
    document.body.innerHTML = "<p>42 73</p>";
    const clock = vi.spyOn(performance, "now").mockReturnValue(500);
    try {
      clock.mockReturnValueOnce(0).mockReturnValueOnce(0).mockReturnValueOnce(0);
      const result = searchDocument(document.body, String.raw`\d+`, { regularExpression: true });
      expect(result.matches.map((match) => match.text)).toEqual(["42"]);
      expect(result.limitReasons).toEqual(["regex-time"]);
    } finally {
      clock.mockRestore();
    }
  });

  it("matches phrases across adjacent inline elements", () => {
    document.body.innerHTML =
      "<p><span>modern diff</span><em>usion</em> <strong>models</strong></p>";

    const result = searchDocument(document, "diffusion models");
    const match = result.matches[0];

    expect(result.matches).toHaveLength(1);
    // span text, em text, the intervening parent whitespace, and strong text.
    expect(match?.segments).toHaveLength(4);
    expect(match?.createRange()?.toString()).toBe("diffusion models");
    expect(createRange(match!)).not.toBeNull();
    expect(match?.context.slice(match.contextMatchStart, match.contextMatchEnd)).toBe(
      "diffusion models",
    );
  });

  it("does not create false phrases across rendered block boundaries", () => {
    document.body.innerHTML = "<p>alpha</p><p>beta</p>";

    expect(searchDocument(document, "alphabeta").matches).toHaveLength(0);
  });

  it("uses Unicode-aware matching while preserving UTF-16 DOM offsets", () => {
    document.body.innerHTML = "<p>A😀B 😀 CAFÉ</p>";
    const text = document.querySelector("p")!.firstChild as Text;

    const emoji = searchDocument(document, "😀");
    const accent = searchDocument(document, "café");

    expect(emoji.matches).toHaveLength(2);
    expect(emoji.matches[0]?.start).toEqual({ node: text, offset: 1 });
    expect(emoji.matches[0]?.end).toEqual({ node: text, offset: 3 });
    expect(emoji.matches[1]?.start.offset).toBe(5);
    expect(accent.matches.map((match) => match.text)).toEqual(["CAFÉ"]);
  });

  it("returns matches in traversal order including accessible open shadow roots", () => {
    document.body.innerHTML = "<p>first needle</p><find-host></find-host><p>third needle</p>";
    const host = document.querySelector("find-host")!;
    host.attachShadow({ mode: "open" }).innerHTML = "<span>second needle</span>";

    const result = searchDocument(document, "needle");

    expect(result.matches.map((match) => match.context)).toEqual([
      "first needle",
      "second needle",
      "third needle",
    ]);
    expect(result.matches[1]?.root).toBe(host.shadowRoot);
  });

  it("traverses nested open shadow roots", () => {
    const outer = document.createElement("outer-host");
    document.body.append(outer);
    const outerRoot = outer.attachShadow({ mode: "open" });
    const inner = document.createElement("inner-host");
    outerRoot.append(inner);
    inner.attachShadow({ mode: "open" }).innerHTML = "<b>deep needle</b>";

    expect(searchDocument(document, "needle").matches[0]?.context).toBe("deep needle");
  });

  it("excludes executable, form, editable, and extension-owned content", () => {
    const container = document.createElement("div");
    container.innerHTML = `
      <p>visible needle</p>
      <script>needle</script>
      <style>.needle { color: red }</style>
      <template>needle</template>
      <noscript>needle</noscript>
      <input value="needle">
      <textarea>needle</textarea>
      <select><option>needle</option></select>
      <div contenteditable="true">needle</div>
      <div ${EXTENSION_OWNED_ATTRIBUTE}>needle</div>
    `;
    document.body.append(container);

    const result = searchDocument(document, "needle");

    expect(result.matches.map((match) => match.text)).toEqual(["needle"]);
    expect(result.matches[0]?.context).toContain("visible needle");
  });

  it("supports a custom extension-owned predicate", () => {
    document.body.innerHTML = '<p>kept needle</p><div class="private-ui">ignored needle</div>';

    const result = searchDocument(document, "needle", {
      isExtensionOwned: (element) => element.classList.contains("private-ui"),
    });

    expect(result.matches).toHaveLength(1);
    expect(result.matches[0]?.context).toBe("kept needle");
  });

  it("reports an incomplete result when the text cap is exceeded", () => {
    document.body.innerHTML = "<p>needle one</p><p>needle two</p>";

    const result = searchDocument(document, "needle", { maxTextLength: 10 });

    expect(result.matches).toHaveLength(1);
    expect(result.indexedTextLength).toBe(10);
    expect(result.incomplete).toBe(true);
    expect(result.limitReasons).toContain("max-text");
  });

  it("does not split surrogate pairs at the text cap", () => {
    document.body.textContent = "A😀B";

    const result = searchDocument(document, "😀", { maxTextLength: 2 });

    expect(result.indexedTextLength).toBe(1);
    expect(result.matches).toHaveLength(0);
    expect(result.limitReasons).toContain("max-text");
  });

  it("caps results and only reports incomplete when an extra match exists", () => {
    document.body.innerHTML = "<p>needle needle needle</p>";

    const capped = searchDocument(document, "needle", { maxResults: 2 });
    expect(capped.matches).toHaveLength(2);
    expect(capped.limitReasons).toContain("max-results");

    document.body.innerHTML = "<p>needle needle</p>";
    const exact = searchDocument(document, "needle", { maxResults: 2 });
    expect(exact.matches).toHaveLength(2);
    expect(exact.incomplete).toBe(false);
  });

  it("returns no matches for an empty query", () => {
    document.body.textContent = "anything";

    expect(searchDocument(document, "").matches).toHaveLength(0);
  });

  it("rejects a stale match after text or tree changes", () => {
    document.body.innerHTML = "<p>one needle two</p>";
    const match = searchDocument(document, "needle").matches[0]!;

    expect(match.createRange()?.toString()).toBe("needle");
    match.start.node.data = "one changed two";
    expect(match.createRange()).toBeNull();

    document.body.innerHTML = "<p>one needle two</p>";
    const detached = searchDocument(document, "needle").matches[0]!;
    detached.start.node.parentElement?.remove();
    expect(detached.createRange()).toBeNull();
  });

  it("can be cancelled before traversal", () => {
    document.body.textContent = "needle";
    const controller = new AbortController();
    controller.abort();

    const result = searchDocument(document, "needle", {
      signal: controller.signal,
    });

    expect(result.matches).toHaveLength(0);
    expect(result.incomplete).toBe(true);
    expect(result.limitReasons).toEqual(["aborted"]);
  });
});
