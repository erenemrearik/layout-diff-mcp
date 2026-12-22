import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { capturePage, type CaptureOptions, type Screenshot } from "./capture.js";
import type { Viewport } from "./page.js";
import { projectPath } from "./project.js";

/** What a later comparison needs to take the same screenshot again. */
export interface BaselineInfo extends Required<CaptureOptions> {
  browser: string;
  savedAt: string;
}

const baselineFolder = (name: string) => projectPath(".layout-diff", "baselines", name);

export interface SaveOptions extends Omit<CaptureOptions, "viewport"> {
  name: string;
  viewports: Viewport[];
  overwrite: boolean;
}

export async function saveBaseline(options: SaveOptions): Promise<string> {
  const { name, viewports, overwrite, ...capture } = options;
  const targets = viewports.map((viewport) => ({
    viewport,
    file: path.join(baselineFolder(name), `${viewport.name}.png`),
  }));
  const existing = targets.filter(({ file }) => existsSync(file));
  if (existing.length && !overwrite) {
    const names = existing.map(({ viewport }) => viewport.name).join(", ");
    throw new Error(
      `baseline "${name}" already exists for ${names}; pass overwrite: true to replace it with the current page`,
    );
  }

  // Write only once every capture has worked, so a failure cannot leave a mixed baseline.
  const captures = await Promise.all(
    targets.map(async (target) => ({
      ...target,
      ...(await capturePage<Screenshot>(
        { ...capture, viewport: target.viewport },
        async (screenshot) => screenshot,
      )),
    })),
  );
  for (const { file, image, viewport, browser, method } of captures) {
    const savedAt = new Date().toISOString();
    const info: BaselineInfo = { ...capture, viewport, method, browser, savedAt };
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, image);
    await writeFile(file.replace(/\.png$/, ".json"), `${JSON.stringify(info, null, 2)}\n`);
  }
  return JSON.stringify({ status: "saved", name, files: targets.map(({ file }) => file) });
}

/** Loads all screen sizes of a baseline, or only those with the names of `viewports`. */
export async function loadBaselines(
  name: string,
  viewports?: Viewport[],
): Promise<{ image: Buffer; info: BaselineInfo }[]> {
  const folder = baselineFolder(name);
  const files = await readdir(folder).catch(() => [] as string[]);
  const saved = files.filter((file) => file.endsWith(".json")).map((file) => file.slice(0, -5));
  if (saved.length === 0) {
    throw new Error(`no baseline "${name}" in ${path.dirname(folder)}; save one with save_baseline first`);
  }
  const wanted = viewports?.map((viewport) => viewport.name) ?? saved;
  const missing = wanted.filter((viewport) => !saved.includes(viewport));
  if (missing.length) {
    throw new Error(`baseline "${name}" has no ${missing.join(", ")}, only ${saved.join(", ")}`);
  }
  const loaded = await Promise.all(
    wanted.map(async (viewport) => ({
      image: await readFile(path.join(folder, `${viewport}.png`)),
      info: JSON.parse(await readFile(path.join(folder, `${viewport}.json`), "utf8")) as BaselineInfo,
    })),
  );
  return loaded.sort((a, b) => a.info.viewport.width - b.info.viewport.width);
}
