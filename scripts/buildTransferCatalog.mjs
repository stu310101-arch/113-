import { readFileSync, writeFileSync } from "node:fs";

// Supply the official catalogs in 113, 114, 115 order. Regenerate this shared
// table in all three repositories when an annual catalog changes.
const paths = process.argv.slice(2);
if (paths.length !== 3) {
  throw new Error("Usage: node scripts/buildTransferCatalog.mjs <113.json> <114.json> <115.json>");
}
const rows = new Map();
paths.forEach((path, yearIndex) => {
  const seen = new Set();
  for (const program of JSON.parse(readFileSync(path, "utf8"))) {
    const name = program.programName.normalize("NFKC").replace(/\s+/gu, "");
    const key = `${program.schoolId}:${name}`;
    if (seen.has(key)) throw new Error(`Ambiguous program identity: ${key}`);
    seen.add(key);
    const row = rows.get(key) ?? [program.schoolId, name, "", "", ""];
    row[yearIndex + 2] = program.programCode;
    rows.set(key, row);
  }
});
writeFileSync(
  new URL("../data/program-transfer-catalog.json", import.meta.url),
  `${JSON.stringify([...rows.values()], null, 2)}\n`,
);
