import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Nothing withheld moves the answer. For each kind, the same search with and without rows the viewer may not read, each
// holding the word and each the NEWEST in its table: the two answers are byte-identical. Every scenario fills the group
// to its cap with readable rows, so a withheld row that took a place before the cut (a gate applied after the cap, a
// hidden column in the match list) would change a row, the order or `truncated`; and more than one is withheld, so the
// cut's one-row proof cannot absorb it.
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
import { runRecheck } from '../lib/db/search/recheck';
import { liveGateMaps } from '../api/actions/search';
import { parseSearchQuery } from '../lib/search/parseQuery';
import { SEARCH_CAP, SEARCH_KIND_SPECS, SEARCH_RECHECK_MAX, type SearchedKind, type SearchKind } from '../lib/search/kinds';
import {
    baseWorld, fakeOf, VIEWERS, ORG, OTHER, NOW, TERM, ROLE, AT, uuid, MARKER, userRow, requestRow, opRow, reportRow, hullRow, courseRow, contractRow, listingRow,
    orderRow, lawRow, ledgerRow, advisoryRow, eventRow, whCatalogRow, whStockRow, kitCatalogRow, kitLineRow, kitLevelRow, blueprintRow, partnerOf, pairRow,
    caseRow, ownApplication, caseLogRow, type ViewerName, type World,
} from './fixtures/searchWorld';

beforeEach(() => { cache.clear(); });

const READABLE = SEARCH_CAP;

/** One kind's world: the base world's other kinds, `readable` rows of this kind, and the withheld rows (or not). */
interface Scenario { kind: SearchKind; viewer: ViewerName; what: string; build: (withheld: boolean) => World }

const empty = (w: World): World => ({ ...w, users: w.users.filter((u) => !String(u.name).toLowerCase().includes(TERM)), requests: [], ops: [], participants: [], reports: [], subjects: [], pages: [], orders: [], laws: [], ledger: [], advisories: [] });

