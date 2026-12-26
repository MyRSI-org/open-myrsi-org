import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeGovReadsDb } from './fixtures/govReadsDb';
import { govWorld, ORG, VIEWER, AUTHOR, ago } from './fixtures/govReadsWorld';

// =============================================================================
// The repeal and amend chain on the reads (gov_bill, gov_statutes), and the repeal reason
// =============================================================================
// Every gov:view holder reads why an act was repealed, the act that repealed it (never someone else's Draft), and the
// bills that amend or repeal it. A legacy repeal carries null ("No reason was recorded").

const h = vi.hoisted(() => ({ db: null as unknown as import('./fixtures/govReadsDb').GovReadsDb }));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
        ...actual,
        supabase: { from: (t: string) => h.db.client.from(t), rpc: (fn: string, a: Record<string, unknown>) => h.db.client.rpc(fn, a) },
        getSystemRoles: async () => ({ client: { id: 3, name: 'Client' } }),
        broadcastToOrg: vi.fn(async () => undefined),
    };
});
vi.mock('../lib/db/permissionHolders', () => ({ usersHoldingPermission: async () => ({ count: 4, saturated: false }) }));
vi.mock('../lib/db/notifications', () => ({ notify: vi.fn(), resolveNotifications: vi.fn(async () => 0) }));

const records = await import('../lib/db/government/reads/records');
const lists = await import('../lib/db/government/reads/lists');
const orders = await import('../lib/db/government/reads/orders');

const viewer = (id: number) => ({ id, permissions: ['gov:view', 'gov:participate'] });
const REPEALED = 5; // Old Tax Act, repealed by act 1 (Fuel Act)
const ACT = 1;      // Fuel Act: Hangar Bill (2) names it as its parent

const legislation = () => h.db.tables.government_legislation as Array<Record<string, unknown>>;
const draftNaming = (id: number, author: number) => ({
    ...legislation().find((b) => b.id === 4), id, title: `Draft naming the act ${id}`, author_id: author, parent_legislation_id: ACT, parent_action: 'repeals',
});
const noColumn = () => {
    h.db.fail = (call) => (call.table === 'government_legislation' && call.verb === 'select' && (call.columns ?? '').includes('repeal_reason')
        ? { code: '42703', message: 'column government_legislation.repeal_reason does not exist' } : null);
};

beforeEach(() => {
    h.db = makeGovReadsDb(govWorld());
});

describe('gov_bill: the repeal, the chain, the reason', () => {
    it('a repealed act names its repealing act and its reason, for every gov:view holder', async () => {
        legislation().find((b) => b.id === REPEALED)!.repeal_reason = 'The tax ended with the season.';
        const r = await records.readBillRecord(ORG, viewer(VIEWER), REPEALED);
        expect(r?.bill).toMatchObject({ status: 'Repealed', repealedBy: { id: ACT, title: 'Fuel Act' }, repealReason: 'The tax ended with the season.' });
        expect(r?.bill.repealedAt).toBe(legislation().find((b) => b.id === REPEALED)!.repealed_at);
    });

    it('a legacy repeal reads null (none was recorded), never a guess', async () => {
        const r = await records.readBillRecord(ORG, viewer(VIEWER), REPEALED);
        expect(r?.bill.repealReason).toBeNull();
    });

    it('an act lists the bills that amend or repeal it, oldest first, and another member\'s Draft is left out', async () => {
        legislation().push(draftNaming(30, AUTHOR));
        const seen = await records.readBillRecord(ORG, viewer(VIEWER), ACT);
        expect(seen?.children?.state).toBe('ok');
        const kids = seen?.children?.state === 'ok' ? seen.children.data : [];
        expect(kids.map((k) => k.id)).toEqual([2]);
        expect(kids[0]).toMatchObject({ title: 'Hangar Bill', status: 'Voting', action: 'amends', repealedAt: null, repealReason: null });
        // The author sees their own Draft in the chain.
        const own = await records.readBillRecord(ORG, viewer(AUTHOR), ACT);
        expect(own?.children?.state === 'ok' && own.children.data.map((k) => k.id)).toEqual([2, 30]);
    });

    it('a bill names its parent with the parent\'s own repeal and reason', async () => {
        const parent = legislation().find((b) => b.id === ACT)!;
        Object.assign(parent, { status: 'Repealed', repealed_at: ago(1), repeal_reason: 'Done.' });
        const r = await records.readBillRecord(ORG, viewer(VIEWER), 2);
        expect(r?.parent).toMatchObject({ id: ACT, status: 'Repealed', repealReason: 'Done.' });
        expect(typeof r?.parent?.repealedAt).toBe('string');
    });

    it('each link in the chain says whether a bill repealed it (023 keeps no reason there), never the repealer\'s id', async () => {
        // The parent: a direct repeal that named nobody, then one by a bill.
        const parent = legislation().find((b) => b.id === ACT)!;
        Object.assign(parent, { status: 'Repealed', repealed_at: ago(1), repeal_reason: null, repealed_by_legislation_id: null });
        expect((await records.readBillRecord(ORG, viewer(VIEWER), 2))?.parent).toMatchObject({ id: ACT, repealedByBill: false, repealReason: null });
        parent.repealed_by_legislation_id = REPEALED;
        const r = await records.readBillRecord(ORG, viewer(VIEWER), 2);
        expect(r?.parent).toMatchObject({ id: ACT, repealedByBill: true, repealReason: null });
        expect(r?.parent).not.toHaveProperty('repealedByBillId');
        // A child of the act (Hangar Bill), repealed by a later bill; and the same child repealed directly.
        Object.assign(parent, { status: 'Passed', repealed_at: null, repealed_by_legislation_id: null });
        const child = legislation().find((b) => b.id === 2)!;
        Object.assign(child, { status: 'Repealed', repealed_at: ago(1), repeal_reason: null, repealed_by_legislation_id: REPEALED });
        const byBill = await records.readBillRecord(ORG, viewer(VIEWER), ACT);
        const kid = byBill?.children?.state === 'ok' ? byBill.children.data[0] : null;
        expect(kid).toMatchObject({ id: 2, status: 'Repealed', repealedByBill: true, repealReason: null });
        expect(kid).not.toHaveProperty('repealedByBillId');
        child.repealed_by_legislation_id = null;
        const direct = await records.readBillRecord(ORG, viewer(VIEWER), ACT);
        expect(direct?.children?.state === 'ok' && direct.children.data[0]).toMatchObject({ id: 2, repealedByBill: false });
    });

    it('a repealing act that is someone else\'s Draft is never named', async () => {
        legislation().push(draftNaming(31, AUTHOR));
        legislation().find((b) => b.id === REPEALED)!.repealed_by_legislation_id = 31;
        expect((await records.readBillRecord(ORG, viewer(VIEWER), REPEALED))?.bill.repealedBy).toBeNull();
        expect((await records.readBillRecord(ORG, viewer(AUTHOR), REPEALED))?.bill.repealedBy).toMatchObject({ id: 31 });
    });

    it('a chain that cannot be read says unavailable (the record still answers)', async () => {
        h.db.fail = (call) => (call.table === 'government_legislation' && call.filters.some((f) => f.startsWith('eq:parent_legislation_id')) ? { code: 'XX000', message: 'down' } : null);
        const r = await records.readBillRecord(ORG, viewer(VIEWER), ACT);
        expect(r?.bill.id).toBe(ACT);
        expect(r?.children).toEqual({ state: 'unavailable' });
    });

    it('the record still answers, the reason left out (absent, never a 500)', async () => {
        noColumn();
        const r = await records.readBillRecord(ORG, viewer(VIEWER), REPEALED);
        expect(r?.bill).toMatchObject({ status: 'Repealed', repealedBy: { id: ACT } });
        expect(r?.bill).not.toHaveProperty('repealReason');
        const chain = await records.readBillRecord(ORG, viewer(VIEWER), ACT);
        expect(chain?.children?.state).toBe('ok');
        expect(chain?.children?.state === 'ok' && chain.children.data[0]).not.toHaveProperty('repealReason');
    });
});

