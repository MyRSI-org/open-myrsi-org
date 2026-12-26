import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeGovReadsDb, type GovReadsDb } from './fixtures/govReadsDb';
import { govWorld, ORG, VIEWER, AUTHOR, SENATOR, SENATOR_2, DEPARTED, ago } from './fixtures/govReadsWorld';

// =============================================================================
// The Government reads are HONEST. Behaviour, over a row-store fake of PostgREST.
//   - a read that fails throws (the subset answers 500) or answers its block `unavailable`: never [], never 0;
//   - every list filters in SQL before its cap (a viewer's own Draft bill is on page 1 behind thirty of another
//     member's drafts; another member's draft order never lists) and pages by a keyset cursor;
//   - every ListMeta is one that lib/listMeta.ts listMetaOf built (identity, not a look-alike);
//   - every record is ONE null for missing, another org's and a draft that is not yours;
//   - every read is org-scoped (each query carries the caller's organization_id) and throws without an org.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/govReadsDb').GovReadsDb,
    metas: [] as unknown[],
    holders: { count: 4, saturated: false, fail: false },
    clientRoleId: 3 as number | null,
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
        ...actual,
        supabase: { from: (t: string) => h.db.client.from(t), rpc: (fn: string, a: Record<string, unknown>) => h.db.client.rpc(fn, a) },
        getSystemRoles: async () => ({ client: { id: 3, name: 'Client' } }),
        placedClientRoleId: async () => h.clientRoleId,
        broadcastToOrg: vi.fn(async () => undefined),
    };
});
vi.mock('../lib/db/permissionHolders', () => ({
    usersHoldingPermission: async () => {
        if (h.holders.fail) throw new Error('holder lookup failed');
        return { count: h.holders.count, saturated: h.holders.saturated };
    },
}));
vi.mock('../lib/db/notifications', () => ({ notify: vi.fn(), resolveNotifications: vi.fn(async () => 0) }));
vi.mock('../lib/listMeta', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/listMeta')>();
    return {
        ...actual,
        listMetaOf: (...args: Parameters<typeof actual.listMetaOf>) => {
            const meta = actual.listMetaOf(...args);
            h.metas.push(meta);
            return meta;
        },
    };
});

const lists = await import('../lib/db/government/reads/lists');
const orders = await import('../lib/db/government/reads/orders');
const records = await import('../lib/db/government/reads/records');
const { readGovOverview, readGovernmentFloor, emptyChairsSince } = await import('../lib/db/government/reads/overview');
const { readOfficeRecord } = await import('../lib/db/government/reads/office');
const { readGovCitizen, readGovChangedForMe, ORDER_NOTICE_SKEW_MS, TOLD_CAP } = await import('../lib/db/government/reads/citizen');
const { readElectionProjection } = await import('../lib/db/government/reads/projection');

const viewer = (id: number, extra: string[] = []) => ({ id, permissions: ['gov:view', 'gov:participate', ...extra] });
const page = (limit = 25, before: number | null = null, statuses: string[] | null = null) => ({ limit, before, statuses });
const failOn = (db: GovReadsDb, table: string) => { db.fail = (c) => (c.table === table ? { code: '57014', message: 'canceling statement' } : null); };
/** Was this meta built by listMetaOf (the very object)? */
const fromListMetaOf = (meta: unknown) => h.metas.some((m) => m === meta);

beforeEach(() => {
    h.db = makeGovReadsDb(govWorld());
    h.metas = [];
    h.holders = { count: 4, saturated: false, fail: false };
    h.clientRoleId = 3;
});

