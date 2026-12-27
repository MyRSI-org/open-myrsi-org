import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    addRank, addUnit, deleteRank, editPosition, editRank, editUnit, mergedOrder, nestUnit, orderRanks, orderUnits, structureSaves as q,
} from '../components/views/admin/console/structure/structureSaves';
import { keyOf, realOf, refusalTitle, refusedEdits } from '../components/views/admin/console/structure/saveQueue';
import { childrenOf, ladderOrder } from '../components/views/admin/console/structure/structureModel';
import { readOrder } from '../lib/readRetry';
import type { StructureRankRow, StructureSubset, StructureUnitRow } from '../types';

// =============================================================================
// The Structure area's saves, without a screen: what is drawn, what is sent and when, over a small server that refuses an
// order naming any other set than the one it holds, as `structure_reorder` does. Pinned here.
//   - a second move goes in while the first is out: drawn at once, sent after it, and a run of orders is its last one;
//   - an order made beside this tab's own add or delete is never stale by our own doing, whatever the timing;
//   - a refusal in the middle takes only its own act off the screen, and says so in words;
//   - 409 STALE_LIST drops the orders made from the same list and reads again before anything else goes;
//   - no answer at all stops the run: nothing that was not sent looks saved;
//   - a run asks for one re-read.
// =============================================================================

const rank = (id: number, name: string, at: number): StructureRankRow => ({ id, name, abbreviation: null, iconUrl: null, sortOrder: at, holders: 0, advises: 0 });
const unit = (id: number, name: string, parentUnitId: number | null, at: number): StructureUnitRow =>
    ({ id, name, parentUnitId, sortOrder: at, leaderId: null, description: null, isRestricted: false, members: 0, positions: 0 });
const values = (name: string) => ({ name, leaderId: null, motto: '', description: '', logoUrl: '', hasRadioChannel: true, linkedChannelId: '', isRestricted: false }) as unknown as Parameters<typeof addUnit>[1];

let server: { ranks: StructureRankRow[]; units: StructureUnitRow[]; nextId: number };
let sent: Array<{ action: string; payload: Record<string, unknown> }>;
/** Answers one write at a time, when the test says. */
let gate: Array<() => void>;
let refuse: ((action: string, payload: Record<string, unknown>) => unknown) | null;

const refusal = (words: string, code?: string, status = 409) => Object.assign(new Error(words), { code, status });
const sameSet = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((x) => b.includes(x));

function commit(action: string, p: Record<string, unknown>): unknown {
    const no = refuse?.(action, p);
    if (no) throw no;
    switch (action) {
        case 'admin:reorder_ranks': {
            const ids = p.ids as number[];
            if (!sameSet(ids, server.ranks.map((r) => r.id)) || String(p.baseIds) !== String(ladderOrder(server.ranks).map((r) => r.id))) throw refusal('stale', 'STALE_LIST');
            server.ranks = server.ranks.map((r) => ({ ...r, sortOrder: (ids.indexOf(r.id) + 1) * 10 }));
            return {};
        }
        case 'admin:add_rank': {
            const id = server.nextId++;
            server.ranks = [...server.ranks, rank(id, p.name as string, Math.max(...server.ranks.map((r) => r.sortOrder)) + 10)];
            return { id };
        }
        case 'admin:update_rank': server.ranks = server.ranks.map((r) => (r.id === p.id ? { ...r, ...p } : r)); return {};
        case 'admin:delete_rank': server.ranks = server.ranks.filter((r) => r.id !== p.rankId); return {};
        case 'admin:add_unit': {
            const id = server.nextId++;
            server.units = [...server.units, unit(id, p.name as string, p.parentUnitId as number | null, p.sortOrder as number)];
            return { id };
        }
        case 'admin:update_unit': server.units = server.units.map((u) => (u.id === p.id ? { ...u, ...p } : u)); return {};
        case 'admin:reorder_units': {
            const ids = p.ids as number[];
            if (!sameSet(ids, server.units.filter((u) => u.parentUnitId === p.parentId).map((u) => u.id))) throw refusal('stale', 'STALE_LIST');
            server.units = server.units.map((u) => (ids.includes(u.id) ? { ...u, sortOrder: (ids.indexOf(u.id) + 1) * 10 } : u));
            return {};
        }
        default: throw new Error(action);
    }
}
const send = (action: string, payload?: unknown): Promise<unknown> => {
    const p = payload as Record<string, unknown>;
    sent.push({ action, payload: p });
    return new Promise((done, fail) => { gate.push(() => { try { done(commit(action, p)); } catch (e) { fail(e); } }); });
};

