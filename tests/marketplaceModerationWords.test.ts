// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { MarketplaceFakeDb, Row } from './fixtures/marketplaceFakeDb';

// =============================================================================
// The desk decides in words, the reporter reads them; under review hides; a reported listing stays
// =============================================================================
// Every terminal state of a report on the org's desk carries the desk's words (1 to 1,000 once trimmed), refused in words
// before anything is read or written; the reporter is told in their own org and reads the words on their reports. Under
// review hides the listing (off the shelf, no new offer, no accept) while its live contracts continue; leave up and fix
// show it again; take down closes it as a moderator's. A listing any report names is never deleted. The real writers run
// on the row-store fake.

const h = vi.hoisted(() => ({ db: null as unknown as MarketplaceFakeDb }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeMarketplaceFakeDb } = await import('./fixtures/marketplaceFakeDb');
    h.db = makeMarketplaceFakeDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/pushTransport.js', () => ({
    deliverPush: vi.fn(async () => ({ byUser: new Map(), unreadUserIds: [] })),
    loadRecipientProfiles: vi.fn(async (ids: number[]) => new Map(ids.map((id) => [id, { userId: id, timezone: null, dateFormat: null }]))),
}));

const W = await import('./fixtures/marketplaceFakeDb');
const K = await import('./fixtures/marketplaceK2World');
const N = await import('./fixtures/marketplaceNoticeWorld');
const R = await import('./fixtures/marketplaceReportWorld');
const mkt = await import('../lib/db/marketplace');
const mod = await import('../lib/db/marketplace/moderation');
const { onShelf } = await import('../lib/db/marketplace/reads/listing');
const { invalidateFeatureCache } = await import('../lib/db/common');
const { invalidateOrgEnforcementCache } = await import('../lib/db/organizations');

const { ORG_A, ORG_B, L_ORG, A_HOLDER_1, A_HOLDER_2, A_MEMBER, B_MEMBER } = W;
const { L_MEMBER_A } = K;
const { A_DESK } = N;
const DESK = { organizationId: ORG_A, userId: A_DESK };
const as = (userId: number, organizationId = ORG_A) => ({ organizationId, userId });
const WORDS = 'Looked at it: the scrap is as listed.';

beforeEach(() => {
    h.db.reset();
    R.seedReportWorld(h.db);
    for (const org of [ORG_A, ORG_B]) { invalidateFeatureCache(org); invalidateOrgEnforcementCache(org); }
});

const listing = (id: string): Row => h.db.tables.marketplace_listings.find((l) => l.id === id)!;
const contract = (cid: string): Row => h.db.tables.marketplace_contracts.find((c) => c.id === cid)!;
const fileOn = async (listingId: string, reporter = A_HOLDER_1) =>
    (await mod.reportListing({ listingId, reasonCategory: 'misleading', details: 'Not as described' }, as(reporter))).reportId;
// v15's browse is retired; on the shelf is the v16 reads' own predicate (reads/listing.ts onShelf) over the row.
const shelfIds = async (org = ORG_A) => h.db.tables.marketplace_listings
    .filter((l) => l.organization_id === org && onShelf({ review_hidden_at: null, moderation_closed_at: null, expires_at: null, ...l } as never, Date.now()))
    .map((l) => l.id as string);

