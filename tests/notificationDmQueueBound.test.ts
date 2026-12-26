import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IntelWriteDb } from './fixtures/intelWriteDb';
import type { StoredPrefs } from '../lib/db/notificationPrefs';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// A queue per org bot, two in flight, at most 2,000 waiting; past that a message is dropped and logged, never queued,
// and its hour given back. One org's queue never holds up another's. The REAL DmQueues and messageMembersByDiscord; the
// sender is a stand-in that holds every message until the test lets them go.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as IntelWriteDb,
    active: 0,
    maxActive: 0,
    release: () => undefined as void,
    gate: Promise.resolve() as Promise<void>,
    logs: [] as Array<{ level: string; msg: string; fields?: Record<string, unknown> }>,
}));

vi.mock('../lib/log', () => {
    const make = (): Record<string, unknown> => {
        const at = (level: string) => (msg: string, fields?: Record<string, unknown>) => { h.logs.push({ level, msg, fields }); };
        return { debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error'), child: () => make() };
    };
    return { log: make(), refreshLogLevel: () => undefined };
});
vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    const { makeIntelWriteDb } = await import('./fixtures/intelWriteDb');
    h.db = makeIntelWriteDb();
    return { ...actual, supabase: { from: (t: string) => (h.db.client as { from: (t: string) => unknown }).from(t) } };
});
vi.mock('../lib/secrets', async () => (await import('./helpers/secretsMock')).withOrgSecrets({ getOrgSecret: vi.fn(async () => 'bot-token') }));
vi.mock('../lib/discord', () => ({
    enqueueChannelPost: vi.fn(async (_c: string, fn: () => Promise<unknown>) => fn()),
    sendDiscordChannelMessage: vi.fn(async () => ({ messageId: '1' })),
    sendDiscordDirectMessage: vi.fn(async (_org: string, _id: string, cached: string | null) => {
        h.active += 1;
        h.maxActive = Math.max(h.maxActive, h.active);
        await h.gate;
        h.active -= 1;
        return { outcome: 'sent', channelId: cached ?? '900000000000000001' };
    }),
}));

const { DmQueues, DM_IN_FLIGHT, DM_MAX_WAITING, messageMembersByDiscord, dmQueueStateOf } = await import('../lib/db/notificationDm');

const hold = () => {
    let open: () => void = () => undefined;
    h.gate = new Promise<void>((r) => { open = r; });
    h.release = open;
};

beforeEach(() => {
    h.db.reset();
    h.active = 0;
    h.maxActive = 0;
    h.logs = [];
    h.gate = Promise.resolve();
});

describe('DmQueues: two in flight, at most 2,000 waiting, per org', () => {
    it('the bounds are the plan\'s', () => {
        expect(DM_IN_FLIGHT).toBe(2);
        expect(DM_MAX_WAITING).toBe(2_000);
    });

    it('2,005 jobs: two run, 2,000 wait, three are refused; another org runs beside them; all drain, two at a time', async () => {
        const queues = new DmQueues();
        let running = 0;
        let peak = 0;
        let ran = 0;
        let open: () => void = () => undefined;
        const gate = new Promise<void>((r) => { open = r; });
        const job = async () => { running += 1; peak = Math.max(peak, running); await gate; running -= 1; ran += 1; };
        const accepted: Array<Promise<void>> = [];
        let refused = 0;
        for (let i = 0; i < 2_005; i += 1) {
            const p = queues.enqueue('org-a', job);
            if (p === null) refused += 1; else accepted.push(p);
        }
        expect(refused).toBe(3);
        expect(queues.stateOf('org-a')).toEqual({ inFlight: 2, waiting: 2_000 });
        const other = queues.enqueue('org-b', async () => undefined);
        expect(other).not.toBeNull();
        await other;
        expect(queues.stateOf('org-a')).toEqual({ inFlight: 2, waiting: 2_000 });
        open();
        await Promise.all(accepted);
        expect(ran).toBe(2_002);
        expect(peak).toBe(2);
        expect(queues.size).toBe(0);
    });

    it('a job that throws does not stop the queue', async () => {
        const queues = new DmQueues();
        const order: string[] = [];
        const a = queues.enqueue('org-a', async () => { order.push('a'); throw new Error('boom'); });
        const b = queues.enqueue('org-a', async () => { order.push('b'); });
        const c = queues.enqueue('org-a', async () => { order.push('c'); });
        await Promise.all([a, b, c]);
        expect(order).toEqual(['a', 'b', 'c']);
    });
});

describe('messageMembersByDiscord past the bound: dropped and logged', () => {
    it('2,003 members switched on: two sent at a time, 2,000 waiting, one dropped and logged; the rest all sent', async () => {
        const ORG = 'org-dm-flood';
        h.db.rows('settings').push({ organization_id: ORG, key: 'discordConfig', value: { botToken: 'enc:stored' } });
        h.db.rows('organizations').push({ id: ORG, slug: 'flood' });
        const ids = Array.from({ length: 2_003 }, (_, i) => i + 1);
        const prefs = new Map<number, StoredPrefs>();
        for (const id of ids) {
            h.db.rows('users').push({ id, organization_id: ORG, discord_id: `1${String(id).padStart(17, '0')}`, deleted_at: null });
            prefs.set(id, { user_id: id, discord_work: true, discord_dm_channel_id: null, discord_failed_at: null } as unknown as StoredPrefs);
        }
        hold();
        const run = messageMembersByDiscord(ORG, 'work', { title: 'A watch needs cover', link: null, source: 'duty', type: 'watch_gap' }, ids, prefs);
        await vi.waitFor(() => expect(dmQueueStateOf(ORG)).toEqual({ inFlight: 2, waiting: 2_000 }));
        expect(h.active).toBe(2);
        const dropLog = h.logs.find((l) => l.level === 'warn' && /dropped/.test(l.msg));
        expect(dropLog?.fields).toMatchObject({ organizationId: ORG, dropped: 1 });
        h.release();
        const summary = await run;
        expect(summary.outcomes).toEqual({ sent: 2_002, dropped: 1 });
        expect(h.maxActive).toBe(2);
        expect(dmQueueStateOf(ORG)).toEqual({ inFlight: 0, waiting: 0 });
    }, timeBudget(30_000));
});
