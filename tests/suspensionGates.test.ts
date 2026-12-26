// The Justice contract's item 9: a live suspension (started, not ended, not lifted) refuses the six wires it names, with
// its END DATE ONLY (never the reason, the case or the judgment): kit qm:request_issuance (the member it is for),
// qm:fulfil_issuance (the issuance's member).
//                        qm:issue_direct, qm:issue_bulk (the member issued to); marketplace_listing
//                        marketplace:create_listing (the seller), a REOPENING marketplace:update_listing (the listing's
//                        seller; any other edit is not gated); marketplace:create_org_listing and a REOPENING
//                        marketplace:update_org_listing (the ACTING member; an org listing has no seller), and a
//                        moderator's update_listing reopening an org listing (the acting member too). ONE bound for
//                        both sources, 1 to 90 days. Behavioural: the real handlers and gates against the row store,
//                        the writers behind each wire spied. Mutation-proved: each wire's gate removed, its own case
//                        goes red.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/sanctionsWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));
vi.mock('../lib/db/users', async (o) => (await import('./fixtures/sanctionsWorld')).mockUsers(await o()));
vi.mock('../lib/db/government/structure', async (o) => (await import('./fixtures/sanctionsWorld')).mockStructure(await o()));
vi.mock('../lib/push', async (o) => ({ ...(await o<Record<string, unknown>>()), sendPushToPermission: async () => undefined, sendPushToUsers: async () => undefined }));
const writes = vi.hoisted(() => [] as string[]);
/** The peer reopen cell runs the real member listing writer, so its answer is the writer's own 404. */
const realListingWriter = vi.hoisted(() => ({ on: false }));
vi.mock('../lib/db', async (o) => {
    const actual = await o<Record<string, unknown>>();
    const writer = (name: string, result: unknown) => async () => { writes.push(name); return result; };
    return {
        ...actual,
        requestIssuance: writer('requestIssuance', { id: 77 }),
        fulfilIssuance: writer('fulfilIssuance', false),
        issueDirect: writer('issueDirect', 78),
        issueDirectBulk: writer('issueDirectBulk', [79]),
        createNotification: async () => null,
        createMarketplaceListing: writer('createMarketplaceListing', { id: 'lst-9' }),
        updateMarketplaceListing: async (...a: unknown[]) => (realListingWriter.on
            ? (actual.updateMarketplaceListing as (...x: unknown[]) => Promise<unknown>)(...a)
            : writer('updateMarketplaceListing', undefined)()),
    };
});
vi.mock('../lib/db/marketplace/orgListings', () => ({
    createOrgListing: async () => { writes.push('createOrgListing'); return { id: 'lst-9' }; },
    updateOrgListing: async () => { writes.push('updateOrgListing'); },
}));

const { W, ORG, U, CASE, ISSUANCE, LISTING, resetSanctionsWorld, manager, upheld } = await import('./fixtures/sanctionsWorld');
const { refusal } = await import('./fixtures/peopleOpsCaseWorld');
const { quartermasterActions: qm } = await import('../api/actions/quartermaster');
const { marketplaceActions: mk } = await import('../api/actions/marketplace');
const { suspendPrivilege, liftSuspensionBySource, SANCTION_WORDS, assertListingReopenNotSuspended } = await import('../lib/db/sanctions');
const { recordFinding, CASE_WORDS } = await import('../lib/db/hrCases');
const { SUSPENSION_GATED_ACTIONS, suspendedUntilWords, suspensionEndFor, suspensionSpanProblem } = await import('../lib/sanctions');

const DAY = 86_400_000;
const SRC = { kind: 'hr_case' as const, id: CASE.routine };
const officer = { permissions: ['qm:manage', 'marketplace:moderate'] };
const member = { permissions: [] as string[] };
type Run = (target: number) => Promise<unknown>;

