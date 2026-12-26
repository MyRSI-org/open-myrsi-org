import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// auth:claim_org — the wizard's CLAIM step
// =============================================================================
// The founding admin enters the setup code from the provisioning email BEFORE any
// user row exists. The step "verifies rather than hands out": the code is consumed
// here, atomically (the DELETE … RETURNING that tests/claimCodeAtomicity.test.ts
// pins), and success hands back the adminSetupToken that lets auth:finalize_setup
// create them as Admin. A refusal is DATA — reason, attempts left, the message —
// so the card can say what happened and who fixes it; nothing is thrown.
//
// validateClaimCode now RETURNS the outcome. org:claim (the authed path) maps it to
// the same thrown messages it always had, so its pinned words do not move. Both
// paths START setupState on success (startSetupState; a fresh { startedAt, fresh }
// row, never a merge over an earlier completion).
//
// ORDER IS THE SECURITY PROPERTY HERE. This is a PUBLIC action and `payload.discordId`
// is unverified until the signed rsiCodeToken vouches for it, so the org-ban lookup
// must run AFTER the token check — a ban check hoisted above it turns the action into
// an oracle: POST any Discord id with a junk token and read back whether that person
// is banned, complete with the operator's free-text reason (RenderableDenial extends
// SecurityDenial, so `toBeInstanceOf(SecurityDenial)` alone cannot see the swap). The
// pins below seed a ban AND a bad token together, assert the NEGATIVE (not renderable,
// the token audit event), and count `findActiveBan` calls. Kill: move
// `assertNotOrgBanned` above `verifyRsiCodeToken` in 'auth:claim_org' → red.

const h = vi.hoisted(() => {
    const state = {
        rows: {} as Record<string, Array<Record<string, unknown>>>,
        beforeSettingsDelete: null as null | (() => void),
        audits: [] as string[],
        setupWrites: [] as Array<{ organizationId: string | undefined; fresh: unknown }>,
        featureWrites: [] as Array<{ patch: Record<string, unknown>; organizationId: string | undefined }>,
        setupWriteThrows: false,
        /** Writes of the starting switches that fail before one lands. */
        seedThrows: 0,
        lines: [] as Array<{ level: string; msg: string; fields: Record<string, unknown> }>,
        ban: null as any,
        promotions: [] as number[],
        suspended: false,
        adminRole: { id: 99 } as { id: number } | null,
        rolesFail: false,
        grantsFail: false,
        findActiveBan: vi.fn(async (_organizationId: string, _who: { discordId?: string }): Promise<any> => null),
    };
    state.findActiveBan.mockImplementation(async () => state.ban);
    return state;
});

vi.mock('../lib/db.js', () => {
    const makeBuilder = (table: string) => {
        const eqs: Array<[string, unknown]> = [];
        const ins: Array<[string, unknown[]]> = [];
        const isNulls: string[] = [];
        let verb: 'select' | 'insert' | 'update' | 'delete' = 'select';
        let payload: Record<string, unknown> = {};
        let headCount = false;

        const read = (row: Record<string, unknown>, col: string): unknown => {
            const arrow = col.indexOf('->');
            if (arrow === -1) return row[col];
            const base = col.slice(0, arrow);
            const field = col.slice(arrow).replace(/^->>?/, '');
            const blob = row[base] as Record<string, unknown> | null;
            const v = blob?.[field];
            return col.slice(arrow).startsWith('->>') ? (v === undefined ? undefined : String(v)) : v;
        };
        const matched = () => (h.rows[table] || []).filter(r =>
            eqs.every(([c, v]) => read(r, c) === v) &&
            ins.every(([c, v]) => v.includes(read(r, c))) &&
            isNulls.every(c => (read(r, c) ?? null) === null));

        const settle = (): { data: Array<Record<string, unknown>>; count?: number; error: unknown } => {
            if (verb === 'insert') { h.rows[table] = (h.rows[table] || []).concat(payload); return { data: [payload], error: null }; }
            if (verb === 'update') {
                const rows = matched();
                rows.forEach(r => Object.assign(r, payload));
                if (table === 'users' && payload.role_id != null) for (const r of rows) h.promotions.push(r.id as number);
                return { data: rows.map(r => ({ ...r })), error: null };
            }
            if (verb === 'delete') {
                if (table === 'settings' && h.beforeSettingsDelete) { const hook = h.beforeSettingsDelete; h.beforeSettingsDelete = null; hook(); }
                const doomed = new Set(matched());
                h.rows[table] = (h.rows[table] || []).filter(r => !doomed.has(r));
                return { data: [...doomed].map(r => ({ ...r })), error: null };
            }
            if ((table === 'roles' && h.rolesFail) || (table === 'role_permissions' && h.grantsFail)) return { data: null as never, error: { code: '57014', message: 'timeout' } };
            const rows = matched();
            if (headCount) return { data: [], count: rows.length, error: null };
            return { data: rows.map(r => ({ ...r })), error: null };
        };

        const builder: Record<string, unknown> = {
            select: (_c?: string, opts?: { head?: boolean; count?: string }) => { if (opts?.head && opts?.count) headCount = true; return builder; },
            insert: (p: Record<string, unknown>) => { verb = 'insert'; payload = p; return builder; },
            update: (p: Record<string, unknown>) => { verb = 'update'; payload = p; return builder; },
            delete: () => { verb = 'delete'; return builder; },
            eq: (c: string, v: unknown) => { eqs.push([c, v]); return builder; },
            is: (c: string) => { isNulls.push(c); return builder; },
            in: (c: string, v: unknown[]) => { ins.push([c, v]); return builder; },
            or: () => builder, order: () => builder, limit: () => builder,
            single: async () => { const r = settle(); return { data: r.data[0] ?? null, error: r.data.length ? null : { message: 'no rows' } }; },
            maybeSingle: async () => { const r = settle(); return { data: r.data[0] ?? null, error: null }; },
            then: (resolve: (v: unknown) => unknown) => resolve(settle()),
        };
        return builder;
    };
    return {
        supabase: { from: (t: string) => makeBuilder(t) },
        getSystemRoles: async () => ({ admin: h.adminRole ?? undefined }),
        updateOrgMemberCount: async () => undefined,
        findActiveBan: h.findActiveBan,
        getOrgEnforcement: async () => ({ suspended: h.suspended }),
        isDiscordIdBanned: async () => false,
        // The claim STARTS setup (a fresh row). `updateSetupState` (the merge that
        // admin:complete_setup uses) is deliberately absent from this mock: a claim that
        // reached for it would throw inside the best-effort try, record nothing, and the
        // setupWrites pins below go red.
        startSetupState: async (organizationId: string | undefined, fresh: unknown) => {
            if (h.setupWriteThrows) throw new Error('settings blip');
            h.setupWrites.push({ organizationId, fresh });
            return { startedAt: 'x', fresh };
        },
        // The starting switches are written onto the default with no read (lib/db/organizations.ts seedFreshOrgFeatures).
        seedFreshOrgFeatures: async (patch: Record<string, unknown>, organizationId: string | undefined) => {
            if (h.seedThrows > 0) {
                h.seedThrows -= 1;
                throw Object.assign(new Error('The starting module switches could not be written.'), { code: undefined });
            }
            h.featureWrites.push({ patch, organizationId });
            return true;
        },
    };
});

