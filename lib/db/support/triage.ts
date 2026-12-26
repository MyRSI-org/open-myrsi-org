// The six support:triage_* writes, each on support:triage at the dispatcher and refused to the system Client ROLE ID there
// (CLIENT_DENIED_ACTIONS), whatever a Client role holds. The org and the actor are the dispatcher's; the payload names a
// report by id and nothing else of its row.
//
// THE RULES, each refusing with nothing written:
//   - The report is the org's: a bug or an ask of this org (assertReportInOrg). Another org's id, a billing ask (an org
//     never reads one) and an id that is not there are one SecurityDenial, `authz.cross_org.denied`.
//   - Escalation is one way: an escalated report refuses every org write, "This report is no longer with your org now." A
//     merged report and a closed one refuse too, each in its words. A refusal of a report no longer the org's still resolves
//     its owed row, so a stale badge clears on the next press.
//   - Terminal words (lib/support/vocabulary.ts SUPPORT_STATES_NEEDING_WORDS: answered, declined) are required and at most 1,000;
//     a note on an escalation or an endorsement is optional, at most 1,000, and rides the event only.
//   - A lane follows the kind: a fault in Ours to answer or Looks like the app, an ask in Feature asks. Escalate takes a
//     fault, endorse an ask (the org's endorsement is the unit of demand).
//   - A merge is within one org and one kind, neither escalated, never into itself, and only into a report that is not merged
//     itself; the merged report's own merged reports move with it, so a tree is one level deep and can never close a cycle.
//   - Escalate takes frameSent, false unless sent true, only where the report has a frame, and only where the escalating
//     triager is shown it (./frames.ts triagerFrameRule, the screen, the reach and its class, the rule the picture's read
//     and the lanes' tick use: a picture they cannot see never goes to the platform, the escalation still does);
//     escalated_at and escalated_by are the server's.
// Each write is a claim on the row as read (its state, merge, escalation and last movement), so two triagers pressing at once
// land one write; the loser reads "Someone else changed this report." Each write sets last_moved_at and appends one event; an
// event that fails puts the row back. Then the owed row resolves (answer, escalate, endorse, decline, the merged report) and the
// reporter is told (answered, escalated or endorsed, declined), each logged on failure: the write stands.
import { supabase } from '../common.js';
import { BadRequest } from '../../../api/actions/badRequest.js';
import { RenderableDenial, SecurityDenial } from '../../errors.js';
import { SUPPORT_STATE_WORDS_MAX, type SupportLane } from '../../support/vocabulary.js';
import { log as baseLog } from '../../log.js';
import { resolveOwedReport, tellReporter, type ReporterNotice } from './notices.js';

const log = baseLog.child({ module: 'support-triage' });

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const TRIAGE_WORDS = Object.freeze({
    notFound: 'Report not found',
    escalated: 'This report is no longer with your org now.',
    merged: 'This report was merged into another.',
    closed: 'This report is already closed.',
    changed: 'Someone else changed this report. Read it again.',
    wordsNeeded: 'Say a few words to the reporter first.',
    wordsTooLong: 'Keep it to 1,000 characters.',
    noteTooLong: 'Keep the note to 1,000 characters.',
    laneUnknown: "That isn't a lane.",
    laneSame: "It's already in that lane.",
    laneFault: 'A fault goes in Ours to answer or Looks like the app.',
    laneAsk: 'A feature ask stays in Feature asks.',
    escalateAsk: 'Endorse a feature ask to pass it up.',
    endorseFault: 'Escalate a fault to pass it up.',
    mergeSelf: "A report can't be merged into itself.",
    mergeKind: 'Merge a fault into a fault, or an ask into an ask.',
    mergeIntoMerged: 'That report was merged into another. Merge into that one.',
    mergeIntoEscalated: 'That report is no longer with your org now.',
});

/** The row a triage write reads and claims on, and every column a write may set (so an event that fails puts each back as it was). */
const ROW_COLS = 'id, kind, state, state_words, lane, reporter_id, merged_into, escalated_at, escalated_by, origin, screen, frame_path, frame_sent, frame_reach, valve_offered_at, blocking, last_moved_at, closed_at, created_at';