/** Each wire, the privilege it reads, the writer it guards, and how to call it for a target member. */
const WIRES: Array<{ action: string; privilege: 'kit' | 'marketplace_listing'; writer: string; run: Run }> = [
    {
        action: 'qm:request_issuance', privilege: 'kit', writer: 'requestIssuance',
        run: (t) => (qm as Record<string, (p: unknown) => Promise<unknown>>)['qm:request_issuance']({ organizationId: ORG, userId: U.owner, user: officer, issuedToUserId: t, inventoryId: 1, quantity: 1 }),
    },
    {
        action: 'qm:fulfil_issuance', privilege: 'kit', writer: 'fulfilIssuance',
        run: (t) => (qm as Record<string, (p: unknown) => Promise<unknown>>)['qm:fulfil_issuance']({ organizationId: ORG, userId: U.owner, issuanceId: t === U.subject ? ISSUANCE.subjects : ISSUANCE.others }),
    },
    {
        action: 'qm:issue_direct', privilege: 'kit', writer: 'issueDirect',
        run: (t) => (qm as Record<string, (p: unknown) => Promise<unknown>>)['qm:issue_direct']({ organizationId: ORG, userId: U.owner, issuedToUserId: t, inventoryId: 1, quantity: 1 }),
    },
    {
        action: 'qm:issue_bulk', privilege: 'kit', writer: 'issueDirectBulk',
        run: (t) => (qm as Record<string, (p: unknown) => Promise<unknown>>)['qm:issue_bulk']({ organizationId: ORG, userId: U.owner, issuedToUserId: t, lines: [{ inventoryId: 1, quantity: 1 }] }),
    },
    {
        action: 'marketplace:create_listing', privilege: 'marketplace_listing', writer: 'createMarketplaceListing',
        run: (t) => (mk as Record<string, (p: unknown) => Promise<unknown>>)['marketplace:create_listing']({ organizationId: ORG, userId: t, user: member, kind: 'item', listingType: 'sell', title: 'Spare hull plating' }),
    },
    {
        action: 'marketplace:update_listing', privilege: 'marketplace_listing', writer: 'updateMarketplaceListing',
        run: (t) => (mk as Record<string, (p: unknown) => Promise<unknown>>)['marketplace:update_listing']({ organizationId: ORG, userId: t, user: member, listingId: t === U.subject ? LISTING.subjects : LISTING.others, status: 'active' }),
    },
    {
        action: 'marketplace:create_org_listing', privilege: 'marketplace_listing', writer: 'createOrgListing',
        run: (t) => (mk as Record<string, (p: unknown) => Promise<unknown>>)['marketplace:create_org_listing']({ organizationId: ORG, userId: t, user: member, kind: 'item', listingType: 'sell', title: 'Org hull plating' }),
    },
    {
        // ONE org listing for both members: the gate reads who acts, never the listing.
        action: 'marketplace:update_org_listing', privilege: 'marketplace_listing', writer: 'updateOrgListing',
        run: (t) => (mk as Record<string, (p: unknown) => Promise<unknown>>)['marketplace:update_org_listing']({ organizationId: ORG, userId: t, user: member, listingId: LISTING.org, status: 'active' }),
    },
];

const suspend = (privilege: 'kit' | 'marketplace_listing', days = 7) =>
    suspendPrivilege(ORG, { memberId: U.subject, privilege, endsAt: new Date(Date.now() + days * DAY).toISOString(), source: SRC });
const endOf = () => String(W.db.tables.member_suspensions[0].ends_at);

beforeEach(() => { resetSanctionsWorld(); writes.length = 0; });

describe('each wire refuses a suspended member, with the end date only', () => {
    it('the wires are exactly the ones lib/sanctions.ts names', () => {
        expect(WIRES.map((w) => w.action).sort()).toEqual([...SUSPENSION_GATED_ACTIONS.kit, ...SUSPENSION_GATED_ACTIONS.marketplace_listing].sort());
    });

    for (const wire of WIRES) {
        it(`${wire.action} is refused while the member's ${wire.privilege} is suspended`, async () => {
            await suspend(wire.privilege);
            const r = await refusal(wire.run(U.subject));
            expect(r).toMatchObject({ httpStatus: 403, clientCode: 'SUSPENDED', message: suspendedUntilWords(endOf()) });
            expect(r.message).toMatch(/^Suspended until \d{1,2} [A-Z][a-z]+ \d{4}\.$/);
            expect(writes).not.toContain(wire.writer);
            // Another member, the other privilege, and the same member once it is lifted all pass.
            await wire.run(U.other);
            expect(writes).toContain(wire.writer);
        });
    }
});

