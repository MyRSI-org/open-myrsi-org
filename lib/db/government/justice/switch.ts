// The Government switch and the court.
//
//   OFF (lib/db/system.ts updateGovernmentsConfig, on EVERY save that leaves Government off, after the value is saved):
//   gov_justice_pause stamps every hearing and every open appeal window, then the court's Government-side work closes
//   (`system:closed`): every owed case row (an answer, a turn, an advocate's ask, "proceed or wait", judgment due, sign
//   or dissent) and every owed Government desk row a judgment left (a power seat, an order, an election, a reseat). The
//   "proceed or wait" flags are forgotten first, so the clock raises them again once Government is back on. A failure
//   throws and the save says so in words (save again: every step is idempotent). People Ops, unit-lead, rank and ban-desk
//   rows stay open. ON (every save that leaves Government on): gov_justice_resume moves every paused due on by the paused
//   time (a failure throws in words); then, when the switch moved or anything resumed, reopenJusticeWork tells whoever
//   holds the work NOW: each hearing's current turn, an open advocate's ask, a Tribunal's sign or dissent, and each owed
//   desk row to its desk. Best-effort per item, logged. THE RACE: a referral or an appeal reads the switch before
//   gov_open_case, so a pause landing in between leaves the new hearing unstamped. Each opener calls stampIfSwitchedOff
//   after its open: ONE call, 030's gov_justice_pause_if_off, which reads the switch under the org's case lock (the
//   resume's too) and runs gov_justice_pause while it reads off. The save writes its value before its pause or resume, so
//   whichever takes the lock first, the court ends as the switch says: a stamp before an On save's resume is cleared by
//   it, and a stamp after it reads On. A failed call stamps nothing (a wrongly paused court would wait for a switch-on),
//   logged. The Justice MODE moving to Off pauses nothing: its open cases conclude.

import { supabase } from '../../common.js';
import { log } from '../internal.js';
import { resolveNotifications } from '../../notifications.js';
import { oweSanction, resolveSanctionOwed } from '../../sanctionNotices.js';
import { deskLinkOf } from '../../sanctions.js';
import { GOVERNMENT_SANCTION_KINDS, type SanctionKind } from '../../../sanctions.js';
import { CASE_NOTICE_TYPES, GOV_SOURCE, noticeAdvocateAsked, noticeSignDue } from '../notices.js';
import { owesSignature, readCase } from './caseRow.js';
import { noticeCurrentTurn } from './hearing.js';
import { pauseJustice, resumeJustice } from './pause.js';

export { pauseJustice, resumeJustice, stampIfSwitchedOff } from './pause.js';

/** The owed case rows a switch-off closes and a switch-on raises again (the fyi rows stay as they are). */
export const CASE_OWED_TYPES: readonly string[] = Object.freeze([
    CASE_NOTICE_TYPES.answerDue, CASE_NOTICE_TYPES.turn, CASE_NOTICE_TYPES.advocateAsked,
    CASE_NOTICE_TYPES.proceedDue, CASE_NOTICE_TYPES.judgmentDue, CASE_NOTICE_TYPES.signDue,
]);

export const JUSTICE_SWITCH_WORDS = Object.freeze({
    off: "Government is off, but the court's open cases could not be paused. Save again to retry.",
    on: "Government is on, but the court's paused cases could not be resumed. Save again to retry.",
});

/** One page of the org's hearings or owed desk rows; every page is read until a short one. */
const PAGE = 200;

const CLOSED = { by: 'system', reason: 'closed' } as const;

interface DeskRow { id: string; kind: SanctionKind; target_user_id: number; params: Record<string, unknown> | null; holder_id: number | null; order_id: string | null; election_id: number | null }

/** Every owed Government desk row a judgment left (the ascending pages, to an empty page). Throws on a failed read. */
async function owedDeskRows(organizationId: string): Promise<DeskRow[]> {
    const out: DeskRow[] = [];
    for (let from = 0; ; from += PAGE) {
        const { data, error } = await supabase.from('sanction_actions')
            .select('id, kind, target_user_id, params, holder_id, order_id, election_id')
            .eq('organization_id', organizationId).eq('source', 'judgment').eq('state', 'owed')
            .in('kind', [...GOVERNMENT_SANCTION_KINDS])
            .order('id', { ascending: true }).range(from, from + PAGE - 1);
        if (error) throw new Error(`owedDeskRows: ${error.code ?? 'read failed'}`);
        const rows = (data ?? []) as DeskRow[];
        out.push(...rows);
        if (rows.length < PAGE) return out;
    }
}

/** Every hearing of the org not paused (the ascending pages, to an empty page). Throws on a failed read. */
async function hearingIds(organizationId: string): Promise<string[]> {
    const out: string[] = [];
    for (let from = 0; ; from += PAGE) {
        const { data, error } = await supabase.from('government_cases').select('id')
            .eq('organization_id', organizationId).eq('state', 'hearing').is('paused_at', null)
            .order('id', { ascending: true }).range(from, from + PAGE - 1);
        if (error) throw new Error(`hearingIds: ${error.code ?? 'read failed'}`);
        const rows = (data ?? []) as Array<{ id: string }>;
        out.push(...rows.map((r) => r.id));
        if (rows.length < PAGE) return out;
    }
}

