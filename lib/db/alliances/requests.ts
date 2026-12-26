// =============================================================================
// The request's writers past its arrival
// =============================================================================
// A request (org_alliances, Pending) is owed to the TARGET org's sign holders from the moment it arrives
// (lib/db/alliances.ts sendAllianceRequest). Every way it ends is here or calls here, and each resolves that owed row in
// the target's tenant:
//   - declined (declineAllianceRequest): closed_reason `declined` with the optional line, both timelines; the requester's
//     sender and signers told (never the line);
//   - withdrawn by the requester (withdrawAllianceRequest; v15's cancel is the same path): soft, closed_reason
//     `withdrawn`, the row kept; `system:withdrawn`;
//   - expired (settleExpiredRequest, called by the clock's winner once its claim-first UPDATE has closed the row):
//     `system:expired`, both timelines, the requester told;
//   - accepted either way: lib/db/alliances.ts respondToAllianceRequest.
// The nudge (nudgeAllianceRequest) tells the target's signers once in NUDGE_DAYS, claim-first on nudged_at.
// diplomatic_events' CHECK has no word for a withdrawal or an expiry beyond v15's `alliance_canceled`, so both log that
// word with the reason in the payload (no migration in this slice).

import { supabase, handleSupabaseError, broadcastToOrg } from '../common.js';
import { SecurityDenial, RenderableDenial } from '../../errors.js';
import { requireUuid, quoteFilterValue } from '../../pgrest.js';
import { logDiplomaticEvent } from '../diplomacy.js';
import { ALLIANCE_WORDS, DECLINE_LINE_MAX, NUDGE_DAYS, nudgeAllowed, requestExpired, requestExpiresAt } from '../../alliances.js';
import type { OrgAllianceRow } from '../../alliances/types.js';
import type { IntelReaderSource } from '../../intelReader.js';
import { orgWithheldFrom } from './reads/partners.js';
import {
    resolveRequestOwed, tellRequestAnswered, tellRequestNudged, byActor, ALLIANCE_WITHDRAWN, ALLIANCE_EXPIRED,
} from './notices.js';

export type AllianceRefusal = keyof typeof ALLIANCE_WORDS;

/** Ids only in `fields`. */
export function allianceRefusal(organizationId: string, code: AllianceRefusal, fields: Record<string, string | number>): RenderableDenial {
    const spec = ALLIANCE_WORDS[code];
    return new RenderableDenial(spec.words, {
        auditEvent: 'alliance.write.refused',
        outcome: 'refused',
        clientCode: code,
        httpStatus: spec.status,
        fields: { organizationId, ...fields },
    });
}

const ALLIANCE_ID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Security stage 1 (LOW 7): an alliance this org is no party to and a missing id get ONE answer, RECORD_GONE (404, the house's
 * words), so the answer never tells another pair's alliance from none. The audit record still tells them apart.
 */
export function allianceGone(orgId: string, allianceId: unknown, foreign: boolean): RenderableDenial {
    const fields: Record<string, string> = typeof allianceId === 'string' && ALLIANCE_ID_SHAPE.test(allianceId) ? { allianceId } : {};
    if (!foreign) return allianceRefusal(orgId, 'RECORD_GONE', fields);
    return new RenderableDenial(ALLIANCE_WORDS.RECORD_GONE.words, {
        auditEvent: 'authz.cross_org.denied', outcome: 'refused', clientCode: 'RECORD_GONE', httpStatus: ALLIANCE_WORDS.RECORD_GONE.status,
        fields: { organizationId: orgId, ...fields },
    });
}

/** The request as its writers read it. */
export type RequestRow = Pick<OrgAllianceRow, 'id' | 'org_a_id' | 'org_b_id' | 'type' | 'status' | 'initiated_by' | 'sent_by_user_id' | 'nudged_at' | 'expires_at'>;
const REQUEST_COLS = 'id, org_a_id, org_b_id, type, status, initiated_by, sent_by_user_id, nudged_at, expires_at';