vi.mock('../lib/log.js', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    const make = (): Record<string, unknown> => ({
        debug: () => undefined,
        info: () => undefined,
        warn: (msg: string, fields: Record<string, unknown> = {}) => { h.lines.push({ level: 'warn', msg, fields }); },
        error: (msg: string, fields: Record<string, unknown> = {}) => { h.lines.push({ level: 'error', msg, fields }); },
        child: () => make(),
    });
    return { ...real, log: make() };
});

vi.mock('../lib/firstBoot.js', () => ({ assertNoAdminYet: async () => undefined }));
vi.mock('../lib/setup/licence.js', () => ({ assertLicenceAgreed: async () => undefined, nameWhoAgreed: async () => undefined }));
vi.mock('../lib/audit.js', () => ({ securityAudit: (rec: { event: string }) => { h.audits.push(rec.event); } }));

const { authActions, CLAIM_REFUSAL_MESSAGES, CLAIM_MAX_ATTEMPTS, CLAIM_ADDRESS_MAX_MISSES, claimAddressThrottledWords, _resetClaimGuesses } = await import('../api/actions/auth');
const { runWithCallerAddress } = await import('../api/callerAddress');
const { issueRsiVerification, verifyAdminSetupToken } = await import('../lib/auth');
const { SecurityDenial, RenderableDenial } = await import('../lib/errors');

const ORG = 'org-1';
const DISCORD_ID = '123456789012345678';
const CODE = 'SETUP-DEADBEEF';

type Handler = (p: unknown) => Promise<any>;
const act = authActions as Record<string, Handler>;

const claimOrg = (p: Record<string, unknown>) => act['auth:claim_org']({ organizationId: ORG, ...p });
const authedClaim = (userId: number, code: string) => act['org:claim']({ code, userId });

function seedCode(value: Record<string, unknown> | string | null, users: Array<Record<string, unknown>> = []) {
    h.rows = {
        users,
        // What the Admin role holds: a claim asks for one permission of it.
        role_permissions: [{ role_id: 99, permission_id: 1 }],
        settings: value === null ? [] : [{ organization_id: ORG, key: 'admin_setup_code', value }],
    };
}
const codeRow = () => (h.rows.settings || []).find(r => r.key === 'admin_setup_code');
const attempts = () => (codeRow()?.value as Record<string, unknown> | undefined)?.failed_attempts;
const freshToken = () => issueRsiVerification(DISCORD_ID, ORG).token;
const STRANGER_ID = '987654321098765432';
const strangerToken = () => issueRsiVerification(STRANGER_ID, ORG).token;

beforeEach(() => {
    _resetClaimGuesses();
    h.rows = {};
    h.beforeSettingsDelete = null;
    h.audits = [];
    h.setupWrites = [];
    h.featureWrites = [];
    h.setupWriteThrows = false;
    h.seedThrows = 0;
    h.lines = [];
    h.ban = null;
    h.promotions = [];
    h.suspended = false;
    h.adminRole = { id: 99 };
    h.rolesFail = false;
    h.grantsFail = false;
    h.findActiveBan.mockClear();
});

describe('auth:claim_org at a suspended org', () => {
    it('refused as a SecurityDenial before the code is read: the single-use code stays for after the lift', async () => {
        seedCode({ code: CODE, created_at: new Date().toISOString() });
        h.suspended = true;
        await expect(claimOrg({ code: CODE, discordId: DISCORD_ID, rsiCodeToken: freshToken() })).rejects.toBeInstanceOf(SecurityDenial);
        expect(codeRow()).toBeDefined();
        expect(attempts()).toBeUndefined();
        expect(h.setupWrites).toEqual([]);
    });
});

