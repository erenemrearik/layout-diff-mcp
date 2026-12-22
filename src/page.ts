import type { Locator, Page, Response } from "playwright";

export const NAVIGATION_TIMEOUT_MS = 30_000;
const NETWORK_IDLE_TIMEOUT_MS = 5_000;

export type WaitFor = "networkidle" | "load";

export interface Viewport {
  name: string;
  width: number;
  height: number;
}

export const DEFAULT_VIEWPORTS = ["mobile:390x844", "desktop:1440x900"];

export function parseViewport(value: string): Viewport {
  const match = /^([\w-]+):(\d+)x(\d+)$/.exec(value);
  if (!match) throw new Error(`Invalid viewport "${value}", expected name:WIDTHxHEIGHT`);
  return { name: match[1]!, width: Number(match[2]), height: Number(match[3]) };
}

/** Finds elements by CSS selector, including the ones with `>>>` that the tools report. */
export function locate(page: Page, selector: string): Locator {
  // Playwright writes a step into a shadow root as `>>`.
  return page.locator(selector.replaceAll(" >>> ", " >> "));
}

export async function openPage(page: Page, url: string, waitFor: WaitFor): Promise<Response | null> {
  const response = await page.goto(url, { waitUntil: "load", timeout: NAVIGATION_TIMEOUT_MS });
  if (waitFor === "networkidle") {
    // Pages that poll never go idle, so this only gives late activity a chance to finish.
    await page
      .waitForLoadState("networkidle", { timeout: NETWORK_IDLE_TIMEOUT_MS })
      .catch(() => undefined);
  }
  return response;
}