describe('a kit gate reads the id the way its writer does', () => {
    // PostgREST sends 5 and "5" as the same id=eq.5, so the writer behind each wire reaches the same member or issuance
    // either way: the gate must too, and a value that is not an id is refused before any writer runs.
    const call = (action: string, p: unknown) => (qm as Record<string, (p: unknown) => Promise<unknown>>)[action](p);
    const KIT: Array<{ action: string; idOf: () => number; payload: (id: unknown) => Record<string, unknown> }> = [
        { action: 'qm:request_issuance', idOf: () => U.subject, payload: (id) => ({ organizationId: ORG, userId: U.owner, user: officer, issuedToUserId: id, inventoryId: 1, quantity: 1 }) },
        { action: 'qm:fulfil_issuance', idOf: () => ISSUANCE.subjects, payload: (id) => ({ organizationId: ORG, userId: U.owner, issuanceId: id }) },
        { action: 'qm:issue_direct', idOf: () => U.subject, payload: (id) => ({ organizationId: ORG, userId: U.owner, issuedToUserId: id, inventoryId: 1, quantity: 1 }) },
        { action: 'qm:issue_bulk', idOf: () => U.subject, payload: (id) => ({ organizationId: ORG, userId: U.owner, issuedToUserId: id, lines: [{ inventoryId: 1, quantity: 1 }] }) },
    ];

    it('covers every kit wire', () => {
        expect(KIT.map((k) => k.action).sort()).toEqual([...SUSPENSION_GATED_ACTIONS.kit].sort());
    });

    for (const wire of KIT) {
        it(`${wire.action} refuses the suspended member's id sent as a string, and refuses a value that is not an id`, async () => {
            await suspend('kit');
            for (const id of [String(wire.idOf()), ` ${wire.idOf()} `]) {
                expect(await refusal(call(wire.action, wire.payload(id)))).toMatchObject({ httpStatus: 403, clientCode: 'SUSPENDED' });
            }
            for (const bad of [[wire.idOf()], { id: wire.idOf() }, 'x', '', 0, -1, 1.5]) {
                expect(await refusal(call(wire.action, wire.payload(bad)))).toMatchObject({ httpStatus: 400, clientCode: 'SUSPENSION_GATE_INVALID' });
            }
            expect(writes).toEqual([]);
        });
    }
});

describe('what a gate does not refuse', () => {
    it('a suspension of the other privilege, a lifted one, an ended one, or one not yet started', async () => {
        await suspend('marketplace_listing');
        await WIRES[2].run(U.subject);
        expect(writes).toEqual(['issueDirect']);

        await suspend('kit');
        await liftSuspensionBySource(ORG, SRC, U.owner, 'Lifted early on review.');
        await WIRES[2].run(U.subject);
        expect(writes).toEqual(['issueDirect', 'issueDirect']);

        W.db.tables.member_suspensions.push({ id: 's-ended', organization_id: ORG, user_id: U.subject, privilege: 'kit', starts_at: new Date(Date.now() - 9 * DAY).toISOString(), ends_at: new Date(Date.now() - DAY).toISOString(), lifted_at: null });
        W.db.tables.member_suspensions.push({ id: 's-later', organization_id: ORG, user_id: U.subject, privilege: 'kit', starts_at: new Date(Date.now() + DAY).toISOString(), ends_at: new Date(Date.now() + 5 * DAY).toISOString(), lifted_at: null });
        await WIRES[2].run(U.subject);
        expect(writes).toHaveLength(3);
    });

    it('a listing edit that does not reopen it is not gated', async () => {
        await suspend('marketplace_listing');
        await (mk as Record<string, (p: unknown) => Promise<unknown>>)['marketplace:update_listing']({ organizationId: ORG, userId: U.subject, user: member, listingId: LISTING.subjects, priceUec: 900 });
        expect(writes).toEqual(['updateMarketplaceListing']);
        await (mk as Record<string, (p: unknown) => Promise<unknown>>)['marketplace:update_org_listing']({ organizationId: ORG, userId: U.subject, user: member, listingId: LISTING.org, priceUec: 900 });
        await (mk as Record<string, (p: unknown) => Promise<unknown>>)['marketplace:update_org_listing']({ organizationId: ORG, userId: U.subject, user: member, listingId: LISTING.org, status: 'closed' });
        expect(writes).toEqual(['updateMarketplaceListing', 'updateOrgListing', 'updateOrgListing']);
    });

    it("a moderator's update_listing reopening an org listing reads the acting member (the listing has no seller)", async () => {
        await suspend('marketplace_listing');
        const reopen = (t: number) => (mk as Record<string, (p: unknown) => Promise<unknown>>)['marketplace:update_listing']({ organizationId: ORG, userId: t, user: officer, listingId: LISTING.org, status: 'active' });
        expect(await refusal(reopen(U.subject))).toMatchObject({ httpStatus: 403, clientCode: 'SUSPENDED', message: suspendedUntilWords(endOf()) });
        expect(writes).toEqual([]);
        await reopen(U.other);
        expect(writes).toEqual(['updateMarketplaceListing']);
    });

    // The gate read a peer's listing's seller and answered SUSPENDED with its end date before the writer's owner
    // scope could answer the ONE 404, so any member could learn another's sanction from the shelf.
    it("a peer's reopen hears the writer's ONE 404, as a missing listing does; the seller and a moderator still hear the suspension", async () => {
        await suspend('marketplace_listing');
        const reopen = (t: number, listingId: string) =>
            (mk as Record<string, (p: unknown) => Promise<unknown>>)['marketplace:update_listing']({ organizationId: ORG, userId: t, user: member, listingId, status: 'active' });
        const statusOf = (id: string) => W.db.tables.marketplace_listings.find((l) => l.id === id)?.status;
        const shown = (r: { message: string; httpStatus?: number; clientCode?: string }) => ({ message: r.message, httpStatus: r.httpStatus, clientCode: r.clientCode });
        // 036's by_org is false on a member listing (the writer reads `by_org = false`); the fixture leaves it unset.
        for (const l of W.db.tables.marketplace_listings) if (l.by_org !== true) l.by_org = false;
        realListingWriter.on = true;
        try {
            const peer = shown(await refusal(reopen(U.other, LISTING.subjects)));
            expect(peer).toMatchObject({ httpStatus: 404, clientCode: 'RECORD_GONE' });
            expect(shown(await refusal(reopen(U.other, 'ab000000-0000-4000-8000-0000000000ff')))).toEqual(peer);
            expect(statusOf(LISTING.subjects)).toBe('closed');
            expect(await refusal(reopen(U.subject, LISTING.subjects))).toMatchObject({ httpStatus: 403, clientCode: 'SUSPENDED', message: suspendedUntilWords(endOf()) });
            // A moderator (the writer's canModerate: marketplace:admin, never a Client) is judged on the seller, as the seller is.
            expect(await refusal(assertListingReopenNotSuspended(ORG, LISTING.subjects, U.other, true))).toMatchObject({ httpStatus: 403, clientCode: 'SUSPENDED', message: suspendedUntilWords(endOf()) });
            await assertListingReopenNotSuspended(ORG, LISTING.subjects, U.other, false);
            await assertListingReopenNotSuspended(ORG, LISTING.subjects, String(U.subject), false).then(() => { throw new Error('the seller sent as a string passed'); }, (e: { clientCode?: string }) => expect(e.clientCode).toBe('SUSPENDED'));
            expect(statusOf(LISTING.subjects)).toBe('closed');
            await reopen(U.other, LISTING.others);
            expect(statusOf(LISTING.others)).toBe('active');
        } finally {
            realListingWriter.on = false;
        }
    });
});

