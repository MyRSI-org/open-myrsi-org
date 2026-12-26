// How a case ends before judgment.
//
// WITHDRAWN (gov:withdraw_case, on user:manage:self): whoever brought the case, while it is still being heard, with a
// reason; nothing is recorded against anyone. ENDED (onMemberGone): the accused or the other party left (a departure, an
// account deleted, a ban for good) ends the case "Ended: the member left", with no finding; a disputed finding stands.
// Either way the end is ONE guarded write (the case still being heard), then the bench leaves with the case, every owed row
// about it closes, and a People Ops referral goes back to People Ops. A member who left also leaves every bench they sat
// on, and those cases are redrawn (./bench.ts).

import { supabase } from '../../common.js';
import { actorIdOf } from '../seatAuthority.js';
import { log, type GovActor } from '../internal.js';
import { returnFromCourt } from '../../hrCases.js';
import { END_NOTE_MAX, textFits, type CaseEndReason } from '../../../justice.js';
import { resolveCaseEnded } from '../notices.js';
import { justiceDenial, justiceUnread } from './denial.js';
import { mayReadCase, readCase, type CaseRead } from './caseRow.js';
import { releaseBenchSeatsOf, releaseBenchSeatsOfClient, releaseCaseBench, type RedrawOptions } from './bench.js';
import { relayCase } from './relay.js';
import { securityAudit } from '../../../audit.js';

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
/** A member is a party to a handful of open cases at most (one open case per subject). */
const PARTY_CASE_CAP = 200;

/**
 * The end, claimed: ONE update while the case is still being heard; only the call it matched goes on to release the bench,
 * close the owed rows and hand a People Ops referral back. Returns whether this call ended it.
 */
async function endCase(organizationId: string, c: CaseRead, how: CaseEndReason, note: string | null, now: Date): Promise<boolean> {
    const nowIso = now.toISOString();
    const { data, error } = await supabase.from('government_cases')
        .update({ state: how === 'withdrawn' ? 'withdrawn' : 'ended', ended_at: nowIso, end_reason: how, end_note: note })
        .eq('organization_id', organizationId)
        .eq('id', c.row.id)
        .eq('state', 'hearing')
        .select('id');
    if (error) throw new Error(`endCase: ${error.code ?? 'write failed'}`);
    if (((data ?? []) as unknown[]).length === 0) return false;
    try {
        await releaseCaseBench(organizationId, c.row.id, nowIso);
    } catch (err) {
        log.error('justice: an ended case kept its bench', { organizationId, caseId: c.row.id, err: (err as Error)?.message });
    }
    await resolveCaseEnded(organizationId, c.row.id, how === 'withdrawn' ? 'withdrawn' : 'closed');
    if (c.row.basis === 'hr' && c.row.hr_case_id !== null) {
        try {
            await returnFromCourt(organizationId, c.row.hr_case_id, how);
        } catch (err) {
            // The court's case has ended either way; People Ops' case is left with the court and says so on its record.
            log.error('justice: an ended case could not go back to People Ops', { organizationId, caseId: c.row.id, err: (err as Error)?.message });
        }
    }
    relayCase(organizationId, c.row);
    return true;
}

/** gov:withdraw_case: whoever brought the case, before judgment, with a reason. A missing or closed-to-you case is ONE 404. */
export async function withdrawCase(organizationId: string, actor: GovActor | undefined, input: { caseId?: unknown; reason?: unknown }, opts: { now?: Date } = {}): Promise<{ caseId: string }> {
    if (!organizationId) throw new Error('withdrawCase: organizationId is required');
    const actorId = actorIdOf(actor, organizationId);
    const fields: Record<string, unknown> = { organizationId, userId: actorId };
    const c = await readCase(organizationId, input.caseId);
    if (!c || !mayReadCase(c, actor, actorId)) throw justiceDenial('CASE_GONE', fields);
    fields.caseId = c.row.id;
    if (c.row.referred_by_id !== actorId) throw justiceDenial('NOT_REFERRER', fields);
    if (c.row.state !== 'hearing') throw justiceDenial('CASE_CLOSED', fields);
    if (!textFits(input.reason, END_NOTE_MAX)) throw justiceDenial('BAD_REASON', fields);
    let ended: boolean;
    try {
        ended = await endCase(organizationId, c, 'withdrawn', input.reason.trim(), opts.now ?? new Date());
    } catch (err) {
        log.error('justice: a case could not be withdrawn', { organizationId, caseId: c.row.id, err: (err as Error)?.message });
        throw justiceUnread('hearing', fields);
    }
    if (!ended) throw justiceDenial('CASE_CLOSED', fields);
    return { caseId: c.row.id };
}

/** The open cases this member is the accused or the other party in. Throws on a failed read. */
async function partyCasesOf(organizationId: string, memberId: number): Promise<string[]> {
    const ids = new Set<string>();
    for (const column of ['accused_id', 'other_party_id'] as const) {
        const { data, error } = await supabase.from('government_cases')
            .select('id')
            .eq('organization_id', organizationId)
            .eq(column, memberId)
            .eq('state', 'hearing')
            .order('id', { ascending: true })
            .limit(PARTY_CASE_CAP);
        if (error) throw new Error(`partyCasesOf: ${error.code ?? 'read failed'}`);
        const rows = (data ?? []) as Array<{ id: string }>;
        if (rows.length >= PARTY_CASE_CAP) throw new Error('partyCasesOf: too many cases to read');
        for (const r of rows) ids.add(r.id);
    }
    return [...ids].sort();
}

/**
 * The member is gone: every open case they are accused or a party in ends "Ended: the member left" (a People Ops referral
 * goes back to People Ops), and every bench they sat on loses them (`left_org`) and is redrawn. Never throws: the member
 * has gone whatever this manages.
 */
export async function onMemberGone(organizationId: string, memberId: number, opts: RedrawOptions = {}): Promise<void> {
    if (!organizationId || !isId(memberId)) return;
    const now = opts.now ?? new Date();
    try {
        for (const caseId of await partyCasesOf(organizationId, memberId)) {
            const c = await readCase(organizationId, caseId);
            if (c && c.row.state === 'hearing') await endCase(organizationId, c, 'member_left', null, now);
        }
    } catch (err) {
        log.error("justice: a member's open cases could not be ended after they left", { organizationId, userId: memberId, err: (err as Error)?.message });
    }
    await releaseBenchSeatsOf(organizationId, [memberId], 'left_org', { ...opts, now });
}

/**
 * The member was moved to the system Client ROLE ID: a Client sits on no bench, so every bench they sat on loses them now
 * and is redrawn (./bench.ts releaseBenchSeatsOfClient, which reads the role by its id). One audit line when a bench lost
 * them, ids only. Never throws: the move has landed whatever this manages.
 */
export async function onMemberMadeClient(organizationId: string, memberId: number, opts: RedrawOptions = {}): Promise<void> {
    if (!organizationId || !isId(memberId)) return;
    const caseIds = await releaseBenchSeatsOfClient(organizationId, memberId, opts);
    if (caseIds.length === 0) return;
    securityAudit({
        event: 'government.bench.client_released', outcome: 'released', organizationId, userId: memberId,
        caseIds: caseIds.slice(0, 10), caseCount: caseIds.length,
    });
}