describe('the lists filter in SQL, page by a keyset and carry listMetaOf\'s meta', () => {
    it('elections: newest first, this org only, the viewer\'s own "have I voted" only where the poll opened', async () => {
        const p = await lists.readElectionsPage(ORG, viewer(VIEWER), page());
        expect(p.rows.map((r) => r.id)).toEqual([4, 3, 2, 1]);
        expect(p.next).toBeNull();
        expect(p.meta).toEqual({ cap: 25, returned: 4, saturated: false, oldestIncludedAt: ago(80) });
        expect(fromListMetaOf(p.meta)).toBe(true);
        expect(p.rows.find((r) => r.id === 1)?.hasVoted).toBe(true);
        expect(p.rows.find((r) => r.id === 2)?.hasVoted).toBe(false);
        expect(p.rows.find((r) => r.id === 4)).not.toHaveProperty('hasVoted');
    });

    it('a page the size of its limit says it may have more, and the cursor reads the rest', async () => {
        const first = await lists.readElectionsPage(ORG, viewer(VIEWER), page(2));
        expect(first.rows.map((r) => r.id)).toEqual([4, 3]);
        expect(first.meta.saturated).toBe(true);
        expect(first.next).toBe(3);
        const second = await lists.readElectionsPage(ORG, viewer(VIEWER), page(2, first.next));
        expect(second.rows.map((r) => r.id)).toEqual([2, 1]);
        expect(second.next).toBeNull();
    });

    it('bills: a Draft only to its author, decided before the cap (the viewer\'s draft is on page 1 behind thirty others)', async () => {
        for (let i = 0; i < 30; i++) {
            h.db.tables.government_legislation.push({ id: 100 + i, organization_id: ORG, title: `Other draft ${i}`, summary: null, status: 'Draft', author_id: AUTHOR, sponsor_position_id: null, is_constitutional_amendment: false, voting_start: null, voting_end: null, votes_for: 0, votes_against: 0, votes_abstain: 0, created_at: ago(1), updated_at: ago(1) });
        }
        const p = await lists.readBillsPage(ORG, viewer(VIEWER), page());
        expect(p.rows.map((r) => r.id)).toEqual([4, 2]);
        expect(p.meta.returned).toBe(2);
        expect(p.meta.saturated).toBe(false);
        const theAuthors = await lists.readBillsPage(ORG, viewer(AUTHOR), page());
        expect(theAuthors.rows).toHaveLength(25);
        expect(theAuthors.meta.saturated).toBe(true);
        expect(theAuthors.rows.map((r) => r.id)).not.toContain(4);
    });

    it('bills and the statute book never list the same bill, and a status outside the page is refused', async () => {
        const bills = await lists.readBillsPage(ORG, viewer(VIEWER), page());
        const statutes = await lists.readStatutesPage(ORG, viewer(VIEWER), { ...page(), search: null });
        expect(statutes.rows.map((r) => r.id)).toEqual([5, 1]);
        expect(bills.rows.map((r) => r.id).filter((id) => statutes.rows.some((s) => s.id === id))).toEqual([]);
        await expect(lists.readBillsPage(ORG, viewer(VIEWER), page(25, null, ['Passed']))).rejects.toThrow();
    });

    it('the statute book searches the title and summary in SQL, and nothing typed changes the filter', async () => {
        const hit = await lists.readStatutesPage(ORG, viewer(VIEWER), { ...page(), search: 'TAX' });
        expect(hit.rows.map((r) => r.id)).toEqual([5]);
        expect(hit.rows[0]).toMatchObject({ status: 'Repealed', repealedByBillId: 1 });
        const odd = await lists.readStatutesPage(ORG, viewer(VIEWER), { ...page(), search: 'a,b).or(id.gt.0' });
        expect(odd.rows).toEqual([]);
        expect(fromListMetaOf(odd.meta)).toBe(true);
    });

    it('orders: the scope is SQL; another member\'s draft never lists; an order for named units lists for everyone with its units', async () => {
        const inForce = await orders.readOrdersPage(ORG, viewer(AUTHOR), { scope: 'in_force', limit: 25, cursor: null });
        expect(inForce.rows.map((r) => r.title)).toEqual(['Medics order', 'Everyone order']);
        const medics = inForce.rows[0];
        expect(medics).toMatchObject({ appliesToAll: false, appliesTo: [{ unitId: 10, label: 'Medical Det.' }] });
        const all = await orders.readOrdersPage(ORG, viewer(VIEWER), { scope: 'all', limit: 25, cursor: null });
        expect(all.rows.map((r) => r.title)).toEqual(['Viewer draft', 'Medics order', 'Everyone order', 'Revoked order', 'Expired order']);
        expect(all.rows.find((r) => r.title === 'Expired order')?.status).toBe('expired');
        const mine = await orders.readOrdersPage(ORG, viewer(VIEWER), { scope: 'mine', limit: 25, cursor: null });
        expect(mine.rows.map((r) => r.title)).toEqual(['Viewer draft']);
        expect(fromListMetaOf(all.meta) && fromListMetaOf(mine.meta) && fromListMetaOf(inForce.meta)).toBe(true);
    });

    it('orders page by (created_at, id) without skipping or repeating', async () => {
        const seen: string[] = [];
        let cursor: { before: string; beforeId: string } | null = null;
        for (let i = 0; i < 5; i++) {
            const p = await orders.readOrdersPage(ORG, viewer(VIEWER), { scope: 'all', limit: 2, cursor });
            seen.push(...p.rows.map((r) => r.title));
            if (!p.next) break;
            cursor = p.next;
        }
        expect(seen).toEqual(['Viewer draft', 'Medics order', 'Everyone order', 'Revoked order', 'Expired order']);
    });

});

