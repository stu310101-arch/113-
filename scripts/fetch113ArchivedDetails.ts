import { mkdir, rename, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

type CdxRow = [timestamp: string, original: string];
type Detail = {
  programCode: string;
  quota: number;
  firstStage: {
    subjects: string[];
    standards: string[];
    multipliers: string[];
  };
  originalUrl: string;
  archivedUrl: string;
  capturedAt: string;
};

const ROOT = new URL("../", import.meta.url);
const OUTPUT_URL = new URL("data/official_archived_details_113.json", ROOT);
const CDX_TARGET =
  "www.cac.edu.tw/apply113/system/ColQry_vforStu113apply_GF84ad9zx/html/*";
const CDX_URL = new URL("https://web.archive.org/cdx/search/cdx");
CDX_URL.searchParams.set("url", CDX_TARGET);
CDX_URL.searchParams.set("output", "json");
CDX_URL.searchParams.append("filter", "statuscode:200");
CDX_URL.searchParams.set("collapse", "urlkey");
CDX_URL.searchParams.set("fl", "timestamp,original");
CDX_URL.searchParams.set("limit", "10000");

const delay = (milliseconds: number) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

async function fetchWithRetry(url: string): Promise<Response> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    try {
      const response = await fetch(url, {
        headers: { "user-agent": "CAC-113-official-archive-verifier/1.0" },
        signal: AbortSignal.timeout(45_000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response;
    } catch (error) {
      lastError = error;
      await delay(400 * attempt);
    }
  }
  throw new Error(`${url}: ${String(lastError)}`);
}

async function writeJson(url: URL, value: unknown): Promise<void> {
  await mkdir(new URL("./", url), { recursive: true });
  const path = fileURLToPath(url);
  const temporary = `${path}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  await rename(temporary, path);
}

function quotaFromHtml(html: string): number {
  const compact = html.replace(/\s+/g, " ");
  const match = compact.match(
    /<td\b[^>]*>\s*招生名額\s*<\/td>\s*<td\b[^>]*>\s*(\d+)\s*<\/td>/i,
  );
  if (!match) throw new Error("Official detail page has no numeric 招生名額 row.");
  return Number(match[1]);
}

function decodeCellText(value: string): string[] {
  const withLines = value
    .replace(/<br\s*\/?>/giu, "\n")
    .replace(/<[^>]+>/gu, "")
    .replace(/&nbsp;/giu, " ")
    .replace(/&amp;/giu, "&")
    .replace(/&lt;/giu, "<")
    .replace(/&gt;/giu, ">")
    .replace(/&#39;/giu, "'")
    .replace(/&quot;/giu, '"');
  return withLines
    .split(/\r?\n/gu)
    .map((part) => part.normalize("NFKC").trim())
    .filter(Boolean);
}

function firstStageFromHtml(
  html: string,
  programCode: string,
): Detail["firstStage"] {
  const codePattern = new RegExp(
    `<td\\b[^>]*>\\s*${programCode}\\s*<\\/td>`,
    "iu",
  );
  const codeMatch = codePattern.exec(html);
  if (!codeMatch || codeMatch.index === undefined) {
    throw new Error(`Official detail page has no ${programCode} row.`);
  }
  const fragment = html.slice(codeMatch.index + codeMatch[0].length);
  const cells = [...fragment.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/giu)]
    .slice(0, 3)
    .map((match) => decodeCellText(match[1] ?? ""));
  const [subjects, standards, multipliers] = cells;
  if (
    !subjects ||
    !standards ||
    !multipliers ||
    subjects.length === 0 ||
    subjects.length !== standards.length ||
    subjects.length !== multipliers.length
  ) {
    throw new Error(
      `Official detail page has an invalid first-stage table for ${programCode}: ` +
        `${subjects?.length ?? 0}/${standards?.length ?? 0}/${multipliers?.length ?? 0}.`,
    );
  }
  return { subjects, standards, multipliers };
}

async function main(): Promise<void> {
  const cdx = (await (await fetchWithRetry(CDX_URL.href)).json()) as string[][];
  const selected = new Map<string, CdxRow>();
  for (const row of cdx.slice(1)) {
    const [timestamp, original] = row;
    const code = original?.match(/\/113_(\d{6})\.htm(?:\?|$)/i)?.[1];
    if (!timestamp || !original || !code) continue;
    const current = selected.get(code);
    if (!current || timestamp < current[0]) selected.set(code, [timestamp, original]);
  }
  const queue = [...selected.entries()].sort(([left], [right]) =>
    left.localeCompare(right),
  );
  const details: Detail[] = [];
  let cursor = 0;
  async function worker(): Promise<void> {
    while (cursor < queue.length) {
      const index = cursor++;
      const [programCode, [timestamp, originalUrl]] = queue[index]!;
      const archivedUrl = `https://web.archive.org/web/${timestamp}id_/${originalUrl}`;
      const html = await (await fetchWithRetry(archivedUrl)).text();
      details.push({
        programCode,
        quota: quotaFromHtml(html),
        firstStage: firstStageFromHtml(html, programCode),
        originalUrl,
        archivedUrl,
        capturedAt: timestamp,
      });
      if ((index + 1) % 50 === 0) console.log(`${index + 1}/${queue.length}`);
    }
  }
  await Promise.all(Array.from({ length: 8 }, () => worker()));
  details.sort((left, right) => left.programCode.localeCompare(right.programCode));
  await writeJson(OUTPUT_URL, {
    academicYear: 113,
    generatedAt: new Date().toISOString(),
    cdxUrl: CDX_URL.href,
    detailCount: details.length,
    details,
  });
  console.log(`Saved ${details.length} archived official detail quotas.`);
}

await main();
