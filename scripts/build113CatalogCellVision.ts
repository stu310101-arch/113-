import { readFile, rename, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

type Cell = {
  schoolId: string;
  programCode: string;
  section?: "general" | "apcs" | "art";
  column: "standard" | "multiplier";
  index: number;
  sourceImagePath: string;
  left: number;
  top: number;
  width: number;
  height: number;
  ocrValue: string;
};

type SourceImage = {
  data: Buffer;
  width: number;
  height: number;
};

type Prediction = {
  value: string;
  confidence: number;
  distance: number;
  ocrValue: string;
  source: "archived-official" | "official-image-vision";
};
type CellFeature = {
  pixels: Float64Array;
  inkWidth: number;
  inkHeight: number;
};
type ArchivedDetail = {
  programCode: string;
  firstStage: {
    subjects: string[];
    standards: string[];
    multipliers: string[];
  };
};

const ROOT = new URL("../", import.meta.url);
const MANIFEST_URL = new URL(
  "work/official-113/catalog-cell-manifest.json",
  ROOT,
);
const CATALOG_URL = new URL("work/official-113/catalog.json", ROOT);
const ARCHIVED_DETAILS_URL = new URL(
  "data/official_archived_details_113.json",
  ROOT,
);
const OUTPUT_URL = new URL(
  "data/official_catalog_cell_vision_113.json",
  ROOT,
);
const FEATURE_WIDTH = 48;
const FEATURE_HEIGHT = 24;
const INK_THRESHOLD = 105;
const STANDARD_LABELS = new Set([
  "頂標",
  "前標",
  "均標",
  "後標",
  "底標",
  "A級",
  "B級",
  "C級",
]);
const FIXED_SUBJECTS = ["國文", "英文", "數學A", "數學B", "社會", "自然"];

function isKnownMultiplier(value: string): boolean {
  if (!/^\d+(?:\.\d+)?$/u.test(value)) return false;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= 100;
}

function trustedCellsForDetail(detail: ArchivedDetail): {
  standards: string[];
  multipliers: string[];
} {
  const items = detail.firstStage.subjects.map((subject, index) => ({
    subject,
    standard: detail.firstStage.standards[index] ?? "--",
    multiplier: detail.firstStage.multipliers[index] ?? "--",
  }));
  const standards = FIXED_SUBJECTS.map(
    (subject) => items.find((item) => item.subject === subject)?.standard ?? "--",
  );
  const multipliers = FIXED_SUBJECTS.map(
    (subject) => items.find((item) => item.subject === subject)?.multiplier ?? "--",
  );
  const combination = items.find(
    (item) => !FIXED_SUBJECTS.includes(item.subject) && item.subject !== "--",
  );
  standards.push(combination?.standard ?? "--");
  multipliers.push(combination?.multiplier ?? "--");
  return { standards, multipliers };
}

async function readJson<T>(url: URL): Promise<T> {
  return JSON.parse(await readFile(url, "utf8")) as T;
}

async function writeJsonAtomically(url: URL, value: unknown): Promise<void> {
  const path = fileURLToPath(url);
  const temporary = `${path}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  await rename(temporary, path);
}

async function readSourceImage(path: string): Promise<SourceImage> {
  const { data, info } = await sharp(path)
    .removeAlpha()
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

function featureFor(image: SourceImage, cell: Cell): CellFeature {
  const left = Math.max(0, Math.floor(cell.left));
  const top = Math.max(0, Math.floor(cell.top));
  const right = Math.min(image.width, Math.ceil(cell.left + cell.width));
  const bottom = Math.min(image.height, Math.ceil(cell.top + cell.height));
  let minX = right;
  let maxX = left - 1;
  let minY = bottom;
  let maxY = top - 1;
  for (let y = top; y < bottom; y += 1) {
    for (let x = left; x < right; x += 1) {
      if ((image.data[y * image.width + x] ?? 255) >= INK_THRESHOLD) continue;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
  }
  const feature = new Float64Array(FEATURE_WIDTH * FEATURE_HEIGHT);
  if (maxX < minX || maxY < minY) {
    return { pixels: feature, inkWidth: 0, inkHeight: 0 };
  }

  const sourceWidth = maxX - minX + 1;
  const sourceHeight = maxY - minY + 1;
  const scale = Math.min(
    (FEATURE_WIDTH - 6) / sourceWidth,
    (FEATURE_HEIGHT - 6) / sourceHeight,
  );
  const outputWidth = Math.max(1, Math.round(sourceWidth * scale));
  const outputHeight = Math.max(1, Math.round(sourceHeight * scale));
  const offsetX = Math.floor((FEATURE_WIDTH - outputWidth) / 2);
  const offsetY = Math.floor((FEATURE_HEIGHT - outputHeight) / 2);
  for (let outputY = 0; outputY < outputHeight; outputY += 1) {
    const sourceY = Math.min(
      maxY,
      minY + Math.floor((outputY * sourceHeight) / outputHeight),
    );
    for (let outputX = 0; outputX < outputWidth; outputX += 1) {
      const sourceX = Math.min(
        maxX,
        minX + Math.floor((outputX * sourceWidth) / outputWidth),
      );
      if (
        (image.data[sourceY * image.width + sourceX] ?? 255) < INK_THRESHOLD
      ) {
        feature[(offsetY + outputY) * FEATURE_WIDTH + offsetX + outputX] = 1;
      }
    }
  }
  return {
    pixels: feature,
    inkWidth: sourceWidth,
    inkHeight: sourceHeight,
  };
}

function distance(left: Float64Array, right: Float64Array): number {
  let total = 0;
  for (let index = 0; index < left.length; index += 1) {
    const difference = left[index]! - right[index]!;
    total += difference * difference;
  }
  return total / left.length;
}

function featureHash(feature: Float64Array): string {
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  feature.forEach((value, index) => {
    if (value === 0) return;
    first = Math.imul(first ^ index, 0x01000193);
    second = Math.imul(second ^ (index + 1), 0x85ebca6b);
  });
  return `${first >>> 0}:${second >>> 0}`;
}

function modelFor(
  samples: ReadonlyMap<string, readonly Float64Array[]>,
): {
  exact: Map<string, { value: string; confidence: number }>;
  prototypes: Map<string, Float64Array[]>;
} {
  const patterns = new Map<
    string,
    {
      feature: Float64Array;
      votes: Map<string, number>;
    }
  >();
  for (const [label, features] of samples) {
    for (const feature of features) {
      const hash = featureHash(feature);
      const pattern = patterns.get(hash) ?? {
        feature,
        votes: new Map<string, number>(),
      };
      pattern.votes.set(label, (pattern.votes.get(label) ?? 0) + 1);
      patterns.set(hash, pattern);
    }
  }
  const exact = new Map<string, { value: string; confidence: number }>();
  const prototypes = new Map<string, Float64Array[]>();
  const representativesByLabel = new Map<
    string,
    Array<{ feature: Float64Array; count: number }>
  >();
  for (const [hash, pattern] of patterns) {
    const ranked = [...pattern.votes]
      .sort((left, right) => right[1] - left[1]);
    const best = ranked[0];
    if (!best) continue;
    const total = ranked.reduce((sum, entry) => sum + entry[1], 0);
    const secondCount = ranked[1]?.[1] ?? 0;
    exact.set(hash, {
      value: best[0],
      confidence: (best[1] - secondCount) / Math.max(1, total),
    });
    const representatives = representativesByLabel.get(best[0]) ?? [];
    representatives.push({ feature: pattern.feature, count: best[1] });
    representativesByLabel.set(best[0], representatives);
  }
  for (const [label, representatives] of representativesByLabel) {
    prototypes.set(
      label,
      representatives
        .sort((left, right) => right.count - left.count)
        .slice(0, 24)
        .map((pattern) => pattern.feature),
    );
  }
  for (const label of samples.keys()) {
    if (!prototypes.has(label)) {
      const fallback = samples.get(label)?.[0];
      if (fallback) prototypes.set(label, [fallback]);
    }
  }
  return { exact, prototypes };
}

function predict(
  feature: Float64Array,
  model: ReturnType<typeof modelFor>,
): Omit<Prediction, "ocrValue" | "source"> {
  const exact = model.exact.get(featureHash(feature));
  if (exact) {
    return {
      value: exact.value,
      distance: 0,
      confidence: exact.confidence,
    };
  }
  const ranked = [...model.prototypes].map(([value, representatives]) => ({
    value,
    distance: Math.min(
      ...representatives.map((representative) =>
        distance(feature, representative),
      ),
    ),
  })).sort((left, right) => left.distance - right.distance);
  const best = ranked[0];
  const second = ranked[1];
  if (!best) throw new Error("No vision prototypes were built.");
  return {
    value: best.value,
    distance: best.distance,
    confidence: (second?.distance ?? 1) - best.distance,
  };
}

async function main(): Promise<void> {
  const [manifest, catalog, archivedDocument] = await Promise.all([
    readJson<{ academicYear: number; cells: Cell[] }>(MANIFEST_URL),
    readJson<{
      programs: Array<{
        programCode: string;
        raw: { requiresApcs: boolean; listRowHtml: string };
      }>;
    }>(CATALOG_URL),
    readJson<{ academicYear: number; details: ArchivedDetail[] }>(
      ARCHIVED_DETAILS_URL,
    ),
  ]);
  if (manifest.academicYear !== 113 || archivedDocument.academicYear !== 113) {
    throw new Error("Catalog vision inputs must be for academic year 113.");
  }
  const specialCodes = new Set(
    catalog.programs
      .filter(
        (program) =>
          program.raw.requiresApcs ||
          program.raw.listRowHtml.includes(">是<"),
      )
      .map((program) => program.programCode),
  );
  const imagePaths = [...new Set(manifest.cells.map((cell) => cell.sourceImagePath))];
  const images = new Map<string, SourceImage>();
  for (const path of imagePaths) {
    images.set(path, await readSourceImage(path));
  }

  const entries = manifest.cells
    .filter((cell) => !specialCodes.has(cell.programCode))
    .map((cell) => {
      const image = images.get(cell.sourceImagePath);
      if (!image) throw new Error(`Missing source image ${cell.sourceImagePath}`);
      return { cell, feature: featureFor(image, cell) };
    });
  const trustedStandards = new Map<string, string>();
  const trustedMultipliers = new Map<string, string>();
  for (const detail of archivedDocument.details) {
    const trusted = trustedCellsForDetail(detail);
    trusted.standards.forEach((value, index) => {
      if (value !== "--" && !STANDARD_LABELS.has(value)) {
        throw new Error(
          `Unsupported official standard ${detail.programCode}:${index}=${value}`,
        );
      }
      trustedStandards.set(`${detail.programCode}:${index}`, value);
    });
    trusted.multipliers.forEach((value, index) => {
      if (value !== "--" && !isKnownMultiplier(value)) {
        throw new Error(
          `Unsupported official multiplier ${detail.programCode}:${index}=${value}`,
        );
      }
      trustedMultipliers.set(`${detail.programCode}:${index}`, value);
    });
  }

  function samplesFor(
    excludedCodes: ReadonlySet<string> = new Set(),
  ): {
    standards: Map<string, Float64Array[]>;
    multipliers: Map<string, Float64Array[]>;
  } {
    const standards = new Map<string, Float64Array[]>();
    const multipliers = new Map<string, Float64Array[]>();
    for (const entry of entries) {
      if (excludedCodes.has(entry.cell.programCode)) continue;
      const key = `${entry.cell.programCode}:${entry.cell.index}`;
      const trusted =
        entry.cell.column === "standard"
          ? trustedStandards.get(key)
          : trustedMultipliers.get(key);
      if (trusted === undefined) continue;
      const target = entry.cell.column === "standard" ? standards : multipliers;
      const samples = target.get(trusted) ?? [];
      samples.push(entry.feature.pixels);
      target.set(trusted, samples);
    }
    return { standards, multipliers };
  }

  const holdoutCodes = new Set(
    archivedDocument.details
      .filter((detail) => Number(detail.programCode.slice(-3, -1)) % 5 === 0)
      .map((detail) => detail.programCode),
  );
  const holdoutTraining = samplesFor(holdoutCodes);
  const holdoutModels = {
    standard: modelFor(holdoutTraining.standards),
    multiplier: modelFor(holdoutTraining.multipliers),
  };
  const holdout = {
    standard: {
      total: 0,
      matching: 0,
      skippedUnknownLabel: 0,
      mismatches: [] as Array<{
        key: string;
        expected: string;
        actual: string;
        confidence: number;
      }>,
    },
    multiplier: {
      total: 0,
      matching: 0,
      skippedUnknownLabel: 0,
      mismatches: [] as Array<{
        key: string;
        expected: string;
        actual: string;
        confidence: number;
      }>,
    },
  };
  const holdoutObservations = {
    standard: [] as Array<{ matching: boolean; confidence: number }>,
    multiplier: [] as Array<{ matching: boolean; confidence: number }>,
  };
  for (const entry of entries) {
    if (!holdoutCodes.has(entry.cell.programCode)) continue;
    const key = `${entry.cell.programCode}:${entry.cell.index}`;
    const trusted =
      entry.cell.column === "standard"
        ? trustedStandards.get(key)
        : trustedMultipliers.get(key);
    if (trusted === undefined) continue;
    const model = holdoutModels[entry.cell.column];
    const check = holdout[entry.cell.column];
    if (!model.prototypes.has(trusted)) {
      check.skippedUnknownLabel += 1;
      continue;
    }
    const prediction = predict(entry.feature.pixels, model);
    check.total += 1;
    const matching = prediction.value === trusted;
    holdoutObservations[entry.cell.column].push({
      matching,
      confidence: prediction.confidence,
    });
    if (matching) check.matching += 1;
    else {
      check.mismatches.push({
        key,
        expected: trusted,
        actual: prediction.value,
        confidence: prediction.confidence,
      });
    }
  }
  const confidenceThresholds = [0, 0.01, 0.02, 0.03, 0.05, 0.1, 0.2, 0.5];
  const holdoutCalibration = Object.fromEntries(
    (["standard", "multiplier"] as const).map((column) => [
      column,
      confidenceThresholds.map((threshold) => {
        const retained = holdoutObservations[column].filter(
          (entry) => entry.confidence >= threshold,
        );
        return {
          threshold,
          retained: retained.length,
          matching: retained.filter((entry) => entry.matching).length,
        };
      }),
    ]),
  );

  const officialSamples = samplesFor();
  const standardModel = modelFor(officialSamples.standards);
  const multiplierModel = modelFor(officialSamples.multipliers);
  const standards: Record<string, Prediction> = {};
  const multipliers: Record<string, Prediction> = {};
  for (const entry of entries) {
    const model =
      entry.cell.column === "standard"
        ? standardModel
        : multiplierModel;
    const key = `${entry.cell.programCode}:${entry.cell.index}`;
    const trusted =
      entry.cell.column === "standard"
        ? trustedStandards.get(key)
        : trustedMultipliers.get(key);
    const prediction: Prediction = trusted === undefined
      ? {
          ...predict(entry.feature.pixels, model),
          ocrValue: entry.cell.ocrValue,
          source: "official-image-vision",
        }
      : {
          value: trusted,
          distance: 0,
          confidence: 1,
          ocrValue: entry.cell.ocrValue,
          source: "archived-official",
        };
    if (entry.cell.column === "standard") standards[key] = prediction;
    else multipliers[key] = prediction;
  }
  await writeJsonAtomically(OUTPUT_URL, {
    academicYear: 113,
    generatedAt: new Date().toISOString(),
    method:
      "Fixed-cell classifier trained on 881 archived official 113 program-detail tables and applied to the official 113 screening report images",
    feature: {
      width: FEATURE_WIDTH,
      height: FEATURE_HEIGHT,
      inkThreshold: INK_THRESHOLD,
    },
    excludedSpecialProgramCount: specialCodes.size,
    archivedOfficialProgramCount: archivedDocument.details.length,
    sampleCounts: {
      standards: Object.fromEntries(
        [...officialSamples.standards].map(([label, values]) => [label, values.length]),
      ),
      multipliers: Object.fromEntries(
        [...officialSamples.multipliers].map(([label, values]) => [label, values.length]),
      ),
    },
    holdout,
    holdoutCalibration,
    standards,
    multipliers,
  });
  console.log(
    `Catalog cell vision holdout: standards ${holdout.standard.matching}/${holdout.standard.total}; ` +
      `multipliers ${holdout.multiplier.matching}/${holdout.multiplier.total}.`,
  );
}

await main();
