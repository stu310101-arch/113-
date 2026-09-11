import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { queryStateFromParams, queryStateToParams, restoreQueryState, saveQueryState } from "../components/queryState";
import { ADMISSION_YEARS, buildYearResultsUrl, type AdmissionYear, YEAR_SITES } from "../config/yearSites";
import catalog from "../data/program-transfer-catalog.json";
import programs from "../data/programs_113.json";
import { filterPrograms } from "../lib/filters";
import { transferProgramReferences } from "../lib/yearProgramSelection";
import type { Program } from "../lib/types";

const CURRENT_YEAR: AdmissionYear = "113";
const SCORES = "ch=12&en=13&ma=11&mb=10&so=12&na=11&li=2&ac=4&ap=3&gender=female";
const DIRECTIONS = ADMISSION_YEARS.flatMap((source) =>
  ADMISSION_YEARS.filter((target) => target !== source).map((target) => [source, target] as const),
);
const codeFor = (row: string[], year: AdmissionYear) => row[ADMISSION_YEARS.indexOf(year) + 2];
const computerScience = catalog.find((row) => row[0] === "002" && row[1] === "資訊工程學系")!;
const chinese = catalog.find((row) => row[0] === "001" && row[1] === "中國文學系")!;
const transferred = (source: AdmissionYear, target: AdmissionYear, params: URLSearchParams | string) =>
  new URL(buildYearResultsUrl(target, params, source)).searchParams;

describe("cross-year catalog and UI wiring", () => {
  it("covers every current official program with its exact school and full name", () => {
    const index = ADMISSION_YEARS.indexOf(CURRENT_YEAR) + 2;
    const rows = catalog.filter((row) => row[index]);
    expect(rows).toHaveLength(programs.length);
    expect(new Set(rows.map((row) => row[index])).size).toBe(programs.length);
    for (const program of programs) {
      expect(rows.find((row) => row[index] === program.programCode)?.slice(0, 2)).toEqual([
        program.schoolId, program.programName.normalize("NFKC").replace(/\s+/gu, ""),
      ]);
    }
  });

  it("connects the correct year and keeps empty selections constrained", () => {
    const results = readFileSync(new URL("../components/ResultsWorkspace.tsx", import.meta.url), "utf8");
    const switcher = readFileSync(new URL("../components/YearSwitcher.tsx", import.meta.url), "utf8");
    expect(results).toContain(`currentYear="${CURRENT_YEAR}"`);
    expect(results).toContain("groupedProgramSelections: query.programSelections");
    expect(results).not.toContain("groupedProgramSelections: hasProgramSelection");
    expect(switcher).toContain("buildYearResultsUrl(year, searchParams, currentYear)");
    expect(switcher).toContain("使用相同成績與校系選擇");
    for (const year of ADMISSION_YEARS) {
      expect(YEAR_SITES[year].homeUrl).toBe(`https://stu310101-arch.github.io/${year}-/`);
    }
  });
});

