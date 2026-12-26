import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Org ban — signing in while banned
// =============================================================================
// THE BUG: the appeal button only ever appeared for someone who happened to be
// logged in at the moment the ban landed. Banned while offline, they came back,
// completed Discord OAuth, and the callback refused BEFORE signing a token — so
// the blocking screen rendered with canAppeal:false and no session to appeal
// with. The one group the appeal flow exists for could not reach it.
//
// The fix hands that person an APPEAL SESSION: the login still stops, but they
// leave with their own full notice and a token. The token is not the boundary and
// never was — the ban row is, re-read uncached on every authenticated surface
// (the dispatcher's ban gate, api/query.ts's subset reads, api/tenantAuth.ts) —
// so all it unlocks is BAN_EXEMPT_ACTIONS. tests/orgBanEnforcement.test.ts pins
// that containment; these pin what the login path itself does.
//
// The invariants that must not regress:
//   • A banned identity NEVER completes a login (no user object comes back).
//   • THE ORDER: the returning identity resolves FIRST, THEN the ban gates.
//     The old order (gate, then the reactivating lookup) left a member who
//     deleted their account while banned with no row to appeal as.
//     Reactivating is not access: they meet the wall.
//   • With no account at all (a banned stranger) there is nobody to appeal as:
//     terminal refusal.
//   • A ban-read fault is retryable, never a ban.

const h = vi.hoisted(() => ({
    ban: null as any,
    banThrows: false,
    notice: null as any,
    userRow: null as any,
    platformBanned: false,
    platformBanThrows: false,
    calls: [] as Array<{ fn: string; args: any[] }>,
    audits: [] as any[],
    decidedBy: 'Cmdr Vance' as string | null,
    nameThrows: false,
}));

const record = (fn: string, ...args: any[]) => { h.calls.push({ fn, args }); };
const called = (fn: string) => h.calls.filter(c => c.fn === fn);

vi.mock('../lib/audit.js', () => ({ securityAudit: (r: any) => { h.audits.push(r); } }));
vi.mock('../lib/radio.js', () => ({}));
// The sign-in's redirect is on this org's own host (auth.ts isAllowedOAuthRedirect).
vi.mock('../lib/context.js', () => ({ resolveContext: async () => ({ type: 'TENANT', organizationId: 'org-1', slug: 'acme' }) }));
vi.mock('../lib/rsi.js', () => ({ verifyRsiHandle: async () => true }));
vi.mock('../lib/auth.js', () => ({
    signToken: (claims: any) => { record('signToken', claims); return `tok-for-${claims.userId}`; },
    signAdminSetupToken: () => 'admin-setup-token',
    verifyAdminSetupToken: () => null,
    issueRsiVerification: () => ({ code: 'RSI-1', token: 'rsi-token' }),
    verifyRsiCodeToken: () => null,
}));
vi.mock('../lib/discord.js', () => ({
    exchangeCodeForToken: async () => ({ access_token: 'at' }),
    getDiscordUser: async () => ({ id: DISCORD_ID, username: 'nova', global_name: 'Nova' }),
    buildGlobalAvatarUrl: () => 'https://cdn.example/avatar.png',
}));
vi.mock('../lib/db.js', () => ({
    isDiscordIdBanned: async () => {
        if (h.platformBanThrows) throw new Error('db down');
        return h.platformBanned;
    },
    // The org is live (a reactivating sign-in asks its status: a suspended org takes no member back).
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false }),
    resolveActingUser: async (u: any) => u,
    bannedByName: async (org: string, banId: number) => {
        record('bannedByName', org, banId);
        if (h.nameThrows) throw new Error('db down');
        return h.decidedBy;
    },
    findActiveBan: async (org: string, subject: any) => {
        record('findActiveBan', org, subject);
        if (h.banThrows) throw new Error('db down');
        return h.ban;
    },
    getBanNotice: async (org: string, uid: number, discordId?: string | null) => {
        record('getBanNotice', org, uid, discordId);
        return h.notice;
    },
    findUserByDiscordId: async (discordId: string, org?: string, includeDeleted?: boolean) => {
        record('findUserByDiscordId', discordId, org, includeDeleted);
        return h.userRow;
    },
    reactivateUser: async (...args: any[]) => { record('reactivateUser', ...args); return h.userRow; },
    refreshUserAvatar: async () => undefined,
    createUser: async () => { record('createUser'); return h.userRow; },
    supabase: {},
}));

const { authActions } = await import('../api/actions/auth');
const { RenderableDenial } = await import('../lib/errors');

