

import {
    HydratedOperation, User, UserRole, LogisticsCategory, LogisticsStatus, OperationTemplatePayload, OperationStatus, OperationType,
    type OperationAlliedOrg, type OperationCostCategory, type OperationInvite, type OperationSeatSummary, type OperationSeriesFacts, type OperationStub,
    type OperationViewerFlags, type OperationsConfig,
} from '../../types.js';
import { supabase, handleSupabaseError, safeFetch, broadcastToOrg, placedClientRoleId } from './common.js';
import { decideOperationSignal } from './opSignal.js';
import { SecurityDenial, RenderableDenial, refusedDenial } from '../errors.js';
import { assertWroteRow, auditId, recordGoneDenial } from './recordGone.js';
import { OP_COST_TO_LEDGER_CATEGORY } from '../ledger.js';
import { sendPushToUsers } from '../push.js';
import type { PushNotice } from '../notificationSpine.js';
import { toHydratedOperation, minifyUser } from './mappers.js';
import { getUserById } from './users.js';
import { createNotification, notify } from './notifications.js';
import { stripHtml } from '../textSanitize.js';
import { sanitizeCommsPlan } from '../operation-template-validate.js';
import { SERIES_WORDS } from '../opSeries.js';
import { cache, TTL } from '../cache.js';
import { normaliseDiscordSnowflake } from '../discordConfigKeys.js';
import { log as baseLog } from '../log.js';
import { viewerCanSeeOperation } from '../opVisibility.js';
import { grantsSatisfying } from '../permissionHolders.js';
import { moveOperationBookings, releaseOperationBookings } from './fleetBookings.js';
import { selfLeaveBlock, type SelfLeaveBlock } from '../memberRecordConfig.js';
import {
    ADDITIONAL_PLACES_MAX, DEBRIEF_LOCK_DAYS, DEPUTY_TRANSITIONS, NUDGE_COOLDOWN_MS, OPERATION_LIVE_STATUSES, OPERATION_PHASE_WORDS, OPERATION_TEXT_LIMITS, OPERATION_TRANSITIONS, ORDER_FIELDS,
    ROOM_FOR_MAX, SETTINGS_FIELDS, debriefLock, debriefLockDaysOf, debriefLocksAtFrom, operationsConfigOf, isOrderSection, noTransitionWords, operationLink, transitionBetween,
    type OperationLinkTab, type OperationTransition,
} from '../operations/phase.js';
import { checklistGaps, notReadyWords, operationChecklist, type OperationChecklistPurpose } from '../operations/checklist.js';
import { windowOfLegs, type OperationLegReach, type OperationsWindow } from '../operations/listWindow.js';
import { isOperationStub, operationVerdict, operationViewerFlags, projectInviteForViewer, projectOperationForViewer, type OperationReader } from '../operations/projection.js';
import { INTENT_WORDS, isOperationIntent, roleRequestOf, type OperationIntent } from '../operations/intent.js';
import { isSettablePayoutMode, payoutModeRefusedWords } from '../operations/payoutModes.js';
import { moduleOn } from '../modules.js';
import { shareHundredths, sharesMakeAll } from '../operations/customShares.js';
import { listRunDeputies, runGrantedOperationIds, RUN_GRANT_LIVE_STATUSES, RUN_SCOPE_NAME } from './opGrants.js';
import { hullsForSlots, snapshotSeats, leaveSeat, readOpenAsks, dropAsks, resolveAsks, assertNoOpenAsksOn, assertSeatCertificatesInOrg, seatCertificatesInOrg, seatCertificateDenial, SEAT_ASK_SOURCE, type OpenAsk } from './opSeats.js';
import { seatCertificateIdOf, seatCertificateIdsOf } from '../operations/seatCertificate.js';
import { clearIntent, readMyIntents, readStoredIntents, storeIntent, summariseIntents } from './opIntents.js';
import { closeNominationsOnLeave } from './opAwards.js';
import { usersHoldingPermission } from './permissionHolders.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { closeSeatLog, debriefParagraphFor, getOperationDebrief, onCloseWrites, onReopenWrites, readSeatLog } from './opDebrief.js';
import {
    assertOrderTextBounds, cleanOperationText, clearOperationLinks, mayHoldLinks, normalizeRoe, orderTextsOfPlan, planOperationOrder, projectOperationTexts, writeOperationOrderLinks, takeOrderTexts, writeOperationOrder,
    type OpOrderTextField,
} from './opTextLinks.js';
import type { WikiViewerCtx } from './wikiGate.js';
import { closeNetRoom } from './commsVoice.js';
import { copyOperationCommsRecord, forgetOperationDiscordLines, readOperationCommsRecord } from './commsLog.js';
import { signalRoomCheck } from './commsCutSignal.js';
import { dropRosterWhoNoLongerSee, MEMBER_JUDGE_SELECT, readOperationVerdictSource, rosterDropWords, strictOperationReader } from './opRosterDrop.js';
import { grantingPolicyMemo } from './officeGrants.js';
import { liveHub } from '../live/hub.js';
import { roomForOperation } from '../commsNets.js';
import { partnersWithTermBoth } from './alliances/terms.js';
import type { IntelReaderSource } from '../intelReader.js';
import { guestsOn, inviteToOperation, takeBack } from '../link/host.js';
import { opChanged } from '../link/opChanged.js';
import { assertGuestNotClient, operationReaderKeeps, projectOperationForReader, readGuestsOf } from './opGuests.js';
import { readDoor, type ReadDoor } from './readPace.js';
import { startRead } from '../startRead.js';
import { ADD_MEMBER_NEUTRAL, isPersonId } from '../operations/guestProjection.js';
import {
    HULL_ALLOWANCE_PERCENT_MAX, ROLE_TENTHS_MAX, ROLE_TENTHS_MIN, SEAT_ROLE_LABEL_MAX, SEAT_ROLE_TOO_LONG_WORDS, SEAT_ROLES_MAX, closedHullsOf, roleKeyOf, seatRoleText, seatRoleToStore, seatRoleTooLong,
    type SeatRoleWeight,
} from '../operations/splitBasis.js';
import { readSplitBasis, splitHistoryAfterSave, splitHistoryOverCap, splitSettingsOf, type SplitSettings } from './splitBasis.js';
import { readKeyset, ascending, idKey } from './keysetRead.js';
import { readExactly, chunksOf, IN_LIST_CHUNK } from './exactReads.js';
import { pinGuesses, pinGuessKey, pinLockedWords } from '../opPinGuesses.js';
import { minutesOf } from '../guessBound.js';

const log = baseLog.child({ module: 'db.ops' });

const opAccessKey = (operationId: string, organizationId: string) =>
    `verifyOpAccess:${operationId}::${organizationId}`;

/**
 * `operation_update` naming nobody (`{}`), with no read: an operation deleted (its row and ally links gone, so nothing could
 * open it), or an org that is no longer its ally. Every list re-reads; an open page hears it as its own (heardByOperation).
 */
function broadcastOperationGone(organizationIds: ReadonlyArray<string | undefined>): Promise<void> {
    return Promise.all([...new Set(organizationIds.filter((o): o is string => !!o))].map((o) => broadcastToOrg(o, 'operation_update', {}))).then(() => undefined);
}

/**
 * A member's name for an operation's log line, read lean: the full member read (USER_SELECT_QUERY, 3 to 10 KB a row) was made
 * only for this. Started beside the write it labels and awaited at the line, so it never adds a round trip; never rejects
 * ('Unknown' when it cannot be read, as the full read's null was). The actor is the dispatcher's own member (a server-forced
 * id), read by id as getUserById(actorId) read it.
 */
export function actorNameOf(userId: number | undefined, fallback = 'Unknown'): Promise<string> {
    if (typeof userId !== 'number' || !Number.isSafeInteger(userId)) return Promise.resolve(fallback);
    return Promise.resolve(supabase.from('users').select('name').eq('id', userId).maybeSingle())
        .then(({ data, error }) => (error ? null : (data as { name?: string | null } | null)?.name) || fallback)
        .catch(() => fallback);
}

/** Members' names and orgs for a log line that names two (an add), read lean in ONE statement. Never rejects (empty map). */
async function memberLabelsOf(userIds: readonly number[]): Promise<Map<number, { name: string | null; organizationId: string | null }>> {
    const ids = [...new Set(userIds.filter((id) => Number.isSafeInteger(id)))];
    const out = new Map<number, { name: string | null; organizationId: string | null }>();
    if (ids.length === 0) return out;
    try {
        const { data, error } = await supabase.from('users').select('id, name, organization_id').in('id', ids).limit(ids.length);
        if (error) return out;
        for (const r of (data ?? []) as Array<{ id: number; name?: string | null; organization_id?: string | null }>) {
            out.set(r.id, { name: r.name ?? null, organizationId: r.organization_id ?? null });
        }
    } catch {
        // A label read that failed names nobody: the line says Unknown, or names no member.
    }
    return out;
}

/** RESTRICTED := clearance_level > 0 OR the op carries any limiting marker — the
 * SAME dimensions viewerCanSeeOperation gates the in-app read on. Used by the
 * alert-push egress gate (below) and the operation-reminder cron
 * (api/cron_reminders.ts) to decide whether op content (alert body / op name)
 * may ride the unfiltered web-push fan-out. Two minimal probes (clearance_level
 * scalar + head-only marker count, no row data). FAIL-CLOSED: supabase-js
 * resolves { data:null, error } instead of throwing, so BOTH probes capture and
 * honor `error` — any probe fault returns restricted=true. This matters because
 * the clearance probe erroring would otherwise collapse a high-clearance op to
 * level 0, and the marker probe erroring would collapse a markered op to 0
 * markers; either would falsely UNrestrict the op and leak its content. */
export async function operationIsRestricted(operationId: string): Promise<boolean> {
    return (await readOperationRestriction(operationId)) ?? true;
}

/** operationIsRestricted's two probes, telling a probe that failed (null) from an answer: for a caller whose fail-closed act differs
 * by what the edit could have changed (the Discord event mirror). Every other caller takes operationIsRestricted. */
export async function readOperationRestriction(operationId: string): Promise<boolean | null> {
    // FAIL-CLOSED on a transient DB fault (per the contract above). supabase-js
    // does NOT throw — it resolves { data: null, error } / { count: null, error } —
    // so an unread `error` would let a clearance probe collapse to 0 and a marker
    // count collapse to null → "unrestricted", leaking the raw alert body / op name
    // into the unfiltered push fan-out exactly when the DB blips. Treat ANY probe
    // error as restricted. (The 42P01/PGRST205 missing-marker-table window is
    // already handled by the clearance-0 short-circuit below, so we don't carve it
    // out — a markered op on a migrated DB is what must never leak.)
    const { data: op, error: opErr } = await supabase
        .from('operations')
        .select('clearance_level')
        .eq('id', operationId)
        .maybeSingle();
    if (opErr) return null;
    if ((op?.clearance_level || 0) > 0) return true;
    const { count: markerCount, error: markerErr } = await supabase
        .from('operation_limiting_markers')
        .select('operation_id', { count: 'exact', head: true })
        .eq('operation_id', operationId);
    if (markerErr) return null;
    return (markerCount || 0) > 0;
}

/**
 * The Discord name rule: a classified operation (readOperationRestriction) OR a PIN one (is_special) is named on every Discord surface,
 * its announcement, its voice channel and its scheduled event, by its short code (opChannelName's op-xxxxxx), with no name and no
 * brief. Guild members include Clients and members off a PIN operation's roster, and Discord filters nothing per reader. Null when a
 * probe failed (the caller decides how it fails closed).
 */
export async function readOperationCoded(operationId: string, organizationId: string): Promise<boolean | null> {
    if (!organizationId) throw new Error('readOperationCoded: organizationId is required');
    const { data: op, error } = await supabase.from('operations').select('is_special').eq('id', operationId).eq('organization_id', organizationId).maybeSingle();
    if (error || !op) return null;
    if (op?.is_special === true) return true;
    return readOperationRestriction(operationId);
}

/**
 * Whether the operation is PIN (is_special), in the host org. A PIN operation's net is its roster's, and a Discord voice channel is
 * open to the guild, so it has no Discord channel and nothing in Discord points at one. Null when the read failed or found nothing:
 * the caller fails closed for what it points at, never for what it deletes.
 */
export async function readOperationPin(operationId: string, organizationId: string): Promise<boolean | null> {
    if (!organizationId) throw new Error('readOperationPin: organizationId is required');
    const { data: op, error } = await supabase.from('operations').select('is_special').eq('id', operationId).eq('organization_id', organizationId).maybeSingle();
    if (error || !op) return null;
    return op.is_special === true;
}

/** readOperationCoded, failing closed: a probe that failed names the operation by its code. */
export async function operationIsCoded(operationId: string, organizationId: string): Promise<boolean> {
    return (await readOperationCoded(operationId, organizationId)) ?? true;
}

/** Most user ids one op-recipient read puts in its `.in('id', …)` list. */
const OP_RECIPIENT_CHUNK = 100;

/** The permission operation:get_alert is gated on (fullPermissionMap). A role holds it the
 * way the gate decides — grantsSatisfying, the implication ladder. */
const OP_READ_PERMISSION = 'operations:view';

/**
 * The push audience of a notice about ONE operation, grouped by the org each recipient's
 * notice is filed under: participants who could read the operation back. operation:get_alert
 * gates on operations:view and on verifyOperationAccess (the host or an ACCEPTED ally), and a
 * participant row proves neither. Removing an ally deletes only its operation_allied_orgs row,
 * so its members keep their participant rows; a member who deleted their account keeps theirs;
 * a member demoted to Client (or to any role without operations:view) keeps theirs too. So only
 * users who are not deleted, whose org is in `allowedOrgIds`, who are not on their org's system
 * Client role (by its id, as the read refuses every Client: an org whose Client role cannot be
 * placed has none of its members told) and who hold operations:view (their role, or a live
 * office grant in their resolved set, as the read's gate judges) are returned, and an id the read
 * does not return is DROPPED (never filed under the host). FAIL-CLOSED: a read error returns
 * null, logged, and the caller sends NOTHING (not the chunks already read).
 *
 * And only members who can still SEE the operation now, judged by the operation's own read
 * (operationVerdict with the flags operationViewerFlags makes: its clearance and markers with the
 * host-org manage bypass and the owner, a draft and a PIN operation as their roster place and
 * live run grant open them), each member resolved strict as they would read it themselves
 * (lib/db/opRosterDrop.ts, the same judge as the roster drop). A member the operation now hides
 * from is left out, and so is one who could not be judged; the roster is not touched (it is
 * re-judged at the next save of who can see it).
 */
async function readOpRecipientsByOrg(operationId: string, hostOrgId: string, userIds: number[], allowedOrgIds: Set<string>): Promise<Map<string, number[]> | null> {
    const byOrg = new Map<string, number[]>();
    const ids = [...new Set(userIds)];
    const orgs = [...allowedOrgIds];
    if (ids.length === 0 || orgs.length === 0) return byOrg;
    const read = await readOperationVerdictSource(hostOrgId, operationId);
    if (!read.source) {
        log.error('operation notice: the operation could not be read; no notice sent', { operationId, code: read.code });
        return null;
    }
    const source = read.source;
    const members: Array<{ id: number; orgId: string; roleId: number; raw: Record<string, unknown> }> = [];
    const onRoster = new Set<number>();
    for (let i = 0; i < ids.length; i += OP_RECIPIENT_CHUNK) {
        const chunk = ids.slice(i, i + OP_RECIPIENT_CHUNK);
        const { data, error } = await supabase
            .from('users')
            .select(MEMBER_JUDGE_SELECT)
            .in('id', chunk)
            .in('organization_id', orgs)
            .is('deleted_at', null)
            .order('id', { ascending: true })
            .limit(OP_RECIPIENT_CHUNK);
        if (error) {
            log.error('operation push recipient read failed; no push sent', { operationId, code: error.code });
            return null;
        }
        for (const m of (data || []) as unknown as Array<Record<string, unknown> & { id: number; organization_id: string | null; role_id: number | null }>) {
            // No role, no permissions: nothing to read the operation back with.
            if (!m.organization_id || m.role_id == null) continue;
            members.push({ id: m.id, orgId: m.organization_id, roleId: m.role_id, raw: m });
        }
        const { data: seats, error: seatErr } = await supabase
            .from('operation_participants')
            .select('user_id')
            .eq('operation_id', operationId)
            .in('user_id', chunk)
            .order('user_id', { ascending: true })
            .limit(OP_RECIPIENT_CHUNK);
        if (seatErr) {
            log.error('operation notice: the roster could not be read; no notice sent', { operationId, code: seatErr.code });
            return null;
        }
        for (const s of (seats || []) as Array<{ user_id: number }>) onRoster.add(s.user_id);
    }
    if (members.length === 0) return byOrg;
    const readers = await rolesHoldingOpRead(operationId, [...new Set(members.map((m) => m.roleId))]);
    if (!readers) return null;
    // Each org's system Client role, by id: a Client is never told, whatever their role holds (null: none of that org's members).
    const clientRoles = new Map<string, number | null>();
    for (const org of new Set(members.map((m) => m.orgId))) clientRoles.set(org, await placedClientRoleId(org));
    let deputies = new Set<number>();
    if (RUN_GRANT_LIVE_STATUSES.includes(String(source.status))) {
        try {
            deputies = new Set((await listRunDeputies(hostOrgId, operationId)).map((d) => d.userId));
        } catch (err) {
            log.error('operation notice: the deputies could not be read; no notice sent', { operationId, kind: err instanceof Error ? err.name : typeof err });
            return null;
        }
    }
    const memo = grantingPolicyMemo();
    for (const m of members) {
        const clientRoleId = clientRoles.get(m.orgId) ?? null;
        if (clientRoleId === null || m.roleId === clientRoleId) continue;
        let reader: OperationReader;
        try {
            reader = await strictOperationReader(m.raw, memo);
        } catch (err) {
            log.warn('operation notice: a member could not be judged; left out', { operationId, userId: m.id, kind: err instanceof Error ? err.name : typeof err });
            continue;
        }
        // Their role, or the office half: a live office grant in their resolved set opens the read as the gate judges it.
        if (!readers.has(m.roleId) && !permissionSatisfied(reader.permissions, OP_READ_PERMISSION)) continue;
        const flags = operationViewerFlags(source, reader, { onRoster: onRoster.has(m.id), liveRunGrant: deputies.has(m.id) });
        if (operationVerdict(source, reader, flags) === 'hidden') continue;
        const list = byOrg.get(m.orgId) ?? [];
        list.push(m.id);
        byOrg.set(m.orgId, list);
    }
    return byOrg;
}

/**
 * Which of `roleIds` hold operations:view. The ids come from the org-scoped users read above,
 * and a role belongs to exactly one org, so no org filter is needed here. Null on any read
 * error: the caller then sends nothing.
 */
async function rolesHoldingOpRead(operationId: string, roleIds: number[]): Promise<Set<number> | null> {
    const names = grantsSatisfying(OP_READ_PERMISSION);
    const { data: perms, error: permErr } = await supabase
        .from('permissions')
        .select('id')
        .in('name', names)
        .order('id', { ascending: true })
        .limit(names.length);
    if (permErr) {
        log.error('operation push permission read failed; no push sent', { operationId, code: permErr.code });
        return null;
    }
    const permIds = (perms || []).map((p) => p.id);
    const holding = new Set<number>();
    if (permIds.length === 0) return holding;
    for (let i = 0; i < roleIds.length; i += OP_RECIPIENT_CHUNK) {
        const chunk = roleIds.slice(i, i + OP_RECIPIENT_CHUNK);
        const { data, error } = await supabase
            .from('role_permissions')
            .select('role_id')
            .in('permission_id', permIds)
            .in('role_id', chunk)
            .order('role_id', { ascending: true })
            .limit(chunk.length * permIds.length);
        if (error) {
            log.error('operation push role grant read failed; no push sent', { operationId, code: error.code });
            return null;
        }
        for (const r of data || []) holding.add(r.role_id);
    }
    return holding;
}

/** broadcastOperationAlert's push audience; a failed read is nobody. */
async function alertRecipientsByOrg(operationId: string, hostOrgId: string, userIds: number[], allowedOrgIds: Set<string>): Promise<Map<string, number[]>> {
    return (await readOpRecipientsByOrg(operationId, hostOrgId, userIds, allowedOrgIds)) ?? new Map<string, number[]>();
}

/**
 * The same audience for the operation-reminder cron (api/cron_reminders.ts). `hostOrgId` is
 * the op row's organization_id (the cron's scan embeds the operation row); the allowed orgs are
 * that host plus its ACCEPTED allies (operationAllowedOrgIds). null means no host, or a read
 * failed (logged): send nothing for this op.
 */
export async function opRecipientsByOrg(operationId: string, hostOrgId: string, userIds: number[]): Promise<Map<string, number[]> | null> {
    if (!hostOrgId) {
        log.error('operation notice: the operation has no host org; nothing sent', { operationId });
        return null;
    }
    return readOpRecipientsByOrg(operationId, hostOrgId, userIds, await operationAllowedOrgIds(operationId, hostOrgId));
}

/** Persist + broadcast an operation alert to the host org + its ACCEPTED allied orgs,
 * with push notifications. Phase 5a-1: the realtime payload is id-only ({alertId,
 * operationId} on each org's db-changes channel) — the old auth-alerts path
 * shipped the full message body to every subscriber on a public channel.
 * Clients fetch the content back via operation:get_alert (operations:view +
 * verifyOperationAccess), so the receive gate is now server-side. */
export async function broadcastOperationAlert(operationId: string, message: string, callerOrgId?: string, senderName?: string) {
    // AUDIENCE = the READ audience of operation:get_alert (verifyOperationAccess):
    // the op's HOST org plus its ACCEPTED allies. Both come from the op, never from
    // the caller: an ally may send an alert, and the caller's org is then not the
    // host (the host used to get no broadcast at all). Nothing is recorded or sent
    // for an op that cannot be read back.
    const { data: opRow, error: opErr } = await supabase
        .from('operations')
        .select('organization_id')
        .eq('id', operationId)
        .maybeSingle();
    const hostOrgId = (opRow?.organization_id as string | undefined) ?? null;
    if (opErr || !hostOrgId) {
        log.error('operation alert: operation not found; nothing sent', { operationId, callerOrgId, code: opErr?.code });
        return;
    }
    const allowedOrgIds = await operationAllowedOrgIds(operationId, hostOrgId);

    // EGRESS GATE: the realtime broadcast above is id-only and re-gated on
    // fetch-back by operation:get_alert (viewerCanSeeOperation). But the web-PUSH
    // below fans the RAW alert body out to EVERY active operation_participant with
    // NO clearance/marker filter — so for a RESTRICTED op the body would reach
    // uncleared participants, defeating the gate. When restricted, push a GENERIC
    // title/body carrying NO raw message; recipients open the dashboard and fetch
    // the alert via the gated operation:get_alert. Unrestricted ops keep the real
    // body. Mirrors intel:create_bulletin.
    //
    // NOTE (out of scope, follow-up): gating operation:join by viewerCanSeeOperation
    // so uncleared members can't even become participants of a marked op is the
    // deeper root-cause hardening; the generic-when-restricted push closes the
    // egress leak here regardless of any participant's clearance.
    const restricted = await operationIsRestricted(operationId);
    void opChanged(operationId, 'alert');
    // Persist first so the id-only broadcast has something to fetch back.
    // Degrade gracefully if the insert fails: skip the realtime broadcast but
    // still send the push — never 500 the whole alert.
    let alertId: string | null = null;
    const { data: alertRow, error: alertError } = await supabase
        .from('operation_alerts')
        .insert({ operation_id: operationId, message, sender_name: senderName || 'Command' })
        .select('id')
        .single();
    if (alertError) {
        log.warn('operation alert record failed; skipping realtime broadcast', { operationId, code: alertError.code });
    } else {
        alertId = (alertRow?.id as string) || null;
    }

    // Broadcast to the host + ACCEPTED allies only: a pending invitee cannot read the alert back, so it gets no signal
    // either. The alert's id alone, never the operation's: the read-back answers a hidden operation's alert as a missing
    // one.
    const broadcastPromises = alertId
        ? [...allowedOrgIds].map(orgId => broadcastToOrg(orgId, 'operation_alert', { alertId }))
        : [];

    // Get all participant user IDs for push notifications. Leaving an op deletes the
    // participant row: there is no time_left column to filter on (filtering on one
    // made PostgREST refuse the read, and the push reached nobody). But a row is not
    // proof the member may still read the alert, so alertRecipientsByOrg narrows it.
    const { data: participants, error: participantsError } = await supabase
        .from('operation_participants')
        .select('user_id, rsvp_status')
        .eq('operation_id', operationId);
    if (participantsError) {
        log.error('operation alert participant read failed; no push sent', { operationId, code: participantsError.code });
    }

    // A member who declined is not on the operation's call list.
    const participantIds = ((participants || []) as Array<{ user_id: number; rsvp_status: string | null }>)
        .filter((p) => p.rsvp_status !== 'Declined')
        .map((p) => p.user_id);

    // Send push notification to all participants. RESTRICTED → generic body with NO
    // raw message text (the unfiltered push fan-out has no per-recipient clearance);
    // UNrestricted → the real message body, as before. The id-only realtime payload
    // above is unchanged either way — only this push body is gated.
    //
    // The wrapper now files a row per recipient, and a row belongs to ONE org — the
    // recipient's own, because their client only reads and subscribes under it (the
    // same call addOperationParticipant makes). A JOINT op's participants span the
    // host and its allies, so the fan-out is grouped by each participant's org and
    // sent once per org (alertRecipientsByOrg: live members of an allowed org only).
    // Subject: the alert row, or the op when the alert insert was skipped (migration
    // lag). ops_duty, fyi.
    const notice: PushNotice = { category: 'ops_duty', source: 'operation', sourceId: alertId ?? operationId, link: 'operations' };
    const alertPayload = {
        title: restricted ? 'Operation alert' : 'Operations Alert',
        body: restricted ? 'An alert was posted. Open the dashboard to view.' : message,
        tag: 'high-priority',
        data: { type: 'operation_alert', operationId, url: `/operations` },
        requireInteraction: true,
        renotify: true,
        notice,
    };
    const byOrg = await alertRecipientsByOrg(operationId, hostOrgId, participantIds, allowedOrgIds);
    const pushPromises = [...byOrg.entries()].map(([orgId, ids]) =>
        sendPushToUsers(ids, alertPayload, orgId)
            .catch((err: unknown) => log.warn('operation alert notification failed', { operationId, organizationId: orgId, err })));

    await Promise.all([...broadcastPromises, ...pushPromises]);
}

/** Fetch-back for the id-only operation_alert broadcast. Org gate mirrors
 * operation:board_admit: the caller's org must own the operation or be
 * an accepted ally (verifyOperationAccess throws otherwise — read-parity with
 * the emit audience, which is host + allied org channels). Returns null when
 * the alert row is gone (op deleted → cascade) so callers show nothing. */
export async function getOperationAlertById(alertId: string, organizationId?: string): Promise<{ message: string; senderName: string | null; operationId: string; timestamp: string } | null> {
    if (!organizationId) throw new Error('getOperationAlertById: organizationId is required');
    const { data, error } = await supabase
        .from('operation_alerts')
        .select('id, operation_id, message, sender_name, created_at')
        .eq('id', alertId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to fetch operation alert' });
    if (!data) return null;
    try {
        await verifyOperationAccess(data.operation_id, organizationId);
    } catch {
        // Uniform null for denied AND missing — no error-shape oracle letting a
        // foreign-org caller distinguish "alert exists elsewhere" from
        // "alert doesn't exist". Callers show nothing either way.
        return null;
    }
    return { message: data.message, senderName: data.sender_name, operationId: data.operation_id, timestamp: data.created_at };
}

/** An operation id as Postgres reads one. Anything else names no operation. */
const OPERATION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function verifyOperationAccessUncached(operationId: string, organizationId: string): Promise<{ isJoint: boolean; hostOrgId: string }> {
    const { data: op, error: opError } = await supabase
        .from('operations')
        .select('organization_id, is_joint')
        .eq('id', operationId)
        .single();
    // A read that failed is "could not tell", never "not found": the board's re-judging holds on it (a 500), where a
    // not-found ends the viewer's stream. PGRST116 is .single()'s no row. The fault leaves as fixed words (the detail to the
    // log only), never the upstream body.
    if (opError && opError.code !== 'PGRST116') handleSupabaseError({ error: opError, message: 'Failed to read the operation' });

    if (!op) {
        // NOT a cross-org event, and labelling it as one puts a false tenant-boundary
        // signal in the trail. The read above carries NO org predicate, so `!op` means
        // no operation with that id exists anywhere on the platform — a deleted op, a
        // stale client, an uncastable id. The genuine cross-org arm is the allied-org
        // check below, and it was tagged identically, so the two were indistinguishable
        // in the log store while only one is a tenant event. It matters more than it
        // looks: lib/db/platform.ts dedups persisted events on
        // (event, actorUserId, actorIp) for 60s, so a benign 404 could claim the key a
        // real probe would have used.
        throw new SecurityDenial('Operation not found or access denied.', {
            auditEvent: 'authz.not_found.denied',
            fields: { organizationId, operationId },
        });
    }

    // Direct org access — operation belongs to user's org
    if (op.organization_id === organizationId) {
        return { isJoint: op.is_joint, hostOrgId: op.organization_id };
    }

    // Allied org access — user's org is an accepted ally
    const { count, error: allyError } = await supabase
        .from('operation_allied_orgs')
        .select('id', { count: 'exact', head: true })
        .eq('operation_id', operationId)
        .eq('organization_id', organizationId)
        .eq('accepted', true);
    handleSupabaseError({ error: allyError, message: 'Failed to read the operation\'s allies' });

    if (!count || count === 0) {
        // A joint operation the caller's org was never invited to (or has not
        // accepted) — the cross-ORG arm of this guard, not the cross-tenant one.
        throw new SecurityDenial('Operation not found or access denied.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, operationId, hostOrgId: op.organization_id },
        });
    }

    return { isJoint: true, hostOrgId: op.organization_id };
}

/**
 * Verify that the caller's org has access to the operation (direct owner or accepted ally).
 *
 * Hot path: every board element add/update/delete calls this once. The result is
 * cached for TTL.OP_ACCESS to collapse 30–80 verifies/sec during an active joint
 * tactical session down to one per (operationId, organizationId) per TTL window.
 *
 * Negatives are NOT cached — a throw bubbles through so a newly-accepted ally's
 * first edit succeeds without waiting out the TTL. Stale-positive risk on ally
 * removal is closed by active invalidation in `removeAllyFromOperation` /
 * `deleteOperation`.
 */
export async function verifyOperationAccess(operationId: string, organizationId?: string): Promise<{ isJoint: boolean; hostOrgId: string }> {
    // Tenant-safety: every caller must supply the session org.
    if (!organizationId) throw new Error('verifyOperationAccess: organizationId is required');
    // A malformed id is refused as a missing operation is (the same words, the same one record, less the raw text it sent),
    // before the read: Postgres would answer it 22P02, which reads as a fault.
    if (typeof operationId !== 'string' || !OPERATION_ID_RE.test(operationId)) {
        throw new SecurityDenial('Operation not found or access denied.', {
            auditEvent: 'authz.not_found.denied',
            fields: { organizationId },
        });
    }

    const key = opAccessKey(operationId, organizationId);
    const hit = cache.get<{ isJoint: boolean; hostOrgId: string }>(key);
    if (hit) return hit;

    // The key's generation is taken before the read and the verdict stored only while it is still current: a verdict read across
    // removeAllyFromOperation's invalidate answers its own caller but is never held, so the removed ally's next request reads
    // again. A refusal throws and is never held. The invalidate is in this process only: another replica keeps its verdict for
    // the TTL.
    const generation = cache.generation(key);
    const result = await verifyOperationAccessUncached(operationId, organizationId);
    cache.setIfCurrent(key, result, TTL.OP_ACCESS, generation);
    return result;
}

/**
 * THE funnel every operation writer signals through, AFTER its write: one wave decides every org it reaches (lib/db/opSignal.ts
 * decideOperationSignal: the row in its host org with its ally links, beside its markers' head-only count), then the host and
 * each ally link (accepted or pending) hear `operation_update`, naming the operation only where the one rule opens it (the host
 * or an ACCEPTED ally of an open operation), `{}` everywhere else. Every writer knows its host org and hands it in; one that
 * does not (an EAM line) reads by the id.
 */
export async function broadcastOpChange(operationId: string, hostOrgId?: string) {
    void opChanged(operationId, 'change');
    const verdict = await decideOperationSignal(operationId, hostOrgId);
    if (verdict.decided) {
        await Promise.all(verdict.orgs.map((orgId) => broadcastToOrg(orgId, 'operation_update', { operationId }, { operationVerdict: verdict })));
        return;
    }
    // The row could not be read: never "nobody to tell". Today's per-org path: the ally links read on their own (capped), and
    // the host and each link told, each signal shaped by its own read at the publish (opSignal.ts operationOpenForSignal).
    const orgs = new Set<string>(verdict.orgs);
    const { data: links, error } = await supabase.from('operation_allied_orgs')
        .select('organization_id')
        .eq('operation_id', operationId)
        .order('id', { ascending: true })
        .limit(JOINT_LINK_CAP);
    if (error) log.warn('operation signal: the ally links could not be read; the host alone is told', { operationId, code: error.code });
    for (const l of (links ?? []) as Array<{ organization_id?: string | null }>) if (l?.organization_id) orgs.add(l.organization_id);
    await Promise.all([...orgs].map((orgId) => broadcastToOrg(orgId, 'operation_update', { operationId })));
}

// `location:locations(*)` MUST disambiguate the FK; silently empties the entire ops
// list. The bang-prefixed FK constraint name forces the direct relationship. Explicit
// column lists (no wildcard). Operation rows are org-internal planning data; the
// mappers read ~every column so these are all-cols, with the marker / location embeds
// trimmed to their consumed columns.
const OP_COLS = 'id, organization_id, name, type, description, status, active_start_time, active_end_time, closed_spans, is_special, join_code, tracks_uec, total_uec, unit_id, location_id, max_participants, clearance_level, is_training, owner_id, created_at, updated_at, scheduled_start, scheduled_end, is_joint, situation, comms_plan, live_status, debrief_locks_at, aar_submitted_at, aar_submitted_by, aar_ai_generated_at, location_text, additional_location_texts, total_costs, payout_mode, settle_ready_at, settled_at, settled_by, discord_announcement_channel_id, discord_announcement_message_id, discord_start_notice, series_seq, series_detached_at';
/**
 * The order's and the debrief's long texts that only the operation's own page draws: the rules of engagement, the commander's
 * notes, the debrief's summary and its lessons. They left OP_COLS, so the list, the by-id row, the verdicts, Past and Search
 * carry none of them; the detail (getFullOperationDetails) alone reads them, and the page draws them only from it
 * (mergeOperationDetail; the tab bodies wait for the detail). `closed_spans` stays on the row: the list's hours read it.
 */
const OP_DETAIL_TEXT_COLS = 'roe, commander_notes, aar_summary, aar_lessons_learned';
/**
 * The roster as every operation read reads it (OPS_SELECT_BASE: the board, the page's row, the realtime by-id row, the verdicts,
 * Past and Search; and the detail, getFullOperationDetails). Nothing reads either (HydratedOperation's participants carry
 * neither, so a reader fails to compile). The pay columns and `live_status` stay: the roster, the debrief, the ledger and RUN
 * read them off the row, and their absence would draw "not paid". The member's rank stays too: an ally's or a leaver's chip on
 * the debrief draws it from the row (LedgerPayout, WhoFlew).
 */
const OP_LIST_PARTICIPANT_COLS = 'operation_id, user_id, role_requested, ship_utilized, attendance_status, is_ready, joined_at, ship_id, rsvp_status, user_ship_id, live_status, payout_share_percent, payout_paid_at, payout_paid_by';
const OP_LOG_COLS = 'id, operation_id, entry_type, log_entry, author_id, uec_amount, created_at, cost_category, cost_description, section';
/** An AAR entry with its assignee and done stamp. */
const OP_AAR_COLS = 'id, operation_id, author_id, category, content, upvotes, created_at, assignee_id, done_by, done_at';
/**
 * An operation's unit as every read embeds it: its id and name, all that is read of it (the plan's commander line, the unit
 * page's coming-up filter, a task's or a node's unit label; the guests' mirror drops the unit). HydratedOperation's `unit` and
 * the tasks' and nodes' `assignedUnit` are typed to those two, so a reader of anything more fails to compile.
 */
const OP_LIST_UNIT_COLS = 'id, name';
const OP_LOCATION_COLS = 'id, organization_id, name, type, parent_id';
const OP_MARKER_COLS = 'id, name, code, description, sync_restricted';
/** An instance's series, as the projection then rebuilds it per viewer. Never its payload. */
const OP_SERIES_COLS = 'id, every_weeks, weekday, local_time, time_zone, occurrences, made, rev, next_make_at, stopped_at';
// Always-present base cols the createOperation return reads (excludes the
// migration-gated location_text/additional_location_texts/discord_announcement_*
// so the insert's pre-migration retry path still returns a row).
const OP_INSERT_COLS = 'id, organization_id, name, owner_id, status, type, description, tracks_uec, total_uec, total_costs, payout_mode, created_at, updated_at, active_start_time, active_end_time, is_special, join_code, clearance_level, is_training, max_participants, unit_id, is_joint, situation, roe, commander_notes, comms_plan, live_status';

/**
 * Everything an operation row carries EXCEPT its log. This is what the board list
 * fetches — see OPS_LIST_SELECT below.
 */
const OPS_SELECT_BASE = `
    ${OP_COLS},
    owner:users!operations_owner_id_fkey(id, name, avatar_url),
    participants:operation_participants(${OP_LIST_PARTICIPANT_COLS}, user:users!operation_participants_user_id_fkey(id, name, avatar_url, role_id, organization_id, rank:ranks(name, icon_url))),
    limiting_markers:operation_limiting_markers(marker:security_limiting_markers(${OP_MARKER_COLS})),
    unit:units(${OP_LIST_UNIT_COLS}),
    location:locations!operations_location_id_fkey(${OP_LOCATION_COLS}),
    allied_orgs:operation_federated_orgs(id, operation_id, peer_id, accepted, invited_at, accepted_at, partner:alliance_peers(label)),
    series:operation_series!operations_series_fkey(${OP_SERIES_COLS})`;

