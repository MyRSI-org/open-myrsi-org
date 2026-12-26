// Closing the site, signing everyone out, the balances and the health of the server: the Admin role's, whatever else a member holds.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const w = vi.hoisted(() => ({ settings: {} as Record<string, unknown>, origin: 'fresh', wrote: [] as unknown[], audit: [] as Array<Record<string, unknown>>, ended: [] as string[], signedOut: null as string | null, noTime: false, drift: [] as unknown[], dbDown: false, open: false as unknown, tests: {} as Record<string, unknown> }));
vi.mock('../lib/supabaseServer', () => ({
    supabase: { rpc: async (f: string) => (f === 'open_to_visitors' && !w.dbDown ? { data: w.open, error: null } : { data: null, error: { code: '42883' } }), from: (table: string) => {
        const eq: Record<string, unknown> = {};
        const q: Record<string, unknown> = {
            select: () => q, is: () => q, order: () => q, eq: (c: string, v: unknown) => { eq[c] = v; return q; },
            limit: async () => (w.dbDown ? { data: null, error: { code: '08006' } } : { data: [], error: null }),
            maybeSingle: async () => {
                if (table === 'users') return { data: { role_id: eq.id === 1 ? 'admin' : 'other' }, error: null };
                if (w.dbDown) return { data: null, error: { code: '08006', message: 'connection to 10.0.0.4 refused' } };
                return { data: table === 'settings' ? { value: '16.0.10-open' } : { id: 'x' }, error: null };
            },
        };
        return q;
    } },
    handleSupabaseError: () => undefined,
}));
vi.mock('../lib/db/clearanceGrant', () => ({ holdsSystemAdminRole: async (_org: string, role: unknown) => role === 'admin' }));
vi.mock('../lib/audit', async (real) => ({ ...(await real<typeof import('../lib/audit')>()), securityAudit: (f: Record<string, unknown>) => { w.audit.push(f); } }));
vi.mock('../lib/live/recheck', () => ({ closeHeldStreams: async () => { w.ended.push('held'); }, endStreamsSignedBefore: () => { w.ended.push('signed'); } }));
vi.mock('../lib/connectionKeys', () => ({ testOf: async (id: string) => { const t = w.tests[id]; if (t instanceof Error) throw t; return t ?? { ok: true, words: 'Fine.' }; } }));
vi.mock('../lib/db/platform', async (real) => ({
    projectCronHealth: (await real<typeof import('../lib/db/platform')>()).projectCronHealth,
    readPlatformSettingsUncached: async () => ({ settings: w.settings, origin: w.origin }),
    writePlatformSettingsTogether: async (s: Record<string, unknown>) => { w.wrote.push(s); Object.assign(w.settings, s); },
    writeForceLogout: async (at: string) => { if (w.noTime) throw new Error('no'); w.signedOut = at; },
    listTreasuryDrift: async () => ({ rows: w.drift, total: w.drift.length }),
    recomputeTreasuryBalance: async (_o: string, _a: unknown, stored: unknown) => { if (stored !== 5) throw new Error('The balance changed since it was checked. Read it again.'); return { outcome: 'recomputed' }; },
}));

const { closedState, closeSite, driftedAccounts, openSite, repairBalance, signEveryoneOut } = await import('../lib/upkeep');
const { serverHealth } = await import('../lib/serverHealth');
const { SHUT_LINES } = await import('../lib/openToVisitors');
const { UPKEEP_ACTION_NAMES } = await import('../api/actions/upkeep');
const { CLIENT_DENIED_ACTIONS, fullPermissionMap } = await import('../api/services');
const { THE_ORG_ID } = await import('../lib/installation');
const { FAKE_SECRET } = await import('./helpers/supabaseKeyFixtures');
const ADMIN = 1, OTHER = 2;
beforeEach(() => { Object.assign(w, { settings: {}, origin: 'fresh', wrote: [], audit: [], ended: [], signedOut: null, noTime: false, drift: [], dbDown: false, open: false, tests: {} }); });

describe('who may', () => {
    it('each stands behind the permission that sets permissions, and is refused to a client by name', () => {
        expect(UPKEEP_ACTION_NAMES).toHaveLength(7);
        for (const a of UPKEEP_ACTION_NAMES) { expect(fullPermissionMap[a], a).toBe('admin:config:roles'); expect([...CLIENT_DENIED_ACTIONS], a).toContain(a); }
    });
    it('without the Admin role every one of them is refused and nothing is written', async () => {
        for (const act of [closedState, (u: number) => closeSite(u, 'Back soon.'), openSite, signEveryoneOut, driftedAccounts, (u: number) => repairBalance(u, 1, 5, 6), serverHealth]) {
            await expect(act(OTHER)).rejects.toMatchObject({ httpStatus: 403, message: 'Only someone with the Admin role can do this.' });
        }
        expect([w.wrote, w.signedOut, w.ended]).toEqual([[], null, []]);
    });
});

