import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { after, describe, test } from "node:test";
import sharp from "sharp";
import { closeBrowser } from "../dist/browser.js";
import { capturePage } from "../dist/capture.js";
import { setUp } from "./helpers.mjs";

const page = ({ css = "", banner = "Hello", extra = "" } = {}) => `<!doctype html>
  <style>body{margin:0;font:16px sans-serif} header{height:100px;background:#246}
  .banner{height:60px;margin:16px 0;background:#eee} .cards{display:flex;gap:20px;padding:20px}
  .card{width:100px;height:100px;background:#0a0} footer{height:300px;background:linear-gradient(#fff,#000)}
  ${css}</style>
  <header></header><p class="banner">${banner}</p>
  <section class="cards"><div class="card a"></div><div class="card b"></div></section>${extra}<footer></footer>`;

const routes = {
  "/narrow": "<!doctype html><style>body{margin:0}</style><p>text</p>",
  "/wide": '<!doctype html><style>body{margin:0}</style><p style="width:600px">text</p>',
  "/old": page(),
  "/new": page({ css: ".b{background:#a00}" }),
  "/overlay": page({
    css: ".b{background:#a00} .overlay{position:fixed;inset:200px 0 400px 130px;opacity:0}",
    extra: '<div class="overlay"></div>',
  }),
  "/sticky": page({ css: "header{position:sticky;top:0} footer{height:3000px}" }),
};
const context = setUp(routes);
after(closeBrowser);

const mobile = { viewports: ["mobile:390x844"] };
const diff = (options) => context.call("visual_diff", options);
async function changes(options) {
  const { isError, text } = await diff(options);
  assert.equal(isError, false, text);
  const report = JSON.parse(text);
  assert.equal(report.status, "changed", text);
  return report.changed;
}
/** Saves a baseline of `before`, then replaces the page with `after`. */
async function change(name, before, after, options = {}) {
  const route = `/${name}`;
  routes[route] = page(before);
  const url = context.origin + route;
  const saved = await context.call("save_baseline", { url, name, ...mobile, ...options });
  assert.equal(saved.isError, false, saved.text);
  routes[route] = page(after);
}