describe('a failure is said, never shown as nothing', () => {
    it('every list throws when its read fails (never [])', async () => {
        failOn(h.db, 'government_elections');
        await expect(lists.readElectionsPage(ORG, viewer(VIEWER), page())).rejects.toThrow();
        failOn(h.db, 'government_legislation');
        await expect(lists.readBillsPage(ORG, viewer(VIEWER), page())).rejects.toThrow();
        await expect(lists.readStatutesPage(ORG, viewer(VIEWER), { ...page(), search: null })).rejects.toThrow();
        failOn(h.db, 'government_motions');
        await expect(lists.readMotionsPage(ORG, viewer(VIEWER), page())).rejects.toThrow();
        failOn(h.db, 'government_orders');
        await expect(orders.readOrdersPage(ORG, viewer(VIEWER), { scope: 'all', limit: 25, cursor: null })).rejects.toThrow();
    });

    it('a hydration read that fails fails the list too (a row with nobody behind it is never shown as complete)', async () => {
        failOn(h.db, 'users');
        await expect(lists.readBillsPage(ORG, viewer(VIEWER), page())).rejects.toThrow();
        failOn(h.db, 'government_election_voter_registry');
        await expect(lists.readElectionsPage(ORG, viewer(VIEWER), page())).rejects.toThrow();
    });

    it('the Overview: each block on its own; a failed one is unavailable and the rest still read', async () => {
        const all = await readGovOverview(ORG);
        expect(all.vacancies).toMatchObject({ state: 'ok' });
        if (all.vacancies.state !== 'ok') throw new Error('unreachable');
        expect(all.vacancies.data.rows).toEqual([
            { office: { id: 10, name: 'Senator', abolished: false }, branchName: 'Senate', vacant: 1, emptySince: [ago(2)] },
            { office: { id: 20, name: 'President', abolished: false }, branchName: 'Executive', vacant: 1, emptySince: [ago(9)] },
        ]);
        expect(all.termsEnding.state === 'ok' && all.termsEnding.data.rows.map((r) => r.holderId)).toEqual([100]);
        expect(all.stalledBills.state === 'ok' && all.stalledBills.data.rows.map((r) => r.id)).toEqual([2]);
        expect(all.elections.state === 'ok' && all.elections.data.awaitingCertification.rows.map((r) => r.id)).toEqual([3]);
        expect(all.elections.state === 'ok' && all.elections.data.flagged.rows.map((r) => [r.id, r.flagReason])).toEqual([[4, 'missed']]);
        expect(all.floor).toEqual({ bills: { state: 'ok', data: 1 }, motions: { state: 'ok', data: 2 }, orders: { state: 'ok', data: 2 } });
        expect(all.decided.state === 'ok' && all.decided.data.map((d) => [d.kind, d.outcome])).toEqual([
            ['order', 'Issued'], ['order', 'Issued'], ['order', 'Revoked'], ['motion', 'Passed'], ['bill', 'Repealed'],
        ]);

        failOn(h.db, 'government_legislation');
        const part = await readGovOverview(ORG);
        expect(part.stalledBills).toEqual({ state: 'unavailable' });
        expect(part.floor.bills).toEqual({ state: 'unavailable' });
        expect(part.decided).toEqual({ state: 'unavailable' });
        expect(part.vacancies.state).toBe('ok');
        expect(part.floor.motions).toEqual({ state: 'ok', data: 2 });
    });

    it('an empty chair whose history cannot be read says Vacant only (no date), never a guessed one', async () => {
        h.db.fail = (c) => (c.table === 'government_position_holders' && c.filters.some((f) => f.startsWith('in:position_id')) && !c.filters.some((f) => f.startsWith('is:ended_at')) ? { code: '57014', message: 'x' } : null);
        const o = await readGovOverview(ORG);
        expect(o.vacancies.state === 'ok' && o.vacancies.data.rows.map((r) => [r.vacant, r.emptySince])).toEqual([[1, null], [1, null]]);
    });

    it('the office record: a failed section is unavailable, the rest read', async () => {
        failOn(h.db, 'government_orders');
        const r = await readOfficeRecord(ORG, viewer(VIEWER), 20);
        expect(r?.ordersInForce).toEqual({ state: 'unavailable' });
        expect(r?.history.state).toBe('ok');
    });

    it('the citizen strip: each line on its own', async () => {
        failOn(h.db, 'government_order_scopes');
        const c = await readGovCitizen(ORG, viewer(VIEWER));
        expect(c.changedForMe).toEqual({ state: 'unavailable' });
        expect(c.needsMe.state).toBe('ok');
        expect(c.decided.state).toBe('ok');
    });

    it('turnout with an electorate that cannot be counted gives no percentage (a saturated or failed count)', async () => {
        h.db.tables.government_elections.find((e) => e.id === 2)!.eligible_voter_count = null;
        h.holders.saturated = true;
        const sat = await records.readElectionRecord(ORG, viewer(VIEWER), 2);
        expect(sat?.turnout).toEqual({ state: 'ok', data: { voters: 2, electorate: null, electorateSource: null, percent: null, quorumPct: 50, reached: null } });
        h.holders = { count: 4, saturated: false, fail: true };
        const failed = await records.readElectionRecord(ORG, viewer(VIEWER), 2);
        expect(failed?.turnout && failed.turnout.state === 'ok' && failed.turnout.data.percent).toBeNull();
        h.holders = { count: 8, saturated: false, fail: false };
        const live = await records.readElectionRecord(ORG, viewer(VIEWER), 2);
        expect(live?.turnout).toEqual({ state: 'ok', data: { voters: 2, electorate: 8, electorateSource: 'live', percent: 25, quorumPct: 50, reached: false } });
        failOn(h.db, 'government_election_voter_registry');
        await expect(records.readElectionRecord(ORG, viewer(VIEWER), 2)).rejects.toThrow();
    });

    it('a restricted motion\'s electorate is Unavailable while the Client role cannot be placed, never counted with Clients in', async () => {
        expect(typeof await records.motionElectorate(ORG, [10])).toBe('number');
        h.clientRoleId = null;
        expect(await records.motionElectorate(ORG, [10])).toBeNull();
    });
});

