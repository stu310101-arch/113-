import { readFile, rename, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

type Prediction = {
  value: string;
  confidence: number;
  source: "archived-official" | "official-image-vision";
};
type Catalog = {
  academicYear: number;
  programs: Array<{
    programCode: string;
    items: Array<{ label: string; standard: string; multiplier: string }>;
    raw: {
      firstStage: {
        labels: string[];
        standards: string[];
        multipliers: string[];
        labelsHtml: string;
        standardsHtml: string;
        multipliersHtml: string;
      };
    };
  }>;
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
const CATALOG_URL = new URL("work/official-113/catalog.json", ROOT);
const VISION_URL = new URL(
  "data/official_catalog_cell_vision_113.json",
  ROOT,
);
const ARCHIVED_URL = new URL("data/official_archived_details_113.json", ROOT);
const STANDARD_CONFIDENCE = 0.01;
const MULTIPLIER_CONFIDENCE = 0.01;
const LOW_CONFIDENCE_MARKER = "未解析:官方表格影像辨識信心不足";
const CONFLICT_MARKER = "未解析:官方表格影像與文字辨識不一致";
const FIXED_SUBJECTS = ["國文", "英文", "數學A", "數學B", "社會", "自然"];
const FIVE_STANDARDS = new Set(["頂標", "前標", "均標", "後標", "底標"]);
const LISTENING_STANDARDS = new Set(["A級", "B級", "C級"]);

async function readJson<T>(url: URL): Promise<T> {
  return JSON.parse(await readFile(url, "utf8")) as T;
}

async function writeJsonAtomically(url: URL, value: unknown): Promise<void> {
  const path = fileURLToPath(url);
  const temporary = `${path}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  await rename(temporary, path);
}

function isParsedMultiplier(value: string): boolean {
  return value === "--" || /^\d+(?:\.\d+)?$/u.test(value);
}

function isStandardValidForCell(
  label: string,
  index: number,
  value: string,
): boolean {
  if (value === "--") return true;
  if (index < 6) return FIVE_STANDARDS.has(value);
  if (label === "英聽") return LISTENING_STANDARDS.has(value);
  return false;
}

async function main(): Promise<void> {
  const [catalog, vision, archived] = await Promise.all([
    readJson<Catalog>(CATALOG_URL),
    readJson<{
      academicYear: number;
      holdoutCalibration: {
        standard: Array<{ threshold: number; retained: number; matching: number }>;
      };
      standards: Record<string, Prediction>;
      multipliers: Record<string, Prediction>;
    }>(VISION_URL),
    readJson<{ academicYear: number; details: ArchivedDetail[] }>(ARCHIVED_URL),
  ]);
  if (
    catalog.academicYear !== 113 ||
    vision.academicYear !== 113 ||
    archived.academicYear !== 113
  ) {
    throw new Error("Catalog correction inputs must be for academic year 113.");
  }
  const standardCalibration = vision.holdoutCalibration.standard.find(
    (entry) => entry.threshold === STANDARD_CONFIDENCE,
  );
  if (
    !standardCalibration ||
    standardCalibration.retained === 0 ||
    standardCalibration.matching !== standardCalibration.retained
  ) {
    throw new Error(
      "The selected standard confidence threshold is not error-free on the official holdout set.",
    );
  }
  const archivedByCode = new Map(
    archived.details.map((detail) => [detail.programCode, detail]),
  );
  const audit = {
    archivedOfficialStandards: 0,
    archivedOfficialMultipliers: 0,
    visionStandards: 0,
    visionMultipliers: 0,
    lowConfidenceStandards: 0,
    conflictingMultipliers: 0,
  };
  for (const program of catalog.programs) {
    const archivedDetail = archivedByCode.get(program.programCode);
    const archivedCombination = archivedDetail?.firstStage.subjects.find(
      (subject) => !FIXED_SUBJECTS.includes(subject) && subject !== "--",
    );
    if (archivedCombination && program.items[6]) {
      program.items[6].label = archivedCombination;
    }
    for (let index = 0; index < program.items.length; index += 1) {
      const item = program.items[index]!;
      const key = `${program.programCode}:${index}`;
      const standard = vision.standards[key];
      if (standard) {
        if (standard.source === "archived-official") {
          item.standard = standard.value;
          audit.archivedOfficialStandards += 1;
        } else if (
          standard.confidence >= STANDARD_CONFIDENCE &&
          isStandardValidForCell(item.label, index, standard.value)
        ) {
          item.standard = standard.value;
          audit.visionStandards += 1;
        } else {
          item.standard = LOW_CONFIDENCE_MARKER;
          audit.lowConfidenceStandards += 1;
        }
      }
      const multiplier = vision.multipliers[key];
      if (multiplier) {
        if (multiplier.source === "archived-official") {
          item.multiplier = multiplier.value;
          audit.archivedOfficialMultipliers += 1;
        } else if (multiplier.value === item.multiplier) {
          audit.visionMultipliers += 1;
        } else if (
          !isParsedMultiplier(item.multiplier) &&
          multiplier.confidence >= MULTIPLIER_CONFIDENCE
        ) {
          item.multiplier = multiplier.value;
          audit.visionMultipliers += 1;
        } else {
          item.multiplier = CONFLICT_MARKER;
          audit.conflictingMultipliers += 1;
        }
      }
    }
    program.raw.firstStage.labels = program.items.map((item) => item.label);
    program.raw.firstStage.standards = program.items.map((item) => item.standard);
    program.raw.firstStage.multipliers = program.items.map(
      (item) => item.multiplier,
    );
    program.raw.firstStage.labelsHtml = program.raw.firstStage.labels.join("<br>");
    program.raw.firstStage.standardsHtml =
      program.raw.firstStage.standards.join("<br>");
    program.raw.firstStage.multipliersHtml =
      program.raw.firstStage.multipliers.join("<br>");
  }
  await writeJsonAtomically(CATALOG_URL, catalog);
  console.log(JSON.stringify(audit, null, 2));
}

await main();
