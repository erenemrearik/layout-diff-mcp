import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { errors, type Page } from "playwright";
import { withContext } from "./browser.js";
import { openPage, type Viewport, type WaitFor } from "./page.js";

/** Stops pages that load more content on every scroll. */
const MAX_SCROLL_STEPS = 30;
const IMAGE_TIMEOUT_MS = 5_000;
const SCREENSHOT_TIMEOUT_MS = 20_000;

/** What a later comparison needs to take the same screenshot again. */
export interface BaselineInfo {
  url: string;
  viewport: Viewport;
  waitFor: WaitFor;
  mask: string[];
  browser: string;
  savedAt: string;
}

export interface CaptureOptions {
  url: string;
  viewport: Viewport;
  waitFor: WaitFor;
  mask: string[];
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

/** Takes a full-page PNG under fixed conditions, so that two of the same page are comparable. */
export async function capturePage(
  options: CaptureOptions,
): Promise<{ image: Buffer; browser: string }> {
  const { url, viewport, waitFor, mask } = options;
  const { width, height } = viewport;
  return withContext(
    { viewport: { width, height }, deviceScaleFactor: 1, reducedMotion: "reduce" },
    async (context) => {
      const page = await context.newPage();
      const response = await openPage(page, url, waitFor);
      // An error page would make a baseline that every later comparison is wrong about.
      if (response && response.status() >= 400) {
        throw new Error(`${url} answered with status ${response.status()}`);
      }
      await loadLazyImages(page);
      const screenshot = page.screenshot({
        fullPage: true,
        timeout: SCREENSHOT_TIMEOUT_MS,
        animations: "disabled",
        caret: "hide",
        scale: "css",
        mask: mask.map((selector) => page.locator(selector)),
      });
      const image = await screenshot.catch((error: unknown) => {
        // Seen on very long pages with a lot of content, where waiting longer does not help.
        if (!(error instanceof errors.TimeoutError)) throw error;
        throw new Error(`Chromium could not take a full-page screenshot of ${url}; the page may be too long`);
      });
      return { image, browser: `chromium ${context.browser()?.version() ?? "unknown"}` };
    },
  );
}

export function baselinePath(name: string, viewport: Viewport): string {
  return path.resolve(".layout-diff", "baselines", name, `${viewport.name}.png`);
}

export interface SaveOptions extends Omit<CaptureOptions, "viewport"> {
  name: string;
  viewports: Viewport[];
  overwrite: boolean;
}

export async function saveBaseline(options: SaveOptions): Promise<string> {
  const { name, viewports, overwrite, ...capture } = options;
  const targets = viewports.map((viewport) => ({ viewport, file: baselinePath(name, viewport) }));
  const existing = targets.filter(({ file }) => existsSync(file));
  if (existing.length && !overwrite) {
    const names = existing.map(({ viewport }) => viewport.name).join(", ");
    throw new Error(
      `baseline "${name}" already exists for ${names}; pass overwrite: true to replace it with the current page`,
    );
  }

  // Write only once every capture has worked, so a failure cannot leave a mixed baseline.
  const captures = await Promise.all(
    targets.map(async (target) => ({
      ...target,
      ...(await capturePage({ ...capture, viewport: target.viewport })),
    })),
  );
  for (const { file, image, viewport, browser } of captures) {
    const info: BaselineInfo = { ...capture, viewport, browser, savedAt: new Date().toISOString() };
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, image);
    await writeFile(file.replace(/\.png$/, ".json"), `${JSON.stringify(info, null, 2)}\n`);
  }
  return JSON.stringify({ status: "saved", name, files: targets.map(({ file }) => file) });
}
