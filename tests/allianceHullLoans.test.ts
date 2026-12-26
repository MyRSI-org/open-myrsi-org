// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeFleetDb } from './fixtures/fleetDb';

// =============================================================================
// Hull loans to an ally. The REAL writers and readers on the constraint-true fleet fake with the Alliances rows
// (tests/fixtures/hullLoanWorld.ts).
//   - a loan to a partner needs our hull_loans grant to it in force (termInForceId) and Fleet on in BOTH orgs, read before
//     the hull is (TERM_NOT_IN_FORCE in words otherwise); a withheld partner reads as a stranger;
//   - the term is read again on every issue: a drop or an end refuses NEW loans only, an open loan runs to its return;
//   - the label is the directory's (else the org's name, at most 80), never the caller's; the term id is stamped;
//   - an ally borrows only what partnerHullAccess lets it see; the court's suspensions and our member rules are not read;
//   - Lend it offers an allied org only where the lend would be taken (fleet_lend_partners);
//   - the partner's read sees only what partnerHullAccess allows, by model: never a hull's name, its owner or its notes;
//   - the partner's tenant is told, generically, to its alliance officers (and the clock tells it a loan fell due);
//   - fleetOrgGone: a partner leaving the platform leaves each loan open and tells each lending owner once; a LENDER leaving
//     ends its loans to an ally with it (the cascade), each borrowing org told first, its officers and the flyer named.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as FakeFleetDb,
    notified: [] as Array<Record<string, unknown>>,
    hangar: new Set<number>(),
    withheld: new Set<string>(),
    banned: new Set<number>(),
    managers: {} as Record<string, number[]>,
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFleetDb } = await import('./fixtures/fleetDb');
    const { loanFnsFor } = await import('./fixtures/fleetLoanFns');
    const { HULL_LOAN_EXT } = await import('./fixtures/hullLoanWorld');
    h.db = makeFleetDb({ ...HULL_LOAN_EXT, rpc: loanFnsFor(() => h.db) });
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/db/notifications.js', () => ({
    notify: async (input: Record<string, unknown>) => {
        h.notified.push(input);
        const to = input.to as { users?: number[] };
        return { recipientIds: to.users ?? [], notificationIds: [] };
    },
    resolveNotifications: async () => 0,
}));
vi.mock('../lib/db/opPhase.js', () => ({ memberSeesOperation: async () => true }));
vi.mock('../lib/db/permissionHolders.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/permissionHolders')>()),
    userHoldsPermission: async (_org: string, userId: number, permission: string) => permission === 'fleet:manage_own' && h.hangar.has(userId),
    usersHoldingPermission: async (org: string, permission: string) => ({ ids: permission === 'alliance:manage' ? (h.managers[org] ?? []) : [], saturated: false }),
}));
vi.mock('../lib/db/bans.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/bans')>()),
    filterActivelyBanned: async (_org: string, ids: number[]) => new Set(ids.filter((id) => h.banned.has(id))),
}));
vi.mock('../lib/db/alliances/reads/partners.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/alliances/reads/partners')>()),
    orgsWithheldFrom: async (_org: string, _viewer: unknown, ids: readonly string[]) => new Set(ids.map((i) => i.toLowerCase()).filter((i) => h.withheld.has(i))),
    orgWithheldFrom: async (_org: string, _viewer: unknown, id: string) => h.withheld.has(id.toLowerCase()),
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const W = await import('./fixtures/hullLoanWorld');
const { ORG, OTHER, THIRD, TERM, M, HULL, H, A, P, HANGAR, STAFF_ONLY, DIRECTORY_NAME, LENDER_PRIVATE, due, refusalOf, openLoans, loanHolds, rpcCalls, isoIn, DAY, HOUR } = W;
const { cache } = await import('../lib/cache');
const loans = await import('../lib/db/fleetLoans');
const hl = await import('../lib/db/alliances/hullLoans');
const { fleetActions } = await import('../api/actions/fleet');
const { ALLIANCE_WORDS } = await import('../lib/alliances');
const { ALLIANCE_NOTICE_WORDS, ALLIANCES_LINK, FLYER_HANGAR_LINK } = await import('../lib/db/alliances/notices');
const { fleetOrgGone } = await import('../lib/db/fleetGone');
const { runFleetClock } = await import('../lib/db/sweeps/fleet');

