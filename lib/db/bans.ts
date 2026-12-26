
import { supabase, handleSupabaseError } from './common.js';
import { signalCutOff } from './commsCutSignal.js';
import { toOrgBan, toBanAppeal } from './mappers.js';
import { requireIntId } from '../pgrest.js';
import { stripHtml, stripHtmlSingleLine } from '../textSanitize.js';
import { SecurityDenial } from '../errors.js';
import { log } from '../log.js';
import { usersHoldingPermission, HolderLookupUnavailable } from './permissionHolders.js';
import type { OrgBan, BanAppeal, BanNotice } from '../../types.js';

// ---------------------------------------------------------------------------
// Org-level bans — lockout, not removal.
// ---------------------------------------------------------------------------
// THE ENFORCEMENT CONTRACT, in one place:
//
//   findActiveBan() is called on EVERY authenticated request and on the login
//   path. It FAILS CLOSED: a query error THROWS rather than returning null,
//   because returning "not banned" on a DB blip is the one failure mode that
//   silently un-bans everybody. Callers turn that throw into a retryable 503,
//   NOT into a ban screen — a user must never be told they are banned because a
//   read failed. This is a deliberate departure from the platform ban
//   (lib/db/system.ts isDiscordIdBanned, which returns false on error): that one
//   guards sign-in only, this one guards every request in the tenant.
//
//   Expiry is evaluated HERE, against the SERVER clock, on every check. The
//   countdown the banned screen renders is cosmetic; no client assertion that
//   its ban has expired is ever trusted. It is applied in JS rather than in the
//   predicate so the query stays a plain index probe on the partial unique
//   indexes (WHERE lifted_at IS NULL) — at most one active row per identity
//   comes back, so there is nothing to scan.
//
//   The read is deliberately UNCACHED. It is a single row on a partial index
//   ((organization_id, user_id) WHERE lifted_at IS NULL), and caching it would
//   trade that for a window in which a lifted ban still locks someone out and,
//   worse on a multi-instance deploy, one in which a fresh ban has not landed
//   yet. Revisit only with a profile in hand.
//
// Every select lists explicit columns. discord_id is read ONLY by the
// login-path lookup that must match on it; no list or detail read selects it.

/** Columns the staff-facing console renders. Never includes discord_id. */
const BAN_COLS = 'id, user_id, reason, expires_at, banned_at, banned_by, lifted_at, lifted_by, lift_reason';
const APPEAL_COLS = 'id, ban_id, statement, status, reviewed_by, reviewed_at, review_note, created_at';

/** The minimum the enforcement path needs to deny a request and explain it. */
const BAN_ENFORCE_COLS = 'id, reason, expires_at, banned_at';

const MAX_REASON_LEN = 1000;
const MAX_STATEMENT_LEN = 4000;
const MAX_LIST = 200;

/** Not lifted, and either permanent or not yet expired — against the SERVER clock. */
const isActive = (row: { expires_at: string | null }, now = Date.now()): boolean =>
    row.expires_at == null || new Date(row.expires_at).getTime() > now;

// The reason is operator-authored free text rendered back to the banned user on a
// blocking screen, so it is stripped at WRITE time — that screen must not be a
// markup-injection surface. Same sanitise-on-write posture as other
// operator-authored copy in the codebase.
function sanitizeText(raw: unknown, field: string, max: number, multiline = false): string {
    // +1 so an over-long value trips the length check below instead of being
    // silently truncated into something the author did not write.
    const s = (multiline ? stripHtml(raw, max + 1) : stripHtmlSingleLine(raw, max + 1)).trim();
    if (!s) throw new Error(`${field} is required.`);
    if (s.length > max) throw new Error(`${field} must be ${max} characters or fewer.`);
    return s;
}

function optionalText(raw: unknown, field: string, max: number): string | null {
    if (raw == null || raw === '') return null;
    const s = stripHtmlSingleLine(raw, max + 1).trim();
    if (!s) return null;
    if (s.length > max) throw new Error(`${field} must be ${max} characters or fewer.`);
    return s;
}

