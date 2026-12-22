import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Page } from "playwright";
import pixelmatch from "pixelmatch";
import sharp from "sharp";
import { align, type Raw } from "./align.js";
import { loadBaselines } from "./baseline.js";
import { capturePage, type CaptureOptions } from "./capture.js";
import { installPageHelpers, type PageHelpers } from "./page-helpers.js";
import { DEFAULT_VIEWPORTS, locate, parseViewport, type Viewport, type WaitFor } from "./page.js";
import { projectPath } from "./project.js";

/** Changed pixels in the same or a neighbouring cell belong to one region. */
const CELL = 16;
const MAX_REGIONS = 8;
const MAX_LINES = 22;
/** Some images and maps are not drawn exactly the same every time. */
const MIN_REGION_PIXELS = 4;
/** Space left around the changes in the saved image. */
const IMAGE_MARGIN = 40;

/** Defined in the page by `installPageHelpers`. */
declare const layoutDiff: PageHelpers;

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Region extends Box {
  pixels: number;
}

export interface DiffOptions {
  url?: string;
  baseline?: string;
  referenceUrl?: string;
  referenceImage?: string;
  viewports?: Viewport[];
  waitFor: WaitFor;
  threshold: number;
  selector?: string;
  mask: string[];
}

interface Before {
  image: Buffer;
  /** Not set for a design image, which has no browser and may have another scale. */
  browser?: string;
  method?: CaptureOptions["method"];
  /** Where the selected element was, if the old page could be asked. */
  box?: Box;
}

interface Comparison {
  name: string;
  loadBefore: () => Promise<Before>;
  after: CaptureOptions;
}

async function decode(image: Buffer, crop?: Box, width?: number): Promise<Raw> {
  let pipeline = sharp(image, { limitInputPixels: false });
  if (crop) {
    const size = await pipeline.metadata();
    const right = Math.min(size.width, crop.x + crop.width);
    const bottom = Math.min(size.height, crop.y + crop.height);
    if (right <= crop.x || bottom <= crop.y) throw new Error("the element is outside the old screenshot");
    pipeline = pipeline.extract({
      left: crop.x,
      top: crop.y,
      width: right - crop.x,
      height: bottom - crop.y,
    });
  }
  if (width) pipeline = pipeline.resize({ width });
  const { data, info } = await pipeline.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/** Adds empty space on the right, for elements that changed their width. */
function toWidth(image: Raw, width: number): Raw {
  if (image.width === width) return image;
  const data = Buffer.alloc(width * image.height * 4);
  for (let y = 0; y < image.height; y++) {
    image.data.copy(data, y * width * 4, y * image.width * 4, (y + 1) * image.width * 4);
  }
  return { data, width, height: image.height };
}

/** Groups the pixels that pixelmatch painted pure red; it draws unchanged ones in grey. */
function findRegions({ data, width, height }: Raw): Region[] {
  const isChanged = (x: number, y: number) => {
    const index = (y * width + x) * 4;
    return data[index] === 255 && data[index + 1] === 0 && data[index + 2] === 0;
  };
  const columns = Math.ceil(width / CELL);
  const cells = new Map<number, { left: number; top: number; right: number; bottom: number; pixels: number }>();
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!isChanged(x, y)) continue;
      const key = Math.floor(y / CELL) * columns + Math.floor(x / CELL);
      const cell = cells.get(key);
      if (!cell) cells.set(key, { left: x, top: y, right: x, bottom: y, pixels: 1 });
      else {
        cell.left = Math.min(cell.left, x);
        cell.right = Math.max(cell.right, x);
        cell.bottom = y;
        cell.pixels++;
      }
    }
  }

  const regions: Region[] = [];
  for (const start of [...cells.keys()]) {
    const region = cells.get(start);
    if (!region) continue;
    cells.delete(start);
    const queue = [start];
    for (let key = queue.pop(); key !== undefined; key = queue.pop()) {
      const column = key % columns;
      for (const dy of [-1, 0, 1]) {
        for (const dx of [-1, 0, 1]) {
          if (column + dx < 0 || column + dx >= columns) continue;
          const neighbour = key + dy * columns + dx;
          const cell = cells.get(neighbour);
          if (!cell) continue;
          cells.delete(neighbour);
          queue.push(neighbour);
          region.left = Math.min(region.left, cell.left);
          region.top = Math.min(region.top, cell.top);
          region.right = Math.max(region.right, cell.right);
          region.bottom = Math.max(region.bottom, cell.bottom);
          region.pixels += cell.pixels;
        }
      }
    }
    regions.push({
      x: region.left,
      y: region.top,
      width: region.right - region.left + 1,
      height: region.bottom - region.top + 1,
      pixels: region.pixels,
    });
  }
  return regions
    .filter((region) => region.pixels >= MIN_REGION_PIXELS)
    .sort((a, b) => b.pixels - a.pixels);
}

