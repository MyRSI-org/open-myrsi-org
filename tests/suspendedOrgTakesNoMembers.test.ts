import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// A SUSPENDED org takes no member
// =============================================================================
// auth:discord_callback and auth:finalize_setup are PUBLIC and suspend-exempt, so the
// dispatcher's suspension gate never sees them. finalize_setup writes the new member's row
// and the callback reactivates a returning member's; both now ask the org's status first
// (getOrgEnforcement, the dispatcher's own read) and refuse a suspended org with a
// SecurityDenial. A live member still signs in (they land on the suspension notice), and a
// status that cannot be read refuses, never "not suspended". The real handlers run; the db
// layer, Discord and the RSI read are stand-ins.

const h = vi.hoisted(() => ({
    suspended: false,
    enforcementThrows: false,
    found: null as null | Record<string, unknown>,
    calls: [] as string[],
}));

vi.mock('../lib/db', () => ({
    getOrgEnforcement: async () => {
        h.calls.push('getOrgEnforcement');
        if (h.enforcementThrows) throw new Error('getOrgEnforcement: read failed');
        return { suspended: h.suspended, suspendedAt: h.suspended ? '2026-11-20T00:00:00.000Z' : null, locked: false };
    },
    isDiscordIdBanned: async () => false,
    findActiveBan: async () => null,
    findUserByDiscordId: async () => h.found,
    reactivateUser: async () => { h.calls.push('reactivateUser'); return { ...h.found, deletedAt: null }; },
    createUser: async () => { h.calls.push('createUser'); return { id: 77, name: 'New' }; },
    // The handle's hold and check are tests/rsiHandleOncePerOrg.test.ts's: here the work runs as held.
    withRsiHandleHeld: async (_org: string, _user: number | null, _handle: string, work: () => Promise<unknown>) => work(),
    refreshUserAvatar: async () => undefined,
    resolveActingUser: async (u: unknown) => u,
}));
vi.mock('../lib/db/staffNoteLinks', () => ({ projectSelfForReader: async (u: unknown) => u }));
vi.mock('../lib/discord', () => ({
    exchangeCodeForToken: async () => ({ access_token: 'at' }),
    getDiscordUser: async () => ({ id: '123456789012345', username: 'nova', global_name: 'Nova' }),
    buildGlobalAvatarUrl: () => 'https://cdn.example/avatar.png',
}));
vi.mock('../lib/radio', () => ({}));
// The sign-in's redirect is on this org's own host (auth.ts isAllowedOAuthRedirect).
vi.mock('../lib/context', () => ({ resolveContext: async () => ({ type: 'TENANT', organizationId: 'org-1', slug: 'acme' }) }));
vi.mock('../lib/rsi', () => ({ verifyRsiHandle: async () => { h.calls.push('verifyRsiHandle'); return true; }, checkRsiHandle: async () => ({}), isValidRsiHandle: () => true }));
vi.mock('../lib/auth', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/auth')>()),
    signToken: () => 'tok',
    verifyRsiCodeToken: () => ({ nonce: 'n', discordId: '123456789012345' }),
    verifyAdminSetupToken: () => null,
    issueRsiVerification: () => ({ code: 'RSI-1', token: 'rsi-token' }),
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined }));

import { authActions } from '../api/actions/auth';
import { SecurityDenial } from '../lib/errors';

const ORG = 'org-1';
const callback = () => authActions['auth:discord_callback']({ code: 'c', redirectUri: 'https://acme.myrsi.org', organizationId: ORG } as never) as Promise<Record<string, unknown>>;
const finalize = () => authActions['auth:finalize_setup']({ rsiHandle: 'NewPilot', rsiCodeToken: 't', discordId: '123456789012345', organizationId: ORG } as never) as Promise<Record<string, unknown>>;
const isSuspendDenial = (e: unknown) => e instanceof SecurityDenial && e.auditEvent === 'authz.org_suspended.denied';

beforeEach(() => {
    h.suspended = false;
    h.enforcementThrows = false;
    h.found = null;
    h.calls = [];
});

describe('auth:finalize_setup writes no member row in a suspended org', () => {
    it('suspended: refused as a SecurityDenial after the token and before the RSI read; createUser never runs', async () => {
        h.suspended = true;
        const err = await finalize().catch((e: unknown) => e);
        expect(isSuspendDenial(err)).toBe(true);
        expect(h.calls).toEqual(['getOrgEnforcement']); // after the token, before the RSI read
    });

    it('a status that cannot be read refuses, and creates nobody', async () => {
        h.enforcementThrows = true;
        await expect(finalize()).rejects.toThrow(/Unable to verify this organisation's status/);
        expect(h.calls).not.toContain('createUser');
    });

    it('a live org: the member is created', async () => {
        const res = await finalize();
        expect(res.token).toBe('tok');
        expect(h.calls).toContain('createUser');
    });
});

describe('auth:discord_callback takes no returning member back into a suspended org', () => {
    it('suspended: a soft-deleted member is refused and never reactivated', async () => {
        h.suspended = true;
        h.found = { id: 9, name: 'Former', avatarUrl: 'https://cdn.example/avatar.png', deletedAt: '2026-10-01T00:00:00.000Z' };
        const err = await callback().catch((e: unknown) => e);
        expect(isSuspendDenial(err)).toBe(true);
        expect(h.calls).not.toContain('reactivateUser');
    });

    it('suspended: a LIVE member still signs in (they land on the notice); the status is not even asked', async () => {
        h.suspended = true;
        h.found = { id: 9, name: 'Live', avatarUrl: 'https://cdn.example/avatar.png', deletedAt: null };
        const res = await callback();
        expect(res.token).toBe('tok');
        expect(h.calls).not.toContain('getOrgEnforcement');
    });

    it('a live org: the returning member is reactivated', async () => {
        h.found = { id: 9, name: 'Former', avatarUrl: 'https://cdn.example/avatar.png', deletedAt: '2026-10-01T00:00:00.000Z' };
        const res = await callback();
        expect(res.token).toBe('tok');
        expect(h.calls).toContain('reactivateUser');
    });
});