// The code buys the Admin role, so the role is read first: an org with none to give, or whose roles could not be read,
// spends neither the code nor an attempt, and the person is told who fixes it.
describe('a claim with no Admin role to give spends nothing', () => {
    const seeded = () => { seedCode({ code: CODE, created_at: new Date().toISOString() }); h.adminRole = null; };
    const claimed = (code: string) => claimOrg({ code, discordId: DISCORD_ID, rsiCodeToken: freshToken() });

    it.each([['the right code', CODE], ['a wrong one', 'SETUP-00000000']])('no roles at all, %s: refused in words', async (_what, code) => {
        seeded();
        await expect(claimed(code)).rejects.toThrow('This organisation has no Admin role yet, so nobody can claim it. Ask whoever runs this server to check its log. Your code has not been used.');
        expect(codeRow()?.value).toMatchObject({ code: CODE });
        expect(attempts()).toBeUndefined();
        expect(h.setupWrites).toEqual([]);
    });

    it('roles that could not be read are not "no Admin role": refused to be tried again', async () => {
        seeded();
        h.rolesFail = true;
        await expect(claimed(CODE)).rejects.toThrow('The claim could not be checked, so your code has not been used. Try again in a moment.');
        expect(codeRow()).toBeDefined();
        expect(attempts()).toBeUndefined();
    });

    it('roles that do not tell which is the Admin: platform support is named, never a repair', async () => {
        seeded();
        h.rows.roles = ['Contractor', 'Member', 'Dispatcher', 'Commander'].map((name, i) => ({ id: i + 1, organization_id: ORG, name, is_system: true }));
        await expect(claimed(CODE)).rejects.toThrow("Which of this organisation's roles is its Admin could not be told, so it cannot be claimed yet. Ask whoever runs this server to mark the right one in the database. Your code has not been used.");
        expect(codeRow()?.value).toMatchObject({ code: CODE });
        expect(attempts()).toBeUndefined();
    });

    it('a placement the first read missed is asked for before it is believed', async () => {
        seeded();
        h.rows.roles = ['Client', 'Member', 'Dispatcher', 'Admin'].map((name, i) => ({ id: i + 1, organization_id: ORG, name, is_system: true }));
        h.rows.role_permissions = [{ role_id: 4, permission_id: 1 }];
        expect(await claimed(CODE)).toMatchObject({ claimed: true });
        expect(codeRow()).toBeUndefined();
    });

    // The Admin role is there and holds nothing: the code would buy nothing.
    const bare = (names = ['Client', 'Member', 'Dispatcher', 'Admin']) => {
        seedCode({ code: CODE, created_at: new Date().toISOString() }, [{ id: 1, organization_id: ORG, role_id: 5 }]);
        h.rows.roles = names.map((name, i) => ({ id: i + 1, organization_id: ORG, name, is_system: true }));
        h.rows.role_permissions = [1, 2, 3].map((role_id) => ({ role_id, permission_id: 1 }));
        h.adminRole = { id: 4 };
    };
    const BARE = "This organisation's Admin role has no permissions yet, so nobody can claim it. Ask whoever runs this server to check its log. Your code has not been used.";

    it.each([['the right code', CODE], ['a wrong one', 'SETUP-00000000']])('an Admin role that holds no permission, %s: refused in words', async (_what, code) => {
        bare();
        await expect(claimed(code)).rejects.toThrow(BARE);
        await expect(authedClaim(1, code)).rejects.toThrow(BARE);
        expect(codeRow()?.value).toMatchObject({ code: CODE });
        expect(attempts()).toBeUndefined();
        expect(h.setupWrites).toEqual([]);
        expect(h.promotions).toEqual([]);
    });

    it('the same where the first read missed the placement', async () => {
        bare();
        h.adminRole = null;
        await expect(claimed(CODE)).rejects.toThrow(BARE);
        expect(codeRow()?.value).toMatchObject({ code: CODE });
    });

    it('what it holds could not be read: refused to be tried again', async () => {
        bare();
        h.grantsFail = true;
        await expect(claimed(CODE)).rejects.toThrow('The claim could not be checked, so your code has not been used. Try again in a moment.');
        await expect(authedClaim(1, CODE)).rejects.toThrow('The claim could not be checked');
        expect(codeRow()?.value).toMatchObject({ code: CODE });
        expect(attempts()).toBeUndefined();
    });

    it('a renamed Admin set, which no repair gives anything, is given as it is', async () => {
        bare(['Client', 'Member', 'Dispatcher', 'Commander']);
        expect(await claimed(CODE)).toMatchObject({ claimed: true });
    });

    it('the same at the signed-in claim', async () => {
        seedCode({ code: CODE, created_at: new Date().toISOString() }, [{ id: 1, organization_id: ORG, role_id: 5 }]);
        h.adminRole = null;
        await expect(authedClaim(1, CODE)).rejects.toThrow('This organisation has no Admin role yet');
        h.rolesFail = true;
        await expect(authedClaim(1, CODE)).rejects.toThrow('The claim could not be checked');
        expect(codeRow()).toBeDefined();
        expect(h.promotions).toEqual([]);
    });
});

