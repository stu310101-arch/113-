import { readFile, rename, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type {
  ListeningStandard,
  ProgramScreeningVariant,
  RequirementStandard,
  ScreeningRule,
  Subject,
  SubjectRequirement,
} from "../lib/types.ts";
import {
  scoreFor113Standard,
  scoreForEnglishListening,
} from "../lib/subjects.ts";

type CatalogItem = {
  label: string;
  standard: string;
  multiplier: string;
};

type CatalogProgram = {
  programCode: string;
  programName: string;
  quota: number | null;
  items: CatalogItem[];
  raw: {
    listRowHtml: string;
    requiresApcs: boolean;
  };
};

type ThresholdCell = {
  programCode: string;
  variantIndex: number;
  genderText: string;
  quota: number | null;
  order: number;
  ocrText: string;
};

type VisionValue = {
  value: string;
  confidence: number;
  ocrValue: string;
  source: "archived-official" | "official-image-vision";
};

type ProgramOverride = {
  resolvedScreeningRules?: ScreeningRule[];
  resolvedRequirements?: SubjectRequirement[];
  screeningVariants?: ProgramScreeningVariant[];
  officialThresholdStatus?: "available" | "dash";
  reviewReasons?: string[];
};

const ROOT = new URL("../", import.meta.url);
const CATALOG_URL = new URL("work/official-113/catalog.json", ROOT);
const MANIFEST_URL = new URL(
  "work/official-113/catalog-threshold-cell-manifest.json",
  ROOT,
);
const VISION_URL = new URL(
  "data/official_catalog_cell_vision_113.json",
  ROOT,
);
const MANUAL_URL = new URL("data/official_threshold_manual_113.json", ROOT);
const OUTPUT_URL = new URL("data/official_program_overrides_113.json", ROOT);
const AUDIT_URL = new URL("work/official-113/threshold-resolution.json", ROOT);

const SUBJECT_ORDER: readonly Subject[] = [
  "國文",
  "英文",
  "數A",
  "數B",
  "社會",
  "自然",
  "英聽",
];
const VALID_STANDARDS = new Set([
  "--",
  "頂標",
  "前標",
  "均標",
  "後標",
  "底標",
]);
const VALID_LISTENING_STANDARDS = new Set(["--", "A級", "B級", "C級"]);
const OFFICIAL_DASH_REASON =
  "官方「通過倍率篩選最低級分」欄為 --，沒有數值可供自動判定。";
const SPECIAL_TABLE_REASON =
  "需特殊檢定（官方另列術科、運動專長或特殊分組門檻），不可用一般學測成績完整判定，詳情請至官方網站查詢";

async function readJson<T>(url: URL): Promise<T> {
  return JSON.parse(await readFile(url, "utf8")) as T;
}

async function writeJsonAtomically(url: URL, value: unknown): Promise<void> {
  const path = fileURLToPath(url);
  const temporary = `${path}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  await rename(temporary, path);
}

function uniqueSubjects(values: readonly Subject[]): Subject[] {
  const selected = new Set(values);
  return SUBJECT_ORDER.filter((subject) => selected.has(subject));
}

function subjectsInText(text: string): Subject[] {
  const compact = text.normalize("NFKC").replace(/\s+/gu, "");
  const subjects: Subject[] = [];
  if (/國文|國/u.test(compact)) subjects.push("國文");
  if (/英文|英|芵/u.test(compact) && !/^英聽$/u.test(compact)) {
    subjects.push("英文");
  }
  if (/數學A|數A/u.test(compact)) subjects.push("數A");
  if (/數學B|數B/u.test(compact)) subjects.push("數B");
  if (/社會|社/u.test(compact)) subjects.push("社會");
  if (/自然|自|然|ä|亖/u.test(compact)) subjects.push("自然");
  if (/英聽/u.test(compact)) subjects.push("英聽");
  return uniqueSubjects(subjects);
}

function numericMultiplier(value: string): number | null {
  if (!/^\d+(?:\.\d+)?$/u.test(value)) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function multiplierForItem(
  programCode: string,
  index: number,
  value: string,
  vision: Readonly<Record<string, VisionValue>>,
): { value: number | null; source: string } {
  const parsed = numericMultiplier(value);
  if (parsed !== null) return { value: parsed, source: "catalog" };
  if (value === "--") return { value: null, source: "catalog" };
  const prediction = vision[`${programCode}:${index}`];
  if (!prediction) return { value: null, source: "unresolved" };
  const official = numericMultiplier(prediction.value);
  if (prediction.source === "archived-official" && official !== null) {
    return { value: official, source: "archived-official" };
  }
  if (prediction.confidence === 1 && official !== null) {
    return { value: official, source: "exact-image-match" };
  }
  return { value: null, source: "unresolved" };
}

function trailingScore(text: string): number | null {
  const compact = text.normalize("NFKC").replace(/\s+/gu, "");
  const match = compact.match(/(\d{1,2})$/u);
  if (!match) return null;
  const score = Number(match[1]);
  return Number.isInteger(score) && score >= 0 && score <= 90 ? score : null;
}

function mergeSubjects(
  catalogSubjects: readonly Subject[],
  cellSubjects: readonly Subject[],
): Subject[] {
  if (catalogSubjects.length === 0) return uniqueSubjects(cellSubjects);
  if (cellSubjects.length === 0) return uniqueSubjects(catalogSubjects);
  const catalog = new Set(catalogSubjects);
  const cell = new Set(cellSubjects);
  if ([...cell].every((subject) => catalog.has(subject))) {
    return uniqueSubjects(catalogSubjects);
  }
  if ([...catalog].every((subject) => cell.has(subject))) {
    return uniqueSubjects(cellSubjects);
  }
  return uniqueSubjects([...catalogSubjects, ...cellSubjects]);
}

function requirementsForProgram(
  program: CatalogProgram,
  manualStandards: Readonly<Record<string, string>>,
): SubjectRequirement[] | null {
  const requirements: SubjectRequirement[] = [];
  for (let index = 0; index < 6; index += 1) {
    const item = program.items[index]!;
    const standard = manualStandards[`${program.programCode}:${index}`] ?? item.standard;
    if (!VALID_STANDARDS.has(standard)) return null;
    if (standard === "--") continue;
    const subject = SUBJECT_ORDER[index] as Exclude<Subject, "英聽">;
    requirements.push({
      subject,
      standard: standard as RequirementStandard,
      minScore: scoreFor113Standard(subject, standard as RequirementStandard),
      rawText: `${subject}${standard}`,
    });
  }
  const listeningStandard =
    manualStandards[`${program.programCode}:6`] ?? program.items[6]!.standard;
  if (!VALID_LISTENING_STANDARDS.has(listeningStandard)) return null;
  if (listeningStandard !== "--") {
    requirements.push({
      subject: "英聽",
      standard: listeningStandard as ListeningStandard,
      minScore: scoreForEnglishListening(listeningStandard as ListeningStandard),
      rawText: `英聽${listeningStandard}`,
    });
  }
  return requirements;
}

function isSpecial(program: CatalogProgram): boolean {
  return (
    program.raw.requiresApcs ||
    /title=["']是否要參加術科考試["'][^>]*>\s*是\s*</u.test(
      program.raw.listRowHtml,
    )
  );
}

function rulesForVariant(
  program: CatalogProgram,
  variantIndex: number,
  cells: readonly ThresholdCell[],
  manual: Readonly<Record<string, number | null>>,
  manualSubjects: Readonly<Record<string, Subject[]>>,
  multiplierVision: Readonly<Record<string, VisionValue>>,
): {
  rules: ScreeningRule[];
  allDash: boolean;
  issues: string[];
  multiplierSources: string[];
} {
  const grouped = new Map<number, Subject[]>();
  const multiplierSources: string[] = [];
  program.items.forEach((item, index) => {
    const resolved = multiplierForItem(
      program.programCode,
      index,
      item.multiplier,
      multiplierVision,
    );
    if (resolved.value === null) return;
    multiplierSources.push(`${index}:${resolved.source}`);
    const subjects = subjectsInText(item.label);
    const existing = grouped.get(resolved.value) ?? [];
    grouped.set(resolved.value, uniqueSubjects([...existing, ...subjects]));
  });
  const groups = [...grouped.entries()]
    .sort(([left], [right]) => right - left)
    .map(([multiplier, subjects]) => ({ multiplier, subjects }));
  const issues: string[] = [];
  const scores: Array<number | null> = [];
  const rules: ScreeningRule[] = [];
  groups.forEach((group, index) => {
    const order = index + 1;
    const key = `${program.programCode}:${variantIndex}:${order}`;
    const cell = cells.find((candidate) => candidate.order === order);
    if (!cell) {
      issues.push(`${key}:找不到官方門檻欄位`);
      return;
    }
    const hasManual = Object.prototype.hasOwnProperty.call(manual, key);
    const score = hasManual ? manual[key] ?? null : trailingScore(cell.ocrText);
    if (!hasManual && score === null) {
      issues.push(`${key}:官方影像有欄位但尚未辨識為數值或--`);
      return;
    }
    const subjects = manualSubjects[key]
      ? uniqueSubjects(manualSubjects[key])
      : mergeSubjects(group.subjects, subjectsInText(cell.ocrText));
    if (score !== null && subjects.length === 0) {
      issues.push(`${key}:已讀到門檻${score}但科目組合尚未解析`);
      return;
    }
    if (score !== null && score > subjects.length * 15) {
      issues.push(
        `${key}:門檻${score}超過已解析科目上限${subjects.length * 15}`,
      );
      return;
    }
    scores.push(score);
    if (score === null) return;
    const label = subjects.join("＋");
    rules.push({
      order: rules.length + 1,
      label,
      subjects,
      minScore: score,
      rawText: `${label}${score}`,
    });
  });
  if (groups.length === 0) {
    issues.push(`${program.programCode}:篩選倍率仍未解析`);
  }
  return {
    rules,
    allDash: scores.length === groups.length && scores.every((score) => score === null),
    issues,
    multiplierSources,
  };
}

async function main(): Promise<void> {
  const [catalog, manifest, vision, manualDocument] = await Promise.all([
    readJson<{ programs: CatalogProgram[] }>(CATALOG_URL),
    readJson<{ cells: ThresholdCell[] }>(MANIFEST_URL),
    readJson<{ multipliers: Record<string, VisionValue> }>(VISION_URL),
    readJson<{
      values: Record<string, number | null>;
      subjects?: Record<string, Subject[]>;
      standards?: Record<string, string>;
      specialPrograms?: string[];
      excludedForSourceAlignmentReview?: string[];
    }>(MANUAL_URL),
  ]);
  const excluded = new Set(manualDocument.excludedForSourceAlignmentReview ?? []);
  const manualSpecialPrograms = new Set(manualDocument.specialPrograms ?? []);
  const cellsByCode = new Map<string, ThresholdCell[]>();
  for (const cell of manifest.cells) {
    const values = cellsByCode.get(cell.programCode) ?? [];
    values.push(cell);
    cellsByCode.set(cell.programCode, values);
  }
  const programs: Record<string, ProgramOverride> = {};
  const audit: Array<{
    programCode: string;
    programName: string;
    status: string;
    issues: string[];
    multiplierSources: string[];
  }> = [];
  let resolved = 0;
  let officialDash = 0;
  let genderVariant = 0;
  let requirementOnly = 0;
  let special = 0;
  let specialTable = 0;
  for (const program of catalog.programs) {
    if (manualSpecialPrograms.has(program.programCode)) {
      programs[program.programCode] = {
        resolvedScreeningRules: [],
        resolvedRequirements: [],
        reviewReasons: [SPECIAL_TABLE_REASON],
      };
      specialTable += 1;
      continue;
    }
    if (isSpecial(program)) {
      special += 1;
      continue;
    }
    const programCells = (cellsByCode.get(program.programCode) ?? []).filter(
      (cell) => !excluded.has(`${cell.programCode}:${cell.variantIndex}:${cell.order}`),
    );
    const variantIndexes = [...new Set(programCells.map((cell) => cell.variantIndex))];
    const first = programCells.find((cell) => cell.variantIndex === 0);
    const second = programCells.find((cell) => cell.variantIndex === 1);
    const hasGenderVariants =
      variantIndexes.length === 2 &&
      first?.quota !== null &&
      first?.quota !== undefined &&
      second?.quota !== null &&
      second?.quota !== undefined &&
      first.quota + second.quota === program.quota &&
      /男|女/u.test(`${first.genderText}${second.genderText}`);
    const hasMultiplier = program.items.some((item, index) =>
      multiplierForItem(
        program.programCode,
        index,
        item.multiplier,
        vision.multipliers,
      ).value !== null,
    );
    const requirements = requirementsForProgram(
      program,
      manualDocument.standards ?? {},
    );
    if (requirements === null) {
      audit.push({
        programCode: program.programCode,
        programName: program.programName,
        status: "requirements-unresolved",
        issues: ["學測檢定標準仍有解析衝突"],
        multiplierSources: [],
      });
      continue;
    }
    if (!hasMultiplier) {
      if (requirements.length > 0) {
        programs[program.programCode] = {
          resolvedScreeningRules: [],
          resolvedRequirements: requirements,
          officialThresholdStatus: "available",
          reviewReasons: [],
        };
        requirementOnly += 1;
      } else {
        programs[program.programCode] = {
          resolvedScreeningRules: [],
          resolvedRequirements: [],
          officialThresholdStatus: "dash",
          reviewReasons: [OFFICIAL_DASH_REASON],
        };
        officialDash += 1;
      }
      resolved += 1;
      continue;
    }
    const selectedVariants = hasGenderVariants ? [0, 1] : [0];
    const results = selectedVariants.map((variantIndex) => ({
      variantIndex,
      result: rulesForVariant(
        program,
        variantIndex,
        programCells.filter((cell) => cell.variantIndex === variantIndex),
        manualDocument.values,
        manualDocument.subjects ?? {},
        vision.multipliers,
      ),
    }));
    const issues = results.flatMap(({ result }) => result.issues);
    const multiplierSources = [
      ...new Set(results.flatMap(({ result }) => result.multiplierSources)),
    ];
    if (issues.length > 0) {
      audit.push({
        programCode: program.programCode,
        programName: program.programName,
        status: "threshold-unresolved",
        issues,
        multiplierSources,
      });
      continue;
    }
    if (hasGenderVariants) {
      const variants: ProgramScreeningVariant[] = results.map(
        ({ variantIndex, result }) => {
          const row = programCells.find(
            (cell) => cell.variantIndex === variantIndex,
          )!;
          const applicantGender = variantIndex === 0 ? "male" : "female";
          return {
            applicantGender,
            label: applicantGender === "male" ? "男生組" : "女生組",
            quota: row.quota!,
            screeningRules: result.rules,
          };
        },
      );
      programs[program.programCode] = {
        resolvedScreeningRules: [],
        screeningVariants: variants,
        resolvedRequirements: requirements,
        reviewReasons: [],
      };
      genderVariant += 1;
      resolved += 1;
      continue;
    }
    const result = results[0]!.result;
    if (result.allDash) {
      programs[program.programCode] = {
        resolvedScreeningRules: [],
        resolvedRequirements: requirements,
        officialThresholdStatus: "dash",
        reviewReasons: [OFFICIAL_DASH_REASON],
      };
      officialDash += 1;
    } else {
      programs[program.programCode] = {
        resolvedScreeningRules: result.rules,
        resolvedRequirements: requirements,
        officialThresholdStatus: "available",
        reviewReasons: [],
      };
    }
    resolved += 1;
  }
  await writeJsonAtomically(OUTPUT_URL, {
    academicYear: 113,
    generatedAt: new Date().toISOString(),
    programs,
  });
  await writeJsonAtomically(AUDIT_URL, {
    academicYear: 113,
    generatedAt: new Date().toISOString(),
    resolved,
    officialDash,
    genderVariant,
    requirementOnly,
    special,
    specialTable,
    unresolved: audit.length,
    entries: audit,
  });
  console.log(
    `Resolved ${resolved} programs; official dash ${officialDash}; ` +
      `gender variants ${genderVariant}; unresolved ${audit.length}.`,
  );
}

await main();
