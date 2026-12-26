import { describe, expect, it } from 'vitest';
import {
    READ_MEMORY_ENTRIES, READ_MEMORY_MS, READ_MEMORY_SIGNALS, RULED_IN, createReadMemory, heardByStaffAlone, isRuledIn, memoryScopeOf,
    type ReadMemory, type RememberAsk, type RememberedQuery, type ScopeViewer,
} from '../lib/readMemory';
import { marketplaceActions } from '../api/actions/marketplace';
import { isStaffEvent } from '../lib/db/common';

// Going back to a page: what the tab remembers, for whom, for how long, and what forgets it. Pure, with the caller's clock. Each
// rule fails here if it is undone.

const OK = { status: 'ok' } as const;
/** A whole, drawable answer of each query ruled in. A query without one fails below. */
const WHOLE: Record<RememberedQuery, unknown> = {
    fleet_register: { hulls: { ...OK, rows: [{ id: 1 }] }, funnel: OK, privateByCapability: OK },
    fleet_berths: { berths: { ...OK, rows: [{ id: 1 }] }, unplaced: OK },
    fleet_groups: { groups: { ...OK, rows: [{ id: 1 }] }, unplaced: OK },
    logistics_short: { rows: [{ refId: 1 }], total: 1, levelled: 1 },
    qm_inventory: { rows: [{ id: 1 }], cut: false },
    blueprint_craftable: [{ itemName: 'MedPen' }],
    academy_courses: { rows: [{ id: 'c' }], next: null },
    academy_runs: { rows: [{ id: 'r' }], next: null },
    eam_log: { rows: [{ id: 'e', live: false }], next: null },
};
const QUERIES = Object.keys(RULED_IN) as RememberedQuery[];
const ME = 'member 1';
const KIT: RememberAsk = { query: 'logistics_short', params: 'kit' };
const COURSES: RememberAsk = { query: 'academy_courses', params: 'all|25' };

function setup() {
    let at = 1_000;
    const memory = createReadMemory(() => at);
    memory.live(true);
    memory.enter(ME);
    return { memory, pass: (ms: number) => { at += ms; } };
}
const land = (memory: ReadMemory, ask: RememberAsk, data: unknown = WHOLE[ask.query], scope = ME) => memory.keep(memory.began(scope, ask), data);

