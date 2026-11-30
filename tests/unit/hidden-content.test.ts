// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";

import { MutationJournal } from "../../src/core/mutations";
import { revealHiddenRange } from "../../src/core/reveal/hidden-content";

function rangeForText(root: ParentNode, needle = "needle"): Range {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const index = node.textContent?.indexOf(needle) ?? -1;
    if (index < 0) continue;
    const range = document.createRange();
    range.setStart(node, index);
    range.setEnd(node, index + needle.length);
    return range;
  }
  throw new Error(`Missing test text: ${needle}`);
}

describe("revealHiddenRange", () => {
  beforeEach(() => {
    document.head.querySelectorAll("style[data-hidden-content-test]").forEach((style) => {
      style.remove();
    });
    document.body.replaceChildren();
  });

  it("reveals and restores nested details, hidden, display, visibility, and content visibility", () => {
    document.body.innerHTML = `
      <details id="outer">
        <summary>Outer</summary>
        <details id="inner">
          <summary>Inner</summary>
          <div id="hidden" hidden aria-hidden="true">
            <div id="display" style="display: none">
              <div id="content" style="content-visibility: hidden">
                <p id="target" style="visibility: hidden">secret needle</p>
              </div>
            </div>
          </div>
        </details>
      </details>
    `;
    const journal = new MutationJournal();
    const outer = document.querySelector("#outer")!;
    const inner = document.querySelector("#inner")!;
    const hidden = document.querySelector<HTMLElement>("#hidden")!;
    const display = document.querySelector<HTMLElement>("#display")!;
    const content = document.querySelector<HTMLElement>("#content")!;
    const target = document.querySelector<HTMLElement>("#target")!;

    expect(revealHiddenRange(rangeForText(target), journal)).not.toBeNull();
    expect(outer.hasAttribute("open")).toBe(true);
    expect(inner.hasAttribute("open")).toBe(true);
    expect(hidden.hasAttribute("hidden")).toBe(false);
    expect(hidden.getAttribute("aria-hidden")).toBe("false");
    expect(display.style.getPropertyValue("display")).toBe("revert");
    expect(display.style.getPropertyPriority("display")).toBe("important");
    expect(content.style.getPropertyValue("content-visibility")).toBe("visible");
    expect(target.style.getPropertyValue("visibility")).toBe("visible");

    journal.restore();
    expect(outer.hasAttribute("open")).toBe(false);
    expect(inner.hasAttribute("open")).toBe(false);
    expect(hidden.hasAttribute("hidden")).toBe(true);
    expect(hidden.getAttribute("aria-hidden")).toBe("true");
    expect(display.style.display).toBe("none");
    expect(content.style.getPropertyValue("content-visibility")).toBe("hidden");
    expect(target.style.visibility).toBe("hidden");
  });

  it("does not change ARIA-only hiding or an explicitly visible child", () => {
    document.body.innerHTML = `
      <div id="aria" aria-hidden="true"><p>aria needle</p></div>
      <div id="visibility-parent" aria-hidden="true" style="visibility: hidden">
        <p id="visible-child" style="visibility: visible">visible needle</p>
      </div>
    `;
    const aria = document.querySelector("#aria")!;
    const parent = document.querySelector<HTMLElement>("#visibility-parent")!;
    const child = document.querySelector<HTMLElement>("#visible-child")!;

    expect(revealHiddenRange(rangeForText(aria), new MutationJournal())).toBeNull();
    expect(revealHiddenRange(rangeForText(child), new MutationJournal())).toBeNull();
    expect(aria.getAttribute("aria-hidden")).toBe("true");
    expect(parent.getAttribute("aria-hidden")).toBe("true");
    expect(parent.style.visibility).toBe("hidden");
    expect(child.style.visibility).toBe("visible");
  });

  it("updates one safe declarative controller without clicking it", () => {
    document.body.innerHTML = `
      <button id="toggle" aria-expanded="false" aria-controls="panel">Toggle</button>
      <section id="panel" aria-hidden="true" style="display: none"><p>safe needle</p></section>
    `;
    const controller = document.querySelector("#toggle")!;
    const panel = document.querySelector<HTMLElement>("#panel")!;
    const clicked = vi.fn();
    controller.addEventListener("click", clicked);
    const journal = new MutationJournal();

    expect(revealHiddenRange(rangeForText(panel), journal)).not.toBeNull();
    expect(clicked).not.toHaveBeenCalled();
    expect(controller.getAttribute("aria-expanded")).toBe("true");
    expect(panel.getAttribute("aria-hidden")).toBe("false");
    expect(panel.style.getPropertyValue("display")).toBe("revert");

    journal.restore();
    expect(controller.getAttribute("aria-expanded")).toBe("false");
    expect(panel.getAttribute("aria-hidden")).toBe("true");
    expect(panel.style.display).toBe("none");
  });

  it("rolls back when a synchronous controller reaction inserts unsafe content", () => {
    class ReactiveRevealToggle extends HTMLElement {
      static observedAttributes = ["aria-expanded"];

      constructor() {
        super();
        this.attachShadow({ mode: "open" });
      }

      attributeChangedCallback(_name: string, _oldValue: string | null, value: string | null) {
        if (value !== "true") return;
        const field = document.createElement("input");
        field.type = "password";
        document.querySelector("#panel")?.append(field);
      }
    }
    if (!customElements.get("reactive-reveal-toggle")) {
      customElements.define("reactive-reveal-toggle", ReactiveRevealToggle);
    }
    document.body.innerHTML = `
      <reactive-reveal-toggle id="toggle" role="button" aria-expanded="false" aria-controls="panel">
        Toggle
      </reactive-reveal-toggle>
      <section id="panel" aria-hidden="true" style="display: none"><p>reactive needle</p></section>
    `;
    const controller = document.querySelector("#toggle")!;
    const panel = document.querySelector<HTMLElement>("#panel")!;

    expect(revealHiddenRange(rangeForText(panel), new MutationJournal())).toBeNull();
    expect(controller.getAttribute("aria-expanded")).toBe("false");
    expect(panel.getAttribute("aria-hidden")).toBe("true");
    expect(panel.style.display).toBe("none");
  });

  it("retains safety validation and discovers relevant open shadow roots", () => {
    document.body.innerHTML = `
      <button id="toggle" aria-expanded="false" aria-controls="panel">Toggle</button>
      <section id="panel" style="display: none">
        <p>retained needle</p>
        <div id="initial-shadow"></div>
      </section>
    `;
    const controller = document.querySelector("#toggle")!;
    const panel = document.querySelector<HTMLElement>("#panel")!;
    const initialShadow = document
      .querySelector<HTMLElement>("#initial-shadow")!
      .attachShadow({ mode: "open" });
    const journal = new MutationJournal();
    const activeReveal = revealHiddenRange(rangeForText(panel), journal);
    expect(activeReveal).not.toBeNull();
    if (!activeReveal) throw new Error("Expected an active reveal");

    expect(activeReveal.isSafe()).toBe(true);
    expect(activeReveal.shadowRoots.has(initialShadow)).toBe(true);

    const laterHost = document.createElement("div");
    panel.append(laterHost);
    const laterShadow = laterHost.attachShadow({ mode: "open" });
    expect(activeReveal.isSafe()).toBe(true);
    expect(activeReveal.shadowRoots.has(laterShadow)).toBe(true);

    const custom = document.createElement("uninspectable-widget");
    panel.append(custom);
    expect(activeReveal.isSafe()).toBe(false);
    custom.remove();
    expect(activeReveal.isSafe()).toBe(true);

    const sensitive = document.createElement("input");
    sensitive.autocomplete = "username";
    panel.append(sensitive);
    expect(activeReveal.isSafe()).toBe(false);
    sensitive.remove();
    expect(activeReveal.isSafe()).toBe(true);

    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    controller.before(menu);
    menu.append(controller);
    expect(activeReveal.isSafe()).toBe(false);
    menu.replaceWith(controller);
    expect(activeReveal.isSafe()).toBe(true);

    panel.remove();
    expect(activeReveal.isSafe()).toBe(false);
    journal.restore();
  });

  it("applies attributes before CSS fallbacks and preserves the author's grid layout", () => {
    const style = document.createElement("style");
    style.dataset.hiddenContentTest = "";
    style.textContent = `
      #panel[hidden] { display: none; }
      #panel:not([hidden]) { display: grid; }
    `;
    document.head.append(style);
    document.body.innerHTML = `
      <button id="toggle" aria-expanded="false" aria-controls="panel">Toggle</button>
      <section id="panel" hidden aria-hidden="true"><p>grid needle</p></section>
    `;
    const controller = document.querySelector("#toggle")!;
    const panel = document.querySelector<HTMLElement>("#panel")!;
    const journal = new MutationJournal();

    expect(getComputedStyle(panel).display).toBe("none");
    expect(revealHiddenRange(rangeForText(panel), journal)).not.toBeNull();
    expect(controller.getAttribute("aria-expanded")).toBe("true");
    expect(panel.hasAttribute("hidden")).toBe(false);
    expect(panel.hasAttribute("style")).toBe(false);
    expect(getComputedStyle(panel).display).toBe("grid");

    journal.restore();
    expect(controller.getAttribute("aria-expanded")).toBe("false");
    expect(panel.getAttribute("hidden")).toBe("");
    expect(panel.hasAttribute("style")).toBe(false);
    expect(getComputedStyle(panel).display).toBe("none");
  });

  it("removes and exactly restores hidden=until-found", () => {
    document.body.innerHTML = `
      <section id="until" hidden="until-found" style="content-visibility: hidden">
        <p>until needle</p>
      </section>
    `;
    const panel = document.querySelector<HTMLElement>("#until")!;
    const journal = new MutationJournal();

    expect(revealHiddenRange(rangeForText(panel), journal)).not.toBeNull();
    expect(panel.hasAttribute("hidden")).toBe(false);
    expect(panel.style.getPropertyValue("content-visibility")).toBe("visible");

    journal.restore();
    expect(panel.getAttribute("hidden")).toBe("until-found");
    expect(panel.style.getPropertyValue("content-visibility")).toBe("hidden");
  });

  it("validates and synchronizes a controlled visibility-hidden ancestor", () => {
    document.body.innerHTML = `
      <button id="toggle" aria-expanded="false" aria-controls="panel">Toggle</button>
      <section id="panel" aria-hidden="true" style="visibility: hidden">
        <p id="child">visibility needle</p>
      </section>
    `;
    const controller = document.querySelector("#toggle")!;
    const panel = document.querySelector<HTMLElement>("#panel")!;
    const child = document.querySelector<HTMLElement>("#child")!;
    const journal = new MutationJournal();

    expect(revealHiddenRange(rangeForText(child), journal)).not.toBeNull();
    expect(controller.getAttribute("aria-expanded")).toBe("true");
    expect(panel.getAttribute("aria-hidden")).toBe("false");
    expect(panel.style.getPropertyValue("visibility")).toBe("visible");
    expect(panel.style.getPropertyPriority("visibility")).toBe("important");
    expect(child.hasAttribute("style")).toBe(false);

    journal.restore();
    expect(controller.getAttribute("aria-expanded")).toBe("false");
    expect(panel.getAttribute("aria-hidden")).toBe("true");
    expect(panel.style.visibility).toBe("hidden");
    expect(child.hasAttribute("style")).toBe(false);
  });

  it("supports a real zero-aperture controlled panel and verifies that it opened", () => {
    document.body.innerHTML = `
      <button id="toggle" aria-expanded="false" aria-controls="panel">Toggle</button>
      <section id="panel" aria-hidden="true" style="overflow-y: hidden"><p>safe needle</p></section>
    `;
    const controller = document.querySelector("#toggle")!;
    const panel = document.querySelector<HTMLElement>("#panel")!;
    Object.defineProperties(panel, {
      clientHeight: {
        configurable: true,
        get: () => (controller.getAttribute("aria-expanded") === "true" ? 80 : 0),
      },
      scrollHeight: { configurable: true, get: () => 80 },
    });
    const journal = new MutationJournal();

    expect(revealHiddenRange(rangeForText(panel), journal)).not.toBeNull();
    expect(controller.getAttribute("aria-expanded")).toBe("true");
    expect(panel.getAttribute("aria-hidden")).toBe("false");
    journal.restore();
    expect(controller.getAttribute("aria-expanded")).toBe("false");
    expect(panel.getAttribute("aria-hidden")).toBe("true");
  });

  it("rolls back a disclosure relationship that remains collapsed", () => {
    document.body.innerHTML = `
      <button id="toggle" aria-expanded="false" aria-controls="panel">Toggle</button>
      <section id="panel" aria-hidden="true" style="overflow-y: hidden"><p>safe needle</p></section>
    `;
    const controller = document.querySelector("#toggle")!;
    const panel = document.querySelector<HTMLElement>("#panel")!;
    Object.defineProperties(panel, {
      clientHeight: { configurable: true, get: () => 0 },
      scrollHeight: { configurable: true, get: () => 80 },
    });
    const journal = new MutationJournal();

    expect(revealHiddenRange(rangeForText(panel), journal)).toBeNull();
    expect(controller.getAttribute("aria-expanded")).toBe("false");
    expect(panel.getAttribute("aria-hidden")).toBe("true");
    expect(journal.hasChanges).toBe(false);
  });

  it("refuses ambiguous or multi-target disclosure controls before writing", () => {
    document.body.innerHTML = `
      <button id="first" aria-expanded="false" aria-controls="panel">First</button>
      <button id="second" aria-expanded="false" aria-controls="panel">Second</button>
      <section id="panel" style="display: none"><p>ambiguous needle</p></section>
    `;
    const panel = document.querySelector<HTMLElement>("#panel")!;
    expect(revealHiddenRange(rangeForText(panel), new MutationJournal())).toBeNull();
    expect(document.querySelector("#first")?.getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelector("#second")?.getAttribute("aria-expanded")).toBe("false");
    expect(panel.style.display).toBe("none");

    document.body.innerHTML = `
      <button id="multi" aria-expanded="false" aria-controls="panel other">Multi</button>
      <section id="panel" style="display: none"><p>multi needle</p></section>
      <section id="other"></section>
    `;
    const multiPanel = document.querySelector<HTMLElement>("#panel")!;
    expect(revealHiddenRange(rangeForText(multiPanel), new MutationJournal())).toBeNull();
    expect(document.querySelector("#multi")?.getAttribute("aria-expanded")).toBe("false");
    expect(multiPanel.style.display).toBe("none");
  });

  it.each([
    [
      "a disabled native button",
      '<button id="toggle" disabled aria-expanded="false" aria-controls="panel">Toggle</button>',
    ],
    [
      "an aria-disabled button",
      '<div id="toggle" role="button" aria-disabled="true" aria-expanded="false" aria-controls="panel">Toggle</div>',
    ],
    [
      "a controller inside an unsafe role",
      '<div role="ignored menu"><button id="toggle" aria-expanded="false" aria-controls="panel">Toggle</button></div>',
    ],
  ])("refuses %s as a disclosure controller", (_name, controllerMarkup) => {
    document.body.innerHTML = `
      ${controllerMarkup}
      <section id="panel" style="display: none"><p>controller needle</p></section>
    `;
    const controller = document.querySelector("#toggle")!;
    const panel = document.querySelector<HTMLElement>("#panel")!;

    expect(revealHiddenRange(rangeForText(panel), new MutationJournal())).toBeNull();
    expect(controller.getAttribute("aria-expanded")).toBe("false");
    expect(panel.style.display).toBe("none");
  });

  it("refuses named details groups without closing an open peer", () => {
    document.body.innerHTML = `
      <details id="peer" name="exclusive" open><summary>Peer</summary><p>peer</p></details>
      <details id="selected" name="exclusive"><summary>Selected</summary><p>group needle</p></details>
    `;
    const peer = document.querySelector("#peer")!;
    const selected = document.querySelector("#selected")!;

    expect(revealHiddenRange(rangeForText(selected), new MutationJournal())).toBeNull();
    expect(peer.hasAttribute("open")).toBe(true);
    expect(selected.hasAttribute("open")).toBe(false);
  });

  it.each([
    ["dialog", "<dialog open><p>unsafe needle</p></dialog>"],
    ["menu", '<div role="menu" style="display: none"><p>unsafe needle</p></div>'],
    ["role token", '<div role="ignored menu" style="display: none"><p>unsafe needle</p></div>'],
    ["popover", '<div popover style="display: none"><p>unsafe needle</p></div>'],
    ["inert", '<div inert style="display: none"><p>unsafe needle</p></div>'],
    [
      "sensitive sibling",
      '<div id="unsafe" style="display: none"><p>unsafe needle</p><input type="password"></div>',
    ],
    [
      "credential autocomplete sibling",
      '<div style="display: none"><p>unsafe needle</p><input autocomplete="username webauthn"></div>',
    ],
    [
      "authentication form sibling",
      '<div style="display: none"><p>unsafe needle</p><form id="sign-in"></form></div>',
    ],
    [
      "uninspectable custom descendant",
      '<div style="display: none"><p>unsafe needle</p><uninspectable-widget></uninspectable-widget></div>',
    ],
  ])("refuses unsafe %s content", (_name, markup) => {
    document.body.innerHTML = markup;
    const range = rangeForText(document.body);
    const hidden = range.startContainer.parentElement?.closest<HTMLElement>("[style]");
    expect(revealHiddenRange(range, new MutationJournal())).toBeNull();
    if (hidden) expect(hidden.style.display).toBe("none");
  });

  it("caps hidden subtree preflight without throwing or writing", () => {
    const root = document.createElement("section");
    root.style.display = "none";
    const target = document.createElement("p");
    target.textContent = "large needle";
    root.append(target);
    const fragment = document.createDocumentFragment();
    for (let index = 0; index < 2_100; index += 1) {
      fragment.append(document.createElement("span"));
    }
    root.append(fragment);
    document.body.append(root);

    expect(revealHiddenRange(rangeForText(target), new MutationJournal())).toBeNull();
    expect(root.style.display).toBe("none");
  });

  it("preserves independent site changes when the caller restores", () => {
    document.body.innerHTML = `
      <button id="toggle" aria-expanded="false" aria-controls="panel">Toggle</button>
      <section id="panel" hidden aria-hidden="true" style="display: none"><p>safe needle</p></section>
    `;
    const controller = document.querySelector("#toggle")!;
    const panel = document.querySelector<HTMLElement>("#panel")!;
    const journal = new MutationJournal();
    expect(revealHiddenRange(rangeForText(panel), journal)).not.toBeNull();

    controller.setAttribute("aria-expanded", "mixed");
    panel.setAttribute("aria-hidden", "site-value");
    panel.setAttribute("hidden", "until-found");
    panel.style.display = "grid";
    journal.restore();

    expect(controller.getAttribute("aria-expanded")).toBe("mixed");
    expect(panel.getAttribute("aria-hidden")).toBe("site-value");
    expect(panel.getAttribute("hidden")).toBe("until-found");
    expect(panel.style.display).toBe("grid");
  });

  it("covers hidden middle text containers in a cross-inline range", () => {
    document.body.innerHTML = `
      <p id="run"><span>first </span><em id="middle" style="visibility: hidden">middle</em><b> last</b></p>
    `;
    const run = document.querySelector("#run")!;
    const textNodes = Array.from(run.childNodes).map((element) => element.firstChild as Text);
    const range = document.createRange();
    range.setStart(textNodes[0]!, 0);
    range.setEnd(textNodes[2]!, textNodes[2]!.length);
    const middle = document.querySelector<HTMLElement>("#middle")!;
    const journal = new MutationJournal();

    expect(revealHiddenRange(range, journal)).not.toBeNull();
    expect(middle.style.getPropertyValue("visibility")).toBe("visible");
    journal.restore();
    expect(middle.style.visibility).toBe("hidden");
  });

  it("returns false for visible, collapsed, and stale ranges", () => {
    document.body.innerHTML = "<p>visible needle</p>";
    const visible = rangeForText(document.body);
    expect(revealHiddenRange(visible, new MutationJournal())).toBeNull();

    const collapsed = visible.cloneRange();
    collapsed.collapse(true);
    expect(revealHiddenRange(collapsed, new MutationJournal())).toBeNull();

    const stale = visible.cloneRange();
    document.body.replaceChildren();
    expect(revealHiddenRange(stale, new MutationJournal())).toBeNull();
  });
});