/** NULL = permanent. Anything else must be a real, future instant. */
function normalizeExpiry(raw: unknown): string | null {
    if (raw == null || raw === '') return null;
    const at = new Date(typeof raw === 'number' ? raw : String(raw));
    if (Number.isNaN(at.getTime())) throw new Error('Ban expiry is not a valid date.');
    if (at.getTime() <= Date.now()) throw new Error('A temporary ban must expire in the future.');
    // Canonical toISOString on the way in: the codebase compares timestamps as
    // ISO strings in places, and a raw Postgres rendering ('+00', microseconds)
    // does not order lexicographically against one.
    return at.toISOString();
}

export interface ActiveBanRow {
    id: number;
    reason: string;
    expiresAt: string | null;
    bannedAt: string;
}

/**
 * The enforcement read. Returns the caller's ACTIVE ban in this org, or null.
 *
 * THROWS on a query fault — see the fail-closed contract at the top of this file.
 * Pass whichever identities you hold: the dispatcher has userId, the login path
 * has discordId (before any user row is resolved), and a re-login has both.
 */
export async function findActiveBan(
    organizationId: string,
    subject: { userId?: number | null; discordId?: string | null },
): Promise<ActiveBanRow | null> {
    if (!organizationId) throw new Error('findActiveBan: organizationId is required');
    const userId = typeof subject.userId === 'number' && Number.isSafeInteger(subject.userId) && subject.userId > 0
        ? subject.userId : null;
    const discordId = typeof subject.discordId === 'string' && /^\d{5,25}$/.test(subject.discordId)
        ? subject.discordId : null;
    // No usable identity is NOT an error — an anonymous/unlinked caller simply
    // has no ban to find. (A malformed discord id is treated the same as absent
    // rather than being interpolated into a filter.)
    if (userId === null && discordId === null) return null;

    const base = supabase.from('organization_bans')
        .select(BAN_ENFORCE_COLS)
        .eq('organization_id', organizationId)
        // Rides the partial unique indexes, which are defined WHERE lifted_at IS NULL.
        .is('lifted_at', null);
    // Either identity matching is a hit: a ban placed on the Discord id must
    // survive the user row being removed and recreated with a new numeric id.
    // Both ids are validated above, so neither can carry PostgREST filter syntax.
    const query = userId !== null && discordId !== null
        ? base.or(`user_id.eq.${userId},discord_id.eq.${discordId}`)
        : userId !== null
            ? base.eq('user_id', userId)
            : base.eq('discord_id', discordId as string);

    // At most one active row per identity (partial unique indexes), so two.
    const { data, error } = await query.order('banned_at', { ascending: false }).limit(2);

    // FAIL CLOSED. Do not degrade to "not banned".
    if (error) throw new BanCheckUnavailable();
    // Expiry is applied against the SERVER clock, here — never the client's, and
    // never on the strength of a client asserting that its ban has lapsed.
    const now = Date.now();
    const row = (data || []).find(r => isActive(r, now));
    if (!row) return null;
    return { id: row.id, reason: row.reason, expiresAt: row.expires_at ?? null, bannedAt: row.banned_at };
}

/** Members per read of findActiveBansFor: two identities each, at most one active row per identity, so 200 rows a read. */
const BANS_FOR_CHUNK = 100;

/**
 * findActiveBan for many members of one org at once (the live relay's re-judging, lib/live/recheck.ts): each member's
 * ACTIVE ban, matched exactly as findActiveBan matches it (the user id OR the Discord id, not lifted, unexpired on the
 * server clock, the newest first), in one read per BANS_FOR_CHUNK members. A member with no ban is absent from the answer.
 * The Discord id is read only to match here; it never leaves this function. THROWS BanCheckUnavailable on a fault.
 */
