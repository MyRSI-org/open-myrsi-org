// =============================================================================
// An Alliance takes both orgs
// =============================================================================
// On an Active Neutral or Rival pair, one org asks to become allies and the other agrees. The ask lives on the pair's own
// row and changes nothing else: no standing, key, feed, agreement or term. How it ends, each clearing the three columns
// in the same UPDATE that decides it.
//   - agreed (lib/db/alliances.ts agreeToBecomeAllies): the one writer that turns a live pair into an Alliance; its claim names
//     the asking org, so an ask withdrawn or replaced first is never agreed to;
//   - declined (declineAllyAsk) by the asked org; the asker is told;
//   - withdrawn (withdrawAllyAsk) by the asking org; nobody is told;
//   - any other change of standing, or the end of the pair, by either org (clearingAsk, settleAskOwed);
//   - either org gone: the row goes with it (gone.ts closes what the org left behind is owed).
// The asked org's signers owe it as they owe a request (alliance_request, subject the pair: notices.ts), resolved on each of
// those paths. Before 076 the columns are absent: no pair has an ask, an ask is refused in words, and every other act runs
// as it did. The columns are never added to a shared select, which would then fail whole: the ask is read on its own.

import { supabase, handleSupabaseError, broadcastToOrg, moduleSwitchOf } from '../common.js';
import { chunksOf } from '../exactReads.js';
import { requireUuid } from '../../pgrest.js';
import { logDiplomaticEvent } from '../diplomacy.js';
import type { AllianceStanding } from '../../alliances.js';
import type { OrgAllianceRow } from '../../alliances/types.js';
import { allianceGone, allianceRefusal, assertPartnerInSight, otherPartyOf } from './requests.js';
import type { IntelReaderSource } from '../../intelReader.js';
import { orgIsOffline } from './reads/partners.js';
import { oweRequest, resolveRequestOwed, tellRequestAnswered, byActor, ALLIANCE_CLOSED, ALLIANCE_WITHDRAWN } from './notices.js';

/** A change into an Alliance whose switches could not both be read. */
export const ALLIANCE_CHANGE_SWITCH_UNREAD_WORDS = 'Nothing was changed: Alliances could not be checked for both orgs. Try again in a few minutes.';

const MISSING_COLUMN: ReadonlySet<string> = new Set(['42703', 'PGRST204']);
const columnsAbsent = (error: unknown): boolean => MISSING_COLUMN.has(String((error as { code?: string } | null)?.code ?? ''));

/** The three columns with no ask in them. */
export const NO_ASK = { ally_asked_by: null, ally_asked_at: null, ally_asked_by_user_id: null };

/** Run a pair's conditional UPDATE with the ask cleared in the same statement; without it only where the columns are absent. */
export async function clearingAsk<R extends { error: unknown }>(run: (cleared: typeof NO_ASK | Record<string, never>) => PromiseLike<R>): Promise<R> {
    const res = await run(NO_ASK);
    return columnsAbsent(res.error) ? run({}) : res;
}

/** An ask waiting on a pair: the org that asked, when, and its member (null once gone). */
export interface AllyAsk { by: string; at: string | null; userId: number | null }

/** The asks waiting on these pairs of `organizationId`'s. No columns yet: none. Any other failed read throws. */
export async function readAllyAsks(organizationId: string, allianceIds: readonly string[]): Promise<Map<string, AllyAsk>> {
    if (!organizationId) throw new Error('readAllyAsks: organizationId is required');
    const org = requireUuid(organizationId, 'organizationId');
    const out = new Map<string, AllyAsk>();
    for (const chunk of chunksOf([...new Set(allianceIds)])) {
        const { data, error } = await supabase.from('org_alliances').select('id, ally_asked_by, ally_asked_at, ally_asked_by_user_id')
            .in('id', chunk).or(`org_a_id.eq.${org},org_b_id.eq.${org}`).limit(chunk.length);
        if (columnsAbsent(error)) return new Map();
        handleSupabaseError({ error, message: 'Failed to read who asked to become allies' });
        for (const r of (data ?? []) as Array<Pick<OrgAllianceRow, 'id' | 'ally_asked_by' | 'ally_asked_at' | 'ally_asked_by_user_id'>>) {
            if (r.ally_asked_by) out.set(r.id, { by: r.ally_asked_by, at: r.ally_asked_at ?? null, userId: r.ally_asked_by_user_id ?? null });
        }
    }
    return out;
}

