import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

type Box = { x: number; y: number; width: number; height: number };
type Word = { text: string; boundingBox: Box };
type OcrDocument = {
  image: { width: number; height: number };
  lines: Array<{ text?: string; words: Word[] }>;
};
type Source = {
  schoolId: string;
  schoolName: string;
  reportHtmlUrl: string;
  reportImageUrl: string;
  collegeListUrl: string;
};
type BaseProgram = {
  programCode: string;
  programName: string;
  reviewReasons?: string[];
};
type CatalogItem = { label: string; standard: string; multiplier: string };
type CatalogProgram = {
  schoolId: string;
  schoolName: string;
  programCode: string;
  programName: string;
  quota: number | null;
  detailUrl: string;
  items: CatalogItem[];
  source: { listUrl: string; detailUrl: string };
  raw: {
    quota: string;
    listRowHtml: string;
    firstStage: {
      labels: string[];
      standards: string[];
      multipliers: string[];
      labelsHtml: string;
      standardsHtml: string;
      multipliersHtml: string;
    };
    detailCachePath: string;
    requiresApcs: boolean;
    officialRowCount: number;
  };
};
type Geometry = {
  pixels: Buffer;
  width: number;
  height: number;
  horizontalLines: number[];
};
type PositionedWord = Word & { source: "zh" | "en" };
type OfficialRow = {
  top: number;
  bottom: number;
  centerY: number;
  section: "general" | "apcs" | "art";
  words: PositionedWord[];
};
type CatalogCellManifestEntry = {
  schoolId: string;
  programCode: string;
  section: OfficialRow["section"];
  column: "standard" | "multiplier";
  index: number;
  sourceImagePath: string;
  left: number;
  top: number;
  width: number;
  height: number;
  ocrValue: string;
};
type ThresholdCellManifestEntry = {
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

const ROOT = new URL("../", import.meta.url);
const SOURCES_URL = new URL("data/sources_113.json", ROOT);
const BASE_PROGRAMS_URL = new URL("data/programs_114.json", ROOT);
const WORK_URL = new URL("work/official-113/", ROOT);
const ZH_OCR_URL = new URL("ocr/", WORK_URL);
const EN_OCR_URL = new URL("../official-113-code-ocr/ocr/", WORK_URL);
const HIRES_ZH_OCR_URL = new URL("../official-113-hires-ocr/ocr/", WORK_URL);
const IMAGE_URL = new URL("images/", WORK_URL);
const AUDIT_OCR_QUOTAS = process.env.CAC_AUDIT_OCR_QUOTAS === "1";
const OUTPUT_URL = new URL(
  AUDIT_OCR_QUOTAS ? "catalog-ocr-audit.json" : "catalog.json",
  WORK_URL,
);
const REVIEW_URL = new URL("catalog-review.json", WORK_URL);
const QUOTA_CELLS_URL = new URL("quota-cells/", WORK_URL);
const NAME_CELLS_URL = new URL("name-cells/", WORK_URL);
const QUOTA_OCR_URL = new URL(
  "../official-113-quota-ocr/threshold-cell-ocr.json",
  WORK_URL,
);
const QUOTA_OVERRIDES_URL = new URL(
  "data/official_quota_overrides_113.json",
  ROOT,
);
const OFFICIAL_NAMES_URL = new URL("data/official_program_names_113.json", ROOT);
const ARCHIVED_DETAILS_URL = new URL(
  "data/official_archived_details_113.json",
  ROOT,
);
const QUOTA_VISION_URL = new URL("data/official_quota_vision_113.json", ROOT);

const EXPECTED_SCHOOL_COUNT = 66;
const EXPECTED_PROGRAM_COUNT = 2208;
const EXPECTED_QUOTA = 51499;
const EXPECTED_APCS_COUNT = 54;
const EXPECTED_ART_COUNT = 65;

const LABELS = ["國文", "英文", "數學A", "數學B", "社會", "自然", "英聽"];
const REQUIREMENT_EDGES = [616, 656, 695, 734, 774, 813, 852, 911];
const MULTIPLIER_EDGES = [911, 951, 991, 1030, 1069, 1109, 1148, 1207];
const ORDER_EDGES = [1207, 1323, 1438, 1551, 1665, 1778, 1891];
const NAME_LEFT = 165;
const NAME_RIGHT = 538;
const QUOTA_LEFT = 538;
const QUOTA_RIGHT = 616;

function normalize(value: string): string {
  return value
    .normalize("NFKC")
    .replace(/[\s\u3000]/gu, "")
    .replace(/[‐‑‒–—―−]/gu, "-");
}

function centerX(word: Word): number {
  return word.boundingBox.x + word.boundingBox.width / 2;
}

function centerY(word: Word): number {
  return word.boundingBox.y + word.boundingBox.height / 2;
}

function mappedWords(
  document: OcrDocument,
  originalWidth: number,
  source: PositionedWord["source"],
): PositionedWord[] {
  const scale = document.image.width / originalWidth;
  return document.lines.flatMap((line) =>
    line.words.map((word) => ({
      text: word.text,
      source,
      boundingBox: {
        x: word.boundingBox.x / scale,
        y: word.boundingBox.y / scale,
        width: word.boundingBox.width / scale,
        height: word.boundingBox.height / scale,
      },
    })),
  );
}

function programCode(word: PositionedWord, schoolId: string): string | null {
  const compact =
    word.source === "en"
      ? normalize(word.text).replace(/[^0-9]/gu, "")
      : normalize(word.text);
  return /^\d{6}$/.test(compact) && compact.startsWith(schoolId)
    ? compact
    : null;
}

async function geometryFor(schoolId: string): Promise<Geometry> {
  const { data, info } = await sharp(
    fileURLToPath(new URL(`${schoolId}.png`, IMAGE_URL)),
  )
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const threshold = Math.min(1950, Math.floor(info.width * 0.68));
  const darkRows: number[] = [];
  for (let y = 0; y < info.height; y += 1) {
    let dark = 0;
    for (let x = 0; x < info.width; x += 1) {
      if ((data[y * info.width + x] ?? 255) < 80) dark += 1;
    }
    if (dark >= threshold) darkRows.push(y);
  }
  const groups: number[][] = [];
  for (const y of darkRows) {
    const group = groups.at(-1);
    if (!group || y > (group.at(-1) ?? y) + 1) groups.push([y]);
    else group.push(y);
  }
  return {
    pixels: data,
    width: info.width,
    height: info.height,
    horizontalLines: groups.map((group) => group[Math.floor(group.length / 2)]!),
  };
}

function rowBounds(center: number, geometry: Geometry): { top: number; bottom: number } {
  const top = [...geometry.horizontalLines].reverse().find((line) => line < center - 2);
  const bottom = geometry.horizontalLines.find((line) => line > center + 2);
  if (top === undefined || bottom === undefined || bottom - top > 100) {
    throw new Error(`Unable to locate official row around y=${center}`);
  }
  return { top, bottom };
}

function sectionMarkers(document: OcrDocument): Array<{
  y: number;
  section: OfficialRow["section"];
}> {
  const markers: Array<{ y: number; section: OfficialRow["section"] }> = [];
  for (const line of document.lines) {
    if (line.words.length === 0) continue;
    const text = normalize(line.words.map((word) => word.text).join(""));
    const y = Math.min(...line.words.map((word) => word.boundingBox.y));
    if (text.includes("一般校系")) {
      markers.push({ y, section: "general" });
    } else if (text.includes("檢定") && text.includes("倍率") && text.includes("校系")) {
      markers.push({ y, section: "apcs" });
    } else if (
      text.includes("音樂校系") ||
      text.includes("美術校系") ||
      text.includes("體育校系")
    ) {
      markers.push({ y, section: "art" });
    }
  }
  return markers.sort((left, right) => left.y - right.y);
}

function sectionAt(y: number, markers: ReturnType<typeof sectionMarkers>): OfficialRow["section"] {
  return [...markers].reverse().find((marker) => marker.y < y)?.section ?? "general";
}

function uniquePositions(words: PositionedWord[], schoolId: string): Map<string, number[]> {
  const positions = new Map<string, number[]>();
  for (const word of words) {
    const code = programCode(word, schoolId);
    if (!code || centerX(word) >= 120) continue;
    const centers = positions.get(code) ?? [];
    const y = centerY(word);
    if (centers.every((existing) => Math.abs(existing - y) > 12)) centers.push(y);
    positions.set(code, centers.sort((left, right) => left - right));
  }
  return positions;
}

function wordsInCell(
  words: PositionedWord[],
  row: { top: number; bottom: number },
  left: number,
  right: number,
  source?: PositionedWord["source"],
): PositionedWord[] {
  return words
    .filter((word) => {
      const x = centerX(word);
      const y = centerY(word);
      return (
        (!source || word.source === source) &&
        x > left + 1 &&
        x < right - 1 &&
        y > row.top + 1 &&
        y < row.bottom - 1
      );
    })
    .sort((leftWord, rightWord) => {
      const yDifference = centerY(leftWord) - centerY(rightWord);
      return Math.abs(yDifference) > 5 ? yDifference : centerX(leftWord) - centerX(rightWord);
    });
}

function cellText(words: PositionedWord[]): string {
  return normalize(words.map((word) => word.text).join(""));
}

function numberFromCell(words: PositionedWord[]): number | null {
  const preferred = [
    ...words.filter((word) => word.source === "en"),
    ...words.filter((word) => word.source === "zh"),
  ];
  for (const word of preferred) {
    const compact = normalize(word.text).replace(/[^0-9.]/gu, "");
    if (!/^\d+(?:\.\d+)?$/.test(compact)) continue;
    const value = Number(compact);
    if (Number.isFinite(value)) return value;
  }
  const compact = normalize(preferred.map((word) => word.text).join(""))
    .replace(/[^0-9.]/gu, "");
  if (/^\d+(?:\.\d+)?$/.test(compact)) return Number(compact);
  return null;
}

function targetedNumber(text: string | undefined): number | null {
  if (!text) return null;
  const candidates = [...text.matchAll(/\d{1,3}/gu)]
    .map((match) => Number(match[0]))
    .filter((value) => Number.isInteger(value) && value >= 0 && value <= 300);
  return candidates.length > 0 ? Math.max(...candidates) : null;
}

function standardFromCell(words: PositionedWord[]): string {
  const text = cellText(words.filter((word) => word.source === "zh"));
  for (const standard of ["頂標", "前標", "均標", "後標", "底標", "A級", "B級", "C級"]) {
    if (text.includes(standard)) return standard;
  }
  if (text === "" || /^-+$/.test(text)) return "--";
  return `未解析:${text}`;
}

function multiplierFromCell(words: PositionedWord[]): string {
  const value = numberFromCell(words);
  if (value !== null && value >= 0 && value <= 100) return String(value);
  const text = cellText(words);
  if (text === "" || /^-+$/.test(text)) return "--";
  return `未解析:${text}`;
}

function subjectsFromThresholdText(value: string): string {
  const compact = normalize(value)
    .replace(/\d+(?:\.\d+)?$/u, "")
    .replace(/[()（）+＋、,，/／]/gu, "")
    .replace(/學測|科目|組合|級分|總和/gu, "")
    .replace(/數學A/gu, "數A")
    .replace(/數學B/gu, "數B")
    .replace(/國文/gu, "國")
    .replace(/英文/gu, "英")
    .replace(/社會/gu, "社")
    .replace(/自然/gu, "自");
  const tokens = compact.match(/數A|數B|國|英|社|自/gu) ?? [];
  return [...new Set(tokens)].join("+");
}

function editDistance(left: string, right: string): number {
  const previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= right.length; j += 1) {
      current[j] = Math.min(
        (current[j - 1] ?? 0) + 1,
        (previous[j] ?? 0) + 1,
        (previous[j - 1] ?? 0) + (left[i - 1] === right[j - 1] ? 0 : 1),
      );
    }
    previous.splice(0, previous.length, ...current);
  }
  return previous[right.length] ?? Math.max(left.length, right.length);
}

