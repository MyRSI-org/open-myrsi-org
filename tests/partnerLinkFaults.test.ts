// A partner whose server is not what it says, or is in trouble: how much it may fill, whose operation is whose, and what we show of it.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Row, RowStore } from './fixtures/upliftRowStore';

type Answer = { ok: boolean; status: number; body: unknown } | null;
const h = vi.hoisted(() => ({ store: null as unknown as RowStore, answer: (_p: string): Answer | Promise<Answer> => null, calls: [] as string[] }));
vi.mock('../lib/supabaseServer.js', async () => {
    const { makeRowStore } = await import('./fixtures/upliftRowStore');
    h.store = makeRowStore();
    return {
        supabase: { from: (t: string) => (h.store.client as unknown as { from: (t: string) => unknown }).from(t) },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/link/store.js', async (original) => ({
    ...await original<typeof import('../lib/link/store')>(),
    callPartner: async (_partner: string, path: string) => { h.calls.push(path); return h.answer(path); },
}));

import { makeRowStore } from './fixtures/upliftRowStore';
import { closeCopies, forgetRounds, invited, reconcile } from '../lib/link/guest';
import { SLOW_WORDS, forgetRuns, syncNow } from '../lib/link/engine';
import { addPartner, theirs } from '../lib/link/partners';
import { clashesOf, nameFrom, nameOf, theirNameOf } from '../lib/link/names';
import { KEPT_SIZE, planOf, storableSnapshot } from '../lib/link/projection';
import { RECORDS_A_DAY, forgetPace, isSlow, markSlow, roomToday, storedToday } from '../lib/link/state';
import { THE_ORG_ID } from '../lib/installation';

const A = 'a0000000-0000-4000-8000-0000000000a1', B = 'b0000000-0000-4000-8000-0000000000b1', OP = 'c0000000-0000-4000-8000-0000000000c1';
const peer = (id: string, more: Row = {}): Row => ({ id, organization_id: THE_ORG_ID, status: 'Active', pairing_state: 'active', label: id === A ? 'Atlas' : 'Borealis', peer_org_name: null, base_url: 'https://their.example', channels: { operations: true }, sync_health: 'healthy', sync_failures: 0, sync_alert: null, sync_next_attempt_at: null, outbound_key_enc: 'a key kept as it is', ...more });
const copy = (more: Row = {}): Row => ({ id: OP, organization_id: THE_ORG_ID, host_peer_id: A, version: 3, accepted: false, revoked_at: null, snapshot: storableSnapshot({ name: 'Old' }), ...more });
const no: Answer = { ok: false, status: 403, body: '{"error":"forbidden"}' };
const row = (t: string, i = 0): Row => h.store.tables[t][i];
beforeEach(() => {
    forgetPace(); forgetRounds(); forgetRuns(); h.calls = []; h.answer = () => null;
    h.store = makeRowStore({ settings: [], alliance_peers: [peer(A), peer(B)], mirrored_operations: [copy()], mirrored_operation_participation: [], alliance_peer_directory_cache: [], trusted_intel_feeds: [], app_settings: [], organizations: [{ id: THE_ORG_ID, features: {} }] });
});

