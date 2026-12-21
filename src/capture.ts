import { errors, type Page } from "playwright";
import sharp from "sharp";
import { withContext } from "./browser.js";
import { openPage, type Viewport, type WaitFor } from "./page.js";

/** Stops pages that load more content on every scroll. */
const MAX_SCROLL_STEPS = 30;
const IMAGE_TIMEOUT_MS = 5_000;
const FULL_PAGE_TIMEOUT_MS = 10_000;
/** Keeps a decoded screenshot of a wide page at about 300 MB. */
const MAX_TILED_HEIGHT = 50_000;

export interface CaptureOptions {
  url: string;
  viewport: Viewport;
  waitFor: WaitFor;
  mask: string[];
  /** Chromium cannot take some very long pages in one piece; those are put together from tiles. */
  method?: "full" | "tiles";
}

export interface Screenshot {
  image: Buffer;
  browser: string;
  method: "full" | "tiles";
}

/**
 * Full-page screenshots skip images that only load once they are scrolled into view. Playwright's
 * networkidle cannot wait for them, because it counts as reached after the first load.
 */
async function loadLazyImages(page: Page): Promise<void> {
  await page.evaluate(
    async ({ maxSteps, timeout }) => {
      const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      let reached = innerHeight;
      for (let step = 1; step <= maxSteps && reached < document.documentElement.scrollHeight; step++) {
        scrollTo({ top: step * innerHeight, behavior: "instant" });
        await pause(50);
        reached = scrollY + innerHeight;
      }
      scrollTo({ top: 0, behavior: "instant" });
      const pending = [...document.images].filter(
        (image) => !image.complete && image.getBoundingClientRect().top < reached,
      );
      const loaded = pending.map(
        (image) =>
          new Promise((resolve) => {
            image.addEventListener("load", resolve);
            image.addEventListener("error", resolve);
          }),
      );
      await Promise.race([Promise.all(loaded), pause(timeout)]);
    },
    { maxSteps: MAX_SCROLL_STEPS, timeout: IMAGE_TIMEOUT_MS },
  );
}

function screenshotOptions(page: Page, mask: string[]) {
  return {
    animations: "disabled",
    caret: "hide",
    scale: "css",
    mask: mask.map((selector) => page.locator(selector)),
  } as const;
}

async function captureTiles(page: Page, viewport: Viewport, mask: string[]): Promise<Buffer> {
  const tiles: { input: Buffer; left: number; top: number }[] = [];
  const pageHeight = await page.evaluate(() => document.documentElement.scrollHeight);
  const height = Math.max(viewport.height, Math.min(pageHeight, MAX_TILED_HEIGHT));
  for (let y = 0; y < height; y += viewport.height) {
    const top = await page.evaluate((target) => {
      scrollTo({ top: target, behavior: "instant" });
      return scrollY;
    }, Math.min(y, height - viewport.height));
    tiles.push({ input: await page.screenshot(screenshotOptions(page, mask)), left: 0, top });
    if (y === 0) {
      // A fixed or sticky header would otherwise show up again in every tile.
      await page.evaluate(() => {
        for (const element of document.querySelectorAll<HTMLElement>("body *")) {
          if (/fixed|sticky/.test(getComputedStyle(element).position)) {
            element.style.setProperty("visibility", "hidden", "important");
          }
        }
      });
    }
  }
  await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
  return sharp({
    create: { width: viewport.width, height, channels: 3, background: "white" },
    limitInputPixels: false,
  })
    .composite(tiles)
    .png()
    .toBuffer();
}

/** Returns nothing if the page is too long for Chromium to take in one piece. */
async function captureFull(page: Page, mask: string[]): Promise<Buffer | undefined> {
  try {
    return await page.screenshot({
      ...screenshotOptions(page, mask),
      fullPage: true,
      timeout: FULL_PAGE_TIMEOUT_MS,
    });
  } catch (error) {
    if (error instanceof errors.TimeoutError) return undefined;
    if (error instanceof Error && error.message.includes("dimensions are too large")) return undefined;
    throw error;
  }
}

/**
 * Takes a full-page PNG under fixed conditions, so that two of the same page are comparable, and
 * passes it to `use` while the page is still open.
 */
export async function capturePage<T>(
  options: CaptureOptions,
  use: (screenshot: Screenshot, page: Page) => Promise<T>,
): Promise<T> {
  const { url, viewport, waitFor, mask, method = "full" } = options;
  const { width, height } = viewport;
  const result = await withContext(
    { viewport: { width, height }, deviceScaleFactor: 1, reducedMotion: "reduce" },
    async (context) => {
      const page = await context.newPage();
      const response = await openPage(page, url, waitFor);
      // Comparing with an error page would only mislead.
      if (response && response.status() >= 400) {
        throw new Error(`${url} answered with status ${response.status()}`);
      }
      await loadLazyImages(page);
      const image =
        method === "tiles"
          ? await captureTiles(page, viewport, mask)
          : await captureFull(page, mask);
      if (!image) return undefined;
      const browser = `chromium ${context.browser()?.version() ?? "unknown"}`;
      return { value: await use({ image, browser, method }, page) };
    },
  );
  // The failed attempt leaves the page unresponsive, so the tiles need a new one.
  return result ? result.value : capturePage({ ...options, method: "tiles" }, use);
}
