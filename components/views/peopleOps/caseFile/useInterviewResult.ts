import { useEffect, useState } from 'react';
import type { PeopleInterviewRow } from '../../../../lib/peopleOpsReads';
import type { InterviewSheetView } from '../peopleOpsClient';
import { interviewLineOf, latestComplete, resultOfSheet, type InterviewResultView } from './applicationStages';
import type { CaseEntryView } from './caseFileModel';

/**
 * The case's interview result: the sheet of its latest complete interview, read once per completion where the viewer may
 * open it; else the verdict and sentence the log's completion line carries; null with neither. The interviews read decides
 * whether there is a result at all: once it has answered with no complete interview (one reopened or deleted since), there is
 * none, whatever the log still says. Only where it was not read (or failed) does the log stand in, and then never a
 * completion a later reopen took back.
 */
export function useInterviewResult(
    interviews: readonly PeopleInterviewRow[] | null, entries: readonly CaseEntryView[], loadSheet?: (id: string) => Promise<InterviewSheetView>,
): { result: InterviewResultView | null; row: PeopleInterviewRow | null } {
    const row = latestComplete(interviews);
    const rowId = row && row.mayView ? row.id : null;
    const sheetKey = rowId ? `${rowId}:${row?.completedAt ?? ''}` : null;
    const [read, setRead] = useState<{ key: string; result: InterviewResultView | null } | null>(null);
    useEffect(() => {
        if (!sheetKey || !rowId || !loadSheet) return undefined;
        let live = true;
        loadSheet(rowId).then((s) => { if (live) setRead({ key: sheetKey, result: resultOfSheet(s) }); }, () => { if (live) setRead({ key: sheetKey, result: null }); });
        return () => { live = false; };
    }, [sheetKey, rowId, loadSheet]);
    const fromSheet = read && read.key === sheetKey ? read.result : null;
    // The interviews read answered with nothing complete: no result (the log's line is of an interview reopened or deleted).
    const line = interviews !== null && row === null ? null : latestCompletionLine(entries);
    const result = fromSheet ?? (line ? { recommended: line.recommended, sentence: line.sentence, mean: null, byScorer: [], completedAt: row?.completedAt ?? null } : null);
    return { result, row };
}

/** The log's reopen line (lib/db/hr.ts reopenHRInterview), which takes back the completion before it. */
const isReopenLine = (e: CaseEntryView): boolean => e.action === 'INTERVIEW' && /^Interview reopened\b/.test(e.message);

/** The newest completion line on the log (newest first), unless a reopen came after it; else null. */
export function latestCompletionLine(entries: readonly CaseEntryView[]): { recommended: boolean; sentence: string } | null {
    for (const e of entries) {
        if (isReopenLine(e)) return null;
        const line = interviewLineOf(e);
        if (line) return line;
    }
    return null;
}