/** The other party of a pair row. */
export const otherPartyOf = (row: Pick<OrgAllianceRow, 'org_a_id' | 'org_b_id'>, orgId: string): string =>
    (row.org_a_id === orgId ? row.org_b_id : row.org_a_id);
/** The org a request waits on: the party that did not send it. */
export const targetOf = (row: Pick<OrgAllianceRow, 'org_a_id' | 'org_b_id' | 'initiated_by'>): string => otherPartyOf(row, row.initiated_by);

/**
 * A partner withheld from the acting member (the session's; none is the narrowest reader) is the ONE 404, asked straight after
 * the party check, so no later answer tells them of it.
 */
export async function assertPartnerInSight(pair: Pick<OrgAllianceRow, 'id' | 'org_a_id' | 'org_b_id'>, orgId: string, viewer: IntelReaderSource | null | undefined): Promise<void> {
    if (await orgWithheldFrom(orgId, viewer, otherPartyOf(pair, orgId))) throw allianceGone(orgId, pair.id, false);
}

/** What a new request row carries beyond v15's columns: when it expires and who sent it (the org pair key holds them in-org). */
export function newRequestStamps(actorUserId: number | null | undefined, now: Date = new Date()): { expires_at: string; sent_by_user_id: number | null } {
    return {
        expires_at: requestExpiresAt(now).toISOString(),
        sent_by_user_id: typeof actorUserId === 'number' && Number.isSafeInteger(actorUserId) && actorUserId > 0 ? actorUserId : null,
    };
}

/**
 * The claim's half of "not yet expired": a request is expired from the instant its expiry arrives (lib/alliances.ts
 * requestExpired, the clock's `expires_at <= now()`), whether or not the hourly clock has closed it yet, so accepting,
 * declining and withdrawing each claim only a Pending row whose expiry is still ahead. A NULL expiry is a legacy row the
 * clock has not stamped yet: still open. An expired row the claim misses is RECORD_GONE; the clock closes it.
 */
export const stillOpenAt = (now: Date): string => `expires_at.is.null,expires_at.gt.${quoteFilterValue(now.toISOString())}`;

/** A request by id, refused as v15's acts refuse it: not a party is a SecurityDenial. */
async function readRequestAsParty(allianceId: string, orgId: string, deniedWords: string): Promise<RequestRow> {
    if (!orgId) throw new Error('readRequestAsParty: organizationId is required');
    const { data, error } = await supabase.from('org_alliances').select(REQUEST_COLS).eq('id', allianceId).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to fetch alliance' });
    const row = data as RequestRow | null;
    if (!row || (row.org_a_id !== orgId && row.org_b_id !== orgId)) {
        // The row is read by id with no org filter, as every bilateral act reads it: THIS is the boundary.
        throw new SecurityDenial(deniedWords, { auditEvent: 'authz.cross_org.denied', fields: { organizationId: orgId, allianceId } });
    }
    return row;
}

/** Bounded, trimmed; empty is none. Over DECLINE_LINE_MAX is refused in words, never cut. */
function cleanDeclineLine(raw: unknown): string | null {
    if (raw === null || raw === undefined) return null;
    if (typeof raw !== 'string') throw new Error('A decline line must be text.');
    const line = raw.trim();
    if (line === '') return null;
    if (line.length > DECLINE_LINE_MAX) throw new Error(`A decline line is at most ${DECLINE_LINE_MAX} characters.`);
    return line;
}

async function emitRequest(row: Pick<OrgAllianceRow, 'id' | 'org_a_id' | 'org_b_id'>): Promise<void> {
    await broadcastToOrg(row.org_a_id, 'alliance_update', { allianceId: row.id, kind: 'request' });
    await broadcastToOrg(row.org_b_id, 'alliance_update', { allianceId: row.id, kind: 'request' });
}

/**
 * The target declines: claim-first `Pending` to `Dissolved` with closed_reason `declined` and the line, both timelines
 * (the line rides the event: it is written for the requester), the target's owed rows resolved to the decliner, the
 * requester's sender and signers told.
 */
