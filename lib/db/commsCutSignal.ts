// =============================================================================
// The door every writer that can take a net away reaches the cut through.
// =============================================================================
// Removing someone removes their ears, the moment the change lands. A writer in lib/db/* calls one of these after its
// org-scoped write MATCHED; each is synchronous for the caller and does its work behind it:
//   - signalCutOff(org, ids, reason)      these members may have lost a net: lib/commsCut.ts cutOffMembers, four at a time;
//   - signalRoomCheck(org, room, reason)  whoever is on this room may have lost it: checkRoom;
//   - signalOrgCheck(org, reason)         anyone in this org may have lost a net: checkOrgNets;
//   - signalSessionEnded(org, ids)        these members' sessions ended: their voice ends whatever their right, endSessionsVoice.
// NEVER awaited by the writer, never throws, never fails the change (the change saved; the renewal and the minute pass catch
// whatever a signal missed). lib/commsCut.ts is loaded at the call, as lib/db/bans.ts loads its neighbours: it sits on
// lib/radio.ts, which already imports lib/db/users.ts, so a static import here would close that loop. Every signal carries
// ids and one reason word, and nothing else. tests/setup.ts replaces this file in every suite with a capture
// (tests/helpers/commsCutCapture.ts).
//
// The live relay is this door's second consumer: each signal also re-judges the streams it can touch
// (lib/live/recheck.ts onCutOff, onOrgCheck, onRoomCheck), loaded the same way (at the call, never awaited, never
// throws), so every writer above reaches the streams with no writer list of its own.
// =============================================================================
import { log as baseLog } from '../log.js';

const log = baseLog.child({ module: 'db.commsCutSignal' });

/** Why a member may have lost a net: one word for the audit line, never a reason shown to anyone. */
export type CommsCutReason =
    | 'unit_move' | 'role_change' | 'role_permissions' | 'office_grant' | 'departure' | 'removed' | 'banned' | 'org_suspended'
    | 'clearance' | 'op_access' | 'ally_removed' | 'module_off' | 'responder_removed' | 'unit_radio_off' | 'unit_deleted'
    | 'net_deleted' | 'renewal' | 'minute_pass' | 'session_ended' | 'join';

const isMemberId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const MEMBER_ID_TEXT = /^[1-9]\d{0,15}$/;

/**
 * A member id as the writer's org-scoped write matched it. A door that hands a raw client id on ("111") still matched
 * member 111 in Postgres, so that member is cut too; anything else names nobody. Never throws, whatever it is handed.
 */
function memberIdOf(v: unknown): number | null {
    if (isMemberId(v)) return v;
    if (typeof v === 'string' && MEMBER_ID_TEXT.test(v)) {
        const n = Number(v);
        return isMemberId(n) ? n : null;
    }
    return null;
}

/** Load the cut and run this behind the caller. Never throws, and the promise is never left to reject. */
function behind(what: string, organizationId: string, work: (cut: typeof import('../commsCut.js')) => Promise<unknown>): void {
    try {
        void import('../commsCut.js')
            .then(work)
            .catch((err: unknown) => {
                log.warn('comms cut: a signal could not run', { what, organizationId, kind: err instanceof Error ? err.name : typeof err });
            });
    } catch (err) {
        log.warn('comms cut: a signal could not start', { what, organizationId, kind: err instanceof Error ? err.name : typeof err });
    }
}

/** Load the live relay's re-judging and run this behind the caller, as behind() does for the cut. Never throws. */
function liveBehind(what: string, organizationId: string, work: (recheck: typeof import('../live/recheck.js')) => Promise<unknown>): void {
    try {
        void import('../live/recheck.js')
            .then(work)
            .catch((err: unknown) => {
                log.warn('live re-judging: a signal could not run', { what, organizationId, kind: err instanceof Error ? err.name : typeof err });
            });
    } catch (err) {
        log.warn('live re-judging: a signal could not start', { what, organizationId, kind: err instanceof Error ? err.name : typeof err });
    }
}

/** The reasons that say that a member may read less, or that they are gone. */
const RIGHTS_MOVED: ReadonlySet<CommsCutReason> = new Set<CommsCutReason>(['role_change', 'role_permissions', 'office_grant', 'clearance', 'departure', 'removed', 'banned']);

