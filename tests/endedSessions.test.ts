import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { FakePostgrest } from './helpers/fakePostgrest';

// =============================================================================
// What this process has heard of ended sessions (lib/endedSessions.ts), which the request allowance asks before it counts a
// session on its member (over the real server.ts: tests/requestAllowance.test.ts). The marks: one a member, forward only, kept
// as long as a session lives, bounded. Who tells it: the sign-out and the revoke after the row's stamp (a delete's is in
// tests/deleteUserForgetsSettings.test.ts), the platform ban for every row of the account, every read of a session's member, and
// the server's start, which a close holds. A new writer of the column fails the last case until it is driven.
//
// Mutation-proved.
// =============================================================================

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER_ORG = '22222222-2222-4222-8222-222222222222';
const DAY = 24 * 60 * 60 * 1000;
const ROOT = process.cwd();
/** The platform ban reached v16 beside this: its case runs wherever the file is, and the last case holds that it has one. */
const PLATFORM_BANS = 'lib/db/platformBans.ts';
const platformBansHere = existsSync(path.join(ROOT, PLATFORM_BANS));
const h = vi.hoisted(() => ({
    fake: null as unknown as FakePostgrest, user: null as unknown, writeFails: false,
    /** How long a write takes to land, and who is told a table is asked for. */
    writeTakes: 0, touched: null as ((table: string) => void) | null,
}));

vi.mock('../lib/supabaseServer', async (importOriginal) => {
    const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
    h.fake = makeFakePostgrest();
    const from = h.fake.supabase.from.bind(h.fake.supabase);
    const supabase = {
        ...h.fake.supabase,
        from: (table: string) => {
            h.touched?.(table);
            const b = from(table) as { update: (p: unknown) => Record<string, unknown> };
            const update = b.update;
            b.update = (p) => {
                const c = update(p);
                if (h.writeTakes) vi.setSystemTime(Date.now() + h.writeTakes);
                if (h.writeFails) c.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '57014', message: 'canceled' } }).then(ok);
                return c;
            };
            return b;
        },
    };
    return { ...(await importOriginal<object>()), supabase };
});
vi.mock('../lib/db', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db')>()),
    getUserById: async () => {
        if (h.user instanceof Error) throw h.user;
        return h.user;
    },
}));

const { noteSessionsEnded, sessionsEndedBefore, sessionsEndedCount, SESSIONS_ENDED_KEPT_MS, SESSIONS_ENDED_MAX } = await import('../lib/endedSessions');
const { signToken, verifyToken, tokenIssuedAt } = await import('../lib/auth');
const { cache } = await import('../lib/cache');
const { revokeUserSessions, learnEndedSessions } = await import('../lib/db/users');
const { sessionMember } = await import('../lib/live/admit');

let next = 1_000;
const member = () => ++next;
const iso = (ms: number) => new Date(ms).toISOString();

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-25T12:00:00Z') });
    h.fake.reset();
    h.user = null;
    h.writeFails = false;
    h.writeTakes = 0;
    h.touched = null;
    cache.invalidate('platform_settings');
});
afterEach(() => { vi.useRealTimers(); });

