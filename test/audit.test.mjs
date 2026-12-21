import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { test } from "node:test";
import { serverPath, setUp } from "./helpers.mjs";

const context = setUp({
  "/boom": { status: 500 },
  "/clean": "<h1>Fine</h1>",
  "/broken": `<img src="/missing.png" alt=""><script src="/missing.js"></script>
    <script>console.error("bad\\nprop"); fetch("/boom"); throw new Error("kaput")</script>`,
  "/late": `<script>setTimeout(() => console.error("late"), 200)</script>`,
  "/noisy": `<script>for (let i = 0; i < 40; i++) console.error("error " + i);
    throw new Error("the critical one")</script>`,
  "/mobile-only": `<script>if (innerWidth < 500) console.error("narrow")</script>`,
});
const { audit, protocolErrors } = context;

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
      `critical http-error 404 GET ${context.origin}/missing.js`,
      `critical http-error 500 GET ${context.origin}/boom`,
      "warning console-error bad prop",
      `critical broken-image img ${context.origin}/missing.png`,
    ].toSorted(),
  );
  assert.deepEqual(
    report.issues.map((issue) => issue.severity),
    ["critical", "critical", "critical", "critical", "warning"],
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
  send({ id: 2, method: "tools/call", params: { name: "audit_ui", arguments: { url: `${context.origin}/clean` } } });
  await once(child.stdout, "data");
  child.stdin.end();
  const [code] = await once(child, "exit");
  assert.equal(code, 0);
});

test("writes nothing but protocol messages to stdout", () => {
  assert.deepEqual(protocolErrors, []);
});