describe('every terminal state needs words, asked before anything is read', () => {
    it.each(['leave_up', 'take_down', 'fix'] as const)('%s: none, blank or only spaces is refused in words; nothing is written', async (decision) => {
        const id = await fileOn(L_MEMBER_A);
        const before = h.db.writes.length;
        for (const words of [undefined, null, '', '    ', 42]) {
            await expect(mod.decideReport({ reportId: id, decision, words }, DESK)).rejects.toMatchObject({
                clientCode: 'DECISION_NEEDS_WORDS', httpStatus: 400, message: 'Enter a decision. The reporter sees it.',
            });
        }
        expect(h.db.writes.length).toBe(before);
        expect(R.report(h.db, id)).toMatchObject({ status: 'open' });
        expect(R.owing(h.db, ORG_A, id)).toEqual([A_DESK]);
    });

    it('past 1,000 characters once trimmed is refused, never cut; 1,000 exactly is kept', async () => {
        const id = await fileOn(L_MEMBER_A);
        await expect(mod.decideReport({ reportId: id, decision: 'leave_up', words: 'x'.repeat(1001) }, DESK)).rejects.toMatchObject({ clientCode: 'DECISION_TOO_LONG' });
        expect(R.report(h.db, id).status).toBe('open');
        await mod.decideReport({ reportId: id, decision: 'leave_up', words: `  ${'x'.repeat(1000)}  ` }, DESK);
        expect(R.report(h.db, id).decision_words).toBe('x'.repeat(1000));
    });

    it('each decision lands its status, its words and its decider', async () => {
        const [a, b, c] = [await fileOn(L_MEMBER_A), await fileOn(L_MEMBER_A, A_HOLDER_2), await fileOn(L_ORG, A_MEMBER)];
        await mod.decideReport({ reportId: a, decision: 'leave_up', words: WORDS }, DESK);
        await mod.decideReport({ reportId: b, decision: 'fix', words: 'Moved it to Ores.', categoryId: R.CATEGORY_LIVE }, DESK);
        await mod.decideReport({ reportId: c, decision: 'take_down', words: 'Taken down: not ours to sell.' }, DESK);
        expect(R.report(h.db, a)).toMatchObject({ status: 'dismissed', decision_words: WORDS, decided_by_user_id: A_DESK });
        expect(R.report(h.db, b)).toMatchObject({ status: 'actioned', decision_words: 'Moved it to Ores.', decided_by_user_id: A_DESK });
        expect(R.report(h.db, c)).toMatchObject({ status: 'actioned', decision_words: 'Taken down: not ours to sell.' });
        for (const id of [a, b, c]) expect(R.report(h.db, id).decided_at).toBeTruthy();
    });

    it('a report already decided answers in words; deciding it again writes nothing', async () => {
        const id = await fileOn(L_MEMBER_A);
        await mod.decideReport({ reportId: id, decision: 'leave_up', words: WORDS }, DESK);
        const before = h.db.writes.length;
        await expect(mod.decideReport({ reportId: id, decision: 'take_down', words: 'Changed my mind.' }, DESK)).rejects.toMatchObject({ clientCode: 'REPORT_DECIDED', httpStatus: 409 });
        await expect(mod.putUnderReview({ reportId: id }, DESK)).rejects.toMatchObject({ clientCode: 'REPORT_DECIDED' });
        expect(h.db.writes.length).toBe(before);
        expect(R.report(h.db, id)).toMatchObject({ status: 'dismissed', decision_words: WORDS });
    });
});

describe('a decision whose listing was not changed: the same one again finishes it', () => {
    /** The first update of the listings fails; every later one goes through. */
    const failOnce = () => {
        const client = h.db.client as unknown as { from: (t: string) => Record<string, unknown> };
        const from = client.from;
        client.from = (t) => {
            const q = from(t);
            if (t !== 'marketplace_listings') return q;
            q.update = () => {
                client.from = from;
                const answered = Promise.resolve({ data: null, error: { code: '57014', message: 'timeout' } });
                const failed: object = new Proxy({}, { get: (_o, k) => (k === 'then' ? answered.then.bind(answered) : () => failed) });
                return failed;
            };
            return q;
        };
    };
    const told = (id: number) => N.toldIn(h.db, 'marketplace_report_decided', ORG_A, `report:${id}`);

    it.each([
        ['leave_up', undefined, { status: 'active', review_hidden_at: null }],
        ['fix', R.CATEGORY_LIVE, { status: 'active', review_hidden_at: null, category_id: R.CATEGORY_LIVE }],
        ['take_down', undefined, { status: 'closed', moderation_closed_at: expect.any(String) }],
    ] as const)('%s: only the same member, in the same words, and the reporter hears once', async (decision, categoryId, stands) => {
        const id = await fileOn(L_MEMBER_A);
        await mod.putUnderReview({ reportId: id }, DESK);
        const decide = (words: string = WORDS, actor = DESK) => mod.decideReport({ reportId: id, decision, words, categoryId }, actor);
        failOnce();
        await expect(decide()).rejects.toThrow();
        expect(listing(L_MEMBER_A)).toMatchObject({ status: 'active', review_hidden_at: expect.any(String) });
        await expect(decide('Other words.')).rejects.toMatchObject({ clientCode: 'REPORT_DECIDED' });
        R.report(h.db, id).decided_by_user_id = A_HOLDER_2;
        await expect(decide()).rejects.toMatchObject({ clientCode: 'REPORT_DECIDED' });
        R.report(h.db, id).decided_by_user_id = A_DESK;
        expect(listing(L_MEMBER_A).review_hidden_at).toBeTruthy();
        expect(await decide()).toMatchObject({ reportId: id, decision });
        expect(listing(L_MEMBER_A)).toMatchObject(stands);
        expect(told(id)).toEqual([A_HOLDER_1]);
        // Nothing of it is left: the next one is a second decision.
        await expect(decide()).rejects.toMatchObject({ clientCode: 'REPORT_DECIDED' });
    });
});

