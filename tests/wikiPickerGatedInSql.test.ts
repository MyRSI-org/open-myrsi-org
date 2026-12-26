import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The picker gates every kind IN SQL before the cut. It had read 25 candidates a round by name and gated them after, so
// rows the reader may not read took the candidates' places: a visible match went missing behind a hundred hidden ones, and
// whether a kind was in `narrow` counted them (a count oracle on hidden operations, members, hulls, subjects and
// requests). Now each kind's read rule is in its query (records already were), so what is shown and `narrow` are the same
// with any number of hidden rows beside them.
// =============================================================================

const h = vi.hoisted(() => ({ world: null as unknown as import('./fixtures/wikiWorld').World }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

import { makeWorld, clientOf, type Row } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, U, OP, PLANTED, ALL_VIEW } from './fixtures/wikiWorldSeed';
import { readWikiLinkTargets, resolveRefs } from '../lib/db/wikiLinks';
import { isArchivedRow } from '../lib/fleet/condition';
import type { WikiLinkKind } from '../lib/wiki/linkNode';

let org: string;
beforeEach(() => { org = newOrg(); h.world = makeWorld(seedWiki(org)); });

/** The picker's answer in a fresh world, then in one with `crowd` added: the two must be the same. */
const quietAndCrowded = async (q: string, kind: WikiLinkKind, extra: (o: string) => Partial<Record<string, Row[]>>, crowd: (o: string) => Partial<Record<string, Row[]>>, who = viewer) => {
    const fresh = (rows: (o: string) => Partial<Record<string, Row[]>>) => {
        org = newOrg();
        const base = seedWiki(org);
        const add = rows(org);
        for (const [t, list] of Object.entries(add)) base[t] = [...(base[t] ?? []), ...(list ?? [])];
        h.world = makeWorld(base);
        return readWikiLinkTargets(org, who(org), q, [kind]);
    };
    const quiet = await fresh(extra);
    const crowded = await fresh((o) => {
        const a = extra(o);
        const b = crowd(o);
        const out: Partial<Record<string, Row[]>> = { ...a };
        for (const [t, list] of Object.entries(b)) out[t] = [...(out[t] ?? []), ...(list ?? [])];
        return out;
    });
    return { quiet, crowded };
};
const uuid = (prefix: string, n: number) => `${prefix}-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('operations: the Operations module\'s full verdict in SQL', () => {
    const op = (o: string, n: number, name: string, extra: Row = {}) => ({ id: uuid('0c000000', n), organization_id: o, name, status: 'Active', owner_id: U.high, clearance_level: 0, ...extra });

    it('one visible match is shown whatever a hundred level-3 matches sort before it', async () => {
        const { quiet, crowded } = await quietAndCrowded('Deepwater', 'operation',
            (o) => ({ operations: [op(o, 1000, 'Deepwater visible')] }),
            (o) => ({ operations: Array.from({ length: 100 }, (_v, i) => op(o, 10 + i, `Deepwater ${String(i).padStart(3, '0')}`, { clearance_level: 3 })) }));
        expect(crowded).toEqual(quiet);
        expect(crowded.targets.operation?.map((t) => t.title)).toEqual(['Deepwater visible']);
        expect(crowded.narrow).toEqual(['operation']);
    });

    it('eight visible matches: not in narrow, with or without a hundred hidden ones before them', async () => {
        const { quiet, crowded } = await quietAndCrowded('Deepwater', 'operation',
            (o) => ({ operations: Array.from({ length: 8 }, (_v, i) => op(o, 900 + i, `Deepwater z${i}`)) }),
            (o) => ({ operations: Array.from({ length: 100 }, (_v, i) => op(o, 10 + i, `Deepwater a${String(i).padStart(3, '0')}`, { clearance_level: 3 })) }));
        expect(quiet.narrow).toEqual([]);
        expect(crowded).toEqual(quiet);
        expect(crowded.targets.operation).toHaveLength(8);
    });

    it('drafts, PIN operations and caveated ones of others never take a place; the reader\'s own and a manager\'s are offered', async () => {
        const { quiet, crowded } = await quietAndCrowded('Deepwater', 'operation',
            (o) => ({ operations: [op(o, 1000, 'Deepwater visible')] }),
            (o) => ({
                operations: [
                    ...Array.from({ length: 40 }, (_v, i) => op(o, 10 + i, `Deepwater d${i}`, { status: 'Planning' })),
                    ...Array.from({ length: 40 }, (_v, i) => op(o, 100 + i, `Deepwater p${i}`, { is_special: true })),
                    ...Array.from({ length: 40 }, (_v, i) => op(o, 200 + i, `Deepwater c${i}`)),
                ],
                operation_limiting_markers: Array.from({ length: 40 }, (_v, i) => ({ operation_id: uuid('0c000000', 200 + i), marker_id: 1 })),
            }));
        expect(crowded).toEqual(quiet);
        // The owner reads their own operation above their clearance (the owner leg).
        expect((await readWikiLinkTargets(org, viewer(org), 'Op Mine', ['operation'])).targets.operation?.map((t) => t.id)).toEqual([OP.mine]);
        // operations:manage reads every one, a draft included.
        const manager = viewer(org, { permissions: [...ALL_VIEW, 'operations:manage'] });
        expect((await readWikiLinkTargets(org, manager, 'Quietdraft', ['operation'])).targets.operation?.map((t) => t.title)).toEqual([PLANTED.draftOpName]);
    });
});

describe('hulls: Fleet\'s claim visibility in SQL', () => {
    const hull = (o: string, id: number, name: string, extra: Row = {}) => ({
        id, organization_id: o, user_id: U.high, ship_id: 41, custom_name: name, claim_level: 'visible', org_owned: false, archived_at: null, status: 'Active', ...extra,
    });

    it('a visible hull is shown whatever private, retired, departed members\' and Clients\' hulls sort before it', async () => {
        const { quiet, crowded } = await quietAndCrowded('Zed', 'hull',
            (o) => ({ user_ships: [hull(o, 9000, 'Zed shared')] }),
            (o) => ({
                user_ships: [
                    ...Array.from({ length: 30 }, (_v, i) => hull(o, 100 + i, `Zed private ${i}`, { claim_level: 'private' })),
                    ...Array.from({ length: 30 }, (_v, i) => hull(o, 200 + i, `Zed departed ${i}`, { user_id: U.departed })),
                    ...Array.from({ length: 30 }, (_v, i) => hull(o, 300 + i, `Zed client ${i}`, { user_id: U.client })),
                    ...Array.from({ length: 30 }, (_v, i) => hull(o, 400 + i, `Zed retired ${i}`, { archived_at: '2026-01-01T00:00:00Z' })),
                ],
            }));
        expect(crowded).toEqual(quiet);
        expect(crowded.targets.hull?.map((t) => t.id)).toEqual(['9000']);
    });

    it('the reader\'s own private hull and the org\'s own hull are offered', async () => {
        h.world.tables.user_ships.push(hull(org, 60, 'Fleet tender', { org_owned: true, user_id: U.high }));
        expect((await readWikiLinkTargets(org, viewer(org), 'My Private', ['hull'])).targets.hull?.map((t) => t.id)).toEqual(['53']);
        expect((await readWikiLinkTargets(org, viewer(org), 'Fleet tender', ['hull'])).targets.hull?.map((t) => t.id)).toEqual(['60']);
    });

    // A v15 'Sold' hull (status Sold, archived_at NULL) is retired to Fleet (isArchivedRow); the picker's SQL read it as
    // live, so Sold hulls took the candidates' places (a count oracle on hulls the reader may not open).
    it('Sold hulls (another member\'s, the org\'s) sorting first take no place: the same answer as with none', async () => {
        const { quiet, crowded } = await quietAndCrowded('Zed', 'hull',
            (o) => ({ user_ships: Array.from({ length: 8 }, (_v, i) => hull(o, 9000 + i, `Zed v${i}`)) }),
            (o) => ({
                user_ships: [
                    ...Array.from({ length: 30 }, (_v, i) => hull(o, 100 + i, `Zed sold ${i}`, { status: 'Sold' })),
                    ...Array.from({ length: 30 }, (_v, i) => hull(o, 200 + i, `Zed org sold ${i}`, { status: 'Sold', org_owned: true })),
                ],
            }));
        expect(crowded).toEqual(quiet);
        expect(crowded.targets.hull).toHaveLength(8);
        expect(crowded.narrow).toEqual([]);
    });

    it('parity with gateHulls: the picker offers exactly the live hulls the gate resolves for the reader', async () => {
        const cases: Array<[number, Row]> = [
            [700, {}], [701, { status: 'Sold' }], [702, { archived_at: '2026-01-01T00:00:00Z' }], [703, { claim_level: 'private' }],
            [704, { claim_level: 'loanable' }], [705, { claim_level: 'pledged' }], [706, { org_owned: true }], [707, { org_owned: true, status: 'Sold' }],
            [708, { org_owned: true, archived_at: '2026-01-01T00:00:00Z' }], [709, { user_id: U.reader }], [710, { user_id: U.reader, status: 'Sold' }],
            [711, { user_id: U.reader, archived_at: '2026-01-01T00:00:00Z' }], [712, { user_id: U.departed }], [713, { user_id: U.client }],
            [714, { status: 'Stored' }], [715, { status: 'Damaged' }],
        ];
        h.world.tables.user_ships = cases.map(([id, extra]) => hull(org, id, `Parity ${id}`, extra));
        const offered = new Set((await readWikiLinkTargets(org, viewer(org), 'Parity', ['hull'])).targets.hull?.map((t) => t.id) ?? []);
        const resolved = await resolveRefs(org, viewer(org), cases.map(([id]) => ({ kind: 'hull' as const, id: String(id) })));
        const live = cases.filter(([id]) => !isArchivedRow(h.world.tables.user_ships.find((x) => x.id === id) as { archived_at: string | null; status: string }));
        const expected = new Set(live.filter(([id]) => resolved.has(`hull:${id}`)).map(([id]) => String(id)));
        expect([...offered].sort()).toEqual([...expected].sort());
        expect(expected).toEqual(new Set(['700', '704', '705', '706', '709', '714', '715']));
    });
});

describe('requests: the request rule in SQL', () => {
    const req = (o: string, id: string, clientId: number, at: string) => ({ id, organization_id: o, service_type: 'Medical', client_id: clientId, lead_responder_id: null, created_at: at });

    it('off the board: the reader\'s own request is shown whatever 120 newer requests of others match', async () => {
        const { quiet, crowded } = await quietAndCrowded('SR-', 'request',
            (o) => ({ service_requests: [req(o, 'SR-ZZZZZZ', U.reader, '2025-01-01T00:00:00Z')] }),
            (o) => ({ service_requests: Array.from({ length: 120 }, (_v, i) => req(o, `SR-C${String(i).padStart(5, '0')}`, U.high, '2026-06-01T00:00:00Z')) }));
        expect(crowded).toEqual(quiet);
        expect(crowded.targets.request?.map((t) => t.id)).toEqual(['SR-ZZZZZZ']);
    });

    it('a responder is offered the request they respond to', async () => {
        const responder = viewer(org, { id: U.owner });
        expect((await readWikiLinkTargets(org, responder, 'SR-', ['request'])).targets.request?.map((t) => t.id)).toEqual(['SR-BBBBBB']);
    });
});

describe('subjects: Intelligence\'s listing rule in SQL (the Index\'s own search)', () => {
    const subject = (o: string, n: number, handle: string) => ({ id: uuid('5b000000', n), organization_id: o, kind: 'person', handle });
    const record = (o: string, n: number, subjectN: number, level: number) => ({
        id: uuid('9e000000', n), organization_id: o, subject_id: uuid('5b000000', subjectN), record_kind: 'sighting', origin: 'local',
        classification_level: level, created_by_id: U.high, summary: 's', source_feed_id: null, source_organization_id: null, created_at: '2026-01-01T00:00:00Z',
    });

    it('a listed subject is shown whatever subjects listed only on level-3 records sort before it (110 of them)', async () => {
        const { quiet, crowded } = await quietAndCrowded('Zq', 'subject',
            (o) => ({ intel_subjects: [subject(o, 9000, 'Zq listed')], intel_reports: [record(o, 9000, 9000, 0)] }),
            (o) => ({
                intel_subjects: Array.from({ length: 110 }, (_v, i) => subject(o, 100 + i, `Zq hidden ${i}`)),
                intel_reports: Array.from({ length: 110 }, (_v, i) => record(o, 100 + i, 100 + i, 3)),
            }));
        expect(crowded).toEqual(quiet);
        expect(crowded.targets.subject?.map((t) => t.title)).toEqual(['Zq listed']);
        // The candidates came from the Index's search, asked as this reader.
        expect(h.world.rpcs.some((r) => r.fn === 'intel_index_page' && r.args.p_q === 'Zq' && r.args.p_level === 1)).toBe(true);
    });
});
