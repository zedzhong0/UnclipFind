import { MutationJournal } from "../mutations";
import { getComposedParent, getRangeTextElements, isClosedDetailsContent } from "../visibility";
import {
  hasCollapsedDisclosureGeometry,
  isCollapsedDisclosurePanel,
} from "../visibility/collapsed-disclosure";

const MAX_EXPOSED_ELEMENTS = 2_000;
const UNSAFE_ROLES = new Set([
  "alertdialog",
  "combobox",
  "dialog",
  "grid",
  "listbox",
  "menu",
  "menubar",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "tree",
  "treegrid",
  "treeitem",
]);
const SELECTED_CONTROL_ROLES = new Set([
  "button",
  "checkbox",
  "link",
  "option",
  "radio",
  "slider",
  "spinbutton",
  "switch",
  "tab",
  "textbox",
]);
const SENSITIVE_AUTOCOMPLETE = new Set([
  "cc-additional-name",
  "cc-csc",
  "cc-exp",
  "cc-exp-month",
  "cc-exp-year",
  "cc-family-name",
  "cc-given-name",
  "cc-name",
  "cc-number",
  "cc-type",
  "current-password",
  "new-password",
  "one-time-code",
  "transaction-amount",
  "transaction-currency",
  "username",
  "webauthn",
]);
const SENSITIVE_FORM_MARKERS =
  /(?:^|[^a-z0-9])(auth(?:entication)?|credentials?|log-?in|mfa|otp|passkey|password|sign-?in|sign-?up|two-?factor)(?:$|[^a-z0-9])/iu;

type RelationshipRoot = Document | ShadowRoot;

interface HiddenBlocker {
  readonly element: Element;
  openDetails: boolean;
  removeHidden: boolean;
  resetDisplay: boolean;
  resetVisibility: boolean;
  resetContentVisibility: boolean;
  resetAriaHidden: boolean;
}

interface RevealPlan {
  readonly origins: Element[];
  readonly blockers: HiddenBlocker[];
  readonly relationships: Array<readonly [target: Element, controller: Element]>;
  readonly relationshipOnlyTargets: Element[];
}

export interface ActiveHiddenReveal {
  readonly shadowRoots: Set<ShadowRoot>;
  isSafe(): boolean;
}

function roles(element: Element): string[] {
  return (element.getAttribute("role") ?? "").trim().toLowerCase().split(/\s+/u).filter(Boolean);
}

function truthyAttribute(element: Element, name: string): boolean {
  const value = element.getAttribute(name);
  return value !== null && value.trim().toLowerCase() !== "false";
}

function isUninspectableCustomElement(element: Element): boolean {
  const isCustomHost = element.localName.includes("-") || element.hasAttribute("is");
  return isCustomHost && element.shadowRoot === null;
}

function isSensitiveField(element: Element): boolean {
  const type = (element.getAttribute("type") ?? "text").trim().toLowerCase();
  if (element.localName === "input" && type === "password") return true;
  const autocomplete = (element.getAttribute("autocomplete") ?? "")
    .trim()
    .toLowerCase()
    .split(/\s+/u);
  return autocomplete.some((token) => SENSITIVE_AUTOCOMPLETE.has(token));
}

function isSensitiveForm(form: Element): boolean {
  if (Array.from(form.querySelectorAll("input, textarea, select")).some(isSensitiveField)) {
    return true;
  }
  const markerText = [
    form.id,
    form.getAttribute("class") ?? "",
    form.getAttribute("name") ?? "",
    form.getAttribute("action") ?? "",
    form.getAttribute("aria-label") ?? "",
  ]
    .join(" ")
    .replace(/([a-z0-9])([A-Z])/gu, "$1 $2");
  return SENSITIVE_FORM_MARKERS.test(markerText);
}

function isUnsafeSurface(element: Element): boolean {
  if (["dialog", "embed", "iframe", "menu", "object"].includes(element.localName)) return true;
  if (element.hasAttribute("inert") || element.hasAttribute("popover")) return true;
  if (isUninspectableCustomElement(element)) return true;
  if (truthyAttribute(element, "aria-modal")) return true;
  if (roles(element).some((role) => UNSAFE_ROLES.has(role)) || isSensitiveField(element)) {
    return true;
  }
  if (element.localName === "form" && isSensitiveForm(element)) return true;
  const popup = element.getAttribute("aria-haspopup")?.trim().toLowerCase();
  if (popup && popup !== "false") return true;
  return element.hasAttribute("popovertarget") || element.hasAttribute("popovertargetaction");
}

function isSelectedControl(element: Element): boolean {
  if (["button", "input", "option", "select", "textarea"].includes(element.localName)) return true;
  if (element.localName === "a" && element.hasAttribute("href")) return true;
  if (element.hasAttribute("contenteditable")) return true;
  return roles(element).some((role) => SELECTED_CONTROL_ROLES.has(role));
}

