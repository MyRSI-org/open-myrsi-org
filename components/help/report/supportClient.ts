import apiService from '../../../services/apiService';
import { landMyReportsPage, type MyReportRow, type MyVoiced } from '../../../lib/support/myReports';
import type { SupportEnvelope } from '../../../lib/support/envelope';
import { landReportFrame, type ReportFrameView } from '../../../lib/support/frames';
import type { CursorPage } from '../../shared/ui/surface/useCursorPages';
import type { FrameDrawn } from '../../../lib/support/screenReach';

/**
 * Filing names five fields and nothing else (api/actions/support.ts reads exactly these); the org and the member are the
 * dispatcher's. A report carrying a picture adds its `frameKey`.
 */
export interface FilingPayload {
    words: string;
    whatInstead?: string | null;
    blocking?: boolean;
    creditOk: boolean;
    envelope: Partial<Omit<SupportEnvelope, 'struck'>> & { struck: SupportEnvelope['struck'] };
    /** The uploaded picture's key, only when the report carries one (frameUpload.ts). */
    frameKey?: string;
    /** With a picture, the id of the one record on a relation screen (lib/support/screenReach.ts); the server reads the rest. */
    frameRecord?: string;
    /** With frameRecord, the relation its page was drawn with; the server uses it only to narrow. */
    frameDrawn?: FrameDrawn;
}

export interface FilingResult {
    reportId: string;
    witnessed: boolean;
    /** A picture that did not go with the report, and why, in words (the server's or the upload's). */
    frameWords?: string;
}

/** The dispatcher answers `{ success: true, data: <the handler's result> }` (api/services.ts): the filing's result is `data`. */
const landFiling = (raw: unknown): FilingResult => {
    const r = (raw as { data?: unknown } | null)?.data as { reportId?: unknown; witnessed?: unknown; frameWords?: unknown } | null | undefined;
    if (!r || typeof r.reportId !== 'string') throw new Error('The report was not acknowledged.');
    return { reportId: r.reportId, witnessed: r.witnessed === true, ...(typeof r.frameWords === 'string' && r.frameWords !== '' ? { frameWords: r.frameWords } : {}) };
};

export async function fileReport(p: FilingPayload): Promise<FilingResult> {
    return landFiling(await apiService.rpc('support:file_report', {
        words: p.words, blocking: p.blocking === true, creditOk: p.creditOk, envelope: p.envelope,
        ...(typeof p.frameKey === 'string' && p.frameKey !== ''
            ? {
                frameKey: p.frameKey,
                ...(typeof p.frameRecord === 'string' && p.frameRecord !== ''
                    ? { frameRecord: p.frameRecord, ...(p.frameDrawn ? { frameDrawn: p.frameDrawn } : {}) }
                    : {}),
            }
            : {}),
    }));
}

export async function fileAsk(p: FilingPayload): Promise<FilingResult> {
    return landFiling(await apiService.rpc('support:file_ask', {
        words: p.words, whatInstead: p.whatInstead ?? null, creditOk: p.creditOk, envelope: p.envelope,
    }));
}

/** A page of My reports; the first also carries what the member backed (absent from a stand-in's page, which draws no line). */
export type MyReportsPageRead = CursorPage<MyReportRow, string> & { voiced?: MyVoiced | null };

export type MyReportsLoader = (after: string | null) => Promise<MyReportsPageRead>;

export const readMyReportsPage: MyReportsLoader = async (after) => landMyReportsPage(await apiService.getMyReports(after));

/** The picture of one of the member's reports (`support_report`, read when it is opened), or null. Throws when it does not land. */
export async function readReportFrame(reportId: string): Promise<ReportFrameView | null> {
    const raw = await apiService.getStateSubset(`support_report&id=${encodeURIComponent(reportId)}`) as { frame?: unknown } | null;
    if (!raw || typeof raw !== 'object') throw new Error('The report could not be read.');
    const frame = landReportFrame(raw.frame);
    if (frame === undefined) throw new Error('The picture could not be read.');
    return frame;
}

/** A refusal the server words for the reporter (the hourly limit, a screen refused, a blank field), else a plain failure. */
export function filingRefusal(e: unknown): string {
    const err = e as { status?: unknown; message?: unknown } | null;
    const status = typeof err?.status === 'number' ? err.status : 0;
    const message = typeof err?.message === 'string' ? err.message.replace(/\s*\(ref: [^)]*\)\s*$/, '').trim() : '';
    if (status >= 400 && status < 500 && message !== '') return message;
    return "Couldn't send it. Try again.";
}

/** H2 (D-819): the reporter sends a report the org never picked up to the platform themselves, after the seven-day offer. */

/** The reporter's one answer to the platform's one question. */