describe('closing the site', () => {
    it('closes it with the words given, ends what is open, and keeps the hour it began when the words change', async () => {
        const shut = await closeSite(ADMIN, 'Back at nine.');
        expect(shut).toMatchObject({ closed: true, message: 'Back at nine.' });
        expect(w.ended).toContain('held');
        expect((await closeSite(ADMIN, 'Back at ten.')).since).toBe(shut.since);
        expect(await closedState(ADMIN)).toMatchObject({ closed: true, message: 'Back at ten.' });
        expect(await openSite(ADMIN)).toMatchObject({ closed: false });
        expect(w.audit.map((a) => a.event)).toEqual(['upkeep.closed', 'upkeep.closed', 'upkeep.opened']);
        expect(JSON.stringify(w.audit)).not.toContain('Back at');
    });
    it('writes nothing over settings it could not read, and refuses a message that is too long', async () => {
        w.origin = 'stale';
        await expect(closeSite(ADMIN, 'Back soon.')).rejects.toThrow('could not be read');
        w.origin = 'fresh';
        await expect(closeSite(ADMIN, 'x'.repeat(5_000))).rejects.toThrow();
        expect(w.wrote).toEqual([]);
    });
});

it('signing everyone out: every session from before now, or nobody and it says so', async () => {
    w.noTime = true;
    await expect(signEveryoneOut(ADMIN)).rejects.toThrow('Nobody was signed out');
    expect(w.ended).toEqual([]);
    w.noTime = false;
    expect((await signEveryoneOut(ADMIN)).signedOutBefore).toBe(w.signedOut);
    expect(w.ended).toEqual(['signed']);
});

it('a balance is put right only against what was read, and the refusal is in words', async () => {
    w.drift = [{ organizationId: THE_ORG_ID, accountId: 4, accountName: 'Main', cached: 5, computed: 6, seenAt: 't' }, { organizationId: 'elsewhere', accountId: 9, accountName: 'X', cached: 1, computed: 2, seenAt: 't' }];
    expect((await driftedAccounts(ADMIN)).accounts).toEqual([{ accountId: 4, name: 'Main', stored: 5, booked: 6, seenAt: 't' }]);
    expect(await repairBalance(ADMIN, 4, 5, 6)).toEqual({ outcome: 'recomputed' });
    await expect(repairBalance(ADMIN, 4, 7, 6)).rejects.toThrow('Read it again');
});

describe('the health of the server', () => {
    beforeEach(() => { for (const [k, v] of Object.entries({ JWT_SECRET: 'hU3nW8eR1tY6iO9pB4vC7xM2qK5zJ0dF', APP_URL: 'https://ops.example.org', SESSION_COOKIE_SECURE: '', SUPABASE_ANON_KEY: '' })) vi.stubEnv(k, v); });
    afterEach(() => vi.unstubAllEnvs());
    const line = async (id: string) => (await serverHealth(ADMIN)).lines.find((l) => l.id === id);
    it('what is not set up is no fault; what fails says so without the reason a visitor could use', async () => {
        w.tests = { discord: { ok: false, off: true, words: 'The bot is not set up.' }, livekit: { ok: false, words: 'LiveKit did not answer.' }, starcomms: new Error('secret-shard.example') };
        expect(await line('discord')).toMatchObject({ state: 'off' });
        expect(await line('livekit')).toMatchObject({ state: 'bad' });
        expect(await line('starcomms')).toEqual({ id: 'starcomms', state: 'unknown', words: 'This could not be checked.' });
        expect(await line('version')).toMatchObject({ state: 'ok', words: expect.stringContaining('Database 16.0.10.') });
        w.dbDown = true;
        const down = await serverHealth(ADMIN);
        expect(down.lines.find((l) => l.id === 'database')).toEqual({ id: 'database', state: 'bad', words: 'The database is not answering.' });
        expect(JSON.stringify(down)).not.toMatch(/10\.0\.0\.4|secret-shard/);
    });
    it('a session key somebody could guess is red, and says how to make a better one, never the key', async () => {
        expect(await line('session')).toMatchObject({ state: 'ok' });
        for (const weak of ['eighteen-characters', 'ab'.repeat(20), 'our-org-password-for-everybody-2026']) {
            vi.stubEnv('JWT_SECRET', weak);
            const told = await line('session');
            expect(told, weak).toMatchObject({ state: 'bad', words: expect.stringContaining('openssl rand -hex 32') });
            expect(told!.words).not.toContain(weak);
        }
    });
    it('a database that strangers can reach is red, with the lines that shut it; one that could not be asked is not called shut', async () => {
        expect(await line('visitors')).toBeUndefined();
        w.open = true;
        expect(await line('visitors')).toMatchObject({ state: 'bad', words: expect.stringContaining(`press Run: ${SHUT_LINES}`) });
        w.open = null;
        expect(await line('visitors')).toEqual({ id: 'visitors', state: 'unknown', words: 'This could not be checked.' });
    });
    it('unprotected cookies and a secret key that was sent to browsers have a line only while there is something to do', async () => {
        expect([await line('cookies'), await line('browserKey')]).toEqual([undefined, undefined]);
        vi.stubEnv('NODE_ENV', 'production'); vi.stubEnv('APP_URL', 'http://ops.example.org'); vi.stubEnv('SUPABASE_ANON_KEY', FAKE_SECRET);
        expect(await line('cookies')).toMatchObject({ state: 'bad', words: expect.stringContaining('https') });
        expect(await line('browserKey')).toMatchObject({ state: 'bad', words: expect.stringMatching(/every visitor[^]*make a new secret key[^]*turn off the legacy keys/i) });
        expect(JSON.stringify(await serverHealth(ADMIN))).not.toContain(FAKE_SECRET);
    });
});