/** The ask waiting on one pair, or null. */
export const readAllyAsk = async (organizationId: string, allianceId: string): Promise<AllyAsk | null> =>
    (await readAllyAsks(organizationId, [allianceId])).get(allianceId) ?? null;

/** Both orgs' Alliances switches, read before anything is written; one off, or unreadable, changes nothing. */
export async function assertBothSwitchedOn(orgId: string, partnerId: string, allianceId: string): Promise<void> {
    const [mine, theirs] = await Promise.all([moduleSwitchOf(orgId, 'alliances'), moduleSwitchOf(partnerId, 'alliances')]);
    if (mine === null || theirs === null) throw new Error(ALLIANCE_CHANGE_SWITCH_UNREAD_WORDS);
    if (!mine) throw allianceRefusal(orgId, 'ALLIANCES_OFF_HERE', { allianceId });
    if (!theirs) throw allianceRefusal(orgId, 'ALLIANCES_OFF_THERE_CHANGE', { allianceId });
}

/** What an ask's acts read of the pair. */
type AskedPair = Pick<OrgAllianceRow, 'id' | 'org_a_id' | 'org_b_id' | 'type' | 'status'>;
const ASKED_PAIR_COLS = 'id, org_a_id, org_b_id, type, status';

/** The pair as a party reads it: another pair's, a missing id, a malformed one and a withheld partner's are the ONE 404. */
async function pairAsParty(allianceId: string, orgId: string, viewer: IntelReaderSource | null | undefined): Promise<AskedPair> {
    if (!orgId) throw new Error('pairAsParty: organizationId is required');
    const { data, error } = await supabase.from('org_alliances').select(ASKED_PAIR_COLS).eq('id', allianceId).maybeSingle();
    // 22P02: not a uuid, so no such row. Any other failure is a fault.
    if (error && error.code !== '22P02') handleSupabaseError({ error, message: 'Failed to fetch alliance' });
    const row = data as AskedPair | null;
    if (!row || (row.org_a_id !== orgId && row.org_b_id !== orgId)) throw allianceGone(orgId, allianceId, !!row);
    await assertPartnerInSight(row, orgId, viewer);
    return row;
}

/** Both timelines (diplomatic_events has no word of its own for an ask: the standing's, with what became of it) and both
 *  channels, id-only. */
async function askTold(pair: AskedPair, orgId: string, ally: 'asked' | 'declined' | 'withdrawn', actorUserId: number | null | undefined): Promise<void> {
    const partner = otherPartyOf(pair, orgId);
    const payload = { fromType: pair.type, toType: pair.type, ally, changedBy: orgId };
    await logDiplomaticEvent(orgId, partner, 'alliance_type_changed', actorUserId ?? null, payload);
    await logDiplomaticEvent(partner, orgId, 'alliance_type_changed', null, payload);
    await broadcastToOrg(orgId, 'alliance_update', { allianceId: pair.id, kind: 'request' });
    await broadcastToOrg(partner, 'alliance_update', { allianceId: pair.id, kind: 'request' });
}

/**
 * Ask the partner to become allies (alliance:sign, the caller a party to an Active pair that is not an Alliance). Claim-first
 * on "nobody has asked": both orgs asking at once leaves one ask, and the second is told to answer it.
 */