export async function findActiveBansFor(
    organizationId: string,
    subjects: ReadonlyArray<{ userId: number; discordId?: string | null }>,
): Promise<Map<number, ActiveBanRow>> {
    if (!organizationId) throw new Error('findActiveBansFor: organizationId is required');
    const valid = subjects
        .filter(s => Number.isSafeInteger(s.userId) && s.userId > 0)
        .map(s => ({ userId: s.userId, discordId: typeof s.discordId === 'string' && /^\d{5,25}$/.test(s.discordId) ? s.discordId : null }));
    const out = new Map<number, ActiveBanRow>();
    const now = Date.now();
    for (let i = 0; i < valid.length; i += BANS_FOR_CHUNK) {
        const chunk = valid.slice(i, i + BANS_FOR_CHUNK);
        const userIds = [...new Set(chunk.map(s => s.userId))];
        const discordIds = [...new Set(chunk.map(s => s.discordId).filter((d): d is string => d !== null))];
        // Both lists are validated above (integers; 5 to 25 digits), so neither can carry PostgREST filter syntax.
        const filter = discordIds.length > 0
            ? `user_id.in.(${userIds.join(',')}),discord_id.in.(${discordIds.join(',')})`
            : `user_id.in.(${userIds.join(',')})`;
        const { data, error } = await supabase.from('organization_bans')
            .select(`${BAN_ENFORCE_COLS}, user_id, discord_id`)
            .eq('organization_id', organizationId)
            .is('lifted_at', null)
            .or(filter)
            .order('banned_at', { ascending: false })
            .limit(chunk.length * 2);
        if (error) throw new BanCheckUnavailable();
        const rows = (data || []) as Array<{ id: number; reason: string; expires_at: string | null; banned_at: string; user_id: number | null; discord_id: string | null }>;
        for (const s of chunk) {
            if (out.has(s.userId)) continue;
            const row = rows.find(r => (r.user_id === s.userId || (s.discordId !== null && r.discord_id === s.discordId)) && isActive(r, now));
            if (row) out.set(s.userId, { id: row.id, reason: row.reason, expiresAt: row.expires_at ?? null, bannedAt: row.banned_at });
        }
    }
    return out;
}

/**
 * Thrown when the ban state could not be determined. Callers MUST turn this into
 * a retryable server error, never into a ban screen: telling an innocent user
 * they are banned because a read failed is its own kind of incident.
 */
export class BanCheckUnavailable extends Error {
    constructor() {
        super('Unable to verify account status. Please try again.');
        this.name = 'BanCheckUnavailable';
        Object.setPrototypeOf(this, BanCheckUnavailable.prototype);
    }
}

/** A ban named by its Discord id alone reaches the member it finds. Behind the ban: it never fails it, and it never throws. */
function signalBanCut(organizationId: string, userId: number | null, discordId: string | null): void {
    if (userId !== null) {
        signalCutOff(organizationId, userId, 'banned');
        return;
    }
    void (async () => {
        const { data, error } = await supabase.from('users')
            .select('id')
            .eq('organization_id', organizationId)
            .eq('discord_id', discordId as string)
            .order('id', { ascending: true })
            .limit(MAX_LIST);
        if (error) throw error;
        signalCutOff(organizationId, ((data ?? []) as Array<{ id: number }>).map((m) => m.id), 'banned');
    })().catch((err: unknown) => {
        log.warn('a ban by Discord id could not reach its member\'s nets; the renewal and the minute pass will', { organizationId, err });
    });
}

/**
 * Place a ban. Supersedes any existing un-lifted ban on the same subject rather
 * than colliding with the partial unique index — the superseded row is retained,
 * stamped, and stays in the history.
 *
 * Callers MUST have already established that the actor may ban, and that the
 * target is neither the org owner nor the actor themselves (api/actions/bans.ts).
 */
