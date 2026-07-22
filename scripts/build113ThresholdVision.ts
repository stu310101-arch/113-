import { readFile, writeFile } from "node:fs/promises";
import sharp from "sharp";

type ManifestCell = {
  programCode: string;
  order: number;
  imagePath: string;
  tailImagePath?: string;
};
type Program = { programCode: string; raw: { officialRowCount: number } };
type Detail = { programCode: string; quota: number };
type Glyph = { feature: Float64Array };
type CellOcr = { programCode: string; order: number; text?: string };

const root = new URL("../", import.meta.url);
const featureWidth = 24;
const featureHeight = 32;

async function readJson<T>(relativePath: string): Promise<T> {
  return JSON.parse(await readFile(new URL(relativePath, root), "utf8")) as T;
}

async function glyphsFor(
  imagePath: string,
  thresholdTail = false,
): Promise<Glyph[]> {
  const pipeline = sharp(imagePath).removeAlpha().greyscale();
  const source = await pipeline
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
  if (minY > maxY) return [];
  const connectedGroups: Array<{ left: number; right: number }> = [];
  let start = -1;
  for (let x = 0; x <= columnCounts.length; x += 1) {
    if ((columnCounts[x] ?? 0) > 0 && start < 0) start = x;
    if ((columnCounts[x] ?? 0) === 0 && start >= 0) {
      if (x - start >= 3) connectedGroups.push({ left: start, right: x });
      start = -1;
    }
  }
  const globalGlyphHeight = maxY - minY + 1;
  if (globalGlyphHeight < source.info.height * 0.18) return [];
  // A Chinese subject label can remain on the left side of the tail crop. Its
  // glyph is close to square, while the official score digits are narrower.
  // Keep only the last one or two digit-shaped components.
  let primaryGroups: Array<{ left: number; right: number }>;
  if (thresholdTail) {
    primaryGroups = connectedGroups
      .filter((group) => (group.right - group.left) / globalGlyphHeight < 0.65)
      .slice(-2);
  } else {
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
    primaryGroups = clusters
      .sort((left, right) => {
        const leftWidth = left.at(-1)!.right - left[0]!.left;
        const rightWidth = right.at(-1)!.right - right[0]!.left;
        return rightWidth - leftWidth;
      })[0] ?? [];
  }
  if (primaryGroups.length === 0) return [];
  const primaryLeft = primaryGroups[0]!.left;
  const primaryRight = primaryGroups.at(-1)!.right;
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
  const digitLike = primaryGroups.flatMap(splitGroup);
  const glyphs: Glyph[] = [];
  for (const group of digitLike) {
    const normalized = await sharp(source.data, { raw: source.info })
      .extract({
        left: group.left,
        top: glyphMinY,
        width: group.right - group.left,
        height: glyphHeight,
      })
      .resize(featureWidth, featureHeight, {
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

const [thresholdManifest, quotaManifest, catalog, archived, targetedOcr] =
  await Promise.all([
    readJson<{ cells: ManifestCell[] }>(
      "work/official-113/threshold-cells/manifest.json",
    ),
    readJson<{ cells: ManifestCell[] }>(
      "work/official-113/quota-cells/manifest.json",
    ),
    readJson<{ programs: Program[] }>("work/official-113/catalog.json"),
    readJson<{ details: Detail[] }>("data/official_archived_details_113.json"),
    readJson<{ cells?: CellOcr[] }>(
      "work/official-113/threshold-cell-ocr.json",
    ).catch(() => ({ cells: [] })),
  ]);

const rowCountByCode = new Map(
  catalog.programs.map((program) => [program.programCode, program.raw.officialRowCount]),
);
const quotaPathByCode = new Map(
  quotaManifest.cells
    .filter((cell) => cell.order === 1)
    .map((cell) => [cell.programCode, cell.imagePath]),
);
const samples = Array.from({ length: 10 }, () => [] as Float64Array[]);
const thresholdSamples = Array.from({ length: 10 }, () => [] as Float64Array[]);
for (const detail of archived.details) {
  if (rowCountByCode.get(detail.programCode) !== 1) continue;
  const path = quotaPathByCode.get(detail.programCode);
  if (!path) continue;
  const glyphs = await glyphsFor(path);
  const digits = String(detail.quota).split("").map(Number);
  if (glyphs.length !== digits.length) continue;
  digits.forEach((digit, index) => samples[digit]!.push(glyphs[index]!.feature));
}
const ocrByCell = new Map(
  (targetedOcr.cells ?? []).map((cell) => [
    `${cell.programCode}:${cell.order}`,
    [...new Set((cell.text ?? "").match(/\d{1,2}/gu) ?? [])],
  ]),
);
const thresholdGlyphs = new Map<string, Glyph[]>();
for (const cell of thresholdManifest.cells) {
  const key = `${cell.programCode}:${cell.order}`;
  const glyphs = await glyphsFor(cell.tailImagePath ?? cell.imagePath, true);
  thresholdGlyphs.set(key, glyphs);
  const values = ocrByCell.get(key) ?? [];
  if (values.length !== 1) continue;
  const digits = values[0]!.split("").map(Number);
  if (glyphs.length !== digits.length) continue;
  digits.forEach((digit, index) => {
    samples[digit]!.push(glyphs[index]!.feature);
    thresholdSamples[digit]!.push(glyphs[index]!.feature);
  });
}
thresholdSamples.forEach((digitSamples, digit) => {
  if (digitSamples.length === 0) {
    throw new Error(`缺少數字 ${digit} 的官方訓練樣本`);
  }
});

const cells = [] as Array<{
  programCode: string;
  order: number;
  value: number | null;
  confidence: number;
}>;
let completed = 0;
for (const cell of thresholdManifest.cells) {
  const glyphs = thresholdGlyphs.get(`${cell.programCode}:${cell.order}`) ?? [];
  if (glyphs.length === 0) {
    cells.push({ programCode: cell.programCode, order: cell.order, value: null, confidence: 1 });
    continue;
  }
  const predictions = glyphs.map((glyph) => {
    const scores = thresholdSamples
      .map((digitSamples, digit) => ({
        digit,
        score: Math.min(
          ...digitSamples.map((sample) => distance(glyph.feature, sample)),
        ),
      }))
      .sort((left, right) => left.score - right.score);
    return {
      digit: scores[0]!.digit,
      margin: scores[1]!.score - scores[0]!.score,
    };
  });
  cells.push({
    programCode: cell.programCode,
    order: cell.order,
    value: Number(predictions.map((prediction) => prediction.digit).join("")),
    confidence: Math.min(...predictions.map((prediction) => prediction.margin)),
  });
  completed += 1;
  if (completed % 250 === 0) console.log(`${completed}/${thresholdManifest.cells.length} 門檻格`);
}

const comparable = cells.flatMap((cell) => {
  const values = ocrByCell.get(`${cell.programCode}:${cell.order}`) ?? [];
  return values.length === 1 && cell.value !== null
    ? [{ expected: Number(values[0]), actual: cell.value }]
    : [];
});
const matching = comparable.filter((entry) => entry.expected === entry.actual).length;
await writeFile(
  new URL("data/official_threshold_vision_113.json", root),
  `${JSON.stringify(
    {
      academicYear: 113,
      method: "Digit-shape classifier trained only on official 113 quota and high-confidence threshold cells",
      sampleCounts: Object.fromEntries(samples.map((value, digit) => [digit, value.length])),
      thresholdSampleCounts: Object.fromEntries(
        thresholdSamples.map((value, digit) => [digit, value.length]),
      ),
      ocrCrossCheck: { comparable: comparable.length, matching },
      cells,
    },
    null,
    2,
  )}\n`,
  "utf8",
);
console.log(
  `門檻影像辨識完成 ${cells.length} 格；與唯一數字 OCR 交叉比對 ${matching}/${comparable.length}`,
);
