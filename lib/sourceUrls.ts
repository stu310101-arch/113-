/** Official 113 school-level source index retained by the admission committee. */
export const CAC_113_COLLEGE_LIST_URL =
  "https://www.cac.edu.tw/cacportal/apply_his_report/113/113_sieve_standard/collegeList.htm" as const;

export const CAC_113_STANDARD_BASE_URL = new URL(
  "./",
  CAC_113_COLLEGE_LIST_URL,
).href;

/** The archived 113 list contains 66 university links. */
export const CAC_113_EXPECTED_SCHOOL_COUNT = 66;

export type SchoolSource113 = {
  schoolId: string;
  schoolName: string;
  reportHtmlUrl: string;
  reportImageUrl: string;
  collegeListUrl: string;
};

const officialOrigin = new URL(CAC_113_COLLEGE_LIST_URL).origin;
const officialPathPrefix = new URL(CAC_113_STANDARD_BASE_URL).pathname;

function assertSchoolId(schoolId: string): void {
  if (!/^\d{3}$/.test(schoolId)) {
    throw new Error(`Invalid CAC school id: ${schoolId}`);
  }
}

export function reportHtmlUrlForSchool(schoolId: string): string {
  assertSchoolId(schoolId);
  return new URL(`report/${schoolId}.htm`, CAC_113_STANDARD_BASE_URL).href;
}

export function reportImageUrlForSchool(schoolId: string): string {
  assertSchoolId(schoolId);
  return new URL(`report/pict/${schoolId}.png`, CAC_113_STANDARD_BASE_URL).href;
}

export function isOfficialCac113SourceUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.origin === officialOrigin &&
      url.username === "" &&
      url.password === "" &&
      url.pathname.startsWith(officialPathPrefix)
    );
  } catch {
    return false;
  }
}

export function assertOfficialCac113SourceUrl(value: string): void {
  if (!isOfficialCac113SourceUrl(value)) {
    throw new Error(`URL is outside the official CAC 113 source tree: ${value}`);
  }
}

export function resolveOfficialCac113SourceUrl(
  value: string,
  baseUrl: string = CAC_113_COLLEGE_LIST_URL,
): string {
  const resolved = new URL(value, baseUrl).href;
  assertOfficialCac113SourceUrl(resolved);
  return resolved;
}