function composedChain(element: Element): Element[] {
  const chain: Element[] = [];
  for (let current: Element | null = element; current; current = getComposedParent(current)) {
    chain.push(current);
  }
  return chain;
}

function orderedAncestors(origins: readonly Element[]): Element[] {
  const result: Element[] = [];
  const seen = new Set<Element>();
  for (const origin of origins) {
    for (const element of composedChain(origin).reverse()) {
      if (seen.has(element)) continue;
      seen.add(element);
      result.push(element);
    }
  }
  return result;
}

function rememberShadowRoot(node: Node, shadowRoots?: Set<ShadowRoot>): void {
  if (shadowRoots && node instanceof ShadowRoot) shadowRoots.add(node);
}

function subtreeIsSafeToExpose(root: Element, shadowRoots?: Set<ShadowRoot>): boolean {
  const pending = [root];
  const queued = new Set<Element>([root]);
  rememberShadowRoot(root.getRootNode(), shadowRoots);
  const enqueue = (children: Iterable<Element>): boolean => {
    for (const child of children) {
      if (queued.has(child)) continue;
      if (queued.size >= MAX_EXPOSED_ELEMENTS) return false;
      queued.add(child);
      pending.push(child);
    }
    return true;
  };
  while (pending.length > 0) {
    const element = pending.pop();
    if (!element || isUnsafeSurface(element)) return false;
    if (!enqueue(element.children)) return false;
    if (element.shadowRoot) {
      shadowRoots?.add(element.shadowRoot);
      if (!enqueue(element.shadowRoot.children)) return false;
    }
    if (
      element.localName === "slot" &&
      "assignedElements" in element &&
      !enqueue((element as HTMLSlotElement).assignedElements({ flatten: true }))
    ) {
      return false;
    }
  }
  return true;
}

function contentVisibility(style: CSSStyleDeclaration): string {
  return (
    style.getPropertyValue("content-visibility") ||
    (style as CSSStyleDeclaration & { contentVisibility?: string }).contentVisibility ||
    ""
  )
    .trim()
    .toLowerCase();
}

function relationshipRoot(element: Element): RelationshipRoot | null {
  const root = element.getRootNode();
  return root instanceof Document || root instanceof ShadowRoot ? root : null;
}

function controlledIds(element: Element): string[] {
  return (element.getAttribute("aria-controls") ?? "").trim().split(/\s+/u).filter(Boolean);
}

function controllerIsRendered(controller: Element): boolean {
  const view = controller.ownerDocument.defaultView;
  if (!view) return false;
  const ownVisibility = view.getComputedStyle(controller).visibility;
  if (ownVisibility === "hidden" || ownVisibility === "collapse") return false;
  for (const element of composedChain(controller)) {
    if (element.hasAttribute("hidden") || element.hasAttribute("inert")) return false;
    if (isClosedDetailsContent(element, [controller])) {
      return false;
    }
    const style = view.getComputedStyle(element);
    if (style.display === "none" || contentVisibility(style) === "hidden") return false;
    if (Number.parseFloat(style.opacity) === 0) return false;
  }
  return true;
}

/** Returns null for no relationship and false for a relevant but unsafe/ambiguous one. */
function controllerFor(
  target: Element,
  expectedExpanded: "false" | "true" = "false",
): Element | null | false {
  const id = target.id;
  if (!id) return null;
  const root = relationshipRoot(target);
  if (!root) return false;
  const controllers = Array.from(root.querySelectorAll("[aria-controls]")).filter((element) =>
    controlledIds(element).includes(id),
  );
  if (controllers.length === 0) return null;
  const idOwners = Array.from(root.querySelectorAll("[id]")).filter((element) => element.id === id);
  if (idOwners.length !== 1 || controllers.length !== 1) return false;
  const controller = controllers[0];
  if (!controller) return false;
  if (controller.localName !== "button" && !roles(controller).includes("button")) return false;
  if (controller.matches(":disabled,[disabled]") || truthyAttribute(controller, "aria-disabled")) {
    return false;
  }
  if (controlledIds(controller).length !== 1) return false;
  if (controller.getAttribute("aria-expanded")?.trim().toLowerCase() !== expectedExpanded) {
    return false;
  }
  if (controller.getRootNode() !== root || target.contains(controller)) return false;
  if (isUnsafeSurface(controller) || !controllerIsRendered(controller)) return false;
  for (const ancestor of composedChain(controller)) {
    if (ancestor !== controller && (isUnsafeSurface(ancestor) || isSelectedControl(ancestor))) {
      return false;
    }
  }
  return controller;
}