describe('the reporter reads the words', () => {
    it('told in their own org (never the decider), and their reports carry the outcome in the decider\'s words', async () => {
        const id = await fileOn(L_MEMBER_A, A_HOLDER_1);
        expect((await mod.myReports({}, as(A_HOLDER_1))).reports[0]).toMatchObject({ reportId: id, outcome: 'waiting', words: null });
        await mod.decideReport({ reportId: id, decision: 'leave_up', words: WORDS }, DESK);
        expect(N.toldIn(h.db, 'marketplace_report_decided', ORG_A, `report:${id}`)).toEqual([A_HOLDER_1]);
        const mine = (await mod.myReports({}, as(A_HOLDER_1))).reports;
        expect(mine).toHaveLength(1);
        expect(mine[0]).toMatchObject({ reportId: id, outcome: 'left_up', words: WORDS, details: 'Not as described' });
        // Nobody else reads them through my_reports: another member's reports are their own.
        expect((await mod.myReports({}, as(A_HOLDER_2))).reports).toEqual([]);
        expect((await mod.myReports({}, as(A_DESK))).reports).toEqual([]);
    });

    it('a take down reads as acted on; waiting and under review read as such', async () => {
        const [a, b, c] = [await fileOn(L_MEMBER_A), await fileOn(L_ORG), await fileOn(L_MEMBER_A)];
        await mod.decideReport({ reportId: a, decision: 'take_down', words: 'Taken down.' }, DESK);
        await mod.putUnderReview({ reportId: c }, DESK);
        const byId = new Map((await mod.myReports({}, as(A_HOLDER_1))).reports.map((r) => [r.reportId, r]));
        expect(byId.get(a)).toMatchObject({ outcome: 'acted_on', words: 'Taken down.' });
        expect(byId.get(b)).toMatchObject({ outcome: 'waiting', words: null });
        expect(byId.get(c)).toMatchObject({ outcome: 'under_review', words: null });
    });
});