/** The page: the last read, and what it draws over it. */
let page: { chart: StructureSubset; begun: number; reads: number };
const chartNow = (): StructureSubset => ({
    units: { state: 'ok', data: structuredClone(server.units) }, ranks: { state: 'ok', data: structuredClone(server.ranks) },
    positions: { state: 'ok', data: [] }, unassigned: { state: 'ok', data: 0 }, hrListings: 'withheld',
}) as StructureSubset;
const read = () => { page = { chart: chartNow(), begun: readOrder(), reads: page.reads + 1 }; q.land(page.chart, page.begun); };
const rows = () => { const r = q.over(q.get(), page.chart, page.begun).ranks; return r.state === 'ok' ? ladderOrder(r.data) : []; };
const names = () => rows().map((r) => r.name).join(' ');
const idOf = (name: string) => rows().find((r) => r.name === name)?.id as number;
const order = (...ns: string[]) => q.add(orderRanks(rows().map((r) => r.id), ns.map(idOf), send));
const add = (name: string) => { const t = q.tempId(); return { t, out: q.add(addRank(t, { name, abbreviation: null, iconUrl: null }, send)) }; };
const tick = () => vi.advanceTimersByTimeAsync(0);
/** The write that is out answers. */
const answer = async () => { gate.shift()?.(); await tick(); };
const drain = async () => { while (gate.length > 0) await answer(); };

let epoch: number;
let off: () => void;
beforeEach(() => {
    vi.useFakeTimers();
    server = { ranks: [rank(1, 'A', 10), rank(2, 'B', 20), rank(3, 'C', 30)], units: [unit(1, 'Command', null, 10), unit(2, 'Wing', 1, 10)], nextId: 41 };
    sent = [];
    gate = [];
    refuse = null;
    page = { chart: chartNow(), begun: 0, reads: 0 };
    read();
    epoch = q.get().epoch;
    // A page that reads again whenever the queue asks, as useStructureChart does.
    off = q.subscribe(() => { if (q.get().epoch !== epoch) { epoch = q.get().epoch; read(); } });
    page.reads = 0;
});
afterEach(() => { off(); q.reset(); vi.useRealTimers(); });

describe('one act after another', () => {
    it('a second move while the first is still saving: drawn at once, sent after it, and right', async () => {
        void order('B', 'A', 'C');
        expect(names()).toBe('B A C');
        void order('B', 'C', 'A');
        expect(names()).toBe('B C A');
        expect(sent).toHaveLength(1);
        await answer();
        expect(sent.map((s) => s.payload.ids)).toEqual([[2, 1, 3], [2, 3, 1]]);
        expect(names()).toBe('B C A');
        await drain();
        expect(ladderOrder(server.ranks).map((r) => r.name).join(' ')).toBe('B C A');
        expect(q.get()).toMatchObject({ pending: 0, refusals: [], saved: true });
    });

    it('a run of moves sends the first and the last order only; one re-read follows the run', async () => {
        void order('B', 'A', 'C');
        const skipped = order('B', 'C', 'A');
        void order('C', 'B', 'A');
        expect(await skipped).toMatchObject({ ok: true, sent: false });
        await drain();
        expect(sent.map((s) => s.payload.ids)).toEqual([[2, 1, 3], [3, 2, 1]]);
        expect(page.reads).toBe(0);
        await vi.advanceTimersByTimeAsync(5_000);
        expect(page.reads).toBe(1);
        expect(q.get()).toMatchObject({ entries: [], held: false });
        expect(names()).toBe('C B A');
    });

    it('back where it was before it was sent: nothing is sent', async () => {
        void q.add(editRank(rows()[0], { name: 'A1' }, send));
        void order('B', 'A1', 'C');
        void order('A1', 'B', 'C');
        await drain();
        expect(sent.map((s) => s.action)).toEqual(['admin:update_rank']);
    });
});

