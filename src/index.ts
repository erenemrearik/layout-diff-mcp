#!/usr/bin/env node
import { createRequire } from "node:module";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { auditUi } from "./audit.js";
import { saveBaseline } from "./baseline.js";
import { closeBrowser } from "./browser.js";
import { parseViewport } from "./page.js";

const { version } = createRequire(import.meta.url)("../package.json") as { version: string };

const server = new McpServer({ name: "layout-diff-mcp", version });

const url = z
  .string()
  .regex(/^https?:\/\//i, "must be an http(s) URL")
  .describe("Page address, e.g. http://localhost:3000");
const viewports = z
  .array(z.string().regex(/^[\w-]+:[1-9]\d{1,3}x[1-9]\d{1,3}$/, "expected name:WIDTHxHEIGHT"))
  .min(1)
  .max(4)
  .default(["mobile:390x844", "desktop:1440x900"])
  .describe("Screen sizes as name:WIDTHxHEIGHT");
const waitFor = z
  .enum(["networkidle", "load"])
  .default("networkidle")
  .describe("networkidle waits up to 5 s after load for late activity");

async function respond(tool: string, run: () => Promise<string>): Promise<CallToolResult> {
  try {
    return { content: [{ type: "text", text: await run() }] };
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
      name: z
        .string()
        .max(64)
        .regex(/^[\w-]+$/, "use only letters, digits, - and _")
        .describe("Name of the baseline, e.g. pricing-page"),
      viewports,
      waitFor,
      mask: z
        .array(z.string().min(1))
        .default([])
        .describe("CSS selectors to cover because their content always changes, e.g. dates or ads"),
      overwrite: z.boolean().default(false).describe("Replace an existing baseline of this name"),
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  (input) =>
    respond("save_baseline", () =>
      saveBaseline({ ...input, viewports: input.viewports.map(parseViewport) }),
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
