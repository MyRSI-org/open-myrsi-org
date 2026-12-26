import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Each link kind resolves through ITS OWN server gate: a page by the read predicate, an operation by the Operations module's own read (operationVerdict: only a full
// verdict), a member by the roster's rule (never a Client target), a unit by the unit page's gate, a hull by Fleet's claim visibility, a subject by Intelligence's listing
// rule (readListedSubjects, proved equal here, subject by subject), a record by Intelligence's record legs, a request by the request rule (its number and service, never the
// client's name), a course by the catalogue rule, the platform catalogues by name. A kind whose module is off does not resolve; a Client reader resolves only their requests
// and the catalogues; one batch of reads a kind a render, however many links (no N+1).
// =============================================================================

const h = vi.hoisted(() => ({ world: null as unknown as import('./fixtures/wikiWorld').World }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

import { makeWorld, clientOf } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, P, PLANTED, U, ROLE, OP, SUBJ, REC, COURSE, ALL_VIEW } from './fixtures/wikiWorldSeed';
import { resolveRefs, assertLinkTargets, wikiRefKey, KIND_GATES, readWikiLinkTargets, type WikiLinkRef } from '../lib/db/wikiLinks';
import { readListedSubjects } from '../lib/db/intel/reads/subject';
import { readBlockedSources } from '../lib/db/intel/reads/common';
import { intelReaderOf } from '../lib/intelReader';
import { WIKI_LINK_KINDS, type WikiLinkKind } from '../lib/wiki/linkNode';
import { operationVerdict, operationViewerFlags } from '../lib/operations/projection';

let org: string;
beforeEach(() => {
    org = newOrg();
    h.world = makeWorld(seedWiki(org));
});

const live = async (v: ReturnType<typeof viewer> | null, refs: WikiLinkRef[]) => {
    const got = await resolveRefs(org, v, refs);
    return (kind: WikiLinkKind, id: string) => got.get(wikiRefKey(kind, id)) ?? null;
};
const without = (perm: string) => viewer(org, { permissions: ALL_VIEW.filter((p) => p !== perm) });

describe('each kind by its own gate', () => {
    it('every kind has its gate, by name', () => {
        expect(Object.keys(KIND_GATES).sort()).toEqual([...WIKI_LINK_KINDS].sort());
    });

    it('a page: the read predicate (level as it reads, every caveat held) and wiki:view', async () => {
        const refs = [P.open, P.l3, P.alpha, P.foreign].map((id) => ({ kind: 'page' as const, id }));
        const low = await live(viewer(org), refs);
        expect(low('page', P.open)?.title).toBe('Open page');
        expect(low('page', P.l3)).toBeNull();
        expect(low('page', P.alpha)).toBeNull();
        expect(low('page', P.foreign)).toBeNull();
        const cleared = await live(viewer(org, { clearanceLevel: { level: 3 }, limitingMarkers: [{ id: 2 }] }), refs);
        expect(cleared('page', P.l3)?.title).toBe(PLANTED.l3Title);
        expect(cleared('page', P.alpha)?.title).toBe(PLANTED.alphaTitle);
        expect((await live(without('wiki:view'), refs))('page', P.open)).toBeNull();
    });

    it('an operation: the Operations module\'s own read (level; the owner reads their own whatever its level) and operations:view', async () => {
        const refs = [OP.open, OP.l3, OP.mine].map((id) => ({ kind: 'operation' as const, id }));
        const low = await live(viewer(org), refs);
        expect(low('operation', OP.open)?.title).toBe('Op Open');
        expect(low('operation', OP.l3)).toBeNull();
        expect(low('operation', OP.mine)?.title).toBe('Op Mine');
        const manager = await live(viewer(org, { permissions: [...ALL_VIEW, 'operations:manage'] }), refs);
        expect(manager('operation', OP.l3)?.title).toBe(PLANTED.l3OpName);
        expect((await live(without('operations:view'), refs))('operation', OP.open)).toBeNull();
    });

    it('an operation: a draft only to its staff, deputies and roster; a PIN operation\'s name the same (its outsider gets a stub: withheld)', async () => {
        const refs = [OP.draft, OP.pin].map((id) => ({ kind: 'operation' as const, id }));
        // A member who clears both, off both rosters, no grant: neither resolves, neither name is read out.
        const outsider = await resolveRefs(org, viewer(org), refs);
        expect(outsider.size).toBe(0);
        // On the roster of each: both resolve.
        h.world.tables.operation_participants.push({ operation_id: OP.draft, user_id: U.reader }, { operation_id: OP.pin, user_id: U.reader });
        const rostered = await live(viewer(org), refs);
        expect(rostered('operation', OP.draft)?.title).toBe(PLANTED.draftOpName);
        expect(rostered('operation', OP.pin)?.title).toBe(PLANTED.pinOpName);
        // A deputy (a RUN grant, live while the operation is Scheduled or Active) of the PIN operation, off its roster.
        h.world.tables.operation_participants.length = 0;
        h.world.tables.operation_grants.push({ organization_id: org, operation_id: OP.pin, user_id: U.reader, scope: 'run' });
        const deputy = await live(viewer(org), refs);
        expect(deputy('operation', OP.pin)?.title).toBe(PLANTED.pinOpName);
        expect(deputy('operation', OP.draft)).toBeNull();
        // The staff (operations:manage of this org) read both.
        h.world.tables.operation_grants.length = 0;
        const staff = await live(viewer(org, { permissions: [...ALL_VIEW, 'operations:manage'] }), refs);
        expect(staff('operation', OP.draft)?.title).toBe(PLANTED.draftOpName);
        expect(staff('operation', OP.pin)?.title).toBe(PLANTED.pinOpName);
    });

    it('the gate IS operationVerdict: only a full verdict resolves', async () => {
        const ops = h.world.tables.operations.filter((o) => o.organization_id === org);
        const reader = viewer(org);
        const got = await resolveRefs(org, reader, ops.map((o) => ({ kind: 'operation' as const, id: String(o.id) })));
        const verdicts = ops.map((o) => {
            const src = { id: String(o.id), status: String(o.status), type: 'Other' as never, organizationId: org, ownerId: Number(o.owner_id), isSpecial: o.is_special === true, clearanceLevel: Number(o.clearance_level), limitingMarkers: [] };
            return [String(o.name), operationVerdict(src, reader, operationViewerFlags(src, reader, { onRoster: false, liveRunGrant: false }))] as const;
        });
        // Every verdict is here: full, stub and hidden.
        expect(new Set(verdicts.map(([, v]) => v))).toEqual(new Set(['full', 'stub', 'hidden']));
        ops.forEach((o, n) => expect(got.has(wikiRefKey('operation', String(o.id))), verdicts[n].join(': ')).toBe(verdicts[n][1] === 'full'));
    });

    it('a member: the roster\'s rule; never a Client target; a departed member under the org\'s label', async () => {
        const refs = [U.high, U.client, U.departed].map((id) => ({ kind: 'member' as const, id: String(id) }));
        const r = await live(viewer(org), refs);
        expect(r('member', String(U.high))?.title).toBe('H. Fifteen');
        expect(r('member', String(U.client))).toBeNull();
        expect(r('member', String(U.departed))?.title).toBe('Former member 4821');
        // No staff view permission at all: the roster is not theirs to read (api/query.ts projectBundleForViewer's rule).
        const noStaff = await live(viewer(org, { permissions: [] }), refs);
        expect(noStaff('member', String(U.high))).toBeNull();
    });

    it('a unit: the unit page\'s gate (user:view:roster); another org\'s unit never', async () => {
        const refs = [{ kind: 'unit' as const, id: '31' }, { kind: 'unit' as const, id: '32' }];
        const r = await live(viewer(org), refs);
        expect(r('unit', '31')?.title).toBe('Red Squadron');
        expect(r('unit', '32')).toBeNull();
        expect((await live(without('user:view:roster'), refs))('unit', '31')).toBeNull();
    });

    it('a hull: Fleet\'s claim visibility (a private hull not yours withheld; your own private one live; a Client\'s hull never)', async () => {
        const refs = ['51', '52', '53', '54'].map((id) => ({ kind: 'hull' as const, id }));
        const r = await live(viewer(org), refs);
        expect(r('hull', '51')).toEqual({ title: 'Shared Hull', meta: 'Cutlass Black' });
        expect(r('hull', '52')).toBeNull();
        expect(r('hull', '53')?.title).toBe('My Private');
        expect(r('hull', '54')).toBeNull();
        const ownOnly = await live(viewer(org, { permissions: ['wiki:view', 'fleet:manage_own'] }), refs);
        expect(ownOnly('hull', '51')).toBeNull();
        expect(ownOnly('hull', '53')?.title).toBe('My Private');
    });

    it('a subject: intel:view and something on it the reader can see', async () => {
        const refs = [SUBJ.open, SUBJ.hidden].map((id) => ({ kind: 'subject' as const, id }));
        const r = await live(viewer(org), refs);
        expect(r('subject', SUBJ.open)).toEqual({ title: 'OpenHandle', meta: 'person' });
        expect(r('subject', SUBJ.hidden)).toBeNull();
        expect((await live(without('intel:view'), refs))('subject', SUBJ.open)).toBeNull();
    });

    it('a record: the record legs (level; the filer\'s own; a decision record is the board\'s alone; a blocked source\'s never)', async () => {
        const refs = [REC.open, REC.l3, REC.decision].map((id) => ({ kind: 'record' as const, id }));
        const low = await live(viewer(org), refs);
        expect(low('record', REC.open)?.title).toBe('Open sighting');
        expect(low('record', REC.l3)).toBeNull();
        expect(low('record', REC.decision)).toBeNull();
        expect((await live(viewer(org, { id: U.high }), refs))('record', REC.l3)?.title).toBe(PLANTED.l3RecordSummary);
        expect((await live(viewer(org, { permissions: [...ALL_VIEW, 'request:dispatch'] }), refs))('record', REC.decision)?.title).toBe('A board decision');
        // A partner's record from a blocked feed is in no leg, whoever reads.
        h.world.tables.intel_reports.push({ id: '9e000000-0000-4000-8000-000000000009', organization_id: org, subject_id: SUBJ.open, record_kind: 'sighting', origin: 'ext', classification_level: 0, created_by_id: null, summary: 'From a blocked feed', source_feed_id: 'f0000000-0000-4000-8000-000000000001', source_organization_id: null, created_at: '2026-01-04T00:00:00Z' });
        h.world.tables.intel_source_tiers.push({ id: 1, organization_id: org, partner_organization_id: null, feed_id: 'f0000000-0000-4000-8000-000000000001', tier: 'blocked' });
        expect((await live(viewer(org), [{ kind: 'record', id: '9e000000-0000-4000-8000-000000000009' }]))('record', '9e000000-0000-4000-8000-000000000009')).toBeNull();
    });

    it('a request: the board, else its client, lead or a responder; shown as its number and service, never the client\'s name', async () => {
        const refs = [{ kind: 'request' as const, id: 'SR-AAAAAA' }, { kind: 'request' as const, id: 'sr-bbbbbb' }];
        const stranger = await live(viewer(org), refs);
        expect(stranger('request', 'SR-AAAAAA')).toBeNull();
        const board = await live(viewer(org, { permissions: [...ALL_VIEW, 'request:dispatch'] }), refs);
        expect(board('request', 'SR-AAAAAA')).toEqual({ title: 'SR-AAAAAA', meta: 'Medical' });
        expect(JSON.stringify([...(await resolveRefs(org, viewer(org, { permissions: [...ALL_VIEW, 'request:dispatch'] }), refs)).values()])).not.toContain(PLANTED.clientName);
        expect((await live(viewer(org, { id: U.owner }), refs))('request', 'SR-BBBBBB')?.title).toBe('SR-BBBBBB');
        expect((await live(viewer(org, { id: U.high }), refs))('request', 'SR-BBBBBB')?.title).toBe('SR-BBBBBB');
    });

    it('a course: published, read on academy:view', async () => {
        const refs = [COURSE.published, COURSE.draft].map((id) => ({ kind: 'course' as const, id }));
        const r = await live(viewer(org), refs);
        expect(r('course', COURSE.published)?.title).toBe('Basic Flight');
        expect(r('course', COURSE.draft)).toBeNull();
        expect((await live(without('academy:view'), refs))('course', COURSE.published)).toBeNull();
    });

    it('the catalogues: a ship and a platform item by name; a blueprint of this org\'s registry on blueprint:view; never an org\'s own catalogue line or another org\'s blueprint', async () => {
        const refs: WikiLinkRef[] = [{ kind: 'ship', id: '41' }, { kind: 'item', id: '71' }, { kind: 'item', id: '72' }, { kind: 'blueprint', id: '61' }, { kind: 'blueprint', id: '62' }];
        const r = await live(viewer(org), refs);
        expect(r('ship', '41')).toEqual({ title: 'Cutlass Black', meta: 'Drake' });
        expect(r('item', '71')?.title).toBe('Medpen');
        expect(r('item', '72')).toBeNull();
        expect(r('blueprint', '61')?.title).toBe('P4-AR Rifle');
        expect(r('blueprint', '62')).toBeNull();
        expect((await live(without('blueprint:view'), refs))('blueprint', '61')).toBeNull();
    });
});

describe('a module that is off does not resolve', () => {
    it('Fleet off withholds hulls and ships; Academy off withholds courses; Intelligence off withholds subjects and records', async () => {
        h.world.tables.organizations[0].features = { fleet: { enabled: false }, intel: { enabled: false } };
        const refs: WikiLinkRef[] = [{ kind: 'hull', id: '51' }, { kind: 'ship', id: '41' }, { kind: 'course', id: COURSE.published }, { kind: 'subject', id: SUBJ.open }, { kind: 'record', id: REC.open }, { kind: 'page', id: P.open }];
        const r = await live(viewer(org), refs);
        expect(r('hull', '51')).toBeNull();
        expect(r('ship', '41')).toBeNull();
        expect(r('course', COURSE.published)).toBeNull();
        expect(r('subject', SUBJ.open)).toBeNull();
        expect(r('record', REC.open)).toBeNull();
        expect(r('page', P.open)?.title).toBe('Open page');
        // Nothing of an off module was read at all.
        for (const t of ['user_ships', 'platform_ships', 'academy_courses', 'intel_subjects', 'intel_reports']) expect(h.world.reads(t), t).toEqual([]);
    });
});

describe('Clients', () => {
    it('a Client is opened no request by a crew seat or a lead left on it: only the ones they asked for', async () => {
        const client = viewer(org, { id: U.client, roleId: ROLE.client });
        const refs: WikiLinkRef[] = [{ kind: 'request', id: 'SR-BBBBBB' }];
        const req = h.world.tables.service_requests.find((r) => r.id === 'SR-BBBBBB')!;
        h.world.tables.request_responders.push({ request_id: 'SR-BBBBBB', user_id: U.client, created_at: '2026-01-02T00:00:00Z', crew_callsign: null, element_id: null });
        try {
            expect((await live(client, refs))('request', 'SR-BBBBBB')).toBeNull();
            req.lead_responder_id = U.client;
            expect((await live(client, refs))('request', 'SR-BBBBBB')).toBeNull();
            // The same seat opens it to a member off the board who is not a Client.
            expect((await live(viewer(org, { id: U.client }), refs))('request', 'SR-BBBBBB')?.title).toBe('SR-BBBBBB');
        } finally {
            req.lead_responder_id = null;
            const at = h.world.tables.request_responders.findIndex((r) => r.user_id === U.client);
            if (at >= 0) h.world.tables.request_responders.splice(at, 1);
        }
    });

    it('a Client reader resolves only their own requests and the platform catalogues, whatever their role holds', async () => {
        const client = viewer(org, { id: U.client, roleId: ROLE.client, permissions: [...ALL_VIEW, 'request:dispatch'], clearanceLevel: { level: 5 } });
        const refs: WikiLinkRef[] = [{ kind: 'page', id: P.open }, { kind: 'member', id: String(U.high) }, { kind: 'operation', id: OP.open }, { kind: 'request', id: 'SR-AAAAAA' }, { kind: 'ship', id: '41' }, { kind: 'item', id: '71' }];
        const r = await live(client, refs);
        expect(r('page', P.open)).toBeNull();
        expect(r('member', String(U.high))).toBeNull();
        expect(r('operation', OP.open)).toBeNull();
        expect(r('request', 'SR-AAAAAA')?.title).toBe('SR-AAAAAA');
        expect(r('ship', '41')?.title).toBe('Cutlass Black');
        expect(r('item', '71')?.title).toBe('Medpen');
    });

    it('an org whose Client role cannot be placed fails closed: a reader holding every view permission resolves only the catalogues', async () => {
        const reader = viewer(org, { permissions: [...ALL_VIEW, 'request:dispatch'], clearanceLevel: { level: 5 } });
        const refs: WikiLinkRef[] = [{ kind: 'page', id: P.open }, { kind: 'operation', id: OP.open }, { kind: 'request', id: 'SR-AAAAAA' }, { kind: 'item', id: '71' }];
        // The role placed: the reader resolves the page and the operation.
        const placed = await live(reader, refs);
        expect(placed('page', P.open)?.title).toBe('Open page');
        expect(placed('operation', OP.open)).not.toBeNull();
        // Unplaced (no roles to read for the org): read as a Client.
        org = newOrg();
        const seed = seedWiki(org);
        seed.roles = (seed.roles ?? []).filter((r) => r.organization_id !== org);
        h.world = makeWorld(seed);
        const r = await live(viewer(org, { permissions: [...ALL_VIEW, 'request:dispatch'], clearanceLevel: { level: 5 } }), refs);
        expect(r('page', P.open)).toBeNull();
        expect(r('operation', OP.open)).toBeNull();
        // The request board's rule refuses on the Client role id too: unplaced, no board, and the request is not theirs.
        expect(r('request', 'SR-AAAAAA')).toBeNull();
        expect(r('item', '71')?.title).toBe('Medpen');
    });

    it('the save path\'s assert never admits a Client role holder (or a departed member) as a member target', async () => {
        const ok = await assertLinkTargets(org, [U.high, U.client, U.departed, U.stranger].map((id) => ({ kind: 'member' as const, id: String(id) })));
        expect([...ok]).toEqual([wikiRefKey('member', String(U.high))]);
    });
});

describe('assertLinkTargets: in the caller\'s org by kind (foreign and missing alike)', () => {
    it('keeps this org\'s targets and the platform catalogues; drops another org\'s, a missing one and an org catalogue line', async () => {
        const ok = await assertLinkTargets(org, [
            { kind: 'page', id: P.open }, { kind: 'page', id: P.foreign }, { kind: 'page', id: P.missing },
            { kind: 'unit', id: '31' }, { kind: 'unit', id: '32' }, { kind: 'blueprint', id: '62' },
            { kind: 'ship', id: '41' }, { kind: 'item', id: '71' }, { kind: 'item', id: '72' }, { kind: 'request', id: 'sr-aaaaaa' },
        ]);
        expect([...ok].sort()).toEqual([wikiRefKey('item', '71'), wikiRefKey('page', P.open), wikiRefKey('request', 'SR-AAAAAA'), wikiRefKey('ship', '41'), wikiRefKey('unit', '31')].sort());
    });
});

describe('one batch a kind a render (no N+1)', () => {
    it('one link of each kind and forty of each issue the same reads', async () => {
        const one: WikiLinkRef[] = [
            { kind: 'page', id: P.open }, { kind: 'operation', id: OP.open }, { kind: 'member', id: String(U.high) }, { kind: 'unit', id: '31' },
            { kind: 'hull', id: '51' }, { kind: 'subject', id: SUBJ.open }, { kind: 'record', id: REC.open }, { kind: 'request', id: 'SR-BBBBBB' },
            { kind: 'course', id: COURSE.published }, { kind: 'ship', id: '41' }, { kind: 'blueprint', id: '61' }, { kind: 'item', id: '71' },
        ];
        const hex = (n: number) => n.toString(16).padStart(12, '0');
        const many: WikiLinkRef[] = [...one];
        for (let n = 1; n < 40; n++) {
            many.push(
                { kind: 'page', id: `5a000000-0000-4000-8000-${hex(1000 + n)}` }, { kind: 'operation', id: `0b000000-0000-4000-8000-${hex(1000 + n)}` },
                { kind: 'member', id: String(5000 + n) }, { kind: 'unit', id: String(5000 + n) }, { kind: 'hull', id: String(5000 + n) },
                { kind: 'subject', id: `5b000000-0000-4000-8000-${hex(1000 + n)}` }, { kind: 'record', id: `9e000000-0000-4000-8000-${hex(1000 + n)}` },
                { kind: 'request', id: `SR-Z${String(n).padStart(5, '0')}` }, { kind: 'course', id: `c0000000-0000-4000-8000-${hex(1000 + n)}` },
                { kind: 'ship', id: String(5000 + n) }, { kind: 'blueprint', id: String(5000 + n) }, { kind: 'item', id: String(5000 + n) },
            );
        }
        const countReads = async (refs: WikiLinkRef[]) => {
            h.world.requests.length = 0;
            await resolveRefs(org, viewer(org, { permissions: [...ALL_VIEW, 'request:dispatch'] }), refs);
            const byTable: Record<string, number> = {};
            for (const r of h.world.requests) byTable[r.table] = (byTable[r.table] ?? 0) + 1;
            return byTable;
        };
        await countReads(one); // the cached reads (the system roles, the module switches) once, before counting
        const a = await countReads(one);
        const b = await countReads(many);
        expect(b).toEqual(a);
        expect(a.wiki_pages).toBe(1);
        expect(a.users).toBe(1);
    });
});

describe('the subject kind resolves on Intelligence\'s listing rule, subject by subject (readListedSubjects)', () => {
    it('over subjects of every shape and readers of every standing, the wiki resolves exactly what the Index lists', async () => {
        const s = (n: number) => `5b000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
        const r = (n: number) => `9e000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
        const w = (n: number) => `ad000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
        const subjects = [101, 102, 103, 104, 105, 106, 107, 108].map(s);
        h.world.tables.intel_subjects.push(...subjects.map((id, n) => ({ id, organization_id: org, kind: 'person', handle: `Handle${n}` })));
        h.world.tables.intel_reports = [
            // 101: only a level-3 record; 102: a record with the Alpha caveat; 103: a decision record only (the board's
            // alone, and never what lists a subject); 104: the reader's own level-5 filing; 105: a blocked feed's record only;
            // 106: an advisory at level 0; 107: nothing; 108: 200 caveated records, then one plain one.
            { id: r(1), organization_id: org, subject_id: s(101), record_kind: 'sighting', origin: 'local', classification_level: 3, created_by_id: U.high, source_feed_id: null, source_organization_id: null, created_at: '2026-01-04T00:00:00Z' },
            { id: r(2), organization_id: org, subject_id: s(102), record_kind: 'sighting', origin: 'local', classification_level: 0, created_by_id: U.high, source_feed_id: null, source_organization_id: null, created_at: '2026-01-04T00:00:00Z' },
            { id: r(3), organization_id: org, subject_id: s(103), record_kind: 'decision', origin: 'local', classification_level: 0, created_by_id: U.high, source_feed_id: null, source_organization_id: null, created_at: '2026-01-04T00:00:00Z' },
            { id: r(4), organization_id: org, subject_id: s(104), record_kind: 'sighting', origin: 'local', classification_level: 5, created_by_id: U.reader, source_feed_id: null, source_organization_id: null, created_at: '2026-01-04T00:00:00Z' },
            { id: r(5), organization_id: org, subject_id: s(105), record_kind: 'sighting', origin: 'ext', classification_level: 0, created_by_id: null, source_feed_id: 'f0000000-0000-4000-8000-000000000001', source_organization_id: null, created_at: '2026-01-04T00:00:00Z' },
            ...Array.from({ length: 200 }, (_v, i) => ({ id: r(1000 + i), organization_id: org, subject_id: s(108), record_kind: 'sighting', origin: 'local', classification_level: 0, created_by_id: U.high, source_feed_id: null, source_organization_id: null, created_at: '2026-01-04T00:00:00Z' })),
            { id: r(9999), organization_id: org, subject_id: s(108), record_kind: 'sighting', origin: 'local', classification_level: 0, created_by_id: U.high, source_feed_id: null, source_organization_id: null, created_at: '2026-01-05T00:00:00Z' },
        ];
        h.world.tables.intel_report_limiting_markers = [{ report_id: r(2), marker_id: 2 }, ...Array.from({ length: 200 }, (_v, i) => ({ report_id: r(1000 + i), marker_id: 2 }))];
        h.world.tables.warrants = [{ id: w(1), organization_id: org, subject_id: s(106), classification_level: 0, issued_by: U.high, source_feed_id: null, created_at: '2026-01-04T00:00:00Z' }];
        h.world.tables.intel_source_tiers = [{ id: 1, organization_id: org, partner_organization_id: null, feed_id: 'f0000000-0000-4000-8000-000000000001', tier: 'blocked' }];
        const readers = [
            viewer(org),
            viewer(org, { clearanceLevel: { level: 3 } }),
            viewer(org, { limitingMarkers: [{ id: 2 }] }),
            viewer(org, { permissions: [...ALL_VIEW, 'request:triage'] }),
            viewer(org, { permissions: [...ALL_VIEW, 'intel:manage'] }),
            viewer(org, { id: U.high }),
        ];
        let compared = 0;
        let yes = 0;
        for (const reader of readers) {
            const resolved = await resolveRefs(org, reader, subjects.map((id) => ({ kind: 'subject' as const, id })));
            const listed = await readListedSubjects(org, intelReaderOf(reader), await readBlockedSources(org), subjects);
            for (const subject of subjects) {
                expect(resolved.has(wikiRefKey('subject', subject)), `${subject} for ${JSON.stringify(reader.clearanceLevel)} ${reader.permissions.length} ${reader.id}`).toBe(listed.has(subject));
                compared++;
                if (listed.has(subject)) yes++;
            }
        }
        expect(compared).toBe(readers.length * subjects.length);
        // The world is not trivially all-no or all-yes.
        expect(yes).toBeGreaterThan(readers.length);
        expect(yes).toBeLessThan(compared);
    });

    it('a subject whose only record is a decision record never resolves, even for the board (the Index never lists it)', async () => {
        const id = '5b000000-0000-4000-8000-0000000000d1';
        h.world.tables.intel_subjects.push({ id, organization_id: org, kind: 'person', handle: 'DecisionOnlyHandle' });
        h.world.tables.intel_reports.push({ id: '9e000000-0000-4000-8000-0000000000d1', organization_id: org, subject_id: id, record_kind: 'decision', origin: 'local', classification_level: 0, created_by_id: U.high, summary: 'Board decision', source_feed_id: null, source_organization_id: null, created_at: '2026-01-04T00:00:00Z' });
        const board = viewer(org, { permissions: [...ALL_VIEW, 'request:triage', 'intel:manage'] });
        expect((await resolveRefs(org, board, [{ kind: 'subject', id }])).has(wikiRefKey('subject', id))).toBe(false);
        expect((await readWikiLinkTargets(org, board, 'DecisionOnly', ['subject'])).targets.subject).toEqual([]);
    });
});

// The picker never cuts before the gate: every kind reads its candidates ONCE with its read rule in SQL before the cut, so a row the reader may not
// read never takes a place. A kind the reader may not read at all is never read. `narrow` is what is shown alone (fewer than the most), never why
// the reading stopped, so it never counts rows the reader may not read (never a claim that nothing else matches).
describe('the picker', () => {
    const hex = (n: number) => n.toString(16).padStart(12, '0');
    const hiddenRecords = (n: number) => Array.from({ length: n }, (_v, i) => ({
        id: `9e000000-0000-4000-8000-${hex(500 + i)}`, organization_id: org, subject_id: SUBJ.hidden, record_kind: 'sighting', origin: 'local',
        classification_level: 3, created_by_id: U.high, summary: `Classified sighting ${i}`, source_feed_id: null, source_organization_id: null,
        created_at: `2026-05-${String((i % 28) + 1).padStart(2, '0')}T00:00:00Z`,
    }));
    const clientMembers = (n: number) => Array.from({ length: n }, (_v, i) => ({
        id: 7000 + i, organization_id: org, name: `Alpha client ${String(i).padStart(3, '0')}`, display_name: null, role_id: ROLE.client, deleted_at: null,
        clearance_level_id: null, clearance_reviewed_at: null,
    }));

    it('records: a reader is shown the record they may read however many newer ones they may not read match the words', async () => {
        const quiet = await readWikiLinkTargets(org, viewer(org), 'sighting', ['record']);
        h.world.tables.intel_reports.push(...hiddenRecords(60));
        const crowded = await readWikiLinkTargets(org, viewer(org), 'sighting', ['record']);
        expect(crowded.targets.record?.map((r) => r.id)).toEqual([REC.open]);
        // The same answer as with none of them there: nothing about what they may not read.
        expect(crowded).toEqual(quiet);
        expect(crowded.narrow).toEqual(['record']);
    });

    it('a member: thirty Client role holders sorting first never take the member\'s place', async () => {
        h.world.tables.users.push(...clientMembers(30), { id: 7999, organization_id: org, name: 'Alpha member', display_name: null, role_id: ROLE.member, deleted_at: null, clearance_level_id: null, clearance_reviewed_at: null });
        const out = await readWikiLinkTargets(org, viewer(org), 'Alpha', ['member']);
        expect(out.targets.member?.map((m) => m.id)).toEqual(['7999']);
        expect(out.narrow).toEqual(['member']);
    });

    it('narrow says the same whether a hundred matches the reader may not read sit behind the one they may', async () => {
        const memberRow = { id: 6999, organization_id: org, name: 'Alpha aardvark', display_name: null, role_id: ROLE.member, deleted_at: null, clearance_level_id: null, clearance_reviewed_at: null };
        h.world.tables.users.push(memberRow);
        const quiet = await readWikiLinkTargets(org, viewer(org), 'Alpha', ['member']);
        // A hundred and five Client role holders match the words: none of them is a candidate, none shows.
        h.world.tables.users.push(...clientMembers(105));
        const crowded = await readWikiLinkTargets(org, viewer(org), 'Alpha', ['member']);
        expect(crowded.targets.member?.map((m) => m.id)).toEqual(['6999']);
        expect(crowded).toEqual(quiet);
        expect(crowded.narrow).toEqual(['member']);
    });

    it('a list of the most a kind shows is not in narrow; a kind the reader may not read is not read at all', async () => {
        h.world.tables.users.push(...Array.from({ length: 9 }, (_v, i) => ({ id: 6000 + i, organization_id: org, name: `Alpha member ${i}`, display_name: null, role_id: ROLE.member, deleted_at: null, clearance_level_id: null, clearance_reviewed_at: null })));
        const full = await readWikiLinkTargets(org, viewer(org), 'Alpha', ['member']);
        expect(full.targets.member).toHaveLength(8);
        expect(full.narrow).toEqual([]);
        // No intel:view: no subject or record is read, whatever matches; no operations:view: no operation either.
        const reads = (t: string) => h.world.reads(t).length;
        const before = { s: reads('intel_subjects'), r: reads('intel_reports'), o: reads('operations') };
        const blind = viewer(org, { permissions: ALL_VIEW.filter((p) => p !== 'intel:view' && p !== 'operations:view') });
        const out = await readWikiLinkTargets(org, blind, 'Open', ['subject', 'record', 'operation']);
        expect(out).toEqual({ targets: {}, narrow: [] });
        expect({ s: reads('intel_subjects'), r: reads('intel_reports'), o: reads('operations') }).toEqual(before);
    });
});