// The tests use pages of their own, so they can share the server at the same time.
describe("visual_diff", { concurrency: 4 }, () => {
  test("an unchanged page gives a one-line result", async () => {
    await change("same", {}, {}, { viewports: ["mobile:390x844", "desktop:1440x900"] });
    assert.equal(
      (await diff({ baseline: "same" })).text,
      '{"status":"identical","viewports":["mobile","desktop"]}',
    );
  });

  test("names the element that changed, with its place and size", async () => {
    await change("colour", {}, { css: ".b{background:#a00}" });
    const [result, ...rest] = await changes({ baseline: "colour" });
    assert.deepEqual(rest, []);
    assert.equal(result.regionCount, 1);
    assert.equal(result.changedPixels, 10_000);
    assert.equal(result.regions[0].element, "div.card.b");
    assert.deepEqual(result.regions[0].box, [140, 212, 100, 100]);
    assert.ok(existsSync(result.image));
    assert.equal(path.basename(result.image), "colour-mobile.png");
  });

  test("reports a shift instead of marking everything below it as changed", async () => {
    await change("taller", {}, { css: ".banner{height:100px}", banner: "Hello again" });
    const [result] = await changes({ baseline: "taller" });
    assert.match(result.shift, /^content from y=\d+ moved 40px down, starting in p\.banner$/);
    assert.deepEqual(result.regions.map((region) => region.element), ["p.banner"]);
    assert.ok(result.diffPercent < 1, String(result.diffPercent));
  });

  test("follows a shift by a fraction of a pixel on a long page", async () => {
    const long = "footer{height:900px;background:#246} footer::after{content:'end';color:#fff}";
    const end = '<div style="height:400px"></div>';
    await change(
      "fraction",
      { css: `${long} body{padding-bottom:50.3px}`, extra: end },
      { css: `${long} body{padding-bottom:50.3px} .banner{height:90.4px}`, extra: end },
    );
    const [result] = await changes({ baseline: "fraction" });
    assert.match(result.shift, /moved 3[01]px down, starting in p\.banner$/);
    assert.ok([30, 31].includes(result.heightChange));
    assert.ok(result.diffPercent < 0.1, String(result.diffPercent));
  });

  test("follows two shifts on one page", async () => {
    const extra = '<div style="height:900px;background:repeating-linear-gradient(red,blue 90px)"></div>';
    await change("twice", { extra }, { css: ".banner{height:90px} .cards{padding-bottom:70px}", extra });
    const [result] = await changes({ baseline: "twice" });
    assert.equal(result.heightChange, 80);
    assert.equal(result.changedPixels, 0);
  });

  test("reports content that moved up, with positions on the new page", async () => {
    await change("shorter", { extra: '<div style="height:200px"></div>' }, { css: ".a{background:#a00}" });
    const [result] = await changes({ baseline: "shorter" });
    assert.match(result.shift, /moved 200px up/);
    assert.deepEqual(result.regions.map(({ element, box }) => [element, box]), [
      ["div.card.a", [20, 212, 100, 100]],
    ]);
  });

  test("reports pure spacing changes that leave no changed pixels", async () => {
    await change("spacing", {}, { css: ".cards{padding-bottom:35px}" });
    const [result] = await changes({ baseline: "spacing" });
    assert.equal(result.changedPixels, 0);
    assert.match(result.shift, /moved 15px down, starting in section\.cards$/);
  });

  test("says how much wider the page became", async () => {
    const { text } = await diff({
      url: `${context.origin}/wide`,
      referenceUrl: `${context.origin}/narrow`,
      ...mobile,
    });
    assert.equal(JSON.parse(text).changed[0].widthChange, 210);
  });

  test("compares two addresses", async () => {
    const [result] = await changes({
      url: `${context.origin}/new`,
      referenceUrl: `${context.origin}/old`,
      ...mobile,
    });
    assert.equal(result.regions[0].element, "div.card.b");
  });

  test("does not name an invisible overlay", async () => {
    const [result] = await changes({
      url: `${context.origin}/overlay`,
      referenceUrl: `${context.origin}/old`,
      ...mobile,
    });
    assert.equal(result.regions[0].element, "div.card.b");
  });

  test("compares with a design image, also one exported at double size", async () => {
    await change("design", {}, {});
    const baseline = path.join(context.directory, ".layout-diff", "baselines", "design", "mobile.png");
    const referenceImage = path.join(context.directory, "design@2x.webp");
    await sharp(baseline)
      .resize({ width: 780, kernel: "nearest" })
      .webp({ lossless: true })
      .toFile(referenceImage);
    const options = { referenceImage, ...mobile, threshold: 0.3 };
    const same = await diff({ url: `${context.origin}/old`, ...options });
    assert.equal(JSON.parse(same.text).status, "identical", same.text);
    const [result] = await changes({ url: `${context.origin}/new`, ...options });
    assert.equal(result.regions[0].element, "div.card.b");
  });

  test("selector limits the comparison to one element", async () => {
    await change("part", {}, { css: ".b{background:#a00}" });
    const outside = await diff({ baseline: "part", selector: ".card.a" });
    assert.equal(JSON.parse(outside.text).status, "identical");
    const [inside] = await changes({ baseline: "part", selector: ".card.b" });
    assert.equal(inside.diffPercent, 100);
    assert.deepEqual(inside.regions[0].box, [140, 212, 100, 100]);
    const missing = await diff({ baseline: "part", selector: ".nope" });
    assert.match(missing.text, /no element matches \.nope/);
  });

  test("finds the selected element where it was on each of two addresses", async () => {
    routes["/moved"] = page({ css: ".banner{height:90px}" });
    const { text } = await diff({
      url: `${context.origin}/moved`,
      referenceUrl: `${context.origin}/old`,
      selector: ".card.b",
      ...mobile,
    });
    assert.equal(JSON.parse(text).status, "identical", text);
  });

  test("uses the mask that the baseline was saved with", async () => {
    await change("masked", { banner: "Monday" }, { banner: "Tuesday" }, { mask: [".banner"] });
    assert.equal(JSON.parse((await diff({ baseline: "masked" })).text).status, "identical");
  });

  test("stays within 25 lines with many changes on four screens", async () => {
    const dot = (color, index) =>
      `<i style="position:absolute;width:9px;height:9px;background:${color};` +
      `left:${(index % 5) * 60}px;top:${600 + Math.floor(index / 5) * 60}px"></i>`;
    const dots = (color) => ({ extra: Array.from({ length: 30 }, (_, i) => dot(color, i)).join("") });
    const viewports = ["a:390x844", "b:400x844", "c:410x844", "d:420x844"];
    await change("dots", dots("red"), dots("lime"), { viewports });
    const { text } = await diff({ baseline: "dots" });
    assert.ok(text.split("\n").length <= 25, text);
    assert.deepEqual(JSON.parse(text).changed.map((result) => result.regionCount), [30, 30, 30, 30]);
  });

  test("returns the image itself only on request", async () => {
    const options = { url: `${context.origin}/new`, referenceUrl: `${context.origin}/old`, ...mobile };
    assert.deepEqual((await diff(options)).content.map(({ type }) => type), ["text"]);
    const { content } = await diff({ ...options, includeImage: true });
    assert.deepEqual(content.map(({ type }) => type), ["text", "image"]);
    const { format } = await sharp(Buffer.from(content[1].data, "base64")).metadata();
    assert.equal(format, "webp");
  });

  test("explains wrong or missing input", async () => {
    const url = `${context.origin}/old`;
    assert.match((await diff({ url })).text, /exactly one of/);
    assert.match((await diff({ url, baseline: "x", referenceUrl: url })).text, /exactly one of/);
    assert.match((await diff({ referenceUrl: url })).text, /url is required/);
    assert.match((await diff({ baseline: "never-saved" })).text, /no baseline "never-saved"/);
    const missing = await diff({ url, referenceImage: "missing.png", ...mobile });
    assert.match(missing.text, /cannot read missing\.png/);
  });

  test("tiles give the same picture as one full screenshot", async () => {
    const options = {
      url: `${context.origin}/sticky`,
      viewport: { name: "m", width: 390, height: 844 },
      waitFor: "load",
      mask: [],
    };
    const [full, tiles] = await Promise.all(
      ["full", "tiles"].map((method) =>
        capturePage({ ...options, method }, ({ image }) => sharp(image).removeAlpha().raw().toBuffer()),
      ),
    );
    assert.ok(full.equals(tiles));
  });
});