describe('an order is never stale by our own doing', () => {
    const drawnUnits = () => { const u = q.over(q.get(), page.chart, page.begun).units; return u.state === 'ok' ? u.data : []; };
    const top = () => (childrenOf(drawnUnits()).get(null) ?? []).map((u) => u.id);
    const orderTop = (...ids: number[]) => q.add(orderUnits(null, top(), ids, send));
    const nest = (id: number, under: number | null) => q.add(nestUnit(drawnUnits().find((u) => u.id === id) as StructureUnitRow, under, send));
    const unitOrders = () => sent.filter((s) => s.action === 'admin:reorder_units').map((s) => s.payload.ids);

    it('units moved, one put under another and back out, then moved again behind a slow save: nothing is refused', async () => {
        server.units = [unit(1, 'Alpha', null, 10), unit(2, 'Bravo', null, 20), unit(3, 'Charlie', null, 30)];
        read();
        void add('Slow');
        void orderTop(2, 1, 3);
        void nest(1, 3);
        void nest(1, null);
        expect(top()).toEqual([2, 3, 1]);
        const replaced = orderTop(3, 2, 1);
        void orderTop(3, 1, 2);
        expect(await replaced).toMatchObject({ ok: true, sent: false });
        await drain();
        expect(q.get()).toMatchObject({ pending: 0, refusals: [], saved: true });
        expect(unitOrders()).toEqual([[2, 1, 3], [3, 1, 2]]);
        expect(top()).toEqual([3, 1, 2]);
    });

    it('units never put in order: a rename between two moves', async () => {
        server.units = [unit(1, 'Alpha', null, 0), unit(2, 'Bravo', null, 0), unit(3, 'Charlie', null, 0)];
        read();
        void add('Slow');
        void orderTop(2, 1, 3);
        void q.add(editUnit(server.units[0], { name: 'Zulu' }, values('Zulu'), send));
        void orderTop(2, 3, 1);
        await drain();
        expect(q.get().refusals).toEqual([]);
        expect(top()).toEqual([2, 3, 1]);
    });

    it('two orders waiting with an act between them, the one before refused: only the next one takes over what it was made from', async () => {
        void order('B', 'A', 'C');
        void add('Slow');
        void order('B', 'C', 'A', 'Slow');
        void q.add(editRank(server.ranks[2], { name: 'See' }, send));
        void order('See', 'B', 'A', 'Slow');
        refuse = (action) => (action === 'admin:reorder_ranks' ? refusal('No.', undefined, 400) : null);
        await answer();
        refuse = null;
        await drain();
        expect(q.get().refusals.map((r) => r.words)).toEqual([]);
        expect(names()).toBe('See B A Slow');
    });

    it('an add followed at once by a reorder: the order goes after it, with its real id', async () => {
        const { t } = add('Cadet');
        expect(names()).toBe('A B C Cadet');
        void order('Cadet', 'A', 'B', 'C');
        expect(names()).toBe('Cadet A B C');
        await drain();
        expect(sent[1]).toEqual({ action: 'admin:reorder_ranks', payload: { ids: [41, 1, 2, 3], baseIds: [1, 2, 3, 41] } });
        expect(q.get().refusals).toEqual([]);
        expect(realOf(q.get())(t)).toBe(41);
        expect(keyOf(q.get(), 41)).toBe(String(t));
    });

    it('a move already out when a rank is added, and one waiting when another is deleted: both sets are the server’s', async () => {
        void order('B', 'A', 'C');
        add('Cadet');
        void order('Cadet', 'B', 'A', 'C');
        void q.add(deleteRank(rows().find((r) => r.name === 'C') as StructureRankRow, send));
        expect(names()).toBe('Cadet B A');
        await drain();
        expect(q.get().refusals).toEqual([]);
        expect(sent.map((s) => s.action)).toEqual(['admin:reorder_ranks', 'admin:add_rank', 'admin:reorder_ranks', 'admin:delete_rank']);
        expect(ladderOrder(server.ranks).map((r) => r.name).join(' ')).toBe('Cadet B A');
    });

    it('a unit made, another made under it and one moved under it, before any has answered', async () => {
        const a = q.tempId();
        const b = q.tempId();
        void q.add(addUnit(a, values('Group'), null, send));
        void q.add(addUnit(b, values('Team'), a, send));
        void q.add(nestUnit(server.units[1], a, send));
        void q.add(orderUnits(a, [b, 2], [2, b], send));
        await drain();
        expect(q.get().refusals).toEqual([]);
        expect(sent[1].payload).toMatchObject({ name: 'Team', parentUnitId: 41, sortOrder: 10 });
        expect(sent[2].payload).toEqual({ id: 2, parentUnitId: 41, sortOrder: 20 });
        expect(sent[3].payload).toEqual({ ids: [2, 42], baseIds: [42, 2], parentId: 41 });
    });

    it('a rank somebody else made stays beside the one it followed', () => {
        expect(mergedOrder([1, 9, 2, 3], [3, 2, 1])).toEqual([3, 2, 1, 9]);
        expect(mergedOrder([1, 3], [3, 2, 1])).toEqual([3, 1]);
    });
});