const notInForce = { kind: 'renderable', code: 'TERM_NOT_IN_FORCE', status: 403, words: ALLIANCE_WORDS.TERM_NOT_IN_FORCE.words };
const lendTo = (actor: typeof A.peer, userShipId: number, partnerOrgId: string = OTHER) =>
    loans.issueLoan({ organizationId: ORG, actor, userShipId, borrower: { kind: 'partner', partnerOrgId }, dueAt: due(5) });
const loanOf = (id: string) => h.db.tables.fleet_loans.find((l) => l.id === id) as Record<string, unknown>;
const noticesIn = (org: string, type?: string) => h.notified.filter((n) => n.organizationId === org && (!type || n.type === type));
const callsSince = (n: number) => h.db.calls.slice(n);
/** The lend's own notices land after it answers (never awaited by the act): wait for them before a test clears the list. */
const lent = async (n: number) => { await vi.waitFor(() => expect(noticesIn(OTHER, 'alliance_hull_loan')).toHaveLength(n)); h.notified = []; };

beforeEach(() => {
    W.seedHullLoanWorld(h.db);
    cache.clear();
    h.notified = [];
    h.hangar = new Set(HANGAR);
    h.withheld = new Set();
    h.banned = new Set();
    h.managers = { [OTHER]: [P.officer], [THIRD]: [P.third], [ORG]: [] };
});

describe('a loan to a partner needs the hull-loan term in force and Fleet on in both orgs', () => {
    it('without the term (none, dropped, ended, another pair), refused in words before the hull is read, nothing written', async () => {
        for (const state of ['proposed', 'dropped', 'ended']) {
            W.setTerm(h.db, state);
            const from = h.db.calls.length;
            expect(await refusalOf(lendTo(A.peer, HULL.workhorse)), state).toMatchObject(notInForce);
            expect(callsSince(from).some((c) => c.table === 'user_ships'), state).toBe(false);
        }
        W.setTerm(h.db, 'in_force');
        // THIRD holds no pair with us; a Neutral pair holds no term.
        expect(await refusalOf(lendTo(A.peer, HULL.workhorse, THIRD))).toMatchObject(notInForce);
        h.db.tables.org_alliances[0].type = 'Neutral';
        expect(await refusalOf(lendTo(A.peer, HULL.workhorse))).toMatchObject(notInForce);
        expect(openLoans(h.db)).toHaveLength(0);
        expect(rpcCalls(h.db)).toBe(0);
    });

    it('Fleet off in either org refuses it; a partner withheld from the lender reads as a stranger', async () => {
        W.setFleet(h.db, OTHER, false);
        expect(await refusalOf(lendTo(A.peer, HULL.workhorse))).toMatchObject(notInForce);
        W.setFleet(h.db, OTHER, true);
        W.setFleet(h.db, ORG, false);
        cache.clear();
        expect(await refusalOf(lendTo(A.peer, HULL.workhorse))).toMatchObject(notInForce);
        W.setFleet(h.db, ORG, true);
        cache.clear();
        h.withheld.add(OTHER);
        expect(await refusalOf(lendTo(A.peer, HULL.workhorse))).toMatchObject(notInForce);
        expect(openLoans(h.db)).toHaveLength(0);
    });

    // A switched-off Alliances takes no part in a cross-org exchange.
    it('Alliances off in either org refuses it in words, nothing written; Lend it offers nobody; a stranger still reads as one', async () => {
        const alliancesOff = (org: string) => { (h.db.tables.organizations.find((o) => o.id === org) as Record<string, unknown>).features = { alliances: { enabled: false } }; cache.clear(); };
        const alliancesOn = (org: string) => { (h.db.tables.organizations.find((o) => o.id === org) as Record<string, unknown>).features = {}; cache.clear(); };
        alliancesOff(OTHER);
        expect(await refusalOf(lendTo(A.peer, HULL.workhorse))).toMatchObject({ code: 'ALLIANCES_OFF_THERE_LEND', status: 409, words: ALLIANCE_WORDS.ALLIANCES_OFF_THERE_LEND.words });
        expect(await hl.readLendPartners(ORG, A.officer, HULL.apollo)).toEqual({ partners: [] });
        alliancesOn(OTHER);
        alliancesOff(ORG);
        expect(await refusalOf(lendTo(A.peer, HULL.workhorse))).toMatchObject({ code: 'ALLIANCES_OFF_HERE', status: 409, words: ALLIANCE_WORDS.ALLIANCES_OFF_HERE.words });
        expect(await hl.readLendPartners(ORG, A.officer, HULL.apollo)).toEqual({ partners: [] });
        // A stranger's switch is never told: no term, the same words with Alliances off there.
        alliancesOn(ORG);
        alliancesOff(THIRD);
        expect(await refusalOf(lendTo(A.peer, HULL.workhorse, THIRD))).toMatchObject(notInForce);
        expect(openLoans(h.db)).toHaveLength(0);
        expect(rpcCalls(h.db)).toBe(0);
    });

    it('with it: the partner is the borrower, the term id stamped, the label the directory\'s; the hold is made', async () => {
        const { loanId } = await lendTo(A.peer, HULL.workhorse);
        expect(loanOf(loanId)).toMatchObject({
            source: 'issued', borrower_user_id: null, borrower_org_id: OTHER, borrower_guest_user_id: null, borrower_label: DIRECTORY_NAME, alliance_term_id: TERM,
        });
        expect(loanHolds(h.db)).toEqual([expect.objectContaining({ holder_id: loanId, state: 'held', user_ship_id: HULL.workhorse })]);
        // Fleet staff lend an org-owned hull the same way.
        const apollo = await lendTo(A.officer, HULL.apollo);
        expect(loanOf(apollo.loanId)).toMatchObject({ borrower_org_id: OTHER, alliance_term_id: TERM });
    });
});