describe('gov_statutes: struck acts carry their repealer and reason', () => {
    it('a repealed act names its repealer and reason on the statute book', async () => {
        legislation().find((b) => b.id === REPEALED)!.repeal_reason = 'Obsolete.';
        const page = await lists.readStatutesPage(ORG, viewer(VIEWER), { limit: 25, before: null, statuses: null, search: null });
        expect(page.rows.find((r) => r.id === REPEALED)).toMatchObject({ status: 'Repealed', repealedBy: { id: ACT, title: 'Fuel Act' }, repealReason: 'Obsolete.' });
        expect(page.rows.find((r) => r.id === ACT)).toMatchObject({ repealedBy: null, repealReason: null });
    });

    it('the statute book still answers, the reason left out', async () => {
        noColumn();
        const page = await lists.readStatutesPage(ORG, viewer(VIEWER), { limit: 25, before: null, statuses: null, search: null });
        expect(page.rows.map((r) => r.id)).toContain(REPEALED);
        expect(page.rows.find((r) => r.id === REPEALED)).not.toHaveProperty('repealReason');
    });
});

describe('the lists\' searches run in SQL', () => {
    it('gov_bills matches the title or summary, the Draft rule kept', async () => {
        const page = await lists.readBillsPage(ORG, viewer(VIEWER), { limit: 25, before: null, statuses: null, search: 'hangar' });
        expect(page.rows.map((r) => r.id)).toEqual([2]);
        const drafts = await lists.readBillsPage(ORG, viewer(VIEWER), { limit: 25, before: null, statuses: null, search: 'draft' });
        // The viewer's own Draft matches; the author's does not reach them.
        expect(drafts.rows.map((r) => r.id)).toEqual([4]);
    });

    it('gov_motions matches the title', async () => {
        const all = await lists.readMotionsPage(ORG, viewer(VIEWER), { limit: 25, before: null, statuses: null });
        const first = all.rows[0];
        const page = await lists.readMotionsPage(ORG, viewer(VIEWER), { limit: 25, before: null, statuses: null, search: first.title.slice(0, 4) });
        expect(page.rows.map((r) => r.id)).toContain(first.id);
        const none = await lists.readMotionsPage(ORG, viewer(VIEWER), { limit: 25, before: null, statuses: null, search: 'zzzz-no-such' });
        expect(none.rows).toEqual([]);
    });
    it('gov_orders matches the title within its scope; another member\x27s draft never matches, and a list row carries the preamble and a revoke\x27s reason', async () => {
        const all = await orders.readOrdersPage(ORG, viewer(VIEWER), { scope: 'all', limit: 25, cursor: null, search: 'order' });
        const titles = all.rows.map((r) => r.title);
        expect(titles).toContain('Medics order');
        expect(titles).not.toContain('Author draft');
        const draft = await orders.readOrdersPage(ORG, viewer(VIEWER), { scope: 'all', limit: 25, cursor: null, search: 'draft' });
        expect(draft.rows.map((r) => r.title)).toEqual(['Viewer draft']);
        const revoked = all.rows.find((r) => r.title === 'Revoked order');
        expect(revoked).toMatchObject({ status: 'revoked', revokedReason: 'Superseded', preamble: null });
    });
});
