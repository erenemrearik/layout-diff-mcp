import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { withContext } from "./browser.js";
import {
  contextOptions,
  openForCapture,
  screenshotOptions,
  type CaptureOptions,
} from "./capture.js";
import { locate } from "./page.js";
import { projectPath } from "./project.js";

/** The longest side that the WebP format allows. */
const MAX_WEBP_SIDE = 16_383;

export interface ElementOptions extends Omit<CaptureOptions, "method"> {
  selector: string;
}

/** Readable, and different for selectors that only differ in their punctuation. */
function fileName(url: string, selector: string, viewport: string): string {
  const readable = selector.replace(/[^\w-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  const hash = createHash("sha256").update(`${url}\n${selector}`).digest("hex").slice(0, 6);
  return `${[readable, hash, viewport].filter(Boolean).join("-")}.webp`;
}

export async function captureElement(
  options: ElementOptions,
): Promise<{ text: string; images: string[] }> {
  const { url, selector, viewport, waitFor, mask } = options;
  return withContext(contextOptions(viewport), async (context) => {
    const page = await openForCapture(context, url, waitFor);
    const matches = locate(page, selector);
    const visible = matches.filter({ visible: true });
    const [matchCount, visibleCount] = [await matches.count(), await visible.count()];
    if (matchCount === 0) throw new Error(`no element matches ${selector} on ${page.url()}`);
    if (visibleCount === 0) throw new Error(`${selector} is not visible on ${page.url()}`);

    const element = visible.first();
    const box = await element.boundingBox();
    if (box && box.height > viewport.height) {
      // Playwright would also enlarge the window, but its way takes half a minute on long pages.
      // The width stays, because it decides which layout the page uses.
      await page.setViewportSize({ width: viewport.width, height: Math.ceil(box.height) + 1 });
    }
    const image = await element.screenshot(screenshotOptions(page, mask));
    const file = projectPath(".layout-diff", "captures", fileName(url, selector, viewport.name));
    await mkdir(path.dirname(file), { recursive: true });
    await sharp(image, { limitInputPixels: false })
      .resize({ width: MAX_WEBP_SIDE, height: MAX_WEBP_SIDE, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 90 })
      .toFile(file);

    const summary: Record<string, unknown> = {
      status: "saved",
      viewport: viewport.name,
      image: file,
      box: box && [box.x, box.y, box.width, box.height].map(Math.round),
    };
    if (visibleCount > 1) summary.note = `first of ${visibleCount} visible matches`;
    return { text: JSON.stringify(summary), images: [file] };
  });
}
