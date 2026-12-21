import type axeCore from "axe-core";
import type { Issue } from "./audit.js";
import type { PageHelpers } from "./page-helpers.js";

/** Defined in the page by the axe-core script that the caller adds first. */
declare const axe: typeof axeCore;
/** Defined in the page by `installPageHelpers`. */
declare const layoutDiff: PageHelpers;

export interface LayoutReport {
  issues: Issue[];
  /** Lets the caller drop the network error that describes the same broken image. */
  brokenImageUrls: string[];
}

/**
 * Runs inside the page through `page.evaluate`, so it can only use its arguments and browser
 * APIs, not anything imported or declared outside the function.
 */
export async function inspectLayout({ touch }: { touch: boolean }): Promise<LayoutReport> {
  const MAX_NAMED = 3;
  // Keeps the whole list within the length limit that the caller applies to a detail.
  const MAX_NAMES_LENGTH = 130;
  const issues: Issue[] = [];
  const root = document.documentElement;

  const { parentOf, selectorFor } = layoutDiff;
  const elements = layoutDiff.elements();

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
      for (let node = parentOf(element); node && node !== document.body; node = parentOf(node)) {
        if (getComputedStyle(node).overflowX !== "visible") return true;
      }
      return false;
    };
    const candidates = elements.filter(
      (element) => document.body !== element && root !== element && isVisible(element) && !isContained(element),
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
        !(parentOf(element) !== document.body && boxExcess(parentOf(element)!) > 1),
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
    const broken = elements.filter(
      (image): image is HTMLImageElement =>
        image instanceof HTMLImageElement &&
        image.hasAttribute("src") && image.complete && image.naturalWidth === 0,
    );
    for (const image of broken) {
      const source = image.currentSrc || image.src || "empty src";
      issues.push({
        severity: "critical",
        type: "broken-image",
        detail: `${selectorFor(image)} ${source.startsWith("data:") ? "data: URL" : source}`,
      });
    }

    return broken.map((image) => image.currentSrc || image.src);
  }

  async function checkAccessibility(): Promise<Set<Element>> {
    const { violations } = await axe.run(document, {
      runOnly: [
        "image-alt",
        "input-image-alt",
        "button-name",
        "link-name",
        "label",
        "select-name",
        "color-contrast",
        ...(touch ? ["target-size"] : []),
      ],
      resultTypes: ["violations"],
      elementRef: true,
      selectors: false,
      iframes: false,
      // Otherwise axe downloads the page's stylesheets again.
      preload: false,
    });
    for (const { help, nodes } of violations) {
      issues.push({
        severity: "warning",
        type: "accessibility",
        detail: `${nodes.length}x ${help}: ${nameSome(nodes.map((node) => node.element!))}`,
      });
    }
    const targetSize = violations.find((violation) => violation.id === "target-size");
    return new Set(targetSize?.nodes.map((node) => node.element!));
  }

  /** The stricter 44px that touch guidelines recommend; `reported` already failed the WCAG minimum. */
  function checkTapTargets(reported: Set<Element>): void {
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
    const controls = elements.filter(
      (element): element is HTMLElement =>
        element.matches(
          'a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="link"]',
        ) &&
        isVisible(element) &&
        !element.matches(":disabled"),
    );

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

    const small = controls
      .filter((element) => !reported.has(element) && !isExempt(element))
      .map(measure)
      // Leaves out content that only screen readers get, which is 1px or off the page.
      .filter(
        (target) =>
          isUnder(target, 44) &&
          width(target) > 1 &&
          height(target) > 1 &&
          target.right + scrollX > 0 &&
          target.bottom + scrollY > 0,
      );
    if (!small.length) return;
    const sizes = new Map<Element, string>(
      small.map((target) => [
        target.element,
        `${Math.round(width(target))}x${Math.round(height(target))}`,
      ]),
    );
    const names = nameSome(
      [...sizes.keys()],
      (element) => `${selectorFor(element)} (${sizes.get(element)})`,
    );
    issues.push({
      severity: "warning",
      type: "tap-target",
      detail: `${small.length} under the recommended 44px: ${names}`,
    });
  }

  checkOverflow();
  const brokenImageUrls = checkImages();
  const failedTargets = await checkAccessibility();
  if (touch) checkTapTargets(failedTargets);
  return { issues, brokenImageUrls };
}
