// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Events EA: every event notice goes through notify() as a bell row under Org business, never a push (`push: false` on
// all), in generic words with a deep link (no title, place or name in a notice). A change of time or place, or a cancel,
// tells only the live members who said Going or Maybe (never a Can't, a Client or a member gone, never the actor); a change
// of title alone tells nobody. An answer tells nobody and signals nothing. A failed notice never fails the post. The
// realtime signal is the id-only `event_update` on post, change and cancel.
//
// Mutation-proved: `push: false` taken off one notify (red); the event's title put in the posted notice (red); the
// answered audience widened to every answer (the Can't told: red); tellAnswered on a title change (red).
// =============================================================================

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/eventsDb')).supabaseServerMock());
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/eventsWorld')).notificationsMock());
vi.mock('../lib/db/notificationRooms', async () => (await import('./fixtures/eventsWorld')).roomsMock());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/eventsWorld')).holdersMock());
vi.mock('../lib/db/alliances/terms', async () => (await import('./fixtures/eventsWorld')).termsMock());
vi.mock('../lib/db/alliances/reads/partners', async () => (await import('./fixtures/eventsWorld')).partnersMock());

const { ORG, U, M, rec, db, eventRow, resetWorld, viewer, manager, future } = await import('./fixtures/eventsWorld');
const { postEvent, updateEvent, cancelEvent, answerEvent, EVENT_NOTICE_WORDS } = await import('../lib/db/events');
const { capturedRealtimeSignals, resetRealtimeCapture } = await import('./helpers/realtimeCapture');

const E = eventRow({ title: 'Secret Pub Night', place_label: 'Grim HEX', posted_by: M.top });
const answer = (user_id: number, a: string) => ({ organization_id: ORG, event_id: E.id, user_id, answer: a, answered_at: future(-1) });

beforeEach(() => {
    resetWorld({
        org_events: [{ ...E }],
        org_event_answers: [answer(M.a, 'going'), answer(M.b, 'maybe'), answer(M.aa, 'cant'), answer(M.client, 'going'), answer(M.gone, 'going'), answer(M.top, 'going')],
    });
    resetRealtimeCapture();
});

const author = () => viewer(M.top, 'operations:view', 'operations:create');
const signals = () => capturedRealtimeSignals().filter((s) => s.event === 'event_update');

describe('the words and the transport', () => {
    it('a post: one bell row to operations:view, fyi under org_business, push false, generic words with the link', async () => {
        const { event } = await postEvent(ORG, author(), { title: 'Secret Pub Night 2', startsAt: future(30), placeLabel: 'Grim HEX', audience: 'org' });
        expect(rec.notifies).toHaveLength(1);
        const n = rec.notifies[0];
        expect(n).toMatchObject({
            organizationId: ORG, to: { permission: 'operations:view' }, kind: 'fyi', category: 'org_business', push: false,
            source: 'event', sourceId: event.id, title: EVENT_NOTICE_WORDS.posted.title, body: EVENT_NOTICE_WORDS.posted.body,
            link: `?view=event-detail&event=${event.id}`, excludeUserIds: [M.top],
        });
        expect(`${n.title} ${n.body}`).not.toMatch(/Secret|Grim/);
    });

    it('every notice of every act is push false and says nothing of the event', async () => {
        const { event } = await postEvent(ORG, author(), { title: 'Secret Two', startsAt: future(30), placeLabel: 'Grim HEX', audience: 'org' });
        await answerEvent(ORG, viewer(M.a), { eventId: event.id, answer: 'going' });
        await updateEvent(ORG, author(), { eventId: event.id, placeLabel: 'Grim HEX 2' });
        await cancelEvent(ORG, author(), { eventId: event.id });
        expect(rec.notifies.length).toBe(3);
        for (const n of rec.notifies) {
            expect(n.push).toBe(false);
            expect(`${n.title} ${n.body ?? ''}`).not.toMatch(/Secret|Grim/);
        }
    });
});