/** Cap for the log embed on the DETAIL paths, which do render it. */
const OP_LOG_EMBED_LIMIT = 500;
/** Cap for each per-operation child collection in getFullOperationDetails. */
export const OP_CHILD_LIMIT = 1000;
/** Cap for the allied-org link prefetch that seeds the joint-ops `in.(…)` filter. */
const JOINT_LINK_CAP = 200;

/**
 * LIST select — the base, with NO log embed. The by-id row (getOperationById, the realtime `operation_detail` read) and the
 * verdicts (operationBoardVerdict: the board's admission, an alert's read-back) read it too (OPERATION_BY_ID_SELECT).
 *
 * The log is an append-only child table carrying a joined users row per entry, and the
 * list returns 100 operations, so the board was transferring, parsing and mapping every
 * log line of every operation in the org on each `operations` subset load AND on every
 * realtime operation_update refetch. Nothing in the list renders it: `operation.log` is
 * read only by the operation's own screens — PLAN's logged orders, RUN's ops log, the member HUD and the
 * late-join catch-up, the debrief's picks and the ledger's lines (components/views/operations/{plan,run,debrief}) —
 * which read the detail (getFullOperationDetails, operation:get_details), and that alone receives it: the page merges the
 * detail's log over the row (components/views/operations/mergeOperationDetail.ts), and says it is unavailable without one.
 *
 * The embed had no cap of its own, so the 100-row outer limit bounded nothing.
 * toHydratedOperation does `(dbOp.log || []).map(...)`, so the absent embed degrades to
 * [] with no mapper change.
 */
export const OPS_LIST_SELECT = `${OPS_SELECT_BASE}\n`;

/**
 * The list's legs and the by-id head as ONE viewer reads them: the list select and the viewer's own run grant on each row, an
 * embed (`my_run`) that holds only their own grant of the run scope in their own org, filtered in SQL by `ownRunGrantFilter`
 * on every read that sends it. The flag it feeds (a deputy) also needs the operation to be the viewer's own org's and
 * Scheduled or Active: that rule stays in code. It saves the grant read the flags made after the rows. Past and Search read
 * OPS_LIST_SELECT and ask the grants as they did.
 */
const OPS_VIEWER_SELECT = `${OPS_LIST_SELECT},
    my_run:operation_grants(operation_id)
`;

/** Whose run grant a read asks about: a viewer with a real member id and an org (else none is asked, as runGrantedOperationIds). */
interface RunGrantee { id: number; organizationId: string }
const runGranteeOf = (viewer: Pick<User, 'id' | 'organizationId'>): RunGrantee | null =>
    typeof viewer.id === 'number' && Number.isInteger(viewer.id) && viewer.id > 0 && viewer.organizationId
        ? { id: viewer.id, organizationId: viewer.organizationId }
        : null;

/** The select an operations read sends for this viewer: the viewer select (their grant beside each row), or the list's. */
const viewerSelectOf = (grantee: RunGrantee | null): string => (grantee ? OPS_VIEWER_SELECT : OPS_LIST_SELECT);

/**
 * The `my_run` embed's filter, on every read that sent viewerSelectOf(grantee) (each applies all of it, none without it): only
 * the viewer's own grant, of the run scope, in their own org.
 */
const ownRunGrantFilter = (grantee: RunGrantee): ReadonlyArray<readonly [string, string | number]> => [
    ['my_run.user_id', grantee.id],
    ['my_run.organization_id', grantee.organizationId],
    ['my_run.scope', RUN_SCOPE_NAME],
];

/** Of rows read with ownRunGrantFilter, the ones the viewer holds a LIVE run grant on: their own org's, Scheduled or Active. */
function liveRunGrantsOf(rows: readonly unknown[], grantee: RunGrantee | null): Set<string> {
    const out = new Set<string>();
    if (!grantee) return out;
    for (const r of rows as Array<{ id?: unknown; organization_id?: unknown; status?: unknown; my_run?: unknown }>) {
        if (r.organization_id !== grantee.organizationId || !RUN_GRANT_LIVE_STATUSES.includes(String(r.status))) continue;
        const mine = Array.isArray(r.my_run) ? r.my_run as Array<{ operation_id?: unknown } | null> : [];
        if (mine.some((g) => g?.operation_id === r.id)) out.add(String(r.id));
    }
    return out;
}

// The visibility predicate and its two shapes live in the pure lib/opVisibility.ts so
// lib/db/fleetBookings.ts can apply the same rule without importing this module, which imports
// it for the conclude/delete hooks. Re-exported here so every existing importer is unchanged.
export { viewerCanSeeOperation };
export type { OpVisibility, OpViewer } from '../opVisibility.js';

/** The board's two legs. Upcoming and live by when they start; the closed ones newest first. */
export const OPS_OPEN_LIST_CAP = 200;
export const OPS_CLOSED_LIST_CAP = 100;

/** The viewer of a read, as the dispatcher holds it (never a payload field). */
type OpsViewer = OperationReader & Pick<User, 'id' | 'organizationId'>;

type OpRow = Parameters<typeof toHydratedOperation>[0];

/** The two legs' rows, how far they reach, and the viewer's live run grants among them. */
interface OperationLegs { rows: OpRow[]; reach: OperationLegReach; grants: ReadonlySet<string> }

/**
 * One org's operations, in two legs: every one not Concluded (by scheduled start, the soonest first, cap 200) and the Concluded
 * ones (newest close first, cap 100). History can no longer push an upcoming operation off the board. `ids` narrows to a set (the
 * joint leg). Each row carries the viewer's own run grant (ownRunGrantFilter), so the flags need no read of their own. Errors
 * THROW: a failed read is never "no operations". `reach` says whether each leg came back full and its last row's sort key: how
 * far the list can vouch for what it holds (lib/operations/listWindow.ts).
 */
async function readOperationLegs(scope: { organizationId: string } | { ids: string[] }, grantee: RunGrantee | null): Promise<OperationLegs> {
    let openLeg = supabase.from('operations').select(viewerSelectOf(grantee));
    let closedLeg = supabase.from('operations').select(viewerSelectOf(grantee));
    if (grantee) {
        for (const [column, value] of ownRunGrantFilter(grantee)) {
            openLeg = openLeg.eq(column, value);
            closedLeg = closedLeg.eq(column, value);
        }
    }
    if ('organizationId' in scope) {
        if (!scope.organizationId) throw new Error('readOperationLegs: organizationId is required');
        openLeg = openLeg.eq('organization_id', scope.organizationId);
        closedLeg = closedLeg.eq('organization_id', scope.organizationId);
    } else {
        if (scope.ids.length === 0) return { rows: [], reach: { openFull: false, openLast: null, closedFull: false, closedLast: null }, grants: new Set() };
        openLeg = openLeg.in('id', scope.ids);
        closedLeg = closedLeg.in('id', scope.ids);
    }
    const [open, closed] = await Promise.all([
        openLeg.neq('status', OperationStatus.Concluded)
            .order('scheduled_start', { ascending: true, nullsFirst: false })
            .order('created_at', { ascending: false })
            .limit(OPS_OPEN_LIST_CAP),
        closedLeg.eq('status', OperationStatus.Concluded)
            .order('active_end_time', { ascending: false, nullsFirst: false })
            .order('created_at', { ascending: false })
            .limit(OPS_CLOSED_LIST_CAP),
    ]);
    handleSupabaseError({ error: open.error, message: 'Failed to get operations' });
    handleSupabaseError({ error: closed.error, message: 'Failed to get operations' });
    const openRows = (open.data ?? []) as unknown as Array<OpRow & { scheduled_start?: string | null }>;
    const closedRows = (closed.data ?? []) as unknown as Array<OpRow & { active_end_time?: string | null }>;
    const rows = [...openRows, ...closedRows];
    return {
        rows,
        grants: liveRunGrantsOf(rows, grantee),
        reach: {
            openFull: openRows.length >= OPS_OPEN_LIST_CAP,
            openLast: openRows.at(-1)?.scheduled_start ?? null,
            closedFull: closedRows.length >= OPS_CLOSED_LIST_CAP,
            closedLast: closedRows.at(-1)?.active_end_time ?? null,
        },
    };
}

/** The operations among these the viewer holds a live run grant on: their own org's, Scheduled or Active. */
async function liveGrantsOn(ops: readonly HydratedOperation[], viewer: OpsViewer): Promise<Set<string>> {
    const own = ops.filter((o) => o.organizationId === viewer.organizationId && RUN_GRANT_LIVE_STATUSES.includes(o.status)).map((o) => o.id);
    return viewer.organizationId && typeof viewer.id === 'number'
        ? runGrantedOperationIds(viewer.organizationId, viewer.id, own)
        : new Set<string>();
}

/**
 * The flags of each operation for one viewer: staff (host-org operations:manage or owner), a deputy and on the
 * roster (the participant embed). Grants are read once for the whole list (here, or by a caller that read them
 * already); a read error throws.
 */
async function viewerFlagsFor(ops: readonly HydratedOperation[], viewer: OpsViewer, grants?: ReadonlySet<string>): Promise<Map<string, OperationViewerFlags>> {
    const granted = grants ?? await liveGrantsOn(ops, viewer);
    const out = new Map<string, OperationViewerFlags>();
    for (const op of ops) {
        const onRoster = (op.participants || []).some((p) => p.userId === viewer.id);
        // Every operation here is the viewer's own org's or an ACCEPTED joint one (the list's legs; the detail read
        // runs behind verifyOperationAccess), so another org's operation is one their org is an accepted ally on.
        const acceptedAlly = !!op.organizationId && !!viewer.organizationId && op.organizationId !== viewer.organizationId;
        out.set(op.id, operationViewerFlags(op, viewer, { onRoster, liveRunGrant: granted.has(op.id), acceptedAlly }));
    }
    return out;
}

/** Seats a member can claim: every slot that is not a ship with seats. */
const fillable = <T extends { id: number; parentSlotId?: number | null }>(slots: readonly T[]): T[] => {
    const parents = new Set(slots.map((s) => s.parentSlotId).filter((v): v is number => typeof v === 'number'));
    return slots.filter((s) => !parents.has(s.id));
};

const SEAT_READ_PAGE = 1000;
const SEAT_READ_OPS_PER_CALL = 50;

/**
 * The list's door (lib/db/readPace.ts), one for each list read: its places for what is read beside the legs. The texts, the
 * invites and one read of the guests' (the hosts, then what Intelligence says of them) each hold one and may send two statements
 * in it (the texts, one a kind they link), so six places are at most nine statements of PostgREST's pool of ten.
 */
const LIST_READS_MOST = 6;

/**
 * "{claimed} of {total} seats" for each operation, and the viewer's own seat: the slots and the held seats of these
 * operations, read by `.in` and paged. Null for the whole list when a read fails. The chunks run together, each
 * one's slots and holds together, through `door` (the list's); a chunk's own pages are read in series, and the rows
 * stay in chunk order.
 */
async function seatSummaries(opIds: readonly string[], viewerId: number | undefined, door: ReadDoor = readDoor(LIST_READS_MOST)): Promise<Map<string, OperationSeatSummary> | null> {
    const out = new Map<string, OperationSeatSummary>();
    if (opIds.length === 0) return out;
    type SlotRow = { id: number; operation_id: string; parent_slot_id: number | null; label: string; capacity: number };
    type HoldRow = { id: number; operation_id: string; slot_id: number; user_id: number };
    const paged = async <R>(read: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>): Promise<R[]> => {
        const rows: R[] = [];
        for (let from = 0; ; from += SEAT_READ_PAGE) {
            const { data, error } = await door(async () => read(from, from + SEAT_READ_PAGE - 1));
            if (error) throw error;
            const page = (data ?? []) as R[];
            rows.push(...page);
            if (page.length < SEAT_READ_PAGE) return rows;
        }
    };
    let slots: SlotRow[];
    let holds: HoldRow[];
    try {
        const chunks: string[][] = [];
        for (let i = 0; i < opIds.length; i += SEAT_READ_OPS_PER_CALL) chunks.push(opIds.slice(i, i + SEAT_READ_OPS_PER_CALL));
        const read = await Promise.all(chunks.map((chunk) => Promise.all([
            paged<SlotRow>((from, to) => supabase.from('operation_ship_slots')
                .select('id, operation_id, parent_slot_id, label, capacity')
                .in('operation_id', chunk)
                .order('id', { ascending: true })
                .range(from, to)),
            paged<HoldRow>((from, to) => supabase.from('operation_slot_assignments')
                .select('id, operation_id, slot_id, user_id')
                .in('operation_id', chunk)
                .eq('status', 'assigned')
                .order('id', { ascending: true })
                .range(from, to)),
        ])));
        slots = read.flatMap(([s]) => s);
        holds = read.flatMap(([, h]) => h);
    } catch (err) {
        log.warn('operation seat counts could not be read; shown as unknown', { err });
        return null;
    }
    const byOp = new Map<string, SlotRow[]>();
    for (const s of slots) byOp.set(s.operation_id, [...(byOp.get(s.operation_id) ?? []), s]);
    for (const id of opIds) {
        const opSlots = (byOp.get(id) ?? []).map((s) => ({ ...s, parentSlotId: s.parent_slot_id }));
        const seats = fillable(opSlots);
        const seatIds = new Set(seats.map((s) => s.id));
        const opHolds = holds.filter((h) => h.operation_id === id && seatIds.has(h.slot_id));
        const mineHold = viewerId === undefined ? undefined : opHolds.find((h) => h.user_id === viewerId);
        const mineSeat = mineHold ? seats.find((s) => s.id === mineHold.slot_id) : undefined;
        // The element the seat sits on ("Nightjar · Scanner" on the board): its parent, when it has one.
        const mineElement = mineSeat && mineSeat.parentSlotId !== null
            ? opSlots.find((s) => s.id === mineSeat.parentSlotId)?.label ?? null
            : null;
        out.set(id, {
            total: seats.reduce((n, s) => n + (Number(s.capacity) || 0), 0),
            claimed: opHolds.length,
            mine: mineSeat ? { slotId: mineSeat.id, label: mineSeat.label, element: mineElement } : null,
        });
    }
    return out;
}

/**
 * How many instances of each series stayed drafts (a refused publish, an id since gone), for that series' staff alone: they are the
 * only ones who can act on one. Counted live, so a draft published or deleted by hand is no longer counted. A failed read says so
 * (null), never 0.
 */
async function markSeriesDrafts(ops: readonly HydratedOperation[], organizationId: string): Promise<void> {
    const staffOf = ops.filter((op) => op.viewer?.staff && op.series && op.organizationId === organizationId);
    if (staffOf.length === 0) return;
    const ids = [...new Set(staffOf.map((op) => (op.series as OperationSeriesFacts).id))];
    const { data, error } = await supabase.from('operations')
        .select('series_id')
        .eq('organization_id', organizationId)
        .eq('status', OperationStatus.Planning)
        .in('series_id', ids)
        .order('id', { ascending: true })
        .limit(1000);
    if (error) log.warn('a series draft count could not be read', { organizationId, code: error.code });
    const held = new Map<string, number>();
    for (const r of (data ?? []) as Array<{ series_id: string }>) held.set(String(r.series_id), (held.get(String(r.series_id)) ?? 0) + 1);
    for (const op of staffOf) {
        const series = op.series as OperationSeriesFacts;
        series.draftsHeld = error ? null : held.get(String(series.id)) ?? 0;
    }
}

/**
 * Every operation this viewer may read, projected for them (lib/operations/projection.ts): a draft only
 * to its staff, deputies and roster; a PIN operation to someone off its roster as the seven-key stub;
 * the join code and the commander's notes only to the staff and the deputies; the manage bypass of the
 * clearance and marker rule held to the host org. Each full operation carries its seat count and the
 * viewer's flags. A joint operation the viewer's org has not accepted is an invite: the card to its
 * operations:manage holders, nothing to its other members (readInvites).
 *
 * Reads THROW: getOperationsState turns a failure into an absent `operations` key, never `[]`. `out.window` is how far
 * the list reaches (the calendar's Your month counts only inside it): null when this viewer is not told (windowFor);
 * left unset by a read that did not finish.
 */
export async function getOperations(user?: User | null, out?: { window?: OperationsWindow | null }): Promise<Array<HydratedOperation | OperationStub | OperationInvite>> {
    if (!user || !user.organizationId) {
        log.warn('getOperations: no viewer; nothing to read', { userId: user?.id });
        return [];
    }
    const viewer = user as OpsViewer;
    const organizationId = user.organizationId;
    // Joint operations this org is linked to, read beside its own legs. Capped and newest first: the list feeds an `.in()`
    // filter. A failed read throws like the rest. An ACCEPTED link is a joint operation the org is on (the full
    // projection); a PENDING one is an invite: the host refuses it every read and write until the org accepts, so its
    // members are sent only what answering it needs (readInvites). What the links name waits for the links alone: the
    // joint operations and the invites are read beside our own.
    const door = readDoor(LIST_READS_MOST);
    const grantee = runGranteeOf(viewer);
    const ownLegs = startRead(() => readOperationLegs({ organizationId }, grantee));
    const linksRead = startRead(async (): Promise<JointLinkRow[]> => {
        const { data, error } = await supabase
            .from('operation_allied_orgs')
            .select(JOINT_LINK_COLS)
            .eq('organization_id', organizationId)
            // The accepted links first, so open invites (the stale ones a host never withdrew among them) never take a
            // joint operation's place under the cap; newest first within each.
            .order('accepted', { ascending: false })
            .order('invited_at', { ascending: false })
            .limit(JOINT_LINK_CAP);
        handleSupabaseError({ error, message: 'Failed to get joint operations' });
        return (data ?? []) as JointLinkRow[];
    });
    const idsOn = (links: readonly JointLinkRow[]): string[] => links.filter((l) => l.accepted === true).map((l) => l.operation_id);
    // An invite that cannot be read (its terms, its host's row) costs the invites alone, never the list: our own
    // operations and the joint ones stand, and the invites wait for the next read.
    const invitesRead = startRead(async () => {
        const pending = (await linksRead).filter((l) => l.accepted !== true);
        try {
            return await door(() => readInvites(pending, viewer));
        } catch (err) {
            log.warn('getOperations: the invites could not be read; the list is sent without them', { organizationId, err });
            return [];
        }
    });
    const jointOf = async (ids: string[]) => (ids.length > 0 ? readOperationLegs({ ids }, grantee) : null);
    const jointRead = startRead(async () => jointOf(idsOn(await linksRead)));
    const [ownRead, links] = await Promise.all([ownLegs, linksRead]);
    const own = ownRead.rows.map(toHydratedOperation);
    const ownIds = new Set(own.map((o) => o.id));
    // A link naming our own operation (none is ever written) must take no place of the joint read's: it is read again without.
    const others = idsOn(links).filter((id) => !ownIds.has(id));
    const joint = others.length === idsOn(links).length ? jointRead : startRead(() => jointOf(others));
    const [invites, { shown, seen }] = await Promise.all([invitesRead, readListedOperations(user, own, joint, door, ownRead.grants)]);
    shown.push(...invites.filter((i) => !seen.has(i.id)));
    shown.sort((a, b) => new Date((b as HydratedOperation).createdAt ?? 0).getTime() - new Date((a as HydratedOperation).createdAt ?? 0).getTime());
    log.info('getOperations returning ops', { count: shown.length, userId: user.id, organizationId });
    if (out) out.window = windowFor(viewer, ownRead.reach, shown.some((op) => !ownIds.has(op.id)));
    return shown;
}

/**
 * getOperations' rows but the invites: the org's own (`own`) and the joint operations it is on (`jointLegs`, null for none),
 * each as this viewer reads it, and `seen`, every id read (an invite is never a second row of one). What each row carries
 * waits only for the projection, so its texts, seats, series, the viewer's own answer and who the guests are are read
 * together; the guests' rule is applied last, as it copies the rows.
 */
async function readListedOperations(
    user: User, own: readonly HydratedOperation[], jointLegs: Promise<Pick<OperationLegs, 'rows' | 'grants'> | { rows: OpRow[] } | null>, door: ReadDoor,
    ownGrantsRead?: ReadonlySet<string>,
): Promise<{ shown: Array<HydratedOperation | OperationStub | OperationInvite>; seen: Set<string> }> {
    const viewer = user as OpsViewer;
    // The legs' own rows carry the viewer's grants; rows read without them (Past, Search) are asked about here.
    const [jointRead, ownGrants] = await Promise.all([jointLegs, ownGrantsRead ?? liveGrantsOn(own, viewer)]);
    const joint = jointRead ? jointRead.rows.map(toHydratedOperation) : [];

    const seen = new Set<string>();
    const all = [...own, ...joint].filter((o) => (seen.has(o.id) ? false : (seen.add(o.id), true)));
    // A joint row is another org's operation, so this asks nothing; one of our own (a link naming its own host) is asked about.
    const jointGrants = jointRead && 'grants' in jointRead ? jointRead.grants : await liveGrantsOn(joint, viewer);
    const flags = await viewerFlagsFor(all, viewer, new Set([...ownGrants, ...jointGrants]));
    const projected: Array<HydratedOperation | OperationStub | OperationInvite> = all
        .map((op) => projectOperationForViewer(op, viewer, flags.get(op.id) as OperationViewerFlags))
        .filter((op): op is HydratedOperation | OperationStub => op !== null);

    const fullOps = projected.filter((op): op is HydratedOperation => !(isOperationStub(op)));
    const fullIds = fullOps.map((op) => op.id);
    const [, summaries, , mine, asGuestsRead] = await Promise.all([
        // Every order and debrief text as this reader may read it (one batch an org), never the stored tokens.
        door(() => projectOperationTexts(user as unknown as WikiViewerCtx & { organizationId?: string | null }, fullOps)),
        seatSummaries(fullIds, viewer.id, door),
        door(() => markSeriesDrafts(fullOps, viewer.organizationId as string)),
        // The rework: the viewer's own answer on each card ('in' = on the roster). Unknown when the read failed.
        readMyIntents(viewer.id, fullIds, door),
        // Who the people of another org are, and which operations of another org's are still read (opGuests.ts).
        readGuestsOf(viewer, fullOps, { door }),
    ]);
    for (const op of projected) {
        if (isOperationStub(op)) continue;
        const full = op as HydratedOperation;
        full.seatSummary = summaries ? (summaries.get(op.id) ?? null) : null;
        if (full.viewer?.onRoster) full.myIntent = 'in';
        else if (mine) full.myIntent = mine.get(op.id) ?? null;
    }
    // Every person of another org as their guest, and another org's operation as its mirror (null: not to this viewer).
    const guestRead = asGuestsRead(fullOps);
    const readAs = new Map(fullOps.map((op, i) => [op.id, guestRead[i]]));
    const shown: Array<HydratedOperation | OperationStub | OperationInvite> = [];
    for (const op of projected) {
        const read = isOperationStub(op) ? op : readAs.get(op.id);
        if (read) shown.push(read);
    }
    return { shown, seen };
}

/**
 * Rows read with OPS_LIST_SELECT (the org's own, and joint operations its org has ACCEPTED, which the caller's SQL
 * guarantees), each as getOperations sends it to this viewer: readListedOperations itself, in a door of its own. Keyed by
 * id; an id absent from the answer is one this viewer is not sent at all. The Past read (lib/db/opsPast.ts) projects its
 * windows here, so a row of it is the list's row for the same operation, byte for byte. A failed read throws.
 */
export async function projectListedRows(user: User, rows: readonly unknown[]): Promise<Map<string, HydratedOperation | OperationStub>> {
    const organizationId = user.organizationId;
    if (!organizationId) throw new Error('projectListedRows: organizationId is required');
    const out = new Map<string, HydratedOperation | OperationStub>();
    if (rows.length === 0) return out;
    const typed = rows as OpRow[];
    const own = typed.filter((r) => r.organization_id === organizationId).map(toHydratedOperation);
    const jointRows = typed.filter((r) => r.organization_id !== organizationId);
    const joint = Promise.resolve(jointRows.length === 0 ? null : {
        rows: jointRows,
        reach: { openFull: false, openLast: null, closedFull: false, closedLast: null },
    });
    const { shown } = await readListedOperations(user, own, joint, readDoor(LIST_READS_MOST));
    // readListedOperations sends no invite (getOperations adds those): a full operation or a stub.
    for (const op of shown) out.set(op.id, op as HydratedOperation | OperationStub);
    return out;
}

/**
 * How far the list reaches, told only where it can never describe a row the viewer may not read. The legs are cut in SQL
 * BEFORE the projection withholds anything (clearance, markers, a draft off the roster, an ally's mirror), so a full
 * leg's last key may be a withheld operation's own time, and its fullness counts withheld rows. A host-org
 * operations:manage holder is withheld none of the org's own operations (viewerCanSeeOperation's manage bypass; staff on
 * every draft; projectOperationsForReader keeps every hosted one), so only they are told, and only of the own legs. The
 * joint legs never vouch: another org's operation is withheld by the same rules from a manager too, so a list showing any
 * joint operation or invite carries no window. Keyed on the permission and on what the viewer is sent, never on whether a
 * row was dropped: that test is itself the oracle. Everyone else reads null, "could not tell" (the calendar's Your month:
 * Not counted), until the viewer's filter runs in SQL.
 */
function windowFor(viewer: OpsViewer, own: OperationLegReach, showsJoint: boolean): OperationsWindow | null {
    if (!permissionSatisfied(viewer.permissions, 'operations:manage') || showsJoint) return null;
    return windowOfLegs([own], false);
}

/** A row of operation_allied_orgs as the joint read takes it. */
interface JointLinkRow { id: number; operation_id: string; organization_id: string; accepted: boolean | null; invited_at: string }
const JOINT_LINK_COLS = 'id, operation_id, organization_id, accepted, invited_at';

const ownLinkOf = (l: JointLinkRow): OperationAlliedOrg => ({
    id: l.id, operationId: l.operation_id, organizationId: l.organization_id, accepted: l.accepted === true, invitedAt: l.invited_at,
});

/**
 * The orgs `organizationId` runs joint operations with today: an Active Alliance with the joint_ops term in force both
 * ways (each org's own grant; the same line assertJointOpsTerm holds). Strict: a failed read throws.
 */
async function jointOpsPartnersOf(organizationId: string): Promise<string[]> {
    const held = await partnersWithTermBoth(organizationId, 'joint_ops');
    const received = new Set(held.received);
    return held.granted.filter((id) => received.has(id));
}

/** What an invite is read for: the verdict's inputs and the card's fields — never the brief, the roster or the code. */
const OP_INVITE_COLS = 'id, organization_id, owner_id, name, type, status, is_special, clearance_level, scheduled_start, scheduled_end, limiting_markers:operation_limiting_markers(marker_id)';

/**
 * The joint operations this org is invited to and has not accepted, as the viewer may receive them — the
 * one rule is lib/operations/projection.ts projectInviteForViewer: only an operations:manage holder of
 * the org (they answer the invite) is sent anything, and that is the invite card; a PIN operation stays
 * the stub; a member who cannot answer it is sent nothing. An operation that already ran is not an
 * invite anyone answers. A failed read throws, like the rest of the list.
 *
 * An invite is served only while its host and the viewer's org hold the joint-operations term in force BOTH
 * ways: a link the end's withdrawal never saw (a v15 dissolve, a missed best-effort delete, an invite racing
 * the end) is a dead offer, not a read of the host's op. The host filter runs in SQL, before the cap, from
 * the partner set read once per call.
 */
async function readInvites(links: readonly JointLinkRow[], viewer: OpsViewer): Promise<Array<OperationInvite | OperationStub>> {
    if (links.length === 0) return [];
    const hosts = await jointOpsPartnersOf(viewer.organizationId as string);
    if (hosts.length === 0) return [];
    const { data, error } = await supabase.from('operations')
        .select(OP_INVITE_COLS)
        .in('id', links.map((l) => l.operation_id))
        .in('organization_id', hosts)
        .neq('status', OperationStatus.Concluded)
        .order('id', { ascending: true })
        .limit(JOINT_LINK_CAP);
    handleSupabaseError({ error, message: 'Failed to get joint operation invites' });
    const linkOf = new Map(links.map((l) => [l.operation_id, l]));
    const out: Array<OperationInvite | OperationStub> = [];
    for (const row of (data ?? []) as Array<Record<string, unknown>>) {
        const ownLink = linkOf.get(String(row.id));
        if (!ownLink) continue;
        const markers = Array.isArray(row.limiting_markers) ? row.limiting_markers as Array<{ marker_id: number }> : [];
        const projected = projectInviteForViewer({
            id: String(row.id),
            organizationId: (row.organization_id as string | null) ?? null,
            ownerId: typeof row.owner_id === 'number' ? row.owner_id : undefined,
            name: String(row.name ?? ''),
            type: row.type as HydratedOperation['type'],
            status: String(row.status),
            isSpecial: row.is_special === true,
            clearanceLevel: typeof row.clearance_level === 'number' ? row.clearance_level : 0,
            limitingMarkers: markers.map((m) => ({ id: m.marker_id })),
            scheduledStart: (row.scheduled_start as string | null) ?? undefined,
            scheduledEnd: (row.scheduled_end as string | null) ?? undefined,
        }, viewer, ownLinkOf(ownLink));
        if (projected) out.push(projected);
    }
    return out;
}

/**
 * The by-id row's select: the LIST's own (OPS_LIST_SELECT, no log), so the realtime by-id read and the list cannot drift
 * (read-parity, tests/operationReadsLean.test.ts). The log is the detail's alone (getFullOperationDetails, operation:get_details).
 */
export const OPERATION_BY_ID_SELECT = OPS_VIEWER_SELECT;

/**
 * One operation's row, whether the viewer's org may read it (its own, or an ACCEPTED ally's), and the viewer's projection:
 * null (none, or not theirs to read), the stub, or the full record. The head getOperationById and operationBoardVerdict both
 * run, on the same select (OPERATION_BY_ID_SELECT), so the board's admission, an alert's read-back and the realtime by-id read
 * cannot drift (tests/opBoardVerdictParity.test.ts). A read error THROWS.
 */
async function readOperationHead(operationId: string, user: User | null | undefined): Promise<{ viewer: OpsViewer; projected: HydratedOperation | OperationStub | null } | null> {
    if (!user || !user.organizationId) return null;
    const viewer = user as OpsViewer;
    const grantee = runGranteeOf(viewer);
    let read = supabase.from('operations').select(viewerSelectOf(grantee)).eq('id', operationId);
    if (grantee) for (const [column, value] of ownRunGrantFilter(grantee)) read = read.eq(column, value);
    const { data, error } = await read.maybeSingle();
    if (error) {
        log.warn('getOperationById query error', { operationId, code: error.code });
        throw error;
    }
    if (!data) return null;

    const opOrgId = (data as { organization_id?: string }).organization_id;
    let visible = opOrgId === user.organizationId;
    if (!visible) {
        // Only an ACCEPTED ally reads the host's operation; a pending invitee is sent the invite only.
        const { data: link, error: linkError } = await supabase
            .from('operation_allied_orgs')
            .select('operation_id, accepted')
            .eq('organization_id', user.organizationId)
            .eq('operation_id', operationId)
            .maybeSingle();
        if (linkError) throw linkError;
        visible = (link as { accepted?: boolean | null } | null)?.accepted === true;
    }
    if (!visible) return null;

    const op = toHydratedOperation(data as unknown as OpRow);
    const flags = (await viewerFlagsFor([op], viewer, liveRunGrantsOf([data], grantee))).get(op.id) as OperationViewerFlags;
    return { viewer, projected: projectOperationForViewer(op, viewer, flags) };
}

/**
 * One operation as getOperations would return it for this viewer (realtime targeted hydration): null
 * when it does not exist or the viewer may not see it, the stub, or the full projection with its seat
 * count. Read-parity with the list is load-bearing — the org channel ships only the id, so this read
 * is the gate. A read error THROWS (the client treats null as "remove locally").
 *
 * A joint operation the viewer's org has not ACCEPTED is null here: every caller of this read wants an
 * operation it can act on. The list's invite card has its own by-id read (getOperationInviteById, the
 * `operation_detail` subset's second answer).
 */
export async function getOperationById(operationId: string, user?: User | null): Promise<HydratedOperation | OperationStub | null> {
    const head = await readOperationHead(operationId, user);
    if (!head || !user?.organizationId) return null;
    const { viewer, projected } = head;
    if (!projected || isOperationStub(projected)) return projected;
    // The row's decoration, each independent of the others, in one wave: the texts as this reader may read them, the seat
    // count, the viewer's own answer ('in' = on the roster; left off when it could not be read) and the series' drafts. Who the
    // guests are is read beside them and applied last, as the list does: it reads who the row names, its host and its close,
    // which nothing filled here touches. Its reads are wasted only when a decoration read throws. One door for the whole
    // answer, the list's.
    const onRoster = projected.viewer?.onRoster === true;
    const door = readDoor(LIST_READS_MOST);
    const [, summaries, mine, , asGuestsRead] = await Promise.all([
        door(() => projectOperationTexts(user as unknown as WikiViewerCtx & { organizationId?: string | null }, [projected])),
        seatSummaries([projected.id], viewer.id, door),
        onRoster ? null : readMyIntents(viewer.id, [projected.id], door),
        door(() => markSeriesDrafts([projected], user.organizationId as string)),
        // The list's own guest projection and mirror (read-parity: the realtime by-id read is the list's row).
        readGuestsOf(viewer, [projected], { door }),
    ]);
    projected.seatSummary = summaries ? (summaries.get(projected.id) ?? null) : null;
    if (onRoster) projected.myIntent = 'in';
    else if (mine) projected.myIntent = mine.get(projected.id) ?? null;
    return asGuestsRead([projected])[0] ?? null;
}

/** What getOperationById would answer this viewer, without the answer: the full record, the PIN stub, or none. */
export type OperationBoardVerdict = 'full' | 'stub' | 'none';

/**
 * The board's admission verdict (operation:board_admit, at the door and every 30 s for each board stream, lib/live/recheck.ts):
 * the access decision getOperationById's answer makes (null, the stub, or the full record), from the same head
 * (readOperationHead: the row, the org link, the viewer's flags and projection) on the list select with no log, and the
 * reader rule alone (operationReaderKeeps, projectOperationForReader's null) with none of the decoration a screen reads
 * (texts, seat counts, the viewer's answer, series drafts, guest labels). Read fresh on every ask: never cached, and never
 * a loader's result carried across the gate. A read error THROWS (the dispatcher's 500, a hold).
 */
export async function operationBoardVerdict(operationId: string, user?: User | null): Promise<OperationBoardVerdict> {
    return (await operationVerdictOf(operationId, user)).verdict;
}

/**
 * operationBoardVerdict with the viewer's projection of the row beside a `full` verdict: the head's own record, with none of the
 * decoration getOperationById adds (texts, seat counts, the viewer's answer, series drafts, the guest projection). For a caller
 * that needs the access decision and the row's own columns. Read fresh on every ask. A read error THROWS.
 */
export async function operationVerdictOf(operationId: string, user?: User | null): Promise<{ verdict: 'full'; op: HydratedOperation } | { verdict: 'stub' | 'none' }> {
    const head = await readOperationHead(operationId, user);
    if (!head || !head.projected) return { verdict: 'none' };
    if (isOperationStub(head.projected)) return { verdict: 'stub' };
    return (await operationReaderKeeps(head.viewer, head.projected)) ? { verdict: 'full', op: head.projected } : { verdict: 'none' };
}

/**
 * The by-id half of the list's invites (realtime hydration: the `operation_detail` subset asks it when
 * getOperationById has nothing): an operation the viewer's org is invited to and has NOT accepted, as
 * the list sends it — through readInvites itself, so the two cannot differ: the card to the org's
 * operations:manage holders, the stub for a PIN operation, null for anyone else, for anything that is
 * not a pending invite of this org and for one whose host no longer holds joint_ops in force with it
 * both ways (the same null as an op the org never had). Throws on a failed read.
 */
export async function getOperationInviteById(operationId: string, user?: User | null): Promise<OperationInvite | OperationStub | null> {
    if (!user || !user.organizationId) return null;
    const viewer = user as OpsViewer;
    const { data: link, error } = await supabase
        .from('operation_allied_orgs')
        .select(JOINT_LINK_COLS)
        .eq('organization_id', user.organizationId)
        .eq('operation_id', operationId)
        .maybeSingle();
    if (error) throw error;
    const row = link as JointLinkRow | null;
    if (!row || row.accepted === true) return null;
    const [invite] = await readInvites([row], viewer);
    return invite ?? null;
}

interface CreateOperationInput {
    ownerId?: number;
    userId?: number;
    name?: string;
    type?: string;
    description?: string;
    tracksUec?: boolean;
    organizationId?: string;
    isSpecial?: boolean;
    joinCode?: string;
    clearanceLevel?: number;
    isScheduled?: boolean;
    unitId?: number | null;
    isTraining?: boolean;
    maxParticipants?: number | null;
    locationId?: number | null;
    locationText?: string;
    additionalLocationTexts?: unknown;
    additionalLocationIds?: unknown;
    scheduledStart?: string | null;
    scheduledEnd?: string | null;
    isJoint?: boolean;
    roe?: string | null;
    commanderNotes?: string | null;
    /** The comms plan the create page wrote (sanitizeCommsPlan. */
    commsPlan?: unknown;
    /** The split the create page picked (equal | weighted | custom); anything else is the default. */
    payoutMode?: unknown;
    templateId?: number | null;
    postDiscordAnnouncement?: boolean;
    discordAnnouncementChannelId?: string;
    markerIds?: number[];
    alliedOrgIds?: string[];
    /** The dispatcher's session member (the creator): an ally withheld from them is refused (assertJointOpsTerm). */
    user?: IntelReaderSource | null;
    inlinePhases?: OperationTemplatePayload;
    [key: string]: unknown;
}

/** A series' fill found its (series, seq) key taken: a run that died made this instance. */
export class OperationSeriesSeqTaken extends Error {
    constructor() {
        super('This instance of the series already exists.');
        this.name = 'OperationSeriesSeqTaken';
        Object.setPrototypeOf(this, OperationSeriesSeqTaken.prototype);
    }
}

/**
 * Server-internal, and a second argument so no client can reach it: operation:create hands db.createOperation its whole payload as
 * the first, and the row is built from an allowlist of that. `quiet`: the caller sends the one signal (one per series a tick).
 */
