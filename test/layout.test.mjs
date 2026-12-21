import assert from "node:assert/strict";
import { test } from "node:test";
import { setUp } from "./helpers.mjs";

const page = (body, css = "") =>
  `<!doctype html><style>body{margin:0}${css}</style><body>${body}</body>`;
const svg = { type: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="60"/>' };
const touchButton = "button{width:60px;height:60px;padding:0}";

const context = setUp({
  "/ok.svg": svg,
  "/wide-box": page('<main><section class="hero"><p>text</p></section></main>', ".hero{width:600px}"),
  "/long-word": page(`<main><p class="intro">${"W".repeat(200)}</p></main>`),
  "/carousel": page('<div class="track"><div style="width:2000px">slides</div></div>', ".track{overflow-x:auto}"),
  "/clipped": page('<div style="width:2000px">wide</div>', "body{overflow-x:hidden}"),
  "/images": page(`<img src="/gone.png" alt="Team" width="60" height="60"><img src="/ok.svg" alt="">
    <img src="/ok.svg" class="plain">
    <div style="height:20000px"></div><img src="/ok.svg" alt="Late" loading="lazy">`),
  "/names": page(
    `<button class="icon"><svg></svg></button><button aria-label="Close"></button>
     <button><img src="/ok.svg" alt="Search"></button><span id="l">Menu</span><button aria-labelledby="l"></button>
     <button><i title="Upvote"></i></button>`,
    touchButton,
  ),
  "/crowded": page('<nav><button class="a">1</button><button class="b">2</button></nav>', "button{width:16px;height:16px;padding:0;border:0}"),
  "/spaced": page('<nav><button class="a">1</button></nav>', "button{width:16px;height:16px;padding:0;border:0}"),
  "/exempt": page(`<p>Read the <a href="#x">terms</a> before you go on.</p>
    <label><input type="checkbox"> Agree</label>
    <a href="#main" style="position:absolute;left:-999px">Skip</a>
    <a href="#home"><img src="/ok.svg" alt="Home"></a>`),
  "/utility-classes": page(
    '<div><div class="md:w-1/2 card"></div><div class="md:w-1/2 card wide"></div></div>',
    ".card{height:10px}.wide{width:900px}",
  ),
  "/nested": page(
    `<table class="a"><tr><td><div><img src="/ok.svg" alt=""></div></td></tr></table>
     <table class="b"><tr><td><div><img src="/ok.svg"></div></td></tr></table>`,
  ),
  "/redirect": `<script>location.replace("/wide-box")</script>`,
});

async function issuesOn(path, viewports = ["mobile:390x844"]) {
  const { isError, text } = await context.audit(path, { viewports });
  assert.equal(isError, false, text);
  return (JSON.parse(text).issues || []).map((issue) => `${issue.type}: ${issue.detail}`);
}

test("names the outermost box that is wider than the screen", async () => {
  assert.deepEqual(await issuesOn("/wide-box"), [
    "horizontal-overflow: page is 210px wider than the screen: section.hero (+210px)",
  ]);
  assert.deepEqual(await issuesOn("/wide-box", ["desktop:1440x900"]), []);
});

test("names the element whose text sticks out", async () => {
  const [issue, ...rest] = await issuesOn("/long-word");
  assert.match(issue, /^horizontal-overflow: page is \d+px wider than the screen: p\.intro \(\+\d+px\)$/);
  assert.deepEqual(rest, []);
});

test("accepts scrollable areas and pages that clip their overflow", async () => {
  assert.deepEqual(await issuesOn("/carousel"), []);
  assert.deepEqual(await issuesOn("/clipped"), []);
});

test("reports a broken image once, and only images without an alt attribute", async () => {
  assert.deepEqual(await issuesOn("/images"), [
    `broken-image: img:nth-of-type(1) ${context.origin}/gone.png`,
    "missing-alt: 1 without alt: img.plain",
  ]);
});

test("finds only controls that have no accessible name", async () => {
  assert.deepEqual(await issuesOn("/names"), [
    "unlabelled-control: 1 without an accessible name: button.icon",
  ]);
});

test("separates crowded small targets from merely small ones", async () => {
  assert.deepEqual(await issuesOn("/crowded"), [
    "tap-target: 2 under 24px and too close together (WCAG AA): button.a (16x16), button.b (16x16)",
  ]);
  assert.deepEqual(await issuesOn("/spaced"), [
    "tap-target: 1 under the recommended 44px: button.a (16x16)",
  ]);
});

test("checks tap targets only on narrow screens", async () => {
  assert.deepEqual(await issuesOn("/crowded", ["desktop:1440x900"]), []);
});

test("skips links in sentences, native checkboxes and hidden skip links", async () => {
  assert.deepEqual(await issuesOn("/exempt"), []);
});

test("builds selectors without class names that need escaping", async () => {
  assert.deepEqual(await issuesOn("/utility-classes"), [
    "horizontal-overflow: page is 510px wider than the screen: div.card.wide (+510px)",
  ]);
});

test("shortens the path to a deeply nested element", async () => {
  assert.deepEqual(await issuesOn("/nested"), ["missing-alt: 1 without alt: table.b img"]);
});

test("audits the page that a client-side redirect leads to", async () => {
  assert.equal((await issuesOn("/redirect")).length, 1);
});