const ACTIVE_BAN = { id: 77, reason: 'the operator’s private reason', expiresAt: null, bannedAt: '2026-08-01T00:00:00.000Z' };
/** The three ways a token fails to bind: absent, forged, another identity's. */
const badTokens = () => [{}, { rsiCodeToken: 'x.y' }, { rsiCodeToken: issueRsiVerification('999999999999999999', ORG).token }];

// -----------------------------------------------------------------------------
// Token FIRST, then the ban, then the code
// -----------------------------------------------------------------------------
describe('auth:claim_org — nothing happens before the token verifies', () => {
    it('a missing, forged or mis-bound token is a SecurityDenial; the code row is untouched and no ban is looked up', async () => {
        seedCode({ code: CODE, created_at: new Date().toISOString() });
        for (const bad of badTokens()) {
            await expect(claimOrg({ code: CODE, discordId: DISCORD_ID, ...bad })).rejects.toBeInstanceOf(SecurityDenial);
        }
        expect(codeRow()).toBeTruthy();
        expect(attempts()).toBeUndefined();
        expect(h.audits).toEqual([]); // the DISPATCHER audits a SecurityDenial, not the action
        expect(h.setupWrites).toEqual([]);
        expect(h.findActiveBan).not.toHaveBeenCalled();
    });

    it('a BANNED identity with a bad token gets the TOKEN refusal, never the ban — the oracle shape', async () => {
        // Anyone can POST an arbitrary Discord id. With a ban on it and no valid token,
        // the answer must be indistinguishable from any other bad token: the plain
        // SecurityDenial for the token, not the renderable ORG_BANNED with its reason.
        seedCode({ code: CODE, created_at: new Date().toISOString() });
        h.ban = ACTIVE_BAN;
        for (const bad of badTokens()) {
            const err = await claimOrg({ code: CODE, discordId: DISCORD_ID, ...bad }).catch(e => e);
            expect(err, JSON.stringify(bad)).toBeInstanceOf(SecurityDenial);
            expect(err, JSON.stringify(bad)).not.toBeInstanceOf(RenderableDenial);
            expect(err.auditEvent).toBe('auth.rsi_verify.token_invalid');
            expect(err.clientCode).toBeUndefined();
            expect(String(err.message)).not.toMatch(/ban/i);
        }
        expect(h.findActiveBan).not.toHaveBeenCalled();
        expect(codeRow()).toBeTruthy();
    });

    it('an EXPIRED token is refused like a forged one: 60 min + 1 ms after issue, no ban is looked up and the code is untouched', async () => {
        // Kill: drop the `Date.now() > payload.exp` check in lib/auth.ts verifyRsiCodeToken.
        vi.useFakeTimers();
        try {
            seedCode({ code: CODE, created_at: new Date().toISOString() });
            h.ban = ACTIVE_BAN;
            const token = freshToken();
            vi.advanceTimersByTime(60 * 60 * 1000 + 1);
            const err = await claimOrg({ code: CODE, discordId: DISCORD_ID, rsiCodeToken: token }).catch(e => e);
            expect(err).toBeInstanceOf(SecurityDenial);
            expect(err).not.toBeInstanceOf(RenderableDenial);
            expect(err.auditEvent).toBe('auth.rsi_verify.token_invalid');
            expect(h.findActiveBan).not.toHaveBeenCalled();
            expect(codeRow()).toBeTruthy();
            expect(attempts()).toBeUndefined();
        } finally {
            vi.useRealTimers();
        }
    });

    it('a banned identity is refused AFTER the token binds it, and cannot burn the code', async () => {
        seedCode({ code: CODE, created_at: new Date().toISOString() });
        h.ban = ACTIVE_BAN;
        const err = await claimOrg({ code: CODE, discordId: DISCORD_ID, rsiCodeToken: freshToken() }).catch(e => e);
        expect(err).toBeInstanceOf(RenderableDenial);
        expect(err.clientCode).toBe('ORG_BANNED');
        // ONE lookup, keyed on the org and the TOKEN's identity (which the binding has
        // just proven equals the payload's) — never before the token verified.
        expect(h.findActiveBan).toHaveBeenCalledTimes(1);
        expect(h.findActiveBan).toHaveBeenCalledWith(ORG, { discordId: DISCORD_ID });
        // The single-use code is still there for the rightful claimant.
        expect(codeRow()).toBeTruthy();
        expect(attempts()).toBeUndefined();
    });

    it('with no org context (a non-tenant host) the claim is refused before the code is read', async () => {
        seedCode({ code: CODE, created_at: new Date().toISOString() });
        await expect(act['auth:claim_org']({ code: CODE, discordId: DISCORD_ID, rsiCodeToken: freshToken(), organizationId: undefined }))
            .rejects.toThrow(/not an organisation/i);
        expect(codeRow()).toBeTruthy();
    });

    it('an empty code is refused without spending an attempt', async () => {
        seedCode({ code: CODE, created_at: new Date().toISOString() });
        for (const code of ['', '   ', undefined, 42]) {
            await expect(claimOrg({ code, discordId: DISCORD_ID, rsiCodeToken: freshToken() })).rejects.toThrow(/setup code/i);
        }
        expect(attempts()).toBeUndefined();
    });
});

