// tests/fixtures/allianceWorld.ts (two orgs on the row store) with an Active Alliance between them, both agreements, each
// org's own wiki pages and stockrooms, and each org's module switches (the registry reads them through getOrgFeatures,
// which each test file's common.ts mock hands to `termFeatures`). Each test file still declares allianceWorld's vi.mock
// factories (they are hoisted per file).
import { world, ORG_A, ORG_B } from './allianceWorld';
import type { Row } from './upliftRowStore';

export const PAIR = 'abab0000-0000-4000-8000-0000000000ab';
export const PAGE = { a1: 'a1a10000-0000-4000-8000-0000000000a1', a2: 'a2a20000-0000-4000-8000-0000000000a2', b1: 'b1b10000-0000-4000-8000-0000000000b1' } as const;
export const ROOM = { a1: 501, a2: 502, b1: 601 } as const;

export const termWorld = {
    /** Module keys switched OFF per org ({ key: { enabled: false } }). */
    off: {} as Record<string, string[]>,
    /** Module keys switched ON per org beyond the registry's defaults. */
    on: {} as Record<string, string[]>,
    /** Orgs whose switches cannot be read. */
    unreadable: new Set<string>(),
};

/** The getOrgFeatures mock: each org's blob from `termWorld` (null when unreadable). */
export const termFeatures = async (org: string | undefined) => {
    if (!org || termWorld.unreadable.has(org)) return null;
    return Object.fromEntries([
        ...(termWorld.on[org] ?? []).map((k) => [k, { enabled: true }]),
        ...(termWorld.off[org] ?? []).map((k) => [k, { enabled: false }]),
    ]);
};

/** An Active relationship of `type` between ORG_A and ORG_B (no credentials), both agreements, and each org's own scope rows. */
export function seedAlliance(type: 'Alliance' | 'Neutral' | 'Rivalry' = 'Alliance'): void {
    termWorld.off = {};
    termWorld.on = {};
    termWorld.unreadable = new Set();
    const t = world.store.tables;
    t.org_alliances.push({
        id: PAIR, org_a_id: ORG_A, org_b_id: ORG_B, type, status: 'Active', initiated_by: ORG_A,
        org_a_api_key_id: null, org_b_api_key_id: null, org_a_feed_id: null, org_b_feed_id: null, sent_by_user_id: null,
    });
    if (type === 'Alliance') {
        for (const [org, partner] of [[ORG_A, ORG_B], [ORG_B, ORG_A]]) {
            t.alliance_sharing.push({ id: `sharing-${org}`, organization_id: org, alliance_id: PAIR, partner_org_id: partner, state: 'live', inherited: false });
        }
    }
    t.alliance_terms = [];
    t.alliance_term_pages = [];
    t.alliance_term_stockrooms = [];
    t.wiki_pages = [{ id: PAGE.a1, organization_id: ORG_A }, { id: PAGE.a2, organization_id: ORG_A }, { id: PAGE.b1, organization_id: ORG_B }];
    t.quartermaster_locations = [{ id: ROOM.a1, organization_id: ORG_A }, { id: ROOM.a2, organization_id: ORG_A }, { id: ROOM.b1, organization_id: ORG_B }];
}

/** The terms table. */
export const terms = (): Row[] => world.store.tables.alliance_terms ?? [];
/** One org's rows of one kind. */
export const termsOf = (org: string, kind: string): Row[] => terms().filter((r) => r.organization_id === org && r.kind === kind);
/** An inherited term (035's backfill), in force. */
export function seedInherited(org: string, kind: string, id: string): Row {
    const row: Row = {
        id, organization_id: org, alliance_id: PAIR, partner_org_id: org === ORG_A ? ORG_B : ORG_A, kind, body: null, ceiling: null,
        state: 'in_force', inherited: true, proposed_by: null, proposed_at: '2026-10-01T00:00:00.000Z', decided_at: '2026-10-01T00:00:00.000Z',
        dropped_by_org: null, dropped_at: null,
    };
    world.store.tables.alliance_terms.push(row);
    return row;
}
/** The timeline lines a term act wrote, as `org:act`. */
export const termEvents = (termId?: string): string[] => world.store.tables.diplomatic_events
    .filter((e) => (e.payload as { terms?: string; termId?: string })?.terms !== undefined && (termId === undefined || (e.payload as { termId?: string }).termId === termId))
    .map((e) => `${e.organization_id === ORG_A ? 'A' : 'B'}:${(e.payload as { terms: string }).terms}`);
