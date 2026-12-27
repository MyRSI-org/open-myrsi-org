// One call to myrsi.org about alliances and what becomes of its answer (lib/myrsiAlly/exchange.ts), with every way it can go wrong.
// What the database's own functions do with it is proved against a real one (tool/myrsi-proof/ally.mjs of the workspace).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AllyAnswer, AllyCallBody } from '../lib/allyLink';

type Row = Record<string, unknown>;
const w = vi.hoisted(() => ({
    did: [] as Array<[string, ...unknown[]]>, logged: [] as Array<Record<string, unknown>>, state: {} as Record<string, unknown>, live: [] as Array<Record<string, unknown>>, ended: [] as Array<Record<string, unknown>>, marks: [] as Array<Record<string, unknown>>,
    file: null as null | ((kind: string, item: unknown) => void), collected: null as null | ((mark: { kind: string; ref: string }) => unknown), wants: [] as unknown[], answer: null as unknown, sent: [] as Array<{ body: string; time: number }>, closed: { ended: [] as string[], lowered: [] as string[] },
}));
const { did } = vi.hoisted(() => ({ did: (name: string) => async (...a: unknown[]) => { w.did.push([name, ...a]); } }));
vi.mock('../lib/link/store', () => ({ operationsChanged: () => { w.did.push(['operationsChanged']); } }));
vi.mock('../lib/myrsiAlly/notices', () => ({ tellEnded: did('tellEnded') }));
vi.mock('../lib/myrsiAlly/store', () => ({
    log: { info: (_words: string, of: Row) => { w.logged.push(of); }, warn: () => {}, error: () => {} }, partnersChanged: () => {}, readAllyState: async () => w.state, liveAllies: async () => w.live, endedAllies: async () => w.ended, waitingMarks: async () => w.marks,
    allyRow: async (id: string) => [...w.live, ...w.ended].find((r) => r.id === id) ?? null, dropMark: did('dropMark'), patchState: did('patchState'), setReachable: did('setReachable'),
    holdAll: async (...a: unknown[]) => { w.did.push(['hold', ...a]); return true; }, closeAnswer: async (...a: unknown[]) => { w.did.push(['close', ...a]); return { ...w.closed, waits: 0 }; },
}));
vi.mock('../lib/myrsiAlly/kinds', () => {
    const kinds = ['ask', 'answer', 'end', 'share', 'say', 'list', 'want', 'intel', 'ops', 'op'];
    return {
        KINDS: Object.fromEntries(kinds.map((kind) => [kind, { file: async (_a: unknown, item: unknown) => { w.did.push(['file', kind]); w.file?.(kind, item); }, collect: async (_a: unknown, mark: { kind: string; ref: string }) => w.collected?.(mark) ?? {} }])),
        takesNow: async () => kinds, wantsNow: async () => w.wants, refreshLists: did('refreshLists'), settleLists: did('settleLists'),
    };
});
vi.mock('../lib/myrsiAlly/wire', () => ({ exchange: async (_pair: unknown, time: number, body: string) => { w.sent.push({ time, body }); return w.answer; } }));

import { ALLY_CODES, ALLY_LIMITS, type AllyCode } from '../lib/allyLink';
import { callMyrsi, forgetExchange } from '../lib/myrsiAlly/exchange';
import { NotNow } from '../lib/myrsiAlly/kind';

const A = 'a0000000-0000-4000-8000-0000000000a1', B = 'b0000000-0000-4000-8000-0000000000b1';
const ally = (id: string, more: Row = {}) => ({ id, status: 'Active', held_why: null, share_version: 1, share_hash: '1'.repeat(64), their_version: 0, their_hash: null, ...more });
const mark = (n: number, kind: string, peer = A, ref = '') => ({ n, peer_id: peer, kind, ref, payload: null });
const ok = (more: Partial<Extract<AllyAnswer, { ok: true }>> = {}): AllyAnswer => ({ ally: 'myrsi-link-ally-v1', ok: true, ticket: '2'.repeat(64), took: [], items: [], roll: [], trades: [], listings: [], more: false, next: 60_000, hold: null, ...more });
const no = (code: AllyCode, paused?: 'replaces' | 'two_copies'): AllyAnswer => ({ ally: 'myrsi-link-ally-v1', ok: false, code, ...(paused ? { paused } : {}) });
const call = (onlyEnds = false) => callMyrsi({} as never, onlyEnds);
const names = () => w.did.map((d) => d[0]);
const body = () => JSON.parse(w.sent.at(-1)!.body) as AllyCallBody;
const kinds = () => body().items.map((i) => i.kind);
const closed = () => w.did.find((d) => d[0] === 'close');

beforeEach(() => {
    forgetExchange();
    Object.assign(w, { did: [], logged: [], state: { ticket: null, restored: false, switched_on: true, takes_requests: true, failures: 0, last_ok_at: null, paused: null }, live: [ally(A)], ended: [], marks: [], file: null, collected: null, wants: [], answer: ok(), sent: [], closed: { ended: [], lowered: [] } });
});