function addBlocker(blockers: Map<Element, HiddenBlocker>, element: Element): HiddenBlocker {
  let blocker = blockers.get(element);
  if (!blocker) {
    blocker = {
      element,
      openDetails: false,
      removeHidden: false,
      resetDisplay: false,
      resetVisibility: false,
      resetContentVisibility: false,
      resetAriaHidden: false,
    };
    blockers.set(element, blocker);
  }
  return blocker;
}

function buildPlan(range: Range): RevealPlan | null {
  if (range.collapsed || !range.startContainer.isConnected || !range.endContainer.isConnected) {
    return null;
  }
  const ownerDocument = range.startContainer.ownerDocument;
  if (!ownerDocument || ownerDocument !== range.endContainer.ownerDocument) return null;
  if (range.startContainer.getRootNode() !== range.endContainer.getRootNode()) return null;
  const origins = getRangeTextElements(range);
  const view = ownerDocument.defaultView;
  if (!view || origins.length === 0) return null;
  const ancestors = orderedAncestors(origins);
  for (const element of ancestors) {
    if (isUnsafeSurface(element) || isSelectedControl(element)) return null;
  }

  const blockers = new Map<Element, HiddenBlocker>();
  const controllers = new Map<Element, Element>();
  const relationshipOnlyTargets: Element[] = [];
  const documentElement = ownerDocument.documentElement;
  const body = ownerDocument.body;

  for (const element of ancestors) {
    const style = view.getComputedStyle(element);
    if (Number.parseFloat(style.opacity) === 0) return null;
    const closedDetails = isClosedDetailsContent(element, origins);
    if (closedDetails && element.hasAttribute("name")) return null;
    const displayNone = style.display === "none";
    const contentHidden = contentVisibility(style) === "hidden";
    const hiddenValue = element.getAttribute("hidden")?.trim().toLowerCase();
    const hidden =
      hiddenValue !== undefined &&
      (displayNone || (hiddenValue === "until-found" && contentHidden));
    const directlyHidden = closedDetails || hidden || displayNone || contentHidden;

    if (directlyHidden) {
      if (element === documentElement || element === body || !subtreeIsSafeToExpose(element)) {
        return null;
      }
      const blocker = addBlocker(blockers, element);
      blocker.openDetails ||= closedDetails;
      blocker.removeHidden ||= hidden;
      blocker.resetDisplay ||= displayNone;
      blocker.resetContentVisibility ||= contentHidden;
      blocker.resetAriaHidden ||= element.getAttribute("aria-hidden") === "true";
      continue;
    }

    if (!isCollapsedDisclosurePanel(element, style)) continue;
    const controller = controllerFor(element);
    if (!controller || !subtreeIsSafeToExpose(element)) return null;
    controllers.set(element, controller);
    relationshipOnlyTargets.push(element);
    const blocker = addBlocker(blockers, element);
    blocker.resetAriaHidden ||= element.getAttribute("aria-hidden") === "true";
  }

  // Visibility is inherited, but a descendant may explicitly opt back in.
  // Validate any controlled hidden owner before applying the narrow fallback
  // to the actual text containers.
  const hiddenOrigins = origins.filter((origin) => {
    const visibility = view.getComputedStyle(origin).visibility;
    return visibility === "hidden" || visibility === "collapse";
  });
  for (const element of ancestors) {
    if (!hiddenOrigins.some((origin) => composedChain(origin).includes(element))) continue;
    const visibility = view.getComputedStyle(element).visibility;
    if (visibility !== "hidden" && visibility !== "collapse") continue;
    const controller = controllerFor(element);
    if (controller === false) return null;
    if (!controller) continue;
    if (element === documentElement || element === body || !subtreeIsSafeToExpose(element)) {
      return null;
    }
    controllers.set(element, controller);
    const blocker = addBlocker(blockers, element);
    blocker.resetVisibility = true;
    blocker.resetAriaHidden ||= element.getAttribute("aria-hidden") === "true";
  }

  for (const origin of hiddenOrigins) {
    if (origin === documentElement || origin === body || !subtreeIsSafeToExpose(origin))
      return null;
    const blocker = addBlocker(blockers, origin);
    blocker.resetVisibility = true;
    blocker.resetAriaHidden ||= origin.getAttribute("aria-hidden") === "true";
  }

  if (blockers.size === 0) return null;
  for (const blocker of blockers.values()) {
    if (controllers.has(blocker.element)) continue;
    const controller = controllerFor(blocker.element);
    if (controller === false) return null;
    if (controller) controllers.set(blocker.element, controller);
  }

  return {
    origins,
    blockers: [...blockers.values()],
    relationships: [...controllers.entries()],
    relationshipOnlyTargets,
  };
}

function exposedPathIsSafe(element: Element): boolean {
  return composedChain(element).every(
    (ancestor) => !isUnsafeSurface(ancestor) && !isSelectedControl(ancestor),
  );
}

