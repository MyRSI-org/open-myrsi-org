// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { EamFakeDb } from './fixtures/eamDb';
import type { Harness } from './fixtures/eamHarness';

// =============================================================================
// An emergency message is kept 90 days from its first send, the log and its delivery rows together,
// by lib/db/sweeps/retention.ts pruneOldEams inside runDailyRetention.
//   - a thread whose HEAD is older than 90 days goes, its lines and recipient rows with it (013's
//     cascades); a younger thread stays whole;
//   - batches, looping until a page comes back empty;
//   - claim-safe: the age and the head predicate are asserted again on the delete itself, and two
//     runs at once delete (and count) each thread once — the job's lease fails open;
// =============================================================================

const h = vi.hoisted(() => ({ db: null as unknown as EamFakeDb, x: null as unknown as Harness }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeEamDb } = await import('./fixtures/eamDb');
    h.db = makeEamDb();
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/notifications.js', async () => {
    const { fakeNotify } = await import('./fixtures/eamHarness');
    return { notify: (input: never) => fakeNotify(h.x, input), pruneOldNotificationsByOrg: async () => ({ total: 0, byOrg: {} }) };
});
vi.mock('../lib/discord.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/discord.js')>();
    return { ...actual, sendDiscordChannelMessage: async () => ({ messageId: '300000000000000001' }), editDiscordChannelMessage: async () => ({ ok: true }), listGuildChannels: async () => h.x.guildChannels };
});
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({ getOrgSecret: async () => 'bot-token' }));

const { sendEam } = await import('../lib/db/eam');
const { pruneOldEams, runDailyRetention } = await import('../lib/db/sweeps/retention');
const { freshHarness, seedOrg, heads, rid } = await import('./fixtures/eamHarness');
const { ORG, OTHER_ORG, member } = await import('./fixtures/eamDb');
const { EAM_RETENTION_DAYS } = await import('../lib/eam');
const { cache } = await import('../lib/cache');

const DAY = 86_400_000;
const MIN = 60_000;
const NOW = Date.parse('2026-12-31T03:10:00.000Z');

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    h.db.reset();
    h.x = freshHarness(h.db);
    cache.clear();
    seedOrg(h.db, NOW);
    h.db.tables.users.push({ ...member(50, 21, 'Them'), organization_id: OTHER_ORG }, { ...member(51, 21, 'Them2'), organization_id: OTHER_ORG });
    h.db.tables.sweep_actions = [];
});
afterEach(() => { vi.useRealTimers(); });

/** A thread sent at `at` (with one merged update line), back in the present afterwards. */
async function threadAt(at: number, n: number, org: string = ORG, sender = 1): Promise<string> {
    vi.setSystemTime(at);
    const out = await sendEam(org, { id: sender, name: 'S' }, { body: 'Break off and RTB.', requestId: rid(n) });
    vi.setSystemTime(at + MIN);
    await sendEam(org, { id: sender, name: 'S' }, { body: 'Regroup on me.', requestId: rid(n + 5000) });
    vi.setSystemTime(NOW);
    return String(out.eamId);
}

