import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

export const serverPath = fileURLToPath(new URL("../dist/index.js", import.meta.url));

/** Serves `routes` (path to HTML or `{ status, type, body, delay }`) and connects a client to the built server. */
export function setUp(routes) {
  const context = { origin: "", directory: "", requested: [], protocolErrors: [] };
  let site;
  let client;

  before(async () => {
    site = createServer(async (request, response) => {
      context.requested.push(request.url);
      const route = routes[request.url] ?? { status: 404 };
      const { status = 200, type = "text/html", body = "", delay = 0 } =
        typeof route === "string" ? { body: route } : route;
      if (delay) await setTimeout(delay);
      response.writeHead(status, { "content-type": type });
      response.end(body);
    }).listen(0, "127.0.0.1");
    await once(site, "listening");
    context.origin = `http://127.0.0.1:${site.address().port}`;

    context.directory = mkdtempSync(path.join(tmpdir(), "layout-diff-test-"));
    client = new Client({ name: "test", version: "0" });
    client.onerror = (error) => context.protocolErrors.push(error);
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [serverPath],
        cwd: context.directory,
      }),
    );
  });

  after(async () => {
    await client?.close();
    site?.closeAllConnections();
    site?.close();
    if (context.directory) rmSync(context.directory, { recursive: true, force: true, maxRetries: 5 });
  });

  context.call = async (name, options) => {
    const result = await client.callTool({ name, arguments: options });
    return { isError: result.isError ?? false, text: result.content[0].text, content: result.content };
  };
  context.audit = (target, options = {}) => {
    const url = target.startsWith("/") ? context.origin + target : target;
    return context.call("audit_ui", { url, ...options });
  };
  return context;
}