describe('under review hides the listing; its live contracts continue', () => {
    it('hidden: off the shelf, its open offer stops being owed, a new offer is the ONE 404 and an accept is refused in words', async () => {
        const offer = (await mkt.proposeMarketplaceContract({ listingId: L_MEMBER_A, quantity: 1 }, A_HOLDER_2, ORG_A)).id;
        expect(N.toldIn(h.db, 'marketplace_offer', ORG_A, offer)).toEqual([A_MEMBER]);
        const id = await fileOn(L_MEMBER_A);
        expect(await shelfIds()).toContain(L_MEMBER_A);
        expect(listing(L_MEMBER_A).review_hidden_at).toBeNull();

        expect(await mod.putUnderReview({ reportId: id }, DESK)).toEqual({ reportId: id, status: 'reviewing' });
        expect(R.report(h.db, id).status).toBe('reviewing');
        expect(listing(L_MEMBER_A).review_hidden_at).toBeTruthy();
        expect(listing(L_MEMBER_A).status).toBe('active');
        expect(await shelfIds()).not.toContain(L_MEMBER_A);
        expect(N.noticeRows(h.db, { type: 'marketplace_offer', contractId: offer, open: true })).toEqual([]);
        expect(N.noticeRows(h.db, { type: 'marketplace_offer', contractId: offer })[0].resolved_by).toBe('system:hidden');
        await expect(mkt.proposeMarketplaceContract({ listingId: L_MEMBER_A, quantity: 1 }, A_HOLDER_1, ORG_A)).rejects.toMatchObject({ clientCode: 'RECORD_GONE' });
        await expect(mkt.acceptMarketplaceContract(offer, A_MEMBER, ORG_A)).rejects.toMatchObject({ clientCode: 'UNDER_REVIEW', httpStatus: 409 });
        expect(contract(offer).status).toBe('proposed');
        // Not just because it was reported: a second report alone hides nothing more, and the report stays waiting.
        expect(R.owing(h.db, ORG_A, id)).toEqual([A_DESK]);
    });

    it('taken down: an offer left on it is refused as taken down (409), never as under review', async () => {
        const offer = (await mkt.proposeMarketplaceContract({ listingId: L_MEMBER_A, quantity: 1 }, A_HOLDER_2, ORG_A)).id;
        const id = await fileOn(L_MEMBER_A);
        await mod.decideReport({ reportId: id, decision: 'take_down', words: 'Taken down: not what it says.' }, DESK);
        expect(listing(L_MEMBER_A)).toMatchObject({ status: 'closed', moderation_closed_at: expect.any(String) });
        expect(contract(offer).status).toBe('proposed');
        await expect(mkt.acceptMarketplaceContract(offer, A_MEMBER, ORG_A)).rejects.toMatchObject({
            clientCode: 'TAKEN_DOWN', httpStatus: 409, message: 'This listing was removed. No new offers.',
        });
        expect(contract(offer).status).toBe('proposed');
    });

    it('while hidden, its owner closing and reopening it owes its offers to nobody: it stays off the shelf', async () => {
        const offer = (await mkt.proposeMarketplaceContract({ listingId: L_MEMBER_A, quantity: 1 }, A_HOLDER_2, ORG_A)).id;
        await mod.putUnderReview({ reportId: await fileOn(L_MEMBER_A) }, DESK);
        await mkt.updateMarketplaceListing(L_MEMBER_A, { status: 'closed' }, ORG_A, A_MEMBER, false);
        await mkt.updateMarketplaceListing(L_MEMBER_A, { status: 'active' }, ORG_A, A_MEMBER, false);
        expect(listing(L_MEMBER_A).status).toBe('active');
        expect(N.noticeRows(h.db, { type: 'marketplace_offer', contractId: offer, open: true })).toEqual([]);
        expect(await shelfIds()).not.toContain(L_MEMBER_A);
    });

    it('a report alone hides nothing: the listing stays on the shelf until a moderator acts', async () => {
        await fileOn(L_MEMBER_A);
        await fileOn(L_MEMBER_A, A_HOLDER_2);
        expect(listing(L_MEMBER_A).review_hidden_at).toBeNull();
        expect(await shelfIds()).toContain(L_MEMBER_A);
    });

    it('a hidden listing\'s live contract runs on: delivered, received, confirmed', async () => {
        const cid = (await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 2 }, B_MEMBER, ORG_B)).id;
        await mkt.acceptMarketplaceContract(cid, A_HOLDER_1, ORG_A);
        const id = await fileOn(L_ORG, A_MEMBER);
        await mod.putUnderReview({ reportId: id }, DESK);
        expect(listing(L_ORG).review_hidden_at).toBeTruthy();
        const [stage] = K.stagesOf(h.db, cid);
        await mkt.deliverContractStage(cid, stage.id, A_HOLDER_1, ORG_A);
        expect(contract(cid).status).toBe('delivered');
        await mkt.confirmContractReceived(cid, B_MEMBER, ORG_B);
        expect(contract(cid).status).toBe('completed');
    });

    it('a take down keeps the live contract too, and closes the listing as a moderator\'s: its owner never reopens it', async () => {
        const live = (await mkt.proposeMarketplaceContract({ listingId: L_MEMBER_A, quantity: 1 }, A_HOLDER_2, ORG_A)).id;
        await mkt.acceptMarketplaceContract(live, A_MEMBER, ORG_A);
        const offer = (await mkt.proposeMarketplaceContract({ listingId: L_MEMBER_A, quantity: 1 }, A_HOLDER_1, ORG_A)).id;
        const id = await fileOn(L_MEMBER_A, A_HOLDER_2);
        await mod.decideReport({ reportId: id, decision: 'take_down', words: 'Taken down: not what it says.' }, DESK);
        expect(listing(L_MEMBER_A)).toMatchObject({ status: 'closed' });
        expect(listing(L_MEMBER_A).moderation_closed_at).toBeTruthy();
        expect(listing(L_MEMBER_A).review_hidden_at).toBeTruthy();
        expect(N.noticeRows(h.db, { type: 'marketplace_offer', contractId: offer })[0].resolved_by).toBe('system:taken_down');
        expect(contract(live).status).toBe('accepted');
        await mkt.deliverContractStage(live, K.stagesOf(h.db, live)[0].id, A_MEMBER, ORG_A);
        expect(contract(live).status).toBe('delivered');
        await expect(mkt.updateMarketplaceListing(L_MEMBER_A, { status: 'active' }, ORG_A, A_MEMBER, false)).rejects.toThrow();
        expect(listing(L_MEMBER_A).status).toBe('closed');
    });
});