describe('the records', () => {
    it('ONE null for missing, another org\'s, and a draft that is not yours', async () => {
        const v = viewer(VIEWER);
        expect(await records.readElectionRecord(ORG, v, 9)).toBeNull();
        expect(await records.readElectionRecord(ORG, v, 12345)).toBeNull();
        expect(await records.readBillRecord(ORG, v, 9)).toBeNull();
        expect(await records.readBillRecord(ORG, v, 3)).toBeNull();
        expect((await records.readBillRecord(ORG, viewer(AUTHOR), 3))?.bill.title).toBe('Secret draft');
        expect(await records.readMotionRecord(ORG, v, 9)).toBeNull();
        expect(await orders.readOrderRecord(ORG, v, 'bbbbbbbb-0000-4000-8000-000000000009')).toBeNull();
        expect(await orders.readOrderRecord(ORG, v, 'aaaaaaaa-0000-4000-8000-000000000005')).toBeNull();
        expect(await orders.readOrderRecord(ORG, v, 'not-a-uuid')).toBeNull();
        expect(await readOfficeRecord(ORG, v, 99)).toBeNull();
        expect(await readElectionProjection(ORG, viewer(VIEWER, ['gov:electoral_officer']), 9)).toBeNull();
    });

    it('a bill: its division by seat, empty seats drawn empty, and a former seat\'s counted vote', async () => {
        const voting = await records.readBillRecord(ORG, viewer(VIEWER), 2);
        expect(voting?.division).toEqual({
            state: 'ok',
            data: {
                seats: [
                    { office: { id: 10, name: 'Senator', abolished: false }, holder: { id: SENATOR, name: 'Senator One', avatarUrl: `https://x/${SENATOR}.png` }, vote: 'for' },
                    { office: { id: 10, name: 'Senator', abolished: false }, holder: { id: SENATOR_2, name: 'Senator Two', avatarUrl: `https://x/${SENATOR_2}.png` }, vote: null },
                    { office: { id: 10, name: 'Senator', abolished: false }, holder: null, vote: null },
                ],
                formerSeats: [],
            },
        });
        expect(voting?.parent).toEqual({ id: 1, title: 'Fuel Act', status: 'Passed', repealedAt: null, repealedByBill: false, repealReason: null });
        expect(voting?.comments.state === 'ok' && voting.comments.data.rows.map((c) => c.content)).toEqual(['Good bill', 'Agreed']);
        const passed = await records.readBillRecord(ORG, viewer(VIEWER), 1);
        expect(passed?.division?.state === 'ok' && passed.division.data.formerSeats).toEqual([
            { office: { id: 10, name: 'Senator', abolished: false }, person: { id: DEPARTED, name: 'Gone', avatarUrl: `https://x/${DEPARTED}.png` }, vote: 'for' },
        ]);
        const draft = await records.readBillRecord(ORG, viewer(VIEWER), 4);
        expect(draft?.division).toBeNull();
    });

    it('an office: its holders with their mandate or appointer, its history in the vocabulary, what it carries', async () => {
        const r = await readOfficeRecord(ORG, viewer(VIEWER), 10);
        expect(r?.office).toMatchObject({ id: 10, state: 'live', fillMethod: 'Elected', branch: { id: 1, name: 'Senate', branchType: 'Legislative', abolished: false } });
        expect(r?.holders.state === 'ok' && r.holders.data.map((x) => [x.holderId, x.appointedBy?.id ?? null, x.mandate])).toEqual([
            // The seating election's turnout, its registry's voters over its electorate snapshot.
            [100, null, { electionId: 1, title: 'Senate 1', votes: 2, percent: 66.67, ballotsCast: 3, turnout: 25 }],
            [101, AUTHOR, null],
        ]);
        expect(r?.history.state === 'ok' && r.history.data.rows.map((x) => [x.holderId, x.reason])).toEqual([
            [105, 'term_ended'], [102, 'removed'], [103, 'ended'],
        ]);
        // Never who ended a seat, never a stored reason's text.
        expect(JSON.stringify(r?.history)).not.toMatch(/griefing|appointedBy|endedBy/);
        // Whether it is a seat with power, and which named grants are in force, are the server's (no policy row: off).
        expect(r?.carries).toEqual({
            powers: { propose: true, vote: true, veto: false, call: false, issue: false, judge: false }, namedGrants: ['wiki:edit'],
            apex: true, grants: { state: 'ok', data: { on: false, inForce: [] } },
            // The catalogue's words (none seeded here: no words, the code reads as itself).
            grantLabels: { state: 'ok', data: {} },
        });
        // The empty chair is dated by the seat history (the lapse two days ago), as the Overview dates it.
        expect(r?.emptySince).toEqual({ state: 'ok', data: [ago(2)] });
        const abolished = await readOfficeRecord(ORG, viewer(VIEWER), 30);
        expect(abolished?.office).toMatchObject({ state: 'abolished', abolishedAt: ago(50) });
        expect(abolished?.emptySince).toBeNull();
        const president = await readOfficeRecord(ORG, viewer(VIEWER), 20);
        expect(president?.ordersInForce.state === 'ok' && president.ordersInForce.data.rows.map((o) => o.title)).toEqual(['Medics order', 'Everyone order']);
    });

    it('an order: its signer and the office it was signed with, its units, its bill', async () => {
        const revoked = await orders.readOrderRecord(ORG, viewer(VIEWER), 'aaaaaaaa-0000-4000-8000-000000000004');
        expect(revoked?.order).toMatchObject({ status: 'revoked', revokedReason: 'Superseded', revokedBy: { id: AUTHOR }, revokedByOffice: { id: 20, name: 'President' } });
        const everyone = await orders.readOrderRecord(ORG, viewer(VIEWER), 'aaaaaaaa-0000-4000-8000-000000000001');
        expect(everyone?.order).toMatchObject({ appliesToAll: true, appliesTo: [], relatedBill: { id: 1, title: 'Fuel Act' }, body: 'All hands' });
    });
});