const scenarios: Scenario[] = [
    {
        kind: 'member', viewer: 'member', what: 'departed, deleted, on the Client role, another org\'s',
        build: (withheld) => {
            const w = empty(baseWorld());
            for (let i = 0; i < READABLE; i++) w.users.push(userRow(100 + i, `Kestrel Pilot ${i}`));
            if (withheld) {
                w.users.push(userRow(200, 'Kestrel Aaa', { departed_at: AT(1) }), userRow(201, 'Kestrel Aab', { deleted_at: AT(1) }),
                    userRow(202, 'Kestrel Aac', { role_id: ROLE.client }), userRow(203, 'Kestrel Aad', { organization_id: OTHER }));
            }
            return w;
        },
    },
    {
        kind: 'request', viewer: 'narrow', what: 'another member\'s, another org\'s, the word only in the feedback',
        build: (withheld) => {
            const w = empty(baseWorld());
            const own = { client_id: 12, client: { id: 12, name: 'Ruth Narrow', avatar_url: '', rsi_handle: 'RuthNarrow', reputation: 0, role_id: ROLE.member, created_at: AT(0) } };
            for (let i = 0; i < READABLE; i++) w.requests.push(requestRow(`SR-OWN${String(i).padStart(3, '0')}`, i, own));
            if (withheld) {
                w.requests.push(requestRow('SR-OTH001', 100), requestRow('SR-OTH002', 101), requestRow('SR-FOR001', 102, { organization_id: OTHER }),
                    requestRow('SR-FBK001', 103, { ...own, description: 'pilot down', client_feedback: `${TERM} was late` }),
                    requestRow('SR-FBK002', 104, { ...own, description: 'pilot down', client_feedback: `${TERM} was late` }));
            }
            return w;
        },
    },
    {
        kind: 'request', viewer: 'officer', what: 'another org\'s, the word only in the feedback (even to its reader)',
        build: (withheld) => {
            const w = empty(baseWorld());
            for (let i = 0; i < READABLE; i++) w.requests.push(requestRow(`SR-BRD${String(i).padStart(3, '0')}`, i));
            if (withheld) {
                w.requests.push(requestRow('SR-FOR001', 100, { organization_id: OTHER }), requestRow('SR-FOR002', 101, { organization_id: OTHER }),
                    requestRow('SR-FBK001', 102, { description: 'pilot down', client_feedback: `${TERM} was late` }),
                    requestRow('SR-FBK002', 103, { description: 'pilot down', client_feedback: `${TERM} was late` }));
            }
            return w;
        },
    },
    {
        kind: 'operation', viewer: 'member', what: 'above clearance, behind a caveat, a PIN stub, a draft, another org\'s, a linked description',
        build: (withheld) => {
            const w = empty(baseWorld());
            for (let i = 0; i < READABLE; i++) w.ops.push(opRow(uuid(1000 + i), i));
            if (withheld) {
                w.ops.push(opRow(uuid(2001), 100, { clearance_level: 3 }), opRow(uuid(2002), 101, { operation_limiting_markers: [MARKER(7)] }),
                    opRow(uuid(2003), 102, { is_special: true }), opRow(uuid(2004), 103, { status: 'Planning' }),
                    opRow(uuid(2005), 104, { organization_id: OTHER }),
                    opRow(uuid(2006), 105, { name: 'Patrol', description: `${TERM} [[page:${uuid(9)}#abcdef]]` }));
            }
            return w;
        },
    },
    {
        // The events, latest start first: withheld rows that start after every readable one (a unit's the member is not under,
        // one above nobody they are in, another org's for its allies and for its own, a patch day only offered, a taken patch
        // day for a unit they are not in).
        kind: 'event', viewer: 'member', what: "a unit's they are not under, another org's, an offered patch day, a taken one for another unit",
        build: (withheld) => {
            const w: World = { ...empty(baseWorld()), events: [] };
            for (let i = 0; i < READABLE; i++) w.events.push(eventRow(uuid(1440 + i), i));
            if (withheld) {
                w.events.push(eventRow(uuid(1480), 100, { audience: 'unit', unit_id: 51 }), eventRow(uuid(1481), 101, { audience: 'unit', unit_id: 50 }),
                    eventRow(uuid(1482), 102, { organization_id: OTHER, audience: 'allies' }), eventRow(uuid(1483), 103, { organization_id: OTHER }),
                    eventRow(uuid(1484), 104, { kind: 'patch_day', offer_state: 'offered' }),
                    eventRow(uuid(1485), 105, { kind: 'patch_day', offer_state: 'taken', patch_label: 'Kestrel 4.2', audience: 'unit', unit_id: 52 }));
            }
            return w;
        },
    },
    {
        kind: 'report', viewer: 'member', what: 'above clearance, behind a caveat, another org\'s',
        build: (withheld) => {
            const w = empty(baseWorld());
            for (let i = 0; i < READABLE; i++) w.reports.push(reportRow(uuid(3000 + i), i));
            if (withheld) {
                w.reports.push(reportRow(uuid(3101), 100, { classification_level: 3 }), reportRow(uuid(3102), 101, { classification_level: 2 }),
                    reportRow(uuid(3103), 102, { intel_report_limiting_markers: [MARKER(7)] }), reportRow(uuid(3104), 103, { organization_id: OTHER }));
                // Withheld ones that match only by the subject they are on now (moved off a misspelled handle).
                const moved = { target_id: 'Misspelt', summary: 'Seen at Yela', subject: { handle: 'Kestrel_9' } };
                w.reports.push(reportRow(uuid(3105), 104, { ...moved, classification_level: 3 }), reportRow(uuid(3106), 105, { ...moved, intel_report_limiting_markers: [MARKER(7)] }),
                    reportRow(uuid(3107), 106, { ...moved, organization_id: OTHER }));
            }
            return w;
        },
    },
    {
        kind: 'subject', viewer: 'member', what: 'above clearance, behind a caveat, another org\'s (and the Index\'s figures and its count above clearance move)',
        build: (withheld) => {
            const w = empty(baseWorld());
            for (let i = 0; i < READABLE; i++) w.subjects.push({ id: uuid(4000 + i), org: ORG, handle: `${TERM}-${String(i).padStart(2, '0')}`, level: 0, markers: [] });
            if (withheld) {
                w.subjects.push({ id: uuid(4101), org: ORG, handle: `${TERM}-00a`, level: 3, markers: [] },
                    { id: uuid(4102), org: ORG, handle: `${TERM}-00b`, level: 0, markers: [7] },
                    { id: uuid(4103), org: OTHER, handle: `${TERM}-00c`, level: 0, markers: [] });
            }
            return w;
        },
    },
    {
        kind: 'wiki', viewer: 'member', what: 'above clearance, behind a caveat, another org\'s',
        build: (withheld) => {
            const w = empty(baseWorld());
            for (let i = 0; i < READABLE; i++) w.pages.push({ id: uuid(5000 + i), org: ORG, title: `Kestrel page ${i}`, level: 0, caveats: [], text: TERM });
            if (withheld) {
                w.pages.unshift({ id: uuid(5101), org: ORG, title: 'Kestrel deep', level: 3, caveats: [], text: TERM },
                    { id: uuid(5102), org: ORG, title: 'Kestrel shadow', level: 0, caveats: [7], text: TERM },
                    { id: uuid(5103), org: OTHER, title: 'Kestrel abroad', level: 0, caveats: [], text: TERM });
            }
            return w;
        },
    },
    {
        // 19 org hulls by name and ONE row for the members' Kestrel Runners (two shared): a private one (the viewer's own), a
        // Client's, a deleted member's and another org's would move "2 member-owned"; another org's and an archived org hull,
        // and a member's hull NAMED for the term, would take a place.
        kind: 'hull', viewer: 'member', what: 'private, a Client\'s, a deleted member\'s, another org\'s, archived, a member\'s hull name',
        build: (withheld) => {
            const w = { ...empty(baseWorld()), hulls: [] as World['hulls'] };
            w.hulls.push(hullRow(3001, 3, { user_id: 20, claim_level: 'loanable' }), hullRow(3002, 3, { user_id: 11, claim_level: 'loanable' }));
            for (let i = 0; i < READABLE - 1; i++) w.hulls.push(hullRow(2000 + i, 2, { custom_name: `Kestrel ${i}` }));
            if (withheld) {
                const lent = { claim_level: 'loanable' };
                w.hulls.push(hullRow(3101, 3, { user_id: 10, claim_level: 'private' }), hullRow(3102, 3, { user_id: 22, ...lent }), hullRow(3103, 3, { user_id: 24, ...lent }),
                    hullRow(3104, 3, { user_id: 20, organization_id: OTHER, ...lent }), hullRow(3105, 2, { custom_name: 'Kestrel abroad', organization_id: OTHER }),
                    hullRow(3106, 2, { custom_name: 'Kestrel old', archived_at: AT(1) }), hullRow(3107, 2, { user_id: 20, custom_name: 'Kestrel mine', ...lent }),
                    // Shown or pledged, not lent to the org: never counted.
                    hullRow(3108, 3, { user_id: 20, claim_level: 'visible' }), hullRow(3109, 3, { user_id: 11, claim_level: 'pledged' }));
            }
            return w;
        },
    },
    {
        kind: 'order', viewer: 'member', what: "another member's draft, another org's",
        build: (withheld) => {
            const w = empty(baseWorld());
            for (let i = 0; i < READABLE; i++) w.orders.push(orderRow(uuid(6000 + i), i));
            if (withheld) {
                w.orders.push(orderRow(uuid(6101), 100, { status: 'draft' }), orderRow(uuid(6102), 101, { status: 'draft' }),
                    orderRow(uuid(6103), 102, { organization_id: OTHER }));
            }
            return w;
        },
    },
    {
        kind: 'course', viewer: 'member', what: 'a draft, another org\'s, the word only in a description',
        build: (withheld) => {
            const w = { ...empty(baseWorld()), courses: [] as World['courses'] };
            for (let i = 0; i < READABLE; i++) w.courses.push(courseRow(uuid(6000 + i), `Kestrel course ${String(i).padStart(2, '0')}`));
            if (withheld) {
                w.courses.push(courseRow(uuid(6101), 'Kestrel course 00a', { status: 'draft' }), courseRow(uuid(6102), 'Kestrel course 00b', { status: 'archived' }),
                    courseRow(uuid(6103), 'Kestrel course 00c', { organization_id: OTHER }), courseRow(uuid(6104), 'A course 00', { description: TERM }));
            }
            return w;
        },
    },
    {
        kind: 'law', viewer: 'member', what: "another member's draft bill, another org's act",
        build: (withheld) => {
            const w = empty(baseWorld());
            for (let i = 0; i < READABLE; i++) w.laws.push(lawRow(7000 + i, i));
            if (withheld) {
                w.laws.push(lawRow(7101, 100, { status: 'Draft' }), lawRow(7102, 101, { status: 'Draft' }), lawRow(7103, 102, { organization_id: OTHER }));
            }
            return w;
        },
    },
    {
        // The newest rows withheld (proposed_at from the id's last three digits).
        kind: 'contract', viewer: 'member', what: 'another member\'s, another org\'s member, the org\'s side, the word only in the terms',
        build: (withheld) => {
            const w = { ...empty(baseWorld()), contracts: [] as World['contracts'] };
            for (let i = 0; i < READABLE; i++) w.contracts.push(contractRow(uuid(7000 + i), `Kestrel deal ${i}`, { buyer_id: 10 }));
            if (withheld) {
                w.contracts.push(contractRow(uuid(7900), 'Kestrel theirs', { buyer_id: 20 }), contractRow(uuid(7901), 'Kestrel abroad', { buyer_id: 10, buyer_org_id: OTHER, seller_org_id: OTHER }),
                    contractRow(uuid(7902), 'Kestrel org', { seller_is_org: true, seller_id: null }), contractRow(uuid(7903), 'Medical run', { buyer_id: 10, terms_note: TERM }));
            }
            return w;
        },
    },
    {
        kind: 'ledger', viewer: 'member', what: "tied to an operation above their clearance (the word in its memo, its note, its payee), another org's",
        build: (withheld) => {
            const w = empty(baseWorld());
            w.ops.push(opRow(uuid(102), 21, { clearance_level: 3 }));
            for (let i = 0; i < READABLE; i++) w.ledger.push(ledgerRow(uuid(9000 + i), i));
            if (withheld) {
                w.ledger.push(ledgerRow(uuid(9101), 100, { operation_uuid: uuid(102), notes: 'Fuel', memo: `${TERM}-REF` }),
                    ledgerRow(uuid(9102), 101, { operation_uuid: uuid(102), notes: 'Fuel', counterparty_text: `${TERM} Traders` }),
                    ledgerRow(uuid(9103), 102, { operation_uuid: uuid(102) }),
                    ledgerRow(uuid(9104), 103, { organization_id: OTHER }));
            }
            return w;
        },
    },
    {
        // The newest rows withheld (created_at from the id's last three digits), an ally's among them (scope own).
        kind: 'listing', viewer: 'member', what: 'under review, closed, expired, an ally\'s, the platform\'s',
        build: (withheld) => {
            const w = { ...empty(baseWorld()), listings: [] as World['listings'] };
            for (let i = 0; i < READABLE; i++) w.listings.push(listingRow(uuid(8000 + i), `Kestrel lot ${i}`));
            if (withheld) {
                w.listings.push(listingRow(uuid(8900), 'Kestrel hidden', { review_hidden_at: AT(1) }), listingRow(uuid(8901), 'Kestrel closed', { moderation_closed_at: AT(1) }),
                    listingRow(uuid(8902), 'Kestrel expired', { expires_at: AT(1) }), listingRow(uuid(8903), 'Kestrel allied', { organization_id: OTHER, visibility: 'allied' }),
                    listingRow(uuid(8904), 'Kestrel platform', { organization_id: OTHER, visibility: 'platform' }));
            }
            return w;
        },
    },
    {
        kind: 'advisory', viewer: 'member', what: "above clearance, behind a caveat, on no subject, another org's",
        build: (withheld) => {
            const w = empty(baseWorld());
            w.subjects.push({ id: uuid(301), org: ORG, handle: `${TERM}-one`, level: 0, markers: [] });
            for (let i = 0; i < READABLE; i++) w.advisories.push(advisoryRow(uuid(12000 + i), i));
            if (withheld) {
                w.advisories.push(advisoryRow(uuid(12101), 100, { classification_level: 3 }), advisoryRow(uuid(12102), 101, { warrant_limiting_markers: [MARKER(7)] }),
                    advisoryRow(uuid(12103), 102, { subject_id: null }), advisoryRow(uuid(12104), 103, { organization_id: OTHER }),
                    advisoryRow(uuid(12105), 104, { subject_id: null }));
            }
            return w;
        },
    },
    {
        // Both stores; each withheld row the newest. An archived commodity, another org's, a commodity holding the word only in a
        // line's notes; an archived armoury line (its own item, a typed name, and one of a readable item, which would change that
        // item's figure), another org's line, and another org's level at a readable item's place.
        kind: 'stock', viewer: 'officer', what: "archived, another org's, the word only in notes, an archived line of a readable item, another org's level",
        build: (withheld) => {
            const w: World = { ...empty(baseWorld()), whStock: [], kit: [], kitLevels: [] };
            for (let i = 0; i < READABLE / 2; i++) w.whStock.push(whStockRow(800 + i, whCatalogRow(200 + i, `Kestrel Ore ${i}`), 61, 10));
            for (let i = 0; i < READABLE / 2; i++) w.kit.push(kitLineRow(820 + i, kitCatalogRow(300 + i, `Kestrel Kit ${i}`), 61, 5));
            if (withheld) {
                w.whStock.push(whStockRow(950, whCatalogRow(260, 'Kestrel Gone', { archived_at: AT(1) }), 61, 1),
                    whStockRow(951, whCatalogRow(261, 'Kestrel Abroad', { organization_id: OTHER }), 65, 1),
                    whStockRow(952, whCatalogRow(262, 'Plain Ore'), 61, 1, null, { notes: TERM }));
                w.kit.push(kitLineRow(960, kitCatalogRow(360, 'Kestrel Lost'), 61, 1, { is_archived: true }),
                    kitLineRow(961, kitCatalogRow(361, 'Kestrel Abroad Kit'), 65, 1, { organization_id: OTHER }),
                    kitLineRow(962, null, 61, 1, { custom_name: 'Kestrel typed gone', is_archived: true }),
                    kitLineRow(963, kitCatalogRow(300, 'Kestrel Kit 0'), 61, 999, { is_archived: true }),
                    kitLineRow(964, null, 61, 1, { custom_name: 'Plain ration', notes: TERM }));
                w.kitLevels.push(kitLevelRow(970, 61, 300, 9999, { organization_id: OTHER }));
            }
            return w;
        },
    },
    {
        // The Registry, in its order (by item name): withheld rows that would sort first, another org's and two holding the word
        // only in their notes.
        kind: 'blueprint', viewer: 'member', what: "another org's, the word only in the notes",
        build: (withheld) => {
            const w: World = { ...empty(baseWorld()), blueprints: [] };
            for (let i = 0; i < READABLE; i++) w.blueprints.push(blueprintRow(1400 + i, `Kestrel BP ${String(i).padStart(2, '0')}`));
            if (withheld) {
                w.blueprints.push(blueprintRow(1500, 'Kestrel AAA abroad', { organization_id: OTHER }), blueprintRow(1501, 'Kestrel AAB abroad', { organization_id: OTHER }),
                    blueprintRow(1502, 'Aaa pistol', { notes: TERM }), blueprintRow(1503, 'Aab pistol', { notes: TERM }));
            }
            return w;
        },
    },
    {
        // People Ops' cases for a caseworker, newest first: withheld rows newer than every readable one (Sealed, Restricted: read
        // as its row only, one the officer is recused from, one about the officer, another org's, the word only in notes).
        kind: 'case', viewer: 'officer', what: "sealed, restricted (its row only), recused, about the viewer, another org's, the word only in notes",
        build: (withheld) => {
            // About member 10 (the base world's members named for the term are left out of this one).
            const w: World = { ...empty(baseWorld()), cases: [], caseLogs: [] };
            const about = { subject_user_id: 10 };
            for (let i = 0; i < READABLE; i++) w.cases.push(caseRow(uuid(2400 + i), 100 + i, { ...about, applicant_name: `Kestrel Pilot ${String(i).padStart(2, '0')}`, rsi_handle: `KP${i}` }));
            if (withheld) {
                w.cases.push(caseRow(uuid(2450), 200, { ...about, sensitivity: 'sealed' }), caseRow(uuid(2451), 201, { ...about, sensitivity: 'restricted' }), caseRow(uuid(2452), 202, about),
                    caseRow(uuid(2453), 203, { subject_user_id: 11 }), caseRow(uuid(2454), 204, { ...about, organization_id: OTHER }),
                    caseRow(uuid(2455), 205, { ...about, applicant_name: 'Plain', rsi_handle: 'Plain', notes: TERM }));
                w.caseLogs.push(caseLogRow(uuid(2460), uuid(2452), [11]));
            }
            return w;
        },
    },
    {
        // A member without the case search finds only their own requests (the self rule): another member's application to the
        // same opening, a case about them filed by staff, and their own application in another org, all newer.
        kind: 'case', viewer: 'member', what: "another member's request, a staff case about them, their own in another org",
        build: (withheld) => {
            const w: World = { ...empty(baseWorld()), cases: [], caseLogs: [] };
            for (let i = 0; i < READABLE; i++) w.cases.push(ownApplication(uuid(2500 + i), 100 + i, 10, 'Mina Tran', uuid(2201)));
            if (withheld) {
                w.cases.push(ownApplication(uuid(2550), 200, 12, 'Ruth Narrow', uuid(2201)), caseRow(uuid(2551), 201, { subject_user_id: 10, applicant_name: 'Mina Tran', vacancy_id: uuid(2201) }),
                    ownApplication(uuid(2552), 202, 10, 'Mina Tran', uuid(2201), { organization_id: OTHER }));
            }
            return w;
        },
    },
    {
        // Relations' board, in its order (by name): two hatched partners (their subjects above the officer) that would sort
        // first, an ended relationship, an expired request, another org's pair and an org in the directory only.
        kind: 'partner', viewer: 'officer', what: "partners no longer",
        build: (withheld) => {
            const w: World = { ...empty(baseWorld()), partners: [] };
            for (let i = 0; i < READABLE; i++) w.partners.push(partnerOf(uuid(1800 + i), `Kestrel P${String(i).padStart(2, '0')}`, `kp${i}`, pairRow(uuid(1850 + i), uuid(1800 + i))));
            if (withheld) {
                w.partners.push(
                    partnerOf(uuid(1900), 'Kestrel AAA', 'kaaa', pairRow(uuid(1950), uuid(1900)), { id: uuid(1990), level: 5 }),
                    partnerOf(uuid(1901), 'Kestrel AAB', 'kaab', pairRow(uuid(1951), uuid(1901), { status: 'Pending' }), { id: uuid(1991), level: 4 }),
                    partnerOf(uuid(1902), 'Kestrel AAC', 'kaac', pairRow(uuid(1952), uuid(1902), { status: 'Ended' })),
                    partnerOf(uuid(1903), 'Kestrel AAD', 'kaad', pairRow(uuid(1953), uuid(1903), { status: 'Pending', expires_at: AT(1) })),
                    partnerOf(uuid(1904), 'Kestrel AAE', 'kaae', { ...pairRow(uuid(1954), uuid(1904)), org_a_id: OTHER, org_b_id: uuid(1904) }),
                    partnerOf(uuid(1905), 'Kestrel AAF', 'kaaf', null));
            }
            return w;
        },
    },
];

