import { pendingProgramLabel } from "../lib/yearProgramSelection";
import type { AdmissionQueryState } from "./queryState";

export function YearTransferNotice({ query }: { query: AdmissionQueryState }) {
  const references = [...new Set(
    Object.values(query.pendingProgramSelections ?? {}).flat(),
  )];
  if (!references.length) return null;

  return (
    <div className="filter-change-notice" role="status">
      <div>
        <p>
          有 {references.length} 個校系在此年度找不到相同名稱，已保留原選擇，
          不會自動改選其他校系。切換至有對應校系的年度時會恢復，
          也可以重新勾選科系以更新選擇。
        </p>
        <details>
          <summary>查看未能對應的校系</summary>
          <ul>
            {references.map((reference) => (
              <li key={reference}>{pendingProgramLabel(reference)}</li>
            ))}
          </ul>
        </details>
      </div>
    </div>
  );
}