function bestName(ocrName: string, baseline?: string): string {
  const cleaned = ocrName.replace(/^[-:：]+|[-:：]+$/gu, "");
  if (!baseline) return cleaned;
  const left = normalize(cleaned);
  const right = normalize(baseline);
  const similarity = 1 - editDistance(left, right) / Math.max(1, left.length, right.length);
  return similarity >= 0.68 ? baseline : cleaned;
}

async function readJson<T>(url: URL): Promise<T> {
  return JSON.parse(await readFile(url, "utf8")) as T;
}

async function writeJsonAtomically(url: URL, value: unknown): Promise<void> {
  const path = fileURLToPath(url);
  await mkdir(new URL("./", url), { recursive: true });
  const temporary = `${path}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  await rename(temporary, path);
}

async function writeTightOcrCrop(
  input: URL,
  output: URL,
  region: { left: number; top: number; width: number; height: number },
  scale: number,
): Promise<void> {
  const { data, info } = await sharp(fileURLToPath(input))
    .extract(region)
    .resize({ width: region.width * scale, kernel: sharp.kernel.lanczos3 })
    .greyscale()
    .sharpen()
    .threshold(180)
    .raw()
    .toBuffer({ resolveWithObject: true });
  const rowCounts = new Uint32Array(info.height);
  const columnCounts = new Uint32Array(info.width);
  for (let y = 0; y < info.height; y += 1) {
    for (let x = 0; x < info.width; x += 1) {
      if ((data[y * info.width + x] ?? 255) >= 128) continue;
      rowCounts[y] += 1;
      columnCounts[x] += 1;
    }
  }
  let minX = info.width;
  let maxX = -1;
  let minY = info.height;
  let maxY = -1;
  for (let y = 0; y < info.height; y += 1) {
    if (rowCounts[y]! > info.width * 0.4) continue;
    for (let x = 0; x < info.width; x += 1) {
      if (columnCounts[x]! > info.height * 0.75) continue;
      if ((data[y * info.width + x] ?? 255) >= 128) continue;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
  }
  if (maxX < minX || maxY < minY) {
    throw new Error(`No OCR glyphs found in ${fileURLToPath(input)}`);
  }
  const margin = 24;
  const left = Math.max(0, minX - margin);
  const top = Math.max(0, minY - margin);
  const right = Math.min(info.width, maxX + margin + 1);
  const bottom = Math.min(info.height, maxY + margin + 1);
  await sharp(data, { raw: info })
    .extract({ left, top, width: right - left, height: bottom - top })
    .extend({
      top: margin,
      bottom: margin,
      left: margin,
      right: margin,
      background: "#ffffff",
    })
    .png()
    .toFile(fileURLToPath(output));
}

async function main(): Promise<void> {
  const sources = await readJson<Source[]>(SOURCES_URL);
  const basePrograms = await readJson<BaseProgram[]>(BASE_PROGRAMS_URL);
  const baseNameByCode = new Map(
    basePrograms.map((program) => [program.programCode, program.programName]),
  );
  const baseArtCodes = new Set(
    basePrograms
      .filter((program) =>
        program.reviewReasons?.some((reason) => reason.includes("術科")),
      )
      .map((program) => program.programCode),
  );
  const quotaOcr = await readJson<{
    cells?: Array<{
      programCode: string;
      order: number;
      text?: string;
      mainText?: string;
      tailText?: string;
    }>;
  }>(QUOTA_OCR_URL).catch(() => ({ cells: [] }));
  const quotaOverrides = await readJson<{
    programTotals?: Record<string, number>;
    values: Record<string, number>;
  }>(
    QUOTA_OVERRIDES_URL,
  );
  const officialNames = await readJson<{
    programs: Array<{ programCode: string; programName: string }>;
  }>(OFFICIAL_NAMES_URL);
  const archivedDetails = await readJson<{
    details: Array<{ programCode: string; quota: number }>;
  }>(ARCHIVED_DETAILS_URL);
  const quotaVision = await readJson<{
    evaluation: { accuracy: number };
    cells: Array<{ programCode: string; order: number; value: number }>;
  }>(QUOTA_VISION_URL);
  if (quotaVision.evaluation.accuracy !== 1) {
    throw new Error("Official quota vision validation must be 100% before catalog build.");
  }
  const officialNameByCode = new Map(
    officialNames.programs.map((program) => [program.programCode, program.programName]),
  );
  const archivedQuotaByCode = new Map(
    archivedDetails.details.map((detail) => [detail.programCode, detail.quota]),
  );
  const verifiedQuotaByCode = new Map(
    Object.entries(quotaOverrides.programTotals ?? {}),
  );
  const verifiedQuotaByRow = new Map(Object.entries(quotaOverrides.values));
  const visionQuotaByRow = new Map(
    quotaVision.cells.map((cell) => [
      `${cell.programCode}:${cell.order}`,
      cell.value,
    ]),
  );
  const quotaByRow = new Map<string, number | null>(
    (quotaOcr.cells ?? []).map((cell) => [
      `${cell.programCode}:${cell.order}`,
      targetedNumber(cell.mainText ?? cell.tailText ?? cell.text),
    ]),
  );
  for (const [key, value] of Object.entries(quotaOverrides.values)) {
    quotaByRow.set(key, value);
  }
  const programs: CatalogProgram[] = [];
  const review: Array<Record<string, unknown>> = [];
  const quotaCrops: Array<{
    schoolId: string;
    programCode: string;
    order: number;
    top: number;
    bottom: number;
  }> = [];
  const nameCrops: Array<{
    schoolId: string;
    programCode: string;
    top: number;
    bottom: number;
  }> = [];
  const catalogCells: CatalogCellManifestEntry[] = [];
  const thresholdCells: ThresholdCellManifestEntry[] = [];

  for (const source of sources) {
    const [zh, hiresZh, en, geometry] = await Promise.all([
      readJson<OcrDocument>(new URL(`${source.schoolId}.json`, ZH_OCR_URL)),
      readJson<OcrDocument>(new URL(`${source.schoolId}.json`, HIRES_ZH_OCR_URL)),
      readJson<OcrDocument>(new URL(`${source.schoolId}.json`, EN_OCR_URL)),
      geometryFor(source.schoolId),
    ]);
    const zhWords = mappedWords(hiresZh, geometry.width, "zh");
    const enWords = mappedWords(en, geometry.width, "en");
    const allWords = [...zhWords, ...enWords];
    const positions = uniquePositions(allWords, source.schoolId);
    const markers = sectionMarkers(zh);

    for (const [code, centers] of [...positions].sort(([left], [right]) => left.localeCompare(right))) {
      const rows: OfficialRow[] = centers.map((center) => {
        const bounds = rowBounds(center, geometry);
        return {
          ...bounds,
          centerY: center,
          section: sectionAt(center, markers),
          words: allWords.filter((word) => centerY(word) > bounds.top && centerY(word) < bounds.bottom),
        };
      });
      const names = rows.map((row) =>
        cellText(wordsInCell(row.words, row, NAME_LEFT, NAME_RIGHT, "zh")),
      ).filter(Boolean);
      const ocrName = names.sort((left, right) => right.length - left.length)[0] ?? "";
      const name =
        officialNameByCode.get(code) ?? bestName(ocrName, baseNameByCode.get(code));
      const quotas = rows.map((row, index) =>
        verifiedQuotaByRow.get(`${code}:${index + 1}`) ??
        (AUDIT_OCR_QUOTAS ? undefined : visionQuotaByRow.get(`${code}:${index + 1}`)) ??
        numberFromCell(wordsInCell(row.words, row, QUOTA_LEFT, QUOTA_RIGHT)) ??
        quotaByRow.get(`${code}:${index + 1}`) ??
        null,
      );
      quotas.forEach((value, index) => {
        quotaCrops.push({
          schoolId: source.schoolId,
          programCode: code,
          order: index + 1,
          top: rows[index]!.top,
          bottom: rows[index]!.bottom,
        });
      });
      const quota =
        archivedQuotaByCode.get(code) ??
        verifiedQuotaByCode.get(code) ??
        (quotas.every((value) => value !== null)
          ? quotas.reduce<number>((sum, value) => sum + (value ?? 0), 0)
          : null);
      const primary = rows[0]!;
      if (!baseNameByCode.has(code)) {
        nameCrops.push({
          schoolId: source.schoolId,
          programCode: code,
          top: primary.top,
          bottom: primary.bottom,
        });
      }
      const standards = REQUIREMENT_EDGES.slice(0, -1).map((left, index) =>
        standardFromCell(
          wordsInCell(primary.words, primary, left, REQUIREMENT_EDGES[index + 1]!),
        ),
      );
      const multipliers = MULTIPLIER_EDGES.slice(0, -1).map((left, index) =>
        multiplierFromCell(
          wordsInCell(primary.words, primary, left, MULTIPLIER_EDGES[index + 1]!),
        ),
      );
      standards.forEach((ocrValue, index) => {
        const left = REQUIREMENT_EDGES[index]! + 2;
        catalogCells.push({
          schoolId: source.schoolId,
          programCode: code,
          section: primary.section,
          column: "standard",
          index,
          sourceImagePath: fileURLToPath(
            new URL(`${source.schoolId}.png`, IMAGE_URL),
          ),
          left,
          top: primary.top + 2,
          width: REQUIREMENT_EDGES[index + 1]! - left - 2,
          height: primary.bottom - primary.top - 4,
          ocrValue,
        });
      });
      multipliers.forEach((ocrValue, index) => {
        const left = MULTIPLIER_EDGES[index]! + 2;
        catalogCells.push({
          schoolId: source.schoolId,
          programCode: code,
          section: primary.section,
          column: "multiplier",
          index,
          sourceImagePath: fileURLToPath(
            new URL(`${source.schoolId}.png`, IMAGE_URL),
          ),
          left,
          top: primary.top + 2,
          width: MULTIPLIER_EDGES[index + 1]! - left - 2,
          height: primary.bottom - primary.top - 4,
          ocrValue,
        });
      });
      const orderTexts = ORDER_EDGES.slice(0, -1).map((left, index) =>
        cellText(
          wordsInCell(primary.words, primary, left, ORDER_EDGES[index + 1]!, "zh"),
        ),
      );
      rows.forEach((thresholdRow, variantIndex) => {
        const genderText = cellText(
          wordsInCell(thresholdRow.words, thresholdRow, 89, 165, "zh"),
        );
        ORDER_EDGES.slice(0, -1).forEach((leftEdge, index) => {
          const left = leftEdge + 2;
          thresholdCells.push({
            schoolId: source.schoolId,
            programCode: code,
            variantIndex,
            genderText,
            quota: quotas[variantIndex] ?? null,
            order: index + 1,
            sourceImagePath: fileURLToPath(
              new URL(`${source.schoolId}.png`, IMAGE_URL),
            ),
            left,
            top: thresholdRow.top + 2,
            width: ORDER_EDGES[index + 1]! - left - 2,
            height: thresholdRow.bottom - thresholdRow.top - 4,
            ocrText: cellText(
              wordsInCell(
                thresholdRow.words,
                thresholdRow,
                leftEdge,
                ORDER_EDGES[index + 1]!,
                "zh",
              ),
            ),
          });
        });
      });
      const numericGroups = [...new Set(
        multipliers.flatMap((value) => {
          const parsed = Number(value);
          return Number.isFinite(parsed) && parsed > 0 ? [parsed] : [];
        }),
      )].sort((left, right) => right - left);
      const labels = [...LABELS];
      const comboMultiplier = Number(multipliers[6]);
      if (Number.isFinite(comboMultiplier) && comboMultiplier > 0) {
        const order = numericGroups.indexOf(comboMultiplier);
        labels[6] = subjectsFromThresholdText(orderTexts[order] ?? "") || "學測科目組合";
      }
      const sections = new Set(rows.map((row) => row.section));
      const requiresApcs = sections.has("apcs");
      const requiresArt =
        sections.has("art") &&
        (baseArtCodes.has(code) ||
          /主修|樂理|聽寫|視唱|素描|創意|水墨|書畫|彩繪|體育|百分|術科|美術/u.test(
            orderTexts.join(""),
          ));
      const items = labels.map((label, index) => ({
        label,
        standard: standards[index] ?? "--",
        multiplier: multipliers[index] ?? "--",
      }));
      programs.push({
        schoolId: source.schoolId,
        schoolName: source.schoolName,
        programCode: code,
        programName: name,
        quota,
        detailUrl: source.reportHtmlUrl,
        items,
        source: { listUrl: source.collegeListUrl, detailUrl: source.reportHtmlUrl },
        raw: {
          quota: quota === null ? "" : String(quota),
          listRowHtml: requiresArt
            ? '<td title="是否要參加術科考試">是</td>'
            : '<td title="是否要參加術科考試">否</td>',
          firstStage: {
            labels,
            standards,
            multipliers,
            labelsHtml: labels.join("<br>"),
            standardsHtml: standards.join("<br>"),
            multipliersHtml: multipliers.join("<br>"),
          },
          detailCachePath: "",
          requiresApcs,
          officialRowCount: rows.length,
        },
      });
      const issues = [
        ...(name ? [] : ["missing-name"]),
        ...(quota === null ? ["missing-quota"] : []),
        ...standards.filter((value) => value.startsWith("未解析:")),
        ...multipliers.filter((value) => value.startsWith("未解析:")),
        ...(rows.length > 1 && !requiresArt ? [`multiple-rows:${rows.length}`] : []),
      ];
      if (issues.length > 0 || !baseNameByCode.has(code)) {
        review.push({
          schoolId: source.schoolId,
          programCode: code,
          programName: name,
          ocrName,
          quota,
          quotas,
          sections: [...sections],
          rows: rows.length,
          items,
          orderTexts,
          issues,
          newComparedWith114: !baseNameByCode.has(code),
        });
      }
    }
    console.log(`[${source.schoolId}] ${positions.size} official program codes`);
  }

  programs.sort((left, right) => left.programCode.localeCompare(right.programCode));
  const uniqueCodes = new Set(programs.map((program) => program.programCode));
  const uniqueSchools = new Set(programs.map((program) => program.schoolId));
  const quota = programs.reduce((sum, program) => sum + (program.quota ?? 0), 0);
  const missingQuota = programs.filter((program) => program.quota === null);
  const apcs = programs.filter((program) => program.raw.requiresApcs);
  const art = programs.filter((program) => program.raw.listRowHtml.includes(">是<"));
  if (
    !AUDIT_OCR_QUOTAS &&
    process.env.CAC_SKIP_CATALOG_CROPS !== "1"
  ) {
    await mkdir(QUOTA_CELLS_URL, { recursive: true });
    const quotaManifest = [];
    for (const crop of quotaCrops) {
    const left = QUOTA_LEFT + 2;
    const top = crop.top + 2;
    const width = QUOTA_RIGHT - QUOTA_LEFT - 4;
    const height = crop.bottom - crop.top - 4;
    const output = new URL(`${crop.programCode}-${crop.order}.png`, QUOTA_CELLS_URL);
    await writeTightOcrCrop(
      new URL(`${crop.schoolId}.png`, IMAGE_URL),
      output,
      { left, top, width, height },
      10,
    );
    quotaManifest.push({
      programCode: crop.programCode,
      order: crop.order,
      imagePath: fileURLToPath(output),
      tailImagePath: fileURLToPath(output),
    });
    }
    await writeJsonAtomically(new URL("manifest.json", QUOTA_CELLS_URL), {
      schemaVersion: 1,
      generatedAt: new Date().toISOString(),
      cells: quotaManifest,
    });

    await mkdir(NAME_CELLS_URL, { recursive: true });
    const nameManifest = [];
    for (const crop of nameCrops) {
    const left = NAME_LEFT + 2;
    const top = crop.top + 2;
    const width = NAME_RIGHT - NAME_LEFT - 4;
    const height = crop.bottom - crop.top - 4;
    const output = new URL(`${crop.programCode}-1.png`, NAME_CELLS_URL);
    await writeTightOcrCrop(
      new URL(`${crop.schoolId}.png`, IMAGE_URL),
      output,
      { left, top, width, height },
      7,
    );
    nameManifest.push({
      programCode: crop.programCode,
      order: 1,
      imagePath: fileURLToPath(output),
      tailImagePath: fileURLToPath(output),
    });
    }
    await writeJsonAtomically(new URL("manifest.json", NAME_CELLS_URL), {
      schemaVersion: 1,
      generatedAt: new Date().toISOString(),
      cells: nameManifest,
    });
  }

  if (
    sources.length !== EXPECTED_SCHOOL_COUNT ||
    programs.length !== EXPECTED_PROGRAM_COUNT ||
    uniqueCodes.size !== EXPECTED_PROGRAM_COUNT ||
    uniqueSchools.size !== EXPECTED_SCHOOL_COUNT ||
    missingQuota.length > 0 ||
    quota !== EXPECTED_QUOTA ||
    apcs.length !== EXPECTED_APCS_COUNT ||
    art.length !== EXPECTED_ART_COUNT
  ) {
    throw new Error(
      `Official catalog validation failed: schools=${uniqueSchools.size}/${EXPECTED_SCHOOL_COUNT}, ` +
        `programs=${programs.length}/${EXPECTED_PROGRAM_COUNT}, unique=${uniqueCodes.size}, ` +
        `quota=${quota}/${EXPECTED_QUOTA}, missingQuota=${missingQuota.length}, ` +
        `APCS=${apcs.length}/${EXPECTED_APCS_COUNT}, art=${art.length}/${EXPECTED_ART_COUNT}`,
    );
  }

  const catalog = {
    academicYear: 113,
    sourceUrl: sources[0]?.collegeListUrl ?? "",
    fetchedAt: new Date().toISOString(),
    declaredSchoolCount: EXPECTED_SCHOOL_COUNT,
    declaredProgramCount: EXPECTED_PROGRAM_COUNT,
    schools: sources.map((source) => ({
      schoolId: source.schoolId,
      schoolName: source.schoolName,
      listUrl: source.reportHtmlUrl,
      actualProgramCount: programs.filter((program) => program.schoolId === source.schoolId).length,
    })),
    programs,
    validation: {
      inputSchoolCount: sources.length,
      actualSchoolCount: uniqueSchools.size,
      actualProgramCount: programs.length,
      uniqueProgramCodeCount: uniqueCodes.size,
      schoolCountsMatch: uniqueSchools.size === EXPECTED_SCHOOL_COUNT,
      totalCountMatches: programs.length === EXPECTED_PROGRAM_COUNT,
      programCodesUnique: uniqueCodes.size === programs.length,
      quotaTotal: quota,
      apcsProgramCount: apcs.length,
      artExamProgramCount: art.length,
    },
  };
  await writeJsonAtomically(new URL("catalog-cell-manifest.json", WORK_URL), {
    schemaVersion: 1,
    academicYear: 113,
    generatedAt: new Date().toISOString(),
    cells: catalogCells,
  });
  await writeJsonAtomically(
    new URL("catalog-threshold-cell-manifest.json", WORK_URL),
    {
      schemaVersion: 1,
      academicYear: 113,
      generatedAt: new Date().toISOString(),
      cells: thresholdCells,
    },
  );
  await writeJsonAtomically(OUTPUT_URL, catalog);
  await writeJsonAtomically(REVIEW_URL, {
    academicYear: 113,
    generatedAt: new Date().toISOString(),
    entries: review,
  });
  console.log(
    `Built official 113 catalog: ${uniqueSchools.size} schools, ${programs.length} programs, ` +
      `${quota} places, ${apcs.length} APCS, ${art.length} art-exam programs.`,
  );
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