async function answerFor(s: Scenario, withheld: boolean): Promise<string> {
    cache.clear();
    h.fake = fakeOf(s.build(withheld));
    const p = parseSearchQuery(TERM);
    if (!p.ok) throw new Error(p.problem);
    // Two kinds keep the group's cap at 20 (one kind alone answers 50).
    const kinds: SearchKind[] = s.kind === 'member' ? ['member', 'request'] : [s.kind, 'member'];
    const answer = await runSearch({ organizationId: ORG, viewer: VIEWERS[s.viewer], query: p.query, kinds, ended: false, maps: await liveGateMaps(), nowMs: NOW });
    return JSON.stringify(answer);
}

describe('the same search with and without withheld rows: byte-identical', () => {
    for (const s of scenarios) {
        it(`${s.kind} for ${s.viewer}: ${s.what}`, async () => {
            const without = await answerFor(s, false);
            const withHeld = await answerFor(s, true);
            // The group really is full: the cut is where a withheld row would show.
            const group = (JSON.parse(without) as { groups: Array<{ kind: string; hits: unknown[]; state: string }> }).groups.find((g) => g.kind === s.kind);
            expect(group?.state).toBe('server');
            expect(group?.hits).toHaveLength(READABLE);
            expect(withHeld).toBe(without);
        });
    }
});

