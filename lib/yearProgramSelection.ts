import catalog from "../data/program-transfer-catalog.json";

const YEARS = ["113", "114", "115"] as const;
type Year = (typeof YEARS)[number];
const programsByReference = new Map<string, string[]>();
catalog.forEach((row) => {
  YEARS.forEach((year, index) => {
    if (row[index + 2]) programsByReference.set(`${year}:${row[index + 2]}`, row);
  });
});

export function isProgramReference(value: string): boolean {
  return /^(113|114|115):\d{6}$/.test(value);
}

/** Match school and full department name, never an annual code in isolation. */
export function transferProgramReferences(
  references: readonly string[],
  targetYear: Year,
): { codes: string[]; pending: string[] } {
  const codes = new Set<string>();
  const pending = new Set<string>();
  for (const reference of references) {
    if (!isProgramReference(reference)) continue;
    const row = programsByReference.get(reference);
    const code = row?.[YEARS.indexOf(targetYear) + 2];
    if (code) codes.add(code);
    else pending.add(reference);
  }
  return { codes: [...codes], pending: [...pending] };
}

export function pendingProgramLabel(reference: string): string {
  const row = programsByReference.get(reference);
  return row ? `${row[1]}（校碼 ${row[0]}）` : `校系 ${reference}`;
}