export async function declineAllianceRequest(allianceId: string, orgId: string, line: unknown, actorUserId?: number | null, viewer?: IntelReaderSource | null): Promise<void> {
    const declineLine = cleanDeclineLine(line);
    const row = await readRequestAsParty(allianceId, orgId, 'Not a party to this alliance');
    await assertPartnerInSight(row, orgId, viewer);
    if (row.initiated_by === orgId) {
        throw new SecurityDenial('Cannot respond to own request', { auditEvent: 'authz.ownership.denied', fields: { organizationId: orgId, allianceId } });
    }
    if (row.status !== 'Pending') throw new Error('Alliance is not pending');
    const at = new Date();
    const now = at.toISOString();
    const { data: claimed, error } = await supabase.from('org_alliances')
        .update({ status: 'Dissolved', closed_reason: 'declined', closed_at: now, decline_line: declineLine, updated_at: now })
        .eq('id', allianceId).eq('status', 'Pending').or(stillOpenAt(at))
        .select('id');
    handleSupabaseError({ error, message: 'Failed to decline the request' });
    if (((claimed ?? []) as unknown[]).length === 0) throw allianceRefusal(orgId, 'RECORD_GONE', { allianceId });

    const payload = { type: row.type, declinedBy: orgId, ...(declineLine ? { line: declineLine } : {}) };
    await logDiplomaticEvent(row.org_a_id, row.org_b_id, 'alliance_declined', row.org_a_id === orgId ? (actorUserId ?? null) : null, payload);
    await logDiplomaticEvent(row.org_b_id, row.org_a_id, 'alliance_declined', row.org_b_id === orgId ? (actorUserId ?? null) : null, payload);
    await resolveRequestOwed(orgId, allianceId, byActor(actorUserId));
    await tellRequestAnswered(row.initiated_by, { allianceId, outcome: 'declined', sentByUserId: row.sent_by_user_id });
    await emitRequest(row);
}

/**
 * The requester withdraws (soft: the row kept, closed_reason `withdrawn`): claim-first, both timelines, the target's
 * owed rows resolved `system:withdrawn` in the target's tenant. v15's cancel_request runs this.
 */
export async function withdrawAllianceRequest(allianceId: string, orgId: string, actorUserId?: number | null, viewer?: IntelReaderSource | null): Promise<void> {
    const row = await readRequestAsParty(allianceId, orgId, 'Alliance not found or access denied.');
    await assertPartnerInSight(row, orgId, viewer);
    if (row.initiated_by !== orgId) {
        throw new SecurityDenial('Only the initiating organization can cancel a pending request', {
            auditEvent: 'authz.ownership.denied', fields: { organizationId: orgId, allianceId },
        });
    }
    if (row.status !== 'Pending') throw new Error('Only pending requests can be canceled');
    const at = new Date();
    const now = at.toISOString();
    const { data: claimed, error } = await supabase.from('org_alliances')
        .update({ status: 'Dissolved', closed_reason: 'withdrawn', closed_at: now, updated_at: now })
        .eq('id', allianceId).eq('status', 'Pending').eq('initiated_by', orgId).or(stillOpenAt(at))
        .select('id');
    handleSupabaseError({ error, message: 'Failed to withdraw the request' });
    if (((claimed ?? []) as unknown[]).length === 0) throw allianceRefusal(orgId, 'RECORD_GONE', { allianceId });

    const payload = { type: row.type, canceledBy: orgId, closedReason: 'withdrawn' };
    await logDiplomaticEvent(row.org_a_id, row.org_b_id, 'alliance_canceled', row.org_a_id === orgId ? (actorUserId ?? null) : null, payload);
    await logDiplomaticEvent(row.org_b_id, row.org_a_id, 'alliance_canceled', row.org_b_id === orgId ? (actorUserId ?? null) : null, payload);
    await resolveRequestOwed(targetOf(row), allianceId, ALLIANCE_WITHDRAWN);
    await emitRequest(row);
}