describe('the label is read on the server, never from the caller', () => {
    it('through the action, every caller field but the org id is dropped', async () => {
        const out = await fleetActions['fleet:lend']({
            userId: M.peer, user: A.peer, organizationId: ORG, userShipId: HULL.workhorse, partnerOrgId: OTHER.toUpperCase(), dueAt: due(3),
            borrowerLabel: 'Typed by the caller', partnerLabel: 'Typed by the caller', allianceTermId: '99999999-9999-4999-8999-999999999999', borrowerId: M.owner,
        } as never) as { loanId: string };
        expect(loanOf(out.loanId)).toMatchObject({ borrower_label: DIRECTORY_NAME, alliance_term_id: TERM, borrower_user_id: null, borrower_org_id: OTHER });
        expect(JSON.stringify(h.db.tables.fleet_loans)).not.toContain('Typed by the caller');
    });

    it('no directory name: the org\'s own name; a long one is cut to 80', async () => {
        h.db.tables.org_directory_profiles = h.db.tables.org_directory_profiles.filter((p) => p.organization_id !== OTHER);
        const a = await lendTo(A.peer, HULL.workhorse);
        expect(loanOf(a.loanId).borrower_label).toBe('Kestrel Salvage Company');
        h.db.tables.org_directory_profiles.push({ organization_id: OTHER, display_name: 'K'.repeat(120), rsi_org_url: null });
        const b = await lendTo(A.officer, HULL.apollo);
        expect(loanOf(b.loanId).borrower_label).toBe('K'.repeat(80));
    });
});

describe('a drop or an end refuses NEW loans only; an open loan runs to its return', () => {
    it.each(['dropped', 'ended'])('%s: the next lend is refused, the one in flight extends and comes back', async (state) => {
        const { loanId } = await lendTo(A.peer, HULL.workhorse);
        W.setTerm(h.db, state);
        expect(await refusalOf(lendTo(A.officer, HULL.apollo))).toMatchObject(notInForce);
        expect(openLoans(h.db).map((l) => l.id)).toEqual([loanId]);
        await fleetActions['fleet:extend_loan']({ userId: M.peer, user: A.peer, organizationId: ORG, loanId, dueAt: due(9) } as never);
        await fleetActions['fleet:return_loan']({ userId: M.peer, user: A.peer, organizationId: ORG, loanId, outcome: 'as_left' } as never);
        expect(loanOf(loanId)).toMatchObject({ return_outcome: 'as_left' });
        await vi.waitFor(() => expect(noticesIn(OTHER, 'alliance_hull_loan').map((n) => (n.metadata as { kind: string }).kind)).toEqual(['out', 'extended', 'returned']));
    });
});

