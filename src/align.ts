/** Decoded RGBA pixels. */
export interface Raw {
  data: Buffer;
  width: number;
  height: number;
}

export interface Shift {
  /** First row of the moved content in the old image. */
  from: number;
  /** Rows it moved down, or up if negative. */
  by: number;
  /** Rows of the new image just above it, where the cause is. */
  gap: { top: number; bottom: number };
}

export interface Alignment {
  before: Raw;
  after: Raw;
  /** The row of the new image that each aligned row belongs to. */
  rows: number[];
  shift?: Shift;
}

interface Run {
  before: number;
  after: number;
  length: number;
}

/** Gradients are drawn a shade differently once they move. Out of 255, per colour channel. */
const ROW_TOLERANCE = 3;
/** Limits time and memory for pages that have little in common, which are compared as they are. */
const MAX_EDITS = 3_000;
/** Shorter runs are mostly the empty lines between texts that have nothing to do with each other. */
const MIN_RUN = 4;
const MIN_SHIFTED_RUN = 16;
const CHUNKS = 32;

const rowOf = ({ data, width }: Raw, y: number) => data.subarray(y * width * 4, (y + 1) * width * 4);
const isPlain = (row: Buffer) => row.subarray(4).equals(row.subarray(0, -4));

/** Average brightness of pieces of each row, to tell most different rows apart quickly. */
function summarise(image: Raw): Float32Array {
  const summary = new Float32Array(image.height * CHUNKS);
  const counts = new Float32Array(CHUNKS);
  for (let x = 0; x < image.width; x++) counts[Math.floor((x * CHUNKS) / image.width)]! += 3;
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const index = (y * image.width + x) * 4;
      const { data } = image;
      summary[y * CHUNKS + Math.floor((x * CHUNKS) / image.width)]! +=
        data[index]! + data[index + 1]! + data[index + 2]!;
    }
    for (let chunk = 0; chunk < CHUNKS; chunk++) {
      if (counts[chunk]) summary[y * CHUNKS + chunk]! /= counts[chunk]!;
    }
  }
  return summary;
}

function rowComparer(before: Raw, after: Raw): (a: number, b: number) => boolean {
  const summaryBefore = summarise(before);
  const summaryAfter = summarise(after);
  return (a, b) => {
    for (let chunk = 0; chunk < CHUNKS; chunk++) {
      const difference = summaryBefore[a * CHUNKS + chunk]! - summaryAfter[b * CHUNKS + chunk]!;
      if (Math.abs(difference) > ROW_TOLERANCE) return false;
    }
    const rowBefore = rowOf(before, a);
    const rowAfter = rowOf(after, b);
    if (rowBefore.equals(rowAfter)) return true;
    for (let index = 0; index < rowBefore.length; index++) {
      if (Math.abs(rowBefore[index]! - rowAfter[index]!) > ROW_TOLERANCE) return false;
    }
    return true;
  };
}

/** Counts the rows below the last content, which fill up a page that is shorter than the screen. */
function emptyEnd(image: Raw, limit: number): number {
  const last = rowOf(image, image.height - 1);
  let rows = 0;
  while (isPlain(last) && rows < limit && rowOf(image, image.height - 1 - rows).equals(last)) rows++;
  return rows;
}