/**
 * The requester nudges: once in NUDGE_DAYS, claim-first on nudged_at (two officers pressing at once nudge once), the
 * target's signers told by bell. Missing, another pair's or no longer waiting is ONE 404 (RECORD_GONE), a request past its
 * expires_at too (still Pending only until the clock's next tick closes it: the board already reads it expired, and its
 * claim refuses it as well); too soon is NUDGED. Only the org that sent it nudges.
 */
export async function nudgeAllianceRequest(allianceId: string, organizationId: string, now: Date = new Date(), viewer?: IntelReaderSource | null): Promise<void> {
    if (!organizationId) throw new Error('nudgeAllianceRequest: organizationId is required');
    const orgId = requireUuid(organizationId, 'organizationId');
    const { data, error } = await supabase.from('org_alliances').select(REQUEST_COLS)
        .eq('id', allianceId).or(`org_a_id.eq.${orgId},org_b_id.eq.${orgId}`).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to fetch alliance' });
    const row = data as RequestRow | null;
    if (!row) throw allianceRefusal(orgId, 'RECORD_GONE', { allianceId });
    await assertPartnerInSight(row, orgId, viewer);
    if (row.status !== 'Pending' || (row.expires_at && requestExpired(new Date(row.expires_at), now))) {
        throw allianceRefusal(orgId, 'RECORD_GONE', { allianceId });
    }
    if (row.initiated_by !== orgId) {
        throw new SecurityDenial('Only the org that sent a request can nudge it.', { auditEvent: 'authz.ownership.denied', fields: { organizationId: orgId, allianceId } });
    }
    if (!nudgeAllowed(row.nudged_at ? new Date(row.nudged_at) : null, now)) throw allianceRefusal(orgId, 'NUDGED', { allianceId });
    const cutoff = new Date(now.getTime() - NUDGE_DAYS * 86_400_000).toISOString();
    const { data: claimed, error: claimErr } = await supabase.from('org_alliances')
        .update({ nudged_at: now.toISOString() })
        .eq('id', allianceId).eq('status', 'Pending').eq('initiated_by', orgId)
        .or(`nudged_at.is.null,nudged_at.lte."${cutoff}"`)
        .or(stillOpenAt(now))
        .select('id, status');
    handleSupabaseError({ error: claimErr, message: 'Failed to nudge the request' });
    if (((claimed ?? []) as unknown[]).length === 0) {
        // Lost to a second nudge, or the request closed (answered, withdrawn, expired) between the read and the claim.
        const { data: now2, error: reErr } = await supabase.from('org_alliances').select('status, expires_at').eq('id', allianceId).maybeSingle();
        handleSupabaseError({ error: reErr, message: 'Failed to fetch alliance' });
        const still = now2 as { status: string; expires_at: string | null } | null;
        const live = !!still && still.status === 'Pending' && !(still.expires_at && requestExpired(new Date(still.expires_at), now));
        throw allianceRefusal(orgId, live ? 'NUDGED' : 'RECORD_GONE', { allianceId });
    }
    await tellRequestNudged(targetOf(row), { allianceId });
    await emitRequest(row);
}

/** A request the clock's claim-first UPDATE has just closed `expired` (its RETURNING row): what the winner does next. */
export type ExpiredRequest = Pick<OrgAllianceRow, 'id' | 'org_a_id' | 'org_b_id' | 'type' | 'initiated_by' | 'sent_by_user_id'>;

/**
 * Settle one expired request (the clock's winner only): both timelines, the target's owed rows resolved `system:expired`
 * in the target's tenant, the requester's sender and signers told it expired. Never throws for a notice.
 */
export async function settleExpiredRequest(row: ExpiredRequest): Promise<void> {
    const payload = { type: row.type, canceledBy: null, closedReason: 'expired' };
    await logDiplomaticEvent(row.org_a_id, row.org_b_id, 'alliance_canceled', null, payload);
    await logDiplomaticEvent(row.org_b_id, row.org_a_id, 'alliance_canceled', null, payload);
    await resolveRequestOwed(targetOf(row), row.id, ALLIANCE_EXPIRED);
    await tellRequestAnswered(row.initiated_by, { allianceId: row.id, outcome: 'expired', sentByUserId: row.sent_by_user_id });
    await emitRequest(row);
}