describe('the citizen strip', () => {
    it('needs me: the votes this member can cast and has not, soonest to close first', async () => {
        const v = await readGovCitizen(ORG, viewer(VIEWER));
        expect(v.needsMe).toEqual({ state: 'ok', data: [{ kind: 'election', id: 2, title: 'President', closesAt: expect.any(String), openedAt: ago(2) }] });
        const s = await readGovCitizen(ORG, viewer(SENATOR));
        expect(s.needsMe.state === 'ok' && s.needsMe.data.map((x) => [x.kind, x.id])).toEqual([['motion', 1], ['election', 2]]);
        // Without gov:participate there is no election or open motion to owe.
        const noVote = await readGovCitizen(ORG, { id: SENATOR, permissions: ['gov:view'] });
        expect(noVote.needsMe.state === 'ok' && noVote.needsMe.data).toEqual([]);
    });

    it('changed for me: orders in force that apply to me (everyone\'s, or my unit\'s), issued this week', async () => {
        const v = await readGovCitizen(ORG, viewer(VIEWER));
        expect(v.changedForMe.state === 'ok' && v.changedForMe.data.rows.map((o) => o.title)).toEqual(['Medics order', 'Everyone order']);
        const a = await readGovCitizen(ORG, viewer(AUTHOR));
        expect(a.changedForMe.state === 'ok' && a.changedForMe.data.rows.map((o) => o.title)).toEqual(['Everyone order']);
        expect(v.changedForMe.state === 'ok' && fromListMetaOf(v.changedForMe.data.meta)).toBe(true);
    });

    it('the bell\'s part read is that line alone, the same rows, never wider: a unit\'s order only to its members', async () => {
        const v = await readGovChangedForMe(ORG, viewer(VIEWER));
        expect(Object.keys(v)).toEqual(['changedForMe', 'notifiedOrders']);
        expect(v.changedForMe).toEqual((await readGovCitizen(ORG, viewer(VIEWER))).changedForMe);
        h.db.calls.length = 0;
        const a = await readGovChangedForMe(ORG, viewer(AUTHOR));
        expect(a.changedForMe.state === 'ok' && a.changedForMe.data.rows.map((o) => o.title)).toEqual(['Everyone order']);
        // It reads no vote, no ballot and no decision.
        const touched = new Set(h.db.calls.map((c) => c.table));
        for (const t of ['government_elections', 'government_election_voter_registry', 'government_motion_votes', 'government_legislation_votes']) {
            expect(touched.has(t), t).toBe(false);
        }
        // A failure is said, never an empty line.
        failOn(h.db, 'government_orders');
        expect(await readGovChangedForMe(ORG, viewer(VIEWER))).toEqual({ changedForMe: { state: 'unavailable' }, notifiedOrders: { state: 'unavailable' } });
    });

    it('the bell\'s told-check: an order inside the window whose notice the spine wrote to THIS viewer, in THIS org', async () => {
        const ORDER_1 = 'aaaaaaaa-0000-4000-8000-000000000001';
        const ORDER_2 = 'aaaaaaaa-0000-4000-8000-000000000002';
        const MIN = 60_000;
        const issued1 = Date.parse(ago(0.5));
        const issued2 = Date.parse(ago(0.25));
        const at = (ms: number) => new Date(ms).toISOString();
        const fresh = (id: string, when: number) => { const o = h.db.tables.government_orders.find((r) => r.id === id); if (o) o.issued_at = at(when); };
        fresh(ORDER_1, issued1);
        fresh(ORDER_2, issued2);
        const notice = (id: number, userId: number, order: string, createdAt: number, over: Record<string, unknown> = {}) =>
            ({ id, organization_id: ORG, user_id: userId, source: 'government', source_id: `order:${order}`, type: 'order_issued', created_at: at(createdAt), ...over });
        h.db.tables.notifications = [
            // Everyone order: the viewer's own notice, written as it was issued: told.
            notice(1, VIEWER, ORDER_1, issued1 + MIN),
            // Medics order: another member of the unit was told, the viewer was not (joined the unit or gained gov:view after
            // the publish, or past the notice's recipient cap): not told, so the bell says it to them.
            notice(2, SENATOR, ORDER_2, issued2 + MIN),
            // The viewer's row in ANOTHER org with its subject, one of another type here, and rows older than the order: none tells.
            notice(3, VIEWER, ORDER_2, issued2 + MIN, { organization_id: 'other-org' }),
            notice(4, VIEWER, ORDER_2, issued2 + MIN, { type: 'something_else' }),
            notice(5, VIEWER, ORDER_2, issued2 - 120 * MIN),
            notice(6, VIEWER, ORDER_2, issued2 - 24 * 60 * MIN),
        ];
        h.db.calls.length = 0;
        const v = await readGovChangedForMe(ORG, viewer(VIEWER));
        expect(v.changedForMe.state === 'ok' && v.changedForMe.data.rows.map((o) => o.title)).toEqual(['Medics order', 'Everyone order']);
        expect(v.notifiedOrders).toEqual({ state: 'ok', data: [ORDER_1] });
        // ONE read for every order inside the bell's window, on the viewer's own rows in this org, bounded below in time
        // (idx_notifications_user_created serves it; never a scan of every tenant's notices).
        const told = h.db.calls.filter((c) => c.table === 'notifications');
        expect(told).toHaveLength(1);
        expect(told[0].filters).toEqual(expect.arrayContaining([`eq:organization_id=${ORG}`, `eq:user_id=${VIEWER}`, 'gte:created_at']));
        expect(told[0].limit).toBe(TOLD_CAP);
        // The senator's own row tells the senator.
        const s = await readGovChangedForMe(ORG, viewer(SENATOR));
        expect(s.notifiedOrders).toEqual({ state: 'ok', data: [ORDER_2] });
        // A notice the database stamped a little before the app's issue instant (two clocks) still tells.
        h.db.tables.notifications.push(notice(7, VIEWER, ORDER_2, issued2 - ORDER_NOTICE_SKEW_MS + MIN));
        const skewed = await readGovChangedForMe(ORG, viewer(VIEWER));
        expect(skewed.notifiedOrders).toEqual({ state: 'ok', data: [ORDER_2, ORDER_1] });
        // The strip's own read asks nothing of the spine.
        h.db.calls.length = 0;
        await readGovCitizen(ORG, viewer(VIEWER));
        expect(h.db.calls.some((c) => c.table === 'notifications')).toBe(false);
        // A told-check that fails is said: the line stays, the check is unavailable (the bell then adds nothing).
        failOn(h.db, 'notifications');
        const f = await readGovChangedForMe(ORG, viewer(VIEWER));
        expect(f.changedForMe.state).toBe('ok');
        expect(f.notifiedOrders).toEqual({ state: 'unavailable' });
    });

    it('the told-check reads only the bell\'s window of the viewer\'s notices: older rows never fill it, a full read is never trusted', async () => {
        const ORDER_1 = 'aaaaaaaa-0000-4000-8000-000000000001';
        const o = h.db.tables.government_orders.find((r) => r.id === ORDER_1);
        if (o) o.issued_at = ago(0.5);
        // A cap's worth of the viewer's notices for this subject, all days older than the order (they stand for the
        // platform's older notices the time bound keeps the read off).
        h.db.tables.notifications = Array.from({ length: TOLD_CAP }, (_, i) =>
            ({ id: 100 + i, organization_id: ORG, user_id: VIEWER, source: 'government', source_id: `order:${ORDER_1}`, type: 'order_issued', created_at: ago(3 + i / 1000) }));
        const v = await readGovChangedForMe(ORG, viewer(VIEWER));
        expect(v.notifiedOrders).toEqual({ state: 'ok', data: [] });
        // Inside the window, a read that comes back full is unavailable (the bell then adds nothing), never a guess.
        for (const n of h.db.tables.notifications) n.created_at = ago(0.4);
        const full = await readGovChangedForMe(ORG, viewer(VIEWER));
        expect(full.changedForMe.state).toBe('ok');
        expect(full.notifiedOrders).toEqual({ state: 'unavailable' });
    });

    it('the told-check asks nothing about an order older than the bell\'s window', async () => {
        h.db.calls.length = 0;
        const v = await readGovChangedForMe(ORG, viewer(VIEWER));
        expect(v.notifiedOrders).toEqual({ state: 'ok', data: [] });
        expect(h.db.calls.some((c) => c.table === 'notifications')).toBe(false);
    });

    it('changed for me: units the read could not hold whole make the line unavailable, never a cut "Applies to"', async () => {
        // The Medics order names my unit and 999 more: its units read reaches the 1,000-row ceiling, so it cannot vouch.
        for (let i = 0; i < 999; i++) {
            h.db.tables.government_order_scopes.push({ id: 1000 + i, organization_id: ORG, order_id: 'aaaaaaaa-0000-4000-8000-000000000002', unit_id: 5000 + i, unit_label: `Unit ${i}` });
        }
        const v = await readGovCitizen(ORG, viewer(VIEWER));
        expect(v.changedForMe).toEqual({ state: 'unavailable' });
        expect(v.needsMe.state).toBe('ok');
        // One unit fewer reads whole.
        h.db.tables.government_order_scopes.pop();
        const whole = await readGovCitizen(ORG, viewer(VIEWER));
        const medics = whole.changedForMe.state === 'ok' ? whole.changedForMe.data.rows.find((o) => o.title === 'Medics order') : null;
        expect(medics?.appliesTo).toHaveLength(999);
    });
});