describe('an ally borrows only what it may see; our member rules are not its', () => {
    it('a hull needing work is refused in words; a hull not at Loan out is the ladder\'s refusal', async () => {
        expect(await refusalOf(lendTo(A.peer, H.needsWork))).toMatchObject({ code: 'PARTNER_FLYABLE', status: 409 });
        expect(await refusalOf(lendTo(A.owner, HULL.albatross))).toMatchObject({ code: 'NOT_LOANABLE' });
        expect(openLoans(h.db)).toHaveLength(0);
    });

    it('the court\'s suspensions and our borrower checks are never read for a partner', async () => {
        const from = h.db.calls.length;
        await lendTo(A.peer, HULL.workhorse);
        expect(callsSince(from).some((c) => c.table === 'member_suspensions')).toBe(false);
    });
});

describe('Lend it offers an allied org only where the server would take the lend', () => {
    const offer = (viewer: typeof A.peer, userShipId: number) => hl.readLendPartners(ORG, viewer, userShipId);

    it('the partner with the term, by its directory name, for a hull an ally may borrow', async () => {
        expect(await offer(A.peer, HULL.workhorse)).toEqual({ partners: [{ orgId: OTHER, label: DIRECTORY_NAME }] });
        expect(await offer(A.officer, HULL.apollo)).toEqual({ partners: [{ orgId: OTHER, label: DIRECTORY_NAME }] });
    });

    it('none without the term, with Fleet off in either org, for a partner withheld, a hull an ally may not see, a viewer who may not lend', async () => {
        const none = { partners: [] };
        expect(await offer(A.peer, H.needsWork)).toEqual(none);
        expect(await offer(A.owner, HULL.albatross)).toEqual(none);
        expect(await offer(STAFF_ONLY, HULL.apollo)).toEqual(none);
        await lendTo(A.peer, HULL.workhorse);
        expect(await offer(A.peer, HULL.workhorse)).toEqual(none);
        expect(await offer(A.officer, HULL.apollo)).toEqual({ partners: [{ orgId: OTHER, label: DIRECTORY_NAME }] });
        h.withheld.add(OTHER);
        expect(await offer(A.officer, HULL.apollo)).toEqual(none);
        h.withheld.clear();
        W.setFleet(h.db, OTHER, false);
        cache.clear();
        expect(await offer(A.officer, HULL.apollo)).toEqual(none);
        W.setFleet(h.db, OTHER, true);
        cache.clear();
        W.setTerm(h.db, 'dropped');
        expect(await offer(A.officer, HULL.apollo)).toEqual(none);
    });

    it('a hull the viewer may not address is the ONE 404', async () => {
        expect(await refusalOf(offer(A.peer, HULL.ghost))).toMatchObject({ kind: 'security', words: 'Ship not found.' });
    });
});