describe('pruneOldEams', () => {
    it('a thread past 90 days goes whole — lines and recipient rows with it; a younger one stays whole', async () => {
        const old = await threadAt(NOW - (EAM_RETENTION_DAYS + 1) * DAY, 1);
        const young = await threadAt(NOW - (EAM_RETENTION_DAYS - 1) * DAY, 2);
        const out = await pruneOldEams(EAM_RETENTION_DAYS, NOW);
        expect(out).toEqual({ total: 1, byOrg: { [ORG]: 1 } });
        expect(h.db.tables.eam_messages.some((m) => m.id === old || m.head_id === old)).toBe(false);
        expect(h.db.tables.eam_recipients.some((r) => r.eam_id === old)).toBe(false);
        expect(h.db.tables.eam_messages.filter((m) => m.id === young || m.head_id === young)).toHaveLength(2);
        expect(h.db.tables.eam_recipients.filter((r) => r.eam_id === young).length).toBeGreaterThan(0);
    });

    it('loops in batches until a page comes back empty', async () => {
        for (let i = 0; i < 45; i++) await threadAt(NOW - (EAM_RETENTION_DAYS + 2) * DAY + i * 11 * MIN, 100 + i);
        const out = await pruneOldEams(EAM_RETENTION_DAYS, NOW);
        expect(out.total).toBe(45);
        expect(heads(h.db)).toEqual([]);
        const selects = h.db.reads('eam_messages').filter((c) => c.limit === 20);
        expect(selects.length).toBe(4);               // 20 + 20 + 5, then the empty page
    });

    it('the delete asserts the age and the head predicate again (the lease fails open)', async () => {
        await threadAt(NOW - (EAM_RETENTION_DAYS + 1) * DAY, 1);
        await pruneOldEams(EAM_RETENTION_DAYS, NOW);
        const del = h.db.writes('eam_messages').find((c) => c.verb === 'delete');
        const cutoff = new Date(NOW - EAM_RETENTION_DAYS * DAY).toISOString();
        expect(del?.preds).toEqual(expect.arrayContaining([
            { op: 'lt', col: 'created_at', val: cutoff },
            { op: 'is', col: 'head_id', val: null },
        ]));
    });

    it('two runs at once delete and count each thread once', async () => {
        for (let i = 0; i < 7; i++) await threadAt(NOW - (EAM_RETENTION_DAYS + 3) * DAY + i * 11 * MIN, 200 + i);
        const [a, b] = await Promise.all([pruneOldEams(EAM_RETENTION_DAYS, NOW), pruneOldEams(EAM_RETENTION_DAYS, NOW)]);
        expect(a.total + b.total).toBe(7);
        expect(heads(h.db)).toEqual([]);
    });

    it('A failed delete stops with what it did', async () => {
        h.db.fail = (c) => (c.table === 'eam_messages' ? { code: '42P01', message: 'relation does not exist' } : null);
        await expect(pruneOldEams(EAM_RETENTION_DAYS, NOW)).resolves.toEqual({ total: 0, byOrg: {} });
        h.db.fail = () => null;
        await threadAt(NOW - (EAM_RETENTION_DAYS + 1) * DAY, 1);
        h.db.fail = (c) => (c.table === 'eam_messages' && c.verb === 'delete' ? { code: 'PGRST000', message: 'x' } : null);
        await expect(pruneOldEams(EAM_RETENTION_DAYS, NOW)).resolves.toEqual({ total: 0, byOrg: {} });
        expect(heads(h.db)).toHaveLength(1);
    });
});

describe('runDailyRetention — the EAM pass', () => {
    it('one count line per org in the, never an id; the total in the result', async () => {
        await threadAt(NOW - (EAM_RETENTION_DAYS + 1) * DAY, 1);
        await threadAt(NOW - (EAM_RETENTION_DAYS + 1) * DAY + 11 * MIN, 2);
        await threadAt(NOW - (EAM_RETENTION_DAYS + 1) * DAY, 3, OTHER_ORG, 50);
        const out = await runDailyRetention(NOW);
        expect(out.eams).toBe(3);
        const lines = h.db.tables.sweep_actions.filter((l) => l.subject === 'eam_messages');
        expect(lines.map((l) => [l.organization_id, l.job, l.outcome, l.count, l.record_id]).sort()).toEqual([
            [ORG, 'platform_daily', 'pruned', 2, null],
            [OTHER_ORG, 'platform_daily', 'pruned', 1, null],
        ].sort());
        expect(JSON.stringify(h.db.tables.sweep_actions)).not.toMatch(/e0000000-/);
    });

    it('nothing old, nothing written', async () => {
        await threadAt(NOW - DAY, 1);
        const out = await runDailyRetention(NOW);
        expect(out.eams).toBe(0);
        expect(h.db.tables.sweep_actions.filter((l) => l.subject === 'eam_messages')).toEqual([]);
    });
});
