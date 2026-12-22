// Records docs/demo.gif. The steps are scripted, but every tool result and page picture comes
// from the built server and a real page. Run `npm run build` first, then `node scripts/demo.mjs`.
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { chromium } from "playwright";
import sharp from "sharp";

const root = fileURLToPath(new URL("..", import.meta.url));
const packageName = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).name;
const phone = { width: 390, height: 844 };
const shownHeight = 620;

const widerCards = ".plan { flex: 0 0 320px }";
const wrapCards = ".plans { flex-wrap: wrap }";
const pricingPage = (css) => `<!doctype html><html lang="en"><title>Pricing</title>
<meta name="viewport" content="width=device-width"><style>
* { box-sizing: border-box } body { margin: 0; font: 16px system-ui, sans-serif; color: #1d2433; background: #fff }
main { padding: 28px 20px } h1 { margin: 0 0 8px; font-size: 32px } h2 { margin: 0; font-size: 20px }
.banner { margin: 0 0 24px; color: #4a5568 } .plans { display: flex; gap: 16px }
.plan { flex: 0 0 167px; padding: 20px; border: 2px solid #c9d3e6; border-radius: 12px; background: #f5f8ff }
.price { margin: 12px 0; font-size: 28px; font-weight: 700 } .plan p:last-child { margin: 0 }
.questions { margin-top: 28px; padding-top: 20px; border-top: 1px solid #d8deea } ${css}</style>
<main><h1>Pricing</h1><p class="banner">Two months free with yearly billing</p>
<section class="plans"><div class="plan"><h2>Free</h2><p class="price">$0</p><p>For one project</p></div>
<div class="plan"><h2>Pro</h2><p class="price">$12</p><p>For teams</p></div></section>
<p class="questions">Questions? Write to us.</p></main></html>`;

let css = "";
const site = createServer((request, response) => {
  response.writeHead(request.url === "/pricing" ? 200 : 404, { "content-type": "text/html" });
  response.end(request.url === "/pricing" ? pricingPage(css) : "");
}).listen(0, "localhost");
await once(site, "listening");
const url = `http://localhost:${site.address().port}/pricing`;

const directory = mkdtempSync(path.join(tmpdir(), "demo-"));
const client = new Client({ name: "demo", version: "0" });
const browser = await chromium.launch();

