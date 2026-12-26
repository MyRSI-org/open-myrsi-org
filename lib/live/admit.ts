// Admission, extracted ONCE: who a session is and whether that member may act in this org, for every front door. The
// dispatcher's handler (api/services.ts) runs identifySession then, inside dispatchAsMember, admitResolvedMember; the
// Discord bot reaches admitResolvedMember through dispatchAsMember; the org upload (api/tenantAuth.ts) runs both; the
// live door (api/live.ts) runs admitMember, which is the two in a row plus the staff verdict. One implementation, so the
// doors cannot drift: a new gate added here reaches every door, and tests/liveAdmissionParity.test.ts drives the same
// fixtures through the dispatcher and the live door.
//
// Each refusal is answered as the dispatcher has always answered it (the status, the body, the one securityAudit
// record), so a door forwards { status, body } verbatim.

import * as db from '../db.js';
import { verifyToken, tokenIssuedAt, tokenMemberBinding, evaluateSessionRevocation, type AuthToken } from '../auth.js';
import { noteMemberRead, noteMemberUnread } from '../endedSessions.js';
import type { RequestContext } from '../context.js';
import { securityAudit } from '../audit.js';
import { joinsStaffChannel } from '../liveWire.js';
import { canReadRequestBoard, readsAsResponder } from '../db/requestScope.js';
import { startRead } from '../startRead.js';
import { platformBanned } from '../db/platformBanList.js';
import { withFastFailReads } from '../fastFailReads.js';
import type { SessionUser } from '../sessionUser.js';
import type { User } from '../../types.js';

/** The sign-in check's read failed (it is not retried). The session may well be good. */
export const SESSION_UNREAD_WORDS = "MyRSI couldn't check your sign-in just now. Try again in a moment.";

/**
 * The authenticated member shape: the lean session member, every field a gate reads and none of the record's own embeds. The
 * boot alone asks sessionMember for the full record (its `currentUser` is the member's own record).
 */
export type AuthedUser = SessionUser;

export type AdmitRefusal = { ok: false; status: number; body: Record<string, unknown> };

export type IdentityResult =
    | { ok: true; user: AuthedUser; decoded: AuthToken; sessionIssuedAt: Date }
    | AdmitRefusal;

// The org-owner comparison (organizations.owner_id against users.auth_user_id) is gone from every gate. The column is written
// by no code path, so it granted nobody anything; were it ever written, one member would have passed the ban gate here, the
// dispatcher's permissions, the gated reads, the upload and the import silently. tests/tenantOwner.test.ts.

/**
 * What a token is: nothing presented, not ours (forged, foreign, expired, or signed before tokens named their member's row),
 * ours for a member that is gone, ours for a number another member now holds (`unbound`: a database restored under its
 * sessions), or a member's.
 */
export type SessionMember<U extends AuthedUser | User = AuthedUser> =
    | { kind: 'none' }
    | { kind: 'refused' }
    | { kind: 'gone' }
    | { kind: 'unbound' }
    | { kind: 'member'; user: U; decoded: AuthToken };

/**
 * Token to member, the ONE place it happens for every door: the dispatcher, the live door and the uploads through
 * identifySession, the reads through api/query.ts readSession. Our own signed token and no other: a foreign bearer is refused
 * here and nobody is asked about it (tests/foreignBearer.test.ts). A member read that fails throws; each door says what that
 * means. What the session may still do (sessionRevocation, then the gates) is judged by the door, in its own order.
 *
 * The member is the row the token was signed for: its number AND its creation time (AuthToken.memberCreatedAt), both in the
 * read; a token signed before tokens carried the time, by a row made no later than its issue (tokenMemberBinding). A
 * restore winds the number sequence back, so the next member to join may hold the number of a token signed after the
 * snapshot; that token opens nobody (`unbound`), and the doors answer it as an ended session.
 * tests/tokenIdentityBinding.test.ts drives every door with such a token.
 */
export async function sessionMember(token: string | null | undefined): Promise<SessionMember>;
export async function sessionMember(token: string | null | undefined, projection: 'full'): Promise<SessionMember<User>>;
export async function sessionMember(token: string | null | undefined, projection: db.MemberReadProjection = 'session'): Promise<SessionMember<AuthedUser | User>> {
    return sessionOfRead(await readSessionRow(token, projection));
}

