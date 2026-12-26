import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { capturedCutSignals } from './helpers/commsCutCapture';

// The platform's Discord ban list (lib/db/platformBanList.ts) and what placing a ban ends (lib/db/platformBans.ts): the list
// is read at most once in 30 s whatever is asked, kept two minutes through a failed read and no longer, and forgotten as a
// ban is placed or lifted; placing one ends every session, stream, net and push of that person in every organisation.
vi.unmock('../lib/db/platformBanList.js');
const h = vi.hoisted(() => ({
    list: [] as Array<{ id: number; discord_id: string }>,
    users: [] as Array<Record<string, unknown>>,
    reads: 0,
    fail: null as null | { code: string },
    failUsers: null as null | { code: string },
    failPush: false,
    during: null as null | (() => void),
    pushDropped: [] as unknown[],
    ended: [] as unknown[],
}));
vi.mock('../lib/live/hub.js', () => ({ liveHub: { endMemberStreams: (...a: unknown[]) => { h.ended.push(a); return 1; } } }));
vi.mock('../lib/supabaseServer.js', () => {
    const from = (table: string) => {
        const eqs: Array<[string, unknown]> = [];
        let verb = 'select';
        let body: any = null;
        let range: [number, number] = [0, 999];
        const b: any = {
            select: () => b, order: () => b, limit: () => b,
            eq: (c: string, v: unknown) => { eqs.push([c, v]); return b; },
            range: (a: number, z: number) => { range = [a, z]; return b; },
            insert: (r: any) => { verb = 'insert'; body = r; return b; },
            update: (p: any) => { verb = 'update'; body = p; return b; },
            delete: () => { verb = 'delete'; return b; },
            then: (ok: (v: unknown) => unknown) => {
                const hit = (r: Record<string, unknown>) => eqs.every(([c, v]) => r[c] === v);
                if (table === 'platform_banned_discord_ids') {
                    if (verb === 'insert') {
                        if (h.list.some((r) => r.discord_id === body.discord_id)) return ok({ data: null, error: { code: '23505', message: 'duplicate' } });
                        h.list.push({ id: h.list.length + 1, discord_id: body.discord_id });
                        return ok({ data: null, error: null });
                    }
                    if (verb === 'delete') {
                        const gone = h.list.filter(hit);
                        h.list = h.list.filter((r) => !hit(r));
                        return ok({ data: gone.map((r) => ({ discord_id: r.discord_id })), error: null });
                    }
                    h.reads++;
                    const rows = h.list.slice(range[0], range[1] + 1);
                    h.during?.();
                    return ok(h.fail ? { data: null, error: h.fail } : { data: rows, error: null });
                }
                if (table === 'users') {
                    if (h.failUsers) return ok({ data: null, error: h.failUsers });
                    const rows = h.users.filter(hit);
                    for (const r of rows) Object.assign(r, body);
                    return ok({ data: rows.map((r) => ({ id: r.id, organization_id: r.organization_id })), error: null });
                }
                if (table === 'push_subscriptions') {
                    if (h.failPush) return ok({ data: null, error: { code: 'XX' } });
                    h.pushDropped.push(eqs);
                    return ok({ data: null, error: null });
                }
                return ok({ data: [], error: null });
            },
        };
        return b;
    };
    return { supabase: { from }, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});

const { platformBanned, forgetPlatformBans, _resetPlatformBanList } = await import('../lib/db/platformBanList');
const { addBannedDiscordId, removeBannedDiscordId } = await import('../lib/db/system');

const A = '300000000000000003';
const B = '300000000000000004';
const NOW = Date.parse('2026-11-25T12:00:00.000Z');
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
const settle = () => new Promise<void>((r) => setImmediate(r));

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    Object.assign(h, { list: [{ id: 1, discord_id: A }], users: [], reads: 0, fail: null, failUsers: null, failPush: false, during: null, pushDropped: [], ended: [] });
    _resetPlatformBanList();
});
afterEach(() => { vi.useRealTimers(); });

