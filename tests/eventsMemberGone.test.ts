// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Events EA: a member gone is neither named nor counted. No code hard-deletes a member, so 047's cascade never fires for
// one: the gone sites call eventsMemberGone (best effort, held by tests/notificationSettingsGoneParity.test.ts), and every
// count and name read joins the LIVE member in SQL (not deleted, not on the system Client ROLE ID), so an answer whose
// delete failed still counts and names nobody.
//
// Mutation-proved: the live-member join's `deleted_at` filter dropped (the deleted member counted: red); its Client filter
// dropped (the Client counted and named: red); eventsMemberGone's org scope dropped (another org's answers deleted: red).
// =============================================================================

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/eventsDb')).supabaseServerMock());
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/eventsWorld')).notificationsMock());
vi.mock('../lib/db/notificationRooms', async () => (await import('./fixtures/eventsWorld')).roomsMock());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/eventsWorld')).holdersMock());
vi.mock('../lib/db/alliances/terms', async () => (await import('./fixtures/eventsWorld')).termsMock());
vi.mock('../lib/db/alliances/reads/partners', async () => (await import('./fixtures/eventsWorld')).partnersMock());

const { ORG, M, db, rec, eventRow, resetWorld, viewer, future } = await import('./fixtures/eventsWorld');
const { readEventDetail, updateEvent } = await import('../lib/db/events');
const { eventsMemberGone } = await import('../lib/db/eventsGone');

const OTHER = '99999999-9999-4999-8999-999999999999';
const E = eventRow({ title: 'Race' });
const answer = (user_id: number, a: string, org = ORG) => ({ organization_id: org, event_id: E.id, user_id, answer: a, answered_at: future(-1) });

beforeEach(() => {
    resetWorld({
        org_events: [{ ...E }],
        org_event_answers: [answer(M.a, 'going'), answer(M.gone, 'going'), answer(M.client, 'going'), answer(M.b, 'maybe'), answer(M.gone, 'maybe')],
    });
});

describe('a member gone is neither named nor counted', () => {
    it('a deleted member and a member moved to the Client role still holding answers: not counted, not named', async () => {
        const d = await readEventDetail(ORG, viewer(M.none), E.id);
        expect(d).toMatchObject({ going: 1, maybe: 1, goingIds: [M.a] });
    });

    it('the moment a member is moved to the Client role, before any sweep, they drop out', async () => {
        db.tables.users.find((u) => u.id === M.a)!.role_id = 1;
        const d = await readEventDetail(ORG, viewer(M.none), E.id);
        expect(d).toMatchObject({ going: 0, goingIds: [] });
    });
});

describe('eventsMemberGone', () => {
    it("removes that member's answers in this org only", async () => {
        db.tables.org_event_answers.push(answer(M.a, 'going', OTHER));
        await eventsMemberGone(ORG, M.a);
        expect(db.tables.org_event_answers.filter((a) => a.user_id === M.a).map((a) => a.organization_id)).toEqual([OTHER]);
        expect(db.tables.org_event_answers.filter((a) => a.organization_id === ORG)).toHaveLength(4);
    });

    it('fails closed on a missing org and throws on a failed delete (each gone site logs it)', async () => {
        await expect(eventsMemberGone('', M.a)).rejects.toThrow(/organizationId is required/);
        db.faults.add('org_event_answers:delete');
        await expect(eventsMemberGone(ORG, M.a)).rejects.toThrow();
    });
});

describe('a member with no role is a member (NULL role_id), a Client is not', () => {
    it('counted, named and told; the Client beside them is none of these', async () => {
        db.tables.users.find((u) => u.id === M.a)!.role_id = null;
        db.tables.users.find((u) => u.id === M.b)!.role_id = null;
        const d = await readEventDetail(ORG, viewer(M.none), E.id);
        expect(d).toMatchObject({ going: 1, maybe: 1, goingIds: [M.a] });
        await updateEvent(ORG, viewer(M.manager, 'operations:view', 'operations:manage'), { eventId: E.id, placeLabel: 'Elsewhere' });
        expect(rec.notifies.at(-1)).toMatchObject({ to: { users: [M.a, M.b] } });
    });
});
