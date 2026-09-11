"use client";

import { useMemo, useState, useSyncExternalStore } from "react";
import type { FormEvent } from "react";
import { matchesSchoolSelection } from "@/lib/filters";
import {
  EMPTY_GROUPED_PROGRAM_SELECTIONS,
  selectedUniqueProgramCodes,
  type ProgramOption,
} from "@/lib/programSelection";
import {
  matchesProgramTaxonomySelection,
  normalizeAcademicCategoryIdsForGroups,
  type AcademicCategoryId,
  type ProgramFilterMethod,
} from "@/lib/admissionTaxonomy";
import { FilterPanel, type SchoolSourceOption } from "./FilterPanel";
import {
  NavigationLoadingScreen,
  useNavigationLoading,
} from "./NavigationLoadingProvider";
import {
  ScoreForm,
  type ApcsScorePart,
  type ScoreSubject,
} from "./ScoreForm";
import { PageNavigation, SubpageHeader } from "./PageNavigation";
import { YearTransferNotice } from "./YearTransferNotice";
import {
  EMPTY_APCS_SCORES,
  EMPTY_SCORES,
  EXAMPLE_SCORES,
  queryStateToParams,
  restoreQueryState,
  routePath,
  saveQueryState,
  type AdmissionQueryState,
  type GroupSelection,
} from "./queryState";

type QueryWorkspaceProps = {
  programCount: number;
  programOptions: readonly ProgramOption[];
  schoolSources: readonly SchoolSourceOption[];
};

const subscribeToHydration = () => () => {};

export function QueryWorkspace(props: QueryWorkspaceProps) {
  const hydrated = useSyncExternalStore(
    subscribeToHydration,
    () => true,
    () => false,
  );

  if (!hydrated) return <NavigationLoadingScreen />;

  return <HydratedQueryWorkspace {...props} />;
}