export async function createBan(
    organizationId: string,
    input: { userId?: number | null; discordId?: string | null; reason: unknown; expiresAt?: unknown },
    actorUserId: number,
): Promise<OrgBan> {
    if (!organizationId) throw new Error('createBan: organizationId is required');
    const userId = input.userId == null ? null : Number(requireIntId(input.userId, 'userId'));
    const discordId = typeof input.discordId === 'string' && /^\d{5,25}$/.test(input.discordId)
        ? input.discordId : null;
    if (userId === null && discordId === null) {
        throw new Error('A ban needs a member or a linked Discord account to act on.');
    }

    const reason = sanitizeText(input.reason, 'Ban reason', MAX_REASON_LEN);
    const expiresAt = normalizeExpiry(input.expiresAt);

    const row = {
        organization_id: organizationId,
        user_id: userId,
        discord_id: discordId,
        reason,
        expires_at: expiresAt,
        banned_by: actorUserId,
    };

    // INSERT FIRST, supersede only on the collision. The intuitive order — close
    // the old ban, then write the new one — means ANY insert failure (a
    // constraint, a transient fault, a validation change) leaves the subject with
    // no active ban at all: a ban write that silently UN-bans. PostgREST gives us
    // no transaction, so the ordering IS the safety argument. The worst case here
    // is the opposite and harmless: the insert fails and the existing ban stands.
    let { data, error } = await supabase.from('organization_bans').insert(row).select(BAN_COLS).single();
    if ((error as { code?: string } | null)?.code === '23505') {
        // The partial unique index rejected it because an active ban already
        // exists for this subject. Close that one out and retry once — the
        // supersede only ever touches the row this insert is replacing.
        await supersedeActiveBans(organizationId, { userId, discordId }, actorUserId);
        ({ data, error } = await supabase.from('organization_bans').insert(row).select(BAN_COLS).single());
    }
    handleSupabaseError({ error, message: 'Failed to place ban' });
    // Banned for any time is off every net, at once. Never awaited; never fails the ban.
    signalBanCut(organizationId, userId, discordId);
    // A banned member holds no watch (a lockout too: they cannot go on duty). Never throws. Loaded at the call, not
    // the top: this module sits under the notification spine (notificationAudience -> permissionHolders -> bans), and
    // the watches module sits on top of it, so a static import would close that loop.
    if (userId !== null) {
        const { releaseWatchesOnLeaving } = await import('./dutyWatches.js');
        await releaseWatchesOnLeaving(organizationId, userId);
    }
    // Banned for good is gone from the Academy (a temporary ban is a lockout: their work waits). Loaded at the call
    // for the same import loop; best-effort, logged, the ban stands regardless.
    if (userId !== null && expiresAt === null) {
        try {
            const { academyMemberGone } = await import('./academy/gone.js');
            await academyMemberGone(organizationId, userId);
        } catch (err) {
            log.error('closing Academy work failed after a permanent ban', { organizationId, userId, err });
        }
        // And their held pushes and digest address go (lib/db/notificationPrefs.ts), loaded at the call for the same loop.
        try {
            const { notificationSettingsMemberGone } = await import('./notificationPrefs.js');
            await notificationSettingsMemberGone(organizationId, userId);
        } catch (err) {
            log.error('forgetting notification settings failed after a permanent ban', { organizationId, userId, err });
        }
        // v16 Events EA: and their event answers (lib/db/eventsGone.ts), loaded at the call for the same loop.
        try {
            const { eventsMemberGone } = await import('./eventsGone.js');
            await eventsMemberGone(organizationId, userId);
        } catch (err) {
            log.error('removing event answers failed after a permanent ban', { organizationId, userId, err });
        }
        // And their access asks (lib/db/accessAsks.ts), loaded at the call for the same loop.
        try {
            const { accessAsksMemberGone } = await import('./accessAsks.js');
            await accessAsksMemberGone(organizationId, userId);
        } catch (err) {
            log.error('removing access asks failed after a permanent ban', { organizationId, userId, err });
        }
        // And from Alliances (their claims released, each claimed message owed again), for the same reason.
        try {
            const { allianceMemberGone } = await import('./alliances/gone.js');
            await allianceMemberGone(organizationId, userId);
        } catch (err) {
            log.error('closing Alliances work failed after a permanent ban', { organizationId, userId, err });
        }
        // And from the Marketplace (their listings closed, their open offers withdrawn), for the same reason.
        try {
            const { marketplaceMemberGone } = await import('./marketplace/gone.js');
            await marketplaceMemberGone(organizationId, userId);
        } catch (err) {
            log.error('closing Marketplace work failed after a permanent ban', { organizationId, userId, err });
        }
        // And from Fleet (the owners of hulls they hold told; their loans' owed work owed to fleet staff).
        try {
            const { fleetMemberGone } = await import('./fleetGone.js');
            await fleetMemberGone(organizationId, userId);
        } catch (err) {
            log.error('closing Fleet work failed after a permanent ban', { organizationId, userId, err });
        }
        // And from Logistics (their open unit kit asks close), for the same reason.
        try {
            const { logisticsMemberGone } = await import('./logisticsGone.js');
            await logisticsMemberGone(organizationId, userId);
        } catch (err) {
            log.error('closing Logistics work failed after a permanent ban', { organizationId, userId, err });
        }
        // A reporter banned for good has left; every owed row about a report of theirs resolves.
        try {
            const { supportMemberGone } = await import('./support/gone.js');
            await supportMemberGone(organizationId, userId);
        } catch (err) {
            log.error('resolving member report work failed after a permanent ban', { organizationId, userId, err });
        }
    }
    return toOrgBan(data as never);
}

