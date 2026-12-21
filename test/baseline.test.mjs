import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { setUp } from "./helpers.mjs";

const page = (body, css = "") =>
  `<!doctype html><style>body{margin:0}${css}</style><body>${body}</body>`;

const context = setUp({
  "/tall": page('<div style="height:3000px;background:linear-gradient(red,blue)"></div>'),
  "/moving": page('<div class="box"></div><input autofocus>', `
    .box{width:50px;height:50px;background:red;animation:slide .3s infinite alternate linear}
    @keyframes slide{to{transform:translateX(200px)}}`),
  "/clock": page('<p id="now"></p><script>now.textContent = performance.timeOrigin + Math.random()</script>'),
  "/lazy": page('<div style="height:9000px"></div><img src="/late.svg" loading="lazy" width="100" height="100" onload="fetch(\'/image-loaded\')">'),
  "/late.svg": { delay: 700, type: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>' },
  "/endless": `${page('<div style="height:2000px"></div>')}<script>
    onscroll = () => document.body.append(
      Object.assign(document.createElement("div"), { style: "height:2000px" }))</script>`,
  "/error": { status: 500, body: "oops" },
});

const save = (route, name, options = {}) =>
  context.call("save_baseline", {
    url: context.origin + route,
    name,
    viewports: ["mobile:390x844"],
    ...options,
  });
const file = (name, extension = "png") =>
  path.join(context.directory, ".layout-diff", "baselines", name, `mobile.${extension}`);
const size = (png) => [png.readUInt32BE(16), png.readUInt32BE(20)];

test("saves a full-page PNG per viewport with what is needed to repeat it", async () => {
  const { isError, text } = await save("/tall", "home", {
    viewports: ["mobile:390x844", "desktop:1440x900"],
  });
  assert.equal(isError, false, text);
  const { status, files } = JSON.parse(text);
  assert.equal(status, "saved");
  assert.deepEqual(files.map((saved) => path.basename(saved)), ["mobile.png", "desktop.png"]);
  assert.deepEqual(files.map((saved) => size(readFileSync(saved))), [[390, 3000], [1440, 3000]]);

  const info = JSON.parse(readFileSync(file("home", "json"), "utf8"));
  assert.equal(info.url, `${context.origin}/tall`);
  assert.deepEqual(info.viewport, { name: "mobile", width: 390, height: 844 });
  assert.deepEqual(info.mask, []);
  assert.match(info.browser, /^chromium \d+/);
});

test("captures of an animated page are identical", async () => {
  await Promise.all([save("/moving", "moving-a"), save("/moving", "moving-b")]);
  assert.ok(readFileSync(file("moving-a")).equals(readFileSync(file("moving-b"))));
});

test("mask hides content that changes on every load", async () => {
  await Promise.all([
    save("/clock", "clock-a"),
    save("/clock", "clock-b"),
    save("/clock", "masked-a", { mask: ["#now"] }),
    save("/clock", "masked-b", { mask: ["#now"] }),
  ]);
  assert.ok(!readFileSync(file("clock-a")).equals(readFileSync(file("clock-b"))));
  assert.ok(readFileSync(file("masked-a")).equals(readFileSync(file("masked-b"))));
});

test("loads images that wait to be scrolled into view", async () => {
  assert.equal((await save("/lazy", "lazy")).isError, false);
  assert.ok(context.requested.includes("/image-loaded"));
});

test("finishes on a page that grows while scrolling", async () => {
  const { isError, text } = await save("/endless", "endless");
  assert.equal(isError, false, text);
});

test("replaces a baseline only when asked", async () => {
  await save("/tall", "kept");
  const before = readFileSync(file("kept"));
  const refused = await save("/moving", "kept");
  assert.ok(refused.isError);
  assert.match(refused.text, /already exists for mobile; pass overwrite: true/);
  assert.ok(readFileSync(file("kept")).equals(before));
  assert.equal((await save("/moving", "kept", { overwrite: true })).isError, false);
  assert.ok(!readFileSync(file("kept")).equals(before));
});

test("does not save an error page", async () => {
  const { isError, text } = await save("/error", "error");
  assert.ok(isError);
  assert.match(text, /status 500/);
  assert.ok(!existsSync(file("error")));
});

test("rejects names that lead out of the baseline folder", async () => {
  for (const name of ["../up", "a/b", "a\\b", "..", ""]) {
    assert.ok((await save("/tall", name)).isError, name);
  }
});
