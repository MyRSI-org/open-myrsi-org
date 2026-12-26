// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// A manager's "sign out everywhere" (admin:revoke_user_sessions, lib/db/users.ts revokeSessionsAsManager)
// =============================================================================
// It sat on admin:user:update_role with no tier rule, so a holder on a custom set below Admin could end the system Admin's
// sessions (and every senior's) in a loop. A member not on the system Admin ROLE ID may not sign out anyone at or above
// their own tier (403 in words, nothing written); the actor's own sessions are theirs to end; one revoke per member per
// minute (429 in words); one security audit record per revoke. Behavioural: the real handler against the row-store fake
// (tests/fixtures/departureWorld.ts: 121 and 122 Dispatchers, 111 a Member, 211 on HR Lead, 133 an Admin, 901 another
// org's member).

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/departureWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    broadcastToOrg: () => Promise.resolve(),
}));
const audits = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock('../lib/audit', () => ({ securityAudit: (f: Record<string, unknown>) => { audits.push(f); }, registerSecurityEventSink: () => undefined }));

const { resetWorld, user, world: W } = await import('./fixtures/departureWorld');
const { ROLE, P } = await import('./fixtures/rolesEditorOrg');
const { adminActions } = await import('../api/actions/admin');
const { fullPermissionMap } = await import('../api/services');
const { REVOKE_SESSIONS_TIER_WORDS, REVOKE_SESSIONS_COOLDOWN_WORDS } = await import('../lib/db/users');
const { sessionRevokeLimiter } = await import('../lib/authRateLimit');
const { SecurityDenial } = await import('../lib/errors');
const { BadRequest } = await import('../api/actions/badRequest');

let n = 0;
let ORG = '';
beforeEach(() => {
    ORG = `org-revoke-${++n}`;
    resetWorld(ORG);
    sessionRevokeLimiter._reset();
    audits.length = 0;
});

const revoke = (actorId: number, targetUserId: unknown) =>
    adminActions['admin:revoke_user_sessions']({ targetUserId, organizationId: ORG, userId: actorId } as never);
const stamped = (id: number) => user(id).tokens_valid_from ?? null;
const revokeAudits = () => audits.filter((a) => a.event === 'authz.sessions.revoked');

async function refusedWith(p: Promise<unknown>, words: string, status: number): Promise<void> {
    const err = await p.then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(SecurityDenial);
    expect((err as Error).message).toBe(words);
    expect((err as { httpStatus?: number }).httpStatus).toBe(status);
}

describe('the tier rule', () => {
    it('stays on admin:user:update_role', () => {
        expect(fullPermissionMap['admin:revoke_user_sessions']).toBe('admin:user:update_role');
    });
    it('a Dispatcher may not sign out the system Admin: refused, nothing stamped, no revoke audited', async () => {
        await refusedWith(revoke(121, 133), REVOKE_SESSIONS_TIER_WORDS, 403);
        expect(stamped(133)).toBeNull();
        expect(revokeAudits()).toEqual([]);
    });
    it('nor a peer Dispatcher', async () => {
        await refusedWith(revoke(121, 122), REVOKE_SESSIONS_TIER_WORDS, 403);
        expect(stamped(122)).toBeNull();
    });
    it('nor may a custom set below Admin (HR Lead holding request:accept) sign out the Admin', async () => {
        W.store.tables.role_permissions.push({ role_id: ROLE.hrLead, permission_id: P.requestAccept });
        await refusedWith(revoke(211, 133), REVOKE_SESSIONS_TIER_WORDS, 403);
        expect(stamped(133)).toBeNull();
    });
    it('a member below the actor is signed out, with one audit record of ids only', async () => {
        await revoke(121, 111);
        expect(stamped(111)).toBeTruthy();
        expect(revokeAudits()).toEqual([{ event: 'authz.sessions.revoked', outcome: 'allowed', organizationId: ORG, actorUserId: 121, targetUserId: 111 }]);
    });
    it('the system Admin by role id signs out anyone', async () => {
        await revoke(133, 121);
        expect(stamped(121)).toBeTruthy();
    });
    it("the actor's own sessions are theirs to end", async () => {
        await revoke(121, 121);
        expect(stamped(121)).toBeTruthy();
    });
    it('a departed member below the actor is judged like anyone (the act moves no role)', async () => {
        user(111).departed_at = '2026-10-10T00:00:00.000Z';
        await revoke(121, 111);
        expect(stamped(111)).toBeTruthy();
    });
});

describe('once a minute per member', () => {
    it('a second revoke of the same member within the minute is refused in words (429), nothing stamped again', async () => {
        await revoke(121, 111);
        const first = stamped(111);
        await refusedWith(revoke(121, 111), REVOKE_SESSIONS_COOLDOWN_WORDS, 429);
        expect(stamped(111)).toBe(first);
        expect(revokeAudits()).toHaveLength(1);
    });
    it('one manager\'s revoke never holds another\'s: the Admin (and a peer) still sign the member out within the minute', async () => {
        await revoke(121, 111);
        await refusedWith(revoke(121, 111), REVOKE_SESSIONS_COOLDOWN_WORDS, 429);
        await revoke(133, 111);
        await revoke(122, 111);
        expect(revokeAudits()).toHaveLength(3);
        await refusedWith(revoke(133, 111), REVOKE_SESSIONS_COOLDOWN_WORDS, 429);
    });
    it('a refused revoke does not use the minute up', async () => {
        await refusedWith(revoke(121, 133), REVOKE_SESSIONS_TIER_WORDS, 403);
        await revoke(133, 133);
        await revoke(133, 111);
        expect(stamped(111)).toBeTruthy();
    });
});

describe('the target', () => {
    it('a value that is no member id is refused in words', async () => {
        await expect(revoke(133, '111')).rejects.toBeInstanceOf(BadRequest);
        expect(stamped(111)).toBeNull();
    });
    it('another org\'s member is a SecurityDenial, nothing stamped', async () => {
        await expect(revoke(121, 901)).rejects.toBeInstanceOf(SecurityDenial);
        expect(W.store.tables.users.find((u) => u.id === 901)?.tokens_valid_from ?? null).toBeNull();
    });
});

describe('the member\'s alerts stop with their sessions', () => {
    const devices = () => (W.store.tables.push_subscriptions ?? []).map((r) => r.user_id);
    beforeEach(() => {
        W.store.tables.push_subscriptions = [{ id: 'p1', user_id: 111 }, { id: 'p2', user_id: 111 }, { id: 'p3', user_id: 122 }, { id: 'p4', user_id: 121 }];
    });
    it('a manager\'s sign-out drops every device of that member and nobody else\'s', async () => {
        await revoke(121, 111);
        expect(devices()).toEqual([122, 121]);
    });
    it('a refused one drops none', async () => {
        await refusedWith(revoke(121, 122), REVOKE_SESSIONS_TIER_WORDS, 403);
        expect(devices()).toEqual([111, 111, 122, 121]);
    });
    it("ending your own sessions keeps your devices", async () => {
        await revoke(121, 121);
        expect(stamped(121)).toBeTruthy();
        expect(devices()).toEqual([111, 111, 122, 121]);
    });
});
