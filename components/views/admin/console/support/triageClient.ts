import apiService from '../../../../../services/apiService';
import { landTriageRead, type LandedLane, type LandedTriage } from '../../../../../lib/support/triageLanes';
import { landEnvelopeWithheld, pickEnvelope, type SupportEnvelope } from '../../../../../lib/support/envelope';
import type { SupportLane } from '../../../../../lib/support/vocabulary';
import { landReportFrame, type ReportFrameView } from '../../../../../lib/support/frames';
import { subsetQuery } from '../shell/useConsoleRead';

/**
 * Each write names its own fields and nothing else (api/actions/support.ts reads exactly these); the org and the triager are the
 * dispatcher's. Every one is on `support:triage` and refused to the system Client ROLE ID on the server, whatever the page
 * draws.
 */
export const TRIAGE_QUERY = subsetQuery('support_triage');

/** The first read: all three lanes, or null when any lane does not land. */
export function landTriage(raw: unknown): LandedTriage | null {
    try {
        return landTriageRead(raw);
    } catch {
        return null;
    }
}

/** A lane's next page. Throws when it does not land. */
export async function readLanePage(lane: SupportLane, after: string): Promise<LandedLane> {
    const landed = landTriageRead(await apiService.getStateSubset(subsetQuery('support_triage', { lane, after })), [lane]);
    const page = landed[lane];
    if (!page) throw new Error('Member reports: the lane did not land');
    return page;
}

/** The opened row (`support_report`, a triage holder's reading). */
export async function readEnvelope(reportId: string): Promise<{ envelope: SupportEnvelope | null; frame: ReportFrameView | null; withheld: EnvelopeWithheld | null }> {
    const raw = await apiService.getStateSubset(subsetQuery('support_report', { id: reportId })) as { envelope?: unknown; frame?: unknown; envelopeWithheld?: unknown } | null;
    if (!raw || typeof raw !== 'object') throw new Error('Member reports: not a report');
    const frame = landReportFrame(raw.frame);
    if (frame === undefined) throw new Error('Member reports: the picture could not be read');
    return { envelope: raw.envelope == null ? null : pickEnvelope(raw.envelope), frame, withheld: landEnvelopeWithheld(raw.envelopeWithheld) };
}

/** The clicks and console lines the server withheld from this triager (the reach rule), with its words. */
export type EnvelopeWithheld = NonNullable<ReturnType<typeof landEnvelopeWithheld>>;

export const moveReport = (reportId: string, lane: SupportLane) => apiService.rpc('support:triage_move', { reportId, lane });
export const answerReport = (reportId: string, words: string) => apiService.rpc('support:triage_answer', { reportId, words });
export const declineReport = (reportId: string, words: string) => apiService.rpc('support:triage_decline', { reportId, words });
export const mergeReport = (reportId: string, intoId: string) => apiService.rpc('support:triage_merge', { reportId, intoId });

/** The server's refusal, as it words it, and its code; anything else is a plain failure. */
export function triageRefusal(e: unknown): { words: string; code: string | null } {
    const err = e as { status?: unknown; message?: unknown; code?: unknown } | null;
    const status = typeof err?.status === 'number' ? err.status : 0;
    const message = typeof err?.message === 'string' ? err.message.replace(/\s*\(ref: [^)]*\)\s*$/, '').trim() : '';
    const code = typeof err?.code === 'string' ? err.code : null;
    if (status >= 400 && status < 500 && message !== '') return { words: message, code };
    return { words: "Couldn't do that. Try again.", code: null };
}