/**
 * Government is off: the court's Government-side owed work closes (`system:closed`). The flags are forgotten FIRST, so a
 * failure leaves the rows open (still owed, still visible) rather than closed and never raised again. Idempotent. Throws.
 */
export async function closeJusticeWork(organizationId: string): Promise<{ resolved: number }> {
    if (!organizationId) throw new Error('closeJusticeWork: organizationId is required');
    const { error } = await supabase.from('government_cases').update({ turn_flagged_at: null })
        .eq('organization_id', organizationId).eq('state', 'hearing').not('turn_flagged_at', 'is', null);
    if (error) throw new Error(`closeJusticeWork: the turn flags could not be reset (${error.code ?? 'write failed'})`);
    let resolved = await resolveNotifications({
        organizationId, source: GOV_SOURCE, scope: 'group', resolvedBy: CLOSED, types: CASE_OWED_TYPES, signal: 'none',
    });
    for (const row of await owedDeskRows(organizationId)) resolved += await resolveSanctionOwed(organizationId, row, CLOSED);
    return { resolved };
}

/**
 * Government is on again: whoever holds the court's work NOW is told. Any open owed case row is closed first, so a second
 * run raises nothing twice. Best-effort per item, logged; never throws.
 */
export async function reopenJusticeWork(organizationId: string): Promise<{ cases: number; desks: number }> {
    const told = { cases: 0, desks: 0 };
    if (!organizationId) return told;
    try {
        // "Proceed or wait" is the clock's to raise again (it raises on a flag it claims).
        const { error } = await supabase.from('government_cases').update({ turn_flagged_at: null })
            .eq('organization_id', organizationId).eq('state', 'hearing').not('turn_flagged_at', 'is', null);
        if (error) throw new Error(`the turn flags could not be reset (${error.code ?? 'write failed'})`);
        await resolveNotifications({ organizationId, source: GOV_SOURCE, scope: 'group', resolvedBy: CLOSED, types: CASE_OWED_TYPES, signal: 'none' });
        for (const caseId of await hearingIds(organizationId)) {
            try {
                const c = await readCase(organizationId, caseId);
                if (!c || c.row.state !== 'hearing' || c.row.paused_at !== null) continue;
                await noticeCurrentTurn(organizationId, c);
                if (c.row.advocate_state === 'asked' && c.row.advocate_id !== null) await noticeAdvocateAsked(organizationId, c.row.id, c.row.advocate_id);
                const signers = await owesSignature(organizationId, c);
                if (signers.length > 0) await noticeSignDue(organizationId, c.row.id, signers);
                told.cases += 1;
            } catch (err) {
                log.warn("justice: a hearing's work was not told again after Government came back on", { organizationId, caseId, err: (err as Error)?.message });
            }
        }
    } catch (err) {
        log.warn("justice: the hearings could not be read after Government came back on; their work waits for its next act", { organizationId, err: (err as Error)?.message });
    }
    try {
        for (const row of await owedDeskRows(organizationId)) {
            try {
                await resolveSanctionOwed(organizationId, row, CLOSED);
                // The claim given back, then taken again by oweSanction: two runs tell the desk once.
                const { error } = await supabase.from('sanction_actions').update({ notified_at: null })
                    .eq('organization_id', organizationId).eq('id', row.id).eq('state', 'owed');
                if (error) throw new Error(error.code ?? 'write failed');
                if (await oweSanction(organizationId, row, await deskLinkOf(organizationId, { ...row, params: row.params ?? {} }))) told.desks += 1;
            } catch (err) {
                log.warn('justice: an owed desk row was not told again after Government came back on', { organizationId, sanctionId: row.id, err: (err as Error)?.message });
            }
        }
    } catch (err) {
        log.warn("justice: the owed desk rows could not be read after Government came back on; People Ops' retry tells them", { organizationId, err: (err as Error)?.message });
    }
    return told;
}

/** The Off save's hook: the pause, then the close. Throws in words (the save fails; saving again finishes it). */
export async function justiceSwitchedOff(organizationId: string, now: Date = new Date()): Promise<void> {
    try {
        await pauseJustice(organizationId, now);
        await closeJusticeWork(organizationId);
    } catch (err) {
        log.error("government switch-off: the court's cases could not be paused or its work closed", { organizationId, err: (err as Error)?.message });
        throw new Error(JUSTICE_SWITCH_WORDS.off, { cause: err });
    }
}

/** The On save's hook: the resume (throws in words), then, when the switch moved or anything resumed, the reopen. */
export async function justiceSwitchedOn(organizationId: string, moved: boolean, now: Date = new Date()): Promise<void> {
    let resumed: number;
    try {
        resumed = await resumeJustice(organizationId, now);
    } catch (err) {
        log.error("government switch-on: the court's paused cases could not be resumed", { organizationId, err: (err as Error)?.message });
        throw new Error(JUSTICE_SWITCH_WORDS.on, { cause: err });
    }
    if (moved || resumed > 0) await reopenJusticeWork(organizationId);
}