/** Finds the rows that both images share, in order, with the Myers algorithm that text diffs use. */
function findRuns(before: Raw, after: Raw): Run[] | undefined {
  const isSame = rowComparer(before, after);
  const shortest = Math.min(before.height, after.height);
  let top = 0;
  while (top < shortest && isSame(top, top)) top++;
  // Starting at the last content finds the exact shift, also in gradients with similar rows.
  const endBefore = before.height - emptyEnd(before, before.height - top);
  const endAfter = after.height - emptyEnd(after, after.height - top);
  let bottom = 0;
  while (
    bottom < Math.min(endBefore, endAfter) - top &&
    isSame(endBefore - 1 - bottom, endAfter - 1 - bottom)
  ) {
    bottom++;
  }
  const n = endBefore - top - bottom;
  const m = endAfter - top - bottom;

  // furthest[k] is how far into the old image a path with k more removed than added rows gets.
  const limit = Math.min(n + m, MAX_EDITS);
  const offset = limit + 1;
  const furthest = new Int32Array(2 * limit + 3);
  const history: Int32Array[] = [];
  const goesDown = (reached: Int32Array, centre: number, k: number, edits: number) =>
    k === -edits || (k !== edits && reached[centre + k - 1]! < reached[centre + k + 1]!);
  let found = false;
  for (let edits = 0; edits <= limit && !found; edits++) {
    history.push(furthest.slice(offset - edits - 1, offset + edits + 2));
    for (let k = -edits; k <= edits; k += 2) {
      let x = goesDown(furthest, offset, k, edits)
        ? furthest[offset + k + 1]!
        : furthest[offset + k - 1]! + 1;
      while (x < n && x - k < m && isSame(top + x, top + x - k)) x++;
      furthest[offset + k] = x;
      if (x === n && k === n - m) {
        found = true;
        break;
      }
    }
  }
  if (!found) return undefined;

  const runs: Run[] = [];
  let x = n;
  let y = m;
  for (let edits = history.length - 1; edits >= 0; edits--) {
    const reached = history[edits]!;
    const centre = edits + 1;
    const k = x - y;
    const down = goesDown(reached, centre, k, edits);
    const start = edits === 0 ? 0 : down ? reached[centre + k + 1]! : reached[centre + k - 1]! + 1;
    if (x > start) runs.push({ before: top + start, after: top + start - k, length: x - start });
    x = down ? start : start - 1;
    y = down ? start - k - 1 : start - k;
  }
  runs.reverse();
  const inner = runs.filter((run) => run.length >= MIN_RUN);
  return [
    { before: 0, after: 0, length: top },
    ...inner,
    { before: endBefore - bottom, after: endAfter - bottom, length: bottom },
  ];
}

function findShift(before: Raw, runs: Run[]): Shift | undefined {
  const hasContent = (run: Run) => {
    for (let y = run.before; y < run.before + run.length; y++) {
      if (!isPlain(rowOf(before, y))) return true;
    }
    return false;
  };
  const moved = runs.filter(
    (run) => run.after !== run.before && run.length >= MIN_SHIFTED_RUN && hasContent(run),
  );
  const longest = moved.toSorted((a, b) => b.length - a.length)[0];
  if (!longest) return undefined;
  const by = longest.after - longest.before;
  // Fractional heights make parts of the same content move one row more or less.
  const first = moved.find((run) => Math.abs(run.after - run.before - by) <= 1) ?? longest;
  const previous = runs[runs.indexOf(first) - 1];
  const top = previous ? previous.after + previous.length : 0;
  return { from: first.before, by, gap: { top, bottom: Math.max(top + 1, first.after) } };
}

/**
 * When something grows or shrinks, everything below it moves, and a plain comparison would report
 * the rest of the page as changed. This puts rows that show the same next to each other and fills
 * the gaps with background. Both images must have the same width.
 */
export function align(before: Raw, after: Raw, matchRows: boolean): Alignment {
  const runs = (matchRows ? findRuns(before, after) : undefined) ?? [];
  const pairs: [Buffer, Buffer, number][] = [];
  const end: Run = { before: before.height, after: after.height, length: 0 };
  let y = { before: 0, after: 0 };

  for (const run of [...runs, end]) {
    const rowsBefore = run.before - y.before;
    const rowsAfter = run.after - y.after;
    const filler = (image: Raw, next: number) => {
      const above = rowOf(image, Math.max(next - 1, 0));
      const below = rowOf(image, Math.min(next, image.height - 1));
      return !isPlain(above) && isPlain(below) ? below : above;
    };
    const fillBefore = filler(before, run.before);
    const fillAfter = filler(after, run.after);
    for (let row = 0; row < Math.max(rowsBefore, rowsAfter); row++) {
      pairs.push([
        row < rowsBefore ? rowOf(before, y.before + row) : fillBefore,
        row < rowsAfter ? rowOf(after, y.after + row) : fillAfter,
        Math.min(y.after + Math.min(row, Math.max(rowsAfter - 1, 0)), after.height - 1),
      ]);
    }
    for (let row = 0; row < run.length; row++) {
      pairs.push([rowOf(before, run.before + row), rowOf(after, run.after + row), run.after + row]);
    }
    y = { before: run.before + run.length, after: run.after + run.length };
  }

  const size = { width: before.width, height: pairs.length };
  return {
    before: { ...size, data: Buffer.concat(pairs.map(([row]) => row)) },
    after: { ...size, data: Buffer.concat(pairs.map(([, row]) => row)) },
    rows: pairs.map(([, , row]) => row),
    shift: findShift(before, runs),
  };
}