export interface TriageRow {
    id: string;
    kind: 'bug' | 'ask';
    state: string;
    state_words: string | null;
    lane: SupportLane;
    reporter_id: number | null;
    merged_into: string | null;
    escalated_at: string | null;
    escalated_by: number | null;
    origin: string;
    last_moved_at: string;
    closed_at: string | null;
    created_at: string;
    screen: string | null;
    frame_path: string | null;
    frame_sent: boolean;
    /** 051: the reporter's reach at the claim, read for the escalation's picture; never written here. */
    frame_reach: unknown;
    valve_offered_at: string | null;
    /** The reporter's "this stops me" (a witness's yes included): read for the platform's alert only, never written here. */
    blocking?: boolean;
}

/** The triager: their id, and (for the escalation's picture) the permissions the dispatcher resolved for them. */
export interface TriageActor { id: number; permissions?: string[] }

export interface TriageResult { success: true; reportId: string; state: string }

const isId = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;

/** A report id from the payload, or a 400. */
export function reportIdOf(v: unknown): string {
    if (typeof v !== 'string' || !UUID_RE.test(v)) throw new BadRequest('Name the report.');
    return v.toLowerCase();
}

/** Text a triager typed, control characters out, line breaks kept, trimmed. */
// eslint-disable-next-line no-control-regex -- control characters are exactly what this takes out
const typed = (v: unknown): string => (typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim() : '');

/** The words a closing state needs: required, at most 1,000. */
export function terminalWords(v: unknown): string {
    const w = typed(v);
    if (w === '') throw new BadRequest(TRIAGE_WORDS.wordsNeeded);
    if (Array.from(w).length > SUPPORT_STATE_WORDS_MAX) throw new BadRequest(TRIAGE_WORDS.wordsTooLong);
    return w;
}

const refuse = (message: string, clientCode: string, organizationId: string, reportId: string, httpStatus = 409) =>
    new RenderableDenial(message, {
        auditEvent: 'support.triage.refused', outcome: 'refused', clientCode, httpStatus, fields: { organizationId, reportId },
    });

/**
 * The report, a bug or an ask of this org, or a SecurityDenial (another org's id, a billing ask, an id that is not there: one
 * answer, so a triager learns nothing of a report the org cannot read). Strict: a failed read throws.
 */
export async function assertReportInOrg(organizationId: string, reportId: string, actorId?: number): Promise<TriageRow> {
    if (!organizationId) throw new Error('assertReportInOrg: organizationId is required');
    const { data, error } = await supabase.from('support_reports')
        .select(ROW_COLS)
        .eq('organization_id', organizationId)
        .eq('id', reportId)
        .in('kind', ['bug', 'ask'])
        .maybeSingle();
    if (error) throw new Error(`assertReportInOrg: the report read failed (${error.code ?? 'unknown'})`);
    const row = data as TriageRow | null;
    if (!row || (row.kind !== 'bug' && row.kind !== 'ask')) {
        throw new SecurityDenial(TRIAGE_WORDS.notFound, {
            auditEvent: 'authz.cross_org.denied', fields: { organizationId, reportId, ...(isId(actorId) ? { userId: actorId } : {}) },
        });
    }
    return row;
}

/** Still the org's to write: not escalated, not merged, with the org. A report no longer the org's has its owed row resolved. */
export async function assertOpen(organizationId: string, row: TriageRow): Promise<void> {
    const words = row.escalated_at !== null || row.state === 'with_platform' ? ['escalated', 'SUPPORT_REPORT_ESCALATED'] as const
        : row.merged_into !== null ? ['merged', 'SUPPORT_REPORT_MERGED'] as const
            : row.state !== 'with_org' ? ['closed', 'SUPPORT_REPORT_CLOSED'] as const
                : null;
    if (words === null) return;
    await settleOwed(organizationId, row.id, { by: 'system', reason: 'closed' });
    throw refuse(TRIAGE_WORDS[words[0]], words[1], organizationId, row.id);
}

async function settleOwed(organizationId: string, reportId: string, resolvedBy: Parameters<typeof resolveOwedReport>[2]): Promise<void> {
    try { await resolveOwedReport(organizationId, reportId, resolvedBy); }
    catch (err) { log.error('a member report owed row could not be resolved', { organizationId, reportId, err }); }
}

async function settleTell(organizationId: string, row: TriageRow, what: ReporterNotice, actorId: number): Promise<void> {
    try { await tellReporter(organizationId, row.id, row.reporter_id, what, actorId); }
    catch (err) { log.error('a reporter could not be told', { organizationId, reportId: row.id, what, err }); }
}

type Patch = Record<string, unknown>;

/**
 * One claim on the row as read, then its event; an event that fails puts the row back. Answers the new last movement, or throws
 * "Someone else changed this report" when the row moved first.
 */
