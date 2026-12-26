// =============================================================================
// Conduct entries are withdrawn, never deleted. A withdrawn entry keeps its row (who wrote it, why, the case or judgment
// it came from) with `withdrawn_at` / `withdrawn_by_id` stamped, leaves every reader (the users select drops it,
// lib/db/mappers.ts), and leaves one `conduct_withdrawn` line on the member's record history (its type, who withdrew it).
// An entry a judgment wrote is withdrawn ONLY by that judgment's successful appeal (withdrawConductByJudgment, the Justice
// contract's item 7); `admin:withdraw_conduct_entry` refuses it in words (409).
// =============================================================================

import { supabase, handleSupabaseError } from './common.js';
import { RenderableDenial } from '../errors.js';
import { recordChange } from './personnelChanges.js';
import { OWN_RECORD_WORDS } from '../ownRecord.js';
import type { WithdrawConductByJudgment } from '../peopleOpsContract.js';

export const CONDUCT_WORDS = Object.freeze({
    notFound: "That conduct entry wasn't found.",
    byJudgment: 'Only a successful appeal withdraws this.',
    notThisJudgment: "That judgment didn't write this entry.",
    withdrawn: 'This entry is already withdrawn.',
    own: OWN_RECORD_WORDS.conduct,
} as const);

type Fields = Record<string, unknown>;
const refuse = (words: string, clientCode: string, httpStatus: 403 | 404 | 409, fields: Fields) =>
    new RenderableDenial(words, { auditEvent: 'personnel.conduct.refused', outcome: httpStatus === 403 ? 'denied' : 'refused', clientCode, httpStatus, fields });

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

interface ConductRow { id: number; user_id: number; type: string; judgment_id: string | null; withdrawn_at: string | null }

async function readEntry(organizationId: string, entryId: number): Promise<ConductRow | null> {
    const { data, error } = await supabase.from('conduct_records')
        .select('id, user_id, type, judgment_id, withdrawn_at')
        .eq('organization_id', organizationId)
        .eq('id', entryId)
        .maybeSingle();
    handleSupabaseError({ error, message: "Couldn't read the conduct entry. Try again." });
    return (data as ConductRow | null) ?? null;
}

/** Stamp the withdrawal (a compare-and-set on it not being withdrawn, and on the judgment it was read with). */
async function stampWithdrawn(organizationId: string, row: ConductRow, by: number): Promise<boolean> {
    let q = supabase.from('conduct_records')
        .update({ withdrawn_at: new Date().toISOString(), withdrawn_by_id: by })
        .eq('organization_id', organizationId)
        .eq('id', row.id)
        .is('withdrawn_at', null);
    q = row.judgment_id === null ? q.is('judgment_id', null) : q.eq('judgment_id', row.judgment_id);
    const { data, error } = await q.select('id');
    handleSupabaseError({ error, message: "Couldn't withdraw the conduct entry. Try again." });
    return ((data ?? []) as unknown[]).length > 0;
}

/** The record line: the entry's type and who withdrew it (never its reason). recordChange never throws. */
const lineFor = (organizationId: string, row: ConductRow, by: number) => recordChange({
    organizationId, userId: row.user_id, kind: 'conduct_withdrawn', fromLabel: row.type, toLabel: null, actorUserId: by, source: 'admin',
});

/**
 * `admin:withdraw_conduct_entry` (user:manage:conduct_record): withdraw an entry of the org's. One 404 in words for a
 * missing or another org's entry; 409 for one already withdrawn and for a judgment's ("Only a successful appeal withdraws
 * this"). `refuseOwn` (the action's, for all but an admin, lib/ownRecord.ts): an entry on the actor's own record is
 * someone else's to withdraw, 403 in words. The court's undo
 * (government/justice/effects.ts) leaves it out: it carries out a judgment, whoever records it. Answers the entry's id.
 */
export async function withdrawConductEntry(
    organizationId: string, by: number, entryId: unknown, opts: { refuseOwn?: boolean } = {},
): Promise<{ entryId: number }> {
    if (!organizationId) throw new Error('withdrawConductEntry: organizationId is required');
    if (!isId(by)) throw new Error('withdrawConductEntry: the acting member is required');
    const fields = { organizationId, userId: by, entryId: isId(entryId) ? entryId : null };
    if (!isId(entryId)) throw refuse(CONDUCT_WORDS.notFound, 'CONDUCT_NOT_FOUND', 404, fields);
    const row = await readEntry(organizationId, entryId);
    if (!row) throw refuse(CONDUCT_WORDS.notFound, 'CONDUCT_NOT_FOUND', 404, fields);
    if (row.judgment_id !== null) throw refuse(CONDUCT_WORDS.byJudgment, 'CONDUCT_BY_JUDGMENT', 409, fields);
    if (opts.refuseOwn && row.user_id === by) throw refuse(CONDUCT_WORDS.own, 'CONDUCT_OWN', 403, fields);
    if (row.withdrawn_at !== null || !(await stampWithdrawn(organizationId, row, by))) {
        throw refuse(CONDUCT_WORDS.withdrawn, 'CONDUCT_WITHDRAWN', 409, fields);
    }
    await lineFor(organizationId, row, by);
    return { entryId: row.id };
}

/**
 * The Justice contract's item 7: a judgment's own entry, withdrawn by that judgment (its successful appeal). Idempotent: an
 * entry already withdrawn writes nothing. Refused in words for an entry that judgment did not write.
 */
export const withdrawConductByJudgment: WithdrawConductByJudgment = async (org, conductId, judgmentId, by) => {
    if (!org) throw new Error('withdrawConductByJudgment: organizationId is required');
    if (!isId(by)) throw new Error('withdrawConductByJudgment: the acting member is required');
    const fields = { organizationId: org, userId: by, entryId: isId(conductId) ? conductId : null };
    if (!isId(conductId)) throw refuse(CONDUCT_WORDS.notFound, 'CONDUCT_NOT_FOUND', 404, fields);
    const row = await readEntry(org, conductId);
    if (!row) throw refuse(CONDUCT_WORDS.notFound, 'CONDUCT_NOT_FOUND', 404, fields);
    if (typeof judgmentId !== 'string' || row.judgment_id !== judgmentId) throw refuse(CONDUCT_WORDS.notThisJudgment, 'CONDUCT_NOT_THIS_JUDGMENT', 409, fields);
    if (row.withdrawn_at !== null) return;
    if (await stampWithdrawn(org, row, by)) await lineFor(org, row, by);
};
