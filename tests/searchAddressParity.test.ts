// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Every row opens its record, never a module's front page. Each kind's link, as the real kinds build it from the fixture
// world, passes the bell's link check (isNotificationLink) and parses (lib/addressable.ts) to an entity of that kind's
// record with the hit's own id; a report opens on its subject's record. A model's member-owned hulls open Hulls filtered
// to the model. A stock item opens its store's page on that item.
// =============================================================================

const h = vi.hoisted(() => ({ fake: null as null | { client: { from: (t: string) => unknown; rpc: (f: string, a: Record<string, unknown>) => unknown } } }));

vi.mock('../lib/supabaseServer', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/supabaseServer')>();
    return {
        ...actual,
        supabase: {
            from: (t: string) => { if (!h.fake) throw new Error('no fake'); return h.fake.client.from(t); },
            rpc: (f: string, a: Record<string, unknown>) => { if (!h.fake) throw new Error('no fake'); return h.fake.client.rpc(f, a); },
        },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});

import { cache } from '../lib/cache';
import { runSearch } from '../lib/db/search/run';
import { registeredKinds } from '../lib/db/search/registry';
import { liveGateMaps } from '../api/actions/search';
import { parseSearchQuery } from '../lib/search/parseQuery';
import { isNotificationLink } from '../lib/notificationSpine';
import { parseAddress, type EntityKind, type GovernmentRecordKind } from '../lib/addressable';
import type { SearchHit, SearchKind } from '../lib/search/kinds';
import { baseWorld, fakeOf, VIEWERS, ORG, NOW, TERM } from './fixtures/searchWorld';

/** The record each kind opens. */
const OPENS: Partial<Record<SearchKind, EntityKind>> = {
    member: 'member', request: 'request', operation: 'operation', subject: 'subject', report: 'subject', wiki: 'page', hull: 'hull',
    advisory: 'subject', case: 'case',
    // An event opens its page.
    event: 'event',
};
/** The kinds that open a Government record (a bill or an act is a bill record; an order its own). */
const GOV_OPENS: Partial<Record<SearchKind, GovernmentRecordKind>> = { law: 'bill', order: 'order' };

/** A kind whose record is a module's own record (its view's address), not an entity of the bell's table. */
const MODULE_RECORDS: Partial<Record<SearchKind, (hit: SearchHit) => void>> = {
    course: (hit) => expect(parseAddress(hit.link).academyRecord, hit.link).toEqual({ kind: 'course', id: hit.id }),
    contract: (hit) => expect(parseAddress(hit.link).marketplaceRecord, hit.link).toEqual({ kind: 'contract', id: hit.id }),
    listing: (hit) => expect(parseAddress(hit.link).marketplaceRecord, hit.link).toEqual({ kind: 'listing', id: hit.id }),
    // A stock item opens its store's page on that item (the Warehouse's Stock on a commodity, the armoury on an item).
    stock: (hit) => {
        const a = parseAddress(hit.link);
        expect(a.view, hit.link).toBe(hit.id.startsWith('wh-') ? 'warehouse' : 'quartermaster');
        expect(a.storeItem, hit.link).toBe(hit.id.replace(/^(wh|kit)-/, ''));
    },
    // A partner opens its record on Relations.
    partner: (hit) => expect(parseAddress(hit.link).allianceRecord, hit.link).toEqual({ kind: 'partner', id: hit.id }),
    // A blueprint opens the Registry on that blueprint.
    blueprint: (hit) => {
        const a = parseAddress(hit.link);
        expect(a.view, hit.link).toBe('blueprints-registry');
        expect(a.storeItem, hit.link).toBe(hit.id);
    },
};

/** A hit whose record is not an entity of its kind: a module's record, or a model's member-owned hulls (Hulls, filtered to it). */
function opensItsList(kind: SearchKind, hit: SearchHit): boolean {
    const own = MODULE_RECORDS[kind];
    if (own) { own(hit); return true; }
    if (kind !== 'hull' || !hit.id.startsWith('model-')) return false;
    const a = parseAddress(hit.link);
    expect(a.entity, hit.link).toBeUndefined();
    expect(a.view, hit.link).toBe('fleet');
    expect(a.fleetPage, hit.link).toBe('hulls');
    expect(hit.title.toLowerCase(), hit.link).toContain(String(a.fleetQuery?.q ?? '').toLowerCase());
    return true;
}

async function hitsFor(term: string) {
    h.fake = fakeOf(baseWorld());
    const p = parseSearchQuery(term);
    if (!p.ok) throw new Error(p.problem);
    return runSearch({ organizationId: ORG, viewer: VIEWERS.officer, query: p.query, kinds: null, ended: false, maps: await liveGateMaps(), nowMs: NOW });
}

beforeEach(() => { cache.clear(); });

describe('each kind\'s link names its record', () => {
    it('every searched kind is covered here', () => {
        expect(registeredKinds().filter((k) => OPENS[k] === undefined && MODULE_RECORDS[k] === undefined && GOV_OPENS[k] === undefined && k !== 'ledger')).toEqual([]);
    });

    it('every hit of every kind: a link the bell accepts, and the record with the hit\'s id', async () => {
        const seen = new Set<string>();
        // The base world's term, and the words that find what it does not (a model's member-owned hulls).
        for (const term of [TERM, 'reclaimer']) {
            const answer = await hitsFor(term);
            for (const g of answer.groups) {
                for (const hit of g.hits) {
                    seen.add(g.kind);
                    expect(isNotificationLink(hit.link), hit.link).toBe(true);
                    if (opensItsList(g.kind, hit)) { if (g.kind === 'hull') seen.add('hull:list'); continue; }
                    const address = parseAddress(hit.link);
                    if (g.kind === 'ledger') {
                        expect(address.view, hit.link).toBe('finances');
                        expect(address.financePage, hit.link).toBe('ledger');
                        expect(address.entry, hit.link).toBe(hit.id);
                        continue;
                    }
                    if (GOV_OPENS[g.kind] !== undefined) {
                        expect(address.view, hit.link).toBe('government');
                        expect(address.govRecord, hit.link).toEqual({ kind: GOV_OPENS[g.kind], id: hit.id });
                        continue;
                    }
                    expect(address.entity?.kind, `${g.kind}: ${hit.link}`).toBe(OPENS[g.kind]);
                    if (g.kind === 'report' || g.kind === 'advisory') expect(address.entity?.id, hit.link).toMatch(/^[0-9a-f-]{36}$/);
                    else expect(address.entity?.id?.toLowerCase(), hit.link).toBe(hit.id.toLowerCase());
                }
            }
        }
        expect([...seen].filter((k) => !k.includes(':')).sort()).toEqual(registeredKinds().sort());
        expect(seen.has('hull:list')).toBe(true);
    });
});
