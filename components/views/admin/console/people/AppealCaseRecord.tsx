import React, { useCallback } from 'react';
import apiService from '../../../../../services/apiService';
import { landPeopleCase, type CaseRead } from '../../../peopleOps/caseFile/caseFileModel';
import CaseFilePage from '../../../peopleOps/caseFile/CaseFilePage';
import ConsoleRecord from '../shell/ConsoleRecord';
import ConsoleSkeleton from '../shell/ConsoleSkeleton';
import ConsoleUnavailable from '../shell/ConsoleUnavailable';
import { subsetQuery, useConsoleRead } from '../shell/useConsoleRead';

/**
 * A ban appeal's case record on the console's Bans page (each appeal links to its case), mounted here for a reader People
 * Ops will not open (the module off, or no hr:view): `?view=admin&page=people.bans&item=appeal-70`. A record view in the
 * console: People › Bans & appeals › Appeal from {who}, the list kept under it. Read through the core `ban_appeal?id=`
 * record, drawn READ-ONLY: People Ops' acts sit behind its switch, and the appeal is decided on the Bans page. The log is
 * the record's first page (the core record does not page it).
 */
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The `ban_appeal?id=` answer as the case file reads a case: its record, never writable here, not paged. */
function landAppealCase(raw: unknown): CaseRead {
    const record = isObj(raw) && isObj(raw.banAppeal) ? raw.banAppeal.record : null;
    if (!isObj(record)) throw new Error('ban_appeal unreadable');
    return landPeopleCase({ peopleCase: { ...record, canWrite: false, entriesNext: null } });
}

/** The case id the record names and whose appeal it is, or null (not that shape); a withheld record names neither. */
function caseIdOf(raw: unknown): { caseId: string | null; subject: string | null; titled: boolean } | null {
    const record = isObj(raw) && isObj(raw.banAppeal) ? raw.banAppeal.record : null;
    if (!isObj(record) || typeof record.view !== 'string') return null;
    const file = isObj(record.caseFile) ? record.caseFile : isObj(record.caseRow) ? record.caseRow : null;
    // Named on the bar only from a record read in full (the case file's own subject line).
    const subject = record.view === 'full' && file && typeof file.subjectName === 'string' && file.subjectName.trim() ? file.subjectName.trim() : null;
    // The case file draws its own title (the h1) on these views; the bar names the page otherwise.
    const titled = record.view === 'full' || record.view === 'row' || record.view === 'subject';
    return { caseId: file && typeof file.id === 'string' ? file.id : null, subject, titled };
}

export default function AppealCaseRecord({ appealId, onBack }: { appealId: number; onBack: () => void }) {
    const query = subsetQuery('ban_appeal', { id: String(appealId) });
    const { read, retry } = useConsoleRead(query, caseIdOf);
    const load = useCallback(async (): Promise<CaseRead> => landAppealCase(await apiService.getStateSubset(query)), [query]);
    const subject = read.status === 'ok' && read.data.caseId !== null ? read.data.subject : null;
    const titled = read.status === 'ok' && read.data.caseId !== null && read.data.titled;
    const body = read.status === 'loading' ? <ConsoleSkeleton rows={6} />
        : read.status === 'error' ? <ConsoleUnavailable onRetry={retry} />
            : read.data.caseId === null ? <p className="text-[13px] text-mute" role="status">You don&apos;t have access to this appeal&apos;s case.</p>
                : <CaseFilePage caseId={read.data.caseId} load={load} readOnly bar={false} />;
    return (
        <ConsoleRecord page="people.bans" name={subject ? `Appeal from ${subject}` : 'Appeal'} onBack={onBack} heading={!titled} footnote={false}>
            <div data-testid="appeal-case-record">{body}</div>
        </ConsoleRecord>
    );
}