// The recents' re-check. The same ids asked of the world with the withheld rows and of the world without them (where those
// ids name nothing): byte-identical. A row withheld only from MATCHING (the word in the feedback, a linked description) is
// one the viewer may still open, so it is not asked here.
const idsOf = (kind: SearchKind, w: World): string[] => {
    switch (kind) {
        case 'member': return w.users.map((u) => String(u.id));
        case 'request': return w.requests.map((r) => String(r.id));
        case 'operation': return w.ops.map((o) => String(o.id));
        case 'event': return w.events.map((e) => String(e.id));
        case 'report': return w.reports.map((r) => String(r.id));
        case 'subject': return w.subjects.map((s) => s.id);
        case 'wiki': return w.pages.map((p) => p.id);
        case 'hull': return w.hulls.map((x) => String(x.id));
        case 'course': return w.courses.map((c) => String(c.id));
        case 'contract': return w.contracts.map((c) => String(c.id));
        case 'listing': return w.listings.map((l) => String(l.id));
        case 'order': return w.orders.map((o) => String(o.id));
        case 'law': return w.laws.map((l) => String(l.id));
        case 'ledger': return w.ledger.map((l) => String(l.id));
        case 'advisory': return w.advisories.map((a) => String(a.id));
        case 'blueprint': return w.blueprints.map((b) => String(b.id));
        case 'partner': return w.partners.map((p) => p.id);
        case 'case': return w.cases.map((c) => String(c.id));
        case 'stock': return [...new Set([...w.whStock.map((r) => `wh-${r.catalog_id}`), ...w.kit.map((r) => (r.catalog_id != null ? `kit-${r.catalog_id}` : `kit-line-${r.id}`))])];
        default: return [];
    }
};
// A ledger line tied to an operation the viewer may not see is on their Ledger with its memo removed: openable.
const openableAnyway = (id: string) => id === uuid(2455) || id.startsWith('SR-FBK') || id === uuid(2006) || id === uuid(6104) || id === uuid(7903) || id === 'wh-262' || id === 'kit-line-964' || id === '1502' || id === '1503'
    || [uuid(9101), uuid(9102), uuid(9103)].includes(id);