describe('what goes out', () => {
    it('under a hold only requests, answers and ends', async () => {
        w.live = [ally(A, { held_why: 'other_side' }), ally(B, { status: 'Pending' })];
        w.marks = [mark(1, 'share'), mark(2, 'say'), mark(3, 'list'), mark(4, 'end'), mark(5, 'answer'), mark(6, 'op'), mark(7, 'ask', B), mark(8, 'share', B)];
        await call();
        expect(kinds()).toEqual(['end', 'answer', 'ask']);
    });
    it('with the module off or the site closed: ends and nothing else, and it takes nothing', async () => {
        w.marks = [mark(1, 'share'), mark(2, 'end'), mark(3, 'answer'), mark(4, 'ask')];
        w.wants = [{ pair: A, records: { reports: [], warrants: [], bulletins: [] }, ops: [A] }];
        await call(true);
        expect([kinds(), body().takes]).toEqual([['end'], []]);
        expect(names()).not.toContain('refreshLists');
    });
    it('no request is taken while they are switched off', async () => {
        w.state.takes_requests = false;
        await call();
        expect(body().takes).not.toContain('ask');
        Object.assign(w.state, { takes_requests: true, switched_on: false });
        await call();
        expect(body().takes).not.toContain('ask');
    });
    it('never more than a call holds: the rest waits, and the next call comes at once', async () => {
        w.marks = Array.from({ length: 4 }, (_, i) => mark(i + 1, 'say', A, `m${i}`));
        w.collected = () => ({ text: 'x'.repeat(70 * 1024) });
        w.answer = ok({ took: [[1, null], [2, null]] });
        const came = await call();
        expect(kinds()).toHaveLength(2);
        expect(Buffer.byteLength(w.sent[0].body)).toBeLessThan(ALLY_LIMITS.callBytes);
        expect(came.next).toBe(2_000);
    });
    it('a mark behind which nothing stands is dropped; one that cannot be read holds up nothing behind it', async () => {
        w.marks = [mark(1, 'say', A, 'gone'), mark(2, 'say', A, 'broken'), mark(3, 'say', A, 'good')];
        w.collected = ({ ref }) => { if (ref === 'broken') throw new Error('a read failed'); return ref === 'gone' ? 'drop' : { text: ref }; };
        await call();
        expect([kinds(), w.did.filter((d) => d[0] === 'dropMark')]).toEqual([['say'], [['dropMark', 1]]]);
    });
    it('what is switched off waits: it is not sent, not dropped, and asks for no further call', async () => {
        w.marks = [mark(1, 'say'), mark(2, 'op', A, 'off')];
        w.collected = ({ ref }) => (ref === 'off' ? 'off' : { text: ref });
        w.answer = ok({ took: [[1, null]] });
        const came = await call();
        expect([kinds(), names().includes('dropMark'), closed()?.[2], came.next]).toEqual([['say'], false, [[1, null]], 60_000]);
    });
    it('each call is later than the one before it', async () => {
        for (let i = 0; i < 3; i += 1) await call();
        expect(w.sent[1].time).toBeGreaterThan(w.sent[0].time);
        expect(w.sent[2].time).toBeGreaterThan(w.sent[1].time);
    });
    it('a clock that was hours ahead and was put right: the wrong time is not said again', async () => {
        const right = Date.now();
        const clock = vi.spyOn(Date, 'now').mockReturnValue(right + 8 * 3_600_000);
        try {
            w.answer = no('clock');
            await call();
            clock.mockReturnValue(right);
            await call();
            expect(w.sent.map((s) => s.time)).toEqual([right + 8 * 3_600_000, right]);
        } finally { clock.mockRestore(); }
    });
});

describe('what comes back', () => {
    const item = (n: number, kind: string, pair = A) => ({ n, item: { n, kind, pair } as never });
    it('the hold first, then what they say, and the ticket last', async () => {
        w.answer = ok({ hold: 1_700_000_000_000, items: [item(1, 'say'), item(2, 'share')] });
        await call();
        expect(names().filter((x) => x !== 'refreshLists')).toEqual(['hold', 'file', 'file', 'close', 'settleLists']);
        expect(w.did.find((d) => d[0] === 'hold')).toEqual(['hold', 1_700_000_000_000, 'other_side']);
    });
    it('what could not be stored leaves the ticket unspoken, three times; then it is passed by', async () => {
        w.answer = ok({ items: [item(1, 'say'), item(2, 'share')] });
        w.file = (kind) => { if (kind === 'say') throw new Error('the database is away'); };
        for (let i = 0; i < 2; i += 1) { expect((await call()).said).toBe('unread'); expect(closed()).toBeUndefined(); }
        expect((await call()).said).toBe('ok');
        expect(closed()?.[1]).toBe('2'.repeat(64));
        // Everything behind it was stored each time
        expect(w.did.filter((d) => d[0] === 'file' && d[1] === 'share')).toHaveLength(3);
    });
    it('what is switched off here since the call was made stays with them: the ticket is unspoken, and the next call comes at once', async () => {
        w.answer = ok({ items: [item(1, 'say'), item(2, 'op')] });
        w.file = (kind) => { if (kind === 'op') throw new NotNow(); };
        const came = await call();
        expect([came.said, came.next, closed()]).toEqual(['unread', 2_000, undefined]);
        expect(Object.keys(w.did.find((d) => d[0] === 'patchState')?.[1] as Row)).toEqual(['next_at']);
        w.file = null;
        await call();
        expect(closed()?.[1]).toBe('2'.repeat(64));
    });
    it('an item of a kind or a shape it does not know is passed by', async () => {
        w.answer = ok({ items: [{ n: 1, refused: 'newer' }, { n: 2, refused: 'shape' }, item(3, 'listing')] });
        expect((await call()).said).toBe('ok');
        expect(names()).not.toContain('file');
    });
    it.each(Object.keys(ALLY_CODES) as AllyCode[])('one of ours refused with "%s"', async (code) => {
        w.marks = [mark(1, 'say'), mark(2, 'share')];
        w.answer = ok({ took: [[1, code] as never] });
        await call();
        const later = ['slow_down', 'try_again', 'paused'].includes(code);
        expect(closed()?.[2]).toEqual(later ? [] : [[1, code]]);
    });
    it('a number they name that nobody sent settles nothing', async () => {
        w.marks = [mark(1, 'say')];
        w.answer = ok({ took: [[7, null], [2 ** 50, null]] });
        await call();
        expect(closed()?.[2]).toEqual([]);
    });
    it('they may ask for a call at once, never for a storm of them', async () => {
        w.answer = ok({ next: 0, more: true });
        expect((await call()).next).toBe(2_000);
    });
});