/**
 * sessionMember (the lean member), its read begun now and judged when taken: a door that reads the session anyway starts it
 * beside the reads before it (api/query.ts, the state read: beside the settings read and the org lookup). Only the member row's
 * first statement is sent now (getUserById's `heldUntil`); the rest of the read (its callsign retry, its fallback and their log
 * lines, the clearance lapse's reads) and sessionMember's own judgement run at `take`, in sessionMember's order. A door that
 * refuses first never takes it: that one statement is dropped unread, its rejection held (startRead), nothing is logged and the
 * request allowance hears nothing. Nothing is kept across requests.
 */
export function startSessionMember(token: string | null | undefined): { take: () => Promise<SessionMember> } {
    let letGo: () => void = () => undefined;
    const taken = new Promise<void>((resolve) => { letGo = resolve; });
    const read = startRead(() => readSessionRow(token, 'session', taken));
    return { take: async () => { letGo(); return sessionOfRead(await read) as SessionMember; } };
}

/** sessionMember's read: the token verified, then the member row by its number and its binding. Hears nothing. */
type SessionRowRead =
    | { kind: 'none' }
    | { kind: 'refused' }
    | { kind: 'read'; decoded: AuthToken; binding: db.SessionBinding; user: AuthedUser | User | null };

async function readSessionRow(token: string | null | undefined, projection: db.MemberReadProjection, heldUntil?: PromiseLike<unknown>): Promise<SessionRowRead> {
    if (!token) return { kind: 'none' };
    const decoded = verifyToken(token);
    if (!decoded) return { kind: 'refused' };
    const binding: db.SessionBinding = { ...tokenMemberBinding(decoded) };
    // The lean member (every field a gate reads) for every door; the boot's explicit 'full' for the member's own record.
    // Read on every request, never kept: nothing here is cached across requests.
    const user: AuthedUser | User | null = (projection === 'full'
        ? await db.getUserById(decoded.userId, undefined, false, binding)
        : heldUntil
            ? await db.getUserById(decoded.userId, undefined, false, binding, 'session', heldUntil)
            : await db.getUserById(decoded.userId, undefined, false, binding, 'session')) ?? null;
    return { kind: 'read', decoded, binding, user };
}

/** What sessionMember's read says the token is, and what the request allowance hears of it. */
function sessionOfRead(read: SessionRowRead): SessionMember<AuthedUser | User> {
    if (read.kind !== 'read') return read;
    const { decoded, binding, user } = read;
    // The number is held, by a row the token was not signed for: nothing is heard of it (the younger member's sessions live).
    if (!user && binding.heldByAnother) return { kind: 'unbound' };
    // The request allowance hears it from the read every door makes (lib/endedSessions.ts): no session of a member that is gone lives.
    // A row not found may be a live member the read cannot see for a moment (no role): that mark is undone when the row reads again.
    if (user) noteMemberRead(decoded.userId, user.tokensValidFrom); else noteMemberUnread(decoded.userId);
    return user ? { kind: 'member', user, decoded } : { kind: 'gone' };
}

/**
 * A token whose number another member now holds (sessionMember's `unbound`), answered as an ended session: the 401 the session
 * layer already meets by signing in again. One audit record, the number withheld (it names the younger member, not the caller).
 */
export function unboundSessionRefusal(actorIp: string | undefined, action: string): AdmitRefusal {
    securityAudit({ event: 'session.unbound', outcome: 'denied', actorIp, action });
    return { ok: false, status: 401, body: { message: 'Session expired. Please log in again.', force_logout: true } };
}

/** Whether a member's session was revoked: their own watermark, and the platform's where the door has not met it already. */
export function sessionRevocation(session: { user: Pick<AuthedUser, 'tokensValidFrom'>; decoded: AuthToken }, forceLogoutTimestamp?: string | null) {
    return evaluateSessionRevocation(tokenIssuedAt(session.decoded), { tokensValidFrom: session.user.tokensValidFrom, forceLogoutTimestamp });
}

/**
 * Who the session is, as the dispatcher answers it: the token's member (sessionMember), the per-member revocation watermark
 * (`tokens_valid_from`) and the platform force-logout watermark judged by when the session was issued.
 *
 * `watermark`: 'read' reads the force-logout watermark here; 'met' for the dispatcher, whose token already met it in its
 * pre-context block, from the same settings read.
 */
