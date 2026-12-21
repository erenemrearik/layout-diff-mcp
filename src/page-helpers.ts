/** Functions for code that runs inside the page, available there as `layoutDiff`. */
export interface PageHelpers {
  /** All elements, including those inside open shadow roots. */
  elements(): Element[];
  /** The parent as rendered, which crosses shadow roots and slots. */
  parentOf(element: Element): Element | null;
  selectorFor(element: Element): string;
}

/** Runs inside the page through `page.evaluate`, so it cannot use anything declared outside. */
export function installPageHelpers(): void {
  const shadowHost = (element: Element) => {
    const scope = element.getRootNode();
    return scope instanceof ShadowRoot ? scope.host : null;
  };

  function collect(scope: Document | ShadowRoot): Element[] {
    return [...scope.querySelectorAll("*")].flatMap((element) =>
      element.shadowRoot ? [element, ...collect(element.shadowRoot)] : [element],
    );
  }

  function selectorFor(element: Element): string {
    const host = shadowHost(element);
    const selector = selectorWithin(element.getRootNode() as Document | ShadowRoot, element);
    return host ? `${selectorFor(host)} >>> ${selector}` : selector;
  }

  /** Shortest readable selector, leaving out ids and class names that would need escaping. */
  function selectorWithin(scope: Document | ShadowRoot, element: Element): string {
    const isPlain = (name: string) => /^[a-z_][\w-]*$/i.test(name);
    const isUnique = (selector: string) => scope.querySelectorAll(selector).length === 1;
    const shorten = (parts: string[]) => withoutMiddle(parts, isUnique);
    const root = document.documentElement;
    const parts: string[] = [];
    for (let node: Element | null = element; node && node !== root; node = node.parentElement) {
      if (isPlain(node.id) && isUnique(`#${node.id}`)) return shorten([`#${node.id}`, ...parts]);

      const classes = [...node.classList].filter(isPlain).slice(0, 2);
      let part = [CSS.escape(node.localName), ...classes].join(".");
      if (isUnique([part, ...parts].join(" > "))) return shorten([part, ...parts]);

      const type = node.localName;
      const siblings = [...(node.parentElement?.children ?? [])].filter(
        (sibling) => sibling.localName === type,
      );
      if (siblings.length > 1) part += `:nth-of-type(${siblings.indexOf(node) + 1})`;
      parts.unshift(part);
      if (isUnique(parts.join(" > "))) return shorten(parts);
    }
    return shorten(parts);
  }

  /** Deeply nested elements get long paths, so leave out the steps that are not needed. */
  function withoutMiddle(parts: string[], isUnique: (selector: string) => boolean): string {
    // Each step holds its own combinator: a space once the step before it is gone.
    let steps = parts.map((part, index) => (index ? ` > ${part}` : part));
    for (let index = steps.length - 2; index > 0; index--) {
      const shorter = steps.toSpliced(index, 2, steps[index + 1]!.replace(/^ > /, " "));
      if (isUnique(shorter.join(""))) steps = shorter;
    }
    return steps.join("");
  }

  const helpers: PageHelpers = {
    elements: () => collect(document),
    parentOf: (element) => element.assignedSlot ?? element.parentElement ?? shadowHost(element),
    selectorFor,
  };
  Object.assign(globalThis, { layoutDiff: helpers });
}