describe('leave up and fix show the listing again', () => {
    it('leave up: shown, and its offers still proposed are owed again', async () => {
        const offer = (await mkt.proposeMarketplaceContract({ listingId: L_MEMBER_A, quantity: 1 }, A_HOLDER_2, ORG_A)).id;
        const id = await fileOn(L_MEMBER_A);
        await mod.putUnderReview({ reportId: id }, DESK);
        await mod.decideReport({ reportId: id, decision: 'leave_up', words: WORDS }, DESK);
        expect(listing(L_MEMBER_A).review_hidden_at).toBeNull();
        expect(await shelfIds()).toContain(L_MEMBER_A);
        expect(N.noticeRows(h.db, { type: 'marketplace_offer', contractId: offer, open: true }).map((n) => n.user_id)).toEqual([A_MEMBER]);
        await mkt.acceptMarketplaceContract(offer, A_MEMBER, ORG_A);
        expect(contract(offer).status).toBe('accepted');
    });

    it('a leave up while another report still holds it under review keeps it hidden', async () => {
        const first = await fileOn(L_MEMBER_A);
        const second = await fileOn(L_MEMBER_A, A_HOLDER_2);
        await mod.putUnderReview({ reportId: first }, DESK);
        await mod.putUnderReview({ reportId: second }, DESK);
        await mod.decideReport({ reportId: first, decision: 'leave_up', words: WORDS }, DESK);
        expect(listing(L_MEMBER_A).review_hidden_at).toBeTruthy();
        await mod.decideReport({ reportId: second, decision: 'leave_up', words: WORDS }, DESK);
        expect(listing(L_MEMBER_A).review_hidden_at).toBeNull();
    });

    it('a second report put under review between the leave up\'s count and its show: hidden again, its offers not owed', async () => {
        const offer = (await mkt.proposeMarketplaceContract({ listingId: L_MEMBER_A, quantity: 1 }, A_HOLDER_2, ORG_A)).id;
        const first = await fileOn(L_MEMBER_A);
        const second = await fileOn(L_MEMBER_A, A_HOLDER_2);
        await mod.putUnderReview({ reportId: first }, DESK);
        // The second report's put_under_review lands inside the leave up's window: its status flips, its hide finds the
        // listing already hidden and writes nothing.
        h.db.beforeUpdate = { table: 'marketplace_listings', run: () => { Object.assign(R.report(h.db, second), { status: 'reviewing' }); } };
        await mod.decideReport({ reportId: first, decision: 'leave_up', words: WORDS }, DESK);
        expect(listing(L_MEMBER_A).review_hidden_at).toBeTruthy();
        expect(N.noticeRows(h.db, { type: 'marketplace_offer', contractId: offer, open: true })).toEqual([]);
        await mod.decideReport({ reportId: second, decision: 'leave_up', words: WORDS }, DESK);
        expect(listing(L_MEMBER_A).review_hidden_at).toBeNull();
    });

    it('fix: the category corrected and the listing shown; an unknown or retired category is the ONE 404 and decides nothing', async () => {
        const id = await fileOn(L_MEMBER_A);
        await mod.putUnderReview({ reportId: id }, DESK);
        for (const categoryId of [R.CATEGORY_RETIRED, 999, -1]) {
            await expect(mod.decideReport({ reportId: id, decision: 'fix', words: 'Moved it.', categoryId }, DESK)).rejects.toMatchObject({ clientCode: 'RECORD_GONE' });
        }
        expect(R.report(h.db, id).status).toBe('reviewing');
        await mod.decideReport({ reportId: id, decision: 'fix', words: 'Moved it to Ores.', categoryId: R.CATEGORY_LIVE }, DESK);
        expect(listing(L_MEMBER_A)).toMatchObject({ category_id: R.CATEGORY_LIVE, review_hidden_at: null, status: 'active' });
    });
});