export async function identifySession(input: {
    token: string | undefined;
    ctx: RequestContext;
    actorIp: string | undefined;
    action: string;
    watermark: 'read' | 'met';
}): Promise<IdentityResult> {
    const { token, ctx, actorIp, action } = input;
    // The sign-in check reads once, never retried, and a read that failed says so (503, in words), never a 500 and never
    // "signed out".
    let session: SessionMember;
    try {
        session = await withFastFailReads(() => sessionMember(token));
    } catch {
        return { ok: false, status: 503, body: { message: SESSION_UNREAD_WORDS, code: 'SESSION_UNREAD' } };
    }
    if (session.kind === 'none') return { ok: false, status: 401, body: { message: 'Unauthorized: Missing token' } };
    if (session.kind === 'refused') {
        // Never log the token itself.
        securityAudit({ event: 'auth.token.invalid', outcome: 'denied', actorIp, action });
        return { ok: false, status: 401, body: { message: 'Unauthorized: Invalid token signature' } };
    }

    if (session.kind === 'gone') {
        securityAudit({ event: 'auth.user.not_found', outcome: 'denied', actorIp, action });
        return { ok: false, status: 401, body: { message: 'Unauthorized: User account not found.' } };
    }
    if (session.kind === 'unbound') return unboundSessionRefusal(actorIp, action);

    // Session revocation, by when our token was issued.
    const { user, decoded } = session;
    let forceLogoutTs: string | null = null;
    if (input.watermark === 'read') {
        // The hardened helper: the last known watermark on a failed read, and an audit of the degradation.
        forceLogoutTs = (await withFastFailReads(() => db.getSessionRevocationWatermark())).timestamp;
    }
    const revocation = sessionRevocation(session, forceLogoutTs);
    if (revocation.revoked) {
        securityAudit({
            event: revocation.reason === 'force_logout' ? 'session.force_logout' : 'session.revoked',
            outcome: 'denied',
            actorUserId: user.id,
            actorIp,
            action,
            organizationId: ctx.type === 'TENANT' ? ctx.organizationId : null,
        });
        return { ok: false, status: 401, body: { message: 'Session expired. Please log in again.', force_logout: true } };
    }

    return { ok: true, user, decoded, sessionIssuedAt: tokenIssuedAt(decoded) };
}

/** The reads the member gates make. The per-request path uses the db layer; the live minute pass hands in batched rows. */
export interface AdmitLoader {
    resolveActingUser: (user: AuthedUser) => Promise<AuthedUser>;
    findActiveBan: typeof db.findActiveBan;
    getOrgEnforcement: typeof db.getOrgEnforcement;
}

export const dbAdmitLoader: AdmitLoader = {
    resolveActingUser: (user) => db.resolveActingUser(user),
    findActiveBan: (...args) => db.findActiveBan(...args),
    getOrgEnforcement: (...args) => db.getOrgEnforcement(...args),
};

/**
 * Whether this member may act in this org: tenant isolation, the live office grants on top of the role's
 * (resolveActingUser, resolved ONCE here and returned for every later gate), the platform ban, the org ban gate, then the
 * org's suspension and plan lock. The org is the one the request acts on (`ctx.organizationId ?? user.organizationId`), so changing host
 * cannot change the answer. Each read that fails refuses as a retryable fault, never as a ban or a suspension.
 * The acting user's read and the ban's start together once the tenant check passes; they are judged in this order.
 *
 * `banExempt`: the ban-notice actions still read the ban (a failed read still refuses) but a ban does not refuse them
 * (an ORG ban: a platform ban has no notice in an org and refuses them too).
 * `enforcement`: 'skip' for a door that has never judged it (the org upload); otherwise whether this act is exempt from
 * the suspension and from the plan lock (a read is lock-exempt).
 */