// -----------------------------------------------------------------------------
// The outcomes, as DATA
// -----------------------------------------------------------------------------
describe('auth:claim_org — refusals come back as data with the reason and the message', () => {
    it('invalid: attemptsLeft counts down from CLAIM_MAX_ATTEMPTS − 1 and the attempt is recorded', async () => {
        seedCode({ code: CODE, created_at: new Date().toISOString() });
        const first = await claimOrg({ code: 'SETUP-WRONG001', discordId: DISCORD_ID, rsiCodeToken: freshToken() });
        expect(first).toEqual({ claimed: false, ok: false, reason: 'invalid', attemptsLeft: CLAIM_MAX_ATTEMPTS - 1, message: CLAIM_REFUSAL_MESSAGES.invalid });
        expect(first.message).toBe('Invalid Claim Code.');
        expect(attempts()).toBe(1);
        const second = await claimOrg({ code: 'SETUP-WRONG002', discordId: DISCORD_ID, rsiCodeToken: freshToken() });
        expect(second.attemptsLeft).toBe(CLAIM_MAX_ATTEMPTS - 2);
        expect(attempts()).toBe(2);
        expect(h.audits.filter(a => a === 'auth.claim_code.fail')).toHaveLength(2);
        // The code itself is still there — a miss never consumes it.
        expect(codeRow()).toBeTruthy();
    });

    it('a stranger locks only themselves: their tenth miss makes them wait, the right code too; the code stays and the founder still claims', async () => {
        seedCode({ code: CODE, created_at: new Date().toISOString() });
        for (let n = 1; n < CLAIM_MAX_ATTEMPTS; n++) {
            const miss = await claimOrg({ code: 'SETUP-WRONG', discordId: STRANGER_ID, rsiCodeToken: strangerToken() });
            expect(miss).toMatchObject({ claimed: false, reason: 'invalid', attemptsLeft: CLAIM_MAX_ATTEMPTS - n });
        }
        const tenth = await claimOrg({ code: 'SETUP-WRONG', discordId: STRANGER_ID, rsiCodeToken: strangerToken() });
        expect(tenth).toEqual({ claimed: false, ok: false, reason: 'throttled', message: CLAIM_REFUSAL_MESSAGES.throttled });
        expect(h.audits).toContain('auth.claim_code.claimant_locked');
        expect(h.audits).toContain('auth.claim_code.repeated_misses');
        const waiting = await claimOrg({ code: CODE, discordId: STRANGER_ID, rsiCodeToken: strangerToken() });
        expect(waiting).toMatchObject({ claimed: false, reason: 'throttled' });
        // The code was never deleted or replaced, and the owner's tally counts every miss.
        expect((codeRow()?.value as { code: string }).code).toBe(CODE);
        expect(attempts()).toBe(CLAIM_MAX_ATTEMPTS);
        // The founder: a full count beside them, their own misses none, their code claims.
        const founder = await claimOrg({ code: CODE, discordId: DISCORD_ID, rsiCodeToken: freshToken() });
        expect(founder).toMatchObject({ claimed: true });
    });

    it('an org-wide tally at any height locks nobody: the founder\'s right code claims', async () => {
        seedCode({ code: CODE, created_at: new Date().toISOString(), failed_attempts: 500 });
        expect(await claimOrg({ code: CODE, discordId: DISCORD_ID, rsiCodeToken: freshToken() })).toMatchObject({ claimed: true });
    });

    it('one network trying codes under fresh identities waits after five misses; the founder on another network still claims', async () => {
        seedCode({ code: CODE, created_at: new Date().toISOString() });
        const NET = '203.0.113.9';
        const fresh = (n: number) => { const id = `5555555555555555${String(n).padStart(2, '0')}`; return { discordId: id, rsiCodeToken: issueRsiVerification(id, ORG).token }; };
        const fromNet = (address: string, p: Record<string, unknown>) => runWithCallerAddress(address, () => claimOrg(p));
        for (let n = 1; n < CLAIM_ADDRESS_MAX_MISSES; n++) {
            const miss = await fromNet(NET, { code: 'SETUP-WRONG', ...fresh(n) });
            expect(miss).toMatchObject({ claimed: false, reason: 'invalid', attemptsLeft: CLAIM_ADDRESS_MAX_MISSES - n });
        }
        const last = await fromNet(NET, { code: 'SETUP-WRONG', ...fresh(CLAIM_ADDRESS_MAX_MISSES) });
        const waitWords = claimAddressThrottledWords(15 * 60 * 1000);
        expect(waitWords).toBe('Too many wrong codes from this network. Try again in 15 minutes.');
        expect(last).toEqual({ claimed: false, ok: false, reason: 'throttled', message: waitWords });
        expect(h.audits).toContain('auth.claim_code.address_locked');
        // The waiting network is refused the right code too, under an identity it never used.
        expect(await fromNet(NET, { code: CODE, ...fresh(90) })).toMatchObject({ claimed: false, reason: 'throttled', message: waitWords });
        expect((codeRow()?.value as { code: string }).code).toBe(CODE);
        // Each stranger's own count is untouched by the network's (one miss each), and the founder elsewhere claims.
        expect(await fromNet('198.51.100.4', { code: CODE, discordId: DISCORD_ID, rsiCodeToken: freshToken() })).toMatchObject({ claimed: true });
    });

    it('an IPv6 network is counted by its /56, as every IP limiter keys it: a new last group, or another /64 of it, is no new count', async () => {
        seedCode({ code: CODE, created_at: new Date().toISOString() });
        const fresh = (n: number) => { const id = `5555555555555555${String(n).padStart(2, '0')}`; return { discordId: id, rsiCodeToken: issueRsiVerification(id, ORG).token }; };
        const fromNet = (address: string, p: Record<string, unknown>) => runWithCallerAddress(address, () => claimOrg(p));
        // Five misses, each from a new address in 2001:db8:1:200::/56 (two /64s of it), each under a fresh identity.
        const inOne56 = ['2001:db8:1:2a0::1', '2001:db8:1:2a0::2', '2001:db8:1:2a0:ffff::3', '2001:db8:1:2ff::4', '2001:db8:1:2ff::5'];
        for (const [i, address] of inOne56.entries()) {
            const miss = await fromNet(address, { code: 'SETUP-WRONG', ...fresh(i + 1) });
            if (i < inOne56.length - 1) expect(miss).toMatchObject({ claimed: false, reason: 'invalid', attemptsLeft: CLAIM_ADDRESS_MAX_MISSES - (i + 1) });
            else expect(miss).toMatchObject({ claimed: false, reason: 'throttled', message: claimAddressThrottledWords(15 * 60 * 1000) });
        }
        // The right code from a sixth address in the same /56, under an identity it never used, waits too.
        expect(await fromNet('2001:db8:1:2c3::ff', { code: CODE, ...fresh(90) })).toMatchObject({ claimed: false, reason: 'throttled' });
        // The next /56 over is another network: its claimant is not shut out.
        expect(await fromNet('2001:db8:1:300::1', { code: CODE, discordId: DISCORD_ID, rsiCodeToken: freshToken() })).toMatchObject({ claimed: true });
    });

    // Claims sent together from one address all passed the address read before any of them was counted. The address is read again
    // with no await before the compare, and its verdict decides even when the claimant's own compare matched. Mutation-proved:
    // dropping the second read (six compare, the right code claims; this case red).
    it('a burst from one address under fresh identities: five compare, the rest wait, the right code inside the burst too', async () => {
        seedCode({ code: CODE, created_at: new Date().toISOString() });
        const NET = '203.0.113.77';
        const fresh = (n: number) => { const id = `5555555555555555${String(n).padStart(2, '0')}`; return { discordId: id, rsiCodeToken: issueRsiVerification(id, ORG).token }; };
        const fromNet = (address: string, p: Record<string, unknown>) => runWithCallerAddress(address, () => claimOrg(p));
        const burst = [1, 2, 3, 4, 5, 6].map((n) => fromNet(NET, { code: `SETUP-WRONG${n}`, ...fresh(n) }));
        burst.push(fromNet(NET, { code: CODE, ...fresh(7) }));
        const outs = await Promise.all(burst);
        // Five compares (each a counted miss), no more: the sixth wrong code and the right code wait without a compare.
        expect(h.audits.filter((e) => e === 'auth.claim_code.fail')).toHaveLength(CLAIM_ADDRESS_MAX_MISSES);
        expect(attempts()).toBe(CLAIM_ADDRESS_MAX_MISSES);
        expect(outs.slice(0, 4).map((o) => o.reason)).toEqual(['invalid', 'invalid', 'invalid', 'invalid']);
        expect(outs.slice(4).every((o) => o.reason === 'throttled' && o.message === claimAddressThrottledWords(15 * 60 * 1000))).toBe(true);
        expect(outs[6]).toMatchObject({ claimed: false, reason: 'throttled' });
        expect((codeRow()?.value as { code: string }).code).toBe(CODE);
        // A single claim from a fresh address: as today.
        expect(await fromNet('198.51.100.9', { code: CODE, discordId: DISCORD_ID, rsiCodeToken: freshToken() })).toMatchObject({ claimed: true });
    });

    it('a signed-in claim from a waiting network is refused in the network words', async () => {
        seedCode({ code: CODE, created_at: new Date().toISOString() });
        const NET = '203.0.113.10';
        for (let n = 1; n <= CLAIM_ADDRESS_MAX_MISSES; n++) {
            const id = `6666666666666666${String(n).padStart(2, '0')}`;
            await runWithCallerAddress(NET, () => claimOrg({ code: 'SETUP-WRONG', discordId: id, rsiCodeToken: issueRsiVerification(id, ORG).token }));
        }
        h.rows.users = [{ id: 41, organization_id: ORG, discord_id: '777777777777777777', role_id: 5 }];
        await expect(runWithCallerAddress(NET, () => authedClaim(41, CODE))).rejects.toThrow(claimAddressThrottledWords(15 * 60 * 1000));
    });

    it('expired: the code is cleared and the reason says so', async () => {
        seedCode({ code: CODE, created_at: new Date(Date.now() - 100 * 60 * 60 * 1000).toISOString() });
        const out = await claimOrg({ code: CODE, discordId: DISCORD_ID, rsiCodeToken: freshToken() });
        expect(out).toEqual({ claimed: false, ok: false, reason: 'expired', message: CLAIM_REFUSAL_MESSAGES.expired });
        expect(out.message).toMatch(/expired/i);
        expect(codeRow()).toBeUndefined();
        expect(h.audits).toContain('auth.claim_code.expired');
    });

    it('used: the loser of a simultaneous claim is told so, and nothing is issued to them', async () => {
        seedCode({ code: CODE, created_at: new Date().toISOString() });
        h.beforeSettingsDelete = () => { h.rows.settings = []; };
        const out = await claimOrg({ code: CODE, discordId: DISCORD_ID, rsiCodeToken: freshToken() });
        expect(out).toEqual({ claimed: false, ok: false, reason: 'used', message: CLAIM_REFUSAL_MESSAGES.used });
        expect(out.message).toMatch(/already been used/i);
        expect(out.adminSetupToken).toBeUndefined();
        expect(h.audits).toContain('auth.claim_code.race');
        expect(h.setupWrites).toEqual([]);
    });

    it('none: no code row and an admin already exists', async () => {
        seedCode(null, [{ id: 1, organization_id: ORG, role_id: 99, deleted_at: null }]);
        const out = await claimOrg({ code: CODE, discordId: DISCORD_ID, rsiCodeToken: freshToken() });
        expect(out).toEqual({ claimed: false, ok: false, reason: 'none', message: CLAIM_REFUSAL_MESSAGES.none });
    });

    it('no code row and no admin: none, and no claim makes a code', async () => {
        seedCode(null);
        const out = await claimOrg({ code: CODE, discordId: DISCORD_ID, rsiCodeToken: freshToken() });
        expect(out).toEqual({ claimed: false, ok: false, reason: 'none', message: CLAIM_REFUSAL_MESSAGES.none });
        expect(codeRow()).toBeUndefined();
    });
    // "One vocabulary" with org:claim is pinned where it can fail: the org:claim
    // describe below throws each CLAIM_REFUSAL_MESSAGES value verbatim.
});