describe('org scope', () => {
    it('every read of a government table or a member carries the caller\'s organization_id', async () => {
        const v = viewer(SENATOR, ['gov:electoral_officer']);
        await lists.readElectionsPage(ORG, v, page());
        await lists.readBillsPage(ORG, v, page());
        await lists.readStatutesPage(ORG, v, { ...page(), search: 'act' });
        await lists.readMotionsPage(ORG, v, page());
        await orders.readOrdersPage(ORG, v, { scope: 'all', limit: 25, cursor: null });
        await records.readElectionRecord(ORG, v, 2);
        await records.readBillRecord(ORG, v, 1);
        await records.readMotionRecord(ORG, v, 2);
        await orders.readOrderRecord(ORG, v, 'aaaaaaaa-0000-4000-8000-000000000002');
        await readOfficeRecord(ORG, v, 10);
        await readGovOverview(ORG);
        await readGovCitizen(ORG, v);
        // The one exception: `permissions`, the platform's own catalogue (no organization_id column; a name's words, by
        // name, as lib/db/console.ts and the office writers read it). Nothing tenant-owned is read without the org.
        const reads = h.db.calls.filter((c) => (c.verb === 'select' || c.verb === 'update') && c.table !== 'permissions');
        expect(reads.length).toBeGreaterThan(40);
        for (const c of reads) expect(c.filters, `${c.table} ${c.columns}`).toContain(`eq:organization_id=${ORG}`);
        const catalogue = h.db.calls.filter((c) => c.table === 'permissions');
        expect(catalogue.every((c) => c.verb === 'select' && c.columns === 'name, description')).toBe(true);
    });

    it('every reader throws without an org', async () => {
        const v = viewer(VIEWER);
        await expect(lists.readElectionsPage('', v, page())).rejects.toThrow(/organizationId is required/);
        await expect(lists.readBillsPage('', v, page())).rejects.toThrow(/organizationId is required/);
        await expect(lists.readStatutesPage('', v, { ...page(), search: null })).rejects.toThrow(/organizationId is required/);
        await expect(lists.readMotionsPage('', v, page())).rejects.toThrow(/organizationId is required/);
        await expect(orders.readOrdersPage('', v, { scope: 'all', limit: 25, cursor: null })).rejects.toThrow(/organizationId is required/);
        await expect(records.readElectionRecord('', v, 1)).rejects.toThrow(/organizationId is required/);
        await expect(records.readBillRecord('', v, 1)).rejects.toThrow(/organizationId is required/);
        await expect(records.readMotionRecord('', v, 1)).rejects.toThrow(/organizationId is required/);
        await expect(orders.readOrderRecord('', v, 'aaaaaaaa-0000-4000-8000-000000000001')).rejects.toThrow(/organizationId is required/);
        await expect(readOfficeRecord('', v, 1)).rejects.toThrow(/organizationId is required/);
        await expect(readGovOverview('')).rejects.toThrow(/organizationId is required/);
        await expect(readGovCitizen('', v)).rejects.toThrow(/organizationId is required/);
        await expect(readElectionProjection('', v, 1)).rejects.toThrow(/organizationId is required/);
    });
});