function HydratedQueryWorkspace({
  programOptions,
  schoolSources,
}: QueryWorkspaceProps) {
  const [query, setQuery] = useState<AdmissionQueryState>(() =>
    restoreQueryState(),
  );
  const [filterChangeNotice, setFilterChangeNotice] = useState<{
    message: string;
    previousQuery: AdmissionQueryState;
  } | null>(null);
  const { navigate } = useNavigationLoading();

  const taxonomyFilteredProgramOptions = useMemo(
    () =>
      programOptions.filter((program) =>
        matchesProgramTaxonomySelection(program, {
          filterMethod: query.filterMethod,
          groupSelection: query.groupSelection,
          academicCategoryIds: query.academicCategoryIds,
          learningGroupIds: query.learningGroupIds,
        }),
      ),
    [
      programOptions,
      query.academicCategoryIds,
      query.filterMethod,
      query.groupSelection,
      query.learningGroupIds,
    ],
  );
  const selectedProgramCodes = useMemo(
    () =>
      selectedUniqueProgramCodes(
        taxonomyFilteredProgramOptions,
        query.programSelections,
      ),
    [taxonomyFilteredProgramOptions, query.programSelections],
  );
  const selectedCount = selectedProgramCodes.length;
  const requiresTaxonomySelection =
    !query.filterMethod ||
    (query.filterMethod === "academic-categories" &&
      query.groupSelection.length === 0) ||
    (query.filterMethod === "learning-groups" &&
      query.learningGroupIds.length === 0);
  const requiresProgramSelection =
    !requiresTaxonomySelection && selectedCount === 0;
  const comparisonCount = useMemo(() => {
    const selectedCodes = new Set(selectedProgramCodes);
    return programOptions.filter(
      (program) =>
        selectedCodes.has(program.programCode) &&
        matchesSchoolSelection(
          program,
          query.schoolGroupIds,
          query.customSchoolIds,
        ),
    ).length;
  }, [
    programOptions,
    query.customSchoolIds,
    query.schoolGroupIds,
    selectedProgramCodes,
  ]);
  const hasEmptyFilterIntersection =
    !requiresProgramSelection && comparisonCount === 0;
  const cannotShowResults =
    requiresTaxonomySelection ||
    requiresProgramSelection ||
    hasEmptyFilterIntersection;

  function updateScore(subject: ScoreSubject, value: string) {
    if (value === "") {
      setQuery((current) => ({
        ...current,
        scores: { ...current.scores, [subject]: "" },
      }));
      return;
    }

    const numericValue = Number(value);
    if (!Number.isFinite(numericValue)) return;
    const maximum = subject === "英聽" ? 3 : 15;
    const bounded = Math.max(0, Math.min(maximum, Math.trunc(numericValue)));
    setQuery((current) => ({
      ...current,
      scores: { ...current.scores, [subject]: String(bounded) },
    }));
  }

  function updateApcsScore(part: ApcsScorePart, value: string) {
    if (value === "") {
      setQuery((current) => ({
        ...current,
        apcsScores: { ...current.apcsScores, [part]: "" },
      }));
      return;
    }

    const numericValue = Number(value);
    if (!Number.isFinite(numericValue)) return;
    const bounded = Math.max(0, Math.min(5, Math.trunc(numericValue)));
    setQuery((current) => ({
      ...current,
      apcsScores: { ...current.apcsScores, [part]: String(bounded) },
    }));
  }

  function update<K extends keyof AdmissionQueryState>(
    key: K,
    value: AdmissionQueryState[K],
  ) {
    setQuery((current) => ({ ...current, [key]: value }));
  }

  function selectFilterMethod(value: ProgramFilterMethod) {
    setQuery((current) => {
      if (current.filterMethod === value) return current;
      return {
        ...current,
        filterMethod: value,
        groupSelection: [],
        academicCategoryIds: [],
        learningGroupIds: [],
        programSelections: EMPTY_GROUPED_PROGRAM_SELECTIONS,
        pendingProgramSelections: undefined,
      };
    });
    setFilterChangeNotice(null);
  }

  function selectGroups(value: GroupSelection) {
    setQuery((current) => {
      return {
        ...current,
        groupSelection: value,
        academicCategoryIds: normalizeAcademicCategoryIdsForGroups(
          current.academicCategoryIds,
          value,
        ),
      };
    });
    if (
      query.programSelections.自然組.mode !== "none" ||
      query.programSelections.社會組.mode !== "none"
    ) {
      setFilterChangeNotice({
        message:
          "類組已更新；已選科系不會被清空，不符合目前條件的項目會暫時隱藏。",
        previousQuery: query,
      });
    }
  }

  function selectAcademicCategories(value: AcademicCategoryId[]) {
    setQuery((current) => ({
      ...current,
      academicCategoryIds: normalizeAcademicCategoryIdsForGroups(
        value,
        current.groupSelection,
      ),
    }));
    if (
      query.programSelections.自然組.mode !== "none" ||
      query.programSelections.社會組.mode !== "none"
    ) {
      setFilterChangeNotice({
        message:
          "細分類別已更新；已選科系仍保留，不符合目前條件的項目只會暫時隱藏。",
        previousQuery: query,
      });
    }
  }

  function selectLearningGroups(
    value: AdmissionQueryState["learningGroupIds"],
  ) {
    setQuery((current) => ({
      ...current,
      learningGroupIds: value,
    }));
    if (
      query.programSelections.自然組.mode !== "none" ||
      query.programSelections.社會組.mode !== "none"
    ) {
      setFilterChangeNotice({
        message:
          "學群已更新；已選科系仍保留，不符合目前條件的項目只會暫時隱藏。",
        previousQuery: query,
      });
    }
  }

  function showResults(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (cannotShowResults) return;
    saveQueryState(query);
    const params = queryStateToParams(query).toString();
    const destination = routePath("results");
    navigate(params ? `${destination}?${params}` : destination);
  }

  const querySearch = queryStateToParams(query).toString();

  return (
    <main className="subpage-main query-page">
      <SubpageHeader kicker="YOUR PROFILE" title="輸入成績與篩選校系" />
      <YearTransferNotice query={query} />

      <form className="query-section standalone-query" onSubmit={showResults}>
        <div className="query-intro">
          <h1>先從你的成績開始</h1>
          <p>
            學測未填科目以 0 級分計算；APCS 為選填，留白只提醒、不判定為 0 分。
          </p>
        </div>

        {filterChangeNotice ? (
          <div className="filter-change-notice" role="status">
            <p>{filterChangeNotice.message}</p>
            <div>
              <button
                onClick={() => {
                  setQuery(filterChangeNotice.previousQuery);
                  setFilterChangeNotice(null);
                }}
                type="button"
              >
                復原篩選變更
              </button>
              <button
                className="dismiss"
                onClick={() => setFilterChangeNotice(null)}
                type="button"
              >
                知道了
              </button>
            </div>
          </div>
        ) : null}

        <div className="query-grid">
          <ScoreForm
            apcsScores={query.apcsScores}
            applicantGender={query.applicantGender}
            onApplicantGenderChange={(value) =>
              update("applicantGender", value)
            }
            onChange={updateScore}
            onApcsChange={updateApcsScore}
            onClear={() =>
              setQuery((current) => ({
                ...current,
                scores: { ...EMPTY_SCORES },
                apcsScores: { ...EMPTY_APCS_SCORES },
              }))
            }
            onUseExample={() =>
              setQuery((current) => ({
                ...current,
                scores: { ...EXAMPLE_SCORES },
                apcsScores: { ...EMPTY_APCS_SCORES },
              }))
            }
            scores={query.scores}
          />
          <FilterPanel
            academicCategoryIds={query.academicCategoryIds}
            customSchoolIds={query.customSchoolIds}
            filterMethod={query.filterMethod}
            groupSelection={query.groupSelection}
            onAcademicCategoryIdsChange={selectAcademicCategories}
            onCustomSchoolIdsChange={(value) =>
              update("customSchoolIds", value)
            }
            onFilterMethodChange={selectFilterMethod}
            onGroupSelectionChange={selectGroups}
            onProgramSelectionChange={(group, value) =>
              setQuery((current) => ({
                ...current,
                programSelections: {
                  ...current.programSelections,
                  [group]: value,
                },
                pendingProgramSelections: {
                  ...current.pendingProgramSelections,
                  [group]: [],
                },
              }))
            }
            onSchoolGroupIdsChange={(value) =>
              update("schoolGroupIds", value)
            }
            programOptions={programOptions}
            learningGroupIds={query.learningGroupIds}
            onLearningGroupIdsChange={selectLearningGroups}
            programSelections={query.programSelections}
            schoolGroupIds={query.schoolGroupIds}
            schoolSources={schoolSources}
          />
        </div>

        <div className="submit-bar">
          <div>
            <p>
              將依目前條件逐關比對 <b>{comparisonCount}</b> 筆校系資料
            </p>
            {requiresTaxonomySelection ? (
              <small className="submit-guidance" role="status">
                請先選擇科系篩選方式，並完成該方式的第一層選項。
              </small>
            ) : requiresProgramSelection ? (
              <small className="submit-guidance" role="status">
                請至少勾選一個科系，或使用「全選本頁／全選搜尋結果／全選所有科系」。
              </small>
            ) : hasEmptyFilterIntersection ? (
              <small className="submit-guidance" role="alert">
                目前的學校範圍與科系選擇沒有交集；請改選學校範圍或科系後再查看。
              </small>
            ) : null}
          </div>
          <button
            className="submit-button"
            data-testid="submit-query"
            disabled={cannotShowResults}
            type="submit"
          >
            查看 <span aria-hidden="true">→</span>
          </button>
        </div>
      </form>
      <PageNavigation
        nextDisabled={cannotShowResults}
        nextLabel="下一頁：查看結果"
        nextRoute="results"
        nextSearch={querySearch}
        previousLabel="前一頁：網站介紹"
        previousRoute="how-it-works"
        showNext={false}
      />
    </main>
  );
}