const ORG = 'org-1';
const DISCORD_ID = '123456789012345';
const REDIRECT = 'https://acme.myrsi.org';
const ACTIVE_BAN = { id: 77, reason: 'Repeated no-shows', expiresAt: null, bannedAt: '2026-08-01T00:00:00.000Z' };
const FULL_NOTICE = {
    banId: 77,
    reason: 'Repeated no-shows',
    expiresAt: null,
    bannedAt: '2026-08-01T00:00:00.000Z',
    appealStatus: null,
    canAppeal: true,
};
const MEMBER = { id: 42, name: 'Nova', discordId: DISCORD_ID, organizationId: ORG, avatarUrl: 'https://cdn.example/avatar.png' };

const callback = () => authActions['auth:discord_callback']({
    code: 'oauth-code', redirectUri: REDIRECT, organizationId: ORG,
} as never);

beforeEach(() => {
    h.decidedBy = 'Cmdr Vance';
    h.nameThrows = false;
    h.ban = null;
    h.banThrows = false;
    h.notice = null;
    h.userRow = null;
    h.platformBanned = false;
    h.platformBanThrows = false;
    h.calls = [];
    h.audits = [];
});

describe('a platform ban that could not be read', () => {
    it('refuses the sign-in as a fault to try again: no token, nobody reactivated, and never said to be a ban', async () => {
        h.platformBanThrows = true;
        h.userRow = { ...MEMBER };
        const refused = await callback().catch((e: unknown) => e as Error) as Error;
        expect(refused.message).toBe('Unable to verify account status. Please try again.');
        expect(called('signToken')).toEqual([]);
        expect(called('reactivateUser')).toEqual([]);
        expect(called('findUserByDiscordId')).toEqual([]);
    });
});

describe('a banned member who signs in gets an appeal session', () => {
    beforeEach(() => {
        h.ban = ACTIVE_BAN;
        h.notice = FULL_NOTICE;
        h.userRow = { ...MEMBER };
    });

    it('returns the notice and a token instead of refusing outright', async () => {
        const res: any = await callback();
        expect(res.banned).toBe(true);
        expect(res.banNotice).toEqual(FULL_NOTICE);
        expect(res.token).toBe('tok-for-42');
    });

    // The token exists so `ban:submit_appeal` has a session to run under. Without
    // canAppeal the button is hidden, which was the whole defect.
    it('carries the FULL notice, not the enforcement row', async () => {
        const res: any = await callback();
        // A partial object leaves appealStatus/canAppeal undefined and silently
        // kills the appeal half of BannedView.
        expect(res.banNotice.canAppeal).toBe(true);
        expect(res.banNotice).toHaveProperty('appealStatus');
        expect(called('getBanNotice')[0].args).toEqual([ORG, 42, DISCORD_ID]);
    });

    // A locked-out session has no business holding a profile payload, and the
    // blocking screen renders from the notice alone.
    it('does not complete the login — no user comes back', async () => {
        const res: any = await callback();
        expect(res.user).toBeUndefined();
        expect(res.isNewUser).toBe(false);
    });

    // banGateAfterIdentity: ONE identity lookup, including deleted rows, and it runs before the ban read; the gate
    // then keys on the Discord id and the resolved account.
    it('resolves the identity before the gate, then gates on it', async () => {
        await callback();
        expect(called('findUserByDiscordId')).toHaveLength(1);
        expect(called('findUserByDiscordId')[0].args).toEqual([DISCORD_ID, ORG, true]);
        const order = h.calls.map((c) => c.fn);
        expect(order.indexOf('findUserByDiscordId')).toBeLessThan(order.indexOf('findActiveBan'));
        expect(called('findActiveBan')[0].args).toEqual([ORG, { discordId: DISCORD_ID, userId: 42 }]);
        // A live member is not reactivated.
        expect(called('reactivateUser')).toHaveLength(0);
    });

    it('audits the refusal with ids only — never the Discord id', async () => {
        await callback();
        const rec = h.audits.filter(a => a.event === 'authz.org_ban.login_denied');
        expect(rec).toHaveLength(1);
        expect(rec[0]).toMatchObject({ organizationId: ORG, actorUserId: 42, banId: 77, appealSession: true });
        expect(JSON.stringify(rec[0])).not.toContain(DISCORD_ID);
        // The reason is operator free text about a named person — not audit material.
        expect(JSON.stringify(rec[0])).not.toContain('Repeated no-shows');
    });
});

