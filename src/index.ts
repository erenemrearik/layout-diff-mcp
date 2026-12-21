#!/usr/bin/env node
import { createRequire } from "node:module";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { auditUi, parseViewport } from "./audit.js";
import { closeBrowser } from "./browser.js";

const { version } = createRequire(import.meta.url)("../package.json") as { version: string };

const server = new McpServer({ name: "pixelguard-mcp", version });

server.registerTool(
  "audit_ui",
  {
    description:
      "Open a page at one or more screen sizes and report what is broken as compact JSON, worst " +
      "first: horizontal overflow and its cause, broken images, JavaScript and console errors, " +
      "failed requests, small tap targets, missing alt text and unlabelled buttons.",
    inputSchema: {
      url: z
        .string()
        .regex(/^https?:\/\//i, "must be an http(s) URL")
        .describe("Page to audit, e.g. http://localhost:3000"),
      viewports: z
        .array(z.string().regex(/^[\w-]+:[1-9]\d{1,3}x[1-9]\d{1,3}$/, "expected name:WIDTHxHEIGHT"))
        .min(1)
        .max(4)
        .default(["mobile:390x844", "desktop:1440x900"])
        .describe("Screen sizes as name:WIDTHxHEIGHT"),
      waitFor: z
        .enum(["networkidle", "load"])
        .default("networkidle")
        .describe("networkidle waits up to 5 s after load for late errors"),
    },
    annotations: { readOnlyHint: true },
  },
  async ({ url, viewports, waitFor }) => {
    try {
      const text = await auditUi(url, viewports.map(parseViewport), waitFor);
      return { content: [{ type: "text", text }] };
    } catch (error) {
      // Playwright appends a multi-line call log that only costs tokens.
      const message = (error instanceof Error ? error.message : String(error)).split("\n")[0];
      return { content: [{ type: "text", text: `audit_ui failed: ${message}` }], isError: true };
    }
  },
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