async function recheckFor(s: Scenario, world: World, ids: string[]): Promise<string> {
    cache.clear();
    h.fake = fakeOf(world);
    const answer = await runRecheck({
        organizationId: ORG, viewer: VIEWERS[s.viewer], items: ids.map((id) => ({ kind: s.kind as SearchedKind, id })), maps: await liveGateMaps(), nowMs: NOW,
    });
    return JSON.stringify(answer);
}

describe('the same re-check with and without the withheld rows in the world: byte-identical', () => {
    for (const s of scenarios) {
        it(`${s.kind} for ${s.viewer}: ${s.what}`, async () => {
            const without = s.build(false);
            const withHeld = s.build(true);
            const known = new Set(idsOf(s.kind, without));
            const withheld = idsOf(s.kind, withHeld).filter((id) => !known.has(id) && !openableAnyway(id));
            expect(withheld.length).toBeGreaterThan(0);
            // The last two rows each scenario adds are ones the viewer reads.
            const readable = idsOf(s.kind, without).slice(-2);
            const ids = [...readable, ...withheld].slice(0, SEARCH_RECHECK_MAX);
            const a = await recheckFor(s, without, ids);
            expect((JSON.parse(a) as { records: unknown[] }).records.length).toBeGreaterThan(0);
            expect(await recheckFor(s, withHeld, ids)).toBe(a);
        });
    }
});