describe('what is kept', () => {
    it.each(QUERIES)('%s: its last whole answer, with the moment it landed', (query) => {
        const { memory, pass } = setup();
        land(memory, { query });
        pass(500);
        expect(memory.recall(ME, { query })).toEqual({ data: WHOLE[query], at: 1_000, epoch: expect.any(String) });
    });

    it('a newer answer replaces it', () => {
        const { memory } = setup();
        land(memory, COURSES);
        land(memory, COURSES, { rows: [{ id: 'newer' }], next: null });
        expect(memory.recall(ME, COURSES)?.data).toEqual({ rows: [{ id: 'newer' }], next: null });
    });

    it('is the exact query: another kind, filter or size is another answer', () => {
        const { memory } = setup();
        land(memory, KIT);
        expect(memory.recall(ME, { query: 'logistics_short', params: 'commodity' })).toBeNull();
        expect(memory.recall(ME, { query: 'logistics_short' })).toBeNull();
    });

    it.each([
        ['fleet_register', { hulls: { ...OK, rows: [] }, funnel: OK, privateByCapability: OK }],
        ['fleet_berths', { berths: { ...OK, rows: [] }, unplaced: OK }],
        ['fleet_groups', { groups: { ...OK, rows: [] }, unplaced: OK }],
        ['logistics_short', { rows: [], total: 0, levelled: 4 }],
        ['qm_inventory', { rows: [], cut: false }],
        ['blueprint_craftable', []],
        ['academy_courses', { rows: [], next: null }],
        ['academy_runs', { rows: [], next: null }],
        ['eam_log', { rows: [], next: null }],
    ] as Array<[RememberedQuery, unknown]>)('%s answered with nothing in it: not kept, and the answer before it goes', (query, empty) => {
        const { memory } = setup();
        land(memory, { query });
        land(memory, { query }, empty);
        expect(memory.recall(ME, { query })).toBeNull();
        expect(memory.size()).toBe(0);
    });

    it.each([
        ['fleet_register', { hulls: { ...OK, rows: [{ id: 1 }] }, funnel: { status: 'unavailable' }, privateByCapability: OK }],
        ['fleet_register', { hulls: { ...OK, rows: [{ id: 1 }] }, funnel: OK, privateByCapability: { status: 'unavailable' } }],
        ['fleet_register', { hulls: { status: 'unavailable' }, funnel: OK, privateByCapability: OK }],
        ['fleet_berths', { berths: { ...OK, rows: [{ id: 1 }] }, unplaced: { status: 'unavailable' } }],
        ['fleet_groups', { groups: { ...OK, rows: [{ id: 1 }] }, unplaced: { status: 'unavailable' } }],
    ] as Array<[RememberedQuery, unknown]>)('%s with a block that could not be read is not kept', (query, part) => {
        const { memory } = setup();
        land(memory, { query }, part);
        expect(memory.recall(ME, { query })).toBeNull();
    });

    it('a page of the log holding a live message is not kept: nothing remembered is called live', () => {
        const { memory } = setup();
        land(memory, { query: 'eam_log' }, { rows: [{ id: 'a', live: false }, { id: 'b', live: true }], next: null });
        expect(memory.recall(ME, { query: 'eam_log' })).toBeNull();
    });

    it('a query nobody ruled in is never kept', () => {
        const { memory } = setup();
        const ask = { query: 'intel_index' } as unknown as RememberAsk;
        memory.keep(memory.began(ME, ask), { rows: [{ id: 1 }] });
        expect(memory.recall(ME, ask)).toBeNull();
        expect(memory.size()).toBe(0);
        expect([isRuledIn('fleet_register'), isRuledIn('fleet_hull'), isRuledIn('toString')]).toEqual([true, false, false]);
    });

    it('for five minutes', () => {
        const { memory, pass } = setup();
        land(memory, COURSES);
        pass(READ_MEMORY_MS);
        expect(memory.recall(ME, COURSES)).not.toBeNull();
        pass(1);
        expect(memory.recall(ME, COURSES)).toBeNull();
        expect(memory.size()).toBe(0);
    });

    it('an answer past its five minutes is not held past the next keep, even under the cut', () => {
        const { memory, pass } = setup();
        land(memory, COURSES);
        land(memory, KIT);
        pass(READ_MEMORY_MS + 1);
        land(memory, { query: 'academy_runs' });
        expect(memory.size()).toBe(1);
    });

    it('nor past the next recall, whatever it asks for', () => {
        const { memory, pass } = setup();
        land(memory, COURSES);
        pass(60_000);
        land(memory, KIT);
        pass(READ_MEMORY_MS - 60_000 + 1);
        expect(memory.recall(ME, KIT)).not.toBeNull();
        expect(memory.size()).toBe(1);
        memory.recall(ME, { query: 'eam_log' });
        pass(60_000);
        memory.recall(ME, { query: 'eam_log' });
        expect(memory.size()).toBe(0);
    });

    it('two hundred answers, the oldest gone first', () => {
        const { memory } = setup();
        for (let i = 0; i <= READ_MEMORY_ENTRIES; i++) land(memory, { query: 'academy_courses', params: String(i) });
        expect(memory.size()).toBe(READ_MEMORY_ENTRIES);
        expect(memory.recall(ME, { query: 'academy_courses', params: '0' })).toBeNull();
        expect(memory.recall(ME, { query: 'academy_courses', params: '1' })).not.toBeNull();
    });
});

