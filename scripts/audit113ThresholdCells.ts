import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

type CatalogProgram = {
  programCode: string;
  programName: string;
  quota: number | null;
  items: Array<{ label: string; multiplier: string }>;
  raw: { requiresApcs: boolean; listRowHtml: string };
};
type Cell = {
  schoolId: string;
  programCode: string;
  variantIndex: number;
  genderText: string;
  quota: number | null;
  order: number;
  sourceImagePath: string;
  left: number;
  top: number;
  width: number;
  height: number;
  ocrText: string;
};
type Candidate = { source: string; value: number | null; confidence?: number };
type AuditEntry = {
  key: string;
  programCode: string;
  programName: string;
  variantIndex: number;
  genderText: string;
  order: number;
  maximum: number;
  ocrText: string;
  candidates: Candidate[];
  reasons: string[];
  cell: Cell;
};

const ROOT = new URL("../", import.meta.url);
const CATALOG_URL = new URL("work/official-113/catalog.json", ROOT);
const MANIFEST_URL = new URL(
  "work/official-113/catalog-threshold-cell-manifest.json",
  ROOT,
);
const TARGETED_URL = new URL("work/official-113/threshold-cell-ocr.json", ROOT);
const VISION_URL = new URL("data/official_threshold_vision_113.json", ROOT);
const OVERRIDES_URL = new URL(
  "data/official_threshold_overrides_113.json",
  ROOT,
);
const PROGRAMS_URL = new URL("data/programs_113.json", ROOT);
const OUTPUT_URL = new URL("work/official-113/threshold-audit.json", ROOT);
const SHEET_DIRECTORY = new URL("work/official-113/threshold-audit/", ROOT);
const REOCR_DIRECTORY = new URL("work/official-113/threshold-reocr-cells/", ROOT);
const REOCR_MANIFEST_URL = new URL(
  "work/official-113/threshold-reocr-manifest.json",
  ROOT,
);

async function readJson<T>(url: URL): Promise<T> {
  return JSON.parse(await readFile(url, "utf8")) as T;
}