// -----------------------------------------------------------------------------
// Success
// -----------------------------------------------------------------------------
describe('auth:claim_org — success', () => {
    it('is case-insensitive and trims: the card promised it', async () => {
        seedCode({ code: CODE, created_at: new Date().toISOString() });
        const out = await claimOrg({ code: '  setup-deadbeef ', discordId: DISCORD_ID, rsiCodeToken: freshToken() });
        expect(out.claimed).toBe(true);
        expect(codeRow()).toBeUndefined();
    });

    it('hands back an adminSetupToken bound to THIS org and the token’s identity', async () => {
        seedCode({ code: CODE, created_at: new Date().toISOString() });
        const out = await claimOrg({ code: CODE, discordId: DISCORD_ID, rsiCodeToken: freshToken() });
        expect(out.claimed).toBe(true);
        const setup = verifyAdminSetupToken(out.adminSetupToken);
        expect(setup).toMatchObject({ purpose: 'admin_setup', organizationId: ORG, discordId: DISCORD_ID });
    });

    it('a fresh org (no members): setup is STARTED with fresh:true, and fleet/intel are recorded OFF', async () => {
        seedCode({ code: CODE, created_at: new Date().toISOString() });
        const out = await claimOrg({ code: CODE, discordId: DISCORD_ID, rsiCodeToken: freshToken() });
        expect(out).toMatchObject({ claimed: true, fresh: true });
        // startSetupState, org-scoped, with a literal boolean — the fresh row it writes
        // (exactly { startedAt, fresh }) is pinned in tests/setupState.test.ts.
        expect(h.setupWrites).toEqual([{ organizationId: ORG, fresh: true }]);
        expect(h.featureWrites).toEqual([{ patch: { fleet: { enabled: false }, intel: { enabled: false } }, organizationId: ORG }]);
    });

    it('One failed write of the starting switches is tried once more, and they are written', async () => {
        seedCode({ code: CODE, created_at: new Date().toISOString() });
        h.seedThrows = 1;
        const out = await claimOrg({ code: CODE, discordId: DISCORD_ID, rsiCodeToken: freshToken() });
        expect(out).toMatchObject({ claimed: true, fresh: true });
        expect(h.featureWrites).toEqual([{ patch: { fleet: { enabled: false }, intel: { enabled: false } }, organizationId: ORG }]);
    });

    it('The write failing twice is logged by our label and code alone, and the claim answers as today', async () => {
        seedCode({ code: CODE, created_at: new Date().toISOString() });
        h.seedThrows = 2;
        const out = await claimOrg({ code: CODE, discordId: DISCORD_ID, rsiCodeToken: freshToken() });
        expect(out).toMatchObject({ claimed: true, fresh: true });
        expect(h.featureWrites).toEqual([]);
        const seedLines = h.lines.filter((l) => l.msg === 'fresh-org feature seed failed after a successful claim');
        expect(seedLines.map((l) => l.fields)).toEqual([
            { organizationId: ORG, go: 1, code: null },
            { organizationId: ORG, go: 2, code: null },
        ]);
    });

    it('an org with a member already (an import, a prior client) is NOT fresh: nothing is seeded', async () => {
        seedCode({ code: CODE, created_at: new Date().toISOString() }, [{ id: 5, organization_id: ORG, role_id: 1, deleted_at: null }]);
        const out = await claimOrg({ code: CODE, discordId: DISCORD_ID, rsiCodeToken: freshToken() });
        expect(out).toMatchObject({ claimed: true, fresh: false });
        expect(h.setupWrites).toEqual([{ organizationId: ORG, fresh: false }]);
        expect(h.featureWrites).toEqual([]);
    });

    it('a soft-deleted member does not count: the org is still fresh', async () => {
        seedCode({ code: CODE, created_at: new Date().toISOString() }, [{ id: 5, organization_id: ORG, role_id: 1, deleted_at: '2026-01-01T00:00:00.000Z' }]);
        const out = await claimOrg({ code: CODE, discordId: DISCORD_ID, rsiCodeToken: freshToken() });
        expect(out.fresh).toBe(true);
    });

    it('a setup-state write failure never refuses the claimant (the code is already consumed)', async () => {
        seedCode({ code: CODE, created_at: new Date().toISOString() });
        h.setupWriteThrows = true;
        const out = await claimOrg({ code: CODE, discordId: DISCORD_ID, rsiCodeToken: freshToken() });
        expect(out.claimed).toBe(true);
        expect(typeof out.adminSetupToken).toBe('string');
    });

    it('a re-submitted code after success is `none`, never a second token', async () => {
        seedCode({ code: CODE, created_at: new Date().toISOString() });
        await claimOrg({ code: CODE, discordId: DISCORD_ID, rsiCodeToken: freshToken() });
        const again = await claimOrg({ code: CODE, discordId: DISCORD_ID, rsiCodeToken: freshToken() });
        expect(again.claimed).toBe(false);
        expect(again.adminSetupToken).toBeUndefined();
    });
});