describe('a member who deleted their account while banned comes back to the wall', () => {
    const DELETED = { ...MEMBER, name: 'Former member 3', deletedAt: '2026-09-01T00:00:00.000Z' };
    beforeEach(() => {
        h.ban = ACTIVE_BAN;
        h.userRow = { ...DELETED };
    });

    it('is reactivated (as a Client, by reactivateUser) BEFORE the gate, then meets the wall with an appeal session', async () => {
        h.notice = FULL_NOTICE;
        const res: any = await callback();
        const order = h.calls.map((c) => c.fn);
        expect(called('reactivateUser')).toHaveLength(1);
        expect(called('reactivateUser')[0].args[0]).toBe(42);
        expect(called('reactivateUser')[0].args[2]).toBe(ORG);
        expect(order.indexOf('reactivateUser')).toBeLessThan(order.indexOf('findActiveBan'));
        // Reactivating is not access: the wall, its notice and a token for the wall's routes; never a user object.
        expect(res.banned).toBe(true);
        expect(res.user).toBeUndefined();
        expect(res.banNotice).toEqual(FULL_NOTICE);
        expect(res.token).toBe('tok-for-42');
    });

    it('a spent appeal stays spent across the deletion: the notice says so, it never offers another', async () => {
        h.notice = { ...FULL_NOTICE, appealStatus: 'rejected', canAppeal: false, declineReason: 'The record stands.' };
        const res: any = await callback();
        expect(res.banNotice).toMatchObject({ appealStatus: 'rejected', canAppeal: false, declineReason: 'The record stands.' });
    });
});

describe('a deleted member with no ban returns as a Client and signs in', () => {
    it('reactivates them and completes the login', async () => {
        h.userRow = { ...MEMBER, deletedAt: '2026-09-01T00:00:00.000Z' };
        const res: any = await callback();
        expect(called('reactivateUser')).toHaveLength(1);
        expect(res.user).toMatchObject({ id: 42 });
        expect(res.token).toBe('tok-for-42');
        expect(res.banned).toBeUndefined();
    });
});

describe('when there is nobody to appeal as, the refusal stays terminal', () => {
    // No account at all (a banned stranger): no member, so no session, so no appeal.
    it('throws the renderable denial with no token when no member row exists', async () => {
        h.ban = ACTIVE_BAN;
        h.userRow = null;
        await expect(callback()).rejects.toBeInstanceOf(RenderableDenial);
        expect(called('signToken')).toHaveLength(0);
    });

    it('the denial still carries the ban so the screen can explain itself', async () => {
        h.ban = ACTIVE_BAN;
        h.userRow = null;
        const err = await callback().catch((e: any) => e);
        expect(err.clientCode).toBe('ORG_BANNED');
        // Who decided rides too, as on the appeal session's wall; without it the wall said "Not recorded".
        expect(err.clientData).toEqual({
            ban: { banId: 77, reason: 'Repeated no-shows', expiresAt: null, bannedAt: '2026-08-01T00:00:00.000Z', decidedBy: 'Cmdr Vance' },
        });
        expect(called('bannedByName')).toEqual([{ fn: 'bannedByName', args: [ORG, 77] }]);
    });

    it('a name that cannot be read is left out, and the refusal still stands (never a 500 in place of the ban)', async () => {
        h.ban = ACTIVE_BAN;
        h.userRow = null;
        h.nameThrows = true;
        const err = await callback().catch((e: any) => e);
        expect(err).toBeInstanceOf(RenderableDenial);
        expect(err.clientData.ban).toMatchObject({ banId: 77, decidedBy: null });
    });

    // Race: the ban was lifted between the enforcement read and the notice read.
    // Fail closed rather than promote it into a login — the next attempt gets in.
    it('refuses rather than logging them in when the notice has vanished', async () => {
        h.ban = ACTIVE_BAN;
        h.userRow = { ...MEMBER };
        h.notice = null;
        await expect(callback()).rejects.toBeInstanceOf(RenderableDenial);
        expect(called('signToken')).toHaveLength(0);
    });
});

describe('fail closed, but never mislabel', () => {
    it('a ban-read fault is a retryable error, not a ban', async () => {
        h.banThrows = true;
        const err = await callback().catch((e: any) => e);
        expect(err).not.toBeInstanceOf(RenderableDenial);
        expect(String(err.message)).toMatch(/verify account status/i);
        expect(called('signToken')).toHaveLength(0);
    });
});

describe('an unbanned member is untouched', () => {
    it('logs in normally, reactivation path intact', async () => {
        h.ban = null;
        h.userRow = { ...MEMBER };
        const res: any = await callback();
        expect(res.isNewUser).toBe(false);
        expect(res.user).toMatchObject({ id: 42 });
        expect(res.token).toBe('tok-for-42');
        // The normal path is the one that may un-delete a returning member.
        expect(called('findUserByDiscordId')[0].args[2]).toBe(true);
    });
});