export async function admitResolvedMember(input: {
    ctx: RequestContext;
    user: AuthedUser;
    actorIp: string | undefined;
    action: string;
    banExempt: boolean;
    enforcement: 'skip' | { suspendExempt: boolean; lockExempt: boolean };
    loader?: AdmitLoader;
}): Promise<{ ok: true; user: AuthedUser } | AdmitRefusal> {
    const { ctx, actorIp, action } = input;
    const loader = input.loader ?? dbAdmitLoader;
    const member = input.user;
    let user = member;

    // --- TENANT ISOLATION: the member MUST belong to the org they are reaching. ---
    if (ctx.type === 'TENANT') {
        if (!user.organizationId || user.organizationId !== ctx.organizationId) {
            securityAudit({
                event: 'authz.cross_org.denied',
                outcome: 'denied',
                actorUserId: user.id,
                actorIp,
                action,
                organizationId: ctx.organizationId,
                fromOrgId: user.organizationId,
            });
            return { ok: false, status: 403, body: { message: 'Forbidden: You do not have access to this organization.' } };
        }
    }

    // Both reads of the two gates below start here, after the tenant check (a request it refuses costs neither), and are
    // judged in order: nothing is answered before its own gate, whichever came back first. findActiveBan REJECTS when it
    // cannot tell; startRead holds that until the ban gate judges it.
    const bannedOrgId = (ctx.type === 'TENANT' ? ctx.organizationId : undefined) ?? member.organizationId;
    const actingRead = startRead(() => loader.resolveActingUser(member));
    const platformRead = startRead(() => platformBanned(member.discordId));
    const banRead = bannedOrgId
        ? startRead(() => loader.findActiveBan(bannedOrgId, { userId: member.id, discordId: member.discordId }))
        : null;

    // The live office grants on top of the role's, the org's switch read uncached; a failed read is role grants only
    // (logged, never a 500).
    user = await actingRead;
    if (!user) return { ok: false, status: 401, body: { message: 'Unauthorized: User data unavailable.' } };

    // --- PLATFORM BAN --- The list is held in the process (lib/db/platformBanList.ts): no statement of this request's own.
    // Placing the ban ended this person's sessions; one signed as it landed is answered as ended.
    let platformBan: boolean;
    try {
        platformBan = await platformRead;
    } catch {
        return { ok: false, status: 503, body: { success: false, code: 'BAN_CHECK_UNAVAILABLE', message: 'Unable to verify account status. Please try again.' } };
    }
    if (platformBan) {
        securityAudit({ event: 'authz.platform_ban.denied', outcome: 'denied', actorUserId: user.id, actorIp, action, organizationId: ctx.organizationId });
        return { ok: false, status: 401, body: { message: 'Session expired. Please log in again.', force_logout: true } };
    }

    // --- ORG BAN GATE --- (before the feature gates and the permission block: `user:` is not a protected prefix.)
    if (banRead) {
        let activeBan;
        try {
            activeBan = await banRead;
        } catch {
            return { ok: false, status: 503, body: { success: false, code: 'BAN_CHECK_UNAVAILABLE', message: 'Unable to verify account status. Please try again.' } };
        }
        if (activeBan && !input.banExempt) {
            securityAudit({
                event: 'authz.org_ban.denied',
                outcome: 'denied',
                actorUserId: user.id,
                actorIp,
                action,
                organizationId: ctx.organizationId,
                banId: activeBan.id,
            });
            // 403 with a payload, never 401: the client must show why, not bounce to the sign-in. This member's OWN ban.
            return {
                ok: false,
                status: 403,
                body: {
                    success: false,
                    code: 'ORG_BANNED',
                    message: 'You are banned from this organization.',
                    ban: { banId: activeBan.id, reason: activeBan.reason, expiresAt: activeBan.expiresAt, bannedAt: activeBan.bannedAt },
                },
            };
        }
    }

    // --- ORG ENFORCEMENT GATE --- No owner bypass, deliberately.
    const enforcedOrgId = (ctx.type === 'TENANT' ? ctx.organizationId : undefined) ?? user.organizationId;
    if (input.enforcement !== 'skip' && enforcedOrgId) {
        let enforcement;
        try {
            enforcement = await loader.getOrgEnforcement(enforcedOrgId);
        } catch {
            return { ok: false, status: 503, body: { success: false, code: 'ENFORCEMENT_CHECK_UNAVAILABLE', message: 'Unable to verify organization status. Please try again.' } };
        }
        const suspended = enforcement.suspended || (ctx.type === 'TENANT' && ctx.suspended === true);
        if (suspended && !input.enforcement.suspendExempt) {
            securityAudit({ event: 'authz.org_suspended.denied', outcome: 'denied', actorUserId: user.id, actorIp, action, organizationId: enforcedOrgId });
            // Generic by design: the reason is owner-only portal data.
            return {
                ok: false,
                status: 403,
                body: { success: false, code: 'ORG_SUSPENDED', message: 'This organisation is closed. Ask whoever runs this server.' },
            };
        }
        if (enforcement.locked && !input.enforcement.lockExempt) {
            securityAudit({ event: 'authz.org_locked.denied', outcome: 'denied', actorUserId: user.id, actorIp, action, organizationId: enforcedOrgId });
            return {
                ok: false,
                status: 403,
                body: {
                    success: false,
                    code: 'ORG_LOCKED',
                    graceEndedAt: enforcement.lockedSince,
                    message: 'This organization is over its plan member limit and is read-only until an administrator reduces the member count or upgrades the plan.',
                },
            };
        }
    }

    return { ok: true, user };
}