/** Runs inside the page. Names the smallest element that holds most of each box. */
function nameBoxes(boxes: Box[]): string[] {
  const visible = layoutDiff
    .elements()
    .filter((element) => element.checkVisibility({ opacityProperty: true, visibilityProperty: true }));
  const candidates = visible.map((element) => {
    const { left, top, width, height } = element.getBoundingClientRect();
    return { element, left: left + scrollX, top: top + scrollY, width, height, area: width * height };
  });
  return boxes.map((box) => {
    let best: (typeof candidates)[number] | undefined;
    for (const candidate of candidates) {
      if (best && candidate.area > best.area) continue;
      const overlapX =
        Math.min(candidate.left + candidate.width, box.x + box.width) - Math.max(candidate.left, box.x);
      const overlapY =
        Math.min(candidate.top + candidate.height, box.y + box.height) - Math.max(candidate.top, box.y);
      if (overlapX <= 0 || overlapY <= 0) continue;
      if (overlapX * overlapY >= 0.8 * box.width * box.height) best = candidate;
    }
    return best && best.element !== document.documentElement ? layoutDiff.selectorFor(best.element) : "body";
  });
}

async function elementBox(page: Page, selector: string, screenshot: Buffer): Promise<Box> {
  const element = locate(page, selector).first();
  if ((await element.count()) === 0) throw new Error(`no element matches ${selector} on ${page.url()}`);
  const box = await element.boundingBox();
  const { width, height } = await sharp(screenshot, { limitInputPixels: false }).metadata();
  const left = Math.max(0, Math.floor(box?.x ?? 0));
  const top = Math.max(0, Math.floor(box?.y ?? 0));
  const right = Math.min(width, Math.ceil((box?.x ?? 0) + (box?.width ?? 0)));
  const bottom = Math.min(height, Math.ceil((box?.y ?? 0) + (box?.height ?? 0)));
  if (right <= left || bottom <= top) throw new Error(`${selector} is not visible on ${page.url()}`);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

async function saveDiffImage(name: string, viewport: Viewport, diff: Raw, regions: Region[]): Promise<string> {
  const file = projectPath(".layout-diff", "diffs", `${name}-${viewport.name}.png`);
  await mkdir(path.dirname(file), { recursive: true });
  const top = Math.max(0, Math.min(...regions.map((region) => region.y)) - IMAGE_MARGIN);
  const bottom = Math.min(
    diff.height,
    Math.max(...regions.map((region) => region.y + region.height)) + IMAGE_MARGIN,
  );
  await sharp(diff.data, {
    raw: { width: diff.width, height: diff.height, channels: 4 },
    limitInputPixels: false,
  })
    .extract({ left: 0, top, width: diff.width, height: bottom - top })
    .png()
    .toFile(file);
  return file;
}

interface Result {
  viewport: string;
  summary: Record<string, unknown>;
  regions: Record<string, unknown>[];
  image?: string;
}

async function compare(
  { name, loadBefore, after }: Comparison,
  { threshold, selector }: DiffOptions,
): Promise<Result | undefined> {
  const { viewport } = after;
  const before = await loadBefore();
  return capturePage({ ...after, method: before.method }, async (screenshot, page) => {
    const crop = selector ? await elementBox(page, selector, screenshot.image) : undefined;
    const [oldImage, newImage] = await Promise.all([
      before.browser
        ? // A baseline has no page to look the element up in, so it uses the current place.
          decode(before.image, before.box ?? crop)
        : decode(before.image, undefined, crop?.width ?? viewport.width),
      decode(screenshot.image, crop),
    ]);

    const width = Math.max(oldImage.width, newImage.width);
    // A design image never has exactly the same rows as a page.
    const canMatchRows = before.browser !== undefined && oldImage.width === newImage.width;
    const aligned = align(toWidth(oldImage, width), toWidth(newImage, width), canMatchRows);
    const { height } = aligned.before;
    const diff: Raw = { data: Buffer.alloc(width * height * 4), width, height };
    pixelmatch(aligned.before.data, aligned.after.data, diff.data, width, height, { threshold });
    const regions = findRegions(diff);
    const heightChange = newImage.height - oldImage.height;
    const widthChange = newImage.width - oldImage.width;
    if (regions.length === 0 && !heightChange && !widthChange && !aligned.shift) return undefined;

    const left = crop?.x ?? 0;
    const pageRow = (y: number) => aligned.rows[y]! + (crop?.y ?? 0);
    const boxes = regions.slice(0, MAX_REGIONS).map((region) => {
      const top = pageRow(region.y);
      const bottom = pageRow(region.y + region.height - 1);
      return { x: region.x + left, y: top, width: region.width, height: bottom - top + 1 };
    });
    await page.evaluate(installPageHelpers);

    const changedPixels = regions.reduce((sum, region) => sum + region.pixels, 0);
    const summary: Record<string, unknown> = {
      viewport: viewport.name,
      diffPercent: Number(((changedPixels / (width * height)) * 100).toPrecision(3)),
      changedPixels,
    };
    // A page only gets wider than the screen when something overflows it.
    if (widthChange) summary.widthChange = widthChange;
    if (heightChange) summary.heightChange = heightChange;
    if (aligned.shift) {
      const { from, by, gap } = aligned.shift;
      // The edges of the gap are uncertain where the background continues, its middle is not.
      const middle = Math.floor((gap.top + gap.bottom - 1) / 2) + (crop?.y ?? 0);
      const cause = { x: left, y: middle, width: newImage.width, height: 1 };
      const [element] = await page.evaluate(nameBoxes, [cause]);
      const old = from + (crop?.y ?? 0);
      summary.shift = `content from y=${old} moved ${Math.abs(by)}px ${by > 0 ? "down" : "up"}, starting in ${element}`;
    }
    if (before.browser && before.browser !== screenshot.browser) {
      summary.note = `baseline was taken with ${before.browser}, now ${screenshot.browser}`;
    }
    if (regions.length === 0) return { viewport: viewport.name, summary, regions: [] };
    const names = await page.evaluate(nameBoxes, boxes);
    return {
      viewport: viewport.name,
      summary: { ...summary, regionCount: regions.length },
      regions: boxes.map(({ x, y, width: w, height: h }, index) => ({
        element: names[index],
        box: [x, y, w, h],
        pixels: regions[index]!.pixels,
      })),
      image: await saveDiffImage(name, viewport, diff, regions),
    };
  });
}

/** Valid JSON with one line per screen size and region, within the line limit. */
function formatResults(results: Result[], unchanged: string[]): string {
  if (results.length === 0) return JSON.stringify({ status: "identical", viewports: unchanged });
  const perResult = Math.min(MAX_REGIONS, Math.floor(MAX_LINES / results.length) - 2);
  const entries = results.map(({ summary, regions, image }) => {
    if (regions.length === 0) return JSON.stringify(summary);
    const lines = regions.slice(0, perResult).map((region) => JSON.stringify(region));
    const head = JSON.stringify({ ...summary, image }).slice(0, -1);
    return `${head},"regions":[\n${lines.join(",\n")}]}`;
  });
  return `{"status":"changed","identical":${JSON.stringify(unchanged)},"changed":[\n${entries.join(",\n")}\n]}`;
}

async function planComparisons(options: DiffOptions): Promise<Comparison[]> {
  const { url, baseline, referenceUrl, referenceImage, waitFor, mask, selector } = options;
  if ([baseline, referenceUrl, referenceImage].filter((source) => source !== undefined).length !== 1) {
    throw new Error("pass exactly one of baseline, referenceUrl or referenceImage");
  }
  if (baseline !== undefined) {
    const saved = await loadBaselines(baseline, options.viewports);
    return saved.map(({ image, info }) => ({
      name: baseline,
      loadBefore: async () => ({ image, browser: info.browser, method: info.method }),
      after: {
        url: url ?? info.url,
        viewport: info.viewport,
        waitFor: info.waitFor,
        mask: [...info.mask, ...mask],
      },
    }));
  }

  if (!url) throw new Error("url is required unless you compare with a baseline");
  if (referenceImage !== undefined) {
    const [viewport, ...others] = options.viewports ?? [];
    if (!viewport || others.length) {
      throw new Error("pass the one viewport that referenceImage shows, e.g. desktop:1440x900");
    }
    const loadBefore = async () => {
      try {
        return { image: await sharp(projectPath(referenceImage)).png().toBuffer() };
      } catch (error) {
        throw new Error(`cannot read ${referenceImage}: ${error instanceof Error ? error.message : error}`);
      }
    };
    return [{ name: "reference", loadBefore, after: { url, viewport, waitFor, mask } }];
  }

  return (options.viewports ?? DEFAULT_VIEWPORTS.map(parseViewport)).map((viewport) => {
    const settings = { viewport, waitFor, mask };
    return {
      name: "reference",
      loadBefore: () =>
        capturePage({ url: referenceUrl!, ...settings }, async (screenshot, page) => ({
          ...screenshot,
          box: selector ? await elementBox(page, selector, screenshot.image) : undefined,
        })),
      after: { url, ...settings },
    };
  });
}

export async function visualDiff(options: DiffOptions): Promise<{ text: string; images: string[] }> {
  const comparisons = await planComparisons(options);
  const results = await Promise.all(comparisons.map((comparison) => compare(comparison, options)));
  const changed = results.filter((result) => result !== undefined);
  const unchanged = comparisons
    .filter((_, index) => !results[index])
    .map(({ after }) => after.viewport.name);
  return {
    text: formatResults(changed, unchanged),
    images: changed.flatMap(({ image }) => image ?? []),
  };
}