export interface OperationCreateInternal {
    series?: { id: string; seq: number };
    quiet?: boolean;
}

/**
 * An operation's type is one of the six the database holds (operation_type); anything else is refused in words before a
 * write, never the database's 500 (the Operations sweep).
 */
const OPERATION_TYPES: ReadonlySet<string> = new Set<string>(Object.values(OperationType));
export const OPERATION_TYPE_REFUSED_WORDS = 'Pick PvP, PvE, Mixed, Non-Combat, Training or Social for the type.';
function assertOperationType(type: unknown): void {
    if (typeof type !== 'string' || !OPERATION_TYPES.has(type)) throw new Error(OPERATION_TYPE_REFUSED_WORDS);
}

/** What a create whose announcement channel is not a Discord id is told: the operation stands, nothing was posted. */
export const ANNOUNCEMENT_CHANNEL_NOT_DISCORD_WORDS = 'The operation was created. The announcement channel is not a Discord channel, so nothing was posted.';

/**
 * The announcement channel a create stores: the normalised Discord id when an announcement was asked for, else none. A value
 * that is not a Discord id is stored as none (never interpolated into a Discord path) and marked, for the answer's words.
 */
function announcementChannelAtCreate(opData: { postDiscordAnnouncement?: unknown; discordAnnouncementChannelId?: unknown }): { id: string | null; notDiscord: boolean } {
    if (!opData.postDiscordAnnouncement || !opData.discordAnnouncementChannelId) return { id: null, notDiscord: false };
    try {
        return { id: normaliseDiscordSnowflake(opData.discordAnnouncementChannelId, 'the announcement channel'), notDiscord: false };
    } catch {
        return { id: null, notDiscord: true };
    }
}

export async function createOperation(opData: CreateOperationInput, internal: OperationCreateInternal = {}) {
    // Owner is the creating user. The dispatcher injects opData.userId (the authed
    // user) and forces it; opData.ownerId is NOT in ACTOR_ID_FIELDS, so a crafted
    // payload could otherwise set it to an arbitrary (even foreign-org) user id and
    // have their full profile fetched/returned below. Prefer the injected userId so
    // the client can never own-an-op-as-someone-else; fall back to ownerId only for
    // internal server callers (templates/seed) that pass no userId.
    const ownerId = opData.userId || opData.ownerId;

    if (!ownerId) {
        throw new Error("Cannot create operation: Missing Owner ID");
    }
    assertOperationType(opData.type);

    // SECURITY: validate the client-supplied unit / location FK VALUES belong to the
    // caller's org BEFORE persisting them — otherwise the unit:units / location:locations
    // to-one embeds (OPS_LIST_SELECT) on a later read resolve (and leak) a foreign org's unit
    // (name, motto, leaderId, Discord linked_channel_id, …) or location. Mirrors the
    // markerIds + alliedOrgIds validation already performed below. assertOpHostRefInOrg
    // treats a falsy / non-numeric id as "clear".
    const opHostOrg = opData.organizationId ?? null;
    await assertOpHostRefInOrg('units', opData.unitId, opHostOrg, 'createOperation');
    await assertOpHostRefInOrg('locations', opData.locationId, opHostOrg, 'createOperation');
    if (Array.isArray(opData.additionalLocationIds)) {
        for (const lid of opData.additionalLocationIds) {
            await assertOpHostRefInOrg('locations', lid, opHostOrg, 'createOperation');
        }
    }

    // The create page writes the comms plan and the split with the order, so an operation published
    // (or taken live) by operation:create passes the checklist's "A comms net" in the same call. The
    // plan is rebuilt from an allowlist (sanitizeCommsPlan refuses a bad one before insert).
    const commsPlan = sanitizeCommsPlan(opData.commsPlan);
    // The split is one an officer may pick (SETTABLE_PAYOUT_MODES), or none (the column's default); anything else,
    // `role` included until its split lands, is refused in words before anything is inserted.
    if (opData.payoutMode !== undefined && opData.payoutMode !== null && !isSettablePayoutMode(opData.payoutMode)) {
        throw new Error(payoutModeRefusedWords());
    }
    const payoutMode = isSettablePayoutMode(opData.payoutMode) ? opData.payoutMode : null;

    // A channel id that is not a Discord id no longer refuses the whole create: the operation is made with no announcement
    // channel, nothing is posted, and the answer says so in words (announcementNotice).
    const announcementChannel = announcementChannelAtCreate(opData);
    const dbPayload: Record<string, unknown> = {
        name: opData.name,
        type: opData.type,
        // #14: strip HTML from free-text fields. Description renders as text today (no dangerouslySetInnerHTML) but
        // stripping at the boundary prevents future surfaces from rendering injected markup as HTML. The words
        // between its `[[` tokens alone, never cut (refused past 4,000 below, on the stored text).
        description: cleanOperationText(opData.description),
        tracks_uec: opData.tracksUec,
        owner_id: ownerId,
        organization_id: opData.organizationId,
        is_special: opData.isSpecial,
        join_code: opData.joinCode,
        clearance_level: opData.clearanceLevel || 0,
        // Every operation is born a draft. Publishing or going live is operation:update_status (the
        // checklist, the reminders, Discord), which operation:create calls after this insert.
        status: 'Planning',
        situation: normalizeSituation(opData.situation),
        unit_id: opData.unitId || null,
        is_training: opData.isTraining || false,
        max_participants: opData.maxParticipants || null,
        location_id: opData.locationId || null,
        // Free-text platform-locations strings (LocationInput component) — preferred
        // over the legacy location_id FK for new ops. Both are written when a
        // legacy locationId is also supplied so list-view callers that joined
        // the locations table keep their data.
        // Same shape and cap as the Administer tab's edit (normalizeOpLocationText).
        location_text: normalizeOpLocationText(opData.locationText),
        additional_location_texts: normalizeOpLocationTexts(opData.additionalLocationTexts),
        scheduled_start: opData.scheduledStart || null,
        scheduled_end: opData.scheduledEnd || null,
        is_joint: opData.isJoint || false,
        roe: normalizeRoe(opData.roe),
        commander_notes: opData.commanderNotes || null,
        // Discord channel announcement (separate from the Guild Scheduled Event
        // path on `discord_event_id`). The channel ID is captured up-front so
        // we can post the embed once the row exists; the message ID is
        // back-filled by api/actions/operations.ts after the post succeeds.
        discord_start_notice: !!opData.discordStartNotice,
        discord_announcement_channel_id: announcementChannel.id,
        ...(commsPlan.length > 0 ? { comms_plan: commsPlan } : {}),
        ...(payoutMode ? { payout_mode: payoutMode } : {}),
        ...(internal.series ? { series_id: internal.series.id, series_seq: internal.series.seq } : {}),
    };

    // The order's texts through the Wiki's link walk as the writer (a link they may not make saves as words), before the
    // insert; the rows are written once the row exists, inside the all-or-nothing block below.
    const writer = (opData.user ?? null) as (WikiViewerCtx & { organizationId?: string | null }) | null;
    let orderRows: Awaited<ReturnType<typeof planOperationOrder>>['rows'] = [];
    if (mayHoldLinks(dbPayload.description, dbPayload.situation, dbPayload.roe)) {
        const planned = await planOperationOrder(String(opData.organizationId ?? ''), writer, null, {
            description: dbPayload.description as string,
            situation: (dbPayload.situation as string | null) ?? null,
            ...(typeof dbPayload.roe === 'string' ? { roe: dbPayload.roe } : {}),
        });
        dbPayload.description = planned.texts.description ?? '';
        dbPayload.situation = planned.texts.situation || null;
        if (typeof dbPayload.roe === 'string') dbPayload.roe = planned.texts.roe || null;
        orderRows = planned.rows;
    }
    assertOrderTextBounds(dbPayload);

    let { data: op, error } = await supabase.from('operations').insert(dbPayload).select(OP_INSERT_COLS).single();

    // Fallback for outdated DB schemas missing 'Training'/'Social' enum values
    // Error code 22P02 is "invalid text representation" usually for enums
    if (error && error.code === '22P02' && (dbPayload.type === 'Training' || dbPayload.type === 'Social')) {
        log.warn('db migration: operation type not supported by db enum, falling back to non-combat', { operationType: dbPayload.type });
        dbPayload.type = 'Non-Combat';
        // We ensure is_training is true if it wasn't already, so the UI can still show it somewhat correctly
        if (opData.type === 'Training') dbPayload.is_training = true;

        const retry = await supabase.from('operations').insert(dbPayload).select(OP_INSERT_COLS).single();
        op = retry.data;
        error = retry.error;
    }

    // Fallback for DBs that haven't run v16-upgrade.sql.
    const errCode2 = (error as { code?: string } | null)?.code;
    if (error && (errCode2 === '42703' || errCode2 === 'PGRST204')
        && (dbPayload.location_text !== undefined || dbPayload.additional_location_texts !== undefined)) {
        log.warn('db migration: operations.location_text / additional_location_texts unavailable — retrying op create without them. run v16-upgrade.sql', { errCode: errCode2 });
        delete dbPayload.location_text;
        delete dbPayload.additional_location_texts;
        const retry = await supabase.from('operations').insert(dbPayload).select(OP_INSERT_COLS).single();
        op = retry.data;
        error = retry.error;
    }

    // Fallback for DBs that haven't run v16-upgrade.sql.
    const errCode3 = (error as { code?: string } | null)?.code;
    if (error && (errCode3 === '42703' || errCode3 === 'PGRST204') && dbPayload.discord_announcement_channel_id !== undefined) {
        log.warn('db migration: operations.discord_announcement_channel_id unavailable — retrying without. run v16-upgrade.sql', { errCode: errCode3 });
        delete dbPayload.discord_announcement_channel_id;
        delete dbPayload.discord_start_notice;
        const retry = await supabase.from('operations').insert(dbPayload).select(OP_INSERT_COLS).single();
        op = retry.data;
        error = retry.error;
    }

    if (internal.series && (error as { code?: string } | null)?.code === '23505') throw new OperationSeriesSeqTaken();
    handleSupabaseError({ error, message: 'Failed to create operation' });
    if (!op) throw new Error('Failed to create operation: no row returned');

    // The draft row exists from here. Whatever below fails takes it away again — discardNewDraft: this
    // org, still Planning, its children with it (ON DELETE CASCADE) — and the refusal stands alone: never
    // a half-made draft (one whose limiting markers were not written would be read past them), never a
    // second one when the caller tries again.
    let owner: ReturnType<typeof minifyUser>;
    try {
        if (orderRows.length > 0) await writeOperationOrderLinks(String(op.organization_id), String(op.id), orderRows);
        // Joint-op security gate: an operation that carries any sync-restricted
        // limiting marker must NOT be sharable as a Joint Operation. We enforce
        // this server-side in addition to the wizard's client-side check so that
        // direct API callers can't bypass it. Reject AFTER the row is created so
        // the response gives a precise error; the row is taken away by the catch
        // below since we don't run inside a transaction.
        if (opData.isJoint && Array.isArray(opData.markerIds) && opData.markerIds.length > 0) {
            const { data: restrictedMarkers, error: markerCheckErr } = await supabase
                .from('security_limiting_markers')
                .select('id, code')
                .in('id', opData.markerIds)
                .eq('sync_restricted', true);
            handleSupabaseError({ error: markerCheckErr, message: 'Failed to check limiting markers for joint sharing' });
            if (restrictedMarkers && restrictedMarkers.length > 0) {
                const codes = restrictedMarkers.map((m: { code: string }) => m.code).join(', ');
                const err = new Error(`Cannot share an operation as a Joint Operation when sync-restricted markers are attached: ${codes}.`) as Error & { code?: string };
                err.code = 'SYNC_RESTRICTED_MARKER_BLOCKS_JOINT';
                throw err;
            }
        }

        if (opData.markerIds && opData.markerIds.length > 0) {
            // Verify the supplied marker IDs all belong to this org — without it,
            // a caller could attach another tenant's marker definitions to their
            // own operation.
            const { data: validMarkers } = await supabase.from('security_limiting_markers')
                .select('id')
                .in('id', opData.markerIds)
                .eq('organization_id', opData.organizationId);
            if (!validMarkers || validMarkers.length !== opData.markerIds.length) {
                throw new Error('One or more limiting markers are not valid for this organization.');
            }
            const markers = opData.markerIds.map((mid: number) => ({ operation_id: op.id, marker_id: mid }));
            // A restriction that could not be written refuses the create: an operation without its
            // markers would be read by everyone they were meant to keep out.
            const { error: markerErr } = await supabase.from('operation_limiting_markers').insert(markers);
            handleSupabaseError({ error: markerErr, message: "Failed to save the operation's limiting markers" });
        }

        // Locations: the legacy operations.location_id column still carries the
        // primary, and operation_locations stores the full set including the
        // primary. Insert primary first (if present) plus any additional ids.
        const locationRows: { operation_id: string; location_id: number; is_primary: boolean }[] = [];
        if (opData.locationId) {
            locationRows.push({ operation_id: op.id, location_id: opData.locationId, is_primary: true });
        }
        if (Array.isArray(opData.additionalLocationIds)) {
            for (const lid of opData.additionalLocationIds) {
                if (!lid || lid === opData.locationId) continue; // de-dupe primary
                locationRows.push({ operation_id: op.id, location_id: lid, is_primary: false });
            }
        }
        if (locationRows.length > 0) {
            const { error: locErr } = await supabase.from('operation_locations').insert(locationRows);
            // Soft-fail: a missing operation_locations table (migration not yet
            // applied) shouldn't break op creation. Surface the warning in logs.
            if (locErr) log.warn('createOperation failed to insert operation_locations', { code: locErr.code });
        }

        // Add owner as leader. Ready state defaults to false — the commander
        // marks themselves ready at their discretion, same as everyone else.
        const { error: ownerRowErr } = await supabase.from('operation_participants').insert({
            operation_id: op.id,
            user_id: ownerId,
            is_ready: false,
            role_requested: 'Command',
            attendance_status: 'Registered'
        });
        handleSupabaseError({ error: ownerRowErr, message: 'Failed to put the commander on the operation' });

        // Invite allied orgs for joint operations
        if (opData.isJoint && opData.alliedOrgIds && opData.alliedOrgIds.length > 0) {
            // A partner that may not be asked takes the draft away (the catch below)
            for (const partnerId of new Set(opData.alliedOrgIds)) await inviteToOperation(op.id, partnerId);
        }

        // Phase tree seeding. The wizard sends EITHER `inlinePhases` (ad-hoc
        // tree built in the form) OR `templateId` (pick from saved templates).
        // Inline takes precedence — a user who picked a template and edited
        // the tree expects their edits to win. Soft-fail so a broken phase
        // payload doesn't kill the otherwise-valid op.
        if (opData.organizationId) {
            try {
                if (opData.inlinePhases && Array.isArray(opData.inlinePhases.phases) && opData.inlinePhases.phases.length > 0) {
                    const { instantiatePayloadOnOperation } = await import('./operation-templates.js');
                    await instantiatePayloadOnOperation(op.id, opData.inlinePhases, {
                        scheduledStart: opData.scheduledStart || null,
                    });
                } else if (opData.templateId) {
                    const { instantiateTemplateOnOperation } = await import('./operation-templates.js');
                    await instantiateTemplateOnOperation(opData.organizationId, op.id, opData.templateId, {
                        scheduledStart: opData.scheduledStart || null,
                    });
                }
            } catch (e: unknown) {
                // An instance is never short of what its series asked: all or nothing, and the next tick makes it.
                if (internal.series) throw e;
                log.warn('createOperation phase seeding failed', { err: e });
            }
        }

        await logOperationEntry(op.id, 'CREATE', 'Operation channel established.', ownerId);
        if (opData.isJoint || !internal.quiet) await broadcastOpChange(op.id, opData.organizationId);

        // Fetch user details for the return object. Org-scope the lookup (request-supplied
        // id → must be org-scoped, else getUserById returns the full cross-tenant profile)
        // and minify to the public projection — matching every other op read path
        // (toMiniUser), never shipping adminNotes/clearance/conduct/permissions/discordId.
        owner = minifyUser(await getUserById(ownerId, opData.organizationId as string));
    } catch (err) {
        const draftOrg = String(op.organization_id ?? opData.organizationId ?? '');
        if (draftOrg) await discardNewDraft(draftOrg, String(op.id));
        else log.error('create: the half-made draft has no org to be taken away in', { operationId: op.id });
        throw err;
    }
    const fallbackUser: User = {
        id: ownerId,
        name: 'Commander',
        avatarUrl: 'https://cdn.discordapp.com/embed/avatars/0.png',
        discordId: '',
        rsiHandle: 'Unknown',
        role: UserRole.Member,
        roleId: 2,
        reputation: 0,
        isDuty: true,
        permissions: [],
        createdAt: new Date().toISOString()
    };

    // Return constructed HydratedOperation
    const created = {
        id: op.id,
        name: op.name,
        ownerId: op.owner_id,
        organizationId: op.organization_id,
        status: op.status,
        type: op.type,
        description: op.description,
        tracksUec: op.tracks_uec,
        totalUec: op.total_uec,
        totalCosts: op.total_costs ?? 0,
        payoutMode: op.payout_mode || 'equal',
        createdAt: op.created_at,
        updatedAt: op.updated_at,
        activeStartTime: op.active_start_time,
        activeEndTime: op.active_end_time,
        isSpecial: op.is_special,
        joinCode: op.join_code,
        clearanceLevel: op.clearance_level,
        isTraining: op.is_training,
        maxParticipants: op.max_participants,
        unitId: op.unit_id,
        limitingMarkers: [],
        owner: owner || fallbackUser,
        unit: undefined,
        location: undefined,
        participants: [],
        log: [],
        // Joint operations defaults
        isJoint: op.is_joint || false,
        situation: op.situation || undefined,
        roe: op.roe || undefined,
        commanderNotes: op.commander_notes || undefined,
        commsPlan: op.comms_plan || [],
        liveStatus: op.live_status || undefined,
        alliedOrgs: [],
        phases: [],
        scheduleEntries: [],
        tasks: [],
        commandNodes: [],
        boardElements: [],
        logistics: [],
        aarEntries: [],
    } as HydratedOperation;
    // The writer is sent the order as they may read it, never the stored tokens.
    await projectOperationTexts(writer, [created]);
    return announcementChannel.notDiscord ? { ...created, announcementNotice: ANNOUNCEMENT_CHANNEL_NOT_DISCORD_WORDS } : created;
}

/**
 * The full operation, read in its HOST org.
 *
 * `user` is the viewer and the projection (lib/operations/projection.ts); each element's hull and
 * status, the RUN deputies, the viewer's flags and, on a Concluded operation, the debrief written
 * from the seat log. Without a `user` there is no projection: server-internal callers only.
 */
export async function getFullOperationDetails(operationId: string, hostOrgId: string, user?: User | null): Promise<HydratedOperation | OperationStub | null> {
    if (!hostOrgId) throw new Error('getFullOperationDetails: hostOrgId is required');
    const { data, error } = await supabase.from('operations').select(`
            ${OP_COLS}, ${OP_DETAIL_TEXT_COLS}, closed_hulls, split_basis,
            owner:users!operations_owner_id_fkey(id, name, avatar_url, role_id),
            participants:operation_participants(${OP_LIST_PARTICIPANT_COLS}, user:users!operation_participants_user_id_fkey(id, name, avatar_url, role_id, organization_id, rank:ranks(name, icon_url))),
            log:operation_log_entries(${OP_LOG_COLS}, author:users!operation_log_entries_author_id_fkey(id, name, avatar_url)),
            limiting_markers:operation_limiting_markers(marker:security_limiting_markers(${OP_MARKER_COLS})),
            unit:units(${OP_LIST_UNIT_COLS}),
            location:locations!operations_location_id_fkey(${OP_LOCATION_COLS}),
            allied_orgs:operation_federated_orgs(id, operation_id, peer_id, accepted, invited_at, accepted_at, partner:alliance_peers(label)),
            series:operation_series!operations_series_fkey(${OP_SERIES_COLS})
        `).eq('id', operationId)
        .eq('organization_id', hostOrgId)
        // Bound the log embed, newest first so the cap sheds the oldest entries; toHydratedOperation re-sorts
        // ascending for the timeline. The detail is the one read that carries the log (OPS_LIST_SELECT).
        .order('created_at', { ascending: false, referencedTable: 'log' })
        .limit(OP_LOG_EMBED_LIMIT, { referencedTable: 'log' })
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to get operation details' });
    if (!data) return null;

    // The viewer's verdict BEFORE any child is read: a hidden or stubbed operation reads nothing more.
    const head = toHydratedOperation(data as unknown as Parameters<typeof toHydratedOperation>[0]);
    let flags: OperationViewerFlags | null = null;
    if (user) {
        const viewer = user as OpsViewer;
        flags = (await viewerFlagsFor([head], viewer)).get(head.id) as OperationViewerFlags;
        const verdict = projectOperationForViewer(head, viewer, flags);
        if (!verdict || isOperationStub(verdict)) return verdict;
    }

    // The deputies (names only). A read that failed is `runDeputiesUnavailable`: its empty list would read as "no
    // deputies" — the header naming the commander alone, Administer offering a sixth.
    const readDeputies = async (): Promise<{ list: Awaited<ReturnType<typeof listRunDeputies>>; failed: boolean }> => {
        try {
            return { list: await listRunDeputies(hostOrgId, operationId), failed: false };
        } catch (err) {
            log.warn('operation detail: the deputies could not be read', { operationId, err });
            return { list: [], failed: true };
        }
    };

    // A Concluded operation's debrief parts start in the children's wave too: the seat log, the comms record and the split's
    // basis read only the head and the viewer, never a child or each other, so a historic operation opens in the waves of a
    // live one. Each is the read the debrief made after the children, behind the same gates (the verdict above; the comms
    // record and the split for a reader in the host org, the split for an operation that tracks money), and each fails where
    // it did: the seat log in getOperationDebrief (facts withheld), the comms record below (`onTheNet` null), the split in
    // readSplitBasis (`unread`, never a throw). None is awaited before the children, so a rejection is held (`.catch`) until
    // its own await reads it.
    const concluded = head.status === OperationStatus.Concluded;
    const readerOrg = user ? ((user as OpsViewer).organizationId ?? null) : hostOrgId;
    const seatLogRead = concluded ? readSeatLog(hostOrgId, head.id) : undefined;
    seatLogRead?.catch(() => undefined);
    // "On the net", the operation's comms record (copied at conclude, never swept), for a reader in the host org only (an ally's
    // reader gets none; the lines name the host's members and its calls' words).
    const commsRecordRead = concluded && readerOrg === hostOrgId
        ? readOperationCommsRecord(hostOrgId, head.id).then((record) => ({ record, err: null }), (err: unknown) => ({ record: null, err }))
        : null;
    // 041: what its split is worked out on, beside the debrief (lib/db/splitBasis.ts): a settled op's kept basis, never
    // today's settings; an unsettled one's from the settings, the seats and the hulls the close recorded; `unread` when
    // any of that failed. The projection keys it for the host and the mirror carries none, so it is read only for an op
    // that tracks money and a reader in the host org.
    const raw = data as { payout_mode?: string | null; split_basis?: unknown; closed_hulls?: unknown };
    const splitBasisRead = concluded && head.tracksUec !== false && readerOrg === hostOrgId ? readSplitBasis(hostOrgId, {
        id: head.id,
        status: head.status ?? null,
        payoutMode: raw.payout_mode ?? null,
        settledAt: head.settledAt ?? null,
        splitBasis: raw.split_basis ?? null,
        closedHulls: raw.closed_hulls ?? null,
        activeStartTime: head.activeStartTime ?? null,
        activeEndTime: head.activeEndTime ?? null,
        closedSpans: head.closedSpans ?? [],
        debriefLocksAt: head.debriefLocksAt ?? null,
    }, head.participants.map((p) => p.userId)) : null;
    splitBasisRead?.catch(() => undefined);

    // Fetch sub-resources in parallel, in ONE wave with every other read that needs only the head (the answers, the
    // deputies and the allies' profiles joined it). Every child is capped at OP_CHILD_LIMIT: these are per-operation
    // collections a permitted member can grow by writing, and the detail view is re-fetched on realtime
    // operation_update. safeFetch keeps a not-yet-migrated child from failing the record; none of them carries a count
    // or a "complete" claim.
    const [phases, scheduleEntries, tasks, commandNodes, boardElements, logistics, aarEntries, additionalLocations, shipSlots, slotAssignments, storedIntents, deputies] = await Promise.all([
        safeFetch(supabase.from('operation_phases').select('id, operation_id, name, description, phase_type, sort_order, status, color, created_at').eq('operation_id', operationId).order('sort_order').limit(OP_CHILD_LIMIT), [], 'phases'),
        safeFetch(supabase.from('operation_schedule_entries').select('id, operation_id, label, scheduled_time, phase_id, notes, sort_order, created_at, status').eq('operation_id', operationId).order('sort_order').limit(OP_CHILD_LIMIT), [], 'schedule'),
        safeFetch(supabase.from('operation_tasks').select(`id, operation_id, title, description, task_type, assigned_unit_id, assigned_user_id, phase_id, status, priority, sort_order, created_at, assigned_user:users!operation_tasks_assigned_user_id_fkey(id, name, avatar_url, role_id), assigned_unit:units!operation_tasks_assigned_unit_id_fkey(${OP_LIST_UNIT_COLS})`).eq('operation_id', operationId).order('sort_order').limit(OP_CHILD_LIMIT), [], 'tasks'),
        safeFetch(supabase.from('operation_command_nodes').select(`id, operation_id, parent_id, label, node_type, assigned_user_id, assigned_unit_id, pos_x, pos_y, color, icon, sort_order, created_at, fleet_group_id, live_status, assigned_user:users!operation_command_nodes_assigned_user_id_fkey(id, name, avatar_url, role_id), assigned_unit:units!operation_command_nodes_assigned_unit_id_fkey(${OP_LIST_UNIT_COLS})`).eq('operation_id', operationId).order('sort_order').limit(OP_CHILD_LIMIT), [], 'command_nodes'),
        // The board's marks: a NULL fallback: [] drew "Nothing on the board yet" and let a planner draw over a board
        // nobody could read. A failure is `boardElementsUnavailable`.
        safeFetch(supabase.from('operation_board_elements').select('id, operation_id, element_type, label, pos_x, pos_y, width, height, rotation, color, data, layer, sort_order, created_at').eq('operation_id', operationId).order('layer').order('sort_order').limit(OP_CHILD_LIMIT), null as SeatReadRows, 'board'),
        safeFetch(supabase.from('operation_logistics').select('id, operation_id, item_name, quantity_needed, quantity_fulfilled, fulfilled_by_org_id, fulfilled_by_user_id, category, status, notes, created_at').eq('operation_id', operationId).order('created_at').limit(OP_CHILD_LIMIT), [], 'logistics'),
        // The debrief's entries: a NULL fallback like the seats' — [] would read as "no contributions, no
        // actions" when the read failed. A failure is `aarEntriesUnavailable`.
        safeFetch(supabase.from('operation_aar_entries').select(`${OP_AAR_COLS}, author:users!operation_aar_entries_author_id_fkey(id, name, avatar_url, role_id), assignee:users!operation_aar_entries_assignee_id_fkey(id, name, avatar_url, role_id)`).eq('operation_id', operationId).order('created_at').limit(OP_CHILD_LIMIT), null as SeatReadRows, 'aar'),
        // operation_locations: junction with the locations row hydrated. Soft-fails
        // if the table doesn't exist (migration not yet applied) → empty array.
        safeFetch(supabase.from('operation_locations').select(`is_primary, location:locations(${OP_LOCATION_COLS})`).eq('operation_id', operationId).limit(OP_CHILD_LIMIT), [], 'locations'),
        // Ship slots + seat assignments. `.order('id')` is a deliberate tie-break: every ship created between
        // and the merge fix has sort_order = 0. Their fallback is NULL, not []: safeFetch hands back the
        // fallback on any error, and [] would draw every seat Open, or the board "No seats yet", for "could
        // not tell". A failure is `seatsUnavailable`.
        safeFetch(supabase.from('operation_ship_slots').select(`${SHIP_SLOT_COLS}, ship:platform_ships(id, name, image_url)`).eq('operation_id', operationId).order('sort_order').order('id').limit(OP_CHILD_LIMIT), null as SeatReadRows, 'ship_slots'),
        safeFetch(supabase.from('operation_slot_assignments').select(`${SLOT_ASSIGNMENT_COLS}, applicant:users!operation_slot_assignments_user_id_fkey(id, name, avatar_url, role_id, organization_id)`).eq('operation_id', operationId).limit(OP_CHILD_LIMIT), null as SeatReadRows, 'slot_assignments'),
        // The rework (021): the Maybe / Can't answers. NULL = unreadable.
        readStoredIntents(hostOrgId, operationId),
        readDeputies(),
    ]);
    // Each open ask's asker org (an ally's officer sees only their own org's asks); read off the embed, then dropped.
    const askerOrgOf = new Map<number, string | null>();
    for (const a of ((slotAssignments ?? []) as Array<{ id: number; status?: string; applicant?: { organization_id?: string | null } | null }>)) {
        if (a.status === 'applied') askerOrgOf.set(Number(a.id), a.applicant?.organization_id ?? null);
        if (a.applicant) delete a.applicant.organization_id;
    }
    const seatsUnavailable = shipSlots === null || slotAssignments === null;

    // Nest seat assignments under their slot for the hydrated shape.
    const assignmentsBySlot = new Map<number, unknown[]>();
    for (const a of ((slotAssignments ?? []) as Array<{ slot_id: number }>)) {
        const list = assignmentsBySlot.get(a.slot_id) || [];
        list.push(a);
        assignmentsBySlot.set(a.slot_id, list);
    }
    // Unreadable seats leave no seats on the record (the client says it could not load them, never "all open").
    const shipSlotsHydrated = (seatsUnavailable ? [] : (shipSlots as Array<{ id: number }>)).map((s) => ({
        ...s,
        assignments: assignmentsBySlot.get(s.id) || [],
    }));

    const enriched = {
        ...data,
        phases,
        schedule_entries: scheduleEntries,
        tasks,
        command_nodes: commandNodes,
        board_elements: boardElements ?? [],
        logistics,
        aar_entries: aarEntries ?? [],
        operation_locations: additionalLocations,
        ship_slots: shipSlotsHydrated,
    };
    const hydrated = toHydratedOperation(enriched as unknown as Parameters<typeof toHydratedOperation>[0]);
    if (seatsUnavailable) hydrated.seatsUnavailable = true;
    if (aarEntries === null) hydrated.aarEntriesUnavailable = true;
    if (boardElements === null) hydrated.boardElementsUnavailable = true;

    // Each element's hull, from its booking: one read for the operation, unknown on a failure.
    const hulls = await hullsForSlots(hostOrgId, ((seatsUnavailable ? [] : shipSlots) as Array<{ id: number; fleet_booking_id?: string | null }>)
        .map((s) => ({ id: s.id, fleetBookingId: s.fleet_booking_id ?? null })));
    for (const slot of hydrated.shipSlots ?? []) {
        if (hulls.has(slot.id)) slot.hull = hulls.get(slot.id) ?? null;
    }

    // The deputies (read in the wave above), and the debrief of a Concluded operation (from the seat log, read since the
    // children's wave).
    hydrated.runDeputies = deputies.list;
    if (deputies.failed) hydrated.runDeputiesUnavailable = true;
    if (hydrated.status === OperationStatus.Concluded) {
        hydrated.debrief = await getOperationDebrief(hostOrgId, {
            id: hydrated.id,
            status: hydrated.status,
            activeStartTime: hydrated.activeStartTime ?? null,
            activeEndTime: hydrated.activeEndTime ?? null,
            closedSpans: hydrated.closedSpans ?? [],
            debriefLocksAt: hydrated.debriefLocksAt ?? null,
            participants: hydrated.participants.map((p) => ({ userId: p.userId, timeJoined: p.timeJoined })),
            slots: (hydrated.shipSlots ?? []).map((s) => ({ id: s.id, label: s.label, parentSlotId: s.parentSlotId })),
            phases: (hydrated.phases ?? []).map((p) => ({ status: p.status })),
            // The seats held now, from this read (the seat log vouches only if it saw every one claimed);
            // unknown when the seats could not be read.
            holds: seatsUnavailable ? null : ((slotAssignments ?? []) as Array<{ user_id?: number | null; slot_id?: number | null; status?: string }>)
                .filter((a) => a.status === 'assigned')
                .map((a) => ({ userId: a.user_id == null ? null : Number(a.user_id), slotId: a.slot_id == null ? null : Number(a.slot_id) })),
        }, undefined, seatLogRead);
        // The comms record (started above): a failed read is null, never an empty record; voice is no attendance, so
        // nothing here touches the marks.
        if (commsRecordRead) {
            const { record, err } = await commsRecordRead;
            if (record) {
                hydrated.debrief.onTheNet = record.lines;
                // More than the debrief reads: said on screen, never drawn as the whole night.
                if (record.cut) hydrated.debrief.onTheNetCut = true;
            } else {
                log.warn('operation detail: the comms record could not be read', { operationId, err });
                hydrated.debrief.onTheNet = null;
            }
        }
        if (splitBasisRead) hydrated.splitBasis = await splitBasisRead;
    }

    if (!user || !flags) return hydrated;
    const projected = projectOperationForViewer(hydrated, user as OpsViewer, flags);
    if (!projected || isOperationStub(projected)) return projected;

    // Open seat requests (Ask-first seats) are the staff's and the deputies' to answer, and an ally's officer's for
    // their OWN org's members: anyone else sees held seats and their own request.
    if (!flags.staff && !flags.deputy) {
        const ownOrg = flags.allyOfficer ? (user as OpsViewer).organizationId ?? null : null;
        for (const slot of projected.shipSlots ?? []) {
            slot.assignments = slot.assignments.filter((a) => a.status !== 'applied' || a.userId === user.id
                || (ownOrg !== null && askerOrgOf.get(a.id) === ownOrg));
        }
    }
    // The answers: the counts to everyone who reads the operation in full, who said what to the staff only.
    const rosterIds = projected.participants.map((p) => p.userId);
    if (storedIntents === null) {
        projected.intentsUnavailable = true;
        if (flags.onRoster) projected.myIntent = 'in';
    } else {
        projected.intents = summariseIntents(rosterIds, storedIntents, flags.staff);
        projected.myIntent = flags.onRoster ? 'in' : (storedIntents.find((s) => s.userId === user.id)?.intent ?? null);
    }
    // The order's and the debrief's texts as this reader may read them, never the stored tokens.
    await projectOperationTexts(user as unknown as WikiViewerCtx & { organizationId?: string | null }, [projected]);
    // Every person of another org as their guest (the roster, seats, asks, tasks, command roles, deputies, answers, the
    // log, the debrief), and an operation another org hosts as its mirror; null to an ally's Client.
    const read = await projectOperationForReader(user as OpsViewer, projected);
    if (read && read.isJoint) {
        read.fromPartners = await guestsOn(operationId).catch((err: unknown) => {
            log.warn('operation detail: the partners\' people could not be read', { operationId, err });
            return null;
        });
    }
    return read;
}

/** The seats read's head: what the verdict, the stub and the guest projection read, nothing more. */
const OP_SEATS_HEAD_COLS = 'id, organization_id, type, status, is_special, clearance_level, owner_id, scheduled_start, scheduled_end';

