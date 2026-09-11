import { transferProgramReferences } from "../lib/yearProgramSelection";

export const ADMISSION_YEARS = ["113", "114", "115"] as const;

export type AdmissionYear = (typeof ADMISSION_YEARS)[number];

export const YEAR_SITES: Record<AdmissionYear, { homeUrl: string }> = {
  "113": { homeUrl: "https://stu310101-arch.github.io/113-/" },
  "114": { homeUrl: "https://stu310101-arch.github.io/114-/" },
  "115": { homeUrl: "https://stu310101-arch.github.io/115-/" },
};

const TRANSFERABLE_QUERY_PARAM_KEYS = [
  "ch",
  "en",
  "ma",
  "mb",
  "so",
  "na",
  "li",
  "ac",
  "ap",
  "gender",
  "filterBy",
  "group",
  "academicCategory",
  "learningGroup",
  "schoolMode",
  "schoolGroup",
  "school",
  "schoolIds",
] as const;

function normalizeSearchParams(
  searchParams: URLSearchParams | string,
): URLSearchParams {
  if (searchParams instanceof URLSearchParams) {
    return searchParams;
  }

  return new URLSearchParams(searchParams.trim().replace(/^\?/, ""));
}

export function buildYearResultsUrl(
  targetYear: AdmissionYear,
  searchParams: URLSearchParams | string,
  sourceYear: AdmissionYear,
): string {
  const sourceParams = normalizeSearchParams(searchParams);
  const transferableParams = new URLSearchParams();

  TRANSFERABLE_QUERY_PARAM_KEYS.forEach((key) => {
    sourceParams.getAll(key).forEach((value) => {
      if (value.trim() !== "") transferableParams.append(key, value);
    });
  });

  for (const group of ["natural", "social"] as const) {
    const mode = sourceParams.get(`${group}Mode`);
    if (mode === "all" || mode === "none") {
      transferableParams.set(`${group}Mode`, mode);
    } else if (mode === "include" || mode === "exclude") {
      const references = [
        ...sourceParams.getAll(group).map((code) => `${sourceYear}:${code}`),
        ...sourceParams.getAll(`${group}Pending`),
      ];
      const { codes, pending } = transferProgramReferences(references, targetYear);
      // Keep an empty include explicit: no matching departments means zero,
      // never an absent restriction that would select every department.
      transferableParams.set(`${group}Mode`, mode);
      codes.forEach((code) => transferableParams.append(group, code));
      pending.forEach((reference) =>
        transferableParams.append(`${group}Pending`, reference),
      );
    }
  }

  const resultsUrl = new URL("results/", YEAR_SITES[targetYear].homeUrl);
  const query = transferableParams.toString();
  return query ? `${resultsUrl.toString()}?${query}` : resultsUrl.toString();
}
