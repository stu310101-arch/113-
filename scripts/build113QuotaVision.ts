import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

type ManifestCell = {
  programCode: string;
  order: number;
  imagePath: string;
};
type Program = {
  programCode: string;
  raw: { officialRowCount: number };
};
type Detail = { programCode: string; quota: number };
type Glyph = { feature: Float64Array };

const ROOT = new URL("../", import.meta.url);
const MANIFEST_URL = new URL("work/official-113/quota-cells/manifest.json", ROOT);
const CATALOG_URL = new URL("work/official-113/catalog.json", ROOT);
const DETAILS_URL = new URL("data/official_archived_details_113.json", ROOT);
const OUTPUT_URL = new URL("data/official_quota_vision_113.json", ROOT);
const FEATURE_WIDTH = 24;
const FEATURE_HEIGHT = 32;

async function readJson<T>(url: URL): Promise<T> {
  return JSON.parse(await readFile(url, "utf8")) as T;
}

async function writeJson(url: URL, value: unknown): Promise<void> {
  await mkdir(new URL("./", url), { recursive: true });
  const path = fileURLToPath(url);
  const temporary = `${path}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  await rename(temporary, path);
}

async function glyphsFor(imagePath: string): Promise<Glyph[]> {
  const source = await sharp(imagePath)
    .removeAlpha()
    .greyscale()
    .threshold(128)
    .raw()
    .toBuffer({ resolveWithObject: true });
  const columnCounts = new Uint32Array(source.info.width);
  let minY = source.info.height;
  let maxY = -1;
  for (let y = 0; y < source.info.height; y += 1) {
    for (let x = 0; x < source.info.width; x += 1) {
      if ((source.data[y * source.info.width + x] ?? 255) >= 128) continue;
      columnCounts[x] += 1;
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
  }
  const connectedGroups: Array<{ left: number; right: number }> = [];
  let start = -1;
  for (let x = 0; x <= columnCounts.length; x += 1) {
    if ((columnCounts[x] ?? 0) > 0 && start < 0) start = x;
    if ((columnCounts[x] ?? 0) === 0 && start >= 0) {
      if (x - start >= 3) connectedGroups.push({ left: start, right: x });
      start = -1;
    }
  }
  if (minY > maxY) return [];
  const globalGlyphHeight = maxY - minY + 1;
  const clusters: Array<Array<{ left: number; right: number }>> = [];
  for (const group of connectedGroups) {
    const cluster = clusters.at(-1);
    if (
      !cluster ||
      group.left - cluster.at(-1)!.right > globalGlyphHeight * 0.45
    ) {
      clusters.push([group]);
    } else {
      cluster.push(group);
    }
  }
  const primaryGroups = clusters
    .sort((left, right) => {
      const leftWidth = left.at(-1)!.right - left[0]!.left;
      const rightWidth = right.at(-1)!.right - right[0]!.left;
      return rightWidth - leftWidth;
    })[0] ?? [];
  const primaryLeft = primaryGroups[0]?.left ?? 0;
  const primaryRight = primaryGroups.at(-1)?.right ?? source.info.width;
  let glyphMinY = source.info.height;
  let glyphMaxY = -1;
  for (let y = 0; y < source.info.height; y += 1) {
    for (let x = primaryLeft; x < primaryRight; x += 1) {
      if ((source.data[y * source.info.width + x] ?? 255) >= 128) continue;
      glyphMinY = Math.min(glyphMinY, y);
      glyphMaxY = Math.max(glyphMaxY, y);
    }
  }
  const glyphHeight = glyphMaxY - glyphMinY + 1;
  function splitGroup(group: { left: number; right: number }): Array<{
    left: number;
    right: number;
  }> {
    const width = group.right - group.left;
    if (width / glyphHeight < 0.72) return [group];
    const searchLeft = group.left + Math.floor(width * 0.22);
    const searchRight = group.left + Math.ceil(width * 0.78);
    let boundary = -1;
    let minimum = Number.POSITIVE_INFINITY;
    for (let x = searchLeft; x < searchRight; x += 1) {
      if (columnCounts[x]! < minimum) {
        minimum = columnCounts[x]!;
        boundary = x;
      }
    }
    const maximumBridge = glyphHeight * (width / glyphHeight >= 0.9 ? 0.35 : 0.2);
    if (boundary < 0 || minimum > maximumBridge) return [group];
    const left = { left: group.left, right: boundary };
    const right = { left: boundary + 1, right: group.right };
    if (left.right - left.left < 3 || right.right - right.left < 3) return [group];
    return [...splitGroup(left), ...splitGroup(right)];
  }
  const groups = primaryGroups.flatMap(splitGroup);
  const glyphs: Glyph[] = [];
  for (const group of groups) {
    const normalized = await sharp(source.data, { raw: source.info })
      .extract({
        left: group.left,
        top: glyphMinY,
        width: group.right - group.left,
        height: glyphHeight,
      })
      .resize(FEATURE_WIDTH, FEATURE_HEIGHT, {
        fit: "contain",
        background: "#ffffff",
        kernel: sharp.kernel.nearest,
      })
      .threshold(128)
      .removeAlpha()
      .greyscale()
      .raw()
      .toBuffer();
    glyphs.push({
      feature: Float64Array.from(normalized, (value) => (value < 128 ? 1 : 0)),
    });
  }
  return glyphs;
}

function distance(left: Float64Array, right: Float64Array): number {
  let total = 0;
  for (let index = 0; index < left.length; index += 1) {
    const difference = left[index]! - right[index]!;
    total += difference * difference;
  }
  return total / left.length;
}

async function main(): Promise<void> {
  const [manifest, catalog, archived] = await Promise.all([
    readJson<{ cells: ManifestCell[] }>(MANIFEST_URL),
    readJson<{ programs: Program[] }>(CATALOG_URL),
    readJson<{ details: Detail[] }>(DETAILS_URL),
  ]);
  const rowCountByCode = new Map(
    catalog.programs.map((program) => [program.programCode, program.raw.officialRowCount]),
  );
  const detailByCode = new Map(
    archived.details.map((detail) => [detail.programCode, detail.quota]),
  );
  const glyphsByCell = new Map<string, Glyph[]>();
  let completed = 0;
  for (const cell of manifest.cells) {
    glyphsByCell.set(
      `${cell.programCode}:${cell.order}`,
      await glyphsFor(cell.imagePath),
    );
    completed += 1;
    if (completed % 250 === 0) console.log(`${completed}/${manifest.cells.length} crops`);
  }

  const samples = Array.from({ length: 10 }, () => [] as Float64Array[]);
  let trainingPrograms = 0;
  for (const [programCode, quota] of detailByCode) {
    if (rowCountByCode.get(programCode) !== 1) continue;
    const glyphs = glyphsByCell.get(`${programCode}:1`) ?? [];
    const digits = String(quota).split("").map(Number);
    if (glyphs.length !== digits.length) continue;
    digits.forEach((digit, index) => samples[digit]!.push(glyphs[index]!.feature));
    trainingPrograms += 1;
  }
  const prototypes = samples.map((digitSamples, digit) => {
    if (digitSamples.length === 0) throw new Error(`No official samples for digit ${digit}.`);
    const prototype = new Float64Array(FEATURE_WIDTH * FEATURE_HEIGHT);
    for (const sample of digitSamples) {
      sample.forEach((value, index) => {
        prototype[index] += value;
      });
    }
    prototype.forEach((_, index) => {
      prototype[index] /= digitSamples.length;
    });
    return prototype;
  });

  const cells: Array<{
    programCode: string;
    order: number;
    value: number;
    confidence: number;
    digits: Array<{ digit: number; score: number; margin: number }>;
  }> = [];
  for (const cell of manifest.cells) {
    const glyphs = glyphsByCell.get(`${cell.programCode}:${cell.order}`) ?? [];
    if (glyphs.length === 0) throw new Error(`No quota glyphs for ${cell.programCode}:${cell.order}.`);
    const predictions = glyphs.map((glyph) => {
      const scores = prototypes
        .map((prototype, digit) => ({ digit, score: distance(glyph.feature, prototype) }))
        .sort((left, right) => left.score - right.score);
      return {
        digit: scores[0]!.digit,
        score: scores[0]!.score,
        margin: scores[1]!.score - scores[0]!.score,
      };
    });
    cells.push({
      programCode: cell.programCode,
      order: cell.order,
      value: Number(predictions.map((prediction) => prediction.digit).join("")),
      confidence: Math.min(...predictions.map((prediction) => prediction.margin)),
      digits: predictions,
    });
  }
  const visionByCode = new Map(
    cells
      .filter((cell) => cell.order === 1)
      .map((cell) => [cell.programCode, cell.value]),
  );
  const evaluation = archived.details.map((detail) => ({
    programCode: detail.programCode,
    expected: detail.quota,
    actual:
      rowCountByCode.get(detail.programCode) === 1
        ? visionByCode.get(detail.programCode)
        : undefined,
  }));
  const evaluated = evaluation.filter((entry) => entry.actual !== undefined);
  const mismatches = evaluated.filter((entry) => entry.actual !== entry.expected);
  await writeJson(OUTPUT_URL, {
    academicYear: 113,
    generatedAt: new Date().toISOString(),
    method: "Digit-shape classifier trained only on archived official 113 program quotas",
    trainingPrograms,
    sampleCounts: Object.fromEntries(samples.map((digitSamples, digit) => [digit, digitSamples.length])),
    evaluation: {
      evaluatedPrograms: evaluated.length,
      matchingPrograms: evaluated.length - mismatches.length,
      accuracy: (evaluated.length - mismatches.length) / evaluated.length,
      mismatches,
    },
    cells,
  });
  console.log(
    `Quota vision: ${trainingPrograms} training programs, ` +
      `${evaluated.length - mismatches.length}/${evaluated.length} exact official matches.`,
  );
  if (mismatches.length > 0) {
    console.log(mismatches.slice(0, 50));
    process.exitCode = 1;
  }
}

await main();
