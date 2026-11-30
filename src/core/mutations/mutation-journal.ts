type Cleanup = () => void;

interface InlineStyleElement extends Element {
  readonly style: CSSStyleDeclaration;
}

function supportsInlineStyle(element: Element): element is InlineStyleElement {
  return "style" in element;
}

/**
 * Records temporary page changes and restores them in reverse order. Each
 * restoration is conditional on the value still matching the value written by
 * the extension, so a later website mutation is not overwritten.
 */
export class MutationJournal {
  private cleanups: Cleanup[] = [];

  private restored = false;

  get size(): number {
    return this.cleanups.length;
  }

  get hasChanges(): boolean {
    return this.cleanups.length > 0 && !this.restored;
  }

  setStyle(element: Element, property: string, value: string, priority = ""): boolean {
    if (this.restored || !supportsInlineStyle(element)) return false;

    const originalValue = element.style.getPropertyValue(property);
    const originalPriority = element.style.getPropertyPriority(property);
    const hadStyleAttribute = element.hasAttribute("style");
    element.style.setProperty(property, value, priority);
    const appliedValue = element.style.getPropertyValue(property);
    const appliedPriority = element.style.getPropertyPriority(property);

    this.cleanups.push(() => {
      if (
        element.style.getPropertyValue(property) !== appliedValue ||
        element.style.getPropertyPriority(property) !== appliedPriority
      ) {
        return;
      }

      if (originalValue === "") {
        element.style.removeProperty(property);
      } else {
        element.style.setProperty(property, originalValue, originalPriority);
      }
      if (!hadStyleAttribute && element.getAttribute("style") === "") {
        element.removeAttribute("style");
      }
    });
    return true;
  }

  setAttribute(element: Element, name: string, value: string): boolean {
    if (this.restored) return false;

    const hadAttribute = element.hasAttribute(name);
    const originalValue = element.getAttribute(name);
    element.setAttribute(name, value);
    const appliedValue = element.getAttribute(name);

    this.cleanups.push(() => {
      if (!element.hasAttribute(name) || element.getAttribute(name) !== appliedValue) {
        return;
      }

      if (hadAttribute && originalValue !== null) {
        element.setAttribute(name, originalValue);
      } else {
        element.removeAttribute(name);
      }
    });
    return true;
  }

  removeAttribute(element: Element, name: string): boolean {
    if (this.restored) return false;

    const hadAttribute = element.hasAttribute(name);
    const originalValue = element.getAttribute(name);
    element.removeAttribute(name);

    this.cleanups.push(() => {
      if (element.hasAttribute(name)) return;
      if (hadAttribute && originalValue !== null) {
        element.setAttribute(name, originalValue);
      }
    });
    return true;
  }

  trackCreatedNode(node: Node): boolean {
    if (this.restored) return false;
    this.cleanups.push(() => node.parentNode?.removeChild(node));
    return true;
  }

  addCleanup(cleanup: Cleanup): boolean {
    if (this.restored) return false;
    this.cleanups.push(cleanup);
    return true;
  }

  restore(): void {
    if (this.restored) return;
    this.restored = true;

    for (let index = this.cleanups.length - 1; index >= 0; index -= 1) {
      try {
        this.cleanups[index]?.();
      } catch {
        // One detached or hostile node must not prevent restoration elsewhere.
      }
    }

    this.cleanups = [];
  }
}
