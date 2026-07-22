import { mkdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

type CropCell = {
  programCode: string;
  sourceImagePath: string;
  left: number;
  top: number;
  width: number;
  height: number;
};
type ThresholdCell = CropCell & {
  variantIndex: number;
  order: number;
  ocrText: string;
};
type StandardCell = CropCell & {
  column: "standard" | "multiplier";
  index: number;
  ocrValue: string;
};

const ROOT = new URL("../", import.meta.url);

async function readJson<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(new URL(path, ROOT), "utf8")) as T;
}

function xml(value: string): string {
  return value
    .replace(/&/gu, "&amp;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;")
    .replace(/"/gu, "&quot;");
}

async function render(
  entries: ReadonlyArray<{ key: string; value: string; cell: CropCell }>,
  directoryName: string,
): Promise<number> {
  const directory = new URL(`work/official-113/${directoryName}/`, ROOT);
  await mkdir(directory, { recursive: true });
  const perSheet = 24;
  const columns = 3;
  const tileWidth = 640;
  const tileHeight = 150;
  for (let start = 0; start < entries.length; start += perSheet) {
    const page = entries.slice(start, start + perSheet);
    const rows = Math.ceil(page.length / columns);
    const composites: sharp.OverlayOptions[] = [];
    for (let index = 0; index < page.length; index += 1) {
      const entry = page[index]!;
      const column = index % columns;
      const row = Math.floor(index / columns);
      const crop = await sharp(entry.cell.sourceImagePath)
        .extract({
          left: entry.cell.left,
          top: entry.cell.top,
          width: entry.cell.width,
          height: entry.cell.height,
        })
        .resize({ width: 600, height: 92, fit: "contain", background: "white" })
        .png()
        .toBuffer();
      const label = Buffer.from(
        `<svg width="${tileWidth}" height="${tileHeight}">
          <rect width="100%" height="100%" fill="white" stroke="#222"/>
          <text x="12" y="20" font-family="Arial, Microsoft JhengHei" font-size="15" fill="#111">${xml(entry.key)}</text>
          <text x="12" y="142" font-family="Arial, Microsoft JhengHei" font-size="14" fill="#333">OCR: ${xml(entry.value)}</text>
        </svg>`,
      );
      composites.push({ input: label, left: column * tileWidth, top: row * tileHeight });
      composites.push({ input: crop, left: column * tileWidth + 20, top: row * tileHeight + 30 });
    }
    const sheet = Math.floor(start / perSheet) + 1;
    await sharp({
      create: {
        width: columns * tileWidth,
        height: rows * tileHeight,
        channels: 3,
        background: "white",
      },
    })
      .composite(composites)
      .png()
      .toFile(
        fileURLToPath(
          new URL(`sheet-${String(sheet).padStart(2, "0")}.png`, directory),
        ),
      );
  }
  return Math.ceil(entries.length / perSheet);
}

async function main(): Promise<void> {
  const [resolution, thresholdManifest, catalog, cellManifest] =
    await Promise.all([
      readJson<{
        entries: Array<{
          programCode: string;
          status: string;
          issues: string[];
        }>;
      }>("work/official-113/threshold-resolution.json"),
      readJson<{ cells: ThresholdCell[] }>(
        "work/official-113/catalog-threshold-cell-manifest.json",
      ),
      readJson<{
        programs: Array<{
          programCode: string;
          items: Array<{ standard: string }>;
        }>;
      }>("work/official-113/catalog.json"),
      readJson<{ cells: StandardCell[] }>(
        "work/official-113/catalog-cell-manifest.json",
      ),
    ]);
  const thresholdKeys = new Set<string>();
  for (const entry of resolution.entries.filter(
    (candidate) => candidate.status === "threshold-unresolved",
  )) {
    for (const issue of entry.issues) {
      const key = issue.match(/^(\d{6}:\d+:\d+):/u)?.[1];
      if (key) thresholdKeys.add(key);
    }
  }
  const thresholdEntries = [...thresholdKeys].flatMap((key) => {
    const [programCode, variant, order] = key.split(":");
    const cell = thresholdManifest.cells.find(
      (candidate) =>
        candidate.programCode === programCode &&
        candidate.variantIndex === Number(variant) &&
        candidate.order === Number(order),
    );
    return cell ? [{ key, value: cell.ocrText, cell }] : [];
  });
  const requirementCodes = new Set(
    resolution.entries
      .filter((entry) => entry.status === "requirements-unresolved")
      .map((entry) => entry.programCode),
  );
  const standardEntries = catalog.programs
    .filter((program) => requirementCodes.has(program.programCode))
    .flatMap((program) =>
    program.items.flatMap((item, index) => {
      const valid =
        index < 6
          ? /^(?:--|頂標|前標|均標|後標|底標)$/u.test(item.standard)
          : /^(?:--|A級|B級|C級)$/u.test(item.standard);
      if (valid) return [];
      const cell = cellManifest.cells.find(
        (candidate) =>
          candidate.programCode === program.programCode &&
          candidate.column === "standard" &&
          candidate.index === index,
      );
      return cell
        ? [
            {
              key: `${program.programCode}:${index} current=${item.standard}`,
              value: cell.ocrValue,
              cell,
            },
          ]
        : [];
    }),
    );
  const thresholdSheets = await render(
    thresholdEntries,
    "threshold-resolution-audit",
  );
  const standardSheets = await render(
    standardEntries,
    "standard-resolution-audit",
  );
  console.log(
    `Rendered ${thresholdEntries.length} threshold cells (${thresholdSheets} sheets) and ` +
      `${standardEntries.length} standard cells (${standardSheets} sheets).`,
  );
}

await main();