// Every keep sweeps first, a refused one too, so an aged answer never outlives the next keep.
describe('the bound holds at a refused keep', () => {
    const RUNS: RememberAsk = { query: 'academy_runs' };
    it('an answer kept at t0, five minutes and a millisecond on, a keep refused as empty: nothing is held', () => {
        const { memory, pass } = setup();
        land(memory, COURSES);
        expect(memory.size()).toBe(1);
        pass(READ_MEMORY_MS + 1);
        land(memory, RUNS, { rows: [], next: null });
        expect(memory.size()).toBe(0);
    });

    it('nor past a keep refused for a moved epoch', () => {
        const { memory, pass } = setup();
        land(memory, COURSES);
        const ticket = memory.began(ME, KIT);
        memory.enter('member 2');
        memory.enter(ME);
        land(memory, COURSES);
        pass(READ_MEMORY_MS + 1);
        memory.keep(ticket, WHOLE.logistics_short);
        expect(memory.size()).toBe(0);
    });
});

describe('while the live stream is not open', () => {
    it('nothing is kept, nothing is recalled, and nothing on screen stands', () => {
        const { memory } = setup();
        land(memory, COURSES);
        const answer = memory.recall(ME, COURSES);
        expect(answer).not.toBeNull();
        memory.live(false);
        expect(memory.size()).toBe(0);
        expect(memory.stands(COURSES, answer!)).toBe(false);
        land(memory, COURSES);
        expect(memory.size()).toBe(0);
        expect(memory.recall(ME, COURSES)).toBeNull();
    });

    it('a read that began before it opened keeps nothing; one after does', () => {
        const { memory } = setup();
        memory.live(false);
        const before = memory.began(ME, COURSES);
        memory.live(true);
        memory.keep(before, WHOLE.academy_courses);
        expect(memory.size()).toBe(0);
        land(memory, COURSES);
        expect(memory.size()).toBe(1);
    });

    it('a memory never told the stream is open keeps nothing', () => {
        const memory = createReadMemory(() => 1_000);
        memory.enter(ME);
        land(memory, COURSES);
        expect(memory.size()).toBe(0);
    });
});

describe('a query heard on the staff stream alone', () => {
    it.each(QUERIES)('%s: marked as the server routes its signals', (query) => {
        expect(heardByStaffAlone(query)).toBe(RULED_IN[query].signals.every((e) => isStaffEvent(e)));
        expect(RULED_IN[query].signals.some((e) => isStaffEvent(e))).toBe(heardByStaffAlone(query));
    });

    it('Craftable is one: blueprint_update reaches staff alone', () => {
        expect(isStaffEvent('blueprint_update')).toBe(true);
        expect(heardByStaffAlone('blueprint_craftable')).toBe(true);
    });
});