describe('the held list', () => {
    it('answers everybody from one read in 30 s, and a member with no Discord id from none', async () => {
        expect(await platformBanned(null)).toBe(false);
        expect(await platformBanned(undefined)).toBe(false);
        expect(h.reads).toBe(0);
        expect(await Promise.all([platformBanned(A), platformBanned(B), platformBanned(A)])).toEqual([true, false, true]);
        later(29_999);
        expect(await platformBanned(B)).toBe(false);
        expect(h.reads).toBe(1);
    });

    it('is read again behind a question after 30 s, so nobody waits for it', async () => {
        await platformBanned(B);
        h.list.push({ id: 2, discord_id: B });
        later(30_000);
        expect(await platformBanned(B)).toBe(false);
        await settle();
        expect(await platformBanned(B)).toBe(true);
        expect(h.reads).toBe(2);
    });

    it('a read that fails keeps the list two minutes, then nothing is told', async () => {
        await platformBanned(A);
        h.fail = { code: '57014' };
        later(60_000);
        expect(await platformBanned(A)).toBe(true);
        expect(await platformBanned(B)).toBe(false);
        await settle();
        later(60_000);
        await expect(platformBanned(B)).rejects.toThrow();
        await expect(platformBanned(A)).rejects.toThrow();
        h.fail = null;
        expect(await platformBanned(A)).toBe(true);
    });

    it('a first read that fails tells nothing', async () => {
        h.fail = { code: '57014' };
        await expect(platformBanned(B)).rejects.toThrow('57014');
    });

    it('holds every page of a long list', async () => {
        h.list = Array.from({ length: 2001 }, (_, i) => ({ id: i + 1, discord_id: String(400000000000000000n + BigInt(i)) }));
        expect(await platformBanned(h.list[2000].discord_id)).toBe(true);
        expect(h.reads).toBe(3);
    });

    it('a read that was out as a ban landed is not kept', async () => {
        h.during = () => { h.during = null; h.list.push({ id: 9, discord_id: B }); forgetPlatformBans(); };
        await platformBanned(B);
        expect(await platformBanned(B)).toBe(true);
    });
});

describe('placing a ban', () => {
    beforeEach(() => {
        h.users = [
            { id: 5, organization_id: 'org-1', discord_id: B, tokens_valid_from: null },
            { id: 6, organization_id: 'org-2', discord_id: B, tokens_valid_from: null },
            { id: 7, organization_id: 'org-1', discord_id: '300000000000000009', tokens_valid_from: null },
        ];
    });

    it('ends that person\'s sessions, streams, nets and pushes in every organisation, and nobody else\'s', async () => {
        expect(await platformBanned(B)).toBe(false);
        await expect(addBannedDiscordId(B, 'evasion', 'admin')).resolves.toEqual({ accounts: 2 });
        expect(h.users.map((u) => u.tokens_valid_from)).toEqual([new Date(NOW).toISOString(), new Date(NOW).toISOString(), null]);
        expect(h.ended).toEqual([['org-1', 5, 'revoked'], ['org-2', 6, 'revoked']]);
        expect(capturedCutSignals()).toEqual([{ kind: 'cut', org: 'org-1', ids: [5], reason: 'banned' }, { kind: 'cut', org: 'org-2', ids: [6], reason: 'banned' }]);
        expect(h.pushDropped).toHaveLength(2);
        expect(await platformBanned(B)).toBe(true);
    });

    it('whose sessions could not be ended says so, and placing it again ends them', async () => {
        h.failUsers = { code: '57014' };
        await expect(addBannedDiscordId(B)).rejects.toThrow('could not be ended. Place it again');
        expect(await platformBanned(B)).toBe(true);
        h.failUsers = null;
        await expect(addBannedDiscordId(B)).resolves.toEqual({ accounts: 2 });
        expect(h.ended).toHaveLength(2);
    });

    it('a device that could not be dropped does not undo it', async () => {
        h.failPush = true;
        await expect(addBannedDiscordId(B)).resolves.toEqual({ accounts: 2 });
        expect(h.ended).toHaveLength(2);
    });

    it('placed after a read, it holds though the read after it fails, and the list is read again', async () => {
        expect(await platformBanned(B)).toBe(false);
        h.fail = { code: '57014' };
        await expect(addBannedDiscordId(B)).resolves.toEqual({ accounts: 2 });
        const reads = h.reads;
        expect(await platformBanned(B)).toBe(true);
        expect(await platformBanned(A)).toBe(true);
        await settle();
        expect(h.reads).toBe(reads + 1);
        expect(await platformBanned(B)).toBe(true);
    });

    it('lifted after a read, it reads not banned though the read after it fails', async () => {
        await addBannedDiscordId(B);
        expect(await platformBanned(B)).toBe(true);
        h.fail = { code: '57014' };
        await removeBannedDiscordId(2);
        expect(await platformBanned(B)).toBe(false);
        expect(await platformBanned(A)).toBe(true);
    });

    it('placed with no list ever read, a failed read still refuses', async () => {
        h.fail = { code: '57014' };
        await addBannedDiscordId(B);
        await expect(platformBanned(B)).rejects.toThrow('57014');
    });

    it('lifting it is known at the next question', async () => {
        await addBannedDiscordId(B);
        expect(await platformBanned(B)).toBe(true);
        await removeBannedDiscordId(2);
        expect(await platformBanned(B)).toBe(false);
    });
});
