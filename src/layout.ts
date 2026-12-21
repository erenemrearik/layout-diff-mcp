import type { Issue } from "./audit.js";

export interface LayoutReport {
  issues: Issue[];
  /** Lets the caller drop the network error that describes the same broken image. */
  brokenImageUrls: string[];
}

/**
 * Runs inside the page through `page.evaluate`, so it can only use its arguments and browser
 * APIs, not anything imported or declared outside the function.
 */
export function inspectLayout({ touch }: { touch: boolean }): LayoutReport {
  const MAX_NAMED = 3;
  // Keeps the whole list within the length limit that the caller applies to a detail.
  const MAX_NAMES_LENGTH = 130;
  const issues: Issue[] = [];
  const root = document.documentElement;

  const isUnique = (selector: string) => document.querySelectorAll(selector).length === 1;

  /** Shortest readable selector, leaving out class names that would need escaping. */
  function selectorFor(element: Element): string {
    const parts: string[] = [];
    for (let node: Element | null = element; node && node !== root; node = node.parentElement) {
      const idSelector = `#${CSS.escape(node.id)}`;
      if (node.id && isUnique(idSelector)) return withoutMiddle([idSelector, ...parts]);

      const classes = [...node.classList].filter((name) => /^[a-z_][\w-]*$/i.test(name));
      let part = [CSS.escape(node.localName), ...classes.slice(0, 2)].join(".");
      if (isUnique([part, ...parts].join(" > "))) return withoutMiddle([part, ...parts]);

      const type = node.localName;
      const siblings = [...(node.parentElement?.children ?? [])].filter(
        (sibling) => sibling.localName === type,
      );
      if (siblings.length > 1) part += `:nth-of-type(${siblings.indexOf(node) + 1})`;
      parts.unshift(part);
      if (isUnique(parts.join(" > "))) return withoutMiddle(parts);
    }
    return withoutMiddle(parts);
  }

  /** Deeply nested elements get long paths, so leave out the steps that are not needed. */
  function withoutMiddle(parts: string[]): string {
    // Each step holds its own combinator: a space once the step before it is gone.
    let steps = parts.map((part, index) => (index ? ` > ${part}` : part));
    for (let index = steps.length - 2; index > 0; index--) {
      const shorter = steps.toSpliced(index, 2, steps[index + 1]!.replace(/^ > /, " "));
      if (isUnique(shorter.join(""))) steps = shorter;
    }
    return steps.join("");
  }

  function nameSome(elements: Element[], describe = selectorFor): string {
    const names: string[] = [];
    for (const element of elements.slice(0, MAX_NAMED)) {
      const name = describe(element);
      if (names.length && [...names, name].join(", ").length > MAX_NAMES_LENGTH) break;
      names.push(name);
    }
    if (elements.length > names.length) names.push(`+${elements.length - names.length} more`);
    return names.join(", ");
  }

  const isVisible = (element: Element) =>
    element.checkVisibility({ opacityProperty: true, visibilityProperty: true });

  function checkOverflow(): void {
    const width = root.clientWidth;
    const extra = root.scrollWidth - width;
    const cannotScroll = [root, document.body].some(
      (element) => element && /hidden|clip/.test(getComputedStyle(element).overflowX),
    );
    if (extra <= 1 || cannotScroll) return;

    const isContained = (element: Element) => {
      for (let node = element.parentElement; node && node !== document.body; node = node.parentElement) {
        if (getComputedStyle(node).overflowX !== "visible") return true;
      }
      return false;
    };
    const candidates = [...document.body.querySelectorAll("*")].filter(
      (element) => isVisible(element) && !isContained(element),
    );
    const excess = (right: number) => Math.round(right + scrollX - width);
    const boxExcess = (element: Element) => excess(element.getBoundingClientRect().right);
    // Content such as a long word sticks out of an element whose own box still fits.
    const contentExcess = (element: Element) =>
      getComputedStyle(element).overflowX === "visible" && element.scrollWidth > element.clientWidth
        ? excess(element.getBoundingClientRect().left + element.scrollWidth)
        : 0;

    // The outermost wide box is the cause; what is inside it is only wide because of it.
    const wideBoxes = candidates.filter(
      (element) =>
        getComputedStyle(element).position !== "fixed" &&
        boxExcess(element) > 1 &&
        !(element.parentElement !== document.body && boxExcess(element.parentElement!) > 1),
    );
    const wideContent = candidates.filter(
      (element) =>
        element.clientWidth > 0 &&
        contentExcess(element) > 1 &&
        ![...element.children].some((child) => contentExcess(child) > 1),
    );
    const useBoxes = wideBoxes.length > 0;
    const causes = useBoxes ? wideBoxes : wideContent;
    const measure = useBoxes ? boxExcess : contentExcess;
    causes.sort((a, b) => measure(b) - measure(a));
    const cause = causes.length
      ? nameSome(causes, (element) => `${selectorFor(element)} (+${measure(element)}px)`)
      : "cause not found";
    issues.push({
      severity: "critical",
      type: "horizontal-overflow",
      detail: `page is ${extra}px wider than the screen: ${cause}`,
    });
  }

  function checkImages(): string[] {
    const images = [...document.images];
    const broken = images.filter(
      (image) => image.hasAttribute("src") && image.complete && image.naturalWidth === 0,
    );
    for (const image of broken) {
      const source = image.currentSrc || image.src || "empty src";
      issues.push({
        severity: "critical",
        type: "broken-image",
        detail: `${selectorFor(image)} ${source.startsWith("data:") ? "data: URL" : source}`,
      });
    }

    const withoutAlt = images.filter(
      (image) =>
        isVisible(image) &&
        !image.hasAttribute("alt") &&
        !image.hasAttribute("aria-label") &&
        !image.hasAttribute("aria-labelledby") &&
        !image.closest('[aria-hidden="true"], [role="presentation"], [role="none"]'),
    );
    if (withoutAlt.length) {
      issues.push({
        severity: "warning",
        type: "missing-alt",
        detail: `${withoutAlt.length} without alt: ${nameSome(withoutAlt)}`,
      });
    }
    return broken.map((image) => image.currentSrc || image.src);
  }

  const controls = [
    ...document.querySelectorAll<HTMLElement>(
      'a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="link"]',
    ),
  ].filter((element) => isVisible(element) && !element.matches(":disabled"));

  function checkNames(): void {
    const hasName = (element: HTMLElement) => {
      const labelledBy = (element.getAttribute("aria-labelledby") ?? "").split(/\s+/);
      return [
        element.textContent,
        element.getAttribute("aria-label"),
        element.title,
        element instanceof HTMLInputElement ? element.value || element.alt : "",
        ...labelledBy.map((id) => id && document.getElementById(id)?.textContent),
        ...[...element.querySelectorAll("[alt], [aria-label], [title]")].flatMap((child) =>
          ["alt", "aria-label", "title"].map((attribute) => child.getAttribute(attribute)),
        ),
      ].some((text) => text?.trim());
    };
    const unnamed = controls.filter(
      (element) =>
        element.matches('a, button, input[type="button"], input[type="image"], [role="button"], [role="link"]') &&
        !element.closest('[aria-hidden="true"]') &&
        !hasName(element),
    );
    if (unnamed.length) {
      issues.push({
        severity: "warning",
        type: "unlabelled-control",
        detail: `${unnamed.length} without an accessible name: ${nameSome(unnamed)}`,
      });
    }
  }

  function checkTapTargets(): void {
    interface Target {
      element: HTMLElement;
      left: number;
      top: number;
      right: number;
      bottom: number;
    }
    const measure = (element: HTMLElement): Target => {
      // An inline link's own box ignores the height of an image or block inside it.
      const boxes = [element, ...element.querySelectorAll("*")]
        .map((part) => part.getBoundingClientRect())
        .filter((box) => box.width > 0 && box.height > 0);
      return {
        element,
        left: Math.min(...boxes.map((box) => box.left)),
        top: Math.min(...boxes.map((box) => box.top)),
        right: Math.max(...boxes.map((box) => box.right)),
        bottom: Math.max(...boxes.map((box) => box.bottom)),
      };
    };
    const width = (target: Target) => target.right - target.left;
    const height = (target: Target) => target.bottom - target.top;
    // Half a pixel of tolerance for fractional layout.
    const isUnder = (target: Target, size: number) =>
      width(target) < size - 0.5 || height(target) < size - 0.5;

    // WCAG exempts links within a sentence, because the line height sets their size.
    const isInSentence = (element: HTMLElement) => {
      if (getComputedStyle(element).display !== "inline") return false;
      let block = element.parentElement;
      while (block && getComputedStyle(block).display === "inline") block = block.parentElement;
      if (!block) return false;
      const ownText = [...block.querySelectorAll("a, button")].map((link) => link.textContent).join("");
      const letters = (text: string | null) => (text ?? "").replace(/[^\p{L}\p{N}]/gu, "").length;
      return letters(block.textContent) > letters(ownText);
    };
    // Tapping a label also activates its control. Browser-drawn boxes are exempt in WCAG.
    const isExempt = (element: HTMLElement) =>
      isInSentence(element) ||
      (element instanceof HTMLInputElement &&
        /^(checkbox|radio)$/.test(element.type) &&
        (getComputedStyle(element).appearance === "auto" ||
          [...(element.labels ?? [])].some((label) => !isUnder(measure(label), 24))));

    const targets = controls
      .map(measure)
      // Leaves out content that only screen readers get, which is 1px or off the page.
      .filter(
        (target) =>
          width(target) > 1 &&
          height(target) > 1 &&
          target.right + scrollX > 0 &&
          target.bottom + scrollY > 0,
      );
    const isSmall = (target: Target) => isUnder(target, 24);
    const centre = (target: Target) => ({
      x: (target.left + target.right) / 2,
      y: (target.top + target.bottom) / 2,
    });
    // WCAG 2.5.8 accepts a small target if a 24px circle around it touches no other target.
    const isCrowded = (target: Target) => {
      const { x, y } = centre(target);
      return targets.some((other) => {
        if (other === target) return false;
        if (target.element.contains(other.element) || other.element.contains(target.element)) return false;
        const dx = Math.max(other.left - x, 0, x - other.right);
        const dy = Math.max(other.top - y, 0, y - other.bottom);
        if (Math.hypot(dx, dy) < 12) return true;
        const otherCentre = centre(other);
        return isSmall(other) && Math.hypot(otherCentre.x - x, otherCentre.y - y) < 24;
      });
    };

    const checked = targets.filter((target) => !isExempt(target.element));
    const failing = checked.filter((target) => isSmall(target) && isCrowded(target));
    const tight = checked.filter((target) => isUnder(target, 44) && !failing.includes(target));
    const report = (found: Target[], rule: string) => {
      if (!found.length) return;
      const sizes = new Map(
        found.map((target) => [
          target.element as Element,
          `${Math.round(width(target))}x${Math.round(height(target))}`,
        ]),
      );
      const names = nameSome([...sizes.keys()], (element) => `${selectorFor(element)} (${sizes.get(element)})`);
      issues.push({ severity: "warning", type: "tap-target", detail: `${found.length} ${rule}: ${names}` });
    };
    report(failing, "under 24px and too close together (WCAG AA)");
    report(tight, "under the recommended 44px");
  }

  checkOverflow();
  const brokenImageUrls = checkImages();
  checkNames();
  if (touch) checkTapTargets();
  return { issues, brokenImageUrls };
}
