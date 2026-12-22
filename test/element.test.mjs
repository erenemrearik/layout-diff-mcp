import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import sharp from "sharp";
import { setUp } from "./helpers.mjs";

// Otherwise sharp keeps the files open, and Windows cannot delete the test folder.
sharp.cache(false);

const page = (body, css = "") =>
  `<!doctype html><style>body{margin:0}${css}</style><body>${body}</body>`;

const context = setUp({
  "/cards": page(
    `<nav>Menu</nav><div class="card" hidden></div>
     <div class="card one"></div><div class="card two"></div><p id="gone" hidden>x</p>`,
    `nav{height:60px} .card{width:300px;height:200px;margin:20px}
     .one{background:#f00} .two{background:#00f}
     @media (max-width:500px){.card{width:100px}}`,
  ),
  "/lazy": page(
    `<div style="height:9000px"></div>
     <figure style="margin:0;width:100px;height:100px"><img src="/late.svg" loading="lazy" width="100" height="100"></figure>`,
  ),
  "/late.svg": {
    delay: 700,
    type: "image/svg+xml",
    body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><rect width="9" height="9" fill="#0f0"/></svg>',
  },
  "/shadow": page(`<x-card></x-card><script>
    document.querySelector("x-card").attachShadow({ mode: "open" }).innerHTML =
      '<div style="width:100px;height:100px"><button style="width:20px;height:20px;padding:0;border:0;background:#f00"></button></div>'
    </script>`),
  "/long": page('<div id="long" style="width:50px;height:20000px;background:#f00"></div>'),
  "/app": page(
    '<main style="height:100vh;overflow:auto"><div id="tall" style="height:3000px;background:linear-gradient(#f00 50%,#00f 50%)"></div></main>',
  ),
  "/masked": page('<div id="box" style="width:100px;height:100px;background:#0f0"><i style="display:block;height:100px"></i></div>'),
  "/error": { status: 500, body: "<nav>oops</nav>" },
});

const capture = (route, selector, options = {}) =>
  context.call("capture_element", { url: context.origin + route, selector, ...options });

/** The colour in the middle, rounded because WebP is lossy. */
async function middle(file) {
  const { data, info } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const start = (Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * 3;
  return [...data.subarray(start, start + 3)].map((value) => Math.round(value / 64));
}

describe("capture_element", { concurrency: 4 }, () => {
  test("saves the first visible match and says that there are more", async () => {
    const { isError, text, content } = await capture("/cards", ".card");
    assert.equal(isError, false, text);
    const result = JSON.parse(text);
    assert.deepEqual(result.box, [20, 80, 300, 200]);
    assert.equal(result.note, "first of 2 visible matches");
    assert.equal(path.dirname(result.image), path.join(context.directory, ".layout-diff", "captures"));
    const { format, width, height } = await sharp(result.image).metadata();
    assert.deepEqual([format, width, height], ["webp", 300, 200]);
    assert.deepEqual(await middle(result.image), [4, 0, 0]);
    assert.equal(content.length, 1, "the image itself is only sent on request");
  });

  test("uses the given screen size", async () => {
    const { text } = await capture("/cards", ".two", { viewport: "mobile:390x844" });
    const result = JSON.parse(text);
    assert.equal(result.viewport, "mobile");
    assert.equal(result.box[2], 100);
    assert.equal(result.note, undefined);
  });

  test("returns the image on request", async () => {
    const { content } = await capture("/cards", "nav", { includeImage: true });
    assert.equal(content[1].type, "image");
    assert.equal(content[1].mimeType, "image/webp");
    const { width, height } = await sharp(Buffer.from(content[1].data, "base64")).metadata();
    assert.equal(width, 1200);
    assert.equal(height, 50);
  });

  test("can replace a capture whose image it has returned", async () => {
    for (let run = 0; run < 3; run++) {
      const { isError, text } = await capture("/cards", ".one", { includeImage: true });
      assert.equal(isError, false, text);
    }
  });

  test("keeps captures of different selectors apart", async () => {
    const [one, two] = await Promise.all([capture("/cards", "div.one"), capture("/cards", "div .one, .two")]);
    assert.notEqual(JSON.parse(one.text).image, JSON.parse(two.text).image);
  });

  test("waits for images that load once they are scrolled into view", async () => {
    const { text } = await capture("/lazy", "figure");
    assert.deepEqual(await middle(JSON.parse(text).image), [0, 4, 0]);
  });

  test("accepts selectors that audit_ui reports inside shadow roots", async () => {
    const audit = await context.audit("/shadow", { viewports: ["mobile:390x844"] });
    const selector = audit.text.match(/[\w.#-]+ >>> [^",]+/)?.[0];
    assert.ok(selector, audit.text);
    const { isError, text } = await capture("/shadow", selector);
    assert.equal(isError, false, text);
    assert.deepEqual(JSON.parse(text).box.slice(2), [20, 20]);
  });

  test("scales down elements that are too long for WebP", async () => {
    const { isError, text } = await capture("/long", "#long");
    assert.equal(isError, false, text);
    assert.equal((await sharp(JSON.parse(text).image).metadata()).height, 16383);
  });

  test("shows all of a tall element, also inside a scrolling container", async () => {
    const { text } = await capture("/app", "#tall");
    const { image } = JSON.parse(text);
    const { width, height } = await sharp(image).metadata();
    assert.equal(height, 3000);
    const bottom = await sharp(image).extract({ left: 0, top: 2900, width, height: 100 }).png().toBuffer();
    assert.deepEqual(await middle(bottom), [0, 0, 4]);
  });

  test("covers masked content", async () => {
    const { text } = await capture("/masked", "#box", { mask: ["i"] });
    assert.notDeepEqual(await middle(JSON.parse(text).image), [0, 4, 0]);
  });

  test("explains what is wrong", async () => {
    const [missing, hidden, invalid, error] = await Promise.all([
      capture("/cards", ".nothing"),
      capture("/cards", "#gone"),
      capture("/cards", "div["),
      capture("/error", "nav"),
    ]);
    assert.match(missing.text, /no element matches \.nothing/);
    assert.match(hidden.text, /#gone is not visible/);
    assert.match(error.text, /answered with status 500/);
    for (const { isError, text } of [missing, hidden, invalid, error]) {
      assert.equal(isError, true);
      assert.equal(text.split("\n").length, 1);
    }
    assert.match(invalid.text, /div\[/);
  });

  test("leaves no file behind when it fails", async () => {
    const { isError } = await capture("/cards", ".absent");
    assert.equal(isError, true);
    assert.ok(!existsSync(path.join(context.directory, ".layout-diff", "captures", "absent.webp")));
  });
});