describe('A departed desk member, and a taken-down listing never shown again', () => {
    it('a desk member who has left reads and decides nothing: the ONE 404, and the report waits', async () => {
        const id = await fileOn(L_MEMBER_A);
        const me = h.db.tables.users.find((u) => u.id === A_DESK && u.organization_id === ORG_A)!;
        me.deleted_at = '2026-10-20T00:00:00Z';
        await expect(mod.reportDesk({}, DESK)).rejects.toMatchObject({ clientCode: 'RECORD_GONE' });
        await expect(mod.decideReport({ reportId: id, decision: 'leave_up', words: WORDS }, DESK)).rejects.toMatchObject({ clientCode: 'RECORD_GONE' });
        await expect(mod.putUnderReview({ reportId: id }, DESK)).rejects.toMatchObject({ clientCode: 'RECORD_GONE' });
        expect(R.report(h.db, id).status).toBe('open');
        me.deleted_at = null;
        await expect(mod.reportDesk({}, DESK)).resolves.toBeTruthy();
    });

    it('a leave up on another report never shows a listing a take-down closed', async () => {
        const first = await fileOn(L_MEMBER_A);
        const second = await fileOn(L_MEMBER_A, A_HOLDER_2);
        await mod.decideReport({ reportId: first, decision: 'take_down', words: 'Taken down: not what it says.' }, DESK);
        await mod.decideReport({ reportId: second, decision: 'leave_up', words: WORDS }, DESK);
        expect(listing(L_MEMBER_A)).toMatchObject({ status: 'closed', review_hidden_at: expect.any(String), moderation_closed_at: expect.any(String) });
    });
});

describe('put_under_review racing a decision: never hidden with no report waiting', () => {
    /** Another desk member's write landing inside put_under_review's window, just before its hide. */
    const landsUnder = (id: number, patch: Row) => () => { Object.assign(R.report(h.db, id), patch); };
    const LEFT_UP: Row = { status: 'dismissed', decision_words: WORDS, decided_by_user_id: A_HOLDER_2, decided_at: '2026-10-25T10:00:00Z' };

    it('a leave up claimed between the report\'s write and the hide: shown again, its offers owed again, REPORT_DECIDED', async () => {
        const offer = (await mkt.proposeMarketplaceContract({ listingId: L_MEMBER_A, quantity: 1 }, A_HOLDER_2, ORG_A)).id;
        const id = await fileOn(L_MEMBER_A);
        // The leave up's own show ran first and found nothing hidden.
        h.db.beforeUpdate = { table: 'marketplace_listings', run: landsUnder(id, LEFT_UP) };
        await expect(mod.putUnderReview({ reportId: id }, DESK)).rejects.toMatchObject({ clientCode: 'REPORT_DECIDED' });
        expect(R.report(h.db, id).status).toBe('dismissed');
        expect(listing(L_MEMBER_A).review_hidden_at).toBeNull();
        expect(await shelfIds()).toContain(L_MEMBER_A);
        expect(N.noticeRows(h.db, { type: 'marketplace_offer', contractId: offer, open: true }).map((n) => n.user_id)).toEqual([A_MEMBER]);
    });

    it('put_under_review sent again on a report under review while a leave up claims and shows it: shown again, REPORT_DECIDED', async () => {
        const id = await fileOn(L_MEMBER_A);
        await mod.putUnderReview({ reportId: id }, DESK);
        h.db.beforeUpdate = { table: 'marketplace_listings', run: () => { landsUnder(id, LEFT_UP)(); listing(L_MEMBER_A).review_hidden_at = null; } };
        await expect(mod.putUnderReview({ reportId: id }, DESK)).rejects.toMatchObject({ clientCode: 'REPORT_DECIDED' });
        expect(listing(L_MEMBER_A).review_hidden_at).toBeNull();
        expect(await shelfIds()).toContain(L_MEMBER_A);
    });

    it('sent to the platform inside the window: it stays hidden for the platform to decide', async () => {
        const id = await fileOn(L_MEMBER_A);
        h.db.beforeUpdate = {
            table: 'marketplace_listings',
            run: landsUnder(id, { queue: 'platform', escalated_at: '2026-10-25T10:00:00Z', escalated_by_user_id: A_HOLDER_2, decision_words: WORDS }),
        };
        await expect(mod.putUnderReview({ reportId: id }, DESK)).resolves.toMatchObject({ status: 'reviewing' });
        expect(listing(L_MEMBER_A).review_hidden_at).toBeTruthy();
        expect(await shelfIds()).not.toContain(L_MEMBER_A);
    });
});

