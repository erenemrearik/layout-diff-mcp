import type { Page } from "playwright";
import { withContext } from "./browser.js";
import { inspectLayout, type LayoutReport } from "./layout.js";

const NAVIGATION_TIMEOUT_MS = 30_000;
const NETWORK_IDLE_TIMEOUT_MS = 5_000;
const MAX_ISSUES = 20;
const MAX_DETAIL_LENGTH = 200;
/** Narrower screens are treated as touch devices. */
const TOUCH_MAX_WIDTH = 768;

/** A page cannot work without these, so a failure to load one is critical. */
const ESSENTIAL_RESOURCES = new Set(["document", "script", "stylesheet"]);

export type WaitFor = "networkidle" | "load";

export interface Viewport {
  name: string;
  width: number;
  height: number;
}

export interface Issue {
  severity: "critical" | "warning";
  type:
    | "page-error"
    | "console-error"
    | "http-error"
    | "request-failed"
    | "horizontal-overflow"
    | "broken-image"
    | "missing-alt"
    | "unlabelled-control"
    | "tap-target";
  detail: string;
}

interface PageIssue extends Issue {
  /** The request that failed, if the issue is about one. */
  url?: string;
}

interface ReportedIssue extends Issue {
  viewports: string[];
}

export function parseViewport(value: string): Viewport {
  const match = /^([\w-]+):(\d+)x(\d+)$/.exec(value);
  if (!match) throw new Error(`Invalid viewport "${value}", expected name:WIDTHxHEIGHT`);
  return { name: match[1]!, width: Number(match[2]), height: Number(match[3]) };
}

function shorten(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > MAX_DETAIL_LENGTH ? `${line.slice(0, MAX_DETAIL_LENGTH - 1)}…` : line;
}

function collectIssues(page: Page): PageIssue[] {
  const issues: PageIssue[] = [];
  const add = (severity: Issue["severity"], type: Issue["type"], detail: string, url?: string) =>
    issues.push({ severity, type, detail, url });
  const severityOf = (resourceType: string) =>
    ESSENTIAL_RESOURCES.has(resourceType) ? "critical" : "warning";

  page.on("pageerror", (error) => add("critical", "page-error", error.message));
  page.on("console", (message) => {
    // Chromium also logs failed requests to the console; the listeners below report those.
    if (message.type() === "error" && !message.text().startsWith("Failed to load resource")) {
      add("warning", "console-error", message.text());
    }
  });
  page.on("response", (response) => {
    const status = response.status();
    if (status < 400) return;
    const request = response.request();
    add(
      status >= 500 ? "critical" : severityOf(request.resourceType()),
      "http-error",
      `${status} ${request.method()} ${response.url()}`,
      response.url(),
    );
  });
  page.on("requestfailed", (request) => {
    const reason = request.failure()?.errorText ?? "failed";
    // Pages cancel their own requests in normal use.
    if (reason === "net::ERR_ABORTED") return;
    add(severityOf(request.resourceType()), "request-failed", `${reason} ${request.url()}`, request.url());
  });
  return issues;
}

async function inspect(page: Page, touch: boolean): Promise<LayoutReport> {
  try {
    return await page.evaluate(inspectLayout, { touch });
  } catch (error) {
    // A client-side redirect replaces the page while it is being inspected.
    if (!(error instanceof Error) || !error.message.includes("context was destroyed")) throw error;
    await page.waitForLoadState("load", { timeout: NAVIGATION_TIMEOUT_MS });
    return page.evaluate(inspectLayout, { touch });
  }
}

async function auditViewport(url: string, viewport: Viewport, waitFor: WaitFor): Promise<Issue[]> {
  const { width, height } = viewport;
  return withContext({ viewport: { width, height } }, async (context) => {
    const page = await context.newPage();
    const issues = collectIssues(page);
    await page.goto(url, { waitUntil: "load", timeout: NAVIGATION_TIMEOUT_MS });
    if (waitFor === "networkidle") {
      // Pages that poll never go idle, so this only gives late errors a chance to show up.
      await page
        .waitForLoadState("networkidle", { timeout: NETWORK_IDLE_TIMEOUT_MS })
        .catch(() => undefined);
    }
    const layout = await inspect(page, width < TOUCH_MAX_WIDTH);
    const brokenImages = new Set(layout.brokenImageUrls);
    return [
      ...issues.filter((issue) => !issue.url || !brokenImages.has(issue.url)),
      ...layout.issues,
    ].map(({ severity, type, detail }) => ({ severity, type, detail: shorten(detail) }));
  });
}

function mergeIssues(results: { viewport: Viewport; issues: Issue[] }[]): ReportedIssue[] {
  const merged = new Map<string, ReportedIssue>();
  for (const { viewport, issues } of results) {
    for (const issue of issues) {
      const key = `${issue.severity}|${issue.type}|${issue.detail}`;
      const known = merged.get(key);
      if (!known) merged.set(key, { ...issue, viewports: [viewport.name] });
      else if (!known.viewports.includes(viewport.name)) known.viewports.push(viewport.name);
    }
  }
  return [...merged.values()].sort(
    (a, b) => Number(b.severity === "critical") - Number(a.severity === "critical"),
  );
}

/** Valid JSON with one issue per line, so it stays readable and within the line limit. */
function formatReport(issues: ReportedIssue[]): string {
  if (issues.length === 0) return JSON.stringify({ status: "clean", issues: 0 });
  const critical = issues.filter((issue) => issue.severity === "critical").length;
  const shown = issues.slice(0, MAX_ISSUES);
  const summary = JSON.stringify({
    status: "issues",
    critical,
    warning: issues.length - critical,
    omitted: issues.length - shown.length,
  });
  const lines = shown.map((issue) => JSON.stringify(issue)).join(",\n");
  return `${summary.slice(0, -1)},"issues":[\n${lines}\n]}`;
}

export async function auditUi(
  url: string,
  viewports: Viewport[],
  waitFor: WaitFor,
): Promise<string> {
  const results = await Promise.all(
    viewports.map(async (viewport) => ({
      viewport,
      issues: await auditViewport(url, viewport, waitFor),
    })),
  );
  return formatReport(mergeIssues(results));
}