export async function claimAndRecord(
    organizationId: string,
    row: TriageRow,
    patch: Patch,
    event: { actorId: number; act: string; words: string | null },
    nowIso: string,
): Promise<void> {
    const undo: Patch = {};
    for (const k of Object.keys(patch)) {
        if (!Object.prototype.hasOwnProperty.call(row, k)) throw new Error(`support triage: ${k} is not read, so it could not be put back`);
        undo[k] = (row as unknown as Record<string, unknown>)[k];
    }
    undo.last_moved_at = row.last_moved_at;
    const { data, error } = await supabase.from('support_reports')
        .update({ ...patch, last_moved_at: nowIso })
        .eq('organization_id', organizationId)
        .eq('id', row.id)
        .eq('state', row.state)
        .is('merged_into', null)
        .is('escalated_at', null)
        .eq('last_moved_at', row.last_moved_at)
        .select('id');
    if (error) throw new Error(`support triage: the report write failed (${error.code ?? 'unknown'})`);
    if (((data ?? []) as unknown[]).length === 0) throw refuse(TRIAGE_WORDS.changed, 'SUPPORT_REPORT_CHANGED', organizationId, row.id);
    const ev = await supabase.from('support_report_events').insert({
        organization_id: organizationId, report_id: row.id, actor: 'member', actor_user_id: event.actorId, act: event.act, words: event.words,
    });
    if (ev.error) {
        const back = await supabase.from('support_reports').update(undo)
            .eq('organization_id', organizationId).eq('id', row.id).eq('last_moved_at', nowIso);
        if (back.error) log.error('a triage write stands without its event', { organizationId, reportId: row.id, code: back.error.code });
        throw new Error(`support triage: the ${event.act} event failed (${ev.error.code ?? 'unknown'})`);
    }
}

const nowIsoOf = (nowMs?: number) => new Date(nowMs ?? Date.now()).toISOString();

/** support:triage_move: a fault between Ours to answer and Looks like the app. Resolves nothing: the report is still the org's. */
export async function triageMove(organizationId: string, actor: TriageActor, reportId: string, lane: unknown, nowMs?: number): Promise<TriageResult> {
    if (lane !== 'ours' && lane !== 'app' && lane !== 'ask') throw new BadRequest(TRIAGE_WORDS.laneUnknown);
    const row = await assertReportInOrg(organizationId, reportId, actor.id);
    await assertOpen(organizationId, row);
    if (row.kind === 'ask') throw refuse(TRIAGE_WORDS.laneAsk, 'SUPPORT_LANE_KIND', organizationId, row.id);
    if (lane === 'ask') throw refuse(TRIAGE_WORDS.laneFault, 'SUPPORT_LANE_KIND', organizationId, row.id);
    if (row.lane === lane) throw refuse(TRIAGE_WORDS.laneSame, 'SUPPORT_LANE_SAME', organizationId, row.id);
    await claimAndRecord(organizationId, row, { lane }, { actorId: actor.id, act: 'moved', words: null }, nowIsoOf(nowMs));
    return { success: true, reportId: row.id, state: row.state };
}

/** support:triage_answer: Answer and close, in words. */
export async function triageAnswer(organizationId: string, actor: TriageActor, reportId: string, words: unknown, nowMs?: number): Promise<TriageResult> {
    const w = terminalWords(words);
    const row = await assertReportInOrg(organizationId, reportId, actor.id);
    await assertOpen(organizationId, row);
    const nowIso = nowIsoOf(nowMs);
    await claimAndRecord(organizationId, row, { state: 'answered', state_words: w, closed_at: nowIso }, { actorId: actor.id, act: 'answered', words: w }, nowIso);
    await settleOwed(organizationId, row.id, { by: 'user', userId: actor.id });
    await settleTell(organizationId, row, 'answered', actor.id);
    return { success: true, reportId: row.id, state: 'answered' };
}

/** support:triage_decline: Not for us, in words. */
export async function triageDecline(organizationId: string, actor: TriageActor, reportId: string, words: unknown, nowMs?: number): Promise<TriageResult> {
    const w = terminalWords(words);
    const row = await assertReportInOrg(organizationId, reportId, actor.id);
    await assertOpen(organizationId, row);
    const nowIso = nowIsoOf(nowMs);
    await claimAndRecord(organizationId, row, { state: 'declined', state_words: w, closed_at: nowIso }, { actorId: actor.id, act: 'declined', words: w }, nowIso);
    await settleOwed(organizationId, row.id, { by: 'user', userId: actor.id });
    await settleTell(organizationId, row, 'declined', actor.id);
    return { success: true, reportId: row.id, state: 'declined' };
}