describe('the marks', () => {
    it('none is heard of a member until someone says so; a database time reads as the doors compare it', () => {
        const id = member();
        expect(sessionsEndedBefore(id)).toBeNull();
        noteSessionsEnded(id, '2026-11-25T11:00:00.12+00:00');
        expect(sessionsEndedBefore(id)).toBe('2026-11-25T11:00:00.120Z');
        expect(sessionsEndedBefore(member())).toBeNull();
    });

    it('a mark only moves forward: a read begun before the stamp never undoes it', () => {
        const id = member();
        noteSessionsEnded(id, iso(Date.now() - 1_000));
        noteSessionsEnded(id, iso(Date.now() - 5_000));
        noteSessionsEnded(id, null);
        expect(sessionsEndedBefore(id)).toBe(iso(Date.now() - 1_000));
        noteSessionsEnded(id, iso(Date.now()));
        expect(sessionsEndedBefore(id)).toBe(iso(Date.now()));
    });

    it.each([[null], [undefined], [''], ['junk']])('%j says nothing', (before) => {
        const id = member();
        noteSessionsEnded(id, before);
        expect(sessionsEndedBefore(id)).toBeNull();
    });

    it('is kept exactly as long as a session lives, and one older than any live session is not kept at all', () => {
        const session = verifyToken(signToken({ userId: 1, memberCreatedAt: '2026-01-01T00:00:00+00:00' }));
        expect(session && session.exp - tokenIssuedAt(session).getTime()).toBe(SESSIONS_ENDED_KEPT_MS);
        expect(session?.exp).toBe(Date.now() + SESSIONS_ENDED_KEPT_MS);
        const [old, young] = [member(), member()];
        noteSessionsEnded(old, iso(Date.now() - SESSIONS_ENDED_KEPT_MS - 1));
        noteSessionsEnded(young, iso(Date.now() - SESSIONS_ENDED_KEPT_MS));
        expect([sessionsEndedBefore(old), sessionsEndedBefore(young)]).toEqual([null, iso(Date.now() - SESSIONS_ENDED_KEPT_MS)]);
        // Let go within the hour of the next one heard.
        vi.setSystemTime(Date.now() + 8 * DAY);
        noteSessionsEnded(member(), iso(Date.now()));
        expect(sessionsEndedBefore(young)).toBeNull();
        expect(sessionsEndedCount()).toBe(1);
    });

    it('is bounded: past the most it holds, the one heard longest ago goes', () => {
        const first = member();
        const second = member();
        noteSessionsEnded(first, iso(Date.now()));
        noteSessionsEnded(second, iso(Date.now()));
        // Heard again: no longer the oldest.
        noteSessionsEnded(first, iso(Date.now() + 1));
        for (let i = sessionsEndedCount(); i < SESSIONS_ENDED_MAX; i++) noteSessionsEnded(member(), iso(Date.now()));
        expect(sessionsEndedCount()).toBe(SESSIONS_ENDED_MAX);
        for (let i = 0; i < 5 && sessionsEndedBefore(second) !== null; i++) noteSessionsEnded(member(), iso(Date.now()));
        expect(sessionsEndedCount()).toBe(SESSIONS_ENDED_MAX);
        expect(sessionsEndedBefore(second)).toBeNull();
        expect(sessionsEndedBefore(first)).toBe(iso(Date.now() + 1));
        expect(sessionsEndedBefore(next)).toBe(iso(Date.now()));
    });
});