try {
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [path.join(root, "dist/index.js")],
      env: { ...process.env, LAYOUT_DIFF_PROJECT_DIR: directory },
    }),
  );
  const call = async (name, options = {}) => {
    const result = await client.callTool({ name, arguments: { url, ...options } });
    const text = result.content[0].text;
    console.error(`${name}: ${text}`);
    if (result.isError) throw new Error(`${name} failed`);
    return JSON.parse(text);
  };
  const expect = (condition, message) => {
    if (!condition) throw new Error(`The demo no longer shows what it claims: ${message}`);
  };

  // Shows the page as wide as its content, so what a phone cuts off is visible.
  const picture = async () => {
    const page = await browser.newPage({ viewport: phone });
    await page.goto(url);
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    const image = await page.screenshot({
      fullPage: true,
      clip: { x: 0, y: 0, width, height: shownHeight },
    });
    await page.close();
    return { width, source: `data:image/png;base64,${image.toString("base64")}` };
  };

  const before = await picture();
  await call("save_baseline", { name: "pricing" });
  css = widerCards;
  const broken = await picture();
  const brokenAudit = await call("audit_ui");
  const overflow = brokenAudit.issues.find((issue) => issue.type === "horizontal-overflow");
  expect(overflow, "the wider cards overflow on a phone");
  css = `${widerCards} ${wrapCards}`;
  const fixed = await picture();
  const fixedAudit = await call("audit_ui");
  expect(fixedAudit.status === "clean", "the page is clean after the fix");
  const diff = await call("visual_diff", { baseline: "pricing" });
  const mobile = diff.changed.find((entry) => entry.viewport === "mobile");
  expect(mobile?.shift, "the content below the cards moved on a phone");
  const elements = mobile.regions.map((region) => region.element);
  expect(elements.every((name) => name.includes("plan")), "only the plan cards changed");

  const escape = (text) => text.replace(/[&<>]/g, (sign) => `&#${sign.charCodeAt(0)};`);
  const line = (kind, text) => `<p class="${kind}">${escape(text)}</p>`;
  const steps = [
    {
      add: [line("user", "Make the plan cards wider, then check that nothing else broke.")],
      show: before,
      wait: 2200,
    },
    {
      add: [line("tool", "save_baseline"), line("result", "saved mobile and desktop")],
      show: before,
      wait: 1300,
    },
    { add: [line("edit", widerCards)], show: broken, wait: 1700 },
    {
      add: [
        line("tool", "audit_ui"),
        line("bad", `${overflow.type} on ${overflow.viewports.join(", ")}`),
        line("bad", overflow.detail),
      ],
      show: broken,
      wait: 3600,
    },
    { add: [line("edit", wrapCards)], show: fixed, wait: 1700 },
    {
      add: [line("tool", "audit_ui"), line("good", `status: ${fixedAudit.status}`)],
      show: fixed,
      wait: 1500,
    },
    {
      add: [
        line("tool", "visual_diff"),
        line("good", `changed on mobile: ${elements[0]}`),
        line("good", mobile.shift),
      ],
      show: fixed,
      wait: 4000,
    },
  ];

  const scale = 0.56;
  const frame = (lines, show) => {
    const spill = show.width - phone.width;
    return `<!doctype html><style>
* { box-sizing: border-box; margin: 0 }
body { width: 1000px; height: 560px; display: flex; background: #e9edf5; font-family: system-ui, sans-serif }
.log { width: 560px; padding: 24px 26px; background: #141a26; color: #e6ebf5; font: 16px/1.42 Consolas, Menlo, monospace; overflow-wrap: anywhere }
.log p { padding-left: 20px; position: relative } .log p::before { position: absolute; left: 0 }
.log .user { margin-bottom: 12px; color: #fff; font-weight: 700 } .user::before { content: ">" }
.log .tool { margin-top: 12px; color: #8ab8ff } .tool::before { content: "●" }
.log .edit { margin-top: 12px; color: #f2cf7e } .edit::before { content: "✎" }
.result { color: #aab4c8 } .bad { color: #ff9b93 } .good { color: #86dfa4 }
.view { position: relative; flex: 1; overflow: hidden } .view > * { position: absolute; left: 28px }
.label { top: 22px; font-size: 16px; color: #3b465c }
.page { top: 58px } .page img { display: block; width: ${show.width * scale}px }
.view > .screen { left: 24px; top: 54px; width: ${phone.width * scale + 8}px; height: ${shownHeight * scale + 8}px; border: 4px solid #1d2433 }
.view > .spill { left: ${32 + phone.width * scale}px; top: 58px; width: ${spill * scale - 4}px; height: ${shownHeight * scale}px; background: #d9362b33 }
.note { top: 432px; font-size: 18px; font-weight: 600; color: ${spill ? "#b3261e" : "#1d2433"} }
.install { bottom: 26px; font-size: 16px; color: #3b465c }
</style><div class="log">${lines.join("")}</div><div class="view"><div class="label">/pricing on a phone</div>
<div class="page"><img src="${show.source}"></div>${spill ? '<div class="spill"></div>' : ""}<div class="screen"></div>
<div class="note">${spill ? `${spill}px off screen` : "Fits the screen"}</div>
<div class="install">npx -y ${packageName}</div></div>`;
  };

  const page = await browser.newPage({ viewport: { width: 1000, height: 560 } });
  const frames = [];
  const lines = [];
  for (const step of steps) {
    lines.push(...step.add);
    await page.setContent(frame(lines, step.show));
    const fits = await page.evaluate(() => {
      const log = document.querySelector(".log");
      return log.scrollHeight <= log.clientHeight;
    });
    expect(fits, "all lines fit in the picture");
    frames.push(await page.screenshot());
  }

  const output = path.join(root, "docs/demo.gif");
  mkdirSync(path.dirname(output), { recursive: true });
  const { size } = await sharp(frames, { join: { animated: true } })
    .gif({ delay: steps.map((step) => step.wait), loop: 0 })
    .toFile(output);
  console.error(`${output}: ${Math.round(size / 1024)} kB`);
} finally {
  await client.close();
  await browser.close();
  site.closeAllConnections();
  site.close();
  rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
}