/** What allies on myrsi.org hold of these members (null: of any member) is made right behind the caller. Never throws. */
function alliesBehind(organizationId: string, members: readonly number[] | null, reason: CommsCutReason): void {
    if (!RIGHTS_MOVED.has(reason)) return;
    const failed = (err: unknown): void => log.warn('allies on myrsi.org: a signal could not run', { organizationId, kind: err instanceof Error ? err.name : typeof err });
    try {
        void import('../myrsiAlly/memberGone.js').then((m) => m.myrsiRightsChanged(members)).catch(failed);
    } catch (err) {
        failed(err);
    }
}

/** These members may have lost a net. One id or many, duplicates and non-ids dropped. Never throws. */
export function signalCutOff(organizationId: string | null | undefined, ids: number | readonly number[], reason: CommsCutReason): void {
    if (!organizationId) return;
    const list: readonly unknown[] = Array.isArray(ids) ? ids : [ids];
    const members = [...new Set(list.map(memberIdOf).filter((id): id is number => id !== null))];
    if (members.length === 0) return;
    behind('cut off', organizationId, (cut) => cut.cutOffMembers(organizationId, members, reason));
    liveBehind('cut off', organizationId, (recheck) => recheck.onCutOff(organizationId, members));
    alliesBehind(organizationId, members, reason);
}

/**
 * These members' sessions ended (a sign-out, a manager's revoke: lib/db/users.ts revokeUserSessions): every voice seat they hold
 * ends and LiveKit takes them out of every room, whatever their right to the net. The writer closes their live streams itself,
 * so the relay's re-judging is not asked. Never throws.
 */
export function signalSessionEnded(organizationId: string | null | undefined, ids: number | readonly number[]): void {
    if (!organizationId) return;
    const list: readonly unknown[] = Array.isArray(ids) ? ids : [ids];
    const members = [...new Set(list.map(memberIdOf).filter((id): id is number => id !== null))];
    if (members.length === 0) return;
    behind('session ended', organizationId, (cut) => cut.endSessionsVoice(organizationId, members));
}

/** The sign-out's time as ms: the force sign-out's watermark (ISO text), or now when there is none or it does not read. */
function endedAtMsOf(endedAt: string | undefined): number {
    const ms = typeof endedAt === 'string' ? Date.parse(endedAt) : Number.NaN;
    return Number.isFinite(ms) ? ms : Date.now();
}

/**
 * Every session on the platform ended or held at once (the operator's platform:force_logout_all, with its watermark; the maintenance
 * close, now): every voice join on the platform ends behind the caller (lib/commsCut.ts endEveryVoice): every org with a LiveKit has
 * everyone MyRSI can name taken out of its rooms, leased or not, and every org holding a lease row has each holder's voice ended as
 * one sign-out's is. A join LiveKit times after `endedAt` (a member who signed in again) stays. Never throws.
 */
export function signalEverySessionEnded(endedAt?: string): void {
    try {
        const at = endedAtMsOf(endedAt);
        void endEverySessionVoice(at).catch((err: unknown) => {
            log.warn('comms cut: the platform sign-out could not end every voice seat', { kind: err instanceof Error ? err.name : typeof err });
        });
    } catch (err) {
        log.warn('comms cut: the platform sign-out could not start', { kind: err instanceof Error ? err.name : typeof err });
    }
}

/** signalEverySessionEnded's walk, awaited: what it reached (endEveryVoice, which never throws). */
export async function endEverySessionVoice(endedAtMs: number = Date.now()): Promise<import('../commsCut.js').PlatformVoiceEnd> {
    return (await import('../commsCut.js')).endEveryVoice(endedAtMs);
}

/** Whoever is on this room may have lost it. Never throws. */
export function signalRoomCheck(organizationId: string | null | undefined, room: string, reason: CommsCutReason): void {
    if (!organizationId || !room) return;
    behind('room check', organizationId, (cut) => cut.checkRoom(organizationId, room, reason));
    liveBehind('room check', organizationId, (recheck) => recheck.onRoomCheck(organizationId, room));
}

/** Anyone in this org may have lost a net. Never throws. */
export function signalOrgCheck(organizationId: string | null | undefined, reason: CommsCutReason): void {
    if (!organizationId) return;
    behind('org check', organizationId, (cut) => cut.checkOrgNets(organizationId, reason, { judge: 'all' }));
    liveBehind('org check', organizationId, (recheck) => recheck.onOrgCheck(organizationId));
    alliesBehind(organizationId, null, reason);
}
