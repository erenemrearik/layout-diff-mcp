#!/usr/bin/env node
import { createRequire } from "node:module";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import sharp from "sharp";
import { z } from "zod";
import { auditUi } from "./audit.js";
import { saveBaseline } from "./baseline.js";
import { closeBrowser } from "./browser.js";
import { visualDiff } from "./diff.js";
import { captureElement } from "./element.js";
import { DEFAULT_VIEWPORTS, parseViewport } from "./page.js";

const { version } = createRequire(import.meta.url)("../package.json") as { version: string };

// With its cache, sharp keeps files open, and Windows then refuses to replace them.
sharp.cache(false);

const server = new McpServer({ name: "layout-diff-mcp", version });

const url = z
  .string()
  .regex(/^https?:\/\//i, "must be an http(s) URL")
  .describe("Page address, e.g. http://localhost:3000");
const viewport = z
  .string()
  .regex(/^[\w-]+:[1-9]\d{1,3}x[1-9]\d{1,3}$/, "expected name:WIDTHxHEIGHT");
const viewportList = z
  .array(viewport)
  .min(1)
  .max(4);
const viewports = viewportList
  .default(DEFAULT_VIEWPORTS)
  .describe("Screen sizes as name:WIDTHxHEIGHT");
const baselineName = z
  .string()
  .max(64)
  .regex(/^[\w-]+$/, "use only letters, digits, - and _");
const mask = z
  .array(z.string().min(1))
  .default([])
  .describe("CSS selectors to cover because their content always changes, e.g. dates or ads");
const waitFor = z
  .enum(["networkidle", "load"])
  .default("networkidle")
  .describe("networkidle waits up to 5 s after load for late activity");

const includeImage = z
  .boolean()
  .default(false)
  .describe("Also return the image, which costs tokens");

/** The text, and small versions of the images if they were asked for. */
async function withImages(
  { text, images }: { text: string; images: string[] },
  include: boolean,
): Promise<CallToolResult["content"]> {
  const attached = (include ? images : []).map(async (file) => {
    const small = sharp(file).resize({ width: 1200, height: 1600, fit: "inside", withoutEnlargement: true });
    const data = (await small.webp({ quality: 85 }).toBuffer()).toString("base64");
    return { type: "image" as const, data, mimeType: "image/webp" };
  });
  return [{ type: "text", text }, ...(await Promise.all(attached))];
}

async function respond(
  tool: string,
  run: () => Promise<string | CallToolResult["content"]>,
): Promise<CallToolResult> {
  try {
    const result = await run();
    return { content: typeof result === "string" ? [{ type: "text", text: result }] : result };
  } catch (error) {
    // Playwright appends a multi-line call log that only costs tokens.
    const message = (error instanceof Error ? error.message : String(error)).split("\n")[0];
    return { content: [{ type: "text", text: `${tool} failed: ${message}` }], isError: true };
  }
}

server.registerTool(
  "audit_ui",
  {
    description:
      "Open a page at one or more screen sizes and report what is broken as compact JSON, worst " +
      "first: horizontal overflow and its cause, broken images, JavaScript and console errors, " +
      "failed requests, accessibility problems and small tap targets.",
    inputSchema: { url, viewports, waitFor },
    annotations: { readOnlyHint: true },
  },
  (input) =>
    respond("audit_ui", () =>
      auditUi(input.url, input.viewports.map(parseViewport), input.waitFor),
    ),
);

server.registerTool(
  "save_baseline",
  {
    description:
      "Save full-page screenshots of a page as it looks now, before changing its code, so that " +
      "the result can be compared with them afterwards.",
    inputSchema: {
      url,
      name: baselineName.describe("Name of the baseline, e.g. pricing-page"),
      viewports,
      waitFor,
      mask,
      overwrite: z.boolean().default(false).describe("Replace an existing baseline of this name"),
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  (input) =>
    respond("save_baseline", () =>
      saveBaseline({ ...input, viewports: input.viewports.map(parseViewport) }),
    ),
);

server.registerTool(
  "visual_diff",
  {
    description:
      "Compare how a page looks now with a saved baseline, another address or a design image. " +
      "Reports the elements that changed, how far the content below them moved, and the path of " +
      "an image with the changes in red. Pass exactly one of baseline, referenceUrl or referenceImage.",
    inputSchema: {
      url: url.optional().describe("Page to check; defaults to the address of the baseline"),
      baseline: baselineName.optional().describe("Name used with save_baseline"),
      referenceUrl: url.optional().describe("Address of the version to compare with, e.g. staging"),
      referenceImage: z
        .string()
        .min(1)
        .optional()
        .describe("Path of a design image; needs exactly one viewport and is scaled to its width"),
      viewports: viewportList
        .optional()
        .describe("Screen sizes as name:WIDTHxHEIGHT; defaults to all sizes of the baseline"),
      waitFor,
      threshold: z
        .number()
        .min(0)
        .max(1)
        .default(0.1)
        .describe("Colour difference to ignore, from 0 (none) to 1"),
      selector: z.string().min(1).optional().describe("Compare only this element"),
      mask,
      includeImage,
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  ({ includeImage, ...input }) =>
    respond("visual_diff", async () =>
      withImages(
        await visualDiff({ ...input, viewports: input.viewports?.map(parseViewport) }),
        includeImage,
      ),
    ),
);

server.registerTool(
  "capture_element",
  {
    description:
      "Save a picture of one element, such as a card or the navigation, instead of the whole page. " +
      "Returns the path of a WebP file and the element's position and size.",
    inputSchema: {
      url,
      selector: z
        .string()
        .min(1)
        .describe("CSS selector, also as reported by audit_ui; the first visible match is used"),
      viewport: viewport.default("desktop:1440x900").describe("Screen size as name:WIDTHxHEIGHT"),
      waitFor,
      mask,
      includeImage,
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  ({ includeImage, ...input }) =>
    respond("capture_element", async () =>
      withImages(
        await captureElement({ ...input, viewport: parseViewport(input.viewport) }),
        includeImage,
      ),
    ),
);

let stopping = false;
async function shutdown(): Promise<void> {
  if (stopping) return;
  stopping = true;
  await closeBrowser().catch((error: unknown) => console.error(error));
  process.exit(0);
}

// The client ends a stdio session by closing stdin; without this the browser would keep running.
process.stdin.on("end", () => void shutdown());
process.stdin.on("close", () => void shutdown());
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

await server.connect(new StdioServerTransport());