/** The seats read's head in this org and its verdict for this viewer, before any child is read (null: no such operation here). */
async function seatsReadHead(operationId: string, hostOrgId: string, user: User) {
    const { data, error } = await supabase.from('operations').select(`
            ${OP_SEATS_HEAD_COLS},
            participants:operation_participants(user_id, user:users!operation_participants_user_id_fkey(id, role_id, organization_id)),
            limiting_markers:operation_limiting_markers(marker:security_limiting_markers(${OP_MARKER_COLS}))
        `).eq('id', operationId)
        .eq('organization_id', hostOrgId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to get the operation seats' });
    if (!data) return null;
    const viewer = user as OpsViewer;
    const head = toHydratedOperation(data as unknown as Parameters<typeof toHydratedOperation>[0]);
    const flags = (await viewerFlagsFor([head], viewer)).get(head.id) as OperationViewerFlags;
    return { data: data as unknown as Record<string, unknown>, viewer, flags, verdict: projectOperationForViewer(head, viewer, flags) };
}

/**
 * Whether this viewer reads the operation in full (not hidden, not the PIN stub), from the seats read's head and verdict
 * alone, no child read. Fleet readiness asks it when no seat is read (the Academy off or unread): Free's rule for the
 * operation's own bookings follows the viewer's reading of it, never the Academy's switch.
 */
export async function readsOperationInFull(operationId: string, hostOrgId: string, user: User): Promise<boolean> {
    if (!hostOrgId) throw new Error('readsOperationInFull: hostOrgId is required');
    const read = await seatsReadHead(operationId, hostOrgId, user);
    return !!read?.verdict && !isOperationStub(read.verdict);
}

/**
 * An operation's seats as this viewer reads them, for Fleet readiness' test 4 alone (lib/db/fleetReadiness.ts). The head
 * and the verdict as getFullOperationDetails decides them, before any child is read (null when hidden, the stub for a PIN
 * operation off the roster); then the slots, the HELD seats only and each element's hull; then the guest projection
 * WITHOUT the guests' certificates (`certificates: false`): an ally's member is their guest key and label, and nothing of
 * their org's Academy is read. No log, phases, tasks, board, logistics, debrief, deputies, answers or texts. Seats that
 * could not be read are `seatsUnavailable`; each list stops at OP_CHILD_LIMIT, so a list at the cap may be cut (the
 * caller says unavailable).
 */
export async function getOperationSeatsForReader(operationId: string, hostOrgId: string, user: User): Promise<HydratedOperation | OperationStub | null> {
    if (!hostOrgId) throw new Error('getOperationSeatsForReader: hostOrgId is required');
    const read = await seatsReadHead(operationId, hostOrgId, user);
    if (!read) return null;
    const { data, viewer, flags, verdict } = read;
    if (!verdict || isOperationStub(verdict)) return verdict;

    const [shipSlots, held] = await Promise.all([
        safeFetch(supabase.from('operation_ship_slots').select(SHIP_SLOT_COLS).eq('operation_id', operationId).order('sort_order').order('id').limit(OP_CHILD_LIMIT), null as SeatReadRows, 'ship_slots'),
        safeFetch(supabase.from('operation_slot_assignments').select(`${SLOT_ASSIGNMENT_COLS}, applicant:users!operation_slot_assignments_user_id_fkey(id, role_id)`)
            .eq('operation_id', operationId).eq('status', 'assigned').order('id', { ascending: true }).limit(OP_CHILD_LIMIT), null as SeatReadRows, 'slot_assignments'),
    ]);
    const seatsUnavailable = shipSlots === null || held === null;
    const bySlot = new Map<number, unknown[]>();
    for (const a of ((held ?? []) as Array<{ slot_id: number }>)) bySlot.set(a.slot_id, [...(bySlot.get(a.slot_id) ?? []), a]);
    const slots = (seatsUnavailable ? [] : shipSlots) as Array<{ id: number; fleet_booking_id?: string | null }>;
    const hydrated = toHydratedOperation({ ...data, ship_slots: slots.map((s) => ({ ...s, assignments: bySlot.get(s.id) ?? [] })) } as unknown as Parameters<typeof toHydratedOperation>[0]);
    if (seatsUnavailable) hydrated.seatsUnavailable = true;
    const hulls = await hullsForSlots(hostOrgId, slots.map((s) => ({ id: s.id, fleetBookingId: s.fleet_booking_id ?? null })));
    for (const slot of hydrated.shipSlots ?? []) {
        if (hulls.has(slot.id)) slot.hull = hulls.get(slot.id) ?? null;
    }
    const projected = projectOperationForViewer(hydrated, viewer, flags);
    if (!projected || isOperationStub(projected)) return projected;
    return projectOperationForReader(viewer, projected, { certificates: false });
}

/** A detail child read (the seats, the debrief's entries): its rows, or null when it failed. */
type SeatReadRows = Array<Record<string, unknown>> | null;

export async function deleteOperation(
    operationId: string, userId: number, organizationId?: string,
    /** A stop read its list once. Only an instance still pre-live, not started and not changed by hand goes; 0 rows refuses in words. */
    opts: { seriesStop?: boolean } = {},
) {
    if (!organizationId) throw new Error('deleteOperation: organizationId is required');

    // The open seat requests are read BEFORE the delete (the cascade takes their rows) and resolved after it, only
    // when this org's delete removed the operation. A failed read refuses the delete: owed work that nobody could
    // ever resolve again would be left on somebody's badge.
    const openAsks = await readOpenAsks(operationId);
    // Its Discord channel's comms log lines go before it does (once it is gone their key no longer says whose they were, and a
    // classified operation's would reach every reader). A failed removal refuses the delete.
    await forgetOperationDiscordLines(organizationId, operationId);
    // Partners are told while it can still be read who they are
    if (!opts.seriesStop) await opChanged(operationId, 'gone');

    const target = supabase.from('operations').delete()
        .eq('id', operationId)
        .eq('organization_id', organizationId);
    const { data: deletedRows, error = null } = await (opts.seriesStop
        ? target.in('status', [OperationStatus.Planning, OperationStatus.Scheduled]).is('active_start_time', null).is('series_detached_at', null)
        : target).select('id');
    handleSupabaseError({ error, message: 'Failed to delete operation' });
    cache.invalidatePrefix(`verifyOpAccess:${operationId}::`);
    if (opts.seriesStop && ((deletedRows ?? []) as unknown[]).length === 0) throw new Error(SERIES_WORDS.moved);

    // A deleted operation frees its hulls. Only for a row THIS org's delete removed, keyed on the
    // stored id. Best-effort: the operation is already gone, and a hold left behind stays visible
    // to the hull's owner, who can cancel it.
    const deleted = ((deletedRows ?? []) as Array<{ id: string }>)[0];
    if (deleted) {
        // Its order's and its debrief's link rows go with it. Best-effort, logged: the operation is gone, and a row left
        // behind names an operation no reader resolves (Linked from drops it uncounted).
        await clearOperationLinks(organizationId, deleted.id)
            .catch((err: unknown) => log.error('the deleted operation\'s link rows could not be cleared', { organizationId, operationId: deleted.id, err }));
        await closeOperationAsks(organizationId, deleted.id, 'purged', openAsks);
        try {
            await releaseOperationBookings(organizationId, deleted.id, 'operation_deleted', userId);
        } catch (err) {
            log.error('cancelling hull bookings failed after operation delete', { organizationId, operationId: deleted.id, err });
        }
        // Signalled only when this delete removed the row: one that matched nothing (another delete won) changed nothing. The row
        // is gone, so nothing could open it: `{}`, with no read.
        await broadcastOperationGone([organizationId]);
    }
}

/** The longest location text an operation stores. The catalogue's longest path is 71 characters. */
export const OP_LOCATION_TEXT_MAX = 200;

/**
 * One operation location as stored in `location_text` / `additional_location_texts`: trimmed,
 * null when blank, refused when it carries a NUL (Postgres text cannot hold one) or runs past
 * OP_LOCATION_TEXT_MAX. Shared by create and update so the two paths store the same shape.
 */
export function normalizeOpLocationText(value: unknown): string | null {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string') throw new Error('Location must be text.');
    const text = value.trim();
    if (text === '') return null;
    if (text.includes('\u0000')) throw new Error("Location can't contain that character.");
    if (text.length > OP_LOCATION_TEXT_MAX) throw new Error(`Location must be ${OP_LOCATION_TEXT_MAX} characters or fewer.`);
    return text;
}

/** The secondary locations: each one normalised, blanks and non-strings dropped. */
export function normalizeOpLocationTexts(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    const out: string[] = [];
    for (const item of value) {
        if (typeof item !== 'string') continue;
        const text = normalizeOpLocationText(item);
        if (text !== null) out.push(text);
    }
    return out;
}

// ---------------------------------------------------------------------------
// A settled operation
// ---------------------------------------------------------------------------
// Settling writes the op's take, costs and payouts to the treasury as ledger rows
// (finance:settle_operation, lib/db/settlement.ts; never an operation:* action, so the op-owner
// bypass cannot reach it). From then on the op's money is the desk's. The 010 trigger
// private.operations_settlement_guard refuses any change to a settled op's money and close columns
// with P0001 `operation_settled`; the roster and split writes it cannot see (they write
// operation_participants) are refused here before they are made. Either way the caller gets the
// same words, never a Postgres message.

export const OPERATION_SETTLED_MESSAGE = 'This operation is settled. Its money is on the treasury desk.';

function operationSettledDenial(operationId: string): RenderableDenial {
    return new RenderableDenial(OPERATION_SETTLED_MESSAGE, {
        auditEvent: 'operations.settled.write_refused',
        outcome: 'refused',
        clientCode: 'OPERATION_SETTLED',
        httpStatus: 409,
        fields: { operationId },
    });
}

type PgErrorLike = { code?: string; message?: string } | null | undefined;

/** The 010 trigger's refusal of a write to a settled operation. */
export function isOperationSettledError(error: PgErrorLike): boolean {
    return !!error && error.code === 'P0001' && /operation_settled/.test(error.message ?? '');
}

/** Turn the trigger's refusal into the settled words; any other error is left to the caller. */
function throwIfOperationSettled(error: PgErrorLike, operationId: string): void {
    if (isOperationSettledError(error)) throw operationSettledDenial(operationId);
}

/**
 * Refuse a roster or split write on a settled operation: join, leave, add or remove a participant,
 * a seat assignment that adds one, and the custom split. `hostOrgId` is the op's own org (from
 * verifyOperationAccess), so an allied caller is checked against the host's row. Fails closed: a
 * read error throws, and an op that is not there is not written to.
 */
async function assertOperationNotSettled(operationId: string, hostOrgId: string, fnName: string): Promise<void> {
    const { data, error } = await supabase.from('operations')
        .select('settled_at')
        .eq('id', operationId)
        .eq('organization_id', hostOrgId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to load operation' });
    if (!data) {
        throw new SecurityDenial('Operation not found or access denied.', {
            auditEvent: 'authz.not_found.denied',
            fields: { fnName, operationId, hostOrgId },
        });
    }
    if ((data as { settled_at?: string | null }).settled_at) throw operationSettledDenial(operationId);
}

/** An op's aUEC take or cost: a positive whole number the ledger can hold exactly. */
const isPositiveAuec = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;

const isOperationCostCategory = (v: unknown): v is OperationCostCategory =>
    typeof v === 'string' && Object.prototype.hasOwnProperty.call(OP_COST_TO_LEDGER_CATEGORY, v);

const AUEC_AMOUNT_WORDS = 'Enter a whole number of aUEC above zero.';
export const UNTRACKED_MONEY_WORDS = "This operation doesn't track aUEC.";

/**
 * Before a take or a cost is written: the operation must track aUEC (lib/settlementPlan.ts operationHasMoney, the one
 * money rule: figures on an untracked operation are never settled, listed or kept for settling, so none is written;
 * the debrief offers Record take only on a tracked one). Answers whether it is concluded and not settled, the state in
 * which a new figure changes the treasury's ready-to-settle list.
 */
async function assertTracksMoney(operationId: string, hostOrgId: string): Promise<{ awaitsSettling: boolean }> {
    const { data, error } = await supabase.from('operations')
        .select('tracks_uec, status, settled_at')
        .eq('id', operationId)
        .eq('organization_id', hostOrgId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the operation' });
    if (!data || data.tracks_uec !== true) throw new Error(UNTRACKED_MONEY_WORDS);
    return { awaitsSettling: data.status === OperationStatus.Concluded && !data.settled_at };
}

/** Whether the operation tracks aUEC. A failed read throws. */
export async function operationTracksMoney(operationId: string, hostOrgId: string): Promise<boolean> {
    const { data, error } = await supabase.from('operations')
        .select('tracks_uec')
        .eq('id', operationId)
        .eq('organization_id', hostOrgId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the operation' });
    return (data as { tracks_uec?: boolean | null } | null)?.tracks_uec === true;
}

/**
 * A take or cost written on a concluded, unsettled operation can put it on (or change its row in) the treasury's
 * ready-to-settle list. Id-free signal on the staff channel; the client refetches only for finance:manage holders,
 * through the permission-gated read (Security rule 4).
 */
const signalReadyToSettle = (hostOrgId: string): Promise<void> => broadcastToOrg(hostOrgId, 'finances:ready_update', {});

/** What moved a payout after it was marked paid by hand: the op log's words, once the move saved and when it did not. */
const PAYOUT_MOVES = Object.freeze({
    take: { done: 'the take changed', failed: 'a change to the take did not save' },
    cost: { done: 'a cost was recorded', failed: 'a cost did not save' },
    split: { done: 'the split changed', failed: 'a change to the split did not save' },
    shares: { done: 'the shares changed', failed: 'a change to the shares did not save' },
    roster: { done: 'the roster changed', failed: 'a change to the roster did not save' },
    reopen: { done: 'the operation was reopened', failed: 'a reopen did not save' },
    settings: { done: 'the operations settings changed', failed: 'a change to the operations settings did not save' },
});
export type PayoutMove = keyof typeof PAYOUT_MOVES;

const namesWords = (names: readonly string[]): string => (names.length < 2
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/**
 * The op log's line when a move of the payouts takes the paid marks set by hand: whose and which move, so who had been paid
 * by hand is never lost. `saved` false: the move's write failed after the marks were taken. The tests import it.
 */
export const PAYOUT_MARKS_TAKEN_WORDS = (names: readonly string[], move: PayoutMove, saved = true): string => {
    const who = `${namesWords(names)} ${names.length === 1 ? 'is' : 'are'} no longer marked paid by hand`;
    return saved
        ? `${who}: ${PAYOUT_MOVES[move].done}. Mark them again once they are paid.`
        : `${who}: ${PAYOUT_MOVES[move].failed}. Mark them again if their payouts stand.`;
};

/** Whose paid marks a move took, by operation. */
type MarksTaken = Array<{ operationId: string; userId: number }>;

/**
 * Before a settlement every stamp on an operation's roster is a hand mark (the ledger trigger mirrors only a settlement's
 * payouts), so the marks are taken only on an operation of this org that is not settled: a settled one's stamps are the desk's.
 */
async function unsettledOperation(hostOrgId: string, operationId: string): Promise<boolean> {
    const { data: op, error } = await supabase.from('operations')
        .select('settled_at')
        .eq('id', operationId)
        .eq('organization_id', hostOrgId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the operation' });
    return !!op && !(op as { settled_at?: string | null }).settled_at;
}

/** Whether the member is on the operation's roster now (the operation already checked in the caller's org). A failed read throws. */
async function onRoster(operationId: string, userId: number): Promise<boolean> {
    const { data, error } = await supabase.from('operation_participants')
        .select('user_id')
        .eq('operation_id', operationId)
        .eq('user_id', userId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the roster' });
    return data !== null && data !== undefined;
}

/** The most paid marks one group of operations (at most IN_LIST_CHUNK) may hold in the read that finds them; past it, refused. */
const PAYOUT_MARKS_READ_CAP = 100_000;

/**
 * Takes every paid mark set by hand on `operationIds` (the caller's, of its org and unsettled), both columns. The marks are
 * read first, exactly, an IN_LIST_CHUNK of operations at a time; then each operation's are cleared by member id, at most
 * IN_LIST_CHUNK a write, so no write can clear a mark it does not name back. Adds whose to `into` as each write lands, so a
 * failure partway still knows what it took. Throws on a failed read or write.
 */
async function clearPayoutMarks(operationIds: readonly string[], into: MarksTaken): Promise<void> {
    for (const chunk of chunksOf([...operationIds], IN_LIST_CHUNK)) {
        const marks = await readExactly<{ operation_id: string; user_id: number }>(
            'the payouts marked paid by hand', PAYOUT_MARKS_READ_CAP,
            () => supabase.from('operation_participants')
                .select('user_id', { count: 'exact', head: true })
                .in('operation_id', chunk)
                .not('payout_paid_at', 'is', null),
            (from, to) => supabase.from('operation_participants')
                .select('operation_id, user_id')
                .in('operation_id', chunk)
                .not('payout_paid_at', 'is', null)
                .order('operation_id', { ascending: true })
                .order('user_id', { ascending: true })
                .range(from, to),
        );
        const byOp = new Map<string, number[]>();
        for (const m of marks) byOp.set(m.operation_id, [...(byOp.get(m.operation_id) ?? []), m.user_id]);
        for (const [operationId, userIds] of byOp) {
            for (const ids of chunksOf(userIds, IN_LIST_CHUNK)) {
                const { data, error } = await supabase.from('operation_participants')
                    .update({ payout_paid_at: null, payout_paid_by: null })
                    .eq('operation_id', operationId)
                    .in('user_id', ids)
                    .not('payout_paid_at', 'is', null)
                    .select('operation_id, user_id');
                handleSupabaseError({ error, message: 'Failed to clear the paid marks' });
                for (const r of (data ?? []) as Array<{ operation_id: string; user_id: number }>) into.push({ operationId: r.operation_id, userId: r.user_id });
            }
        }
    }
}

/**
 * One op-log line on each operation in `taken`, naming whose marks were taken and by which move (PAYOUT_MARKS_TAKEN_WORDS).
 * Never throws: the marks are already gone, so a line that cannot be written is logged with the member ids instead.
 * Answers the operations it named.
 */
async function recordMarksTaken(hostOrgId: string, taken: MarksTaken, actorId: number, move: PayoutMove, saved: boolean): Promise<string[]> {
    const byOp = new Map<string, number[]>();
    for (const t of taken) {
        const ids = byOp.get(t.operationId) ?? [];
        if (!ids.includes(t.userId)) ids.push(t.userId);
        byOp.set(t.operationId, ids);
    }
    const names = new Map<number, string>();
    for (const [operationId, userIds] of byOp) {
        userIds.sort((a, b) => a - b);
        try {
            const unnamed = userIds.filter((id) => !names.has(id));
            const read = await Promise.all(unnamed.map((id) => getUserById(id, hostOrgId)));
            unnamed.forEach((id, i) => names.set(id, read[i]?.name || 'Unknown'));
            await logOperationEntry(operationId, 'SETTLEMENT', PAYOUT_MARKS_TAKEN_WORDS(userIds.map((id) => names.get(id) as string), move, saved), actorId);
        } catch (err) {
            log.error('paid marks: the line naming whose marks were taken could not be written', { organizationId: hostOrgId, operationId, userIds, move, err });
        }
    }
    return [...byOp.keys()];
}

/**
 * A paid mark set by hand (setParticipantPayoutPaid) vouches for a payout as it stood when it was marked. A move of what is owed
 * on one operation (the take, a cost, the split, the shares, the roster, a reopen) takes the paid marks BEFORE its write: a
 * failed read or clear writes nothing, so the retry is safe and never records a take or a cost twice. `write` answers false when
 * it wrote nothing. Once it lands, one line names whose marks were taken; when it fails after the clear, the line says the
 * change did not save (the marks stay taken: the safe side) and the failure is thrown. A settled operation is left to the write,
 * whose own refusal answers.
 */
async function withPayoutMarksTaken<T>(hostOrgId: string, operationId: string, actorId: number, move: PayoutMove, write: () => Promise<T>): Promise<T> {
    if (!(await unsettledOperation(hostOrgId, operationId))) return write();
    const taken: MarksTaken = [];
    await clearPayoutMarks([operationId], taken);
    let result: T;
    try {
        result = await write();
    } catch (err) {
        await recordMarksTaken(hostOrgId, taken, actorId, move, false);
        throw err;
    }
    await recordMarksTaken(hostOrgId, taken, actorId, move, result !== false);
    return result;
}

/**
 * A log line written after money landed (the take, a cost): never a failed answer, since the retry it invites would record
 * the money twice. A line that cannot be written is logged; a cost without its line settles as Unsorted
 * (lib/settlementPlan.ts: the column is the amount, the log only sorts it).
 */
async function logAfterMoney(hostOrgId: string, operationId: string, what: string, write: () => Promise<void>): Promise<void> {
    try {
        await write();
    } catch (err) {
        log.error(`${what}: it landed, but its op-log line could not be written`, { organizationId: hostOrgId, operationId, err });
    }
}

/** The most unsettled money operations one settings save checks for paid marks; past it the save is refused, never cut. */
const SETTINGS_MOVE_OPS_CAP = 10_000;

/** The seat roles as a split weighs them: each role's case-folded key and weight, in no particular order. */
const seatRoleWeightsKey = (roles: readonly SeatRoleWeight[]): string => roles.map((r) => `${roleKeyOf(r.label)}=${r.tenths}`).sort().join('\n');

/**
 * Whether a settings save from `was` to `now` moves what is owed on one operation whose debrief has not locked (its basis
 * reads the settings live, splitBasis.ts readSplitBasis): the seat roles' weights move a role split; the hull allowance moves
 * any split but a custom one that recorded a hull with an owner at close; a side out of shape (the basis unread on it) moves
 * every split but a custom one. A custom split reads neither.
 */
function settingsMovePayouts(was: SplitSettings | null, now: SplitSettings | null, op: { payout_mode: string | null; closed_hulls: unknown }): boolean {
    if (op.payout_mode === 'custom') return false;
    if (was === null || now === null) return true;
    if (op.payout_mode === 'role' && seatRoleWeightsKey(was.seatRoles) !== seatRoleWeightsKey(now.seatRoles)) return true;
    if (was.percent === now.percent) return false;
    const hulls = closedHullsOf(op.closed_hulls);
    return hulls !== null && hulls.some((hull) => hull.owner_id !== null);
}

/** One of this org's concluded, unsettled money operations, with what its debrief lock is worked out from (debriefLock). */
type ClosedMoneyOp = { id: string; payout_mode: string | null; closed_hulls: unknown; debrief_locks_at: string | null; active_end_time: string | null };

/**
 * This org's concluded, unsettled money operations, keyset-read whole (refused past SETTINGS_MOVE_OPS_CAP, never cut): with
 * `open`, those whose debrief is still open at `nowIso` as debriefLock reads it, in two bounded reads; without, every one.
 */
async function readClosedMoneyOps(organizationId: string, nowIso: string, open: boolean): Promise<ClosedMoneyOp[]> {
    const nowMs = Date.parse(nowIso);
    const unstampedSince = new Date(nowMs - DEBRIEF_LOCK_DAYS.default * 24 * 60 * 60 * 1000).toISOString();
    const read = (which: 'ahead' | 'unstamped' | 'all') => readKeyset<ClosedMoneyOp, string>({
        what: 'operations awaiting settlement', cap: SETTINGS_MOVE_OPS_CAP, keyOf: (o) => idKey<string>(o), compare: ascending,
        page: (after, size, withCount) => {
            let q = supabase.from('operations')
                .select('id, payout_mode, closed_hulls, debrief_locks_at, active_end_time', withCount ? { count: 'exact' } : undefined)
                .eq('organization_id', organizationId)
                .eq('tracks_uec', true)
                .eq('status', OperationStatus.Concluded)
                .is('settled_at', null);
            if (which === 'ahead') q = q.gt('debrief_locks_at', nowIso);
            if (which === 'unstamped') q = q.is('debrief_locks_at', null).gt('active_end_time', unstampedSince);
            if (after !== null) q = q.gt('id', after);
            return q.order('id', { ascending: true }).limit(size);
        },
    });
    const reads = open ? [await read('ahead'), await read('unstamped')] : [await read('all')];
    if (reads.some((r) => r.saturated)) {
        log.warn('operations config: more operations awaiting settlement than a save checks; nothing written', { organizationId, cap: SETTINGS_MOVE_OPS_CAP });
        throw new Error(OPERATIONS_CONFIG_WORDS.tooMany);
    }
    const rows = reads.flatMap((r) => r.rows);
    if (!open) return rows;
    return rows.filter((op) => !debriefLock({ status: OperationStatus.Concluded, debriefLocksAt: op.debrief_locks_at, activeEndTime: op.active_end_time }, nowMs).locked);
}

/**
 * The lock times of this org's unsettled money operations past their debrief lock at `nowIso` (null for a lock nobody can
 * date), which a settings save keeps the split history for (splitHistoryAfterSave). Null when they cannot all be read: the
 * history then drops nothing.
 */
async function lockTimesOfLockedPayouts(organizationId: string, nowIso: string): Promise<Array<number | null> | null> {
    try {
        const nowMs = Date.parse(nowIso);
        const locks: Array<number | null> = [];
        for (const op of await readClosedMoneyOps(organizationId, nowIso, false)) {
            const lock = debriefLock({ status: OperationStatus.Concluded, debriefLocksAt: op.debrief_locks_at, activeEndTime: op.active_end_time }, nowMs);
            if (lock.locked) locks.push(lock.locksAt === null ? null : Date.parse(lock.locksAt));
        }
        return locks;
    } catch (err) {
        log.warn('operations config: the locked payouts could not be read; the split history keeps every change', {
            organizationId, kind: err instanceof Error ? err.name : 'unknown',
        });
        return null;
    }
}

/**
 * The operations a settings save from `was` to `now` moves the split on: this org's money operations that are concluded,
 * unsettled and still before their debrief lock at `nowIso`, as debriefLock reads it (past the lock a split stands as it
 * stood at the lock, splitBasis.ts splitSettingsAtLock; before the close nothing can be marked). A failed read refuses the
 * save in words.
 */
async function operationsMovedBySettings(organizationId: string, was: SplitSettings | null, now: SplitSettings | null, nowIso: string): Promise<string[]> {
    if (was !== null && now !== null && was.percent === now.percent && seatRoleWeightsKey(was.seatRoles) === seatRoleWeightsKey(now.seatRoles)) return [];
    try {
        return (await readClosedMoneyOps(organizationId, nowIso, true)).filter((op) => settingsMovePayouts(was, now, op)).map((op) => op.id);
    } catch (err) {
        if (err instanceof Error && err.message === OPERATIONS_CONFIG_WORDS.tooMany) throw err;
        log.warn('operations config: the open debriefs could not be read before a save; nothing written', {
            organizationId, kind: err instanceof Error ? err.name : 'unknown',
        });
        throw new Error(OPERATIONS_CONFIG_WORDS.marks, { cause: err });
    }
}

/**
 * What concluding an operation does besides its status (the close below): readiness and live status
 * reset, the booked hulls released, and the close writes — derived attendance marks from seat time
 * and the pre-written debrief (lib/db/opDebrief.ts). Runs only for the row the org-scoped close
 * matched, and keys every write on that row's id. Each leg is best-effort and logged: the status is
 * already written. Close writes no ledger row.
 */
async function onOperationConcluded(organizationId: string, operationId: string, actorUserId: number): Promise<void> {
    // operation_participants has no organization_id: keyed on the operation alone, which is why this
    // runs only when the org-scoped close matched.
    const { error: resetError } = await supabase.from('operation_participants').update({
        is_ready: false,
        live_status: null,
    }).eq('operation_id', operationId);
    if (resetError) {
        log.error('conclude participant reset failed', { organizationId, operationId, code: resetError.code });
    }

    // Nothing here touches `users.voice_channel_name`: an op's net closes by the minter's own rule (it
    // mints only while the op is Active). And its room closes now — the host org's leases on it go and
    // LiveKit drops whoever is still in it. Never awaited; closeNetRoom never throws.
    void closeNetRoom(organizationId, roomForOperation(String(operationId).toLowerCase()));

    // A concluded operation releases the hulls it booked.
    try {
        await releaseOperationBookings(organizationId, operationId, 'operation_concluded', actorUserId);
    } catch (err) {
        log.error('releasing hull bookings failed after operation conclude', { organizationId, operationId, err });
    }

    // The seat log's line under the run — every held seat released, so seat time stops at the close and
    // a reopen starts it again. Before the marks, which read the log.
    try {
        await closeSeatLog(organizationId, operationId);
    } catch (err) {
        log.error('the seat log could not be closed after operation conclude', { organizationId, operationId, err });
    }

    // The marks and the pre-write.
    try {
        await onCloseWrites(organizationId, operationId);
    } catch (err) {
        log.error('close writes failed after operation conclude', { organizationId, operationId, err });
    }

    // The rework: a closed operation answers no more seat requests — each open one goes, resolved system:closed.
    await closeOperationAsks(organizationId, operationId, 'closed');

    // The operation's lines of the comms log are copied into its record, where they outlive the log's 90 days. After the marks, which
    // never read them: voice is no attendance. Idempotent, so a reopen and a second conclude add only what is new. Its own try/catch:
    // the conclude stands whatever this does.
    try {
        await copyOperationCommsRecord(organizationId, operationId);
    } catch (err) {
        log.error('the comms record could not be copied after operation conclude', { organizationId, operationId, err });
    }
}

interface UpdateOperationInput {
    markerIds?: number[];
    [key: string]: unknown;
}

export const OPERATION_UPDATE_WORDS = Object.freeze({
    places: `List at most ${ADDITIONAL_PLACES_MAX} more places.`,
    roomFor: `Room for is a whole number from 1 to ${ROOM_FOR_MAX}, or none.`,
});

/** "Room for N": null (no cap) for null / '' / 0-less input, a whole number 1–ROOM_FOR_MAX, else refused in words. */
export function roomForOf(value: unknown): number | null {
    if (value === null || value === undefined || value === '') return null;
    const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value.trim()) : NaN;
    if (!Number.isInteger(n) || n < 1 || n > ROOM_FOR_MAX) throw new Error(OPERATION_UPDATE_WORDS.roomFor);
    return n;
}

/**
 * trimmed, HTML stripped, NULL for nothing, refused past 4,000 characters (015's CHECK). The strip runs on the words
 * between its `[[` tokens alone, and a text holding `[[` is bounded on the text the walk stores (assertOrderTextBounds
 * after planOperationOrder): a reader's editor carries each live link's title, which is not stored.
 */
export function normalizeSituation(value: unknown): string | null {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string') throw new Error('The situation must be text.');
    const text = cleanOperationText(value);
    if (text.length > 4000 && !mayHoldLinks(text)) throw new Error('The situation is 4,000 characters at most.');
    return text === '' ? null : text;
}

/**
 * operation:update — the ORDER and the SETTINGS (lib/operations/phase.ts ORDER_FIELDS /
 * SETTINGS_FIELDS), and nothing else: the status has operation:update_status, the money its five
 * actions, the debrief save_debrief. The write guard decided the class (an order field after go-live
 * is refused there). Rescheduling an operation that holds hulls moves their bookings FIRST, in one
 * statement: an overlap anywhere refuses the reschedule and nothing is written.
 */
export async function updateOperationDetails(
    operationId: string, updates: UpdateOperationInput, userId: number, organizationId?: string,
    /** The dispatcher's member, as the order's links are walked for (absent: a new link saves as words). */
    writer?: (WikiViewerCtx & { organizationId?: string | null }) | null,
    /**
     * `quiet`, a series edit or its fill sends the one signal itself (a joint instance still tells its allies). `seriesReachAt`, a
     * series edit read this instance at this status, once, before writing others: it refuses in words if the instance has since left
     * that status, started or been changed by hand, at the first read and again on the row's own UPDATE, which comes before the markers.
     */
    opts: { quiet?: boolean; seriesReachAt?: OperationStatus } = {},
) {
    if (!organizationId) throw new Error('updateOperationDetails: organizationId is required');
    const allowed = new Set([...ORDER_FIELDS, ...SETTINGS_FIELDS]);
    const has = (k: string) => allowed.has(k) && updates[k] !== undefined;
    if (has('type')) assertOperationType(updates.type);

    const { data: current, error: readError } = await supabase.from('operations')
        .select('id, scheduled_start, scheduled_end, is_joint, description, situation, roe, status, active_start_time, series_detached_at')
        .eq('id', operationId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (readError) throw new Error(OPERATION_UNCHECKED_MESSAGE);
    if (!current) {
        throw new SecurityDenial('Operation not found or access denied.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, operationId, userId },
        });
    }
    if (opts.seriesReachAt) {
        const now = current as { status: string | null; active_start_time: string | null; series_detached_at: string | null };
        if (now.status !== opts.seriesReachAt || now.active_start_time || now.series_detached_at) throw new Error(SERIES_WORDS.moved);
    }

    // SECURITY: client-supplied unit / location FK VALUES are asserted in the caller's org before
    // they are persisted (the embeds would otherwise leak a foreign org's row on the next read).
    if (has('unitId')) await assertOpHostRefInOrg('units', updates.unitId || null, organizationId, 'updateOperationDetails');
    if (has('locationId')) await assertOpHostRefInOrg('locations', updates.locationId || null, organizationId, 'updateOperationDetails');

    const dbUpdates: Record<string, unknown> = {};
    if (has('name')) dbUpdates.name = updates.name;
    // #14: strip HTML from free-text fields at the save boundary. The words between its `[[` tokens alone, never
    // cut (refused past 4,000 below, on the stored text).
    if (has('description')) dbUpdates.description = cleanOperationText(updates.description);
    if (has('situation')) dbUpdates.situation = normalizeSituation(updates.situation);
    if (has('type')) dbUpdates.type = updates.type;
    if (has('tracksUec')) dbUpdates.tracks_uec = updates.tracksUec;
    if (has('isSpecial')) dbUpdates.is_special = updates.isSpecial;
    if (has('joinCode')) dbUpdates.join_code = updates.joinCode;
    if (has('unitId')) dbUpdates.unit_id = updates.unitId || null;
    if (has('locationId')) dbUpdates.location_id = updates.locationId || null;
    if (has('locationText')) dbUpdates.location_text = normalizeOpLocationText(updates.locationText);
    // The rework: the additional places (#14) are edited in the order dialog, not only at create.
    if (has('additionalLocationTexts')) {
        if (!Array.isArray(updates.additionalLocationTexts)) throw new Error(OPERATION_UPDATE_WORDS.places);
        const places = [...new Set(normalizeOpLocationTexts(updates.additionalLocationTexts))];
        if (places.length > ADDITIONAL_PLACES_MAX) throw new Error(OPERATION_UPDATE_WORDS.places);
        dbUpdates.additional_location_texts = places;
    }
    // "Room for N" (#55): the roster's own cap, a whole number 1–ROOM_FOR_MAX, or none. Seats stay the database's.
    if (has('maxParticipants')) dbUpdates.max_participants = roomForOf(updates.maxParticipants);
    if (has('clearanceLevel')) dbUpdates.clearance_level = updates.clearanceLevel;
    if (has('roe')) dbUpdates.roe = normalizeRoe(updates.roe);
    if (has('commanderNotes')) dbUpdates.commander_notes = updates.commanderNotes;
    // Rebuilt from the allowlist exactly as create writes it (sanitizeCommsPlan): text stripped and
    // capped, a link that fails the public-link check dropped, a carrier the app does not know refused.
    if (has('commsPlan')) dbUpdates.comms_plan = sanitizeCommsPlan(updates.commsPlan);
    if (has('discordStartNotice')) dbUpdates.discord_start_notice = !!updates.discordStartNotice;
    if (has('scheduledEnd')) dbUpdates.scheduled_end = updates.scheduledEnd || null;
    const row = current as { scheduled_start: string | null; scheduled_end: string | null; is_joint: boolean; description: string | null; situation: string | null; roe: string | null };

    // The order's texts through the Wiki's link walk as the writer, every text of the order (one source), when a text
    // this save writes holds a token or one it replaces held one. The rows are written once the texts are.
    const sentTexts: Partial<Record<OpOrderTextField, string | null>> = {};
    if ('description' in dbUpdates) sentTexts.description = dbUpdates.description as string;
    if ('situation' in dbUpdates) sentTexts.situation = dbUpdates.situation as string | null;
    if ('roe' in dbUpdates) sentTexts.roe = typeof dbUpdates.roe === 'string' ? dbUpdates.roe : null;
    let orderRows: Awaited<ReturnType<typeof planOperationOrder>>['rows'] | null = null;
    const replaced = (Object.keys(sentTexts) as OpOrderTextField[]).map((f) => row[f]);
    // The order as this save read it, for 052 to hold the texts it does not write to (writeOperationOrder).
    const storedOrder = { description: row.description, situation: row.situation, roe: row.roe };
    if (Object.keys(sentTexts).length > 0 && mayHoldLinks(...Object.values(sentTexts), ...replaced)) {
        const planned = await planOperationOrder(organizationId, writer, operationId, sentTexts, storedOrder);
        Object.assign(dbUpdates, orderTextsOfPlan(planned, sentTexts));
        orderRows = planned.rows;
    }
    assertOrderTextBounds(dbUpdates);
    if (has('scheduledStart')) {
        dbUpdates.scheduled_start = updates.scheduledStart || null;
        // Re-arm the start notice ONLY when the instant actually moves (the Administer tab sends
        // scheduledStart on every save; '…+00:00' and '…Z' are the same moment).
        const before = row.scheduled_start ? new Date(row.scheduled_start).getTime() : null;
        const after = updates.scheduledStart ? new Date(String(updates.scheduledStart)).getTime() : null;
        if (before !== after) dbUpdates.discord_start_notice_sent_at = null;
    }

    // The held hulls move with the schedule, before anything is written.
    if (has('scheduledStart') || has('scheduledEnd')) {
        const nextStart = has('scheduledStart') ? ((updates.scheduledStart as string) || null) : row.scheduled_start;
        const nextEnd = has('scheduledEnd') ? ((updates.scheduledEnd as string) || null) : row.scheduled_end;
        const moved = (a: string | null, b: string | null) => (a ? Date.parse(a) : null) !== (b ? Date.parse(b) : null);
        if (moved(nextStart, row.scheduled_start) || moved(nextEnd, row.scheduled_end)) {
            await moveOperationBookings(organizationId, operationId, nextStart, nextEnd);
        }
    }

    // Limiting markers, asserted in-org first, then written so that no failure leaves the operation LESS
    // restricted than it was or was asked to be: the asked-for set is added first, and only then are the
    // markers it held before (and that are no longer asked for) taken away. A write that fails refuses
    // the save, and leaves at most the two sets together (the old delete-all-then-insert left none when
    // the insert failed, and answered success). Taking away only what this save saw keeps two officers
    // saving at once from emptying the set between them.
    if (has('markerIds')) await assertMarkersInOrg(updates.markerIds as number[], organizationId, 'updateOperationDetails');
    const writeMarkers = async (): Promise<void> => {
        if (!has('markerIds')) return;
        const markerIds = updates.markerIds as number[];
        const { data: heldRows, error: heldErr } = await supabase.from('operation_limiting_markers')
            .select('marker_id')
            .eq('operation_id', operationId)
            .order('marker_id', { ascending: true })
            .limit(OP_CHILD_LIMIT);
        handleSupabaseError({ error: heldErr, message: "Failed to read the operation's limiting markers" });
        const wanted = new Set(markerIds.map((mid) => Number(mid)));
        if (wanted.size > 0) {
            const { error: addErr } = await supabase.from('operation_limiting_markers')
                .upsert([...wanted].map((mid) => ({ operation_id: operationId, marker_id: mid })), { onConflict: 'operation_id,marker_id', ignoreDuplicates: true });
            handleSupabaseError({ error: addErr, message: "Failed to save the operation's limiting markers" });
        }
        const dropped = ((heldRows ?? []) as Array<{ marker_id: number }>).map((r) => Number(r.marker_id)).filter((mid) => !wanted.has(mid));
        if (dropped.length > 0) {
            const { error: dropErr } = await supabase.from('operation_limiting_markers')
                .delete()
                .eq('operation_id', operationId)
                .in('marker_id', dropped);
            handleSupabaseError({ error: dropErr, message: "Failed to save the operation's limiting markers" });
        }
    };
    // A series edit writes them only once the row's conditional write has landed: one started or changed by hand since its first read keeps what it has, markers too.
    if (!opts.seriesReachAt) await writeMarkers();

    if (Object.keys(dbUpdates).length === 0 && !has('markerIds')) return;

    let error: PgErrorLike = null;
    let lostToSeries = false;
    // The order's walked texts leave the row's write, to go with their rows once it has landed (052).
    const orderTexts = orderRows ? takeOrderTexts(dbUpdates) : null;
    // A markers-only series edit has no field to write, so it touches the row: the conditions are asked all the same.
    const rowPatch = Object.keys(dbUpdates).length > 0 ? dbUpdates : opts.seriesReachAt ? { updated_at: new Date().toISOString() } : null;
    // The log line's name, read lean beside the write: awaited at the line.
    const actorName = actorNameOf(userId);
    if (rowPatch) {
        const rowWrite = supabase.from('operations').update(rowPatch)
            .eq('id', operationId)
            .eq('organization_id', organizationId);
        const written = await (opts.seriesReachAt
            ? rowWrite.eq('status', opts.seriesReachAt).is('active_start_time', null).is('series_detached_at', null)
            : rowWrite).select('id');
        error = written.error;
        lostToSeries = !!opts.seriesReachAt && !error && ((written.data ?? []) as unknown[]).length === 0;
        // Strip the two start-notice columns and retry once, so an unmigrated database still
        // edits operations.
        const missingCol = (e: PgErrorLike) => e?.code === '42703' || e?.code === 'PGRST204';
        if (missingCol(error) && (dbUpdates.discord_start_notice !== undefined || dbUpdates.discord_start_notice_sent_at !== undefined)) {
            log.warn('db migration: operations.discord_start_notice unavailable — retrying without. run v16-upgrade.sql');
            delete dbUpdates.discord_start_notice;
            delete dbUpdates.discord_start_notice_sent_at;
            error = Object.keys(dbUpdates).length > 0
                ? (await supabase.from('operations').update(dbUpdates).eq('id', operationId).eq('organization_id', organizationId).select('id')).error
                : null;
        }
    }
    throwIfOperationSettled(error, operationId);
    handleSupabaseError({ error, message: 'Failed to update operation' });
    if (lostToSeries) throw new Error(SERIES_WORDS.moved);
    if (opts.seriesReachAt) await writeMarkers();
    // A clearance raised or a marker added can take this net from whoever is on it, at once; so can making it PIN.
    if (has('clearanceLevel') || has('markerIds') || has('isSpecial')) signalRoomCheck(organizationId, roomForOperation(String(operationId).toLowerCase()), 'op_access');
    // A raise takes off the roster whoever no longer meets it, through leaveOperation, so no notice, seat or net follows them
    // (lib/db/opRosterDrop.ts). Never throws: the save has landed.
    const rosterDrop = has('clearanceLevel') || has('markerIds') ? await dropRosterWhoNoLongerSee(organizationId, operationId, userId, leaveOperation) : null;
    if (orderRows && orderTexts) {
        await writeOperationOrder(organizationId, operationId, orderTexts, orderRows, (e) => throwIfOperationSettled(e, operationId), { writer, sent: sentTexts, stored: storedOrder });
    }
    await logOperationEntry(operationId, 'UPDATE', `${await actorName} updated operation details`, userId);

    if (row.is_joint || !opts.quiet) await broadcastOpChange(operationId, organizationId);
    // Said to whoever raised it: how many were taken off (and any the drop could not judge).
    if (rosterDrop) {
        return {
            rosterDropped: rosterDrop.dropped,
            rosterUnchecked: rosterDrop.unchecked,
            rosterAnswersCleared: rosterDrop.answersCleared ?? 0,
            rosterDeputiesRevoked: rosterDrop.deputiesRevoked ?? 0,
            rosterAsksWithdrawn: rosterDrop.asksWithdrawn ?? 0,
            rosterDropWords: rosterDropWords(rosterDrop),
        };
    }
}

// ── The status moves (operation:update_status, the only status writer) ────────────────────────

/** The keys the operations settings hold (operationsConfigOf reads exactly these). */
const OPERATIONS_CONFIG_KEYS = ['debriefLockDays', 'seatRoles', 'hullAllowancePercent'] as const;

/** The operations settings' refusals, in words (never a clamp). */
export const OPERATIONS_CONFIG_WORDS = Object.freeze({
    nothing: 'Nothing to save: send the debrief window, the seat roles or the hull allowance.',
    window: 'The debrief window is a whole number of days from 7 to 60.',
    roleList: `The seat roles are a list of at most ${SEAT_ROLES_MAX}.`,
    roleLabel: `Each seat role is named in 1 to ${SEAT_ROLE_LABEL_MAX} characters.`,
    roleWeight: 'Each seat role weighs from x0.1 to x5.0, in tenths.',
    roleTwice: 'Two seat roles have the same name.',
    allowance: `The hull allowance is a whole percentage from 0 (off) to ${HULL_ALLOWANCE_PERCENT_MAX}.`,
    unread: "The operations settings couldn't be read, so nothing was saved. Try again.",
    marks: "The payouts marked paid by hand couldn't be checked, so the settings were not saved. Try again.",
    tooMany: 'Too many operations are waiting to be settled to check their payouts, so the settings were not saved.',
    changed: 'The settings changed while you were saving. Open them again and save once more.',
});

/**
 * The org's operations settings (`operationsConfig`): the debrief window, the seat roles and the hull allowance
 * (operationsConfigOf). An org that never set its window has the default, no seat roles and the allowance off. A read
 * that FAILED leaves every key out: a guessed window is never passed on as the org's (the close, its one reader, refuses
 * rather than lock a debrief on a number nobody chose); a stored list or allowance out of its shape is left out alone.
 */
export async function getOperationsConfig(organizationId: string): Promise<Partial<OperationsConfig>> {
    if (!organizationId) throw new Error('getOperationsConfig: organizationId is required');
    const { data, error } = await supabase.from('settings')
        .select('value')
        .eq('organization_id', organizationId)
        .eq('key', 'operationsConfig')
        .maybeSingle();
    if (error) {
        log.warn('operations config read failed; the debrief window is unknown', { organizationId, code: error.code });
        return {};
    }
    return operationsConfigOf(data ? (data as { value?: unknown }).value ?? null : undefined);
}

/** A seat-role list as a save sends it: cleaned as every seat role is (seatRoleText), then refused in words if out of shape. */
function seatRolesToSave(raw: unknown): Array<{ label: string; tenths: number }> {
    if (!Array.isArray(raw) || raw.length > SEAT_ROLES_MAX) throw new Error(OPERATIONS_CONFIG_WORDS.roleList);
    const seen = new Set<string>();
    return raw.map((entry: unknown) => {
        const e = typeof entry === 'object' && entry !== null ? entry as { label?: unknown; tenths?: unknown } : {};
        const label = typeof e.label === 'string' ? seatRoleText(e.label) : '';
        const length = [...label].length;
        if (length < 1 || length > SEAT_ROLE_LABEL_MAX) throw new Error(OPERATIONS_CONFIG_WORDS.roleLabel);
        const tenths = e.tenths;
        if (typeof tenths !== 'number' || !Number.isInteger(tenths) || tenths < ROLE_TENTHS_MIN || tenths > ROLE_TENTHS_MAX) {
            throw new Error(OPERATIONS_CONFIG_WORDS.roleWeight);
        }
        const key = roleKeyOf(label);
        if (seen.has(key)) throw new Error(OPERATIONS_CONFIG_WORDS.roleTwice);
        seen.add(key);
        return { label, tenths };
    });
}

/**
 * admin:update_operations_config (admin:config:features): the debrief window (7-60 days), the seat roles (041: at most
 * 30, a label of 1-40 unique case-folded, x0.1-x5.0 in tenths) and the hull allowance (a whole 0-20, 0 off). A save sends
 * any of the three and keeps the others as stored (a bad stored list stays unread until a new one replaces it); every
 * value is refused in words outside its shape, never clamped, and nothing is written when any is refused. Nothing else
 * the stored blob held is kept but `splitHistory` (splitBasis.ts): a save that changes the seat roles or the allowance
 * appends the settings it replaces, so an operation past its debrief lock keeps the split as it stood at the lock. Such a
 * save moves the split only on the operations still before their lock (operationsMovedBySettings): it first takes the
 * paid marks set by hand there, then saves, then names whose in each one's log (`actorId` the author; the words say so
 * when the save failed after the take). A save of the debrief window alone moves no split and takes nothing. The write
 * lands only over the row as it was read.
 */
export async function updateOperationsConfig(
    organizationId: string,
    input: { debriefLockDays?: unknown; seatRoles?: unknown; hullAllowancePercent?: unknown },
    actorId: number,
): Promise<Partial<OperationsConfig>> {
    if (!organizationId) throw new Error('updateOperationsConfig: organizationId is required');
    const sent: Record<string, unknown> = {};
    if (input.debriefLockDays !== undefined) {
        const days = input.debriefLockDays;
        if (typeof days !== 'number' || !Number.isInteger(days) || days !== debriefLockDaysOf(days)) {
            throw new Error(OPERATIONS_CONFIG_WORDS.window);
        }
        sent.debriefLockDays = days;
    }
    if (input.seatRoles !== undefined) sent.seatRoles = seatRolesToSave(input.seatRoles);
    if (input.hullAllowancePercent !== undefined) {
        const percent = input.hullAllowancePercent;
        if (typeof percent !== 'number' || !Number.isInteger(percent) || percent < 0 || percent > HULL_ALLOWANCE_PERCENT_MAX) {
            throw new Error(OPERATIONS_CONFIG_WORDS.allowance);
        }
        sent.hullAllowancePercent = percent;
    }
    if (Object.keys(sent).length === 0) throw new Error(OPERATIONS_CONFIG_WORDS.nothing);
    // A save that lost the row to another save (the compare-and-set below) runs once more on what that one wrote: each sends
    // only its own keys, so that is the two saved one after the other; a second loss is refused in words.
    const taken: MarksTaken = [];
    let value: Record<string, unknown> | null = null;
    try {
        for (let attempt = 0; attempt < 2 && value === null; attempt += 1) value = await saveOperationsConfigOnce(organizationId, sent, taken);
        if (value === null) {
            throw refusedDenial(OPERATIONS_CONFIG_WORDS.changed, {
                auditEvent: 'operations.config.changed', httpStatus: 409, clientCode: 'SETTINGS_CHANGED', fields: { organizationId },
            });
        }
    } catch (err) {
        await recordMarksTaken(organizationId, taken, actorId, 'settings', false);
        throw err;
    }
    const named = await recordMarksTaken(organizationId, taken, actorId, 'settings', true);
    broadcastToOrg(organizationId, 'settings_update', {});
    for (const operationId of named) await broadcastOpChange(operationId, organizationId);
    return operationsConfigOf(value);
}

/**
 * The revision a save stamps on the operationsConfig row (`rev`): the next save writes only over the revision it read. The
 * check is on the revision as the row holds it, whatever its shape: none; its text as `value->>rev` reads it (a string, a
 * number or true/false); or, for an object or a list, that it still is one (every save writes a whole number, so a save
 * that read one lands only while no other has saved since).
 */
type ConfigRevCheck = { kind: 'none' } | { kind: 'text'; text: string } | { kind: 'shape'; pattern: '{%' | '[%' };
const configRevCheckOf = (rev: unknown): ConfigRevCheck => {
    if (rev === undefined || rev === null) return { kind: 'none' };
    if (typeof rev === 'string') return { kind: 'text', text: rev };
    if (typeof rev === 'number' || typeof rev === 'boolean') return { kind: 'text', text: String(rev) };
    return { kind: 'shape', pattern: Array.isArray(rev) ? '[%' : '{%' };
};

/** The revision a save writes: a whole number past the one read (1 when that one is no number), never its text again. */
const nextConfigRev = (rev: unknown): number => {
    const read = typeof rev === 'number' ? rev : typeof rev === 'string' && rev.trim() !== '' ? Number(rev) : Number.NaN;
    const next = Number.isFinite(read) ? Math.max(0, Math.floor(read)) + 1 : 1;
    return Number.isSafeInteger(next) ? next : 1;
};

/**
 * One attempt at a settings save (updateOperationsConfig): read the row, build the value, move the open debriefs' marks into
 * `taken`, then write ONLY over the row as read: its revision, or no row. Answers the value written, or null when another
 * save got there first (nothing written). A failed read, clear or write throws.
 */
async function saveOperationsConfigOnce(organizationId: string, sent: Record<string, unknown>, taken: MarksTaken): Promise<Record<string, unknown> | null> {
    const { data, error: readError } = await supabase.from('settings')
        .select('value')
        .eq('organization_id', organizationId)
        .eq('key', 'operationsConfig')
        .maybeSingle();
    if (readError) {
        log.warn('operations config read failed before a save; nothing written', { organizationId, code: readError.code });
        throw new Error(OPERATIONS_CONFIG_WORDS.unread);
    }
    const stored: unknown = (data as { value?: unknown } | null)?.value;
    const kept = typeof stored === 'object' && stored !== null && !Array.isArray(stored) ? stored as Record<string, unknown> : {};
    const value: Record<string, unknown> = {};
    for (const key of OPERATIONS_CONFIG_KEYS) {
        if (key in sent) value[key] = sent[key];
        else if (kept[key] !== undefined) value[key] = kept[key];
    }
    // The split as an open debrief reads it now (no row: none) and as it will read it after the save. The window alone moves
    // neither.
    const splitSent = 'seatRoles' in sent || 'hullAllowancePercent' in sent;
    const was = splitSettingsOf(data as { value?: unknown } | null);
    const now = splitSettingsOf({ value });
    const nowIso = new Date().toISOString();
    let history = splitSent ? splitHistoryAfterSave(kept.splitHistory, was, now, nowIso) : kept.splitHistory;
    if (splitSent && splitHistoryOverCap(history)) {
        history = splitHistoryAfterSave(kept.splitHistory, was, now, nowIso, await lockTimesOfLockedPayouts(organizationId, nowIso));
    }
    if (history !== undefined) value.splitHistory = history;
    const rev = configRevCheckOf(kept.rev);
    value.rev = nextConfigRev(kept.rev);
    const moved = splitSent ? await operationsMovedBySettings(organizationId, was, now, nowIso) : [];
    try {
        await clearPayoutMarks(moved, taken);
    } catch (err) {
        log.warn('operations config: the paid marks could not be cleared before a save; nothing saved', {
            organizationId, kind: err instanceof Error ? err.name : 'unknown',
        });
        throw new Error(OPERATIONS_CONFIG_WORDS.marks, { cause: err });
    }
    const write = data === null
        ? supabase.from('settings')
            .upsert({ organization_id: organizationId, key: 'operationsConfig', value }, { onConflict: 'organization_id,key', ignoreDuplicates: true })
            .select('key')
        : (() => {
            const q = supabase.from('settings').update({ value })
                .eq('organization_id', organizationId)
                .eq('key', 'operationsConfig');
            const checked = rev.kind === 'none' ? q.is('value->>rev', null) : rev.kind === 'text' ? q.eq('value->>rev', rev.text) : q.like('value->>rev', rev.pattern);
            return checked.select('key');
        })();
    const { data: wrote, error } = await write;
    handleSupabaseError({ error, message: 'Failed to save the operations settings' });
    return Array.isArray(wrote) && wrote.length > 0 ? value : null;
}

/** Seats a member can claim (every slot that is not a ship with seats), read exactly for the checklist. */
async function claimableSeatCount(operationId: string): Promise<number> {
    const { data, error } = await supabase.from('operation_ship_slots')
        .select('id, parent_slot_id')
        .eq('operation_id', operationId)
        .order('id', { ascending: true })
        .limit(1000);
    if (error) throw new Error(OPERATION_UNCHECKED_MESSAGE);
    return fillable(((data ?? []) as Array<{ id: number; parent_slot_id: number | null }>).map((s) => ({ id: s.id, parentSlotId: s.parent_slot_id }))).length;
}

/**
 * The publish checklist, read with explicit errors (never safeFetch): a refusal names the gaps —
 * RenderableDenial 409 OP_NOT_RUNNABLE, data `{ missing }`.
 */
export async function assertOperationRunnable(op: { id: string; scheduledStart: string | null; description: string | null; commsPlanCount: number; payoutMode: string | null }, purpose: OperationChecklistPurpose): Promise<void> {
    const items = operationChecklist({
        scheduledStart: op.scheduledStart,
        description: op.description,
        seatCount: await claimableSeatCount(op.id),
        commsPlanCount: op.commsPlanCount,
        payoutMode: op.payoutMode,
    }, purpose);
    const missing = checklistGaps(items);
    if (missing.length > 0) {
        throw new RenderableDenial(notReadyWords(purpose, missing), {
            auditEvent: 'operations.checklist.refused',
            outcome: 'refused',
            clientCode: 'OP_NOT_RUNNABLE',
            httpStatus: 409,
            fields: { operationId: op.id, purpose, missing },
            data: { missing, operationId: op.id },
        });
    }
}

/** A notice's deep link (the rework: `&tab=`; null = the tab the status opens on). */
const opLink = (operationId: string, tab: OperationLinkTab | null): string => operationLink(operationId, tab);

/** Drop an operation's unsent reminders (a draft gets none; a re-publish makes them again). */
async function clearUnsentReminders(operationId: string): Promise<void> {
    const { error } = await supabase.from('operation_reminders').delete().eq('operation_id', operationId).eq('sent', false);
    if (error) log.warn('operation reminders could not be cleared', { operationId, code: error.code });
}

/** Go-live: the first sequential phase opens when none is open. Best-effort, logged. */
async function openFirstPhase(operationId: string): Promise<void> {
    const { data, error } = await supabase.from('operation_phases')
        .select('id, phase_type, status, sort_order')
        .eq('operation_id', operationId)
        .order('sort_order', { ascending: true })
        .order('id', { ascending: true })
        .limit(1000);
    if (error) { log.warn('go-live: the phases could not be read', { operationId, code: error.code }); return; }
    const phases = (data ?? []) as Array<{ id: number; phase_type: string | null; status: string | null }>;
    if (phases.some((p) => p.status === 'Active')) return;
    const first = phases.find((p) => (p.phase_type ?? 'sequential') === 'sequential' && (p.status ?? 'Pending') === 'Pending');
    if (!first) return;
    const { error: upErr } = await supabase.from('operation_phases').update({ status: 'Active' }).eq('id', first.id).eq('operation_id', operationId);
    if (upErr) log.warn('go-live: the first phase could not be opened', { operationId, code: upErr.code });
}

/**
 * One notice to a set of the operation's people, filed under each recipient's OWN org (a joint op's
 * roster spans the host and its allies) through the op's read audience (opRecipientsByOrg: live
 * members of the host or an accepted ally who hold operations:view). Generic words, a deep link.
 * A failed read sends nothing; a failed send is logged. Never throws.
 */
export async function notifyOperationPeople(hostOrgId: string, operationId: string, userIds: readonly number[], notice: {
    type: string; title: string; body: string; tab: OperationLinkTab | null; push: boolean;
}): Promise<number> {
    if (userIds.length === 0) return 0;
    let sent = 0;
    try {
        const byOrg = await opRecipientsByOrg(operationId, hostOrgId, [...userIds]);
        for (const [orgId, ids] of byOrg ?? []) {
            try {
                const res = await notify({
                    organizationId: orgId,
                    to: { users: ids },
                    kind: 'fyi',
                    category: 'ops_duty',
                    source: 'operation',
                    sourceId: operationId,
                    type: notice.type,
                    title: notice.title,
                    body: notice.body,
                    link: opLink(operationId, notice.tab),
                    push: notice.push ? { tag: `op-${notice.type}-${operationId}` } : false,
                });
                sent += res.recipientIds.length;
            } catch (err) {
                log.warn('operation notice failed for an org', { operationId, organizationId: orgId, err });
            }
        }
    } catch (err) {
        log.warn('operation notice: recipients could not be read; nothing sent', { operationId, err });
    }
    return sent;
}

/** A read of who already holds an operation notice failed (its code alone kept, never the service's words). */
export class OperationNoticeUnread extends Error {
    readonly code: string | null;
    constructor(code: string | null) {
        super('The operation\'s notices could not be read.');
        this.name = 'OperationNoticeUnread';
        this.code = code;
    }
}

/**
 * Of `userIds`, the members who already hold a notice of this `type` about this operation, filed under the host org (where
 * notifyOperationPeople files a host member's notice): the notifications table's own type, source and source id. A deputy
 * is told once, however often the operation goes back to draft and out again. A deleted notice, or one past the retention,
 * is not held. A failed read throws OperationNoticeUnread, for the caller to tell nobody new.
 */
export async function membersHoldingOperationNotice(hostOrgId: string, operationId: string, type: string, userIds: readonly number[]): Promise<Set<number>> {
    if (!hostOrgId) throw new Error('membersHoldingOperationNotice: organizationId is required');
    const held = new Set<number>();
    const ids = [...new Set(userIds)].filter((id) => Number.isInteger(id) && id > 0);
    if (ids.length === 0) return held;
    const { data, error } = await supabase.from('notifications')
        .select('user_id')
        .eq('organization_id', hostOrgId)
        .eq('source', 'operation')
        .eq('source_id', operationId)
        .eq('type', type)
        .in('user_id', ids)
        .order('id', { ascending: true })
        .limit(1000);
    if (error) throw new OperationNoticeUnread(typeof error.code === 'string' ? error.code : null);
    for (const r of (data ?? []) as Array<{ user_id: number }>) held.add(Number(r.user_id));
    return held;
}

/** The seat-request notices' words: generic, a deep link to the A tab (no name, no seat, no reason). */
export const SEAT_ASK_NOTICE = Object.freeze({
    type: 'operation_seat_request',
    title: 'A seat request is waiting',
    body: 'Open the operation to answer it.',
});
export const SEAT_ASK_OUTCOME_NOTICES = Object.freeze({
    approved: { type: 'operation_seat_request_approved', title: 'Your seat request was approved', body: 'Open the operation to see your seat.' },
    declined: { type: 'operation_seat_request_declined', title: 'Your seat request was declined', body: 'Open the operation to pick another seat.' },
    filled: { type: 'operation_seat_request_closed', title: 'The seat you asked for was filled', body: 'Open the operation to pick another seat.' },
});

/**
 * An open seat request is owed work: ONE action notice per recipient org — the operation's staff (host-org operations:manage holders and its owner) and its live deputies, and, when the
 * asker is an accepted ally's member, that org's operations:manage holders who could open the operation to answer it (`allyOfficerSees`, the write guard's verdict: an ally's officer is
 * held to its clearance and markers, with no bypass; a judge that fails leaves them out) — filtered through the operation's read audience (opRecipientsByOrg), never the asker. Written only
 * beside its resolve paths (lib/db/opSeats.ts dropAsks / resolveAsks: answered, withdrawn, the seat filled or the asker seated elsewhere, closed, deleted, purged). Generic words, push off.
 * Never throws.
 */
export async function notifySeatAsk(
    hostOrgId: string,
    operationId: string,
    ask: OpenAsk,
    op: { ownerId?: number; status: OperationStatus },
    allyOfficerSees: (userId: number, memberOrg: string) => Promise<boolean>,
): Promise<number> {
    let sent = 0;
    try {
        const ids = new Set<number>();
        const staff = await usersHoldingPermission(hostOrgId, 'operations:manage', { excludeBanned: true });
        for (const id of (staff as { ids: number[] }).ids ?? []) ids.add(id);
        if (typeof op.ownerId === 'number') ids.add(op.ownerId);
        if (RUN_GRANT_LIVE_STATUSES.includes(op.status)) {
            for (const d of await listRunDeputies(hostOrgId, operationId)) ids.add(d.userId);
        }
        if (ask.askerOrg && ask.askerOrg !== hostOrgId) {
            const officers = await usersHoldingPermission(ask.askerOrg, 'operations:manage', { excludeBanned: true });
            for (const id of (officers as { ids: number[] }).ids ?? []) {
                if (id === ask.userId) continue;
                try {
                    if (await allyOfficerSees(id, ask.askerOrg)) ids.add(id);
                } catch (err) {
                    log.warn('seat request notice: an allied officer could not be judged; left out', { operationId, organizationId: ask.askerOrg, userId: id, kind: err instanceof Error ? err.name : typeof err });
                }
            }
        }
        ids.delete(ask.userId);
        const byOrg = await opRecipientsByOrg(operationId, hostOrgId, [...ids]);
        for (const [orgId, users] of byOrg ?? []) {
            try {
                const res = await notify({
                    organizationId: orgId,
                    to: { users },
                    kind: 'action',
                    category: 'ops_duty',
                    source: SEAT_ASK_SOURCE,
                    sourceId: String(ask.id),
                    type: SEAT_ASK_NOTICE.type,
                    title: SEAT_ASK_NOTICE.title,
                    body: SEAT_ASK_NOTICE.body,
                    link: opLink(operationId, 'admin'),
                    push: false,
                });
                sent += res.recipientIds.length;
            } catch (err) {
                log.warn('seat request notice failed for an org', { operationId, organizationId: orgId, err });
            }
        }
    } catch (err) {
        log.warn('seat request notice: recipients could not be read; nothing sent', { operationId, err });
    }
    return sent;
}

/** The asker is told how their request ended (approved, declined, the seat filled): a generic fyi, bell only. */
export async function notifyAskOutcome(hostOrgId: string, operationId: string, askerIds: readonly number[], outcome: keyof typeof SEAT_ASK_OUTCOME_NOTICES): Promise<void> {
    const words = SEAT_ASK_OUTCOME_NOTICES[outcome];
    await notifyOperationPeople(hostOrgId, operationId, askerIds, { ...words, tab: 'admin', push: false });
}

/**
 * The open seat requests of an operation that is going away or closing: read, deleted and resolved (system:closed
 * at a close, system:purged at a delete). A delete reads them BEFORE the operation goes (the cascade takes the rows,
 * and nothing could find their notices after). Best-effort and logged; never throws.
 */
export async function closeOperationAsks(hostOrgId: string, operationId: string, reason: 'closed' | 'purged', asks?: readonly OpenAsk[]): Promise<void> {
    try {
        const open = asks ?? await readOpenAsks(operationId);
        if (reason === 'purged') {
            await resolveAsks(hostOrgId, open, { by: 'system', reason });
            return;
        }
        await dropAsks(hostOrgId, operationId, open, { by: 'system', reason });
    } catch (err) {
        log.error('the open seat requests could not be closed', { organizationId: hostOrgId, operationId, reason, err });
    }
}

/** The roster at go-live: every participant but a Declined RSVP and the one who pressed the button. */
async function rosterForNotice(operationId: string, excludeUserId: number): Promise<number[]> {
    const { data, error } = await supabase.from('operation_participants')
        .select('user_id, rsvp_status')
        .eq('operation_id', operationId)
        .order('user_id', { ascending: true })
        .limit(1000);
    if (error) { log.warn('go-live: the roster could not be read; nobody told', { operationId, code: error.code }); return []; }
    return ((data ?? []) as Array<{ user_id: number; rsvp_status: string | null }>)
        .filter((p) => p.rsvp_status !== 'Declined' && p.user_id !== excludeUserId)
        .map((p) => p.user_id);
}

export interface OperationStatusMove {
    operationId: string;
    hostOrgId: string;
    /** The status the guard read. The write is a compare-and-set on it. */
    from: OperationStatus;
    to: unknown;
    actorId: number;
    staff: boolean;
    deputy: boolean;
    settledAt: string | null;
    lock: { locksAt: string | null; locked: boolean };
    /** The words of a lock refusal, already in the reader's date format. */
    lockWords: string;
    checklist: { scheduledStart: string | null; description: string | null; commsPlanCount: number; payoutMode: string | null };
    /** The series' fill sends the one signal itself. */
    quiet?: boolean;
}

const statusDenial = (message: string, clientCode: string, fields: Record<string, unknown>, data?: Record<string, unknown>): RenderableDenial =>
    new RenderableDenial(message, { auditEvent: 'operations.status.refused', outcome: 'refused', clientCode, httpStatus: 409, fields, ...(data ? { data } : {}) });

/** The status moves' own refusals (the phase rules' words are lib/operations/phase.ts's). */
export const OPERATION_STATUS_WORDS = Object.freeze({
    windowUnread: "The debrief window couldn't be read, so the operation wasn't closed. Try again.",
});

const STATUS_WORDS_LOG: Readonly<Record<OperationTransition, string>> = Object.freeze({
    publish: 'published the operation',
    unpublish: 'moved the operation back to planning',
    goLive: 'took the operation live',
    close: 'closed the operation',
    reopen: 'reopened the operation',
});

/**
 * operation:update_status — the ONLY status writer. A status move exists or it is refused in words; a
 * deputy may go live and close only; a reopen is the staff's, unsettled and before the debrief locks.
 * Publish and go-live read the checklist first. The write is a compare-and-set on the status the guard
 * read: 0 rows is "This operation changed while you were saving." Then, by move: publish reminders
 * (Discord's post is the handler's: it posts what the draft asked for) unpublish the unsent reminders go
 * (a draft gets none) goLive the go-live stamp, the first phase open, the seat log's go-live line, one
 * notice to the roster close the end stamp and the debrief lock; readiness reset, hulls released, marks
 * and the pre-write reopen the lock stamp cleared
 */
export async function moveOperationStatus(move: OperationStatusMove): Promise<{ transition: OperationTransition; status: OperationStatus }> {
    const { operationId, hostOrgId, from, actorId } = move;
    const fields = { organizationId: hostOrgId, operationId, from, to: typeof move.to === 'string' ? move.to : null };
    const to = typeof move.to === 'string' ? move.to : '';
    const transition = transitionBetween(from, to);
    if (!transition) throw statusDenial(noTransitionWords(from, to || 'nothing'), 'OP_NO_TRANSITION', fields);
    if (!move.staff) {
        if (!(move.deputy && DEPUTY_TRANSITIONS.includes(transition))) {
            throw new SecurityDenial(OPERATION_PHASE_WORDS.deputyMove, { auditEvent: 'authz.permission_denied', fields: { ...fields, transition } });
        }
    }
    if (transition === 'reopen') {
        if (move.settledAt) throw operationSettledDenial(operationId);
        if (move.lock.locked) throw statusDenial(move.lockWords, 'OP_DEBRIEF_LOCKED', fields);
    }
    if (transition === 'publish' || transition === 'goLive') {
        await assertOperationRunnable({ id: operationId, ...move.checklist }, transition === 'publish' ? 'publish' : 'goLive');
    }

    // The close stamps the debrief's lock from the org's window, read BEFORE anything is written: a
    // window that could not be read refuses the close in words, never a guessed fourteen days.
    const closeWindow = transition === 'close' ? (await getOperationsConfig(hostOrgId)).debriefLockDays : undefined;
    if (transition === 'close' && closeWindow === undefined) {
        throw statusDenial(OPERATION_STATUS_WORDS.windowUnread, 'OP_WINDOW_UNREAD', fields);
    }
    const nowIso = new Date().toISOString();
    const patch: Record<string, unknown> = { status: OPERATION_TRANSITIONS[transition].to };
    if (transition === 'goLive') patch.active_start_time = nowIso;
    if (transition === 'close' && closeWindow !== undefined) {
        patch.active_end_time = nowIso;
        patch.live_status = null;
        patch.debrief_locks_at = debriefLocksAtFrom(nowIso, closeWindow);
    }
    if (transition === 'reopen') patch.debrief_locks_at = null;
    const writeStatus = async (): Promise<void> => {
        const { data, error } = await supabase.from('operations').update(patch)
            .eq('id', operationId)
            .eq('organization_id', hostOrgId)
            .eq('status', from)
            .select('id');
        throwIfOperationSettled(error, operationId);
        handleSupabaseError({ error, message: 'Failed to update operation status' });
        if (!((data ?? []) as Array<{ id: string }>)[0]) throw statusDenial(OPERATION_PHASE_WORDS.changed, 'OP_CHANGED', fields);
    };
    // A reopened operation's payouts can move again, and a mark is set only on a Concluded one (setParticipantPayoutPaid): the
    // marks go before the status does, so a failed clear leaves it Concluded with its marks. The log line's name, read lean
    // beside the write.
    const actorName = actorNameOf(actorId);
    if (transition === 'reopen') await withPayoutMarksTaken(hostOrgId, operationId, actorId, 'reopen', writeStatus);
    else await writeStatus();
    void opChanged(operationId, 'status');

    await logOperationEntry(operationId, 'STATUS_CHANGE', `${await actorName} ${STATUS_WORDS_LOG[transition]}`, actorId);

    switch (transition) {
        case 'publish':
            await clearUnsentReminders(operationId);
            if (move.checklist.scheduledStart) await createOperationReminders(operationId, move.checklist.scheduledStart);
            break;
        case 'unpublish':
            await clearUnsentReminders(operationId);
            break;
        case 'goLive': {
            await openFirstPhase(operationId);
            try {
                await snapshotSeats(hostOrgId, operationId);
            } catch (err) {
                log.error('go-live: the seat log snapshot failed', { organizationId: hostOrgId, operationId, err });
            }
            // The roster — seated or not: "I'm in" is the roster (the rework) — and, as an fyi, the Maybes.
            const roster = await rosterForNotice(operationId, actorId);
            await notifyOperationPeople(hostOrgId, operationId, roster, {
                type: 'operation_live', title: 'Your operation is live', body: 'Open it to see your job.', tab: 'live', push: true,
            });
            const answers = await readStoredIntents(hostOrgId, operationId);
            const onRoster = new Set(roster);
            const maybes = (answers ?? []).filter((a) => a.intent === 'maybe' && a.userId !== actorId && !onRoster.has(a.userId)).map((a) => a.userId);
            await notifyOperationPeople(hostOrgId, operationId, maybes, {
                type: 'operation_live_maybe', title: 'An operation you might join is live', body: 'Open it to join in.', tab: 'live', push: false,
            });
            break;
        }
        case 'close':
            await onOperationConcluded(hostOrgId, operationId, actorId);
            break;
        case 'reopen':
            // The held seats claimed again in the seat log (the close released them), so the time it stood
            // closed is never seat time; the close's machine pre-write taken back if nobody changed it.
            await onReopenWrites(hostOrgId, operationId);
            break;
    }

    if (!move.quiet) await broadcastOpChange(operationId, hostOrgId);
    return { transition, status: OPERATION_TRANSITIONS[transition].to };
}



// ---------------------------------------------------------------------------
// Joint-op FK guards. Operations can be JOINT (host org + ACCEPTED allies via
// operation_allied_orgs.accepted=true), so client-supplied user/ship/unit FKs
// can't simply be scoped to the caller's org. verifyOperationAccess confirms the
// CALLER's org is host-or-accepted-ally but never validates the FK VALUES in the
// payload — these guards close that gap. Product decisions: participants/assignees
// = members of host+accepted-ally orgs; units/fleet-groups = host-org-only; ships
// = owned by the acting/target user.
// ---------------------------------------------------------------------------

// Org ids whose members may transact in this op: host + ACCEPTED allies (matches
// verifyOperationAccess; pending-invite allies are excluded). A null host (op not
// found — only reachable defensively, since callers verify access first) yields a
// set with no host, so any real FK still fails closed.
async function operationAllowedOrgIds(operationId: string, hostOrgId: string | null): Promise<Set<string>> {
    const set = new Set<string>();
    if (hostOrgId) set.add(hostOrgId);
    const { data: allies } = await supabase.from('operation_allied_orgs')
        .select('organization_id').eq('operation_id', operationId).eq('accepted', true);
    for (const a of (allies || [])) {
        const oid = (a as { organization_id?: string }).organization_id;
        if (oid) set.add(oid);
    }
    return set;
}

// Assert a participant belongs to an org allowed in this op, otherwise a foreign user
// is enrolled and their PII hydrates via the participant embed. A member is a positive
// integer and nothing else: the writer stores the value as it came, and PostgREST
// casts a numeric string to the member it names, so any other shape is refused here,
// never passed unread.
async function assertUserAllowedInOperation(userId: unknown, operationId: string, hostOrgId: string | null, fnName: string): Promise<void> {
    const refuse = (): SecurityDenial => refusedDenial(MEMBER_NOT_ON_OPERATION_WORDS, {
        auditEvent: 'authz.cross_org.denied',
        fields: { fnName, operationId, ...(isPersonId(userId) ? { userId } : {}) },
    });
    if (!isPersonId(userId)) throw refuse();
    const { data: u } = await supabase.from('users').select('organization_id').eq('id', userId).maybeSingle();
    const allowed = await operationAllowedOrgIds(operationId, hostOrgId);
    const uorg = (u as { organization_id?: string } | null)?.organization_id;
    if (!uorg || !allowed.has(uorg)) throw refuse();
}

/**
 * A task's or a command role's member. The host's own member as assertUserAllowedInOperation holds them; a member of
 * another org only when that org is an accepted ally AND they are already on this operation's roster (a guest the
 * host reads by label), and never their own org's Client (by its ROLE ID, failing closed). Every other answer is the
 * one cross-org refusal, so a 200 tells nobody who is in an ally's org.
 *
 * then, and only then, the member must see the operation (`sees`, the rule adding a participant uses: operations:view and
 * the operation's own verdict as on its roster), refused in ASSIGNEE_CANT_SEE_WORDS otherwise. A writer that names a member
 * and passes no `sees` is refused alike (fail closed).
 */
async function assertAssigneeOnOperation(userId: unknown, operationId: string, hostOrgId: string | null, fnName: string, sees?: AssigneeSees): Promise<void> {
    if (userId === null || userId === undefined) return;
    const refuse = (): SecurityDenial => refusedDenial(MEMBER_NOT_ON_OPERATION_WORDS, {
        auditEvent: 'authz.cross_org.denied',
        fields: { fnName, operationId, ...(isPersonId(userId) ? { userId } : {}) },
    });
    // A member is a positive integer and nothing else: the writers store the value as it came, and PostgREST casts a
    // numeric string ("31") to that member, so anything else is refused here, never passed unread.
    if (!isPersonId(userId)) throw refuse();
    const uid = userId;
    const { data: u } = await supabase.from('users').select('organization_id, role_id').eq('id', uid).maybeSingle();
    const row = u as { organization_id?: string | null; role_id?: number | null } | null;
    const uorg = row?.organization_id ?? null;
    if (!uorg || !hostOrgId) throw refuse();
    if (uorg !== hostOrgId) {
        if (!(await operationAllowedOrgIds(operationId, hostOrgId)).has(uorg)) throw refuse();
        const { data: onRoster, error } = await supabase.from('operation_participants').select('user_id')
            .eq('operation_id', operationId).eq('user_id', uid).maybeSingle();
        handleSupabaseError({ error, message: 'Failed to read the operation roster' });
        if (!onRoster) throw refuse();
        await assertGuestNotClient(hostOrgId, uorg, { id: uid, roleId: row?.role_id ?? null }, operationId);
    }
    if (!sees || !(await sees(uid, uorg))) {
        throw new RenderableDenial(ASSIGNEE_CANT_SEE_WORDS, {
            auditEvent: 'operations.assignee.refused', outcome: 'refused', clientCode: 'ASSIGNEE_HIDDEN', httpStatus: 409,
            fields: { organizationId: hostOrgId, fnName, operationId, targetUserId: uid },
        });
    }
}

/** A task or a command role named on a member the operation stays hidden from. */
export const ASSIGNEE_CANT_SEE_WORDS = "That member can't see this operation.";

/**
 * Whether a member a task or a command role names would see the operation (the action layer's rule, the one adding a
 * participant uses), judged in their own org. A read error throws (fail closed).
 */
export type AssigneeSees = (userId: number, memberOrg: string) => Promise<boolean>;

// Assert a unit / fleet-group / location FK belongs to the op's HOST org (an op
// references its own org's locations). Falsy id = clear (allowed).
const HOST_REF_NOUN: Record<'units' | 'fleet_groups' | 'locations', string> = { units: 'unit', fleet_groups: 'fleet group', locations: 'place' };
export async function assertOpHostRefInOrg(table: 'units' | 'fleet_groups' | 'locations', id: unknown, hostOrgId: string | null, fnName: string): Promise<void> {
    // A genuinely empty value (null/undefined/''/0/false) means "no ref / clear" — allowed.
    // Anything else MUST resolve to a positive integer id we can assert. A
    // truthy-but-non-numeric value is rejected fail-closed, never silently skipped.
    if (id == null || id === '' || id === 0 || id === false) return;
    const n = typeof id === 'number' ? id : (typeof id === 'string' ? Number(id.trim()) : NaN);
    const rid = Number.isInteger(n) && n > 0 ? n : null;
    // The words name the kind of thing, never the function or the table: those stay in the audit's fields.
    const noun = HOST_REF_NOUN[table];
    if (!rid) {
        throw new SecurityDenial(`That ${noun} is not valid for this organization.`, {
            auditEvent: 'authz.cross_org.denied',
            fields: { fnName, hostOrgId, table },
        });
    }
    const { data: ref } = await supabase.from(table).select('id, organization_id').eq('id', rid).maybeSingle();
    const rorg = (ref as { organization_id?: string } | null)?.organization_id;
    if (!ref || rorg !== hostOrgId) {
        throw new SecurityDenial(`That ${noun} is not in this operation's organization.`, {
            auditEvent: 'authz.cross_org.denied',
            fields: { fnName, hostOrgId, table, targetId: rid },
        });
    }
}

// Assert every limiting-marker id belongs to `organizationId` before it is attached
// to an operation. Without it, a caller injects another tenant's marker definitions
// onto their own op, and the limiting_markers -> security_limiting_markers to-one
// embed (OPS_LIST_SELECT) then leaks that foreign org's marker taxonomy on read. Shared
// by createOperation and updateOperationDetails so the two stay in lockstep. Empty /
// absent list = nothing to validate.
export async function assertMarkersInOrg(markerIds: number[] | undefined, organizationId: string, fnName: string): Promise<void> {
    if (!markerIds || markerIds.length === 0) return;
    const { data } = await supabase.from('security_limiting_markers')
        .select('id')
        .in('id', markerIds)
        .eq('organization_id', organizationId);
    if (!data || data.length !== markerIds.length) {
        throw new SecurityDenial('One or more limiting markers are not valid for this organization.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { fnName, organizationId },
        });
    }
}

/** Those of these markers still this org's, in the order asked (the fill: any may have been deleted since). A failed read throws: "none left" is never guessed. */
export async function markersStillInOrg(markerIds: readonly number[], organizationId: string): Promise<number[]> {
    if (!organizationId) throw new Error('markersStillInOrg: organizationId is required');
    if (markerIds.length === 0) return [];
    const { data, error } = await supabase.from('security_limiting_markers')
        .select('id')
        .in('id', [...markerIds])
        .eq('organization_id', organizationId)
        .order('id', { ascending: true })
        .limit(markerIds.length);
    handleSupabaseError({ error, message: "The series' limiting markers could not be read." });
    const alive = new Set(((data ?? []) as Array<{ id: number }>).map((r) => Number(r.id)));
    return markerIds.filter((id) => alive.has(Number(id)));
}

// Fetch an operation's host org id — the FK-validation anchor for the task /
// command-node paths that don't already hold it from verifyOperationAccess.
// Returns null for a missing op (defensive only; callers verify access first) so
// an FK-less update still falls through to its existing operation_id-scoped WHERE
// (touching 0 rows) rather than newly throwing — preserves the by-id BOLA contract.
async function operationHostOrg(operationId: string): Promise<string | null> {
    const { data: op } = await supabase.from('operations').select('organization_id').eq('id', operationId).maybeSingle();
    return (op as { organization_id?: string } | null)?.organization_id ?? null;
}

// ── What a member's record counts ────────────────
// The record counts a Concluded op the member did not decline or miss, so the roster writes that feed
// it hold these lines: nobody joins or RSVPs an op after it concluded, a re-join or an officer's re-add
// never resets an attendance mark or an RSVP, a member cannot leave and join again to clear one
// (selfLeaveBlock), and RSVP and attendance take only known values. Each check runs AFTER the
// function's access, settled, ship and participant guards (a foreign target keeps its SecurityDenial
// and its one audit record, whatever the value) and BEFORE any write.

export const OPERATION_CONCLUDED_MESSAGE = OPERATION_PHASE_WORDS.concluded;
export const OPERATION_UNCHECKED_MESSAGE = "This operation couldn't be checked. Try again.";
export const ATTENDANCE_UNKNOWN_MESSAGE = "That isn't an attendance mark.";
/** A member's own leave, refused, in words (a concluded op says OPERATION_CONCLUDED_MESSAGE). */
export const SELF_LEAVE_MESSAGES: Readonly<Record<Exclude<SelfLeaveBlock, 'concluded'>, string>> = Object.freeze({
    marked: 'Your attendance on this operation is marked. Ask an officer to take you off the roster.',
    declined: 'You declined this operation and RSVPs are closed. Ask an officer to take you off the roster.',
});
/** During a run, leaving is leaving your seat; the roster keeps you. */
export const LEAVE_LIVE_MESSAGE = "You're on this operation's record now. Leave your seat instead.";
/** The PIN, wrong or missing. */
export const JOIN_CODE_MESSAGE = 'That code is not right.';

/** The attendance marks an officer may write (ManageParticipantModal offers the last five). */
export const OPERATION_ATTENDANCE_MARKS: readonly string[] = Object.freeze(['Pending', 'Registered', 'Attended', 'Late', 'No Show', 'Excused']);

const isAttendanceMark = (v: unknown): v is string => typeof v === 'string' && OPERATION_ATTENDANCE_MARKS.includes(v);

/**
 * operation:join (the PIN entry) and "I'm in" (operation:set_intent, the rework: joining needs no seat): onto the roster with no seat, RSVP Accepted. `codeRequired` is the guard's
 * answer (the caller sees the PIN stub); the code is compared with the operation's own through the PIN's one count (lib/opPinGuesses.ts, as the PIN entry's guard). "Room for N"
 * refuses a new row past it (409 OP_FULL); seats are the database's capacity. A re-join keeps the row's marks; its RSVP becomes Accepted while the operation is not live. `role` ("Role
 * I'd like") is written when given (undefined = leave it). Concluded refused. Returns whether a row was made.
 */
export async function joinOperation(operationId: string, userId: number, joinCode: unknown, organizationId: string | undefined, opts: { codeRequired: boolean; role?: string | null }): Promise<{ joined: boolean }> {
    const { hostOrgId } = await verifyOperationAccess(operationId, organizationId);
    await assertOperationNotSettled(operationId, hostOrgId, 'joinOperation');

    const { data: op, error: opError } = await supabase.from('operations')
        .select('status, is_special, join_code, max_participants')
        .eq('id', operationId)
        .eq('organization_id', hostOrgId)
        .maybeSingle();
    if (opError || !op) {
        log.warn('joinOperation: operation read failed', { operationId, hostOrgId, code: opError?.code ?? 'not_found' });
        throw new Error(OPERATION_UNCHECKED_MESSAGE);
    }
    if (op.status === OperationStatus.Concluded) throw new Error(OPERATION_CONCLUDED_MESSAGE);
    if (opts.codeRequired) {
        // Counted and constant-time: a miss here is a miss of the PIN entry's, and a member who is waiting is refused the right
        // code too. Nothing typed, or no PIN on the operation, is a miss that is not counted.
        const verdict = op.is_special && typeof joinCode === 'string' && joinCode.length > 0
            ? pinGuesses.attempt(pinGuessKey(operationId, userId), joinCode, op.join_code)
            : null;
        if (verdict && !verdict.ok && verdict.locked) throw new Error(pinLockedWords(minutesOf(verdict.retryAfterMs)));
        if (!verdict || !verdict.ok) throw new Error(JOIN_CODE_MESSAGE);
    }

    const { data: existing, error: existingError } = await supabase.from('operation_participants')
        .select('user_id, rsvp_status')
        .eq('operation_id', operationId)
        .eq('user_id', userId)
        .maybeSingle();
    if (existingError) throw new Error(OPERATION_UNCHECKED_MESSAGE);
    const live = op.status === OperationStatus.Active;
    const nowIso = new Date().toISOString();

    if (existing) {
        // Already in: the answer stays "in"; the RSVP becomes Accepted while it is not live, and the role is written
        // when one was given.
        const patch: Record<string, unknown> = {};
        const row = existing as { rsvp_status: string | null };
        if (!live && row.rsvp_status !== 'Accepted') { patch.rsvp_status = 'Accepted'; patch.rsvp_at = nowIso; }
        if (opts.role !== undefined) patch.role_requested = opts.role;
        if (Object.keys(patch).length > 0) {
            const { error } = await supabase.from('operation_participants').update(patch).eq('operation_id', operationId).eq('user_id', userId);
            handleSupabaseError({ error, message: 'Failed to join operation' });
        }
    } else {
        // "Room for N" — the roster's own cap (seats are the real capacity, and the database holds those).
        if (op.max_participants) {
            const { count, error: countError } = await supabase.from('operation_participants').select('user_id', { count: 'exact', head: true }).eq('operation_id', operationId);
            if (countError) throw new Error(OPERATION_UNCHECKED_MESSAGE);
            if ((count || 0) >= op.max_participants) {
                throw new RenderableDenial(INTENT_WORDS.full, {
                    auditEvent: 'operations.join.refused', outcome: 'refused', clientCode: 'OP_FULL', httpStatus: 409,
                    fields: { organizationId: hostOrgId, operationId, userId },
                });
            }
        }
        // Insert if absent (a race makes it a no-op): Registered, not ready, RSVP Accepted — "I'm in". The line's name beside it.
        const joinerName = actorNameOf(userId);
        const { data: inserted, error: insertError } = await supabase.from('operation_participants').upsert({
            operation_id: operationId,
            user_id: userId,
            attendance_status: 'Registered',
            is_ready: false,
            rsvp_status: 'Accepted',
            rsvp_at: nowIso,
            ...(opts.role !== undefined ? { role_requested: opts.role } : {}),
        }, { onConflict: 'operation_id,user_id', ignoreDuplicates: true }).select('user_id');
        handleSupabaseError({ error: insertError, message: 'Failed to join operation' });
        if (Array.isArray(inserted) && inserted.length > 0) {
            await logOperationEntry(operationId, 'JOIN', `${await joinerName} joined the operation`, userId);
        }
    }
    // "I'm in" is the roster row: a stored Maybe / Can't goes.
    await clearIntent(hostOrgId, operationId, userId);
    await broadcastOpChange(operationId, hostOrgId);
    return { joined: !existing };
}

/**
 * operation:set_intent — the rework's answer: "I'm in" puts the member on the roster (no seat, "Role I'd like"
 * optional); Maybe and Can't are 021's own list, never a roster row. A rostered member answering Maybe or Can't
 * leaves the roster through the member's own leave (selfLeaveBlock: not once marked, not after an RSVP closed on a
 * Declined) — and not while it runs: live, "Can't make it" is standing down from the seat (release_seat), which keeps
 * the record (409 OP_STAND_DOWN). Their open seat request goes with them. Runs behind the write guard (live class:
 * Concluded refused; the PIN stub refused — the code is operation:join's).
 */
export async function setOperationIntent(input: {
    operationId: string;
    hostOrgId: string;
    callerOrg: string;
    status: OperationStatus;
    userId: number;
    onRoster: boolean;
    intent: unknown;
    role: unknown;
}): Promise<{ intent: OperationIntent }> {
    const { operationId, hostOrgId, callerOrg, status, userId } = input;
    const fields = { organizationId: hostOrgId, operationId, userId };
    const refuse = (message: string, clientCode: string) => new RenderableDenial(message, {
        auditEvent: 'operations.intent.refused', outcome: 'refused', clientCode, httpStatus: 409, fields,
    });
    if (!isOperationIntent(input.intent)) throw refuse(INTENT_WORDS.unknown, 'OP_INTENT');
    const intent = input.intent;
    if (intent === 'in') {
        const role = roleRequestOf(input.role);
        if (!role.ok) throw refuse(INTENT_WORDS.roleTooLong, 'OP_ROLE');
        await joinOperation(operationId, userId, undefined, callerOrg, { codeRequired: false, ...(input.role !== undefined ? { role: role.role } : {}) });
        return { intent };
    }
    if (input.onRoster) {
        if (status === OperationStatus.Active) throw refuse(INTENT_WORDS.liveStandDown, 'OP_STAND_DOWN');
        await leaveOperation(operationId, userId, callerOrg, 'self', userId);
    }
    await dropAsks(hostOrgId, operationId, await readOpenAsks(operationId, { userId }), { by: 'user', userId });
    await storeIntent(hostOrgId, operationId, userId, intent);
    await broadcastOpChange(operationId, hostOrgId);
    return { intent };
}

/**
 * A member taking themselves off may not clear what keeps the op off their record (selfLeaveBlock):
 * the op's status is read in its host org, then their own row. A failed read refuses in words.
 */
async function assertSelfMayLeave(operationId: string, userId: number, hostOrgId: string): Promise<void> {
    const { data: op, error: opError } = await supabase.from('operations')
        .select('status')
        .eq('id', operationId)
        .eq('organization_id', hostOrgId)
        .maybeSingle();
    if (opError || !op) {
        log.warn('leaveOperation: operation read failed', { operationId, hostOrgId, code: opError?.code ?? 'not_found' });
        throw new Error(OPERATION_UNCHECKED_MESSAGE);
    }
    // Leaving the roster yourself is pre-live only; during a run, leave the seat.
    if (op.status === OperationStatus.Active) throw new Error(LEAVE_LIVE_MESSAGE);
    const { data: mine, error: rowError } = await supabase.from('operation_participants')
        .select('attendance_status, rsvp_status')
        .eq('operation_id', operationId)
        .eq('user_id', userId)
        .maybeSingle();
    if (rowError) {
        log.warn('leaveOperation: participant read failed', { operationId, userId, code: rowError.code });
        throw new Error(OPERATION_UNCHECKED_MESSAGE);
    }
    const row = mine as { attendance_status?: string | null; rsvp_status?: string | null } | null;
    const block = selfLeaveBlock(row ? { attendance: row.attendance_status, rsvp: row.rsvp_status } : null, String(op.status));
    if (block === 'concluded') throw new Error(OPERATION_CONCLUDED_MESSAGE);
    if (block) throw new Error(SELF_LEAVE_MESSAGES[block]);
}

/**
 * Removes a participant. `by` says who asked: the member themselves (the stricter path: before
 * go-live only, and selfLeaveBlock applies) or the operation's staff, who may take anyone off an
 * unsettled op, a concluded one included. A held seat is released first (with its event, the actor
 * recorded) while the operation is not concluded; a concluded op's seat log is the record and stays.
 */
export async function leaveOperation(operationId: string, userId: number, organizationId?: string, by: 'self' | 'officer' = 'self', actorId?: number): Promise<boolean> {
    const { hostOrgId } = await verifyOperationAccess(operationId, organizationId);
    await assertOperationNotSettled(operationId, hostOrgId, 'leaveOperation');
    if (by !== 'officer') await assertSelfMayLeave(operationId, userId, hostOrgId);

    const { data: op, error: opError } = await supabase.from('operations')
        .select('status, is_special')
        .eq('id', operationId)
        .eq('organization_id', hostOrgId)
        .maybeSingle();
    if (opError || !op) throw new Error(OPERATION_UNCHECKED_MESSAGE);
    if (op.status !== OperationStatus.Concluded) await leaveSeat(hostOrgId, operationId, userId, actorId ?? userId);

    // .select() so we know whether a participant row was ACTUALLY removed: the caller notifies only on a real removal (the
    // target id is client-supplied on the officer path). The paid marks go before the delete, and only when there is a row
    // to delete: a removal of someone not on the roster moves no payout, so it takes no mark.
    const remove = async (): Promise<boolean> => {
        const { data: removedRows, error } = await supabase.from('operation_participants').delete().eq('operation_id', operationId).eq('user_id', userId).select('user_id');
        handleSupabaseError({ error, message: 'Failed to leave operation' });
        return Array.isArray(removedRows) && removedRows.length > 0;
    };
    // The log line's name, read lean beside the removal.
    const leaverName = actorNameOf(userId);
    const removed = await onRoster(operationId, userId)
        ? await withPayoutMarksTaken(hostOrgId, operationId, actorId ?? userId, 'roster', remove)
        : await remove();
    // A PIN operation's net is its roster's, so a member taken off it mid-run loses the net at once. The room is checked in the
    // host org: a guest on it is judged in their own org from there. A draft is its roster's too, so a member taken off one
    // loses its board stream at once, not at the next board pass (stage 3 LOW 3).
    if (removed && (op.is_special === true || op.status === OperationStatus.Planning)) signalRoomCheck(hostOrgId, roomForOperation(String(operationId).toLowerCase()), 'op_access');
    if (removed) {
        await logOperationEntry(operationId, 'LEAVE', `${await leaverName} left the operation`, userId);
    }
    // The rework: a member off the roster has no open seat request left (their own leave resolves it as theirs;
    // an officer's removal as withdrawn). Best-effort: the roster row is already gone.
    if (removed) {
        try {
            const asks = await readOpenAsks(operationId, { userId });
            await dropAsks(hostOrgId, operationId, asks, by === 'officer' ? { by: 'system', reason: 'withdrawn' } : { by: 'user', userId });
        } catch (err) {
            log.error('a departing member\'s seat request could not be closed', { organizationId: hostOrgId, operationId, err });
        }
        // Off the roster, nobody can award them from this operation: their open nominations close.
        try {
            await closeNominationsOnLeave(hostOrgId, operationId, userId);
        } catch (err) {
            log.error('a departing member\'s nominations could not be closed', { organizationId: hostOrgId, operationId, err });
        }
    }
    await broadcastOpChange(operationId, hostOrgId);
    return removed;
}

export async function addOperationParticipant(operationId: string, targetUserId: number, adminId: number, organizationId?: string) {
    const { hostOrgId } = await verifyOperationAccess(operationId, organizationId);
    await assertOperationNotSettled(operationId, hostOrgId, 'addOperationParticipant');
    // The enrollee must be a member of an org allowed in this op (host or accepted
    // ally) — not an arbitrary cross-org user whose PII the embed would surface.
    await assertUserAllowedInOperation(targetUserId, operationId, hostOrgId, 'addOperationParticipant');

    // Insert if absent. An officer may still add someone to a concluded op (reconciling after the fact), but re-adding a
    // participant never resets their attendance mark and is not a second "Added to an operation". The paid marks go before the
    // insert, and only when the member is not on the roster yet: a re-add moves no payout, so it takes no mark.
    const insert = async (): Promise<boolean> => {
        const { data, error } = await supabase.from('operation_participants').upsert({
            operation_id: operationId,
            user_id: targetUserId,
            attendance_status: 'Registered',
        }, { onConflict: 'operation_id,user_id', ignoreDuplicates: true }).select('user_id');
        handleSupabaseError({ error, message: 'Failed to add participant' });
        return Array.isArray(data) && data.length > 0;
    };
    // The line's two names and orgs, read lean in one statement beside the write.
    const labels = memberLabelsOf([targetUserId, adminId]);
    const added = await onRoster(operationId, targetUserId)
        ? await insert()
        : await withPayoutMarksTaken(hostOrgId, operationId, adminId, 'roster', insert);
    if (added) {
        const read = await labels;
        const target = read.get(targetUserId);
        const admin = read.get(adminId);
        // The line names the member added only when they are of the adder's own org; a guest added by the host (or anyone
        // not placed) is a line that names nobody, since every org on the operation reads this log.
        const sameOrg = !!target?.organizationId && target.organizationId === admin?.organizationId;
        await logOperationEntry(operationId, 'ADD_MEMBER', sameOrg ? `${target?.name || 'Unknown'} added by ${admin?.name || 'Unknown'}` : ADD_MEMBER_NEUTRAL, adminId);
        // Generic body; filed under the RECIPIENT's own org (joint-op safe); never self-notify.
        const recipientOrg = target?.organizationId;
        if (recipientOrg && targetUserId !== adminId) {
            await createNotification(recipientOrg, targetUserId, {
                type: 'operation_assigned',
                title: 'Added to an operation',
                body: 'A team member added you to an operation.',
                link: 'operations',
                metadata: { operationId },
                category: 'ops_duty',
                source: 'operation',
                sourceId: String(operationId),
            }).catch(() => { /* best-effort */ });
        }
    }
    await broadcastOpChange(operationId, hostOrgId);
}

/**
 * operation:update_participant — the attendance mark, and nothing else (a seat is claimed, a ship is a
 * hull booking; role and ship text have no writer). The target must already be on the roster.
 */
export async function updateOperationParticipant(operationId: string, targetUserId: number, updates: Record<string, unknown>, organizationId?: string) {
    const { hostOrgId } = await verifyOperationAccess(operationId, organizationId);
    // A positive integer only, before any read: PostgREST would send [4] as eq.4 and Postgres reads "0_4" as 4.
    if (!isPersonId(targetUserId)) {
        throw refusedDenial(NOT_A_PARTICIPANT_WORDS, {
            auditEvent: 'authz.cross_org.denied', httpStatus: 404, clientCode: 'RECORD_GONE',
            fields: { operationId },
        });
    }
    const { data: existingPart, error: partError } = await supabase.from('operation_participants')
        .select('user_id, attendance_status').eq('operation_id', operationId).eq('user_id', targetUserId).maybeSingle();
    if (partError) {
        log.warn('updateOperationParticipant: participant read failed', { operationId, targetUserId, code: partError.code });
        throw new Error(OPERATION_UNCHECKED_MESSAGE);
    }
    if (!existingPart) {
        throw refusedDenial(NOT_A_PARTICIPANT_WORDS, {
            auditEvent: 'authz.cross_org.denied', httpStatus: 404, clientCode: 'RECORD_GONE',
            fields: { operationId, targetUserId },
        });
    }
    if (updates.attendanceStatus === undefined) return;
    // Attendance takes only a known mark; the one it already holds passes (a legacy value is kept, never newly written).
    const stored = (existingPart as { attendance_status?: string | null }).attendance_status ?? null;
    if (updates.attendanceStatus !== stored && !isAttendanceMark(updates.attendanceStatus)) {
        throw new Error(ATTENDANCE_UNKNOWN_MESSAGE);
    }
    const { error } = await supabase.from('operation_participants').update({ attendance_status: updates.attendanceStatus })
        .eq('operation_id', operationId).eq('user_id', targetUserId);
    handleSupabaseError({ error, message: 'Failed to update participant' });
    await broadcastOpChange(operationId, hostOrgId);
}

export async function logOperationEntry(
    operationId: string,
    type: string,
    entry: string,
    userId: number,
    uecAmount?: number,
    organizationId?: string,
    costCategory?: string,
    costDescription?: string,
) {
    const payload: Record<string, unknown> = {
        operation_id: operationId,
        entry_type: type,
        log_entry: entry,
        author_id: userId,
        uec_amount: uecAmount,
    };
    if (costCategory !== undefined) payload.cost_category = costCategory;
    if (costDescription !== undefined) payload.cost_description = costDescription;

    let { error } = await supabase.from('operation_log_entries').insert(payload);
    // Soft-fail: if the cost columns aren't present yet (pre-migration instance),
    // strip them and retry. Cost metadata is preserved in log_entry text by the
    // caller so the human-readable record isn't lost.
    if (error) {
        const code = (error as { code?: string } | null)?.code;
        if ((code === '42703' || code === 'PGRST204') && (payload.cost_category !== undefined || payload.cost_description !== undefined)) {
            log.warn('db migration: operation_log_entries.cost_category/description unavailable; retrying without typed fields');
            delete payload.cost_category;
            delete payload.cost_description;
            const retry = await supabase.from('operation_log_entries').insert(payload);
            error = retry.error;
        }
    }
    handleSupabaseError({ error, message: 'Failed to log operation entry' });
    // Note: Callers are responsible for broadcasting. This avoids double-broadcasts when
    // logOperationEntry is called from within another function that also broadcasts.
}

export async function addOperationCost(
    operationId: string,
    amount: number,
    category: string,
    description: string | undefined,
    userId: number,
    organizationId?: string,
) {
    // Settlement turns these into ledger rows, so the server holds the shape the ledger needs: a
    // whole aUEC amount and one of the six cost words the ledger maps.
    if (!isPositiveAuec(amount)) throw new Error(AUEC_AMOUNT_WORDS);
    if (!isOperationCostCategory(category)) throw new Error('Pick a cost type from the list.');
    const { hostOrgId } = await verifyOperationAccess(operationId, organizationId);
    const { awaitsSettling } = await assertTracksMoney(operationId, hostOrgId);

    // The paid marks go first (withPayoutMarksTaken), then the atomic accumulator on operations.total_costs, then its line,
    // which never fails the answer once the cost landed (logAfterMoney). The line's name is read lean beside them.
    const actorName = actorNameOf(userId);
    await withPayoutMarksTaken(hostOrgId, operationId, userId, 'cost', async () => {
        const { error } = await supabase.rpc('add_cost_to_operation', { op_id: operationId, amount_to_add: amount });
        if (error) {
            throwIfOperationSettled(error, operationId);
            // Soft-fail: function doesn't exist yet (pre-migration). Fall back to a
            // direct increment, but tolerate a missing total_costs column too — in
            // that case we record only the log entry. The migration is required for
            // the metric to display, but the audit trail still lands.
            const code = (error as { code?: string } | null)?.code;
            if (code === '42883' || code === 'PGRST202') {
                log.warn('db migration: add_cost_to_operation() not present; falling back to log-only');
            } else {
                handleSupabaseError({ error, message: 'Failed to record cost' });
            }
        }
        await logAfterMoney(hostOrgId, operationId, 'add_cost', async () => {
            const desc = description?.trim() || '';
            const human = `${await actorName} recorded ${amount} aUEC cost${category ? ` (${category})` : ''}${desc ? `. ${desc}` : ''}`;
            await logOperationEntry(operationId, 'UEC_COST', human, userId, amount, organizationId, category, desc || undefined);
        });
    });
    if (awaitsSettling) await signalReadyToSettle(hostOrgId);

    await broadcastOpChange(operationId, hostOrgId);
}

export async function setOperationPayoutMode(
    operationId: string,
    mode: unknown,
    userId: number,
    organizationId?: string,
) {
    // Only a split an officer may pick (SETTABLE_PAYOUT_MODES), refused in words before anything is read.
    if (!isSettablePayoutMode(mode)) {
        throw new Error(payoutModeRefusedWords());
    }
    const { hostOrgId } = await verifyOperationAccess(operationId, organizationId);

    // Defense-in-depth: pin the UPDATE to the host org. verifyOperationAccess
    // already gates by ally-or-owner; the DB write should also match the host
    // so a future regression in the gate can't smuggle a cross-tenant write.
    const wrote = await withPayoutMarksTaken(hostOrgId, operationId, userId, 'split', async (): Promise<boolean> => {
        const { error } = await supabase.from('operations')
            .update({ payout_mode: mode })
            .eq('id', operationId)
            .eq('organization_id', hostOrgId);
        if (error) {
            throwIfOperationSettled(error, operationId);
            const code = (error as { code?: string } | null)?.code;
            if (code === '42703' || code === 'PGRST204') {
                log.warn('db migration: operations.payout_mode unavailable; skipping mode update');
                return false;
            }
            handleSupabaseError({ error, message: 'Failed to update payout mode' });
        }
        return true;
    });
    if (!wrote) return;

    await broadcastOpChange(operationId, hostOrgId);
}

export async function setOperationPayoutSplits(
    operationId: string,
    splits: Array<{ userId: number; percent: number }>,
    actorUserId: number,
    organizationId?: string,
) {
    if (!Array.isArray(splits) || splits.length === 0) {
        throw new Error('At least one split row is required.');
    }
    // Every share, never only their sum: a finite number at or above zero, one for each person, 100 exactly between them.
    if (splits.some((s) => shareHundredths(s?.percent) === null)) {
        throw new Error('Each share is a number from 0 to 100, with two decimals at most.');
    }
    if (new Set(splits.map((s) => s.userId)).size !== splits.length) {
        throw new Error('A split gives each person one share.');
    }
    if (!sharesMakeAll(splits.map((s) => s.percent))) {
        throw new Error('The shares must add up to 100% exactly.');
    }
    const { hostOrgId } = await verifyOperationAccess(operationId, organizationId);
    await assertOperationNotSettled(operationId, hostOrgId, 'setOperationPayoutSplits');

    // Verify every userId is a current participant — prevents writing share for
    // users not in the op (which would be silently dropped at update time).
    const { data: participants, error: rosterError } = await supabase
        .from('operation_participants')
        .select('user_id')
        .eq('operation_id', operationId);
    handleSupabaseError({ error: rosterError, message: 'Failed to read the roster' });
    const validIds = new Set(((participants ?? []) as Array<{ user_id: number }>).map((p) => p.user_id));
    for (const s of splits) {
        if (!validIds.has(s.userId)) {
            // Never the id: a guest is named by key, and a key resolves off the roster too (an answer, a seat ask).
            throw new Error('Everyone in a split must be on the roster.');
        }
    }

    // One transaction (064 operation_set_payout_shares): the roster locked as the settle locks it, settled read after the lock,
    // everyone named still on it, every share it does not name cleared, each named share written. All of it or none.
    await withPayoutMarksTaken(hostOrgId, operationId, actorUserId, 'shares', async () => {
        const { error } = await supabase.rpc('operation_set_payout_shares', {
            p_org: hostOrgId,
            p_operation: operationId,
            // Each share as the whole hundredths it was judged on (shareHundredths).
            p_shares: splits.map((s) => ({ user_id: s.userId, share: (shareHundredths(s.percent) as number) / 100 })),
        });
        if (error) {
            throwIfOperationSettled(error, operationId);
            const word = (error as { code?: string }).code === 'P0001' ? String((error as { message?: string }).message ?? '') : '';
            if (word === 'not_on_roster') {
                throw new Error('The roster changed while the shares were being saved. Read it again and save them once more.');
            }
            if (word === 'operation_not_found') {
                throw new SecurityDenial('Operation not found or access denied.', {
                    auditEvent: 'authz.not_found.denied',
                    fields: { fnName: 'setOperationPayoutSplits', operationId, hostOrgId },
                });
            }
            handleSupabaseError({ error, message: 'Failed to set payout splits' });
        }
    });

    await broadcastOpChange(operationId, hostOrgId);
}

// The old paid tick (toggleParticipantPayoutPaid, operation:toggle_payout_paid) stays RETIRED: a stale tab sending it
// is refused in words. While Finances is on, "paid" is the treasury desk's approve, mirrored onto
// operation_participants.payout_paid_at / _by by the ledger trigger.

/** The paid mark by hand's refusals (operation:set_payout_paid). Plain words; the tests import them. */
export const PAYOUT_PAID_WORDS = Object.freeze({
    financesOn: 'Finances is on, so payouts are marked paid on the treasury desk.',
    pick: 'Pick who was paid.',
    paidFlag: 'Say whether they were paid.',
    notOnRoster: "That member isn't on this operation's roster.",
    guest: "An allied guest's payout isn't marked here.",
    unread: "Couldn't check whether Finances is on. Try again.",
    notConcluded: 'Payouts are marked paid once the operation has concluded.',
});

/** A paid mark's refusal: plain words with its status (never a bare Error, which the caller reads as a server fault). */
const paidMarkRefusal = (words: string, httpStatus: number, clientCode: string, fields: Record<string, unknown>) =>
    refusedDenial(words, { auditEvent: 'operations.paid_mark.refused', httpStatus, clientCode, fields });

/** Finances read NOW for the host org (never the memo); a failed read refuses, nothing is decided on it. */
async function financesOnForPaidMark(hostOrgId: string): Promise<boolean> {
    const { data, error } = await supabase.from('organizations').select('features').eq('id', hostOrgId).maybeSingle();
    if (error || !data) throw paidMarkRefusal(PAYOUT_PAID_WORDS.unread, 503, 'UNAVAILABLE', { organizationId: hostOrgId });
    const raw = (data as { features?: unknown }).features;
    const features = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, { enabled?: boolean } | undefined> : {};
    return moduleOn(features, 'finances');
}

/**
 * The paid mark by hand: host staff mark a roster member's payout paid or not paid. A mark only: it moves no money and
 * writes no ledger row, so the op side's treasury ban holds. Refused in words while Finances is on (the desk's approve is
 * then the only way to mark paid), on a settled operation (the ledger trigger owns the mirror from then), on an operation
 * that tracks no aUEC, for someone not on the roster and for an allied guest. Only on a Concluded operation (the money is
 * recorded in the debrief), and still after the debrief lock; never before the close, while the take can still move; a
 * later move of what is owed takes every mark (withPayoutMarksTaken). Marking a row already paid keeps its first stamp. The
 * handler sends the id-only operation_update. Each refusal is words with its status (refusedDenial).
 */
export async function setParticipantPayoutPaid(
    hostOrgId: string,
    operationId: string,
    targetUserId: unknown,
    paid: unknown,
    actorUserId: number,
): Promise<{ paid: boolean }> {
    if (!hostOrgId) throw new Error('setParticipantPayoutPaid: organizationId is required');
    const fields = { organizationId: hostOrgId, operationId };
    if (typeof paid !== 'boolean') throw paidMarkRefusal(PAYOUT_PAID_WORDS.paidFlag, 400, 'BAD_REQUEST', fields);
    if (!isPersonId(targetUserId)) throw paidMarkRefusal(PAYOUT_PAID_WORDS.pick, 400, 'BAD_REQUEST', fields);
    const { data: op, error: opError } = await supabase.from('operations')
        .select('status, tracks_uec, settled_at')
        .eq('id', operationId)
        .eq('organization_id', hostOrgId)
        .maybeSingle();
    handleSupabaseError({ error: opError, message: 'Failed to read the operation' });
    if (!op) {
        throw new SecurityDenial('Operation not found or access denied.', {
            auditEvent: 'authz.not_found.denied',
            fields: { fnName: 'setParticipantPayoutPaid', operationId, hostOrgId },
        });
    }
    if ((op as { settled_at?: string | null }).settled_at) throw operationSettledDenial(operationId);
    // The phase guard: a payout is owed only once the operation has concluded (its take and costs are then the debrief's).
    if ((op as { status?: string | null }).status !== OperationStatus.Concluded) throw paidMarkRefusal(PAYOUT_PAID_WORDS.notConcluded, 409, 'NOT_CONCLUDED', fields);
    if ((op as { tracks_uec?: boolean | null }).tracks_uec !== true) throw paidMarkRefusal(UNTRACKED_MONEY_WORDS, 409, 'UNTRACKED', fields);
    if (await financesOnForPaidMark(hostOrgId)) throw paidMarkRefusal(PAYOUT_PAID_WORDS.financesOn, 409, 'FINANCES_ON', fields);
    const { data: row, error: rosterError } = await supabase.from('operation_participants')
        .select('user_id')
        .eq('operation_id', operationId)
        .eq('user_id', targetUserId)
        .maybeSingle();
    handleSupabaseError({ error: rosterError, message: 'Failed to read the roster' });
    if (!row) throw paidMarkRefusal(PAYOUT_PAID_WORDS.notOnRoster, 409, 'NOT_ON_ROSTER', fields);
    const { data: member, error: memberError } = await supabase.from('users')
        .select('organization_id')
        .eq('id', targetUserId)
        .maybeSingle();
    handleSupabaseError({ error: memberError, message: 'Failed to read the member' });
    if (!member || (member as { organization_id?: string | null }).organization_id !== hostOrgId) throw paidMarkRefusal(PAYOUT_PAID_WORDS.guest, 409, 'ALLIED_GUEST', fields);

    const stamp = paid ? { payout_paid_at: new Date().toISOString(), payout_paid_by: actorUserId } : { payout_paid_at: null, payout_paid_by: null };
    const base = supabase.from('operation_participants').update(stamp).eq('operation_id', operationId).eq('user_id', targetUserId);
    // A row already marked keeps its first stamp (who and when it was paid).
    const { error } = await (paid ? base.is('payout_paid_at', null) : base);
    if (error) {
        throwIfOperationSettled(error, operationId);
        handleSupabaseError({ error, message: 'Failed to mark the payout' });
    }
    return { paid };
}

export async function addOperationUec(operationId: string, amount: number, reason: string, userId: number, organizationId?: string) {
    // This total is the take settlement deposits, so only a whole aUEC amount above zero (the
    // modal's check was the only one; a negative, zero or fractional amount reached the RPC).
    if (!isPositiveAuec(amount)) throw new Error(AUEC_AMOUNT_WORDS);
    const { hostOrgId } = await verifyOperationAccess(operationId, organizationId);
    const { awaitsSettling } = await assertTracksMoney(operationId, hostOrgId);

    // The paid marks go first (withPayoutMarksTaken), then the atomic add, then its line, which never fails the answer once
    // the take landed (logAfterMoney): a failed answer means nothing was added, so the retry adds it once. The line's name is
    // read lean beside them.
    const actorName = actorNameOf(userId);
    await withPayoutMarksTaken(hostOrgId, operationId, userId, 'take', async () => {
        const { error } = await supabase.rpc('add_uec_to_operation', { op_id: operationId, amount_to_add: amount });
        throwIfOperationSettled(error, operationId);
        handleSupabaseError({ error, message: 'Failed to add UEC' });
        await logAfterMoney(hostOrgId, operationId, 'add_uec', async () => {
            await logOperationEntry(operationId, 'UEC_DEPOSIT', `${await actorName} deposited ${amount} aUEC. Reason: ${reason}`, userId, amount);
        });
    });
    if (awaitsSettling) await signalReadyToSettle(hostOrgId);
    await broadcastOpChange(operationId, hostOrgId);
}

export async function toggleParticipantReady(operationId: string, userId: number, organizationId?: string) {
    const { hostOrgId } = await verifyOperationAccess(operationId, organizationId);

    // A failed read is never "not ready" (that flipped the member to ready); a member not on the roster is refused in words,
    // and so is a write that matched no row (they left meanwhile): nothing written, nothing signalled.
    const { data, error: readError } = await supabase.from('operation_participants').select('is_ready').eq('operation_id', operationId).eq('user_id', userId).maybeSingle();
    handleSupabaseError({ error: readError, message: 'Failed to read your ready status' });
    if (!data) throw new Error(RUN_WORDS.selfNotOnRoster);
    const was = data.is_ready;
    const newStatus = !was;
    // A compare-and-set on the value read: two toggles from one read land once, and the second is told it changed.
    const target = supabase.from('operation_participants').update({ is_ready: newStatus }).eq('operation_id', operationId).eq('user_id', userId);
    const { data: written, error } = await (was === null || was === undefined ? target.is('is_ready', null) : target.eq('is_ready', was))
        .select('user_id');
    handleSupabaseError({ error, message: 'Failed to toggle ready status' });
    if (((written ?? []) as unknown[]).length === 0) {
        const { data: still, error: againError } = await supabase.from('operation_participants').select('user_id').eq('operation_id', operationId).eq('user_id', userId).maybeSingle();
        handleSupabaseError({ error: againError, message: 'Failed to read your ready status' });
        throw new Error(still ? RUN_WORDS.readyChanged : RUN_WORDS.selfNotOnRoster);
    }
    await broadcastOpChange(operationId, hostOrgId);
}

export async function updateParticipantLiveStatus(operationId: string, userId: number, liveStatus: string, organizationId?: string) {
    const { hostOrgId } = await verifyOperationAccess(operationId, organizationId);

    // The log line's name, read lean beside the write.
    const actorName = actorNameOf(userId);
    const { data: written, error } = await supabase.from('operation_participants')
        .update({ live_status: liveStatus })
        .eq('operation_id', operationId)
        .eq('user_id', userId)
        .select('user_id');
    handleSupabaseError({ error, message: 'Failed to update participant live status' });
    // Not on the roster: refused in words, with no line in the operation's log and nothing signalled.
    if (((written ?? []) as unknown[]).length === 0) throw new Error(RUN_WORDS.selfNotOnRoster);
    await logOperationEntry(operationId, 'STATUS_CHANGE', `${await actorName} set personal status to ${liveStatus}`, userId);
    await broadcastOpChange(operationId, hostOrgId);
}

export async function resetOperationReadiness(operationId: string, organizationId?: string) {
    const { hostOrgId } = await verifyOperationAccess(operationId, organizationId);

    const { error } = await supabase.from('operation_participants').update({ is_ready: false }).eq('operation_id', operationId);
    handleSupabaseError({ error, message: 'Failed to reset readiness' });
    await broadcastOpChange(operationId, hostOrgId);
}

export async function createOperationReminders(operationId: string, scheduledStart: string) {
    const startTime = new Date(scheduledStart).getTime();
    const reminders = [
        { remind_at: new Date(startTime - 30 * 60000).toISOString() }, // 30 min before
        { remind_at: new Date(startTime - 5 * 60000).toISOString() }   // 5 min before
    ].filter(r => new Date(r.remind_at) > new Date()); // Only create future reminders

    if (reminders.length === 0) return;

    const rows = reminders.map(r => ({
        operation_id: operationId,
        remind_at: r.remind_at,
        sent: false
    }));

    await supabase.from('operation_reminders').insert(rows);
}

// =============================================================================
// Allied Org Management (Joint Operations)
// =============================================================================

export async function inviteAllyToOperation(
    operationId: string, allyOrgId: string, userId: number, organizationId?: string,
) {
    if (!organizationId) throw new Error('inviteAllyToOperation: organizationId is required');
    await inviteToOperation(operationId, allyOrgId);
    const actorName = actorNameOf(userId);
    await logOperationEntry(operationId, 'ALLY_INVITE', `${await actorName} invited an allied organization`, userId);
    await broadcastOpChange(operationId, organizationId);
}

/** Takes the operation back from a partner, with the people it sent. */
export async function removeAllyFromOperation(operationId: string, allyOrgId: string, userId: number, organizationId?: string) {
    if (!organizationId) throw new Error('removeAllyFromOperation: organizationId is required');
    await takeBack(operationId, allyOrgId);
    await logOperationEntry(operationId, 'ALLY_REMOVE', `${await actorNameOf(userId)} removed an allied organization`, userId);
    await broadcastOpChange(operationId, organizationId);
}

export async function updateLiveStatus(operationId: string, liveStatus: string, userId: number, organizationId?: string) {
    if (!organizationId) throw new Error('updateLiveStatus: organizationId is required');

    const actorName = actorNameOf(userId);
    const { error } = await supabase.from('operations')
        .update({ live_status: liveStatus })
        .eq('id', operationId)
        .eq('organization_id', organizationId);
    handleSupabaseError({ error, message: 'Failed to update live status' });
    await logOperationEntry(operationId, 'STATUS_CHANGE', `${await actorName} set live status to ${liveStatus}`, userId);
    await broadcastOpChange(operationId, organizationId);
}

// =============================================================================
// Phase CRUD
// =============================================================================

export async function addOperationPhase(operationId: string, data: Record<string, unknown>) {
    const { data: result, error } = await supabase.from('operation_phases').insert({
        operation_id: operationId,
        name: data.name,
        description: data.description || null,
        phase_type: data.phaseType || 'sequential',
        sort_order: data.sortOrder || 0,
        status: data.status || 'Pending',
        color: data.color || null,
    }).select('id, operation_id, name, description, phase_type, sort_order, status, color, created_at').single();
    handleSupabaseError({ error, message: 'Failed to add phase' });
    return result;
}

export async function updateOperationPhase(phaseId: number, data: Record<string, unknown>, operationId?: string, organizationId?: string): Promise<{ cascadedTasks: number; cascadedMilestones: number }> {
    // Scope by the (already org-verified) operation so a foreign child id can't
    // be mutated by passing your own operationId past verifyOperationAccess
    // (mirrors deleteOperationPhase — the child tables carry no organization_id,
    // so operation_id IS the tenant boundary here).
    if (!operationId) throw new Error('updateOperationPhase: operationId is required');
    if (!organizationId) throw new Error('updateOperationPhase: organizationId is required');
    const updates: Record<string, unknown> = {};
    if (data.name !== undefined) updates.name = data.name;
    if (data.description !== undefined) updates.description = data.description;
    if (data.phaseType !== undefined) updates.phase_type = data.phaseType;
    if (data.sortOrder !== undefined) updates.sort_order = data.sortOrder;
    if (data.status !== undefined) updates.status = data.status;
    if (data.color !== undefined) updates.color = data.color;
    // A patch with nothing in it writes nothing (PostgREST answers no rows for it), so the row is read.
    const { data: wrote, error } = Object.keys(updates).length > 0
        ? await supabase.from('operation_phases').update(updates).eq('id', phaseId).eq('operation_id', operationId).select('id')
        : await supabase.from('operation_phases').select('id').eq('id', phaseId).eq('operation_id', operationId).limit(1);
    handleSupabaseError({ error, message: 'Failed to update phase' });
    assertWroteRow(wrote, organizationId, { operationId, phaseId: auditId(phaseId) });

    // When a phase transitions to Completed, cascade child tasks and schedule
    // entries whose status is Pending/Active onto Completed. Failed and Skipped
    // children are intentionally left alone — their terminal state is meaningful.
    // Schedule entries default to a null status, which the UI treats as Pending,
    // so null is included in the cascade-eligible set.
    if (data.status === 'Completed') {
        // The cascades carry the same operation_id predicate as the parent update
        // (defence in depth: they run only once the parent matched, above), so a
        // foreign phase_id can never cascade-complete another op's tasks/milestones.
        const { data: cascadedTasks, error: taskErr } = await supabase
            .from('operation_tasks')
            .update({ status: 'Completed' })
            .eq('phase_id', phaseId)
            .eq('operation_id', operationId)
            .in('status', ['Pending', 'Active'])
            .select('id');
        handleSupabaseError({ error: taskErr, message: 'Failed to cascade phase completion to tasks' });

        // Schedule entries: catch null/Pending/Active in two passes (Supabase doesn't
        // support OR with .in/.is in a single chained call cleanly).
        const { data: cascadedActive, error: actErr } = await supabase
            .from('operation_schedule_entries')
            .update({ status: 'Completed' })
            .eq('phase_id', phaseId)
            .eq('operation_id', operationId)
            .in('status', ['Pending', 'Active'])
            .select('id');
        handleSupabaseError({ error: actErr, message: 'Failed to cascade phase completion to milestones' });

        const { data: cascadedNull, error: nullErr } = await supabase
            .from('operation_schedule_entries')
            .update({ status: 'Completed' })
            .eq('phase_id', phaseId)
            .eq('operation_id', operationId)
            .is('status', null)
            .select('id');
        handleSupabaseError({ error: nullErr, message: 'Failed to cascade phase completion to milestones' });

        return {
            cascadedTasks: (cascadedTasks || []).length,
            cascadedMilestones: ((cascadedActive || []).length) + ((cascadedNull || []).length),
        };
    }

    return { cascadedTasks: 0, cascadedMilestones: 0 };
}

export async function deleteOperationPhase(phaseId: number, operationId?: string, organizationId?: string) {
    // Scope by the (already org-verified) operation so a foreign child id can't be
    // deleted by passing your own operationId past verifyOperationAccess.
    if (!operationId) throw new Error('deleteOperationPhase: operationId is required');
    if (!organizationId) throw new Error('deleteOperationPhase: organizationId is required');
    const { data: gone, error } = await supabase.from('operation_phases').delete()
        .eq('id', phaseId).eq('operation_id', operationId).select('id');
    handleSupabaseError({ error, message: 'Failed to delete phase' });
    assertWroteRow(gone, organizationId, { operationId, phaseId: auditId(phaseId) });
}

// =============================================================================
// Schedule Entry CRUD
// =============================================================================

/** A phase or a command position a write names that is not this operation's (missing, another operation's, another org's). */
export const PHASE_NOT_ON_OPERATION_WORDS = "That phase isn't on this operation any more.";
export const NODE_NOT_ON_OPERATION_WORDS = "That position isn't on this operation any more.";
/** Security stage 1 (LOW 9): the op guards' refusals in words, never a function name. */
export const SLOT_NOT_ON_OPERATION_WORDS = 'That ship does not belong to this operation.';
export const NOT_A_PARTICIPANT_WORDS = 'That member is not a participant of this operation.';
export const MEMBER_NOT_ON_OPERATION_WORDS = 'That member is not in an organisation participating in this operation.';

/**
 * Security stage 1: a child row's parent is checked against the parent narrower than the org. A schedule entry's or a task's
 * phase is a phase of THIS operation, and a command position's parent a position of THIS operation (neither table carries
 * organization_id; the operation is the boundary). An empty value clears. A missing id, another operation's, another org's
 * and a value that is not an id all answer the one 404, before anything is written; the id stored is the one checked.
 */
async function assertChildOfOperation(
    table: 'operation_phases' | 'operation_command_nodes', value: unknown, operationId: string, fnName: string, selfId: number | null = null,
): Promise<number | null> {
    if (value == null || value === '' || value === 0 || value === false) return null;
    const id = slotIntOrNull(value);
    const refuse = (): RenderableDenial => new RenderableDenial(table === 'operation_phases' ? PHASE_NOT_ON_OPERATION_WORDS : NODE_NOT_ON_OPERATION_WORDS, {
        auditEvent: 'authz.not_found.denied', outcome: 'refused', clientCode: 'RECORD_GONE', httpStatus: 404,
        fields: { fnName, operationId, table, ...(id ? { targetId: id } : {}) },
    });
    if (!id || id === selfId) throw refuse();
    const { data, error } = await supabase.from(table).select('id').eq('id', id).eq('operation_id', operationId).maybeSingle();
    handleSupabaseError({ error, message: 'The operation could not be checked. Nothing was saved.' });
    if (!data) throw refuse();
    return id;
}

export async function addScheduleEntry(operationId: string, data: Record<string, unknown>) {
    // A bare empty string from the form is normalised to null so callers can pass
    // through React form state without conditional casting.
    const scheduledTime = data.scheduledTime || null;
    const phaseId = await assertChildOfOperation('operation_phases', data.phaseId, operationId, 'addScheduleEntry');
    const { data: result, error } = await supabase.from('operation_schedule_entries').insert({
        operation_id: operationId,
        label: data.label,
        scheduled_time: scheduledTime,
        phase_id: phaseId,
        notes: data.notes || null,
        status: data.status || null,
        sort_order: data.sortOrder || 0,
    }).select('id, operation_id, label, scheduled_time, phase_id, notes, sort_order, created_at, status').single();
    handleSupabaseError({ error, message: 'Failed to add schedule entry' });
    return result;
}

export async function updateScheduleEntry(entryId: number, data: Record<string, unknown>, operationId?: string, organizationId?: string) {
    // operation_id is the tenant boundary on this child table — see
    // updateOperationPhase / deleteScheduleEntry.
    if (!operationId) throw new Error('updateScheduleEntry: operationId is required');
    if (!organizationId) throw new Error('updateScheduleEntry: organizationId is required');
    const updates: Record<string, unknown> = {};
    if (data.label !== undefined) updates.label = data.label;
    // Empty string → null lets the form clear a previously-set time.
    if (data.scheduledTime !== undefined) updates.scheduled_time = data.scheduledTime || null;
    if (data.phaseId !== undefined) updates.phase_id = await assertChildOfOperation('operation_phases', data.phaseId, operationId, 'updateScheduleEntry');
    if (data.notes !== undefined) updates.notes = data.notes;
    if (data.status !== undefined) updates.status = data.status;
    if (data.sortOrder !== undefined) updates.sort_order = data.sortOrder;
    const { data: wrote, error } = Object.keys(updates).length > 0
        ? await supabase.from('operation_schedule_entries').update(updates).eq('id', entryId).eq('operation_id', operationId).select('id')
        : await supabase.from('operation_schedule_entries').select('id').eq('id', entryId).eq('operation_id', operationId).limit(1);
    handleSupabaseError({ error, message: 'Failed to update schedule entry' });
    assertWroteRow(wrote, organizationId, { operationId, entryId: auditId(entryId) });
}

export async function deleteScheduleEntry(entryId: number, operationId?: string, organizationId?: string) {
    if (!operationId) throw new Error('deleteScheduleEntry: operationId is required');
    if (!organizationId) throw new Error('deleteScheduleEntry: organizationId is required');
    const { data: gone, error } = await supabase.from('operation_schedule_entries').delete()
        .eq('id', entryId).eq('operation_id', operationId).select('id');
    handleSupabaseError({ error, message: 'Failed to delete schedule entry' });
    assertWroteRow(gone, organizationId, { operationId, entryId: auditId(entryId) });
}

// =============================================================================
// Task CRUD
// =============================================================================

export async function addOperationTask(operationId: string, data: Record<string, unknown>, assigneeSees?: AssigneeSees) {
    const hostOrgId = await operationHostOrg(operationId);
    await assertAssigneeOnOperation(data.assignedUserId, operationId, hostOrgId, 'addOperationTask', assigneeSees);
    await assertOpHostRefInOrg('units', data.assignedUnitId, hostOrgId, 'addOperationTask');
    const phaseId = await assertChildOfOperation('operation_phases', data.phaseId, operationId, 'addOperationTask');
    const { data: result, error } = await supabase.from('operation_tasks').insert({
        operation_id: operationId,
        title: data.title,
        description: data.description || null,
        task_type: data.taskType || 'primary',
        assigned_unit_id: data.assignedUnitId || null,
        assigned_user_id: data.assignedUserId || null,
        phase_id: phaseId,
        status: data.status || 'Pending',
        priority: data.priority || 'Normal',
        sort_order: data.sortOrder || 0,
    }).select('id, operation_id, title, description, task_type, assigned_unit_id, assigned_user_id, phase_id, status, priority, sort_order, created_at').single();
    handleSupabaseError({ error, message: 'Failed to add task' });
    return result;
}

export async function updateOperationTask(taskId: number, data: Record<string, unknown>, operationId?: string, organizationId?: string, assigneeSees?: AssigneeSees) {
    // operation_id is the tenant boundary on this child table — see
    // updateOperationPhase / deleteOperationTask.
    if (!operationId) throw new Error('updateOperationTask: operationId is required');
    if (!organizationId) throw new Error('updateOperationTask: organizationId is required');
    const hostOrgId = await operationHostOrg(operationId);
    await assertAssigneeOnOperation(data.assignedUserId, operationId, hostOrgId, 'updateOperationTask', assigneeSees);
    await assertOpHostRefInOrg('units', data.assignedUnitId, hostOrgId, 'updateOperationTask');
    const updates: Record<string, unknown> = {};
    if (data.title !== undefined) updates.title = data.title;
    if (data.description !== undefined) updates.description = data.description;
    if (data.taskType !== undefined) updates.task_type = data.taskType;
    if (data.assignedUnitId !== undefined) updates.assigned_unit_id = data.assignedUnitId || null;
    if (data.assignedUserId !== undefined) updates.assigned_user_id = data.assignedUserId || null;
    if (data.phaseId !== undefined) updates.phase_id = await assertChildOfOperation('operation_phases', data.phaseId, operationId, 'updateOperationTask');
    if (data.status !== undefined) updates.status = data.status;
    if (data.priority !== undefined) updates.priority = data.priority;
    if (data.sortOrder !== undefined) updates.sort_order = data.sortOrder;
    const { data: wrote, error } = Object.keys(updates).length > 0
        ? await supabase.from('operation_tasks').update(updates).eq('id', taskId).eq('operation_id', operationId).select('id')
        : await supabase.from('operation_tasks').select('id').eq('id', taskId).eq('operation_id', operationId).limit(1);
    handleSupabaseError({ error, message: 'Failed to update task' });
    assertWroteRow(wrote, organizationId, { operationId, taskId: auditId(taskId) });
}

export async function deleteOperationTask(taskId: number, operationId?: string, organizationId?: string) {
    if (!operationId) throw new Error('deleteOperationTask: operationId is required');
    if (!organizationId) throw new Error('deleteOperationTask: organizationId is required');
    const { data: gone, error } = await supabase.from('operation_tasks').delete()
        .eq('id', taskId).eq('operation_id', operationId).select('id');
    handleSupabaseError({ error, message: 'Failed to delete task' });
    assertWroteRow(gone, organizationId, { operationId, taskId: auditId(taskId) });
}

// =============================================================================
// Command Node CRUD
// =============================================================================

export async function addCommandNode(operationId: string, data: Record<string, unknown>, assigneeSees?: AssigneeSees) {
    const hostOrgId = await operationHostOrg(operationId);
    await assertAssigneeOnOperation(data.assignedUserId, operationId, hostOrgId, 'addCommandNode', assigneeSees);
    await assertOpHostRefInOrg('units', data.assignedUnitId, hostOrgId, 'addCommandNode');
    await assertOpHostRefInOrg('fleet_groups', data.fleetGroupId, hostOrgId, 'addCommandNode');
    const parentId = await assertChildOfOperation('operation_command_nodes', data.parentId, operationId, 'addCommandNode');
    const { data: result, error } = await supabase.from('operation_command_nodes').insert({
        operation_id: operationId,
        parent_id: parentId,
        label: data.label,
        node_type: data.nodeType || 'position',
        assigned_user_id: data.assignedUserId || null,
        assigned_unit_id: data.assignedUnitId || null,
        fleet_group_id: data.fleetGroupId || null,
        pos_x: data.posX || 0,
        pos_y: data.posY || 0,
        color: data.color || null,
        icon: data.icon || null,
        sort_order: data.sortOrder || 0,
    }).select('id, operation_id, parent_id, label, node_type, assigned_user_id, assigned_unit_id, pos_x, pos_y, color, icon, sort_order, created_at, fleet_group_id, live_status').single();
    handleSupabaseError({ error, message: 'Failed to add command node' });
    return result;
}

export async function updateCommandNode(nodeId: number, data: Record<string, unknown>, operationId?: string, organizationId?: string, assigneeSees?: AssigneeSees) {
    // operation_id is the tenant boundary on this child table — see
    // updateOperationPhase / deleteCommandNode.
    if (!operationId) throw new Error('updateCommandNode: operationId is required');
    if (!organizationId) throw new Error('updateCommandNode: organizationId is required');
    const hostOrgId = await operationHostOrg(operationId);
    await assertAssigneeOnOperation(data.assignedUserId, operationId, hostOrgId, 'updateCommandNode', assigneeSees);
    await assertOpHostRefInOrg('units', data.assignedUnitId, hostOrgId, 'updateCommandNode');
    await assertOpHostRefInOrg('fleet_groups', data.fleetGroupId, hostOrgId, 'updateCommandNode');
    const updates: Record<string, unknown> = {};
    if (data.parentId !== undefined) updates.parent_id = await assertChildOfOperation('operation_command_nodes', data.parentId, operationId, 'updateCommandNode', slotIntOrNull(nodeId));
    if (data.label !== undefined) updates.label = data.label;
    if (data.nodeType !== undefined) updates.node_type = data.nodeType;
    if (data.assignedUserId !== undefined) updates.assigned_user_id = data.assignedUserId || null;
    if (data.assignedUnitId !== undefined) updates.assigned_unit_id = data.assignedUnitId || null;
    if (data.fleetGroupId !== undefined) updates.fleet_group_id = data.fleetGroupId || null;
    if (data.posX !== undefined) updates.pos_x = data.posX;
    if (data.posY !== undefined) updates.pos_y = data.posY;
    if (data.color !== undefined) updates.color = data.color;
    if (data.icon !== undefined) updates.icon = data.icon;
    if (data.sortOrder !== undefined) updates.sort_order = data.sortOrder;
    if (data.liveStatus !== undefined) updates.live_status = data.liveStatus || null;
    const { data: wrote, error } = Object.keys(updates).length > 0
        ? await supabase.from('operation_command_nodes').update(updates).eq('id', nodeId).eq('operation_id', operationId).select('id')
        : await supabase.from('operation_command_nodes').select('id').eq('id', nodeId).eq('operation_id', operationId).limit(1);
    handleSupabaseError({ error, message: 'Failed to update command node' });
    assertWroteRow(wrote, organizationId, { operationId, nodeId: auditId(nodeId) });
}

export async function deleteCommandNode(nodeId: number, operationId?: string, organizationId?: string) {
    if (!operationId) throw new Error('deleteCommandNode: operationId is required');
    if (!organizationId) throw new Error('deleteCommandNode: organizationId is required');
    const { data: gone, error } = await supabase.from('operation_command_nodes').delete()
        .eq('id', nodeId).eq('operation_id', operationId).select('id');
    handleSupabaseError({ error, message: 'Failed to delete command node' });
    assertWroteRow(gone, organizationId, { operationId, nodeId: auditId(nodeId) });
}

// =============================================================================
// Ship slots + seat assignments
// =============================================================================
// operation_ship_slots = organiser-authored ships (parent) with named seats
// (children via parent_slot_id) or flat capacity slots. operation_slot_assignments
// = who is applied-for / assigned to a slot. Both are op-scoped children (tenant
// boundary derives through operation_id); every mutation reuses verifyOperationAccess
// + the in-op FK asserts and rides the existing operation_update realtime event.

const SHIP_SLOT_COLS = 'id, operation_id, parent_slot_id, ship_id, label, seat_role, capacity, sort_order, notes, created_at, updated_at, fleet_booking_id, live_status, ask_first, required_certification:certifications!operation_ship_slots_required_certification_id_fkey(id, name)';
const SLOT_ASSIGNMENT_COLS = 'id, operation_id, slot_id, user_id, status, user_ship_id, assigned_by, created_at, updated_at';

function slotIntOrNull(v: unknown): number | null {
    const n = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() ? Number(v.trim()) : NaN);
    return Number.isInteger(n) && n > 0 ? n : null;
}

function clampSlotCapacity(v: unknown): number {
    const n = typeof v === 'number' ? v : Number(v);
    return Number.isInteger(n) && n >= 1 ? Math.min(n, 500) : 1;
}

// ship_id references the GLOBAL platform_ships catalog (no organization_id), so
// this is existence-only — never an org check (assertOpHostRefInOrg would break).
// Falsy = no ship ref = allowed.
async function assertPlatformShipExists(shipId: unknown, fnName: string): Promise<void> {
    if (shipId == null || shipId === '' || shipId === 0 || shipId === false) return;
    const id = slotIntOrNull(shipId);
    if (!id) throw new SecurityDenial('That ship is not valid.', {
        auditEvent: 'authz.cross_org.denied', fields: { fnName },
    });
    const { data } = await supabase.from('platform_ships').select('id').eq('id', id).maybeSingle();
    if (!data) throw new SecurityDenial('That ship is not in the catalogue.', {
        auditEvent: 'authz.cross_org.denied', fields: { fnName, shipId: id },
    });
}




// Scoped to the operation (a seat always carries its element's operation: assertValidParentSlot), so another operation's or
// another org's element with seats answers as a missing one does, never in these words.
async function slotHasChildren(operationId: string, slotId: number): Promise<boolean> {
    const { count, error } = await supabase.from('operation_ship_slots').select('id', { count: 'exact', head: true }).eq('operation_id', operationId).eq('parent_slot_id', slotId);
    // A count that failed or did not come is never "no seats": nesting a ship that has them would orphan its seats.
    if (error || typeof count !== 'number') throw new Error(SLOT_SEATS_UNCHECKED_WORDS, { cause: error ?? undefined });
    return count > 0;
}
/** The words when whether a ship has seats could not be read, so it was not nested. */
export const SLOT_SEATS_UNCHECKED_WORDS = "Whether this ship has seats couldn't be checked, so it was not moved. Try again.";

async function slotHasAssignments(slotId: number): Promise<boolean> {
    const { count } = await supabase.from('operation_slot_assignments').select('id', { count: 'exact', head: true }).eq('slot_id', slotId);
    return (count ?? 0) > 0;
}

// Validate a parent_slot_id: in THIS op, not self, and TOP-LEVEL (its own
// parent_slot_id is null). The top-level rule enforces a max depth of 2
// (ship -> seat) AND prevents cycles — once A is a child of B, B can no longer
// be re-parented under A (A is not top-level). Returns the validated parent id.
async function assertValidParentSlot(operationId: string, parentSlotId: unknown, selfSlotId: number | null, fnName: string): Promise<number> {
    const pid = slotIntOrNull(parentSlotId);
    if (!pid) throw refusedDenial(SLOT_NOT_ON_OPERATION_WORDS, {
        auditEvent: 'authz.cross_org.denied', httpStatus: 404, clientCode: 'RECORD_GONE', fields: { fnName, operationId },
    });
    if (selfSlotId != null && pid === selfSlotId) throw new Error('A slot cannot be its own parent.');
    const { data } = await supabase.from('operation_ship_slots')
        .select('id, parent_slot_id').eq('id', pid).eq('operation_id', operationId).maybeSingle();
    if (!data) throw refusedDenial(SLOT_NOT_ON_OPERATION_WORDS, {
        auditEvent: 'authz.cross_org.denied', httpStatus: 404, clientCode: 'RECORD_GONE', fields: { fnName, operationId, parentSlotId: pid },
    });
    if ((data as { parent_slot_id?: number | null }).parent_slot_id != null) {
        throw new Error('Seats can only be added to a ship, not to another seat.');
    }
    return pid;
}

// A seat's certificate is a client-supplied key and the slot has no org column: the operation's host org holds it.
async function certificateOrgOfOperation(operationId: string): Promise<string> {
    const hostOrgId = await operationHostOrg(operationId);
    if (!hostOrgId) throw new SecurityDenial("That seat isn't on this operation.", { auditEvent: 'authz.cross_org.denied', fields: { operationId } });
    return hostOrgId;
}

async function assertCertificatesOnOperation(operationId: string, certificationIds: readonly number[]): Promise<void> {
    await assertSeatCertificatesInOrg(await certificateOrgOfOperation(operationId), certificationIds);
}

// --- Slot CRUD (organiser designs ships + seats; operations:manage) ---

export async function addShipSlot(operationId: string, data: Record<string, unknown>, opts: { certificateChecked?: boolean } = {}) {
    // A seat's parent must be a top-level ship in THIS op; a ship that already
    // holds assigned members can't gain seats (a slot is EITHER a fillable slot OR
    // a container of seats — never both, so parent-level assignments can't be
    // orphaned when seats are added later).
    if (data.parentSlotId) {
        const pid = await assertValidParentSlot(operationId, data.parentSlotId, null, 'addShipSlot');
        if (await slotHasAssignments(pid)) throw new Error('Remove assigned members from this ship before adding seats.');
    }
    await assertPlatformShipExists(data.shipId, 'addShipSlot');
    if (seatRoleTooLong(data.seatRole)) throw new Error(SEAT_ROLE_TOO_LONG_WORDS);
    const certificationId = seatCertificateIdOf(data.requiredCertificationId) ?? null;
    if (certificationId && !opts.certificateChecked) await assertCertificatesOnOperation(operationId, [certificationId]);
    const { data: result, error } = await supabase.from('operation_ship_slots').insert({
        operation_id: operationId,
        parent_slot_id: slotIntOrNull(data.parentSlotId),
        ship_id: slotIntOrNull(data.shipId),
        label: String(data.label ?? '').trim() || 'Slot',
        // Cleaned as the settings' list is (seatRoleToStore), so a typed role matches its label by roleKeyOf.
        seat_role: seatRoleToStore(data.seatRole),
        capacity: clampSlotCapacity(data.capacity),
        sort_order: typeof data.sortOrder === 'number' ? data.sortOrder : 0,
        notes: data.notes ? String(data.notes) : null,
        // The rework (021): a seat members ask for instead of claiming.
        ask_first: data.askFirst === true,
        // What the seat asks for; it warns and ranks, and refuses nobody.
        required_certification_id: certificationId,
    }).select(SHIP_SLOT_COLS).single();
    handleSupabaseError({ error, message: 'Failed to add ship slot' });
    return result;
}

export async function updateShipSlot(slotId: number, data: Record<string, unknown>, operationId?: string, organizationId?: string) {
    if (!operationId) throw new Error('updateShipSlot: operationId is required');
    if (!organizationId) throw new Error('updateShipSlot: organizationId is required');
    if (seatRoleTooLong(data.seatRole)) throw new Error(SEAT_ROLE_TOO_LONG_WORDS);
    if (data.parentSlotId) {
        await assertValidParentSlot(operationId, data.parentSlotId, slotId, 'updateShipSlot');
        // A ship that already has seats can't itself be nested under another ship.
        if (await slotHasChildren(operationId, slotId)) throw new Error('This ship has seats; remove them before nesting it under another ship.');
    }
    if (data.shipId !== undefined) await assertPlatformShipExists(data.shipId, 'updateShipSlot');
    const certificationId = seatCertificateIdOf(data.requiredCertificationId);
    if (certificationId) await assertCertificatesOnOperation(operationId, [certificationId]);
    const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (data.parentSlotId !== undefined) updates.parent_slot_id = slotIntOrNull(data.parentSlotId);
    if (data.shipId !== undefined) updates.ship_id = slotIntOrNull(data.shipId);
    if (data.label !== undefined) updates.label = String(data.label).trim() || 'Slot';
    if (data.seatRole !== undefined) updates.seat_role = seatRoleToStore(data.seatRole);
    if (data.capacity !== undefined) updates.capacity = clampSlotCapacity(data.capacity);
    if (data.sortOrder !== undefined) updates.sort_order = typeof data.sortOrder === 'number' ? data.sortOrder : 0;
    if (data.notes !== undefined) updates.notes = data.notes ? String(data.notes) : null;
    if (certificationId !== undefined) updates.required_certification_id = certificationId;
    // Ask first (021): turning it OFF while requests wait on the seat is refused in words — answer them first.
    if (data.askFirst !== undefined) {
        if (data.askFirst !== true) await assertNoOpenAsksOn(operationId, slotId);
        updates.ask_first = data.askFirst === true;
    }
    const { data: wrote, error } = await supabase.from('operation_ship_slots').update(updates)
        .eq('id', slotId).eq('operation_id', operationId).select('id');
    handleSupabaseError({ error, message: 'Failed to update ship slot' });
    assertWroteRow(wrote, organizationId, { operationId, slotId: auditId(slotId) });
}

export async function deleteShipSlot(slotId: number, operationId?: string, organizationId?: string) {
    if (!operationId) throw new Error('deleteShipSlot: operationId is required');
    if (!organizationId) throw new Error('deleteShipSlot: organizationId is required');
    // The rework: the seat requests on it (or on its seats) are closed first, resolved as withdrawn — the
    // cascade would take their rows and leave their notices owed. A read that fails refuses the delete.
    const { data: kids, error: kidErr } = await supabase.from('operation_ship_slots').select('id').eq('operation_id', operationId).eq('parent_slot_id', slotId).order('id', { ascending: true }).limit(1000);
    handleSupabaseError({ error: kidErr, message: 'Failed to read the seats' });
    const asks = await readOpenAsks(operationId, { slotIds: [slotId, ...((kids ?? []) as Array<{ id: number }>).map((k) => Number(k.id))] });
    const hostOrgId = await operationHostOrg(operationId);
    if (hostOrgId) await dropAsks(hostOrgId, operationId, asks, { by: 'system', reason: 'withdrawn' });
    // Child seats + assignments cascade via FK ON DELETE CASCADE.
    const { data: gone, error } = await supabase.from('operation_ship_slots').delete()
        .eq('id', slotId).eq('operation_id', operationId).select('id');
    handleSupabaseError({ error, message: 'Failed to delete ship slot' });
    assertWroteRow(gone, organizationId, { operationId, slotId: auditId(slotId) });
}

// --- Seats are claimed, moved and overridden through lib/db/opSeats.ts. The v15 apply / approve /
// withdraw flow is retired: its rows stay as they were (reading: no approval invented) and a member
// claims a seat instead.

// =============================================================================
// Creating the order's elements, and the RUN writes
// =============================================================================

/** One element of a new operation: a ship (or a single-seat craft) and its named seats. */
export interface NewOperationElement {
    label?: unknown;
    shipId?: unknown;
    requiredCertificationId?: unknown;
    seats?: Array<{ label?: unknown; role?: unknown; requiredCertificationId?: unknown }>;
}

const ELEMENT_WORDS = Object.freeze({
    tooMany: `An operation has ${OPERATION_TEXT_LIMITS.elements} elements at most.`,
    tooManySeats: `An element has ${OPERATION_TEXT_LIMITS.seatsPerElement} seats at most.`,
    label: 'Every element and seat needs a name (up to 60 characters).',
    staleShip: (label: string) => `${label} names a ship model that is no longer in the catalogue.`,
});

const elementLabel = (v: unknown): string => {
    const text = stripHtml(v, 61);
    if (text.length < 1 || text.length > 60) throw new Error(ELEMENT_WORDS.label);
    return text;
};

/**
 * operation:create's `elements[{label, shipId?, requiredCertificationId?, seats[{label, role?, requiredCertificationId?}]}]`,
 * capped 30 × 30. An element with seats is a ship (its seats are claimed, and only a seat names a certificate); one without
 * is a single seat itself. The ship model is checked against the catalogue (existence only), each certificate is asserted in
 * the org. Validated whole before anything is written.
 */
export interface PlannedOperationElement {
    label: string;
    shipId: number | null;
    requiredCertificationId: number | null;
    seats: Array<{ label: string; role: string | null; requiredCertificationId: number | null }>;
}

/** The elements, checked whole (shape, names, caps) — pure, so operation:create refuses before writing. */
export function planOperationElements(elements: unknown): PlannedOperationElement[] {
    if (elements === undefined || elements === null) return [];
    if (!Array.isArray(elements)) throw new Error(ELEMENT_WORDS.label);
    if (elements.length > OPERATION_TEXT_LIMITS.elements) throw new Error(ELEMENT_WORDS.tooMany);
    return (elements as NewOperationElement[]).map((e) => {
        const seats = Array.isArray(e?.seats) ? e.seats : [];
        if (seats.length > OPERATION_TEXT_LIMITS.seatsPerElement) throw new Error(ELEMENT_WORDS.tooManySeats);
        return {
            label: elementLabel(e?.label),
            shipId: slotIntOrNull(e?.shipId),
            requiredCertificationId: seats.length > 0 ? null : seatCertificateIdOf(e?.requiredCertificationId) ?? null,
            seats: seats.map((s) => {
                if (seatRoleTooLong(s?.role)) throw new Error(SEAT_ROLE_TOO_LONG_WORDS);
                return { label: elementLabel(s?.label), role: seatRoleToStore(s?.role), requiredCertificationId: seatCertificateIdOf(s?.requiredCertificationId) ?? null };
            }),
        };
    });
}

/**
 * operation:create's elements checked whole BEFORE anything is written: their shape and caps
 * (planOperationElements) and that every ship model they name is still in the catalogue — one read for them
 * all. A template saved before a ship left the catalogue is refused in words (409 OP_ELEMENT_SHIP), never
 * half-made into a draft without its elements. Every certificate the wizard's tree names is the org's
 * (SecurityDenial, one audit line, nothing written).
 */
export async function checkOperationElements(elements: unknown, organizationId: string): Promise<PlannedOperationElement[]> {
    const plan = planOperationElements(elements);
    await assertSeatCertificatesInOrg(organizationId, seatCertificateIdsOf(plan));
    const shipIds = [...new Set(plan.map((e) => e.shipId).filter((id): id is number => id !== null))];
    if (shipIds.length === 0) return plan;
    const { data, error } = await supabase.from('platform_ships')
        .select('id')
        .in('id', shipIds)
        .order('id', { ascending: true })
        .limit(shipIds.length);
    handleSupabaseError({ error, message: 'Failed to check the ship models' });
    const found = new Set(((data ?? []) as Array<{ id: number }>).map((r) => Number(r.id)));
    const stale = plan.find((e) => e.shipId !== null && !found.has(e.shipId));
    if (stale) {
        throw new RenderableDenial(ELEMENT_WORDS.staleShip(stale.label), {
            auditEvent: 'operations.element.refused', outcome: 'refused', clientCode: 'OP_ELEMENT_SHIP', httpStatus: 409, fields: { shipId: stale.shipId },
        });
    }
    return plan;
}

/**
 * operation:create is all-or-nothing: the draft it has just made is taken away again when anything after
 * its row could not be written (createOperation's own markers, commander, allies and log line; the
 * elements; the deputies) or its publish / go-live was stopped before the move was written (not by the
 * checklist, whose refusal names the draft) — only while it is still that draft (this org, Planning), its
 * children with it (ON DELETE CASCADE, as deleteOperation relies on), and every org the create told about
 * it is told again. Never throws: the caller re-throws the refusal that caused it. A delete that fails is
 * logged loudly (the draft then stays, as before this existed).
 */
export async function discardNewDraft(organizationId: string, operationId: string): Promise<boolean> {
    if (!organizationId) throw new Error('discardNewDraft: organizationId is required');
    try {
        const { data: allies } = await supabase.from('operation_allied_orgs')
            .select('organization_id')
            .eq('operation_id', operationId)
            .order('organization_id', { ascending: true })
            .limit(JOINT_LINK_CAP);
        // A draft still in Planning takes its Discord channel's comms log lines with it, before it goes (deleteOperation's rule; once
        // it is gone their key no longer says whose they were). A removal that fails keeps the draft.
        const { data: still, error: readError } = await supabase.from('operations')
            .select('id')
            .eq('id', operationId)
            .eq('organization_id', organizationId)
            .eq('status', OperationStatus.Planning)
            .maybeSingle();
        if (readError) {
            log.error('create: the half-made draft could not be read to take it away', { organizationId, operationId, code: readError.code });
            return false;
        }
        if (still) await forgetOperationDiscordLines(organizationId, operationId);
        const { data, error } = await supabase.from('operations').delete()
            .eq('id', operationId)
            .eq('organization_id', organizationId)
            .eq('status', OperationStatus.Planning)
            .select('id');
        if (error) {
            log.error('create: the half-made draft could not be taken away', { organizationId, operationId, code: error.code });
            return false;
        }
        cache.invalidatePrefix(`verifyOpAccess:${operationId}::`);
        const gone = ((data ?? []) as unknown[]).length > 0;
        // A draft taken away is gone, its ally links with it: the host and the orgs it was linked to hear `{}`, with no read. One
        // that stayed (it moved past Planning meanwhile) signals through the funnel.
        if (gone) void broadcastOperationGone([organizationId, ...((allies ?? []) as Array<{ organization_id: string }>).map((a) => a.organization_id)]);
        else void broadcastOpChange(operationId, organizationId);
        // The order's rows the create wrote go with the draft.
        if (gone) {
            await clearOperationLinks(organizationId, operationId)
                .catch((err: unknown) => log.error('create: the draft\'s link rows could not be cleared', { organizationId, operationId, err }));
        }
        return gone;
    } catch (err) {
        log.error('create: the half-made draft could not be taken away', { organizationId, operationId, err });
        return false;
    }
}

/**
 * Writes an order's elements onto a draft. One read for the whole tree. A series' payload is frozen when it is made, so a
 * certificate deleted since must not cost an instance its seats: one that is not the org's is left off the seat that named it, the
 * rest of the tree is written, and the refusal comes last. The series' instance then stays a draft holding what could be written,
 * as with a deleted marker; operation:create takes its draft away again. A read that fails writes nothing: it cannot tell.
 */
export async function createOperationElements(operationId: string, elements: unknown): Promise<number> {
    const plan = planOperationElements(elements);
    if (plan.length === 0) return 0;
    for (const e of plan) if (e.shipId) await assertPlatformShipExists(e.shipId, 'createOperationElements');
    const asked = seatCertificateIdsOf(plan);
    let held = new Set<number>();
    let refusal: SecurityDenial | null = null;
    if (asked.length > 0) {
        const hostOrgId = await certificateOrgOfOperation(operationId);
        held = await seatCertificatesInOrg(hostOrgId, asked);
        const gone = asked.find((id) => !held.has(id));
        if (gone !== undefined) refusal = seatCertificateDenial(hostOrgId, gone);
    }
    const stillHeld = (id: number | null) => (id !== null && held.has(id) ? id : null);
    let made = 0;
    for (const [i, e] of plan.entries()) {
        const parent = await addShipSlot(operationId, { label: e.label, shipId: e.shipId, capacity: 1, sortOrder: i, requiredCertificationId: stillHeld(e.requiredCertificationId) }, { certificateChecked: true });
        made++;
        const parentId = (parent as { id: number } | null)?.id;
        if (!parentId) continue;
        for (const [j, seat] of e.seats.entries()) {
            await addShipSlot(operationId, { label: seat.label, seatRole: seat.role, capacity: 1, sortOrder: j, parentSlotId: parentId, requiredCertificationId: stillHeld(seat.requiredCertificationId) }, { certificateChecked: true });
            made++;
        }
    }
    if (refusal) throw refusal;
    return made;
}

export const RUN_WORDS = Object.freeze({
    elementStatus: 'Pick a status from the list.',
    topLevel: 'Set the status of an element, not a seat.',
    order: `An order is 1-${OPERATION_TEXT_LIMITS.order} characters under one of the five headings.`,
    nudgeTargets: `Nudge 1-${OPERATION_TEXT_LIMITS.nudgeTargets} people at a time.`,
    nudgedRecently: 'You nudged them a moment ago.',
    notOnRoster: "They aren't on this operation.",
    selfNotOnRoster: "You aren't on this operation.",
    readyChanged: 'Your ready status changed a moment ago. Try again.',
    note: `A log line is 1-${OPERATION_TEXT_LIMITS.note} characters.`,
    noteRoster: 'Only the roster and the staff post to this log.',
    notePace: `You can post ${OPERATION_TEXT_LIMITS.notesPerMinute} log lines a minute. Wait a moment.`,
    notePaceUnchecked: "The log couldn't be checked just now. Try again.",
    alert: `An alert is 1-${OPERATION_TEXT_LIMITS.alert} characters.`,
});

/**
 * operation:broadcast_alert's message: a string, stripped of markup, 1 to OPERATION_TEXT_LIMITS.alert characters, or
 * refused in words before anything is stored or pushed (the alert row, the ALERT log line and the push all carry it).
 */
export function operationAlertTextOf(raw: unknown, organizationId: string, operationId: string): string {
    const body = stripHtml(raw, OPERATION_TEXT_LIMITS.alert + 1);
    if (body.length < 1 || body.length > OPERATION_TEXT_LIMITS.alert) {
        throw refusedDenial(RUN_WORDS.alert, { auditEvent: 'operations.alert.text_refused', httpStatus: 400, clientCode: 'OP_ALERT_TEXT', fields: { organizationId, operationId } });
    }
    return body;
}

/** operation:set_element_status — a top-level element's status on the wall (or clear it). */
export async function setElementStatus(operationId: string, slotId: unknown, liveStatus: unknown, actorId: number): Promise<void> {
    const sid = slotIntOrNull(slotId);
    if (liveStatus !== null && (typeof liveStatus !== 'string' || !OPERATION_LIVE_STATUSES.includes(liveStatus))) throw new Error(RUN_WORDS.elementStatus);
    const { data: slot, error } = await supabase.from('operation_ship_slots')
        .select('id, label, parent_slot_id')
        .eq('id', sid ?? -1)
        .eq('operation_id', operationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the element' });
    if (!slot) throw new SecurityDenial("That element isn't on this operation.", { auditEvent: 'authz.cross_org.denied', fields: { operationId, slotId: sid } });
    const row = slot as { id: number; label: string; parent_slot_id: number | null };
    if (row.parent_slot_id !== null) throw new Error(RUN_WORDS.topLevel);
    const actorName = actorNameOf(actorId);
    const { error: upErr } = await supabase.from('operation_ship_slots')
        .update({ live_status: liveStatus, updated_at: new Date().toISOString() })
        .eq('id', row.id)
        .eq('operation_id', operationId);
    handleSupabaseError({ error: upErr, message: 'Failed to set the element status' });
    await logOperationEntry(operationId, 'STATUS_CHANGE', `${await actorName} set ${row.label} to ${liveStatus ?? 'no status'}`, actorId);
}

/**
 * operation:advance_phase — the open sequential phase completes (with its cascade onto its tasks and
 * milestones), the next one opens, readiness resets for the new phase, and a PHASE line is logged.
 * With nothing left to open: "That was the last phase. Close the operation when you're done."
 */
export async function advancePhase(operationId: string, actorId: number, organizationId: string): Promise<{ completedId: number | null; openedId: number }> {
    const { data, error } = await supabase.from('operation_phases')
        .select('id, name, phase_type, status, sort_order')
        .eq('operation_id', operationId)
        .order('sort_order', { ascending: true })
        .order('id', { ascending: true })
        .limit(1000);
    if (error) throw new Error(OPERATION_UNCHECKED_MESSAGE);
    const phases = ((data ?? []) as Array<{ id: number; name: string; phase_type: string | null; status: string | null }>)
        .filter((p) => (p.phase_type ?? 'sequential') === 'sequential');
    const current = phases.find((p) => p.status === 'Active') ?? null;
    const after = current ? phases.slice(phases.indexOf(current) + 1) : phases;
    const next = after.find((p) => (p.status ?? 'Pending') === 'Pending');
    if (!next) throw new RenderableDenial(OPERATION_PHASE_WORDS.lastPhase, {
        auditEvent: 'operations.phase.refused', outcome: 'refused', clientCode: 'OP_LAST_PHASE', httpStatus: 409, fields: { operationId },
    });
    const actorName = actorNameOf(actorId);
    if (current) await updateOperationPhase(current.id, { status: 'Completed' }, operationId, organizationId);
    await updateOperationPhase(next.id, { status: 'Active' }, operationId, organizationId);
    const { error: readyErr } = await supabase.from('operation_participants').update({ is_ready: false }).eq('operation_id', operationId);
    if (readyErr) log.warn('advance phase: readiness reset failed', { operationId, code: readyErr.code });
    await logOperationEntry(operationId, 'PHASE', `${await actorName} opened ${next.name}${current ? ` (${current.name} completed)` : ''}`, actorId);
    return { completedId: current?.id ?? null, openedId: next.id };
}

/**
 * operation:issue_order — a logged order after the order froze: an ORDER line under one of the five
 * headings, 1-1,000 characters, attributed. Only while the operation is live. The text is stored
 * plain.
 */
export async function issueOrder(operationId: string, section: unknown, text: unknown, actorId: number, status: OperationStatus): Promise<void> {
    if (status !== OperationStatus.Active) {
        throw new RenderableDenial(OPERATION_PHASE_WORDS.notLive, {
            auditEvent: 'operations.phase.refused', outcome: 'refused', clientCode: 'OP_NOT_LIVE', httpStatus: 409, fields: { operationId },
        });
    }
    const body = stripHtml(text, OPERATION_TEXT_LIMITS.order + 1);
    if (!isOrderSection(section) || body.length < 1 || body.length > OPERATION_TEXT_LIMITS.order) throw new Error(RUN_WORDS.order);
    const { error } = await supabase.from('operation_log_entries').insert({
        operation_id: operationId,
        entry_type: 'ORDER',
        log_entry: body,
        author_id: actorId,
        section,
    });
    handleSupabaseError({ error, message: 'Failed to log the order' });
}

/**
 * operation:timeline_add — a NOTE line on the log: anyone on the roster, the staff or a live deputy (what the log's post box
 * offers), an accepted ally's roster member included. The text is a string, stripped of markup, 1 to
 * OPERATION_TEXT_LIMITS.note characters (as an order is), stored plain; anything else is refused in words before any write. At
 * most OPERATION_TEXT_LIMITS.notesPerMinute NOTE lines per member per operation in a minute, counted in the log itself (a
 * count that fails refuses: a line is never written past a count nobody read). Every detail read and board admission embeds
 * the log, so one writer never makes it heavy for everyone else.
 */
export async function addTimelineNote(
    operationId: string,
    text: unknown,
    actorId: number,
    who: { onRoster?: boolean; staff?: boolean; deputy?: boolean },
    organizationId: string,
    nowMs: number = Date.now(),
): Promise<void> {
    if (!organizationId) throw new Error('addTimelineNote: organizationId is required');
    if (!(who.onRoster || who.staff || who.deputy)) {
        throw new SecurityDenial(RUN_WORDS.noteRoster, {
            auditEvent: 'authz.permission_denied',
            fields: { organizationId, operationId, action: 'operation:timeline_add' },
        });
    }
    const body = stripHtml(text, OPERATION_TEXT_LIMITS.note + 1);
    if (body.length < 1 || body.length > OPERATION_TEXT_LIMITS.note) {
        throw refusedDenial(RUN_WORDS.note, { auditEvent: 'operations.log.note_refused', httpStatus: 400, clientCode: 'OP_NOTE_TEXT', fields: { organizationId, operationId } });
    }
    const { count, error: countErr } = await supabase.from('operation_log_entries')
        .select('id', { count: 'exact', head: true })
        .eq('operation_id', operationId)
        .eq('author_id', actorId)
        .eq('entry_type', 'NOTE')
        .gte('created_at', new Date(nowMs - 60_000).toISOString());
    if (countErr || typeof count !== 'number') throw new Error(RUN_WORDS.notePaceUnchecked);
    if (count >= OPERATION_TEXT_LIMITS.notesPerMinute) {
        throw refusedDenial(RUN_WORDS.notePace, { auditEvent: 'operations.log.note_paced', httpStatus: 429, clientCode: 'OP_NOTE_PACE', fields: { organizationId, operationId } });
    }
    const { error } = await supabase.from('operation_log_entries').insert({
        operation_id: operationId,
        entry_type: 'NOTE',
        log_entry: body,
        author_id: actorId,
    });
    handleSupabaseError({ error, message: 'Failed to log operation entry' });
}

/**
 * The rework: a change made while the operation runs (seats added or edited, the command list, logistics) is a log
 * line under its heading — 'admin' (seats, logistics) or 'command' (the command list) — with who made it. Only while
 * Active (before go-live the order is still being written; nothing is logged). Never throws: the change is made.
 */
export async function logLiveChange(operationId: string, status: OperationStatus, section: 'admin' | 'command', what: string, actorId: number): Promise<void> {
    if (status !== OperationStatus.Active) return;
    try {
        const { error } = await supabase.from('operation_log_entries').insert({
            operation_id: operationId,
            entry_type: 'CHANGE',
            log_entry: `${await actorNameOf(actorId)} ${what}`,
            author_id: actorId,
            section,
        });
        if (error) log.warn('a live change could not be logged', { operationId, code: error.code });
    } catch (err) {
        log.warn('a live change could not be logged', { operationId, err });
    }
}

/** Nudges sent, by operation and member: at most one per target per op per two minutes (this process). */
const nudgedAt = new Map<string, number>();
export const _resetNudges = (): void => nudgedAt.clear();

/**
 * operation:nudge — "Command is waiting on you" to up to 50 people on the roster, each at most once per
 * two minutes. Only while live. Returns who was nudged; refused when every target was nudged a moment
 * ago, or one is not on the roster.
 */
export async function nudgeOperationMembers(hostOrgId: string, operationId: string, targetUserIds: unknown, status: OperationStatus, nowMs: number = Date.now()): Promise<{ nudged: number[] }> {
    if (status !== OperationStatus.Active) {
        throw new RenderableDenial(OPERATION_PHASE_WORDS.notLive, {
            auditEvent: 'operations.phase.refused', outcome: 'refused', clientCode: 'OP_NOT_LIVE', httpStatus: 409, fields: { operationId },
        });
    }
    const ids = Array.isArray(targetUserIds) ? [...new Set(targetUserIds.filter((v): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0))] : [];
    if (ids.length < 1 || ids.length > OPERATION_TEXT_LIMITS.nudgeTargets) throw new Error(RUN_WORDS.nudgeTargets);
    const { data, error } = await supabase.from('operation_participants')
        .select('user_id')
        .eq('operation_id', operationId)
        .in('user_id', ids)
        .order('user_id', { ascending: true })
        .limit(ids.length);
    if (error) throw new Error(OPERATION_UNCHECKED_MESSAGE);
    const onRoster = new Set(((data ?? []) as Array<{ user_id: number }>).map((r) => r.user_id));
    if (ids.some((id) => !onRoster.has(id))) throw new Error(RUN_WORDS.notOnRoster);
    for (const [k, at] of nudgedAt) if (nowMs - at >= NUDGE_COOLDOWN_MS) nudgedAt.delete(k);
    const due = ids.filter((id) => !nudgedAt.has(`${operationId}:${id}`));
    if (due.length === 0) throw new Error(RUN_WORDS.nudgedRecently);
    for (const id of due) nudgedAt.set(`${operationId}:${id}`, nowMs);
    await notifyOperationPeople(hostOrgId, operationId, due, {
        type: 'operation_nudge', title: 'Command is waiting on you', body: 'Open the live operation.', tab: 'live', push: true,
    });
    return { nudged: due };
}

// =============================================================================
// Board Element CRUD (Tactical Board)
// =============================================================================

// The tactical board's deltas: each goes to the live relay's hub, to that operation's ADMITTED board streams (GET
// /api/live/board/<op>, admitted through operation:board_admit and re-judged every 30 s), in whatever org each sits (joint
// operations). Board-only edits skip the org-wide operation_update: the board's audience is the few viewing it. The hub's
// fan-out never throws into the write, and nothing leaves for Supabase.

/** The creator's echo-suppression nonce, as the board makes it (a short token); anything else is dropped, never relayed. */
const boardNonceOf = (v: unknown): string | undefined => (typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v) ? v : undefined);

function handBoardDelta(operationId: string, payload: Record<string, unknown>): void {
    liveHub.publishBoard(String(operationId).toLowerCase(), payload);
    void opChanged(operationId, 'board');
}

export function broadcastBoardAdd(operationId: string, element: unknown, clientNonce?: string) {
    const payload = { operationId, op: 'add', element, clientNonce: boardNonceOf(clientNonce) };
    handBoardDelta(operationId, payload);
}

/** `changes` is what the write persisted (updateBoardElement's answer), never the client's raw data. */
export function broadcastBoardUpdate(operationId: string, elementId: number, changes: BoardElementChanges) {
    const payload = { operationId, op: 'update', elementId, changes };
    handBoardDelta(operationId, payload);
}

export function broadcastBoardDelete(operationId: string, elementId: number) {
    const payload = { operationId, op: 'delete', elementId };
    handBoardDelta(operationId, payload);
}

export async function addBoardElement(operationId: string, data: Record<string, unknown>) {
    const { data: result, error } = await supabase.from('operation_board_elements').insert({
        operation_id: operationId,
        element_type: data.elementType || 'unit',
        label: data.label || null,
        pos_x: data.posX || 0,
        pos_y: data.posY || 0,
        width: data.width || null,
        height: data.height || null,
        rotation: data.rotation || 0,
        color: data.color || null,
        data: data.data || {},
        layer: data.layer || 0,
        sort_order: data.sortOrder || 0,
    }).select('id, operation_id, element_type, label, pos_x, pos_y, width, height, rotation, color, data, layer, sort_order, created_at').single();
    handleSupabaseError({ error, message: 'Failed to add board element' });
    if (!result) throw new Error('Failed to add board element: no row returned');
    return result;
}

/** A board mark's editable fields: the client's name and the column each writes. The ONE allowlist of an edit. */
const BOARD_ELEMENT_FIELDS = [
    ['elementType', 'element_type'], ['label', 'label'], ['posX', 'pos_x'], ['posY', 'pos_y'], ['width', 'width'],
    ['height', 'height'], ['rotation', 'rotation'], ['color', 'color'], ['data', 'data'], ['layer', 'layer'], ['sortOrder', 'sort_order'],
] as const;

/** What an edit of a board mark persisted, by the client's names: the allowlisted fields it carried, nothing else. */
export type BoardElementChanges = Partial<Record<(typeof BOARD_ELEMENT_FIELDS)[number][0], unknown>>;

/**
 * Edit a board mark. Answers what it persisted (the allowlisted fields the edit carried, by the client's names), which is
 * what the board's viewers are sent; undefined when the edit carried none (nothing was written).
 */
export async function updateBoardElement(elementId: number, data: Record<string, unknown>, operationId?: string): Promise<BoardElementChanges | undefined> {
    // operation_id is the tenant boundary on this child table — see
    // updateOperationPhase / deleteBoardElement.
    if (!operationId) throw new Error('updateBoardElement: operationId is required');
    const updates: Record<string, unknown> = {};
    const changes: BoardElementChanges = {};
    for (const [field, column] of BOARD_ELEMENT_FIELDS) {
        if (data[field] === undefined) continue;
        updates[column] = data[field];
        changes[field] = data[field];
    }
    // Nothing to write (every field absent): nothing changed, and a mark that is there is never answered as gone.
    if (Object.keys(updates).length === 0) return undefined;
    const { data: changed, error } = await supabase.from('operation_board_elements').update(updates)
        .eq('id', elementId).eq('operation_id', operationId).select('id');
    handleSupabaseError({ error, message: 'Failed to update board element' });
    if (!changed || changed.length === 0) throw boardMarkGone(operationId, elementId);
    return changes;
}

/** Said when a mark's write matched no row (deleted by another planner, or never this operation's): never a silent success. */
export const BOARD_MARK_GONE_WORDS = 'That mark is no longer on the board. Nothing was changed.';

function boardMarkGone(operationId: string, elementId: number): RenderableDenial {
    return new RenderableDenial(BOARD_MARK_GONE_WORDS, {
        auditEvent: 'operations.board.refused', outcome: 'refused', clientCode: 'OP_MARK_GONE', httpStatus: 409,
        fields: { operationId, elementId },
    });
}

export async function deleteBoardElement(elementId: number, operationId?: string) {
    if (!operationId) throw new Error('deleteBoardElement: operationId is required');
    const { data: removed, error } = await supabase.from('operation_board_elements').delete()
        .eq('id', elementId).eq('operation_id', operationId).select('id');
    handleSupabaseError({ error, message: 'Failed to delete board element' });
    if (!removed || removed.length === 0) throw boardMarkGone(operationId, elementId);
}

// =============================================================================
// Logistics CRUD
// =============================================================================

export async function addLogisticsItem(operationId: string, data: Record<string, unknown>) {
    const { data: result, error } = await supabase.from('operation_logistics').insert({
        operation_id: operationId,
        item_name: data.itemName,
        quantity_needed: data.quantityNeeded || 1,
        quantity_fulfilled: data.quantityFulfilled || 0,
        category: data.category || 'general',
        status: data.status || 'Needed',
        notes: data.notes || null,
    }).select('id, operation_id, item_name, quantity_needed, quantity_fulfilled, fulfilled_by_org_id, fulfilled_by_user_id, category, status, notes, created_at').single();
    handleSupabaseError({ error, message: 'Failed to add logistics item' });
    return result;
}

/** Attempts on one read-modify-write of a line (a fulfil, or how many it needs) before the member is told it kept changing. */
const FULFIL_ATTEMPTS = 3;

/** The bounds a line's edit is held to (what the need's boxes take). */
const LOGISTICS_NAME_MAX = 120;
const LOGISTICS_NOTES_MAX = 300;
const LOGISTICS_QUANTITY_MAX = 9999;

/** The words an edit of a line is refused in. */
export const LOGISTICS_EDIT_WORDS = Object.freeze({
    name: `Name what is needed, in up to ${LOGISTICS_NAME_MAX} characters.`,
    quantity: 'How many is a whole number from 1 to 9,999.',
    belowBrought: (brought: number) => `${brought} are already brought. Ask for at least that many.`,
    kind: 'Pick a kind from the list.',
    notes: `A note is up to ${LOGISTICS_NOTES_MAX} characters.`,
    changed: 'That line changed a moment ago. Try again.',
});

/** What a line's two figures say of it: the one source of its stored status. */
const logisticsStatusOf = (brought: number, needed: number): LogisticsStatus =>
    (brought >= needed ? LogisticsStatus.Fulfilled : brought > 0 ? LogisticsStatus.Partial : LogisticsStatus.Needed);

/**
 * operation:update_logistics: a line's name, how many, kind and note, each checked and refused in words. What has been brought
 * is `fulfillLogisticsItem`'s alone: a count or a status sent here is ignored, and the status is derived from the two figures.
 * How many is never set below what is already brought, and moves as a compare-and-set on the count read.
 */
export async function updateLogisticsItem(itemId: number, data: Record<string, unknown>, operationId?: string, organizationId?: string) {
    // Scope by operation_id so a caller can't update a logistics item belonging
    // to another org's operation by id alone (mirrors deleteLogisticsItem).
    if (!operationId) throw new Error('updateLogisticsItem: operationId is required');
    if (!organizationId) throw new Error('updateLogisticsItem: organizationId is required');
    const refused = (words: string): RenderableDenial => refusedDenial(words, {
        auditEvent: 'operations.logistics.edit_refused', httpStatus: 400, clientCode: 'OP_LOGISTICS_FIELD', fields: { organizationId, operationId, itemId: auditId(itemId) },
    });
    const updates: Record<string, unknown> = {};
    if (data.itemName !== undefined) {
        const name = typeof data.itemName === 'string' ? stripHtml(data.itemName, LOGISTICS_NAME_MAX + 1) : '';
        if (name.length < 1 || name.length > LOGISTICS_NAME_MAX) throw refused(LOGISTICS_EDIT_WORDS.name);
        updates.item_name = name;
    }
    // fulfilled_by_org_id / fulfilled_by_user_id are deliberately NOT writable here.
    // They are attribution FKs and were taken verbatim from the client, with no assert
    // that either id belongs to the caller's org. The org id in particular is reachable
    // from the allied/joint-operation surface, so a permitted member could attribute
    // fulfilment to an arbitrary org or user. fulfillLogisticsItem() below is the only
    // writer and derives BOTH from the dispatcher-authenticated actor. No client sends
    // these fields on an update.
    if (data.category !== undefined) {
        if (!Object.values(LogisticsCategory).some((c) => c === data.category)) throw refused(LOGISTICS_EDIT_WORDS.kind);
        updates.category = data.category;
    }
    if (data.notes !== undefined) {
        if (data.notes !== null && typeof data.notes !== 'string') throw refused(LOGISTICS_EDIT_WORDS.notes);
        const notes = data.notes === null ? '' : stripHtml(data.notes, LOGISTICS_NOTES_MAX + 1);
        if (notes.length > LOGISTICS_NOTES_MAX) throw refused(LOGISTICS_EDIT_WORDS.notes);
        updates.notes = notes || null;
    }
    if (data.quantityNeeded !== undefined) {
        const needed = data.quantityNeeded;
        if (typeof needed !== 'number' || !Number.isSafeInteger(needed) || needed < 1 || needed > LOGISTICS_QUANTITY_MAX) throw refused(LOGISTICS_EDIT_WORDS.quantity);
        for (let attempt = 0; attempt < FULFIL_ATTEMPTS; attempt++) {
            const { data: item, error: readError } = await supabase.from('operation_logistics').select('quantity_fulfilled').eq('id', itemId).eq('operation_id', operationId).maybeSingle();
            handleSupabaseError({ error: readError, message: "The logistics line couldn't be read. Nothing was changed." });
            if (!item) throw recordGoneDenial(organizationId, { operationId, itemId: auditId(itemId) });
            const brought = Number.isSafeInteger(item.quantity_fulfilled) ? Math.max(item.quantity_fulfilled, 0) : 0;
            if (needed < brought) throw refused(LOGISTICS_EDIT_WORDS.belowBrought(brought));
            let write = supabase.from('operation_logistics').update({ ...updates, quantity_needed: needed, status: logisticsStatusOf(brought, needed) })
                .eq('id', itemId).eq('operation_id', operationId);
            write = item.quantity_fulfilled === null || item.quantity_fulfilled === undefined
                ? write.is('quantity_fulfilled', null)
                : write.eq('quantity_fulfilled', item.quantity_fulfilled);
            const { data: moved, error: writeError } = await write.select('id');
            handleSupabaseError({ error: writeError, message: 'Failed to update logistics item' });
            if (Array.isArray(moved) && moved.length > 0) return;
            // Nothing matched: more was brought in between (read again), or the line went (the read answers the 404).
        }
        throw new RenderableDenial(LOGISTICS_EDIT_WORDS.changed, {
            auditEvent: 'operations.logistics.edit_refused', outcome: 'refused', clientCode: 'OP_LOGISTICS_BUSY', httpStatus: 409,
            fields: { organizationId, operationId, itemId: auditId(itemId) },
        });
    }
    const { data: wrote, error } = Object.keys(updates).length > 0
        ? await supabase.from('operation_logistics').update(updates).eq('id', itemId).eq('operation_id', operationId).select('id')
        : await supabase.from('operation_logistics').select('id').eq('id', itemId).eq('operation_id', operationId).limit(1);
    handleSupabaseError({ error, message: 'Failed to update logistics item' });
    assertWroteRow(wrote, organizationId, { operationId, itemId: auditId(itemId) });
}

export async function deleteLogisticsItem(itemId: number, operationId?: string, organizationId?: string) {
    if (!operationId) throw new Error('deleteLogisticsItem: operationId is required');
    if (!organizationId) throw new Error('deleteLogisticsItem: organizationId is required');
    const { data: gone, error } = await supabase.from('operation_logistics').delete()
        .eq('id', itemId).eq('operation_id', operationId).select('id');
    handleSupabaseError({ error, message: 'Failed to delete logistics item' });
    assertWroteRow(gone, organizationId, { operationId, itemId: auditId(itemId) });
}

/** The words a fulfilment is refused in. */
export const LOGISTICS_FULFIL_WORDS = Object.freeze({
    quantity: 'Fulfil a whole number of at least 1.',
    tooMany: (left: number) => (left === 1 ? 'Only 1 more is needed on that line.' : `Only ${left} more are needed on that line.`),
    full: 'That line is already fulfilled.',
    changed: 'That line changed a moment ago. Try again.',
});

/**
 * operation:fulfill_logistics — `quantity` more of a line on this operation (any full reader, an accepted ally's member
 * included). The quantity is a whole number from 1 to what the line still needs, refused in words otherwise (never negative,
 * never past the need, never NaN). The count moves as a compare-and-set on the value read, so two fulfils at once both land
 * (the loser reads again) and neither is lost; a line that keeps changing is refused in words after FULFIL_ATTEMPTS reads.
 */
export async function fulfillLogisticsItem(itemId: number, quantity: unknown, userId: number, orgId?: string, operationId?: string) {
    // Scope every access by operation_id: knowing an itemId must not let a caller
    // read or fulfill a logistics item on another org's operation (mirrors delete).
    if (!operationId) throw new Error('fulfillLogisticsItem: operationId is required');
    if (!orgId) throw new Error('fulfillLogisticsItem: organizationId is required');
    const qtyRefused = (words: string): RenderableDenial => refusedDenial(words, {
        auditEvent: 'operations.logistics.fulfil_refused', httpStatus: 400, clientCode: 'OP_FULFIL_QUANTITY', fields: { organizationId: orgId, operationId, itemId: auditId(itemId) },
    });
    if (typeof quantity !== 'number' || !Number.isSafeInteger(quantity) || quantity < 1) throw qtyRefused(LOGISTICS_FULFIL_WORDS.quantity);
    for (let attempt = 0; attempt < FULFIL_ATTEMPTS; attempt++) {
        // A line not on this operation (missing, another operation's, another org's) is the one 404; a read that failed is a fault.
        const { data: item, error: readError } = await supabase.from('operation_logistics').select('quantity_fulfilled, quantity_needed').eq('id', itemId).eq('operation_id', operationId).maybeSingle();
        handleSupabaseError({ error: readError, message: "The logistics line couldn't be read. Nothing was changed." });
        if (!item) throw recordGoneDenial(orgId, { operationId, itemId: auditId(itemId) });
        const had = Number.isSafeInteger(item.quantity_fulfilled) ? Math.max(item.quantity_fulfilled, 0) : 0;
        const needed = Number.isSafeInteger(item.quantity_needed) ? item.quantity_needed : 0;
        const left = needed - had;
        if (left < 1) throw qtyRefused(LOGISTICS_FULFIL_WORDS.full);
        if (quantity > left) throw qtyRefused(LOGISTICS_FULFIL_WORDS.tooMany(left));
        const newFulfilled = had + quantity;
        const newStatus = logisticsStatusOf(newFulfilled, needed);
        let write = supabase.from('operation_logistics').update({
            quantity_fulfilled: newFulfilled,
            fulfilled_by_user_id: userId,
            fulfilled_by_org_id: orgId,
            status: newStatus,
        }).eq('id', itemId).eq('operation_id', operationId).eq('quantity_needed', item.quantity_needed);
        // The compare-and-set: the need as it was read (an edit may lower it meanwhile) and the count as it was read.
        write = item.quantity_fulfilled === null || item.quantity_fulfilled === undefined
            ? write.is('quantity_fulfilled', null)
            : write.eq('quantity_fulfilled', item.quantity_fulfilled);
        const { data: wrote, error } = await write.select('id');
        handleSupabaseError({ error, message: 'Failed to fulfill logistics item' });
        if (Array.isArray(wrote) && wrote.length > 0) return;
        // Nothing matched: another fulfil moved the count or an edit the need (read again), or the line went (the read answers the 404).
    }
    throw new RenderableDenial(LOGISTICS_FULFIL_WORDS.changed, {
        auditEvent: 'operations.logistics.fulfil_refused', outcome: 'refused', clientCode: 'OP_FULFIL_CHANGED', httpStatus: 409,
        fields: { organizationId: orgId, operationId, itemId: auditId(itemId) },
    });
}

// =============================================================================
// AAR CRUD
// =============================================================================

const AAR_AI_COOLDOWN_MS = 3 * 60 * 60 * 1000;
/** The most contributions the AI draft reads. */
export const AAR_DRAFT_ENTRY_CAP = 500;

export async function generateAARDraftForOperation(operationId: string, organizationId: string) {
    const { generateAARSummary } = await import('../ai.js');

    const { data: op, error } = await supabase
        .from('operations')
        .select('id, name, type, status, description, scheduled_start, scheduled_end, aar_ai_generated_at, location_text, is_joint, location:locations!operations_location_id_fkey(name)')
        .eq('id', operationId)
        .eq('organization_id', organizationId)
        .single();
    handleSupabaseError({ error, message: 'Failed to load operation for AAR draft' });
    if (!op) throw new Error('Operation not found');

    if (op.aar_ai_generated_at) {
        const last = new Date(op.aar_ai_generated_at).getTime();
        const elapsed = Date.now() - last;
        if (elapsed < AAR_AI_COOLDOWN_MS) {
            const retryAt = new Date(last + AAR_AI_COOLDOWN_MS).toISOString();
            const err = new Error('AAR_COOLDOWN_ACTIVE') as Error & { code?: string; retryAt?: string; cooldownMs?: number };
            err.code = 'AAR_COOLDOWN_ACTIVE';
            err.retryAt = retryAt;
            err.cooldownMs = AAR_AI_COOLDOWN_MS - elapsed;
            throw err;
        }
    }

    const [{ count: participantCount }, { data: entries }, { data: allies, error: alliesError }] = await Promise.all([
        supabase.from('operation_participants').select('user_id', { count: 'exact', head: true }).eq('operation_id', operationId),
        // Capped: the newest AAR_DRAFT_ENTRY_CAP, put back in order below.
        supabase.from('operation_aar_entries')
            .select('category, content, created_at, author:users!operation_aar_entries_author_id_fkey(name, organization_id)')
            .eq('operation_id', operationId)
            .order('created_at', { ascending: false })
            .limit(AAR_DRAFT_ENTRY_CAP),
        // Another org on the operation (invited or accepted; is_joint is only the create's flag): no name in the prompt.
        supabase.from('operation_allied_orgs').select('organization_id').eq('operation_id', operationId)
            .order('organization_id', { ascending: true }).limit(1),
    ]);
    handleSupabaseError({ error: alliesError, message: 'Failed to load operation for AAR draft' });
    const joint = op.is_joint === true || (allies ?? []).length > 0;
    const ordered = [...((entries || []) as Array<{ created_at: string }>)].reverse();

    const draft = await generateAARSummary({
        name: op.name,
        type: op.type,
        status: op.status,
        description: op.description,
        scheduledStart: op.scheduled_start,
        scheduledEnd: op.scheduled_end,
        // The platform-location text first (what the op shows); the legacy location's name after.
        location: (op.location_text as string | null) || (op.location as { name?: string } | null)?.name,
        participantCount: participantCount || 0,
        facts: await debriefParagraphFor(organizationId, operationId),
        // A name never crosses between orgs, and the draft is the host's to save as the summary an ally's mirror reads.
        // So the prompt names an author only on the host's own operation, and only one of its own members; on a joint
        // operation, or for anyone of another org, the line goes in without a name.
        entries: (ordered as unknown as Array<{ category: string; content: string; author?: { name?: string; organization_id?: string | null } | null }>).map((e) => ({
            category: e.category,
            content: e.content,
            authorName: !joint && e.author?.organization_id === organizationId ? e.author?.name : undefined,
        })),
    }, organizationId);

    const generatedAt = new Date().toISOString();
    const { error: stampError } = await supabase
        .from('operations')
        .update({ aar_ai_generated_at: generatedAt })
        .eq('id', operationId)
        .eq('organization_id', organizationId);
    handleSupabaseError({ error: stampError, message: 'Failed to record AAR generation timestamp' });

    return { ...draft, aarAiGeneratedAt: generatedAt };
}

// Returns just the owner_id for an operation — used for per-record permission
// checks on actions that don't have a role-level capability (e.g. AAR reopen),
// and by the dispatcher's op-owner bypass in api/services.ts, which previously
// ran a FULL getFullOperationDetails() hydration on every unprivileged
// operation:* call with a caller-supplied id just to read this one column.
//
// maybeSingle + a null return (not a throw) for a missing/foreign row: the
// dispatcher compares the result to the caller's id, so null fails the bypass
// closed, whereas .single()'s PGRST116 would surface as a 500 on a probe.
export async function getOperationOwnerId(operationId: string, organizationId: string): Promise<number | null> {
    if (!organizationId) throw new Error('getOperationOwnerId: organizationId is required');
    if (typeof operationId !== 'string' || !operationId) return null;
    const { data, error } = await supabase
        .from('operations')
        .select('owner_id')
        .eq('id', operationId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to fetch operation owner' });
    return data?.owner_id ?? null;
}