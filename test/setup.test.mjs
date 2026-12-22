import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { serverPath, setUp } from "./helpers.mjs";

const context = setUp({ "/": "<!doctype html><p>hello</p>" });
const folder = mkdtempSync(path.join(tmpdir(), "layout-diff-setup-"));
after(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5 }));

/** Starts a server outside the project, the way some clients do. */
async function capture(env) {
  const elsewhere = path.join(folder, "elsewhere");
  mkdirSync(elsewhere, { recursive: true });
  const client = new Client({ name: "test", version: "0" });
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args: [serverPath], cwd: elsewhere, env }),
  );
  try {
    const result = await client.callTool({
      name: "capture_element",
      arguments: { url: context.origin, selector: "p" },
    });
    return result.content[0].text;
  } finally {
    await client.close();
  }
}

for (const variable of ["CLAUDE_PROJECT_DIR", "LAYOUT_DIFF_PROJECT_DIR"]) {
  test(`saves into the folder that ${variable} names`, async () => {
    const project = path.join(folder, variable);
    const { image } = JSON.parse(await capture({ [variable]: project }));
    assert.ok(image.startsWith(path.join(project, ".layout-diff")), image);
    assert.ok(existsSync(image));
  });
}

test("says how to install the Chromium build that fits", async () => {
  const { version } = createRequire(import.meta.url)("playwright/package.json");
  const text = await capture({ PLAYWRIGHT_BROWSERS_PATH: path.join(folder, "none") });
  assert.ok(text.includes(`npx -y playwright@${version} install chromium`), text);
});