describe('refused', () => {
    it('in the middle of a run: its own act goes back and is said, the rest are saved', async () => {
        refuse = (a) => (a === 'admin:delete_rank' ? refusal('2 members hold B. Move them first.', 'RANK_IN_USE') : null);
        void q.add(editRank(rows()[0], { name: 'A1' }, send));
        const out = q.add(deleteRank(rows()[1], send));
        void q.add(editRank(rows().find((r) => r.name === 'C') as StructureRankRow, { name: 'C1' }, send));
        expect(names()).toBe('A1 C1');
        await drain();
        expect(await out).toMatchObject({ ok: false });
        expect(names()).toBe('A1 B C1');
        expect(q.get().refusals).toMatchObject([{ what: 'Deletion of B', words: '2 members hold B. Move them first.', on: 'rank:2', act: 'delete', stale: false }]);
        // Tried again: the old words go.
        refuse = null;
        void q.add(deleteRank(rows()[1], send));
        expect(q.get().refusals).toEqual([]);
        await drain();
        expect(names()).toBe('A1 C1');
    });

    it('an add: what needed it is refused with it, in words, and never sent', async () => {
        refuse = (a) => (a === 'admin:add_rank' ? refusal('The name is taken.', undefined, 400) : null);
        const { t } = add('Cadet');
        void q.add(editRank(rows().find((r) => r.id === t) as StructureRankRow, { name: 'Cadet 1' }, send));
        void order('Cadet 1', 'A', 'B', 'C');
        await drain();
        expect(sent.map((s) => s.action)).toEqual(['admin:add_rank']);
        expect(names()).toBe('A B C');
        expect(q.get().refusals.map((r) => r.words)).toEqual(['The name is taken.', 'Requires rank “Cadet”, which was not saved.']);
        expect(q.get().refusals[0].draft).toEqual({ form: 'rank', values: { name: 'Cadet', abbreviation: null, iconUrl: null } });
    });

    it('409 STALE_LIST by another admin’s change: the orders behind it go too, the fresh list is read, then the rest is sent', async () => {
        const one = order('B', 'A', 'C');
        server.ranks = [...server.ranks, rank(9, 'Theirs', 40)];
        void q.add(editRank(rows().find((r) => r.name === 'A') as StructureRankRow, { name: 'A1' }, send));
        const two = order('C', 'B', 'A1');
        await answer();
        expect(await one).toMatchObject({ ok: false });
        expect(await two).toMatchObject({ ok: false });
        expect(page.reads).toBe(1);
        expect(q.get().refusals).toHaveLength(1);
        expect(q.get().refusals[0]).toMatchObject({ stale: true, set: 'ranks', words: 'The order was changed by someone else and has been reloaded. Try again.' });
        await drain();
        expect(names()).toBe('A1 B C Theirs');
        expect(sent.map((s) => s.action)).toEqual(['admin:reorder_ranks', 'admin:update_rank']);
        // Made again on the fresh list, it goes.
        void order('Theirs', 'A1', 'B', 'C');
        expect(q.get().refusals).toEqual([]);
        await drain();
        expect(names()).toBe('Theirs A1 B C');
    });

    it('an order over another admin’s, read here while it waited: refused before it is sent, and theirs stands', async () => {
        void q.add(editRank(rows()[0], { name: 'A1' }, send));
        const moved = order('B', 'A1', 'C');
        // Theirs, and a new rank of ours it was not made with, land while the order waits.
        server.ranks = server.ranks.map((r) => ({ ...r, sortOrder: 40 - r.sortOrder }));
        read();
        await drain();
        expect(await moved).toMatchObject({ ok: false, refusal: { stale: true, set: 'ranks', words: expect.stringContaining('has been reloaded') } });
        expect(sent.map((s) => s.action)).toEqual(['admin:update_rank']);
        expect(names()).toBe('C B A1');
        // The units the same way, under a parent of our own that had no id at the press.
        const t = q.tempId();
        void q.add(addUnit(t, values('Group'), null, send));
        void q.add(nestUnit(server.units[1], t, send));
        const [a, b] = [q.tempId(), q.tempId()];
        void q.add(addUnit(a, values('Team A'), t, send));
        void q.add(addUnit(b, values('Team B'), t, send));
        const units = q.add(orderUnits(t, [2, a, b], [a, 2, b], send));
        for (let i = 0; i < 4; i += 1) await answer();
        // The order is out now, made from [2, 42, 43]; the next waits, and theirs is read meanwhile.
        const next = q.add(orderUnits(t, [a, 2, b], [a, b, 2], send));
        expect(sent.at(-1)).toMatchObject({ action: 'admin:reorder_units', payload: { ids: [42, 2, 43], baseIds: [2, 42, 43], parentId: 41 } });
        await answer();
        expect(await units).toMatchObject({ ok: true });
        await answer();
        expect(await next).toMatchObject({ ok: true });
        const count = sent.length;
        const late = q.add(editUnit(server.units[0], { description: 'x' }, values('Command'), send));
        const last = q.add(orderUnits(41, [42, 43, 2], [43, 42, 2], send));
        server.units = server.units.map((u) => (u.parentUnitId === 41 ? { ...u, sortOrder: 100 - u.id } : u));
        read();
        await drain();
        expect(await late).toMatchObject({ ok: true });
        expect(await last).toMatchObject({ ok: false, refusal: { stale: true, words: expect.stringContaining('has been reloaded') } });
        expect(sent).toHaveLength(count + 1);
    });

    it('a stale list says it was read again only once it has been, and says so when it could not be', async () => {
        off();
        let asked = 0;
        off = q.subscribe(() => { if (q.get().epoch !== epoch) { epoch = q.get().epoch; asked += 1; } });
        server.ranks = [...server.ranks, rank(9, 'Theirs', 40)];
        const out = order('B', 'A', 'C');
        await answer();
        // Off the screen at once; the read is out and nothing claims it was made.
        expect(names()).toBe('A B C');
        expect(asked).toBe(1);
        expect(q.get()).toMatchObject({ refusals: [], saved: false, pending: 1 });
        read();
        expect(await out).toMatchObject({ ok: false, refusal: { stale: true, words: expect.stringContaining('has been reloaded') } });

        await tick();
        server.ranks = [...server.ranks, rank(10, 'Another', 50)];
        const again = q.add(orderRanks([1, 2, 3, 9], [2, 1, 3, 9], send));
        await answer();
        q.missed();
        expect(await again).toMatchObject({ ok: false, refusal: { stale: true, words: expect.stringContaining('couldn’t be reloaded') } });

        // A position's requirements: nothing was being moved. And a read with a part that failed is not a read of it.
        const fields = { name: 'Doctor', requirements: [], baseRequirements: [] };
        const row = { id: 5, name: 'Medic' } as Parameters<typeof editPosition>[0];
        const edit = q.add(editPosition(row, fields, async () => { throw refusal('stale', 'STALE_LIST'); }));
        await tick();
        q.land({ ...chartNow(), positions: { state: 'unavailable' } } as unknown as StructureSubset, readOrder());
        expect(await edit).toMatchObject({ refusal: { edits: { name: 'Doctor' }, words: expect.stringMatching(/^Changed by someone else/) } });
    });

    it('no answer at all stops the run: nothing unsent looks saved, and the words do not claim it was not', async () => {
        refuse = () => new TypeError('Failed to fetch');
        void q.add(editRank(rows()[0], { name: 'A1' }, send));
        void order('C', 'B', 'A1');
        await answer();
        expect(sent).toHaveLength(1);
        expect(names()).toBe('A B C');
        expect(q.get().refusals.map((r) => r.words)).toEqual([
            'No response, so it may not have been saved. Check after the page reloads.',
            'Not sent: the previous save failed.',
        ]);
        await vi.advanceTimersByTimeAsync(5_000);
        expect(page.reads).toBe(1);
    });

    /** An ordinary refusal: the dispatcher answers it 500 with its words and a request id. */
    const ordinary = (words: string) => Object.assign(new Error(`${words} (ref: r1)`), { status: 500, requestId: 'r1' });

    it('an ordinary refusal answered 500 takes only its own act; two in a row stop the run', async () => {
        refuse = (a, p) => (a === 'admin:update_unit' && p.parentUnitId !== undefined ? ordinary('Parent unit not found in this organization.') : null);
        void q.add(nestUnit(server.units[1], null, send));
        void q.add(editRank(rows()[0], { name: 'A1' }, send));
        void order('C', 'B', 'A1');
        await drain();
        expect(names()).toBe('C B A1');
        expect(q.get().refusals.map((r) => r.words)).toEqual(['Parent unit not found in this organization.']);
        expect(q.get().saved).toBe(false);
        // Refusals in their own words are each about their own act, however many.
        refuse = (a) => (a === 'admin:update_unit' ? ordinary('That would put the unit inside itself.') : null);
        void q.add(nestUnit(server.units[1], null, send));
        void q.add(editUnit(server.units[0], { description: 'x' }, values('Command'), send));
        void q.add(editRank(rows()[0], { name: 'C1' }, send));
        await drain();
        expect(names()).toBe('C1 B A1');
        refuse = () => ordinary('An internal server error occurred.');
        sent = [];
        for (const r of rows()) void q.add(editRank(r, { name: `${r.name}x` }, send));
        await drain();
        expect(sent).toHaveLength(2);
        expect(q.get().refusals.at(-1)?.words).toBe('Not sent: the previous save failed.');
    });

    it('an edge’s page in place of an answer: nobody can tell, in plain words', async () => {
        refuse = () => Object.assign(new Error('RPC action admin:add_rank failed: HTTP 524: A timeout occurred'), { status: 524 });
        add('Cadet');
        await drain();
        const [r] = q.get().refusals;
        expect(r.unsure).toBe(true);
        expect(refusalTitle(r)).toBe('Rank “Cadet”: save not confirmed');
        expect(r.words).not.toMatch(/RPC|HTTP/);
    });

    it('another kind of act on the row leaves a refusal and what was typed', async () => {
        refuse = () => refusal('Too long.', undefined, 400);
        void q.add(editUnit(server.units[1], { description: 'long' }, { ...values('Wing'), description: 'long' }, send));
        await drain();
        refuse = null;
        void q.add(nestUnit(server.units[1], null, send));
        await drain();
        expect(q.get().refusals).toMatchObject([{ words: 'Too long.', draft: { form: 'unit-edit', id: 2 } }]);
    });

    it('two refused edits of one row are both kept; a save of one field leaves the other', async () => {
        refuse = () => refusal('No.', undefined, 400);
        void q.add(editRank(rows()[1], { name: 'B1' }, send));
        void q.add(editRank(rows()[1], { abbreviation: 'BB' }, send));
        await drain();
        expect(refusedEdits(q.get().refusals)?.edits).toEqual({ name: 'B1', abbreviation: 'BB' });
        refuse = null;
        void q.add(editRank(rows()[1], { name: 'B2' }, send));
        await drain();
        expect(refusedEdits(q.get().refusals)?.edits).toEqual({ abbreviation: 'BB' });
    });

    it('a requirement list refused as stale is not kept: it would only be refused again. The other fields are', async () => {
        const row = { id: 5, name: 'Medic' } as Parameters<typeof editPosition>[0];
        const typed = { name: 'Doctor', requirements: [], baseRequirements: [] };
        const no = async (code?: string) => { const out = q.add(editPosition(row, typed, async () => { throw refusal('no', code, code ? 409 : 400); })); await tick(); return out; };
        const stale = await no('STALE_LIST');
        expect(stale).toMatchObject({ refusal: { stale: true, words: expect.stringMatching(/^The requirements of Medic were changed/) } });
        expect(stale.ok ? null : stale.refusal.edits).toEqual({ name: 'Doctor' });
        // Refused for another reason, nothing about the list is known to be old: it goes back whole.
        const plain = await no();
        expect(plain.ok ? null : plain.refusal.edits).toEqual(typed);
    });

    it('a refused edit never comes back over a newer one of the same field', async () => {
        refuse = (_a, p) => (p.name === 'B1' ? refusal('No.', undefined, 400) : null);
        void q.add(editRank(rows()[1], { name: 'B1' }, send));
        void q.add(editRank(rows()[1], { name: 'B2' }, send));
        await answer();
        expect(refusedEdits(q.get().refusals)).toBeNull();
        await drain();
        expect(names()).toBe('A B2 C');
        expect(q.get().refusals).toEqual([]);
    });

    it('an order nobody can tell about keeps its words when the one behind it is not sent; one that saves clears a refused one', async () => {
        refuse = () => Object.assign(new Error('gone'), { status: 524 });
        void order('B', 'A', 'C');
        void order('B', 'C', 'A');
        await drain();
        expect(q.get().refusals.map((r) => r.unsure)).toEqual([true, false]);
        refuse = (_a, p) => ((p.ids as number[] | undefined)?.join() === '2,1,3' ? refusal('No.', undefined, 400) : null);
        void order('B', 'A', 'C');
        void order('B', 'C', 'A');
        await drain();
        expect(names()).toBe('B C A');
        expect(q.get().refusals).toEqual([]);
    });

    it('a refusal its own form would say is kept here once that form has gone', async () => {
        refuse = () => refusal('Held.', undefined, 409);
        const there = q.write('The change', () => send('x', {}), () => true);
        const said = expect(there).rejects.toThrow('Held.');
        await drain();
        await said;
        expect(q.get().refusals).toEqual([]);
        const gone = q.write('The change', () => send('x', {}), () => false);
        const thrown = expect(gone).rejects.toThrow('Held.');
        await drain();
        await thrown;
        expect(q.get().refusals).toMatchObject([{ what: 'The change', words: 'Held.' }]);
    });

    it('with no Structure page open it is told to the person', async () => {
        off();
        refuse = () => refusal('In use.', 'RANK_IN_USE');
        const tell = vi.fn();
        void q.add({ ...deleteRank(rows()[1], send), tell });
        await drain();
        expect(tell).toHaveBeenCalledWith('Deletion of B not saved', 'In use.');
    });
});