// The tokens move nothing either. `since:` on every dated kind's scenario, the withheld rows (each the newest) inside the
// window; `@` naming the member a withheld request involves; and `@` naming a member the roster withholds (departed), which
// is a word with the member in the world or not.
async function tokenAnswer(world: World, viewer: ViewerName, q: string, kinds: SearchKind[]): Promise<string> {
    cache.clear();
    h.fake = fakeOf(world);
    const p = parseSearchQuery(q, { nowMs: NOW, zone: 'UTC' });
    if (!p.ok) throw new Error(p.problem);
    return JSON.stringify(await runSearch({ organizationId: ORG, viewer: VIEWERS[viewer], query: p.query, kinds, ended: false, maps: await liveGateMaps(), nowMs: NOW }));
}

describe('A since: and an @ on a withheld record move nothing', () => {
    for (const s of scenarios.filter((x) => SEARCH_KIND_SPECS[x.kind].dated)) {
        it(`since: on ${s.kind} for ${s.viewer}`, async () => {
            const q = `${TERM} since:2026-03-01`;
            const kinds: SearchKind[] = [s.kind, 'member'];
            const without = await tokenAnswer(s.build(false), s.viewer, q, kinds);
            expect((JSON.parse(without) as { groups: Array<{ kind: string }> }).groups.map((g) => g.kind)).toEqual([s.kind]);
            expect(await tokenAnswer(s.build(true), s.viewer, q, kinds)).toBe(without);
        });
    }

    const ace = { client_id: 20, client: { id: 20, name: 'Kestrel Ace', avatar_url: '', rsi_handle: 'KestrelAce', reputation: 0, role_id: ROLE.member, created_at: AT(0) } };
    const aceWorld = (withheld: boolean): World => {
        const w = empty(baseWorld());
        w.users.push(userRow(20, 'Kestrel Ace'));
        for (let i = 0; i < READABLE; i++) w.requests.push(requestRow(`SR-ACE${String(i).padStart(3, '0')}`, i, ace));
        if (withheld) {
            // Another org's request filed by the same id, and the word only in the feedback of Ace's own: neither matches.
            w.requests.push(requestRow('SR-FOR001', 100, { ...ace, organization_id: OTHER }), requestRow('SR-FOR002', 101, { ...ace, organization_id: OTHER }),
                requestRow('SR-FBK001', 102, { ...ace, description: 'pilot down', client_feedback: `${TERM} was late` }),
                requestRow('SR-FBK002', 103, { ...ace, description: 'pilot down', client_feedback: `${TERM} was late` }));
        }
        return w;
    };

    it('@ naming the member withheld requests involve: the officer\'s answer is byte-identical, the group full', async () => {
        const q = `${TERM} @KestrelAce`;
        const without = await tokenAnswer(aceWorld(false), 'officer', q, ['request', 'member']);
        const group = (JSON.parse(without) as { groups: Array<{ kind: string; hits: unknown[]; state: string }> }).groups;
        expect(group.map((g) => [g.kind, g.state, g.hits.length])).toEqual([['request', 'server', READABLE]]);
        expect(await tokenAnswer(aceWorld(true), 'officer', q, ['request', 'member'])).toBe(without);
    });

    it('@ naming a member the roster withholds (departed) is a word, with that member in the world or not', async () => {
        const q = `${TERM} @KestrelGone`;
        const withGone = baseWorld();
        const withoutGone = { ...withGone, users: withGone.users.filter((u) => u.id !== 21) };
        const a = await tokenAnswer(withoutGone, 'officer', q, ['request', 'member', 'wiki']);
        expect(await tokenAnswer(withGone, 'officer', q, ['request', 'member', 'wiki'])).toBe(a);
    });
});

