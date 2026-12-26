import { createContext, use } from 'react';

/** The report sheet's door, provided by ReportSheetProvider (ReportSheetHost.tsx). */
export type ReportKind = 'bug' | 'ask';

export interface ReportSheetApi {
    openReport: (kind: ReportKind) => void;
    /** How many filings the sheet has sent in this session: a list of the member's reports reads again when it moves. */
    filed: number;
}

export const ReportSheetContext = createContext<ReportSheetApi | null>(null);

/** The sheet's door. Outside the host (a test, a page with no tenant tree) there is none, and a caller draws no door. */
export function useReportSheet(): ReportSheetApi | null {
    return use(ReportSheetContext);
}
