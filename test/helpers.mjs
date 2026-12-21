import { once } from "node:events";
import { createServer } from "node:http";
import { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

export const serverPath = fileURLToPath(new URL("../dist/index.js", import.meta.url));

/** Serves `routes` (path to HTML or `{ status, type, body }`) and connects a client to the built server. */
export function setUp(routes) {
  const context = { origin: "", protocolErrors: [] };
  let site;
  let client;

  before(async () => {
    site = createServer((request, response) => {
      const route = routes[request.url] ?? { status: 404 };
      const { status = 200, type = "text/html", body = "" } =
        typeof route === "string" ? { body: route } : route;
      response.writeHead(status, { "content-type": type });
      response.end(body);
    }).listen(0, "127.0.0.1");
    await once(site, "listening");
    context.origin = `http://127.0.0.1:${site.address().port}`;

    client = new Client({ name: "test", version: "0" });
    client.onerror = (error) => context.protocolErrors.push(error);
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [serverPath] }));
  });

  after(async () => {
    await client?.close();
    site?.closeAllConnections();
    site?.close();
  });

  context.audit = async (path, options = {}) => {
    const url = path.startsWith("/") ? context.origin + path : path;
    const result = await client.callTool({ name: "audit_ui", arguments: { url, ...options } });
    return { isError: result.isError ?? false, text: result.content[0].text };
  };
  return context;
}