describe('what is stored of a partner\'s operation', () => {
    it('is what the screens read, however many values it came with', () => {
        const kept = storableSnapshot({
            name: 'Run', status: 'Scheduled', phases: Array.from({ length: 50_000 }, () => ({})), participants: Array.from({ length: 50_000 }, (_, i) => ({ user: { name: `P${i}`, avatarUrl: 'x' }, a: 1, b: [[[]]] })),
            boardElements: Array.from({ length: 5_000 }, () => ({ elementType: 'line', data: { points: Array.from({ length: 4_000 }, () => 1), more: [1] } })), commsPlan: Array.from({ length: 1000 }, () => ({})), nobodyKnows: [1, 2, 3],
        })!;
        const count = (v: unknown): number => (v !== null && typeof v === 'object' ? Object.values(v).reduce((n: number, x) => n + count(x), 1) : 1);
        expect(count(kept)).toBeLessThan(80_000);
        expect(JSON.stringify(kept)).not.toMatch(/nobodyKnows|commsPlan|avatarUrl/);
        expect(Number(kept[KEPT_SIZE])).toBeGreaterThan(0);
        expect(planOf(storableSnapshot(kept))).toEqual(planOf(kept));
    });
    it('more markers than anybody can read put it above everybody', () => {
        const plan = planOf(storableSnapshot({ name: 'x', clearanceLevel: 0, limitingMarkers: Array.from({ length: 101 }, () => ({ code: 'A' })) }));
        expect(plan?.clearanceLevel).toBe(Number.MAX_SAFE_INTEGER);
    });
    it('a partner that filled its room gets no more in, and it is said', async () => {
        h.store.tables.mirrored_operations = [copy({ snapshot: { name: 'Big', [KEPT_SIZE]: 24_999_990 } })];
        await invited(A, { op_id: 'c0000000-0000-4000-8000-0000000000c2', version: 1, snapshot: { name: 'One more' } });
        expect(h.store.tables.mirrored_operations).toHaveLength(1);
        h.answer = () => ({ ok: true, status: 200, body: JSON.stringify({ v: 1, accepted: {}, invited: [OP] }) });
        expect((await reconcile(A)).alert).toMatch(/filled all the room/);
    });
});

describe('two partners name one operation', () => {
    const say = { op_id: OP, version: 9, snapshot: { name: 'Honest' } };
    it.each([['one nobody answered', {}], ['one taken back', { accepted: true, revoked_at: '2949-01-01' }]])('%s gives way', async (_what, more) => {
        h.store.tables.mirrored_operations = [copy(more)];
        h.store.tables.mirrored_operation_participation = [{ organization_id: THE_ORG_ID, mirror_op_id: OP, user_id: 7 }];
        await invited(B, say);
        expect(row('mirrored_operations')).toMatchObject({ host_peer_id: B, version: 9, accepted: false, revoked_at: null, snapshot: { name: 'Honest' } });
        expect(h.store.tables.mirrored_operation_participation).toEqual([]);
    });
    it('one we are on stays whose it is', async () => {
        h.store.tables.mirrored_operations = [copy({ accepted: true })];
        await invited(B, say);
        expect(row('mirrored_operations')).toMatchObject({ host_peer_id: A, version: 3, accepted: true, snapshot: { name: 'Old' } });
    });
});

it('parting leaves nothing of any plan, those taken back before included', async () => {
    h.store.tables.mirrored_operations = [copy({ accepted: true }), copy({ id: 'c0000000-0000-4000-8000-0000000000c2', revoked_at: '2949-01-01' })];
    await closeCopies(A);
    expect(h.store.tables.mirrored_operations.every((r) => r.snapshot === null && r.revoked_at !== null)).toBe(true);
});

it('an address we knew shares nothing when it is added again, and keeps our name for it', async () => {
    h.store.tables.alliance_peers = [peer(A, { status: 'Dissolved', channels: { reports: true, operations: true }, inbound_max_clearance: 4, outbound_max_clearance: 4 })];
    await addPartner({ baseUrl: 'their.example', peerCode: 'code', label: '' });
    expect(row('alliance_peers')).toMatchObject({ status: 'Pending', label: 'Atlas', channels: {}, inbound_max_clearance: 0, outbound_max_clearance: 0 });
});

describe('a partner whose card refuses us', () => {
    const again = async (): Promise<void> => { vi.setSystemTime(Date.now() + 60_000); await syncNow(A); };
    beforeEach(() => { vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] }); return () => { vi.useRealTimers(); }; });
    it('is hidden after the third time, and shown again once it opens', async () => {
        h.answer = () => no;
        await again(); await again();
        expect(row('alliance_peers').pairing_state).toBe('active');
        await again();
        expect(row('alliance_peers').pairing_state).toBe('refused');
        h.answer = (p) => (p.endsWith('/profile') ? { ok: true, status: 200, body: '{}' } : no);
        await again();
        expect(row('alliance_peers').pairing_state).toBe('active');
    });
    it('silence hides nothing', async () => {
        h.answer = () => { throw new Error('reset'); };
        for (let i = 0; i < 5; i += 1) await again();
        expect(row('alliance_peers').pairing_state).toBe('active');
    });
});