describe('the empty-chair replay', () => {
    const seat = (id: number, start: string, end: string | null, term: string | null = null) => ({ id, position_id: 1, user_id: id, started_at: start, ended_at: end, term_ends_at: term });
    const now = Date.now();
    it('a never-filled chair dates from the office; an emptied one from when it emptied; a refilled one is not empty', () => {
        expect(emptyChairsSince([], 2, ago(100), now)).toEqual([ago(100), ago(100)]);
        expect(emptyChairsSince([seat(1, ago(50), ago(20))], 1, ago(100), now)).toEqual([ago(20)]);
        expect(emptyChairsSince([seat(1, ago(50), ago(20)), seat(2, ago(20), null)], 1, ago(100), now)).toEqual([]);
        // Three chairs, one held: the second emptied 5 days ago, the third was never filled after the office's day one.
        expect(emptyChairsSince([seat(1, ago(60), null), seat(2, ago(40), ago(5))], 3, ago(100), now)).toEqual([ago(100), ago(5)]);
        // A lapsed term empties its chair at the term's end.
        expect(emptyChairsSince([seat(1, ago(60), null, ago(3))], 1, ago(100), now)).toEqual([ago(3)]);
    });
});

describe('The order reads write nothing, and the header counts are exact', () => {
    it('an order past its expiry reads Expired on every order read, and no order read writes (the clock records it)', async () => {
        h.db.calls.length = 0;
        const all = await orders.readOrdersPage(ORG, viewer(VIEWER), { scope: 'all', limit: 25, cursor: null });
        expect(all.rows.find((r) => r.title === 'Expired order')?.status).toBe('expired');
        const inForce = await orders.readOrdersPage(ORG, viewer(VIEWER), { scope: 'in_force', limit: 25, cursor: null });
        expect(inForce.rows.map((r) => r.title)).not.toContain('Expired order');
        const record = await orders.readOrderRecord(ORG, viewer(VIEWER), 'aaaaaaaa-0000-4000-8000-000000000003');
        expect(record?.order).toMatchObject({ title: 'Expired order', status: 'expired' });
        const changed = await readGovChangedForMe(ORG, viewer(VIEWER));
        expect(changed.changedForMe.state === 'ok' && changed.changedForMe.data.rows.map((o) => o.title)).not.toContain('Expired order');
        expect(h.db.calls.length).toBeGreaterThan(0);
        expect(h.db.calls.filter((c) => c.verb !== 'select').map((c) => `${c.verb} ${c.table}`)).toEqual([]);
        // The stored row is untouched: still `active`, past its expiry.
        expect(h.db.tables.government_orders.find((r) => r.id === 'aaaaaaaa-0000-4000-8000-000000000003')?.status).toBe('active');
    });

    it('the header\'s three counts are exact head counts in this org, each null (never 0) when its read fails', async () => {
        // Elections under way: Voting (2), Counted (3) and the flagged Draft (4); the Concluded one and another org's are not.
        expect(await readGovernmentFloor(ORG)).toEqual({ elections: 3, bills: 1, motions: 2 });
        const heads = h.db.calls.filter((c) => c.head);
        expect(heads.length).toBe(3);
        for (const c of heads) expect(c.filters).toContain(`eq:organization_id=${ORG}`);
        failOn(h.db, 'government_elections');
        expect(await readGovernmentFloor(ORG)).toEqual({ elections: null, bills: 1, motions: 2 });
        await expect(readGovernmentFloor('')).rejects.toThrow(/organizationId is required/);
    });

    it('the elections count is not cut at the bundle\'s window of 50', async () => {
        for (let i = 0; i < 60; i++) {
            h.db.tables.government_elections.push({ ...h.db.tables.government_elections[1], id: 1000 + i, created_at: ago(1) });
        }
        expect((await readGovernmentFloor(ORG)).elections).toBe(63);
    });
});