describe('who tells it', () => {
    it('a sign-out and a revoke, with the stamp the row holds', async () => {
        const [id, other] = [member(), member()];
        h.fake.tables.users = [{ id, organization_id: ORG, tokens_valid_from: null }, { id: other, organization_id: ORG, tokens_valid_from: null }];
        await revokeUserSessions(id, ORG);
        expect(h.fake.tables.users[0].tokens_valid_from).toBe(iso(Date.now()));
        expect(sessionsEndedBefore(id)).toBe(iso(Date.now()));
        expect(sessionsEndedBefore(other)).toBeNull();
    });

    it('never one that did not land: a member of another org, a failed write', async () => {
        const id = member();
        h.fake.tables.users = [{ id, organization_id: OTHER_ORG, tokens_valid_from: null }];
        await expect(revokeUserSessions(id, ORG)).rejects.toThrow('User not found in this organization');
        h.writeFails = true;
        await expect(revokeUserSessions(id, OTHER_ORG)).rejects.toThrow();
        expect(sessionsEndedBefore(id)).toBeNull();
    });

    it.skipIf(!platformBansHere)('a platform ban, every row of the account, each before anything else is done to it; never one that did not land', async () => {
        const module = '../lib/db/platformBans';
        const { endSessionsOfDiscordId } = await import(/* @vite-ignore */ module) as { endSessionsOfDiscordId: (discordId: string) => Promise<unknown> };
        const [theirs, elsewhere, orgless, other, failed] = [member(), member(), member(), member(), member()];
        const row = (id: number, organization_id: string | null, discord_id: string) => ({ id, organization_id, discord_id, tokens_valid_from: null });
        h.fake.tables.users = [
            row(theirs, ORG, '300000000000000001'), row(elsewhere, OTHER_ORG, '300000000000000001'), row(orgless, null, '300000000000000001'),
            row(other, ORG, '300000000000000002'), row(failed, ORG, '300000000000000003'),
        ];
        const stamp = iso(Date.now());
        h.writeTakes = 1_000;
        const heard: Array<Array<string | null>> = [];
        h.touched = (table) => { if (table === 'push_subscriptions') heard.push([theirs, elsewhere, orgless].map(sessionsEndedBefore)); };
        await endSessionsOfDiscordId('300000000000000001');
        // The stamp the rows hold, and each is told before its own devices are dropped.
        expect(h.fake.tables.users.map((u) => u.tokens_valid_from)).toEqual([stamp, stamp, stamp, null, null]);
        expect(heard.map((marks, i) => marks[i])).toEqual([stamp, stamp, stamp]);
        expect(sessionsEndedBefore(other)).toBeNull();

        h.writeFails = true;
        await expect(endSessionsOfDiscordId('300000000000000003')).rejects.toThrow();
        expect(sessionsEndedBefore(failed)).toBeNull();
    });

    it('every read of a session\'s member: their row\'s mark, or that they are gone; a failed read says nothing', async () => {
        const [marked, plain, gone, unread] = [member(), member(), member(), member()];
        const read = (userId: number) => sessionMember(signToken({ userId, memberCreatedAt: '2026-01-01T00:00:00+00:00' }));
        h.user = { id: marked, tokensValidFrom: '2026-11-25T10:00:00+00:00' };
        expect((await read(marked)).kind).toBe('member');
        h.user = { id: plain, tokensValidFrom: null };
        expect((await read(plain)).kind).toBe('member');
        h.user = null;
        expect((await read(gone)).kind).toBe('gone');
        h.user = new Error('down');
        await expect(read(unread)).rejects.toThrow('down');
        expect([marked, plain, gone, unread].map(sessionsEndedBefore)).toEqual(['2026-11-25T10:00:00.000Z', null, iso(Date.now()), null]);
    });

    // A live member the read cannot see for a moment (no role; the read joins it) was marked gone, and their session counted on
    // the address after their row read again. That mark is undone then; one their row or a writer of the cut-off says is kept.
    it("a member read as gone, then read again: the mark heard only from the unread row is undone; the row's own is kept", async () => {
        const [blinked, revoked] = [member(), member()];
        const read = (userId: number) => sessionMember(signToken({ userId, memberCreatedAt: '2026-01-01T00:00:00+00:00' }));
        h.user = null;
        expect((await read(blinked)).kind).toBe('gone');
        expect((await read(revoked)).kind).toBe('gone');
        expect([blinked, revoked].map(sessionsEndedBefore)).toEqual([iso(Date.now()), iso(Date.now())]);
        vi.setSystemTime(Date.now() + 60_000);
        h.user = { id: blinked, tokensValidFrom: null };
        expect((await read(blinked)).kind).toBe('member');
        h.user = { id: revoked, tokensValidFrom: '2026-11-25T11:00:00+00:00' };
        expect((await read(revoked)).kind).toBe('member');
        expect([blinked, revoked].map(sessionsEndedBefore)).toEqual([null, '2026-11-25T11:00:00.000Z']);
    });

    it("a writer's mark after an unread one is never undone by a read", async () => {
        const id = member();
        const read = (userId: number) => sessionMember(signToken({ userId, memberCreatedAt: '2026-01-01T00:00:00+00:00' }));
        h.user = null;
        await read(id);
        vi.setSystemTime(Date.now() + 60_000);
        noteSessionsEnded(id, iso(Date.now()));
        const written = iso(Date.now());
        h.user = { id, tokensValidFrom: null };
        await read(id);
        expect(sessionsEndedBefore(id)).toBe(written);
    });

    it('nothing is heard of a token that is not ours', async () => {
        const id = member();
        const held = sessionsEndedCount();
        const [payload] = signToken({ userId: id, memberCreatedAt: '2026-01-01T00:00:00+00:00' }).split('.');
        expect((await sessionMember(`${payload}.${'0'.repeat(64)}`)).kind).toBe('refused');
        expect((await sessionMember(undefined)).kind).toBe('none');
        expect([sessionsEndedBefore(id), sessionsEndedCount()]).toEqual([null, held]);
    });

    it('the server\'s start: the week\'s marks whole, once a process; a close holds it and a failed read is asked again', async () => {
        const base = 500_000;
        const rows = Array.from({ length: 2_300 }, (_, i) => ({ id: base + i, organization_id: i % 2 ? ORG : OTHER_ORG, tokens_valid_from: iso(Date.now() - (i + 1) * 1_000), name: 'kept out' }));
        const old = { id: base - 1, organization_id: ORG, tokens_valid_from: iso(Date.now() - 8 * DAY) };
        const never = { id: base - 2, organization_id: ORG, tokens_valid_from: null };
        const reads = () => h.fake.calls.filter((c) => c.table === 'users');
        const seed = (settings: Array<Record<string, unknown>>) => {
            h.fake.reset();
            cache.invalidate('platform_settings');
            h.fake.tables = { users: [never, old, ...rows], platform_settings: settings };
        };

        // A closed boot reads the settings and no other table.
        seed([{ key: 'maintenance_mode', value: true }]);
        await learnEndedSessions();
        expect(reads()).toEqual([]);

        // A page that fails: nothing is taken for the whole, and it is asked again.
        seed([]);
        h.fake.failOn('users', 2);
        await expect(learnEndedSessions()).resolves.toBeUndefined();
        expect(sessionsEndedBefore(base)).toBeNull();

        seed([]);
        h.fake.project = true;
        await learnEndedSessions();
        expect(rows.map((r) => sessionsEndedBefore(r.id))).toEqual(rows.map((r) => r.tokens_valid_from));
        expect([sessionsEndedBefore(old.id), sessionsEndedBefore(never.id)]).toEqual([null, null]);
        // Ids and times alone.
        expect(new Set(reads().flatMap((c) => (c.rows ?? []).flatMap((r) => Object.keys(r))))).toEqual(new Set(['id', 'tokens_valid_from']));

        seed([]);
        await learnEndedSessions();
        expect(reads()).toEqual([]);
    });

    it('every writer of the column is driven: a new one tells the marks, then has its case and its line here', () => {
        const sources = (dir: string): string[] => readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
            if (e.isDirectory()) return sources(`${dir}/${e.name}`);
            return e.name.endsWith('.ts') && e.name !== 'database.types.ts' ? [`${dir}/${e.name}`] : [];
        });
        // A line that gives the column a value (a type's `: string` gives none, nor does a comment).
        const gives = (line: string) => !/^\s*(?:\/\/|\/?\*)/.test(line) && /\btokens_valid_from['"]?\]?\s*(?::(?!\s*string\b)|=(?!=))/.test(line);
        const writers = ['lib', 'api'].flatMap(sources).flatMap((file) => readFileSync(path.join(ROOT, file), 'utf8').split('\n').filter(gives).map(() => file));
        expect(writers.sort()).toEqual([
            ...(platformBansHere ? [PLATFORM_BANS] : []),
            'lib/db/users.ts', 'lib/db/users.ts',
            // What the import gives every member it writes. The import then signs everybody out and starts the server again (lib/orgImport/run.ts), so no mark is held from before.
            'lib/orgImport/rulings.ts',
        ]);
    });
});