describe('whose it is', () => {
    it('another scope recalls nothing, and the first finds nothing when it comes back', () => {
        const { memory } = setup();
        land(memory, COURSES);
        expect(memory.recall('member 2', COURSES)).toBeNull();
        // Asked as a page renders, so it is the provider's `enter` (or the page's own read) that empties it.
        expect(memory.recall(ME, COURSES)).not.toBeNull();
        memory.began('member 2', COURSES);
        expect(memory.recall(ME, COURSES)).toBeNull();
        memory.enter(ME);
        expect(memory.recall(ME, COURSES)).toBeNull();
    });

    it('a change of scope empties it, a sign-out (no scope) too', () => {
        for (const next of ['member 1, another role', null]) {
            const { memory } = setup();
            land(memory, COURSES);
            memory.enter(next);
            expect(memory.size()).toBe(0);
        }
    });

    it('a read that began under another scope keeps nothing', () => {
        const { memory } = setup();
        const ticket = memory.began(ME, COURSES);
        memory.enter('member 1, another role');
        memory.keep(ticket, WHOLE.academy_courses);
        expect(memory.size()).toBe(0);
    });

    const viewer: ScopeViewer = {
        id: 7, organizationId: 'org-1', role: 'Member', roleId: 3, permissions: ['fleet:view', 'qm:view'], unit: { id: 2 },
        clearanceLevel: { id: 4, level: 1 }, limitingMarkers: [{ id: 9 }],
    };
    const features = { fleet: { enabled: true } };

    it('nobody signed in, or no org, is no scope', () => {
        expect(memoryScopeOf(null, features)).toBeNull();
        expect(memoryScopeOf({ ...viewer, organizationId: null }, features)).toBeNull();
    });

    it.each([
        ['the member', { ...viewer, id: 8 }, features],
        ['the org', { ...viewer, organizationId: 'org-2' }, features],
        ['the role', { ...viewer, roleId: 4 }, features],
        ['a permission gained', { ...viewer, permissions: ['fleet:view', 'qm:view', 'qm:manage'] }, features],
        ['a permission lost', { ...viewer, permissions: ['fleet:view'] }, features],
        ['the unit', { ...viewer, unit: null }, features],
        ['the clearance', { ...viewer, clearanceLevel: null }, features],
        ['a caveat', { ...viewer, limitingMarkers: [] }, features],
        ['a module switched off', viewer, { fleet: { enabled: false } }],
    ] as Array<[string, ScopeViewer, unknown]>)('%s changed is another scope', (_what, who, on) => {
        expect(memoryScopeOf(who, on)).not.toBe(memoryScopeOf(viewer, features));
    });

    it('the same member read again, in another order, is the same scope', () => {
        expect(memoryScopeOf({ ...viewer, permissions: ['qm:view', 'fleet:view'] }, { fleet: { enabled: true } })).toBe(memoryScopeOf(viewer, features));
    });
});

