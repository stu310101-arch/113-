import { mkdir, rename, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

type Source = { schoolId: string; schoolName: string };

const ROOT = new URL("../", import.meta.url);
const SOURCES_URL = new URL("data/sources_113.json", ROOT);
const OUTPUT_URL = new URL("data/official_program_names_113.json", ROOT);
const BASE_URL =
  "https://www.cac.edu.tw/cacportal/apply_his_report/113/113_entrance_standard/";

function text(value: string): string {
  return value
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/\s+/g, " ")
    .trim();
}

async function writeJson(url: URL, value: unknown): Promise<void> {
  await mkdir(new URL("./", url), { recursive: true });
  const path = fileURLToPath(url);
  const temporary = `${path}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  await rename(temporary, path);
}

async function main(): Promise<void> {
  const sources = (await import(SOURCES_URL.href, { with: { type: "json" } }))
    .default as Source[];
  const programs: Array<{
    schoolId: string;
    schoolName: string;
    programCode: string;
    programName: string;
    sourceUrl: string;
  }> = [];
  for (const source of sources) {
    const sourceUrl = `${BASE_URL}standard_${source.schoolId}.html`;
    const response = await fetch(sourceUrl, {
      headers: { "user-agent": "CAC-113-official-data-verifier/1.0" },
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`${sourceUrl}: HTTP ${response.status}`);
    const html = await response.text();
    for (const row of html.matchAll(/<tr\b[^>]*>([^]*?)<\/tr>/gi)) {
      const cells = [...row[1].matchAll(/<td\b[^>]*>([^]*?)<\/td>/gi)].map(
        (cell) => text(cell[1]),
      );
      if (!/^\d{6}$/.test(cells[0] ?? "") || !cells[1]) continue;
      programs.push({
        schoolId: source.schoolId,
        schoolName: source.schoolName,
        programCode: cells[0]!,
        programName: cells[1]!,
        sourceUrl,
      });
    }
    console.log(`[${source.schoolId}] official names fetched`);
  }
  const unique = new Map(programs.map((program) => [program.programCode, program]));
  if (unique.size !== 2208 || programs.length !== 2208) {
    throw new Error(`Expected 2,208 unique names, got ${unique.size}/${programs.length}.`);
  }
  await writeJson(OUTPUT_URL, {
    academicYear: 113,
    generatedAt: new Date().toISOString(),
    sourceBaseUrl: BASE_URL,
    programCount: programs.length,
    programs,
  });
  console.log(`Saved ${programs.length} official program names.`);
}

await main();