describe('a change or a cancel tells only those who said Going or Maybe', () => {
    it('a new place: the live Going and Maybe, not the Can\'t, the Client, the member gone or the actor', async () => {
        await updateEvent(ORG, author(), { eventId: E.id, placeLabel: 'Grim HEX dock' });
        expect(rec.notifies).toHaveLength(1);
        expect(rec.notifies[0]).toMatchObject({ to: { users: [M.top, M.a, M.b] }, excludeUserIds: [M.top], title: EVENT_NOTICE_WORDS.changed.title, push: false });
    });

    it('a new time tells them too; a new title alone tells nobody', async () => {
        await updateEvent(ORG, author(), { eventId: E.id, title: 'Renamed' });
        expect(rec.notifies).toEqual([]);
        await updateEvent(ORG, author(), { eventId: E.id, startsAt: future(10) });
        expect(rec.notifies).toHaveLength(1);
    });

    it('a cancel by operations:manage tells the same members; the row stays, marked', async () => {
        await cancelEvent(ORG, manager(), { eventId: E.id });
        expect(rec.notifies[0]).toMatchObject({ to: { users: [M.top, M.a, M.b] }, title: EVENT_NOTICE_WORDS.cancelled.title });
        expect(db.tables.org_events[0]).toMatchObject({ cancelled_by: M.manager });
        expect(db.tables.org_events[0].cancelled_at).not.toBeNull();
    });

    it('an answer tells nobody and sends no signal', async () => {
        await answerEvent(ORG, viewer(M.none), { eventId: E.id, answer: 'maybe' });
        expect(rec.notifies).toEqual([]);
        expect(signals()).toEqual([]);
    });
});

describe('the signal and a failed notice', () => {
    it('post, change and cancel each send one id-only event_update on the staff channel', async () => {
        const { event } = await postEvent(ORG, author(), { title: 'X', startsAt: future(30), placeLabel: 'Y', audience: 'org' });
        await updateEvent(ORG, author(), { eventId: event.id, title: 'X2' });
        await cancelEvent(ORG, author(), { eventId: event.id });
        expect(signals().map((s) => s.payload)).toEqual([{ eventId: event.id }, { eventId: event.id }, { eventId: event.id }]);
        expect(signals().every((s) => String(s.channel).includes('staff'))).toBe(true);
    });

    // Security stage 3: a unit's event is read by its unit and those under it, its author and operations:manage
    // alone, and every staff stream hears the signal, so it names no event.
    it("a unit's event: post, change and cancel each send an event_update naming no event", async () => {
        const { event } = await postEvent(ORG, author(), { title: 'X', startsAt: future(30), placeLabel: 'Y', audience: 'unit', unitId: U.a });
        await updateEvent(ORG, author(), { eventId: event.id, title: 'X2' });
        await cancelEvent(ORG, author(), { eventId: event.id });
        expect(signals().map((s) => s.payload)).toEqual([{}, {}, {}]);
    });

    it('a notify that throws never fails the post', async () => {
        rec.notifyThrows = true;
        await expect(postEvent(ORG, author(), { title: 'X', startsAt: future(30), placeLabel: 'Y', audience: 'org' })).resolves.toMatchObject({ event: { title: 'X' } });
    });
});

describe('a change tells only answerers the read rule still admits', () => {
    it("a unit's event: a member moved out of the unit's tree is not told; one under it, the manager and an org event's holder are", async () => {
        const UE = eventRow({ title: 'Drill', audience: 'unit', unit_id: U.a, posted_by: M.top });
        const ans = (user_id: number, a: string) => ({ organization_id: ORG, event_id: UE.id, user_id, answer: a, answered_at: future(-1) });
        db.tables.org_events.push(UE);
        db.tables.org_event_answers.push(ans(M.a, 'going'), ans(M.aa, 'maybe'), ans(M.none, 'going'), ans(M.manager, 'going'));
        db.tables.users.find((u) => u.id === M.a)!.unit_id = U.b;
        await updateEvent(ORG, author(), { eventId: UE.id, placeLabel: 'Range 2' });
        expect(rec.notifies).toHaveLength(1);
        expect(rec.notifies[0]).toMatchObject({ to: { users: [M.aa, M.manager] } });
    });

    it('a member who lost operations:view is not told of a cancel', async () => {
        rec.holders = rec.holders.filter((id) => id !== M.b);
        await cancelEvent(ORG, manager(), { eventId: E.id });
        expect(rec.notifies[0]).toMatchObject({ to: { users: [M.top, M.a] } });
    });
});