describe('no answer, or a no', () => {
    it.each([['nothing', null], ['not now', no('try_again')], ['a pause', no('paused')], ['it asks which server this is', no('paused', 'replaces')], ['an unknown server', no('unknown')], ['closed', no('closed')], ['an older version', no('update')]])('%s: only how the line stands is written', async (_what, answer) => {
        w.marks = [mark(1, 'say'), mark(2, 'end')];
        w.answer = answer;
        const came = await call();
        expect(new Set(names())).toEqual(new Set(['refreshLists', 'patchState']));
        expect(came.moved).toBe(false);
        expect(came.next).toBeGreaterThanOrEqual(48_000);
        const patch = w.did.find((d) => d[0] === 'patchState')?.[1] as Row;
        expect(Object.keys(patch).sort()).toEqual(['failures', 'next_at', 'paused']);
    });
    it('two copies stays two copies when the next answer is only that it came too soon', async () => {
        w.answer = no('paused', 'two_copies');
        await call();
        for (const code of ['slow_down', 'busy', 'try_again'] as const) { w.answer = no(code); await call(); }
        expect(w.did.filter((d) => d[0] === 'patchState').map((d) => (d[1] as Row).paused)).toEqual(['two_copies', undefined, undefined, undefined]);
    });
    it('one large call at a time: told that it is busy, it says the same again, and nothing of it is settled before it is taken', async () => {
        w.marks = Array.from({ length: 3 }, (_, i) => mark(i + 1, 'say', A, `m${i}`));
        w.collected = ({ ref }) => ({ text: ref + 'x'.repeat(40 * 1024) });
        w.state.ticket = '3'.repeat(64);
        w.answer = no('busy');
        const came = await call();
        expect([came.said, came.moved, names().includes('dropMark'), closed()]).toEqual(['busy', false, false, undefined]);
        expect(came.next).toBeLessThanOrEqual(72_000);
        w.answer = ok({ took: [[1, null], [2, null], [3, null]] });
        await call();
        expect(Buffer.byteLength(w.sent[0].body)).toBeGreaterThan(64 * 1024);
        expect(w.sent[1].body).toBe(w.sent[0].body);
        expect(closed()?.[2]).toEqual([[1, null], [2, null], [3, null]]);
    });
    it('what they put off goes again with every call, and the log says so once', async () => {
        w.marks = [mark(1, 'op'), mark(2, 'say')];
        w.answer = ok({ took: [[1, 'paused'], [2, 'state']] });
        for (let i = 0; i < 3; i += 1) await call();
        expect(w.did.filter((d) => d[0] === 'close').map((d) => d[2])).toEqual([[[2, 'state']], [[2, 'state']], [[2, 'state']]]);
        expect(w.logged.filter((l) => l.said === 'paused')).toHaveLength(1);
    });
    it('it waits longer each time, and half an hour at most', async () => {
        w.answer = null;
        const waits: number[] = [];
        for (const failures of [0, 1, 2, 3, 4, 50]) { w.state.failures = failures; waits.push((await call()).next); }
        expect(waits.every((x, i) => i === 0 || i === 5 || x > waits[i - 1] * 0.9)).toBe(true);
        expect(Math.max(...waits)).toBeLessThanOrEqual(36 * 60_000);
    });
    it('after thirty days without a word their operations are not shown any more', async () => {
        w.answer = null;
        w.state.last_ok_at = new Date(Date.now() - 31 * 86_400_000).toISOString();
        await call();
        expect(w.did).toContainEqual(['setReachable', false]);
        w.answer = ok(); w.state.failures = 9;
        await call();
        expect(w.did).toContainEqual(['setReachable', true]);
    });
});