/**
 * support:triage_merge: this report into another of the org, the same kind, neither escalated (one report with its witnesses).
 * The target is not merged itself, so the tree stays one level deep: this report's own merged reports move to the target. A
 * target that a racing merge has just merged away puts this one back ("Someone else changed this report"). The target moves too
 * (its last_moved_at), so a report merged into is touched: the valve is never offered on it and go_direct refuses it.
 */
export async function triageMerge(organizationId: string, actor: TriageActor, reportId: string, intoId: string, nowMs?: number): Promise<TriageResult> {
    if (reportId === intoId) throw new BadRequest(TRIAGE_WORDS.mergeSelf);
    const row = await assertReportInOrg(organizationId, reportId, actor.id);
    await assertOpen(organizationId, row);
    const into = await assertReportInOrg(organizationId, intoId, actor.id);
    if (into.escalated_at !== null || into.state === 'with_platform') throw refuse(TRIAGE_WORDS.mergeIntoEscalated, 'SUPPORT_MERGE_ESCALATED', organizationId, row.id);
    if (into.kind !== row.kind) throw refuse(TRIAGE_WORDS.mergeKind, 'SUPPORT_MERGE_KIND', organizationId, row.id);
    if (into.merged_into !== null) throw refuse(TRIAGE_WORDS.mergeIntoMerged, 'SUPPORT_MERGE_MERGED', organizationId, row.id);
    const nowIso = nowIsoOf(nowMs);
    await claimAndRecord(organizationId, row, { merged_into: into.id }, { actorId: actor.id, act: 'merged', words: null }, nowIso);

    // A merge into a report is the org acting on it: its last movement is now, so it reads touched (never offered the valve, its
    // door shut). Stamped BEFORE the check below and on the target as read, so a go_direct racing it either misses its own claim
    // on the filing or lands first, and the check then sees it escalated and puts this one back. A closed target is not stamped.
    const stamp = await supabase.from('support_reports').update({ last_moved_at: nowIso })
        .eq('organization_id', organizationId)
        .eq('id', into.id)
        .eq('state', 'with_org')
        .is('merged_into', null)
        .is('escalated_at', null)
        .eq('last_moved_at', into.last_moved_at)
        .select('id');
    const stamped = !stamp.error && ((stamp.data ?? []) as unknown[]).length > 0;

    // The racing merge: the target merged away (or escalated) while this one landed. Put this one back, never a cycle. A stamp
    // that failed puts it back too: a merge must never stand on a target that still reads untouched.
    const { data: after, error: afterError } = await supabase.from('support_reports')
        .select('id, merged_into, escalated_at')
        .eq('organization_id', organizationId)
        .eq('id', into.id)
        .maybeSingle();
    const target = after as { merged_into: string | null; escalated_at: string | null } | null;
    if (stamp.error || afterError || !target || target.merged_into !== null || target.escalated_at !== null) {
        const back = await supabase.from('support_reports').update({ merged_into: null })
            .eq('organization_id', organizationId).eq('id', row.id).eq('last_moved_at', nowIso);
        if (back.error) log.error('a merge could not be put back after its target moved', { organizationId, reportId: row.id, code: back.error.code });
        if (stamped) {
            const unstamp = await supabase.from('support_reports').update({ last_moved_at: into.last_moved_at })
                .eq('organization_id', organizationId).eq('id', into.id).eq('last_moved_at', nowIso);
            if (unstamp.error) log.error('a merge target stays marked as moved after its merge was put back', { organizationId, reportId: into.id, code: unstamp.error.code });
        }
        if (stamp.error) throw new Error(`support triage: the merge target could not be marked as moved (${stamp.error.code ?? 'unknown'})`);
        throw refuse(TRIAGE_WORDS.changed, 'SUPPORT_REPORT_CHANGED', organizationId, row.id);
    }
    // Its own merged reports follow it, so every tree is one level deep.
    const moved = await supabase.from('support_reports').update({ merged_into: into.id })
        .eq('organization_id', organizationId)
        .eq('merged_into', row.id);
    if (moved.error) log.error('merged reports could not follow their merge', { organizationId, reportId: row.id, code: moved.error.code });
    await settleOwed(organizationId, row.id, { by: 'user', userId: actor.id });
    return { success: true, reportId: row.id, state: row.state };
}
