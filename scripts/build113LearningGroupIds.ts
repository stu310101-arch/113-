import { readFile, writeFile } from "node:fs/promises";

type Program = {
  schoolId: string;
  programCode: string;
  programName: string;
};

const root = new URL("../", import.meta.url);

function normalizeName(value: string): string {
  return value.normalize("NFKC").replace(/[\s（）()、，,・]/gu, "").trim();
}

async function readJson<T>(relativePath: string): Promise<T> {
  return JSON.parse(await readFile(new URL(relativePath, root), "utf8")) as T;
}

const [programs113, programs114, ids114] = await Promise.all([
  readJson<Program[]>("data/programs_113.json"),
  readJson<Program[]>("data/programs_114.json"),
  readJson<Record<string, string[]>>("data/program_learning_group_ids_114.json"),
]);

const idsBySchoolAndName = new Map<string, string[]>();
for (const program of programs114) {
  const ids = ids114[program.programCode] ?? [];
  idsBySchoolAndName.set(
    `${program.schoolId}:${normalizeName(program.programName)}`,
    ids,
  );
}

let matchedByCode = 0;
let matchedByName = 0;
const ids113 = Object.fromEntries(
  programs113.map((program) => {
    const exact = ids114[program.programCode];
    if (exact) {
      matchedByCode += 1;
      return [program.programCode, exact];
    }
    const byName = idsBySchoolAndName.get(
      `${program.schoolId}:${normalizeName(program.programName)}`,
    );
    if (byName) matchedByName += 1;
    return [program.programCode, byName ?? []];
  }),
);

await writeFile(
  new URL("data/program_learning_group_ids_113.json", root),
  `${JSON.stringify(ids113, null, 2)}\n`,
  "utf8",
);
console.log(
  `113 學群索引：${programs113.length} 校系；` +
    `同代碼 ${matchedByCode}、同校同系名 ${matchedByName}、未比對 ${programs113.length - matchedByCode - matchedByName}`,
);