describe("cross-year selection transfer", () => {
  it.each(DIRECTIONS)("%s → %s preserves scores, repeated filters and selected identities", (source, target) => {
    const params = new URLSearchParams(`${SCORES}&filterBy=academic-categories&group=自然組&group=社會組&academicCategory=social-humanities&academicCategory=engineering-information&schoolMode=multi&schoolGroup=top&schoolGroup=teacher&schoolIds=001,002&naturalMode=include&socialMode=include`);
    params.append("natural", codeFor(computerScience, source));
    params.append("natural", codeFor(chinese, source));
    params.append("social", codeFor(chinese, source));
    const restored = queryStateFromParams(transferred(source, target, params));
    expect(restored).toEqual({
      ...queryStateFromParams(params),
      programSelections: {
        自然組: { mode: "include", codes: [codeFor(computerScience, target), codeFor(chinese, target)] },
        社會組: { mode: "include", codes: [codeFor(chinese, target)] },
      },
    });
    expect(queryStateFromParams(queryStateToParams(restored))).toEqual(restored);
    expect(transferred(target, source, queryStateToParams(restored)).getAll("natural")).toEqual(params.getAll("natural"));
  });

  it("does not select nutrition when the NTNU computer science code changes", () => {
    expect(transferred("113", "114", "ch=12&naturalMode=include&natural=002302").getAll("natural")).toEqual(["002272"]);
  });

  it("keeps ordinary departments separate from APCS subgroups", () => {
    expect(transferProgramReferences(["114:001592"], "115").codes).toEqual(["001582"]);
    expect(catalog.find((row) => row[3] === "001592")?.[1]).toBe("資訊工程學系");
  });

  it("preserves learning groups, mapped exclusions and an explicitly selected all group", () => {
    const query = queryStateFromParams(transferred("113", "114", `filterBy=learning-groups&learningGroup=information&learningGroup=engineering&naturalMode=exclude&natural=${codeFor(computerScience, "113")}&socialMode=all`));
    expect(query.learningGroupIds).toEqual(["information", "engineering"]);
    expect(query.programSelections).toEqual({
      自然組: { mode: "exclude", codes: [codeFor(computerScience, "114")] },
      社會組: { mode: "all", codes: [] },
    });
  });

  it("keeps missing choices at zero through URL/session reload, then restores them across a third year", () => {
    const missing = catalog.find((row) => row[2] && !row[3])!;
    let params = transferred("113", "114", `ch=12&naturalMode=include&natural=${missing[2]}`);
    let query = queryStateFromParams(params);
    expect(query.programSelections.自然組).toEqual({ mode: "include", codes: [] });
    expect(query.pendingProgramSelections?.自然組).toEqual([`113:${missing[2]}`]);
    expect(filterPrograms(programs as Program[], { groupedProgramSelections: query.programSelections })).toEqual([]);
    const storage = new Map<string, string>();
    vi.stubGlobal("window", {
      location: { search: `?${params}` },
      sessionStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
      },
    });
    try {
      expect(restoreQueryState()).toEqual(query);
      saveQueryState(query);
      window.location.search = "";
      expect(restoreQueryState()).toEqual(query);
    } finally {
      vi.unstubAllGlobals();
    }
    params = transferred("114", "115", queryStateToParams(query));
    query = queryStateFromParams(params);
    params = transferred("115", "113", queryStateToParams(query));
    expect(params.getAll("natural")).toEqual([missing[2]]);
    expect(params.getAll("naturalPending")).toEqual([]);
  });

  it("restores an unmatched exclusion instead of losing the unchecked department", () => {
    const missing = catalog.find((row) => row[2] && !row[3])!;
    const query = queryStateFromParams(transferred("113", "114", `naturalMode=exclude&natural=${missing[2]}`));
    expect(query.programSelections.自然組).toEqual({ mode: "exclude", codes: [] });
    expect(query.pendingProgramSelections?.自然組).toEqual([`113:${missing[2]}`]);
    expect(transferred("114", "113", queryStateToParams(query)).getAll("natural")).toEqual([missing[2]]);
  });

  it("retains unknown valid codes without guessing a different department", () => {
    const query = queryStateFromParams(transferred("113", "114", "naturalMode=include&natural=999999"));
    expect(query.programSelections.自然組).toEqual({ mode: "include", codes: [] });
    expect(query.pendingProgramSelections?.自然組).toEqual(["113:999999"]);
    expect(filterPrograms(programs as Program[], { groupedProgramSelections: query.programSelections })).toEqual([]);
  });

  it("does not turn explicit none or legacy scores-only URLs into all programs", () => {
    for (const input of ["ch=12", "ch=12&naturalMode=none&socialMode=none"]) {
      const query = queryStateFromParams(transferred("113", "114", input));
      expect(filterPrograms(programs as Program[], { groupedProgramSelections: query.programSelections })).toEqual([]);
    }
  });

  it("omits blank/unknown fields and preserves legacy custom-school semantics", () => {
    const params = transferred("115", "113", "?ch=12&en=&ma=%20%20&school=custom&schoolIds=001&unrelated=secret");
    expect(params.has("en")).toBe(false);
    expect(params.has("ma")).toBe(false);
    expect(params.has("unrelated")).toBe(false);
    expect(queryStateFromParams(params).customSchoolIds).toEqual(["001"]);
    expect(buildYearResultsUrl("113", "", "114")).toBe(`${YEAR_SITES["113"].homeUrl}results/`);
  });
});