export async function askToBecomeAllies(pair: AskedPair, orgId: string, actorUserId?: number | null): Promise<void> {
    const partner = otherPartyOf(pair, orgId);
    await assertBothSwitchedOn(orgId, partner, pair.id);
    if (await orgIsOffline(partner)) throw allianceRefusal(orgId, 'ORG_OFFLINE', { allianceId: pair.id });
    const now = new Date().toISOString();
    const { data: claimed, error } = await supabase.from('org_alliances')
        .update({
            ally_asked_by: orgId, ally_asked_at: now, updated_at: now,
            ally_asked_by_user_id: typeof actorUserId === 'number' && Number.isSafeInteger(actorUserId) && actorUserId > 0 ? actorUserId : null,
        })
        .eq('id', pair.id).eq('status', 'Active').eq('type', pair.type as AllianceStanding).is('ally_asked_by', null)
        .select('id');
    if (columnsAbsent(error)) throw allianceRefusal(orgId, 'ALLY_ASK_NOT_READY', { allianceId: pair.id });
    handleSupabaseError({ error, message: 'Failed to ask' });
    if (((claimed ?? []) as unknown[]).length === 0) {
        const waiting = await readAllyAsk(orgId, pair.id);
        throw allianceRefusal(orgId, !waiting ? 'RECORD_GONE' : waiting.by === orgId ? 'ALLY_ASK_WAITING' : 'ALLY_ASK_THEIRS', { allianceId: pair.id });
    }
    await oweRequest(partner, { allianceId: pair.id, fromOrgId: orgId });
    // Ended before it was owed: whoever ended it had no row to close, so it is closed here.
    if ((await readAllyAsk(orgId, pair.id))?.by !== orgId) await resolveRequestOwed(partner, pair.id, ALLIANCE_CLOSED);
    await askTold(pair, orgId, 'asked', actorUserId);
}

/** End a waiting ask, claim-first on the org that asked. Nothing to end (answered, withdrawn, never asked) is the ONE 404. */
async function endAsk(pair: AskedPair, orgId: string, askedBy: string): Promise<void> {
    const { data: claimed, error } = await supabase.from('org_alliances')
        .update({ ...NO_ASK, updated_at: new Date().toISOString() })
        .eq('id', pair.id).eq('status', 'Active').eq('ally_asked_by', askedBy)
        .select('id');
    if (!columnsAbsent(error)) handleSupabaseError({ error, message: 'Failed to answer' });
    if (((claimed ?? []) as unknown[]).length === 0) throw allianceRefusal(orgId, 'RECORD_GONE', { allianceId: pair.id });
}

/** The asked org declines (alliance:manage, as a request: it opens nothing). The standing stays; the asker is told. */
export async function declineAllyAsk(allianceId: string, orgId: string, actorUserId?: number | null, viewer?: IntelReaderSource | null): Promise<void> {
    const pair = await pairAsParty(allianceId, orgId, viewer);
    const ask = await readAllyAsk(orgId, pair.id);
    if (ask?.by === orgId) throw allianceRefusal(orgId, 'ALLY_ASK_OWN', { allianceId: pair.id });
    const partner = otherPartyOf(pair, orgId);
    await endAsk(pair, orgId, partner);
    await resolveRequestOwed(orgId, pair.id, byActor(actorUserId));
    await tellRequestAnswered(partner, { allianceId: pair.id, outcome: 'declined', sentByUserId: ask?.userId ?? null });
    await askTold(pair, orgId, 'declined', actorUserId);
}

/** The asking org takes its ask back (alliance:manage, as a request, or alliance:sign, who may ask). */
export async function withdrawAllyAsk(allianceId: string, orgId: string, actorUserId?: number | null, viewer?: IntelReaderSource | null): Promise<void> {
    const pair = await pairAsParty(allianceId, orgId, viewer);
    await endAsk(pair, orgId, orgId);
    await resolveRequestOwed(otherPartyOf(pair, orgId), pair.id, ALLIANCE_WITHDRAWN);
    await askTold(pair, orgId, 'withdrawn', actorUserId);
}

/** A change of standing or an end cleared whatever ask waited: what either org owed on the pair closes, in its own tenant,
 *  named to the actor only in their own org. */
export async function settleAskOwed(pair: Pick<OrgAllianceRow, 'id' | 'org_a_id' | 'org_b_id'>, orgId: string, actorUserId?: number | null): Promise<void> {
    await resolveRequestOwed(orgId, pair.id, byActor(actorUserId));
    await resolveRequestOwed(otherPartyOf(pair, orgId), pair.id, ALLIANCE_CLOSED);
}