describe('the partner\'s read goes through partnerHullAccess', () => {
    const read = (org: string = OTHER) => hl.readPartnerHulls(org, { id: P.officer, permissions: ['alliance:manage'] }, ORG);

    it('only Loan out and org-owned hulls, live, flyable, not lent, by model; never a hull\'s name, owner or notes', async () => {
        const r = await read();
        expect(r).toMatchObject({ lenderOrgId: ORG, termInForce: true, lent: [] });
        expect(r.offered).toEqual([
            { model: 'Aurora MR', manufacturer: 'RSI', size: 'snub', capability: expect.any(String), count: 1 },
            { model: 'Carrack', manufacturer: 'RSI', size: 'large', capability: expect.any(String), count: 1 },
        ]);
        const text = JSON.stringify(r);
        for (const word of LENDER_PRIVATE) expect(text, word).not.toContain(word);
        expect(text).not.toMatch(/"(userId|ownerId|owner|user_id|name|customName|notes)"/);
    });

    it('a hull lent to us leaves the offer and joins Lent to us, by its model; a drop ends the offer, never the loan', async () => {
        const { loanId } = await lendTo(A.peer, HULL.workhorse);
        let r = await read();
        expect(r.offered.map((m) => m.model)).toEqual(['Carrack']);
        expect(r.lent).toEqual([expect.objectContaining({ loanId, model: 'Aurora MR', flyerId: null, overdue: false })]);
        W.setTerm(h.db, 'dropped');
        r = await read();
        expect(r).toMatchObject({ termInForce: false, offered: [] });
        expect(r.lent.map((l) => l.loanId)).toEqual([loanId]);
        for (const word of LENDER_PRIVATE) expect(JSON.stringify(r), word).not.toContain(word);
    });

    it('Fleet off in either org: nothing on offer, the term not in force; a hull already lent to us still shows', async () => {
        const { loanId } = await lendTo(A.peer, HULL.workhorse);
        for (const org of [ORG, OTHER]) {
            W.setFleet(h.db, org, false);
            cache.clear();
            const r = await read();
            expect(r, org).toMatchObject({ termInForce: false, offered: [] });
            expect(r.lent.map((l) => l.loanId), org).toEqual([loanId]);
            W.setFleet(h.db, org, true);
            cache.clear();
        }
        expect((await read()).offered.map((m) => m.model)).toEqual(['Carrack']);
    });

    it('another org reads nothing of ours; a lender withheld from the reader answers exactly as a stranger, reading nothing of theirs', async () => {
        await lendTo(A.peer, HULL.workhorse);
        await vi.waitFor(() => expect(noticesIn(OTHER)).toHaveLength(1));
        const stranger = await read(THIRD);
        expect(stranger).toEqual({ lenderOrgId: ORG, termInForce: false, offered: [], lent: [] });
        // Our ally, the term in force and a hull lent to it: withheld from the reader, the stranger's answer, byte for byte.
        expect((await read()).lent).toHaveLength(1);
        h.withheld.add(ORG);
        const n = h.db.calls.length;
        const withheld = await read();
        expect(withheld).toEqual(stranger);
        expect(JSON.stringify(withheld)).toBe(JSON.stringify(stranger));
        expect(callsSince(n)).toEqual([]);
        // A stranger withheld from its reader: the same answer again.
        expect(await read(THIRD)).toEqual(stranger);
    });
});

describe('the partner\'s tenant is told, generically (boundary 9)', () => {
    it('a lend tells the ally\'s alliance officers, in its own tenant, in fixed words naming nothing of ours', async () => {
        const { loanId } = await lendTo(A.peer, HULL.workhorse);
        await vi.waitFor(() => expect(noticesIn(OTHER)).toHaveLength(1));
        const [n] = noticesIn(OTHER);
        expect(n).toMatchObject({
            to: { users: [P.officer] }, type: 'alliance_hull_loan', kind: 'fyi', category: 'org_business', push: false,
            title: ALLIANCE_NOTICE_WORDS.alliance_hull_loan.out.title, body: ALLIANCE_NOTICE_WORDS.alliance_hull_loan.out.body,
            sourceId: loanId, metadata: { loanId, kind: 'out' },
        });
        const text = JSON.stringify(n);
        for (const word of [...LENDER_PRIVATE, 'Crimson', ORG, 'Aurora']) expect(text, word).not.toContain(word);
        // Nobody in our tenant is told of a borrower they are not.
        expect(noticesIn(ORG).filter((x) => String(x.type).startsWith('fleet_loan_out'))).toEqual([]);
    });

    it('the clock tells the ally a loan fell due; the owner is owed the return', async () => {
        const { loanId } = await lendTo(A.peer, HULL.workhorse);
        Object.assign(loanOf(loanId), { issued_at: isoIn(-3 * DAY), due_at: isoIn(-HOUR) });
        await lent(1);
        await runFleetClock(Date.now());
        expect(noticesIn(OTHER, 'alliance_hull_loan').map((n) => (n.metadata as { kind: string }).kind)).toEqual(['overdue']);
        expect(noticesIn(ORG, 'fleet_loan_due')).toEqual([expect.objectContaining({ to: { users: [M.peer] } })]);
    });

    it('the hull retired while out (its loan ended first): the ally is told the loan ended, in fixed words naming nothing of ours', async () => {
        const { loanId } = await lendTo(A.peer, HULL.workhorse);
        await lent(1);
        expect(await loans.endLoanBeforeRemoval(ORG, HULL.workhorse, { id: M.peer }, null)).toBe(loanId);
        await vi.waitFor(() => expect(noticesIn(OTHER, 'alliance_hull_loan')).toHaveLength(1));
        const [n] = noticesIn(OTHER, 'alliance_hull_loan');
        const w = ALLIANCE_NOTICE_WORDS.alliance_hull_loan.withdrawn;
        expect(n).toMatchObject({ to: { users: [P.officer] }, title: w.title, body: w.body, sourceId: loanId, metadata: { loanId, kind: 'withdrawn' } });
        const text = JSON.stringify(n);
        for (const word of [...LENDER_PRIVATE, 'Crimson', ORG, 'Aurora']) expect(text, word).not.toContain(word);
        expect(openLoans(h.db).filter((l) => l.id === loanId)).toEqual([]);
    });
});