describe('the pace', () => {
    it('a partner that uses up its time is shown as slow, until it is not', async () => {
        h.store.tables.mirrored_operations = [];
        vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
        try {
            const list = { ok: true, status: 200, body: JSON.stringify({ v: 1, accepted: {}, invited: [] }) };
            h.answer = (p) => { if (p.endsWith('/op-manifest')) { vi.setSystemTime(Date.now() + 25_000); return list; } return { ok: true, status: 200, body: '{}' }; };
            await syncNow(A);
            expect(row('alliance_peers')).toMatchObject({ sync_health: 'degraded', sync_alert: SLOW_WORDS });
            h.answer = (p) => (p.endsWith('/op-manifest') ? list : { ok: true, status: 200, body: '{}' });
            vi.setSystemTime(Date.now() + 60_000);
            await syncNow(A);
            expect(row('alliance_peers')).toMatchObject({ sync_health: 'healthy', sync_alert: null });
        } finally { vi.useRealTimers(); }
    });
    it('a pull stops where its time ends', async () => {
        h.store.tables.mirrored_operations = [];
        const invitedOps = Array.from({ length: 5 }, (_, i) => `c0000000-0000-4000-8000-00000000000${i}`);
        h.answer = (p) => (p.endsWith('/op-manifest') ? { ok: true, status: 200, body: JSON.stringify({ v: 1, accepted: {}, invited: invitedOps }) } : no);
        const r = await reconcile(A, Date.now() - 1);
        expect(r).toMatchObject({ pulled: 0, left: 5 });
        expect(h.calls).toHaveLength(1);
    });
    it('an operation it lists and will not give does not use up every round', async () => {
        h.store.tables.mirrored_operations = [];
        h.answer = (p) => (p.endsWith('/op-manifest') ? { ok: true, status: 200, body: JSON.stringify({ v: 1, accepted: {}, invited: [OP] }) } : no);
        await reconcile(A); await reconcile(A);
        expect(h.calls.filter((c) => c.endsWith(OP))).toHaveLength(1);
    });
    it('a roster it does not share is not asked for on every reading', async () => {
        h.answer = () => no;
        for (let i = 0; i < 4; i += 1) expect(await theirs(A, 'roster')).toBeNull();
        expect(h.calls).toHaveLength(1);
    });
    it('a day has an end to what one partner may store', () => {
        expect(roomToday(A)).toBe(RECORDS_A_DAY);
        storedToday(A, 4000); storedToday(A, 4000);
        expect(roomToday(A)).toBe(0);
        expect(roomToday(B)).toBe(RECORDS_A_DAY);
        markSlow(A, true);
        expect([isSlow(A), isSlow(B)]).toEqual([true, false]);
    });
});

describe('what a partner is called', () => {
    it('is what we call it, and its own word second where it differs', () => {
        expect(nameOf({ label: 'Atlas', peer_org_name: 'North Guild' })).toBe('Atlas');
        expect(theirNameOf({ label: 'Atlas', peer_org_name: 'North Guild' })).toBe('North Guild');
        expect(theirNameOf({ label: 'Atlas', peer_org_name: ' Atlas ' })).toBeNull();
        expect(nameFrom('North\u202e\u200b Guild\n')).toBe('North Guild');
    });
    it('a name like ours or another partner\'s is found, however it is written', () => {
        const rows = [{ id: '1', label: 'Atlas', peer_org_name: 'NORTH  guild' }, { id: '2', label: 'Borealis', peer_org_name: 'Atlas' }, { id: '3', label: 'Cygnus', peer_org_name: null }];
        const found = clashesOf(rows, ['North Guild', '']);
        expect([found.get('1'), found.get('2'), found.get('3') ?? null]).toEqual(['ours', 'partner', null]);
    });
});