/** The org's system Client role id; null when it cannot be placed (or the read failed), so every Client gate refuses. */
export async function clientRoleIdOf(organizationId: string): Promise<number | null> {
    try {
        const roles = await db.getSystemRoles(organizationId);
        return typeof roles.client?.id === 'number' ? roles.client.id : null;
    } catch {
        return null;
    }
}

/** The staff verdict on a resolved member: joinsStaffChannel with the role REQUIRED and the org's Client role id. */
export function staffVerdict(user: Pick<AuthedUser, 'permissions' | 'roleId'>, clientRoleId: number | null): boolean {
    return joinsStaffChannel(user.permissions, { roleId: user.roleId, clientRoleId });
}

/**
 * The request-board verdict on a resolved member: canReadRequestBoard, the board read's own rule, so a stream hears the
 * board's news (lib/liveWire.ts REQUEST_BOARD_EVENTS) exactly when its member may read the request it names. Never the Client
 * role, and nobody while it cannot be placed.
 */
export function requestBoardVerdict(user: Pick<AuthedUser, 'permissions' | 'roleId'>, clientRoleId: number | null): boolean {
    return canReadRequestBoard({ roleId: user.roleId, permissions: user.permissions }, clientRoleId);
}

/**
 * The crew verdict on a resolved member: readsAsResponder, the request read's own rule, so a stream hears a request's own news
 * (lib/liveWire.ts REQUEST_ADDRESSED_EVENTS) for a request its member crews. Never the Client role (a Client hears only the
 * requests they asked for), and nobody while it cannot be placed.
 */
export function requestCrewVerdict(user: Pick<AuthedUser, 'roleId'>, clientRoleId: number | null): boolean {
    return readsAsResponder({ roleId: user.roleId }, clientRoleId);
}

export interface LiveAdmission {
    ok: true;
    user: AuthedUser;
    /** When the session was issued (ms): the hub's session key. */
    sessionIssuedAtMs: number;
    /** The token's expiry (ms): the stream ends there. */
    expiresAtMs: number;
    clientRoleId: number | null;
    staff: boolean;
    /** Whether the member reads the whole request board (requestBoardVerdict). */
    requestBoard: boolean;
    /** Whether a crew seat opens a request to the member (requestCrewVerdict). */
    requestCrew: boolean;
}

/** The action name the live door's refusals are audited under. */
export const LIVE_AUDIT_ACTION = 'live:open';

/**
 * The live door's admission: identifySession (our token only; both watermarks), then
 * admitResolvedMember as a read (no ban exemption; the suspension refuses; the plan lock does not, reads go on), then the
 * staff verdict. A TENANT context only: the door answers 404 anywhere else before calling this.
 */
export async function admitMember(input: {
    ctx: RequestContext;
    token: string | undefined;
    actorIp: string | undefined;
    loader?: AdmitLoader;
}): Promise<LiveAdmission | AdmitRefusal> {
    const { ctx, token, actorIp } = input;
    const action = LIVE_AUDIT_ACTION;
    const identity = await identifySession({ token, ctx, actorIp, action, watermark: 'read' });
    if (!identity.ok) return identity;

    const admitted = await admitResolvedMember({
        ctx,
        user: identity.user,
        actorIp,
        action,
        banExempt: false,
        enforcement: { suspendExempt: false, lockExempt: true },
        loader: input.loader,
    });
    if (!admitted.ok) return admitted;

    const orgId = ctx.type === 'TENANT' ? ctx.organizationId : admitted.user.organizationId;
    const clientRoleId = orgId ? await clientRoleIdOf(orgId) : null;
    return {
        ok: true,
        user: admitted.user,
        sessionIssuedAtMs: tokenIssuedAt(identity.decoded).getTime(),
        expiresAtMs: identity.decoded.exp,
        clientRoleId,
        staff: staffVerdict(admitted.user, clientRoleId),
        requestBoard: requestBoardVerdict(admitted.user, clientRoleId),
        requestCrew: requestCrewVerdict(admitted.user, clientRoleId),
    };
}