// The new `@` legs move nothing either. Each new kind's scenario with every row of that kind, readable and withheld alike,
// involving Ace (the commander, a member party of ours, the issuer, the owner): the same `@` search with and without the
// withheld rows is byte-identical and the group full, so a withheld row that involves the member takes no place.
describe('An @ on a withheld record that involves the member moves nothing', () => {
    const ACE = 20;
    const involveAce = (kind: SearchKind, world: World): World => {
        const w: World = { ...world, users: world.users.some((u) => u.id === ACE) ? world.users : [...world.users, userRow(ACE, 'Kestrel Ace')] };
        if (kind === 'operation') w.ops = w.ops.map((r) => ({ ...r, owner_id: ACE }));
        if (kind === 'contract') w.contracts = w.contracts.map((r) => (r.seller_is_org === true ? { ...r, buyer_id: ACE } : { ...r, seller_id: ACE }));
        if (kind === 'order') w.orders = w.orders.map((r) => ({ ...r, issuer_user_id: ACE }));
        if (kind === 'blueprint') w.blueprints = w.blueprints.map((r) => ({ ...r, owner_id: ACE, owner: { id: ACE, name: 'Kestrel Ace', avatar_url: '', rsi_handle: 'KestrelAce' } }));
        return w;
    };
    for (const s of scenarios.filter((x) => (['operation', 'contract', 'order', 'blueprint'] as SearchKind[]).includes(x.kind))) {
        it(`@ on ${s.kind} for ${s.viewer}`, async () => {
            expect(SEARCH_KIND_SPECS[s.kind].involves).toBe(true);
            const q = `${TERM} @KestrelAce`;
            const kinds: SearchKind[] = [s.kind, 'member'];
            const without = await tokenAnswer(involveAce(s.kind, s.build(false)), s.viewer, q, kinds);
            const groups = (JSON.parse(without) as { groups: Array<{ kind: string; state: string; hits: unknown[] }> }).groups;
            expect(groups.map((g) => [g.kind, g.state, g.hits.length])).toEqual([[s.kind, 'server', READABLE]]);
            expect(await tokenAnswer(involveAce(s.kind, s.build(true)), s.viewer, q, kinds)).toBe(without);
        });
    }
});