async function writeJsonAtomically(url: URL, value: unknown): Promise<void> {
  const path = fileURLToPath(url);
  const temporary = `${path}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  await rename(temporary, path);
}

function trailingCandidates(text: string): number[] {
  const compact = text.normalize("NFKC").replace(/\s+/gu, "");
  const values: number[] = [];
  const direct = compact.match(/(\d{1,2})$/u)?.[1];
  if (direct) values.push(Number(direct));
  const substituted = compact
    .replace(/[Ss](\d)$/u, "5$1")
    .replace(/[Oo](\d)$/u, "0$1")
    .replace(/[Il](\d)$/u, "1$1")
    .match(/(\d{1,2})$/u)?.[1];
  if (substituted) values.push(Number(substituted));
  return [...new Set(values.filter((value) => Number.isInteger(value)))];
}

function subjectsInLabel(label: string): string[] {
  const compact = label.replace(/\s+/gu, "");
  const subjects: string[] = [];
  const matches = [
    ["國文", /國文|國/u],
    ["英文", /英文|英/u],
    ["數A", /數學A|數A/u],
    ["數B", /數學B|數B/u],
    ["社會", /社會|社/u],
    ["自然", /自然|自/u],
  ] as const;
  for (const [subject, pattern] of matches) {
    if (pattern.test(compact)) subjects.push(subject);
  }
  return subjects;
}

function ruleMaximums(program: CatalogProgram): number[] {
  const groups = new Map<number, Set<string>>();
  for (const item of program.items) {
    if (!/^\d+(?:\.\d+)?$/u.test(item.multiplier)) continue;
    const multiplier = Number(item.multiplier);
    if (!(multiplier > 0)) continue;
    const group = groups.get(multiplier) ?? new Set<string>();
    for (const subject of subjectsInLabel(item.label)) group.add(subject);
    groups.set(multiplier, group);
  }
  return [...groups]
    .sort(([left], [right]) => right - left)
    .map(([, subjects]) => subjects.size * 15);
}

function isSpecial(program: CatalogProgram): boolean {
  return program.raw.requiresApcs || program.raw.listRowHtml.includes(">是<");
}

function xml(value: string): string {
  return value
    .replace(/&/gu, "&amp;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;")
    .replace(/"/gu, "&quot;");
}

async function renderSheets(entries: readonly AuditEntry[]): Promise<string[]> {
  await mkdir(SHEET_DIRECTORY, { recursive: true });
  const paths: string[] = [];
  const perSheet = 24;
  const columns = 3;
  const tileWidth = 640;
  const tileHeight = 150;
  const images = new Map<string, sharp.Sharp>();
  for (let start = 0; start < entries.length; start += perSheet) {
    const page = entries.slice(start, start + perSheet);
    const rows = Math.ceil(page.length / columns);
    const composites: sharp.OverlayOptions[] = [];
    for (let index = 0; index < page.length; index += 1) {
      const entry = page[index]!;
      const column = index % columns;
      const row = Math.floor(index / columns);
      let source = images.get(entry.cell.sourceImagePath);
      if (!source) {
        source = sharp(entry.cell.sourceImagePath);
        images.set(entry.cell.sourceImagePath, source);
      }
      const crop = await source
        .clone()
        .extract({
          left: entry.cell.left,
          top: entry.cell.top,
          width: entry.cell.width,
          height: entry.cell.height,
        })
        .resize({ width: 600, height: 92, fit: "contain", background: "#ffffff" })
        .png()
        .toBuffer();
      const candidateText = entry.candidates
        .map((candidate) => `${candidate.source}=${candidate.value}`)
        .join(" ");
      const label = Buffer.from(
        `<svg width="${tileWidth}" height="${tileHeight}">
          <rect width="100%" height="100%" fill="white" stroke="#222"/>
          <text x="12" y="20" font-family="Arial, Microsoft JhengHei" font-size="15" fill="#111">${xml(entry.key)} max=${entry.maximum} ${xml(candidateText)}</text>
          <text x="12" y="142" font-family="Arial, Microsoft JhengHei" font-size="14" fill="#333">OCR: ${xml(entry.ocrText)}</text>
        </svg>`,
      );
      composites.push({ input: label, left: column * tileWidth, top: row * tileHeight });
      composites.push({ input: crop, left: column * tileWidth + 20, top: row * tileHeight + 30 });
    }
    const pageNumber = Math.floor(start / perSheet) + 1;
    const path = fileURLToPath(new URL(`sheet-${String(pageNumber).padStart(2, "0")}.png`, SHEET_DIRECTORY));
    await sharp({
      create: {
        width: columns * tileWidth,
        height: rows * tileHeight,
        channels: 3,
        background: "#ffffff",
      },
    }).composite(composites).png().toFile(path);
    paths.push(path);
  }
  return paths;
}

async function writeReocrCrops(entries: readonly AuditEntry[]): Promise<void> {
  await mkdir(REOCR_DIRECTORY, { recursive: true });
  const cells = [] as Array<{
    programCode: string;
    originalProgramCode: string;
    variantIndex: number;
    order: number;
    imagePath: string;
    tailImagePath: string;
  }>;
  for (const entry of entries) {
    const stem = `${entry.programCode}-v${entry.variantIndex}-${entry.order}`;
    const imageUrl = new URL(`${stem}.png`, REOCR_DIRECTORY);
    const tailUrl = new URL(`${stem}-tail.png`, REOCR_DIRECTORY);
    const extracted = sharp(entry.cell.sourceImagePath).extract({
      left: entry.cell.left,
      top: entry.cell.top,
      width: entry.cell.width,
      height: entry.cell.height,
    });
    await extracted
      .clone()
      .resize({ width: entry.cell.width * 8, kernel: sharp.kernel.lanczos3 })
      .greyscale()
      .sharpen()
      .threshold(180)
      .extend({ top: 30, bottom: 30, left: 30, right: 30, background: "white" })
      .png()
      .toFile(fileURLToPath(imageUrl));
    const tailLeft = Math.floor(entry.cell.width * 0.42);
    await extracted
      .clone()
      .extract({
        left: tailLeft,
        top: 0,
        width: entry.cell.width - tailLeft,
        height: entry.cell.height,
      })
      .resize({ width: (entry.cell.width - tailLeft) * 10, kernel: sharp.kernel.lanczos3 })
      .greyscale()
      .sharpen()
      .threshold(180)
      .extend({ top: 30, bottom: 30, left: 30, right: 30, background: "white" })
      .png()
      .toFile(fileURLToPath(tailUrl));
    cells.push({
      programCode: `${entry.programCode}v${entry.variantIndex}`,
      originalProgramCode: entry.programCode,
      variantIndex: entry.variantIndex,
      order: entry.order,
      imagePath: fileURLToPath(imageUrl),
      tailImagePath: fileURLToPath(tailUrl),
    });
  }
  await writeJsonAtomically(REOCR_MANIFEST_URL, {
    schemaVersion: 1,
    academicYear: 113,
    generatedAt: new Date().toISOString(),
    cells,
  });
}

async function main(): Promise<void> {
  const [catalog, manifest, targeted, vision, overrides, currentPrograms] =
    await Promise.all([
      readJson<{ programs: CatalogProgram[] }>(CATALOG_URL),
      readJson<{ cells: Cell[] }>(MANIFEST_URL),
      readJson<{
        cells?: Array<{
          programCode: string;
          order: number;
          text?: string;
          mainText?: string;
          tailText?: string;
        }>;
      }>(TARGETED_URL).catch(() => ({ cells: [] })),
      readJson<{
        cells: Array<{
          programCode: string;
          order: number;
          value: number | null;
          confidence: number;
        }>;
      }>(VISION_URL),
      readJson<{ values?: Record<string, number | null> }>(OVERRIDES_URL),
      readJson<
        Array<{
          programCode: string;
          screeningRules?: Array<{ minScore: number }>;
        }>
      >(PROGRAMS_URL),
    ]);
  const targetedByKey = new Map(
    (targeted.cells ?? []).map((cell) => [`${cell.programCode}:${cell.order}`, cell]),
  );
  const visionByKey = new Map(
    vision.cells.map((cell) => [`${cell.programCode}:${cell.order}`, cell]),
  );
  const currentByCode = new Map(
    currentPrograms.map((program) => [program.programCode, program]),
  );
  const cellsByCode = new Map<string, Cell[]>();
  for (const cell of manifest.cells) {
    const cells = cellsByCode.get(cell.programCode) ?? [];
    cells.push(cell);
    cellsByCode.set(cell.programCode, cells);
  }
  const entries: AuditEntry[] = [];
  let relevantCellCount = 0;
  for (const program of catalog.programs) {
    if (isSpecial(program)) continue;
    const maximums = ruleMaximums(program);
    if (maximums.length === 0) continue;
    const programCells = cellsByCode.get(program.programCode) ?? [];
    const variants = new Map<number, Cell[]>();
    for (const cell of programCells) {
      const cells = variants.get(cell.variantIndex) ?? [];
      cells.push(cell);
      variants.set(cell.variantIndex, cells);
    }
    const primaryCells = variants.get(0) ?? [];
    const secondaryCells = variants.get(1) ?? [];
    const isGenderVariant =
      variants.size === 2 &&
      primaryCells[0]?.quota !== null &&
      secondaryCells[0]?.quota !== null &&
      (primaryCells[0]?.quota ?? 0) + (secondaryCells[0]?.quota ?? 0) === program.quota &&
      /[男女]/u.test(`${primaryCells[0]?.genderText ?? ""}${secondaryCells[0]?.genderText ?? ""}`);
    const selectedVariants = isGenderVariant ? [0, 1] : [0];
    for (const variantIndex of selectedVariants) {
      const variantCells = variants.get(variantIndex) ?? [];
      for (let index = 0; index < maximums.length; index += 1) {
        const cell = variantCells.find((candidate) => candidate.order === index + 1);
        if (!cell) continue;
        relevantCellCount += 1;
        const maximum = maximums[index]!;
        const key = `${program.programCode}:${variantIndex}:${index + 1}`;
        const candidates: Candidate[] = [];
        const catalogValues = trailingCandidates(cell.ocrText).filter(
          (value) => value >= 0 && value <= maximum,
        );
        if (catalogValues.length === 1) {
          candidates.push({ source: "catalog", value: catalogValues[0]! });
        }
        if (variantIndex === 0) {
          const legacyKey = `${program.programCode}:${index + 1}`;
          if (Object.prototype.hasOwnProperty.call(overrides.values ?? {}, `${program.programCode}-${index + 1}`)) {
            candidates.push({
              source: "manual",
              value: overrides.values?.[`${program.programCode}-${index + 1}`] ?? null,
              confidence: 1,
            });
          }
          const targetedCell = targetedByKey.get(legacyKey);
          const targetedValues = [
            targetedCell?.text ?? "",
            targetedCell?.mainText ?? "",
            targetedCell?.tailText ?? "",
          ].flatMap(trailingCandidates).filter((value) => value <= maximum);
          const uniqueTargeted = [...new Set(targetedValues)];
          if (uniqueTargeted.length === 1) {
            candidates.push({ source: "targeted", value: uniqueTargeted[0]! });
          }
          const visionCell = visionByKey.get(legacyKey);
          if (
            visionCell &&
            visionCell.confidence >= 0.07 &&
            (visionCell.value === null || visionCell.value <= maximum)
          ) {
            candidates.push({
              source: "vision",
              value: visionCell.value,
              confidence: visionCell.confidence,
            });
          }
          const currentScore =
            currentByCode.get(program.programCode)?.screeningRules?.[index]?.minScore;
          if (currentScore !== undefined && currentScore <= maximum) {
            candidates.push({ source: "current", value: currentScore });
          }
        }
        const reasons: string[] = [];
        const nonCurrentValues = [...new Set(
          candidates
            .filter((candidate) => candidate.source !== "current")
            .map((candidate) => candidate.value),
        )];
        if (catalogValues.length !== 1) reasons.push("missing-catalog-score");
        if (catalogValues.length > 1) reasons.push("ambiguous-catalog-score");
        if (nonCurrentValues.length > 1) reasons.push("independent-source-conflict");
        const current = candidates.find((candidate) => candidate.source === "current")?.value;
        if (
          current !== undefined &&
          catalogValues.length === 1 &&
          current !== catalogValues[0]
        ) {
          reasons.push("current-data-conflict");
        }
        if (reasons.length > 0) {
          entries.push({
            key,
            programCode: program.programCode,
            programName: program.programName,
            variantIndex,
            genderText: cell.genderText,
            order: index + 1,
            maximum,
            ocrText: cell.ocrText,
            candidates,
            reasons,
            cell,
          });
        }
      }
    }
  }
  const manualEntries = entries.filter(
    (entry) =>
      !/\d{1,2}$/u.test(entry.ocrText) ||
      entry.reasons.includes("independent-source-conflict") ||
      entry.reasons.includes("ambiguous-catalog-score"),
  );
  const sheets = await renderSheets(manualEntries);
  await writeReocrCrops(manualEntries);
  await writeJsonAtomically(OUTPUT_URL, {
    academicYear: 113,
    generatedAt: new Date().toISOString(),
    relevantCellCount,
    auditEntryCount: entries.length,
    manualAuditEntryCount: manualEntries.length,
    sheets,
    entries,
  });
  console.log(
    `Threshold audit: ${entries.length}/${relevantCellCount} cells require review; ${sheets.length} sheets.`,
  );
}

await main();
