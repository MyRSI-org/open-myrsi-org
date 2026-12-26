// Read by its reporter, or by a holder of support:triage in the org who is not on the system Client role (by its id, a
// Client role that cannot be placed counting as the Client role). Anyone else reads the one not found: a report that is not
// theirs and a report that is not there read the same, and another org's id is not there (the read is org-scoped). A billing
// ask is never read here.
//
// The words, the envelope (rebuilt through its allowlist on the way out, so nothing but its nine lines leaves; to a triager its
// clicks and console lines only under the reach rule, frames.ts triagerEnvelopeRule, else withheld in words) and the state; a
// merged report reads its root's state (./mine.ts). A triage holder also reads the reporter's id, the lane and the witness
// count. The picture (./frames.ts frameForReader): a 15-minute URL to the reporter always, to a triage holder only when they
// can open the screen it was taken on AND hold the reporter's recorded reach (frame_reach, 051), otherwise the words for why
// and no URL. frame_reach itself never leaves the server. No trail yet.
//
// STRICT: org-scoped, a failed read throws (the subset's 500).
import { supabase, isClientCaller } from '../common.js';
import { permissionSatisfied } from '../../permissionImplications.js';
import { ENVELOPE_WITHHELD_WORDS, pickEnvelope, type EnvelopeScreenWordLine, type SupportEnvelope } from '../../support/envelope.js';
import { SUPPORT_LANES, type SupportLane, type SupportState } from '../../support/vocabulary.js';
import { frameForReader, triagerEnvelopeRule } from './frames.js';
import type { ReportFrameView } from '../../support/frames.js';
import { SupportReadError, closedInWords, closersOf, isSupportState, mergedStates, reporterStillHere } from './mine.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const DETAIL_COLS = 'id, kind, reporter_id, words, what_instead, screen, blocking, credit_ok, envelope, lane, state, state_words, witness_count, merged_into, valve_offered_at, last_moved_at, created_at, closed_at, frame_path, frame_deleted_at, frame_reach';

export interface SupportReportDetail {
    id: string;
    kind: 'bug' | 'ask';
    words: string;
    whatInstead: string | null;
    screen: string | null;
    blocking: boolean;
    creditOk: boolean;
    state: SupportState;
    stateWords: string | null;
    merged: boolean;
    untouched: boolean;
    /** The seven-day valve is open (untouched, offered, the reporter still a member here): they may send it to the platform. */
    valveOpen: boolean;
    envelope: SupportEnvelope | null;
    /**
     * A triager not covered by the reporter's recorded reach (frames.ts triagerEnvelopeRule) reads the envelope without its
     * clicks and console lines (each null): which were withheld, and the words that say why. Absent otherwise.
     */
    envelopeWithheld?: { lines: EnvelopeScreenWordLine[]; words: string };
    lastMovedAt: string;
    createdAt: string;
    closedAt: string | null;
    /** The member who answered or declined it (for a merged report, its root), or null. */
    closedBy: number | null;
    /** Whose reading this is: the reporter's own, or the org's triage. */
    readAs: 'reporter' | 'triage';
    /** The picture as this reader may see it, or null when there never was one. */
    frame: ReportFrameView | null;
    /** A triage holder's alone. */
    triage?: { reporterId: number | null; lane: SupportLane; witnessCount: number };
}

export interface SupportReader {
    id: number;
    roleId?: number | null;
    permissions?: string[];
}

/** `support_report`: the report, or null for the one not found. */
export async function readSupportReport(organizationId: string, viewer: SupportReader, id: string): Promise<SupportReportDetail | null> {
    if (!organizationId) throw new Error('readSupportReport: organizationId is required');
    if (!Number.isSafeInteger(viewer?.id) || viewer.id <= 0) throw new Error('readSupportReport: the viewer is required');
    if (typeof id !== 'string' || !UUID_RE.test(id)) throw new Error('readSupportReport: not a report id');

    const { data, error } = await supabase.from('support_reports')
        .select(DETAIL_COLS)
        .eq('organization_id', organizationId)
        .eq('id', id.toLowerCase())
        .in('kind', ['bug', 'ask'])
        .maybeSingle();
    if (error) throw new SupportReadError('the report');
    if (!data) return null;
    const r = data as {
        id: string; kind: string; reporter_id: number | null; words: string; what_instead: string | null; screen: string | null;
        blocking: boolean; credit_ok: boolean; envelope: unknown; lane: string; state: string; state_words: string | null;
        witness_count: number; merged_into: string | null; valve_offered_at: string | null; last_moved_at: string; created_at: string;
        closed_at: string | null; frame_path: string | null; frame_deleted_at: string | null; frame_reach: unknown;
    };
    if (r.kind !== 'bug' && r.kind !== 'ask') return null;

    const isReporter = r.reporter_id === viewer.id;
    const isTriager = !isReporter
        && permissionSatisfied(viewer.permissions, 'support:triage')
        && !(await isClientCaller(organizationId, viewer));
    if (!isReporter && !isTriager) return null;

    const root = r.merged_into ? (await mergedStates(organizationId, new Map([[r.id, r.merged_into]]))).get(r.id) : undefined;
    const state = root ? root.state : r.state;
    if (!isSupportState(state) || !(SUPPORT_LANES as readonly string[]).includes(r.lane)) throw new SupportReadError('a report');
    const merged = r.merged_into !== null;
    const closedBy = closedInWords(state) ? (await closersOf(organizationId, [root ? root.id : r.id])).get(root ? root.id : r.id) ?? null : null;
    const untouched = !merged && state === 'with_org' && Date.parse(r.last_moved_at) === Date.parse(r.created_at);
    const valveOpen = untouched && r.valve_offered_at !== null && await reporterStillHere(organizationId, r.reporter_id);
    // The clicks and console lines carry words off the reporter's screen: to a triager only under the reach rule.
    let envelope = r.envelope === null || r.envelope === undefined ? null : pickEnvelope(r.envelope);
    let envelopeWithheld: SupportReportDetail['envelopeWithheld'];
    if (isTriager && envelope !== null) {
        const lines = (['clicks', 'console'] as const).filter((line) => (envelope?.[line] ?? []).length > 0);
        if (lines.length > 0) {
            const verdict = await triagerEnvelopeRule(organizationId, viewer)(r.frame_reach);
            if (verdict !== 'shown') {
                envelope = { ...envelope, ...Object.fromEntries(lines.map((line) => [line, null])) };
                envelopeWithheld = { lines: [...lines], words: ENVELOPE_WITHHELD_WORDS[verdict] };
            }
        }
    }
    return {
        id: r.id,
        kind: r.kind,
        words: r.words,
        whatInstead: r.kind === 'ask' ? r.what_instead : null,
        screen: r.screen,
        blocking: r.blocking === true,
        creditOk: r.credit_ok === true,
        state,
        stateWords: root ? root.state_words : r.state_words,
        merged,
        untouched,
        valveOpen,
        envelope,
        ...(envelopeWithheld ? { envelopeWithheld } : {}),
        lastMovedAt: r.last_moved_at,
        createdAt: r.created_at,
        closedAt: root ? root.closed_at : r.closed_at,
        closedBy,
        readAs: isReporter ? 'reporter' : 'triage',
        frame: await frameForReader(organizationId, viewer, isReporter ? 'reporter' : 'triage', { framePath: r.frame_path, frameDeletedAt: r.frame_deleted_at, screen: r.screen, reach: r.frame_reach }),
        ...(isTriager ? { triage: { reporterId: r.reporter_id, lane: r.lane as SupportLane, witnessCount: r.witness_count } } : {}),
    };
}