// -----------------------------------------------------------------------------
// org:claim — the authed path keeps its words
// -----------------------------------------------------------------------------
describe('org:claim — unchanged messages, plus setupState.startedAt (fresh: false)', () => {
    const seedAuthed = (value: Record<string, unknown>) => {
        h.rows = {
            users: [{ id: 5, organization_id: ORG, role_id: 1, deleted_at: null }],
            role_permissions: [{ role_id: 99, permission_id: 1 }],
            settings: [{ organization_id: ORG, key: 'admin_setup_code', value }],
        };
    };

    it('throws the verbatim refusals', async () => {
        seedAuthed({ code: CODE, created_at: new Date().toISOString() });
        await expect(authedClaim(5, 'SETUP-WRONG')).rejects.toThrow('Invalid Claim Code.');
        // Misses are the claimant's: nine more, then the tenth makes them wait.
        for (let n = 2; n < 10; n++) await expect(authedClaim(5, 'SETUP-WRONG')).rejects.toThrow('Invalid Claim Code.');
        await expect(authedClaim(5, 'SETUP-WRONG')).rejects.toThrow(/Too many wrong codes from this account/);
        await expect(authedClaim(5, CODE)).rejects.toThrow(/Too many wrong codes from this account/);
        _resetClaimGuesses();
        seedAuthed({ code: CODE, created_at: new Date(Date.now() - 100 * 60 * 60 * 1000).toISOString() });
        await expect(authedClaim(5, CODE)).rejects.toThrow(/This setup code has expired/);
        seedAuthed({ code: CODE, created_at: new Date().toISOString() });
        h.beforeSettingsDelete = () => { h.rows.settings = []; };
        await expect(authedClaim(5, CODE)).rejects.toThrow(/already been used/);
        h.rows.settings = [];
        await expect(authedClaim(5, CODE)).rejects.toThrow(/There is no setup code right now/);
        h.rows.settings = [];
        h.rows.users.push({ id: 6, organization_id: ORG, role_id: 99, deleted_at: null }); // an admin exists → no regeneration
        await expect(authedClaim(5, CODE)).rejects.toThrow(/There is no setup code right now/);
        expect(h.promotions).toEqual([]);
        expect(h.setupWrites).toEqual([]);
    });

    it('normalises the code like the wizard step does', async () => {
        seedAuthed({ code: CODE, created_at: new Date().toISOString() });
        await expect(authedClaim(5, ' setup-deadbeef ')).resolves.toEqual({ success: true });
        expect(h.promotions).toEqual([5]);
    });

    it('on success STARTS setupState with fresh:false and seeds nothing', async () => {
        seedAuthed({ code: CODE, created_at: new Date().toISOString() });
        await expect(authedClaim(5, CODE)).resolves.toEqual({ success: true });
        expect(h.setupWrites).toEqual([{ organizationId: ORG, fresh: false }]);
        expect(h.featureWrites).toEqual([]);
    });

    it('the setup-state write is best-effort here too', async () => {
        seedAuthed({ code: CODE, created_at: new Date().toISOString() });
        h.setupWriteThrows = true;
        await expect(authedClaim(5, CODE)).resolves.toEqual({ success: true });
        expect(h.promotions).toEqual([5]);
    });
});

// -----------------------------------------------------------------------------
// The callback no longer claims
// -----------------------------------------------------------------------------
describe('auth:discord_callback — the admin_setup OAuth-state branch is gone', () => {
    it('the callback source neither parses an admin_setup state nor validates a claim code', async () => {
        const { readFileSync } = await import('node:fs');
        const { join } = await import('node:path');
        const src = readFileSync(join(process.cwd(), 'api/actions/auth.ts'), 'utf8')
            .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n\r]*/g, '');
        const callback = src.slice(src.indexOf("'auth:discord_callback'"), src.indexOf("'auth:check_rsi'"));
        expect(callback.length).toBeGreaterThan(500);
        expect(callback).not.toMatch(/startsWith\(\s*['"]admin_setup:/);
        expect(callback).not.toMatch(/validateClaimCode\(/);
        expect(callback).not.toMatch(/signAdminSetupToken\(/);
        expect(callback).toMatch(/isAdminSetup:\s*false/);
        // The one place that mints the admin token is the claim step.
        const claimStep = src.slice(src.indexOf("'auth:claim_org'"), src.indexOf("'auth:finalize_setup'"));
        expect(claimStep).toMatch(/signAdminSetupToken\(orgId, rsi\.discordId\)/);
    });
});