describe('ONE bound for both sources: 1 to 90 days', () => {
    it('suspendPrivilege takes 1 and 90 days and a hull loan, and refuses shorter, longer and any other privilege, in words', async () => {
        await suspend('kit', 1.0001);
        await suspend('kit', 89.999);
        for (const days of [0.5, 90.01]) {
            expect(await refusal(suspend('kit', days))).toMatchObject({ httpStatus: 400, message: SANCTION_WORDS.span });
        }
        await suspendPrivilege(ORG, { memberId: U.subject, privilege: 'hull_loan', endsAt: new Date(Date.now() + 7 * DAY).toISOString(), source: SRC });
        expect(await refusal(suspendPrivilege(ORG, { memberId: U.subject, privilege: 'fleet' as unknown as 'hull_loan', endsAt: new Date(Date.now() + 7 * DAY).toISOString(), source: SRC })))
            .toMatchObject({ httpStatus: 400, message: SANCTION_WORDS.privilege });
        expect(W.db.tables.member_suspensions.map((s) => s.privilege)).toEqual(['kit', 'kit', 'hull_loan']);
    });

    it('a hull loan suspension refuses none of the wires: its gated actions are []', async () => {
        await suspendPrivilege(ORG, { memberId: U.subject, privilege: 'hull_loan', endsAt: new Date(Date.now() + 7 * DAY).toISOString(), source: SRC });
        for (const wire of WIRES) await wire.run(U.subject);
        expect(writes).toEqual(WIRES.map((w) => w.writer));
    });

    it("a finding's length in days lands inside the bound even when the database starts it a little later", () => {
        const now = Date.now();
        for (const days of [1, 90]) {
            const end = suspensionEndFor(days, now) as string;
            expect(suspensionSpanProblem(new Date(now + 30_000), end)).toBeNull();
            expect(suspensionSpanProblem(new Date(now), end)).toBeNull();
        }
        for (const days of [0, 91, 1.5, '7']) expect(suspensionEndFor(days, now)).toBeNull();
    });

    it('a finding asking for 91 days is refused before anything is written', async () => {
        expect(await refusal(recordFinding(ORG, CASE.routine, manager(), upheld([{ kind: 'suspension', params: { privilege: 'kit', days: 91 } }]))))
            .toMatchObject({ httpStatus: 400, message: CASE_WORDS.days });
        expect(W.db.tables.member_suspensions).toHaveLength(0);
        await recordFinding(ORG, CASE.routine, manager(), upheld([{ kind: 'suspension', params: { privilege: 'kit', days: 90 } }]));
        expect(W.db.tables.member_suspensions).toHaveLength(1);
        expect(W.notices.filter((n) => n.type === 'member_suspension')).toEqual([expect.objectContaining({ to: { users: [U.subject] }, push: false, category: 'about_me' })]);
    });
});