describe('what forgets it', () => {
    it.each([
        ['fleet_update', ['fleet_register', 'fleet_berths', 'fleet_groups']],
        ['qm:inventory_update', ['logistics_short', 'qm_inventory']],
        ['qm:issuance_update', ['logistics_short', 'qm_inventory']],
        ['warehouse:stock_update', ['logistics_short']],
        ['warehouse:catalog_update', ['logistics_short']],
        ['blueprint_update', ['blueprint_craftable']],
        ['academy_update', ['academy_courses', 'academy_runs']],
        ['eam_update', ['eam_log']],
        ['user_update', QUERIES], ['features_update', QUERIES], ['settings_update', QUERIES], ['reference_update', QUERIES],
    ] as Array<[string, RememberedQuery[]]>)('%s takes its own queries and no other', (signal, gone) => {
        const { memory } = setup();
        for (const query of QUERIES) land(memory, { query });
        memory.heard(signal);
        expect(READ_MEMORY_SIGNALS).toContain(signal);
        for (const query of QUERIES) expect([query, memory.recall(ME, { query }) === null]).toEqual([query, gone.includes(query)]);
    });

    it('every answer of the query goes, whatever it was asked with', () => {
        const { memory } = setup();
        land(memory, KIT);
        land(memory, { query: 'logistics_short', params: 'commodity' });
        memory.heard('qm:inventory_update');
        expect(memory.size()).toBe(0);
    });

    it.each([
        ['fleet:retire_hull', 'fleet_register'], ['fleet:create_berth', 'fleet_berths'], ['fleet:update_group', 'fleet_groups'],
        ['operation:bring_hull', 'fleet_register'], ['admin:update_user', 'fleet_register'], ['warehouse:count_stock', 'logistics_short'], ['qm:set_level', 'logistics_short'],
        ['qm:issue_direct', 'qm_inventory'], ['qm:count_inventory', 'qm_inventory'], ['blueprint:delete', 'blueprint_craftable'],
        ['personnel:record_departure', 'fleet_register'], ['hr:post_transfer', 'fleet_groups'], ['alliance:name_flyer', 'fleet_register'],
        ['marketplace:deliver_stage', 'logistics_short'], ['marketplace:deliver_stage', 'qm_inventory'],
        ['academy:approve_course', 'academy_courses'], ['academy:create_session', 'academy_runs'], ['broadcast:eam_stand_down', 'eam_log'],
    ] as Array<[string, RememberedQuery]>)('this member\'s own %s takes %s', (action, query) => {
        const { memory } = setup();
        land(memory, { query });
        memory.acted(action);
        expect(memory.recall(ME, { query })).toBeNull();
    });

    it('an action that only reads, and an act elsewhere, take nothing', () => {
        const { memory } = setup();
        for (const query of QUERIES) land(memory, { query });
        for (const action of ['qm:list_inventory', 'qm:get_overview', 'operation:get_details', 'blueprint:list_requests', 'user:heartbeat', 'notifications:mark_read', 'radio:auth']) memory.acted(action);
        expect(memory.size()).toBe(QUERIES.length);
    });

    it('of the Marketplace\'s actions these alone are reads (Home\'s widget sends two a visit); every other, and one not yet written, is an act', () => {
        const reads = [
            'contract_page', 'contracts', 'get_categories', 'listing', 'my_listings', 'my_reports', 'org_trades', 'report_contract_view', 'report_desk',
            'shelf', 'thread', 'trader_record',
        ].map((verb) => `marketplace:${verb}`);
        const acts: string[] = [];
        const { memory } = setup();
        for (const action of [...Object.keys(marketplaceActions), 'marketplace:settle_everything']) {
            for (const query of QUERIES) land(memory, { query });
            memory.acted(action);
            if (memory.size() === QUERIES.length) continue;
            acts.push(action);
            expect(QUERIES.filter((query) => memory.recall(ME, { query }) === null)).toEqual(['logistics_short', 'qm_inventory', 'blueprint_craftable']);
        }
        expect(Object.keys(marketplaceActions).filter((action) => !acts.includes(action)).sort()).toEqual(reads);
        expect(acts).toContain('marketplace:settle_everything');
        // The names are the Marketplace's own: the same word elsewhere is an act.
        for (const action of ['qm:contracts', 'blueprint:shelf']) {
            land(memory, KIT);
            memory.acted(action);
            expect([action, memory.recall(ME, KIT)]).toEqual([action, null]);
        }
    });

    it('a read that began before a signal or an act keeps nothing after it', () => {
        for (const overtake of [(m: ReadMemory) => m.heard('academy_update'), (m: ReadMemory) => m.heard('user_update'), (m: ReadMemory) => m.acted('academy:approve_course'), (m: ReadMemory) => m.clear()]) {
            const { memory } = setup();
            const ticket = memory.began(ME, COURSES);
            overtake(memory);
            memory.keep(ticket, WHOLE.academy_courses);
            expect(memory.size()).toBe(0);
            land(memory, COURSES);
            expect(memory.recall(ME, COURSES)).not.toBeNull();
        }
    });

    it('a read that failed takes its own answer, so nothing remembered is drawn after a failed read', () => {
        const { memory } = setup();
        land(memory, COURSES);
        land(memory, { query: 'academy_courses', params: 'draft|25' });
        for (const failure of [Object.assign(new Error('x'), { status: 500 }), new Error('network'), null]) {
            land(memory, COURSES);
            memory.failed(memory.began(ME, COURSES), failure);
            expect(memory.recall(ME, COURSES)).toBeNull();
            expect(memory.recall(ME, { query: 'academy_courses', params: 'draft|25' })).not.toBeNull();
        }
    });

    it('a 404 takes every answer of the query', () => {
        const { memory } = setup();
        land(memory, COURSES);
        land(memory, { query: 'academy_courses', params: 'draft|25' });
        land(memory, KIT);
        memory.failed(memory.began(ME, COURSES), { status: 404 });
        expect(memory.recall(ME, { query: 'academy_courses', params: 'draft|25' })).toBeNull();
        expect(memory.recall(ME, KIT)).not.toBeNull();
    });

    it.each([
        ['a 401', { status: 401 }], ['a 403 (a ban, a suspension, a permission or a module gone)', { status: 403 }], ['a closed platform', { status: 503, closed: true }],
    ])('%s takes everything', (_what, failure) => {
        const { memory } = setup();
        for (const query of QUERIES) land(memory, { query });
        memory.failed(memory.began(ME, COURSES), failure);
        expect(memory.size()).toBe(0);
    });
});

