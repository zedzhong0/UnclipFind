import { describe, expect, it, vi } from "vitest";

import { MutationJournal } from "../../src/core/mutations/mutation-journal";

class FakeStyle {
  private readonly values = new Map<string, string>();

  private readonly priorities = new Map<string, string>();

  get overflow(): string {
    return this.getPropertyValue("overflow");
  }

  set overflow(value: string) {
    this.setProperty("overflow", value);
  }

  getPropertyValue(property: string): string {
    return this.values.get(property) ?? "";
  }

  getPropertyPriority(property: string): string {
    return this.priorities.get(property) ?? "";
  }

  setProperty(property: string, value: string, priority = ""): void {
    this.values.set(property, value);
    if (priority) this.priorities.set(property, priority);
    else this.priorities.delete(property);
  }

  removeProperty(property: string): string {
    const previous = this.getPropertyValue(property);
    this.values.delete(property);
    this.priorities.delete(property);
    return previous;
  }
}

class FakeElement {
  readonly style = new FakeStyle();

  private readonly attributes = new Map<string, string>();

  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }
}

function fakeElement(): Element & { style: FakeStyle } {
  return new FakeElement() as unknown as Element & { style: FakeStyle };
}

describe("MutationJournal", () => {
  it("restores inline styles including priority", () => {
    const element = fakeElement();
    element.style.setProperty("overflow", "hidden", "important");
    const journal = new MutationJournal();

    journal.setStyle(element, "overflow", "visible");
    expect(element.style.overflow).toBe("visible");

    journal.restore();
    expect(element.style.getPropertyValue("overflow")).toBe("hidden");
    expect(element.style.getPropertyPriority("overflow")).toBe("important");
  });

  it("does not overwrite a newer website style mutation", () => {
    const element = fakeElement();
    element.style.overflow = "hidden";
    const journal = new MutationJournal();

    journal.setStyle(element, "overflow", "visible");
    element.style.overflow = "scroll";
    journal.restore();

    expect(element.style.overflow).toBe("scroll");
  });

  it("restores attribute presence and values conditionally", () => {
    const first = fakeElement();
    const second = fakeElement();
    second.setAttribute("aria-expanded", "false");
    const journal = new MutationJournal();

    journal.setAttribute(first, "data-unclip", "true");
    journal.setAttribute(second, "aria-expanded", "true");
    journal.restore();

    expect(first.hasAttribute("data-unclip")).toBe(false);
    expect(second.getAttribute("aria-expanded")).toBe("false");
  });

  it("preserves an attribute changed independently by the website", () => {
    const element = fakeElement();
    const journal = new MutationJournal();

    journal.setAttribute(element, "open", "");
    element.setAttribute("open", "website-value");
    journal.restore();

    expect(element.getAttribute("open")).toBe("website-value");
  });

  it("restores removals only if the attribute remains removed", () => {
    const element = fakeElement();
    element.setAttribute("hidden", "until-found");
    const journal = new MutationJournal();

    journal.removeAttribute(element, "hidden");
    journal.restore();
    expect(element.getAttribute("hidden")).toBe("until-found");

    const independentlyChanged = fakeElement();
    independentlyChanged.setAttribute("hidden", "");
    const secondJournal = new MutationJournal();
    secondJournal.removeAttribute(independentlyChanged, "hidden");
    independentlyChanged.setAttribute("hidden", "website-value");
    secondJournal.restore();
    expect(independentlyChanged.getAttribute("hidden")).toBe("website-value");
  });

  it("removes owned nodes and invokes cleanups once in reverse order", () => {
    const calls: string[] = [];
    const cleanup = vi.fn();
    const removeChild = vi.fn();
    const node = {
      parentNode: { removeChild },
    } as unknown as Node;
    const journal = new MutationJournal();

    journal.addCleanup(() => calls.push("first"));
    journal.trackCreatedNode(node);
    journal.addCleanup(() => {
      calls.push("last");
      cleanup();
    });

    journal.restore();
    journal.restore();

    expect(removeChild).toHaveBeenCalledWith(node);
    expect(calls).toEqual(["last", "first"]);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(journal.hasChanges).toBe(false);
  });
});
