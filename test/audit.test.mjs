import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const serverPath = fileURLToPath(new URL("../dist/index.js", import.meta.url));

const pages = {
  "/clean": "<h1>Fine</h1>",
  "/broken": `<img src="/missing.png"><script src="/missing.js"></script>
    <script>console.error("bad\\nprop"); fetch("/boom"); throw new Error("kaput")</script>`,
  "/late": `<script>setTimeout(() => console.error("late"), 200)</script>`,
  "/noisy": `<script>for (let i = 0; i < 40; i++) console.error("error " + i);
    throw new Error("the critical one")</script>`,
  "/mobile-only": `<script>if (innerWidth < 500) console.error("narrow")</script>`,
};

let site;
let origin;
let client;
const protocolErrors = [];

before(async () => {
  site = createServer((request, response) => {
    const page = pages[request.url];
    response.statusCode = page ? 200 : request.url === "/boom" ? 500 : 404;
    response.setHeader("content-type", "text/html");
    response.end(page ?? "");
  }).listen(0, "127.0.0.1");
  await once(site, "listening");
  origin = `http://127.0.0.1:${site.address().port}`;

  client = new Client({ name: "test", version: "0" });
  client.onerror = (error) => protocolErrors.push(error);
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [serverPath] }));
});

after(async () => {
  await client?.close();
  site?.closeAllConnections();
  site?.close();
});

async function audit(path, options = {}) {
  const url = path.startsWith("/") ? origin + path : path;
  const result = await client.callTool({ name: "audit_ui", arguments: { url, ...options } });
  return { isError: result.isError ?? false, text: result.content[0].text };
}

test("a clean page gives a one-line result", async () => {
  assert.deepEqual(await audit("/clean"), {
    isError: false,
    text: '{"status":"clean","issues":0}',
  });
});

test("reports each problem once, critical first, with its viewports", async () => {
  const report = JSON.parse((await audit("/broken")).text);
  const found = report.issues.map((issue) => `${issue.severity} ${issue.type} ${issue.detail}`);
  assert.deepEqual(
    found.toSorted(),
    [
      "critical page-error kaput",
      `critical http-error 404 GET ${origin}/missing.js`,
      `critical http-error 500 GET ${origin}/boom`,
      "warning console-error bad prop",
      `warning http-error 404 GET ${origin}/missing.png`,
    ].toSorted(),
  );
  assert.deepEqual(
    report.issues.map((issue) => issue.severity),
    ["critical", "critical", "critical", "warning", "warning"],
  );
  for (const issue of report.issues) assert.deepEqual(issue.viewports, ["mobile", "desktop"]);
});

test("catches errors logged after load", async () => {
  assert.equal(JSON.parse((await audit("/late")).text).issues[0].detail, "late");
});

test("stays within 25 lines and counts what it left out", async () => {
  const { text } = await audit("/noisy");
  const report = JSON.parse(text);
  assert.ok(text.split("\n").length <= 25);
  assert.equal(report.issues[0].detail, "the critical one");
  assert.equal(report.warning, 40);
  assert.equal(report.omitted, 21);
});

test("names only the viewport where a problem occurs", async () => {
  const report = JSON.parse((await audit("/mobile-only")).text);
  assert.deepEqual(report.issues.map((issue) => issue.viewports), [["mobile"]]);
});

test("an unreachable page is a one-line error", async () => {
  const { isError, text } = await audit("http://127.0.0.1:1/");
  assert.ok(isError);
  assert.match(text, /^audit_ui failed: .*ERR_/);
  assert.equal(text.split("\n").length, 1);
});

test("rejects URLs that are not http(s)", async () => {
  assert.ok((await audit("file:///etc/passwd")).isError);
});

test("exits when the client closes stdin", { timeout: 20_000 }, async () => {
  const child = spawn(process.execPath, [serverPath], { stdio: ["pipe", "pipe", "inherit"] });
  const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  send({
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } },
  });
  await once(child.stdout, "data");
  send({ method: "notifications/initialized" });
  send({ id: 2, method: "tools/call", params: { name: "audit_ui", arguments: { url: `${origin}/clean` } } });
  await once(child.stdout, "data");
  child.stdin.end();
  const [code] = await once(child, "exit");
  assert.equal(code, 0);
});

test("writes nothing but protocol messages to stdout", () => {
  assert.deepEqual(protocolErrors, []);
});
