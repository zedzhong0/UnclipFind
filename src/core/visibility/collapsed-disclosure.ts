/** A CSS disclosure can retain text rectangles behind a zero-sized overflow box. */
export function hasCollapsedDisclosureGeometry(
  element: Element,
  style: CSSStyleDeclaration,
): boolean {
  if (style.display === "inline" || style.display === "contents" || style.display === "none")
    return false;
  return (
    ((style.overflowY === "hidden" || style.overflowY === "clip") &&
      element.clientHeight === 0 &&
      element.scrollHeight > 0) ||
    ((style.overflowX === "hidden" || style.overflowX === "clip") &&
      element.clientWidth === 0 &&
      element.scrollWidth > 0)
  );
}

export function isCollapsedDisclosurePanel(element: Element, style: CSSStyleDeclaration): boolean {
  if (!element.id || !hasCollapsedDisclosureGeometry(element, style)) return false;
  const root = element.getRootNode();
  if (!(root instanceof Document || root instanceof ShadowRoot)) return false;
  for (const owner of root.querySelectorAll('[aria-expanded="false" i][aria-controls]')) {
    if (owner.getAttribute("aria-controls")?.split(/\s+/u).includes(element.id)) return true;
  }
  return false;
}