describe('what an answer on screen stands by', () => {
    const DRAFTS: RememberAsk = { query: 'academy_courses', params: 'draft|25' };
    /** An answer a page opened on, its listener's count, and the memory. */
    const drawn = () => {
        const { memory, pass } = setup();
        land(memory, COURSES);
        land(memory, DRAFTS);
        land(memory, KIT);
        const answer = memory.recall(ME, COURSES);
        if (!answer) throw new Error('nothing recalled');
        let told = 0;
        const stop = memory.subscribe(() => { told += 1; });
        return { memory, pass, stands: () => memory.stands(COURSES, answer), told: () => told, stop };
    };

    it.each([
        ['its own signal', (m) => m.heard('academy_update')],
        ['a member changed', (m) => m.heard('user_update')],
        ['a module, a setting or a list changed', (m) => m.heard('features_update')],
        ['this member\'s act that may have moved it', (m) => m.acted('academy:approve_course')],
        ['a 401 or a 403 to another query', (m) => m.failed(m.began(ME, KIT), { status: 403 })],
        ['a closed platform', (m) => m.failed(m.began(ME, KIT), { status: 503, closed: true })],
        ['a 404 to its query', (m) => m.failed(m.began(ME, DRAFTS), { status: 404 })],
        ['a read of it that failed, overtaken or not', (m) => m.failed(m.began(ME, COURSES), { status: 500 })],
        ['everything forgotten', (m) => m.clear()],
        ['another scope', (m) => m.enter('member 1, another role')],
    ] as Array<[string, (m: ReadMemory) => void]>)('%s: it no longer stands, its page is told, and it never stands again', (_what, forget) => {
        const { memory, stands, told, stop } = drawn();
        expect(stands()).toBe(true);
        forget(memory);
        expect([stands(), told() > 0]).toEqual([false, true]);
        memory.enter(ME);
        land(memory, COURSES);
        expect(stands()).toBe(false);
        stop();
        const before = told();
        memory.clear();
        expect(told()).toBe(before);
    });

    it('five minutes', () => {
        const { pass, stands } = drawn();
        pass(READ_MEMORY_MS);
        expect(stands()).toBe(true);
        pass(1);
        expect(stands()).toBe(false);
    });

    it.each([
        ['another query\'s signal', (m) => m.heard('qm:inventory_update')],
        ['an act elsewhere, and one that only reads', (m) => { m.acted('qm:issue_direct'); m.acted('academy:list_runs'); }],
        ['another answer of its query that failed', (m) => m.failed(m.began(ME, DRAFTS), { status: 500 })],
        ['a newer answer kept for it', (m) => land(m, COURSES)],
        ['a full memory that let it go', (m) => { for (let i = 0; i <= READ_MEMORY_ENTRIES; i++) land(m, { query: 'academy_courses', params: String(i) }); }],
    ] as Array<[string, (m: ReadMemory) => void]>)('%s leaves it standing', (_what, other) => {
        const { memory, stands } = drawn();
        other(memory);
        expect(stands()).toBe(true);
    });

    it('recalling and keeping tell nobody: a page may ask as it renders', () => {
        const { memory, told } = drawn();
        memory.recall(ME, COURSES);
        memory.recall('member 2', COURSES);
        land(memory, COURSES);
        expect(told()).toBe(0);
    });
});
