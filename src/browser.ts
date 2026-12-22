import { createRequire } from "node:module";
import { chromium, type Browser, type BrowserContext, type BrowserContextOptions } from "playwright";

const IDLE_CLOSE_MS = 60_000;

let launching: Promise<Browser> | undefined;
let activeContexts = 0;
let idleTimer: NodeJS.Timeout | undefined;

async function launch(): Promise<Browser> {
  try {
    return await chromium.launch();
  } catch (error) {
    if (error instanceof Error && error.message.includes("Executable doesn't exist")) {
      // Every Playwright version needs its own Chromium build, so the latest one may not fit.
      const { version } = createRequire(import.meta.url)("playwright/package.json") as {
        version: string;
      };
      throw new Error(`Chromium is not installed. Run: npx -y playwright@${version} install chromium`);
    }
    throw error;
  }
}

function sharedBrowser(): Promise<Browser> {
  if (launching) return launching;
  const current = launch();
  launching = current;
  // After a crash or failed launch the next call starts over. An old browser that is still
  // closing must not clear its replacement, which would then never be closed.
  const forget = () => {
    if (launching === current) launching = undefined;
  };
  current.then((browser) => browser.on("disconnected", forget), forget);
  return current;
}

/** Runs `use` in a fresh context of the shared browser, which closes after a minute without use. */
export async function withContext<T>(
  options: BrowserContextOptions,
  use: (context: BrowserContext) => Promise<T>,
): Promise<T> {
  clearTimeout(idleTimer);
  activeContexts++;
  try {
    const browser = await sharedBrowser();
    const context = await browser.newContext(options);
    try {
      return await use(context);
    } finally {
      await context.close();
    }
  } finally {
    activeContexts--;
    if (activeContexts === 0) {
      idleTimer = setTimeout(() => void closeBrowser(), IDLE_CLOSE_MS);
      idleTimer.unref();
    }
  }
}

export async function closeBrowser(): Promise<void> {
  clearTimeout(idleTimer);
  const current = launching;
  launching = undefined;
  const browser = await current?.catch(() => undefined);
  await browser?.close();
}