function activeRevealIsSafe(
  plan: RevealPlan,
  expectedRoots: ReadonlyMap<Element, Node>,
  originBlockers: ReadonlyMap<Element, readonly Element[]>,
  shadowRoots: Set<ShadowRoot>,
): boolean {
  for (const [element, expectedRoot] of expectedRoots) {
    if (!element.isConnected || element.getRootNode() !== expectedRoot) return false;
  }
  for (const origin of plan.origins) {
    if (!exposedPathIsSafe(origin)) return false;
    const originalBlockers = originBlockers.get(origin) ?? [];
    const chain = composedChain(origin);
    if (originalBlockers.some((blocker) => !chain.includes(blocker))) return false;
  }
  for (const blocker of plan.blockers) {
    if (!exposedPathIsSafe(blocker.element)) return false;
    if (blocker.openDetails && blocker.element.hasAttribute("name")) return false;
    if (!subtreeIsSafeToExpose(blocker.element, shadowRoots)) return false;
  }
  for (const [target, controller] of plan.relationships) {
    if (controllerFor(target, "true") !== controller) return false;
  }
  for (const target of plan.relationshipOnlyTargets) {
    const view = target.ownerDocument.defaultView;
    if (!view || hasCollapsedDisclosureGeometry(target, view.getComputedStyle(target))) {
      return false;
    }
  }
  return true;
}

/**
 * Reveals a hidden selected range only when all required changes are local,
 * declarative, and safely reversible. Unsafe content remains overlay-only.
 */
export function revealHiddenRange(
  range: Range,
  journal: MutationJournal,
): ActiveHiddenReveal | null {
  const plan = buildPlan(range);
  if (!plan) return null;
  const trackedElements = new Set<Element>([
    ...plan.origins,
    ...plan.blockers.map((blocker) => blocker.element),
  ]);
  for (const [target, controller] of plan.relationships) {
    trackedElements.add(target);
    trackedElements.add(controller);
  }
  const expectedRoots = new Map(
    [...trackedElements].map((element) => [element, element.getRootNode()] as const),
  );
  const originBlockers = new Map(
    plan.origins.map((origin) => {
      const chain = new Set(composedChain(origin));
      return [
        origin,
        plan.blockers.map((blocker) => blocker.element).filter((element) => chain.has(element)),
      ] as const;
    }),
  );
  const shadowRoots = new Set<ShadowRoot>();
  const revealJournal = new MutationJournal();
  const requireWrite = (written: boolean): void => {
    if (!written) throw new Error("Reveal journal rejected a write");
  };
  try {
    // Apply native and declarative ownership state first. CSS fallbacks are
    // only added if the page remains hidden after these changes, preserving
    // author layouts such as display:grid.
    for (const blocker of plan.blockers) {
      if (blocker.openDetails) {
        requireWrite(revealJournal.setAttribute(blocker.element, "open", ""));
      }
      if (blocker.removeHidden) {
        requireWrite(revealJournal.removeAttribute(blocker.element, "hidden"));
      }
    }
    for (const controller of new Set(plan.relationships.map((relationship) => relationship[1]))) {
      requireWrite(revealJournal.setAttribute(controller, "aria-expanded", "true"));
    }
    for (const blocker of plan.blockers) {
      if (blocker.resetAriaHidden) {
        requireWrite(revealJournal.setAttribute(blocker.element, "aria-hidden", "false"));
      }
    }

    for (const blocker of plan.blockers) {
      const view = blocker.element.ownerDocument.defaultView;
      if (!view) throw new Error("Hidden element is detached");
      const style = view.getComputedStyle(blocker.element);
      if (blocker.resetDisplay && style.display === "none") {
        requireWrite(revealJournal.setStyle(blocker.element, "display", "revert", "important"));
      }
      if (
        blocker.resetVisibility &&
        (style.visibility === "hidden" || style.visibility === "collapse")
      ) {
        requireWrite(revealJournal.setStyle(blocker.element, "visibility", "visible", "important"));
      }
      if (blocker.resetContentVisibility && contentVisibility(style) === "hidden") {
        requireWrite(
          revealJournal.setStyle(blocker.element, "content-visibility", "visible", "important"),
        );
      }
    }
  } catch {
    revealJournal.restore();
    return null;
  }
  const activeReveal: ActiveHiddenReveal = {
    shadowRoots,
    isSafe: () => activeRevealIsSafe(plan, expectedRoots, originBlockers, shadowRoots),
  };
  if (!activeReveal.isSafe()) {
    revealJournal.restore();
    return null;
  }
  if (!journal.addCleanup(() => revealJournal.restore())) {
    revealJournal.restore();
    return null;
  }
  return activeReveal;
}