describe('fleetOrgGone: a partner leaving the platform', () => {
    it('every loan to it stays open; each lending owner told once, fleet staff for an org-owned hull; never the org named', async () => {
        const a = await lendTo(A.peer, HULL.workhorse);
        const b = await lendTo(A.officer, HULL.apollo);
        await lent(2);
        expect(await fleetOrgGone(OTHER)).toEqual({ loans: 2, lenders: 1, ownersTold: 2, lentToPartners: 0 });
        expect(openLoans(h.db).map((l) => l.id).sort()).toEqual([a.loanId, b.loanId].sort());
        const told = noticesIn(ORG, 'fleet_loan_partner_gone');
        expect(told.map((n) => n.to)).toEqual([{ users: [M.peer] }, { permission: 'fleet:manage' }]);
        for (const n of told) expect(JSON.stringify(n)).not.toContain('Kestrel');
        expect(noticesIn(OTHER)).toEqual([]);
    });

    it('a read that fails tells nobody and never throws; not an org id sweeps nothing', async () => {
        await lendTo(A.peer, HULL.workhorse);
        await lent(1);
        h.db.failNext.push({ table: 'fleet_loans', verb: 'select' }, { table: 'fleet_loans', verb: 'select' });
        expect(await fleetOrgGone(OTHER)).toEqual({ loans: 0, lenders: 0, ownersTold: 0, lentToPartners: 0 });
        expect(await fleetOrgGone('not an org')).toEqual({ loans: 0, lenders: 0, ownersTold: 0, lentToPartners: 0 });
        expect(h.notified).toEqual([]);
        expect(openLoans(h.db)).toHaveLength(1);
    });

    it('the LENDER leaving: each open loan to an ally ends with it, the borrowing org told first (officers and the flyer named); never a member\'s loan', async () => {
        const a = await lendTo(A.peer, HULL.workhorse);
        const b = await lendTo(A.officer, HULL.apollo);
        await lent(2);
        await hl.nameFlyer(OTHER, { loanId: a.loanId, memberId: P.flyer }, P.officer, { id: P.officer, permissions: ['alliance:manage'] });
        await vi.waitFor(() => expect(noticesIn(OTHER, 'alliance_hull_flyer')).toHaveLength(1));
        h.notified = [];
        expect(await fleetOrgGone(ORG)).toEqual({ loans: 0, lenders: 0, ownersTold: 0, lentToPartners: 2 });
        const told = noticesIn(OTHER, 'alliance_hull_loan');
        const w = ALLIANCE_NOTICE_WORDS.alliance_hull_loan.ended;
        // The officers' copy opens Alliances, the named flyer's own copy their Hangar.
        const byLoanThenLink = (x: unknown[], y: unknown[]) => `${x[0]}|${x[2]}`.localeCompare(`${y[0]}|${y[2]}`);
        expect(told.map((n) => [n.sourceId, [...(n.to as { users: number[] }).users].sort((x, y) => x - y), n.link]).sort(byLoanThenLink)).toEqual([
            [a.loanId, [P.officer], ALLIANCES_LINK],
            [a.loanId, [P.flyer], FLYER_HANGAR_LINK],
            [b.loanId, [P.officer], ALLIANCES_LINK],
        ].sort(byLoanThenLink));
        for (const n of told) {
            expect(n).toMatchObject({ title: w.title, body: w.body, metadata: { kind: 'ended' } });
            for (const word of [...LENDER_PRIVATE, 'Crimson', ORG, 'Aurora', 'Carrack']) expect(JSON.stringify(n), word).not.toContain(word);
        }
        expect(noticesIn(ORG)).toEqual([]);
    });
});