/** Close out any active ban on this subject so the new one is the only live row. */
async function supersedeActiveBans(
    organizationId: string,
    subject: { userId: number | null; discordId: string | null },
    actorUserId: number,
): Promise<void> {
    const stamp = {
        lifted_at: new Date().toISOString(),
        lifted_by: actorUserId,
        lift_reason: 'Superseded by a new ban',
    };
    // Two narrow statements rather than one `.or()`: the partial unique indexes
    // are per-identity, and a combined filter would be harder to keep aligned
    // with them if a third identity is ever added.
    if (subject.userId !== null) {
        const { error } = await supabase.from('organization_bans').update(stamp)
            .eq('organization_id', organizationId).eq('user_id', subject.userId).is('lifted_at', null);
        handleSupabaseError({ error, message: 'Failed to supersede existing ban' });
    }
    if (subject.discordId !== null) {
        const { error } = await supabase.from('organization_bans').update(stamp)
            .eq('organization_id', organizationId).eq('discord_id', subject.discordId).is('lifted_at', null);
        handleSupabaseError({ error, message: 'Failed to supersede existing ban' });
    }
}

/** Lift a ban. The row is retained and stamped — the table is the audit trail. */
export async function liftBan(
    organizationId: string,
    banId: unknown,
    // NULL for a lift performed from the CUSTOMER PORTAL. The portal owner is a
    // platform identity with no row in this org's `users` table, and lifted_by is
    // an FK to that table — so there is genuinely no in-app actor to record. The
    // portal audits the act under its own uid instead; lift_reason carries the
    // provenance so the console does not read as "lifted by nobody".
    actorUserId: number | null,
    liftReason?: unknown,
): Promise<OrgBan> {
    if (!organizationId) throw new Error('liftBan: organizationId is required');
    const id = requireIntId(banId, 'banId');
    const { data, error } = await supabase.from('organization_bans')
        .update({
            lifted_at: new Date().toISOString(),
            lifted_by: actorUserId,
            lift_reason: optionalText(liftReason, 'Lift reason', MAX_REASON_LEN),
        })
        .eq('id', id)
        .eq('organization_id', organizationId)
        // Compare-and-swap: two admins lifting at once must not double-stamp,
        // and a foreign-org id must not be discoverable by a silent no-op.
        .is('lifted_at', null)
        .select(BAN_COLS)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to lift ban' });
    if (!data) {
        throw new SecurityDenial('That ban is not active in this organization.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, banId: id },
        });
    }
    return toOrgBan(data as never);
}

/**
 * Staff-facing list for the ban console. Capped and ordered. The bans only. An appeal is a case, read through
 * caseAccess by the core `ban_appeals` / `ban_appeal?id=` reads, so the member who placed the ban (recused) never
 * reads it here.
 */
