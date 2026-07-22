import { describe, expect, it } from "vitest";
import programsJson from "../data/programs_113.json";
import learningGroupIdsJson from "../data/program_learning_group_ids_113.json";
import { LEARNING_GROUP_OPTIONS } from "../lib/learningGroups";
import {
  isProgramSelected,
  selectedUniqueProgramCodes,
  toDepartmentOptions,
  toProgramOptions,
  toggleProgramCodes,
  toggleProgramSelection,
} from "../lib/programSelection";
import { filterPrograms } from "../lib/filters";
import type { Program } from "../lib/types";

const programs = programsJson as Program[];

describe("113 官方校系選取資料", () => {
  it("完整保留官方 66 校、2,208 校系與 51,499 招生名額", () => {
    const options = toProgramOptions(programs);
    const codes = new Set(options.map((program) => program.programCode));
    const schools = new Set(options.map((program) => program.schoolId));

    expect(programs).toHaveLength(2208);
    expect(options).toHaveLength(2208);
    expect(codes.size).toBe(2208);
    expect(schools.size).toBe(66);
    expect(programs.reduce((sum, program) => sum + (program.quota ?? 0), 0)).toBe(51499);
    expect(programs.every((program) => program.year === 113)).toBe(true);
    expect([...codes].every((code) => /^\d{6}$/u.test(code))).toBe(true);
  });

  it("每筆資料保留官方 113 報表來源與保守判定狀態", () => {
    const supported = programs.filter(
      (program) => program.evaluationSupport === "supported",
    );
    const unsupported = programs.filter(
      (program) => program.evaluationSupport === "unsupported",
    );

    expect(supported.length).toBeGreaterThan(1000);
    expect(supported.length + unsupported.length).toBe(2208);
    expect(
      programs.every(
        (program) =>
          program.source.collegeListUrl.includes("/113/") &&
          program.source.reportImageUrl.includes("/113/"),
      ),
    ).toBe(true);
    expect(
      unsupported.every((program) => (program.reviewReasons?.length ?? 0) > 0),
    ).toBe(true);
    expect(supported).toHaveLength(2012);
    expect(unsupported).toHaveLength(196);
    expect(
      unsupported.some((program) =>
        program.reviewReasons?.some((reason) =>
          /OCR|解析|辨識|待人工確認/u.test(reason),
        ),
      ),
    ).toBe(false);
    expect(
      unsupported.filter(
        (program) => program.officialThresholdStatus === "dash",
      ),
    ).toHaveLength(38);
  });

  it("官方男女分列門檻保留各組名額且不合併試算", () => {
    const variants = programs.filter(
      (program) => (program.screeningVariants?.length ?? 0) > 0,
    );

    expect(variants.map((program) => program.programCode)).toEqual([
      "001082",
      "027032",
      "033192",
      "056042",
    ]);
    expect(
      variants.every(
        (program) =>
          program.screeningVariants?.length === 2 &&
          program.screeningVariants.reduce(
            (sum, variant) => sum + variant.quota,
            0,
          ) === program.quota,
      ),
    ).toBe(true);
  });

  it("113 校系學群索引涵蓋全表並保留十八學群", () => {
    const ids = learningGroupIdsJson as Record<string, string[]>;
    const options = toProgramOptions(programs);

    expect(Object.keys(ids)).toHaveLength(2208);
    expect(LEARNING_GROUP_OPTIONS).toHaveLength(18);
    LEARNING_GROUP_OPTIONS.forEach(({ id }) => {
      expect(options.some((program) => program.learningGroupIds.includes(id))).toBe(true);
    });
  });

  it("兩組全選採聯集，重疊校系不重複", () => {
    const options = toProgramOptions(programs);
    const bothGroups = selectedUniqueProgramCodes(options, {
      自然組: { mode: "all", codes: [] },
      社會組: { mode: "all", codes: [] },
    });

    expect(bothGroups).toHaveLength(2208);
    expect(new Set(bothGroups).size).toBe(2208);
  });

  it("科系名稱選單可批次勾選同名校系", () => {
    const options = toProgramOptions(programs);
    const departments = toDepartmentOptions(options, "自然組");
    const department = departments.find((item) => item.programCodes.length > 1);
    if (!department) throw new Error("113 資料缺少跨校同名科系");

    const selected = toggleProgramCodes(
      { mode: "none", codes: [] },
      department.programCodes,
    );
    expect(selected.mode).toBe("include");
    expect(selected.codes).toHaveLength(department.programCodes.length);
  });

  it("代碼選取與結果篩選精確往返", () => {
    const codes = programs.slice(0, 3).map((program) => program.programCode);
    let selection = { mode: "none", codes: [] } as const;
    selection = toggleProgramSelection(selection, codes[0]!) as typeof selection;
    expect(isProgramSelected(selection, codes[0]!)).toBe(true);

    const selected = filterPrograms(programs, {
      programSelection: { mode: "include", codes: codes.slice(0, 2) },
    });
    expect(selected.map((program) => program.programCode)).toEqual(codes.slice(0, 2));
  });
});