describe('what a read may take off the screen', () => {
    it('a read with a list that failed: the order waiting is still sent, and the answered acts stay drawn', async () => {
        void q.add(editRank(rows()[0], { name: 'A1' }, send));
        void order('C', 'B', 'A1');
        const failed = { ...chartNow(), ranks: { state: 'unavailable' }, units: { state: 'unavailable' } } as unknown as StructureSubset;
        q.land(failed, readOrder());
        await answer();
        q.land(failed, readOrder());
        expect(names()).toBe('C B A1');
        await drain();
        expect(sent.map((s) => s.payload.ids).filter(Boolean)).toEqual([[3, 2, 1]]);
        expect(q.get().refusals).toEqual([]);
    });

    it('a list that was never read: an order is refused in words, never taken as saved', async () => {
        q.reset();
        q.land({ ...chartNow(), ranks: { state: 'unavailable' } } as unknown as StructureSubset, readOrder());
        const out = await q.add(orderRanks([1, 2, 3], [3, 2, 1], send));
        expect(out.ok).toBe(false);
        expect(sent).toEqual([]);
        expect(q.get().saved).toBe(false);
    });

    it('a read that lands with a new row before its add answers: the order names it once', () => {
        const ids = new Map([[-1, 41]]);
        expect(mergedOrder([1, 2, 41], [-1, 1, 2, 41].map((id) => ids.get(id) ?? id))).toEqual([41, 1, 2]);
    });

    it('a read begun before the answer does not undraw the act; one begun after it settles it', async () => {
        const early = { chart: chartNow(), begun: readOrder() };
        void order('C', 'B', 'A');
        await answer();
        page = { ...page, ...early };
        q.land(early.chart, early.begun);
        expect(names()).toBe('C B A');
        read();
        expect(names()).toBe('C B A');
        expect(q.get().entries).toEqual([]);
    });
});