export async function listBans(
    organizationId: string,
    opts: { includeLifted?: boolean; limit?: number } = {},
): Promise<OrgBan[]> {
    if (!organizationId) throw new Error('listBans: organizationId is required');
    let query = supabase.from('organization_bans')
        .select(BAN_COLS)
        .eq('organization_id', organizationId);
    if (!opts.includeLifted) query = query.is('lifted_at', null);
    const limit = Math.min(Math.max(Number(opts.limit) || 100, 1), MAX_LIST);
    const { data, error } = await query.order('banned_at', { ascending: false }).limit(limit);
    handleSupabaseError({ error, message: 'Failed to load bans' });
    return ((data || []) as unknown[]).map(r => toOrgBan(r as never));
}

/** Load a ban by id, org-scoped. Used by the appeal paths. */
export async function getBanInOrg(organizationId: string, banId: number): Promise<{ id: number; user_id: number | null } | null> {
    if (!organizationId) throw new Error('getBanInOrg: organizationId is required');
    const { data, error } = await supabase.from('organization_bans')
        .select('id, user_id')
        .eq('id', banId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to load ban' });
    return (data as { id: number; user_id: number | null } | null) ?? null;
}

/** The shown decline reason's bound (028's outcome_shown CHECK) and its words when none was written. */
export const DECLINE_REASON_MAX = 280;
export const NO_DECLINE_REASON = 'No reason recorded';

const isPosId = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;

/** Who placed the ban, as the roster names them (the display name first); null when nobody is recorded or found. Strict.
 *  The wall's "Decided by" (getBanNotice) and the terminal login refusal's (api/actions/auth.ts) read it. */
export async function bannedByName(organizationId: string, banId: number): Promise<string | null> {
    const { data: ban, error } = await supabase.from('organization_bans')
        .select('banned_by')
        .eq('organization_id', organizationId)
        .eq('id', banId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to load the ban' });
    const by = (ban as { banned_by?: number | null } | null)?.banned_by;
    if (!isPosId(by)) return null;
    const { data: who, error: whoError } = await supabase.from('users')
        .select('name, display_name')
        .eq('organization_id', organizationId)
        .eq('id', by)
        .maybeSingle();
    handleSupabaseError({ error: whoError, message: 'Failed to load the ban' });
    const row = who as { name?: string | null; display_name?: string | null } | null;
    return (row?.display_name || row?.name || '').trim() || null;
}

/**
 * What the banned user is shown about THEIR OWN ban. Self-scoped by construction: the caller passes the authed user's
 * own id, never a target. Facts only, each from the server's rows: the reason, who decided and when, how long; the
 * appeal's state, when it was filed and decided, and for a declined appeal the reason the appellant reads (its case's
 * shown line, else the appeal's note, else "No reason recorded"). Strict: a failed read throws, never a wall with a
 * fact missing.
 */
export async function getBanNotice(organizationId: string, userId: number, discordId?: string | null): Promise<BanNotice | null> {
    const active = await findActiveBan(organizationId, { userId, discordId });
    if (!active) return null;
    const [decidedBy, appealRead] = await Promise.all([
        bannedByName(organizationId, active.id),
        supabase.from('organization_ban_appeals')
            .select('status, created_at, reviewed_at, review_note, case_id')
            .eq('organization_id', organizationId)
            .eq('ban_id', active.id)
            .maybeSingle(),
    ]);
    handleSupabaseError({ error: appealRead.error, message: 'Failed to load appeal status' });
    const appeal = appealRead.data as {
        status?: string; created_at?: string | null; reviewed_at?: string | null; review_note?: string | null; case_id?: string | null;
    } | null;
    type DecidedCase = { outcome: string | null; outcome_shown: string | null; decided_at: string | null };
    let decided: DecidedCase | null = null;
    if (appeal && typeof appeal.case_id === 'string' && appeal.case_id) {
        const { data: c, error: caseError } = await supabase.from('hr_applications')
            .select('outcome, outcome_shown, decided_at')
            .eq('organization_id', organizationId)
            .eq('id', appeal.case_id)
            .maybeSingle();
        handleSupabaseError({ error: caseError, message: 'Failed to load appeal status' });
        decided = (c as DecidedCase | null) ?? null;
    }
    const status = appeal?.status as BanNotice['appealStatus'] | undefined;
    const declined = status === 'rejected' || decided?.outcome === 'appeal_declined';
    const shown = (decided?.outcome_shown ?? '').trim() || (appeal?.review_note ?? '').trim();
    return {
        banId: active.id,
        reason: active.reason,
        expiresAt: active.expiresAt,
        bannedAt: active.bannedAt,
        decidedBy,
        appealStatus: status ?? null,
        canAppeal: !status,
        appealedAt: appeal?.created_at ?? null,
        appealDecidedAt: declined || status === 'accepted' ? (decided?.decided_at ?? appeal?.reviewed_at ?? null) : null,
        declineReason: declined ? (Array.from(shown).slice(0, DECLINE_REASON_MAX).join('') || NO_DECLINE_REASON) : null,
    };
}

/** The appeal statement as stored: markup stripped, trimmed, 1 to 4,000 characters (refused in words otherwise). */
export function appealStatementOf(raw: unknown): string {
    return sanitizeText(raw, 'Appeal statement', MAX_STATEMENT_LEN, true);
}

/**
 * The one write a banned user may perform, linked to the ban_appeal case lib/db/banAppealCases.ts submitBanAppeal has
 * just opened. One appeal per ban: the unique index on (ban_id) is the real guarantee; the 23505 branch below turns the
 * race into a clean message rather than a 500. The decision is the case's (ban:decide_appeal).
 */
export async function createBanAppeal(organizationId: string, banId: number, statement: unknown, caseId: string): Promise<BanAppeal> {
    if (!organizationId) throw new Error('createBanAppeal: organizationId is required');
    const text = appealStatementOf(statement);
    const { data, error } = await supabase.from('organization_ban_appeals').insert({
        organization_id: organizationId,
        ban_id: banId,
        statement: text,
        status: 'pending',
        case_id: caseId,
    }).select(APPEAL_COLS).single();
    if ((error as { code?: string } | null)?.code === '23505') {
        throw new Error('You have already appealed this ban.');
    }
    handleSupabaseError({ error, message: 'Failed to submit appeal' });
    return toBanAppeal(data as never);
}

/**
 * Resolve a ban target inside the caller's org.
 *
 * The Discord id is read from the users row HERE and never taken from the
 * request: it is the durable anchor the whole feature rests on, so letting a
 * caller supply it would let them ban an arbitrary identity — or, worse, anchor
 * a ban on someone else's account while naming an innocent target.
 */
export async function loadBanTarget(
    organizationId: string,
    targetUserId: unknown,
): Promise<{ id: number; discordId: string | null; authUserId: string | null }> {
    if (!organizationId) throw new Error('loadBanTarget: organizationId is required');
    const id = requireIntId(targetUserId, 'targetUserId');
    const { data, error } = await supabase.from('users')
        .select('id, discord_id, auth_user_id')
        .eq('id', id)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to load member' });
    if (!data) {
        throw new SecurityDenial('That member is not in this organization.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, targetUserId: id },
        });
    }
    const row = data as { id: number; discord_id: string | null; auth_user_id: string | null };
    return { id: row.id, discordId: row.discord_id ?? null, authUserId: row.auth_user_id ?? null };
}

// NOTE — there is deliberately no getOrgOwnerAuthId here any more.
//
// A ban target cannot be matched against the org owner. organizations.owner_id is
// a PORTAL identity (platform_users / a Supabase auth uid), and the only column
// that could link a tenant member row to it, users.auth_user_id, is never written
// by any code path in this repo — createUser does not set it, org:claim does not
// set it, and nothing else inserts into users. Any comparison between the two is
// therefore guaranteed false, which made an "the owner cannot be banned" guard
// look present while doing nothing at all.
//
// ban:place enforces recoverability instead (see api/actions/bans.ts): a ban may
// not leave the org without an un-banned holder of admin:user:ban. That is the
// property the owner check was reaching for, and unlike owner identity it is
// something this schema can actually express.

/**
 * In-org user ids who hold the ban permission — the people an appeal is routed to,
 * AND the set ban:place's two guards run against (peers do not ban peers; a ban may
 * not leave nobody able to lift one). So it must be exactly who the gate lets ban.
 *
 * lib/db/permissionHolders.ts usersHoldingPermission — org roles first, live
 * members, ordered by id — with `excludeClients: false`, because the dispatcher's
 * gate does not refuse a Client whose role holds admin:user:ban, so neither may the
 * peer rule. Banned holders are NOT removed here; the recoverability guard does that
 * itself with filterActivelyBanned.
 *
 * FAILS CLOSED for the guards: a failed read throws HolderLookupUnavailable, and a
 * SATURATED answer (a cap hit, so a holder may be missing) throws too — a peer
 * missing from a short list would be bannable. notifyBanReviewers' caller already
 * treats a throw as "no notification".
 *
 * ROLE holders only (`source: 'role'`). The last-lifter rule must never count someone
 * who can lift a ban only through an office seat, which ends with a term;
 * admin:user:ban is never office-grantable today, and this keeps the guard on roles
 * whatever the list becomes.
 */
export async function getBanReviewerIds(organizationId: string, permission = 'admin:user:ban'): Promise<number[]> {
    if (!organizationId) throw new Error('getBanReviewerIds: organizationId is required');
    const { ids, saturated } = await usersHoldingPermission(organizationId, permission, { excludeClients: false, source: 'role' });
    if (saturated) throw new HolderLookupUnavailable('saturated');
    return ids;
}

/**
 * Which of these users currently hold an ACTIVE ban in this org.
 *
 * Used by the recoverability guard in ban:place — a ban must never leave the org
 * with nobody able to lift one. Fails closed like findActiveBan: if we cannot
 * determine who is banned, we must not conclude that somebody is available.
 */
export async function filterActivelyBanned(organizationId: string, userIds: number[]): Promise<Set<number>> {
    if (!organizationId) throw new Error('filterActivelyBanned: organizationId is required');
    const ids = [...new Set(userIds.filter(id => Number.isSafeInteger(id) && id > 0))];
    if (ids.length === 0) return new Set();
    const now = Date.now();
    const out = new Set<number>();
    // Chunked by MAX_LIST: a member has at most one un-lifted ban, so a chunk of MAX_LIST ids can
    // never return more than MAX_LIST rows — one read of the whole list could be cut short by the
    // limit and report a banned member as not banned (the ban guards would then fail OPEN).
    for (let i = 0; i < ids.length; i += MAX_LIST) {
        const { data, error } = await supabase.from('organization_bans')
            .select('user_id, expires_at')
            .eq('organization_id', organizationId)
            .in('user_id', ids.slice(i, i + MAX_LIST))
            .is('lifted_at', null)
            .limit(MAX_LIST);
        if (error) throw new BanCheckUnavailable();
        for (const r of (data || []) as Array<{ user_id: number | null; expires_at: string | null }>) {
            if (r.user_id != null && isActive(r, now)) out.add(r.user_id);
        }
    }
    return out;
}

/**
 * Drop a banned member's web-push subscriptions.
 *
 * Push is the one channel the ban gate cannot reach: it is a server-initiated
 * send to a device endpoint, not a request we get to refuse. So a banned member
 * would keep receiving operation alerts, request updates and notification pings —
 * org operational content — on their phone, indefinitely.
 *
 * The table is keyed on user_id alone with no organization_id, so this removes
 * every subscription that user holds. That is correct for the ban case: a user
 * row belongs to exactly one org in this schema (users.organization_id), so their
 * subscriptions are that org's by construction. They re-subscribe on their next
 * visit if the ban is lifted.
 */
export async function dropPushSubscriptions(userId: number): Promise<void> {
    const { error } = await supabase.from('push_subscriptions')
        .delete()
        .eq('user_id', requireIntId(userId, 'userId'));
    handleSupabaseError({ error, message: 'Failed to clear push subscriptions' });
}