describe('a reported listing cannot be deleted, only closed', () => {
    it('its owner and a moderator are both refused in words while a report names it; the report stays owed', async () => {
        const id = await fileOn(L_MEMBER_A);
        for (const [userId, canModerate] of [[A_MEMBER, false], [A_DESK, true]] as const) {
            await expect(mkt.deleteMarketplaceListing(L_MEMBER_A, ORG_A, userId, canModerate)).rejects.toMatchObject({ clientCode: 'LISTING_IN_USE', httpStatus: 409 });
        }
        expect(listing(L_MEMBER_A)).toBeTruthy();
        expect(R.owing(h.db, ORG_A, id)).toEqual([A_DESK]);
        // Decided, it still names the listing: closed, never deleted.
        await mod.decideReport({ reportId: id, decision: 'leave_up', words: WORDS }, DESK);
        await expect(mkt.deleteMarketplaceListing(L_MEMBER_A, ORG_A, A_MEMBER, false)).rejects.toMatchObject({ clientCode: 'LISTING_IN_USE' });
        await mkt.updateMarketplaceListing(L_MEMBER_A, { status: 'closed' }, ORG_A, A_MEMBER, false);
        expect(listing(L_MEMBER_A).status).toBe('closed');
    });
});

describe('a report on the decider\'s own listing (lib/ownRecord.ts)', () => {
    const own = async () => {
        listing(L_MEMBER_A).seller_id = A_DESK;
        return fileOn(L_MEMBER_A);
    };
    it.each(['leave_up', 'fix'] as const)('%s is someone else\'s: 403 in words, nothing written; the take down is theirs', async (decision) => {
        const id = await own();
        await mod.putUnderReview({ reportId: id }, DESK);
        const before = h.db.writes.length;
        await expect(mod.decideReport({ reportId: id, decision, words: WORDS }, DESK)).rejects.toMatchObject({ clientCode: 'REPORT_OWN_LISTING', httpStatus: 403 });
        expect(h.db.writes.length).toBe(before);
        expect(R.report(h.db, id).status).toBe('reviewing');
        await mod.decideReport({ reportId: id, decision: 'take_down', words: WORDS }, DESK);
        expect(listing(L_MEMBER_A)).toMatchObject({ status: 'closed' });
    });


    it('a moderator does not reopen their own listing after a moderator closed it; an admin does, and a moderator does another\'s', async () => {
        listing(L_MEMBER_A).seller_id = A_DESK;
        const closed = () => Object.assign(listing(L_MEMBER_A), { status: 'closed', moderation_closed_at: '2026-12-01T00:00:00.000Z' });
        closed();
        await expect(mkt.updateMarketplaceListing(L_MEMBER_A, { status: 'active' }, ORG_A, A_DESK, true)).rejects.toThrow('This listing was closed by a moderator and cannot be reopened.');
        expect(listing(L_MEMBER_A).status).toBe('closed');
        await mkt.updateMarketplaceListing(L_MEMBER_A, { status: 'active' }, ORG_A, A_DESK, true, { ownRecord: true });
        expect(listing(L_MEMBER_A).status).toBe('active');
        listing(L_MEMBER_A).seller_id = A_MEMBER;
        closed();
        await mkt.updateMarketplaceListing(L_MEMBER_A, { status: 'active' }, ORG_A, A_DESK, true);
        expect(listing(L_MEMBER_A).status).toBe('active');
    });
});