describe('A holder list that was cut never drops an answerer quietly', () => {
    it('answerers past the cut are each asked on their own: a holder is told, one who is not is not, nobody on the list is asked again', async () => {
        // The list was cut after M.top: M.a and M.b are past it. M.a holds operations:view on their own check; M.b does not.
        rec.holders = [M.top];
        rec.saturated = true;
        rec.holdsOnOwn.set('operations:view', new Set([M.a]));
        await cancelEvent(ORG, manager(), { eventId: E.id });
        expect(rec.notifies[0]).toMatchObject({ to: { users: [M.top, M.a] } });
        expect(rec.ownChecks.sort()).toEqual([`operations:view:${M.a}`, `operations:view:${M.b}`]);
    });

    it('a list that was not cut is the whole answer: nobody is asked on their own', async () => {
        rec.holders = [M.top];
        await cancelEvent(ORG, manager(), { eventId: E.id });
        expect(rec.notifies[0]).toMatchObject({ to: { users: [M.top] } });
        expect(rec.ownChecks).toEqual([]);
    });

    it('an own check that fails leaves that member out, and the rest are still told', async () => {
        rec.holders = [M.top];
        rec.saturated = true;
        rec.holdsOnOwn.set('operations:view', new Set([M.a, M.b]));
        rec.ownCheckThrows.add(M.b);
        await updateEvent(ORG, author(), { eventId: E.id, placeLabel: 'Grim HEX dock' });
        expect(rec.notifies[0]).toMatchObject({ to: { users: [M.top, M.a] } });
    });

    it("a unit's event: a manager past a cut manager list is asked on their own and told", async () => {
        const UE = eventRow({ title: 'Drill', audience: 'unit', unit_id: U.a, posted_by: M.top });
        db.tables.org_events.push(UE);
        db.tables.org_event_answers.push({ organization_id: ORG, event_id: UE.id, user_id: M.manager, answer: 'going', answered_at: future(-1) });
        rec.holders = [M.top, M.manager];
        rec.managers = [];
        rec.saturated = true;
        rec.holdsOnOwn.set('operations:manage', new Set([M.manager]));
        await updateEvent(ORG, author(), { eventId: UE.id, placeLabel: 'Range 2' });
        expect(rec.notifies[0]).toMatchObject({ to: { users: [M.manager] } });
        expect(rec.ownChecks).toEqual([`operations:manage:${M.manager}`]);
    });
});

describe("sweep: a unit's post, a failed own check and one bound per notice", () => {
    it("a unit's post asks past a cut holder list: a unit member past the cut who holds operations:view is told", async () => {
        // The list was cut after M.top: M.a (in U.a) and M.aa (under it) are past it. M.aa holds it on their own check; M.a not.
        rec.holders = [M.top];
        rec.saturated = true;
        rec.holdsOnOwn.set('operations:view', new Set([M.aa]));
        await postEvent(ORG, author(), { title: 'Drill', startsAt: future(30), placeLabel: 'Range', audience: 'unit', unitId: U.a });
        expect(rec.notifies).toHaveLength(1);
        expect(rec.notifies[0]).toMatchObject({ to: { users: [M.aa] } });
        expect(rec.ownChecks.sort()).toEqual([`operations:view:${M.a}`, `operations:view:${M.aa}`]);
    });

    it('an own check that fails is logged with the member, never dropped quietly', async () => {
        const { log } = await import('../lib/log');
        const warn = vi.spyOn(log, 'warn');
        rec.holders = [M.top];
        rec.saturated = true;
        rec.holdsOnOwn.set('operations:view', new Set([M.a, M.b]));
        rec.ownCheckThrows.add(M.b);
        await updateEvent(ORG, author(), { eventId: E.id, placeLabel: 'Grim HEX dock' });
        expect(rec.notifies[0]).toMatchObject({ to: { users: [M.top, M.a] } });
        expect(warn.mock.calls.some(([, f]) => (f as { userId?: number } | undefined)?.userId === M.b)).toBe(true);
        warn.mockRestore();
    });

    it("one notice asks at most 500 members on their own, across operations:view and operations:manage together", async () => {
        const UE = eventRow({ title: 'Drill', audience: 'unit', unit_id: U.a, posted_by: M.top });
        db.tables.org_events.push(UE);
        const many = Array.from({ length: 400 }, (_, k) => 1000 + k);
        for (const id of many) {
            db.tables.users.push({ id, organization_id: ORG, unit_id: null, role_id: 2, deleted_at: null });
            db.tables.org_event_answers.push({ organization_id: ORG, event_id: UE.id, user_id: id, answer: 'going', answered_at: future(-1) });
        }
        rec.holders = [M.top];
        rec.managers = [];
        rec.saturated = true;
        rec.holdsOnOwn.set('operations:view', new Set(many));
        rec.holdsOnOwn.set('operations:manage', new Set(many));
        await updateEvent(ORG, author(), { eventId: UE.id, placeLabel: 'Range 2' });
        // 400 asked for operations:view, then only 100 of them for operations:manage: 500 in all, never 800.
        expect(rec.ownChecks.filter((c) => c.startsWith('operations:view:'))).toHaveLength(400);
        expect(rec.ownChecks.filter((c) => c.startsWith('operations:manage:'))).toHaveLength(100);
        expect((rec.notifies[0].to as { users: number[] }).users).toHaveLength(100);
    });
});
