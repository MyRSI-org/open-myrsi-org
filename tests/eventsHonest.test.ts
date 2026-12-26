// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Events EA: honest results. A count that could not be taken is null, never 0; names that could not be read are null, never
// []; a Client role that cannot be placed counts and names nobody (null); a list that could not be read throws, never []; a
// list carries ListMeta (listMetaOf, its filter all in SQL) and a cursor only when full; every list is capped and ordered;
// a Can't is never counted or named. Answers close 24 h after the start and on a cancel.
//
// Mutation-proved: countAnswers' failure folded to 0 (red); listEvents wrapped in safeFetch-style [] (red); the 24 h window
// widened to the start (an answer an hour after the start refused: red).
// =============================================================================

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/eventsDb')).supabaseServerMock());
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/eventsWorld')).notificationsMock());
vi.mock('../lib/db/notificationRooms', async () => (await import('./fixtures/eventsWorld')).roomsMock());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/eventsWorld')).holdersMock());
vi.mock('../lib/db/alliances/terms', async () => (await import('./fixtures/eventsWorld')).termsMock());
vi.mock('../lib/db/alliances/reads/partners', async () => (await import('./fixtures/eventsWorld')).partnersMock());

const { ORG, M, db, eventRow, resetWorld, viewer, future } = await import('./fixtures/eventsWorld');
const { listEvents, readEventDetail, answerEvent, updateEvent, cancelEvent } = await import('../lib/db/events');
const { EVENTS_PAGE } = await import('../lib/events');

const E = eventRow({ title: 'Race' });
const answer = (user_id: number, a: string) => ({ organization_id: ORG, event_id: E.id, user_id, answer: a, answered_at: future(-1) });

beforeEach(() => {
    resetWorld({
        org_events: [{ ...E }],
        org_event_answers: [answer(M.a, 'going'), answer(M.b, 'going'), answer(M.top, 'maybe'), answer(M.aa, 'cant')],
    });
});

describe('the page', () => {
    it('counts Going and Maybe exactly, names those going, never a Can\'t', async () => {
        const d = await readEventDetail(ORG, viewer(M.none), E.id);
        expect(d).toMatchObject({ going: 2, maybe: 1, goingIds: [M.a, M.b], goingNext: null, answersOpen: true, mayChange: false });
        expect(JSON.stringify(d)).not.toContain('cant');
    });

    it("the viewer's own Can't is theirs to see, and only theirs", async () => {
        expect((await readEventDetail(ORG, viewer(M.aa), E.id))?.event.myAnswer).toBe('cant');
        expect((await readEventDetail(ORG, viewer(M.a), E.id))?.event.myAnswer).toBe('going');
    });

    it('a count that fails is null, never 0; names that fail are null, never []', async () => {
        db.faults.add('org_event_answers:count');
        const d = await readEventDetail(ORG, viewer(M.none), E.id);
        expect(d?.going).toBeNull();
        expect(d?.maybe).toBeNull();
        expect(d?.goingIds).toEqual([M.a, M.b]);
        db.faults.clear();
        db.faults.add('org_event_answers:names');
        expect(await readEventDetail(ORG, viewer(M.none), E.id)).toMatchObject({ going: 2, maybe: 1, goingIds: null, goingNext: null });
    });

    it('a Client role that cannot be placed counts and names nobody: null, said so', async () => {
        db.tables.roles = db.tables.roles.filter((r) => r.name !== 'Client');
        const d = await readEventDetail(ORG, viewer(M.none), E.id);
        expect(d).toMatchObject({ going: null, maybe: null, goingIds: null });
    });
});

describe('the list', () => {
    it('a failed read throws, never a confident []', async () => {
        db.faults.add('org_events:select');
        await expect(listEvents(ORG, viewer(M.none))).rejects.toThrow();
    });

    it('a page is capped at 25, ordered, with ListMeta and a cursor that reads the next page without repeats', async () => {
        db.tables.org_events = Array.from({ length: 30 }, (_, i) => eventRow({ title: `E${i}`, starts_at: future(2 + i) }));
        const first = await listEvents(ORG, viewer(M.none));
        expect(first.rows).toHaveLength(EVENTS_PAGE);
        expect(first.meta).toMatchObject({ cap: EVENTS_PAGE, returned: EVENTS_PAGE, saturated: true });
        expect(first.rows.map((r) => r.title)).toEqual(Array.from({ length: 25 }, (_, i) => `E${i}`));
        expect(first.next).not.toBeNull();
        const second = await listEvents(ORG, viewer(M.none), { after: first.next });
        expect(second.rows.map((r) => r.title)).toEqual(['E25', 'E26', 'E27', 'E28', 'E29']);
        expect(second.meta.saturated).toBe(false);
        expect(second.next).toBeNull();
        const read = db.calls.filter((c) => c.table === 'org_events');
        expect(read.every((c) => c.columns !== null && !c.columns.includes('*'))).toBe(true);
    });

    it('a malformed cursor or month is refused in words (400)', async () => {
        await expect(listEvents(ORG, viewer(M.none), { after: 'nope' })).rejects.toMatchObject({ httpStatus: 400 });
        await expect(listEvents(ORG, viewer(M.none), { month: '2026-13' })).rejects.toMatchObject({ httpStatus: 400 });
    });

    it('Past and Cancelled read their own rows', async () => {
        db.tables.org_events.push(eventRow({ title: 'Was', starts_at: future(-48) }), eventRow({ title: 'Off', cancelled_at: future(-1) }));
        expect((await listEvents(ORG, viewer(M.none), { filter: 'past' })).rows.map((r) => r.title)).toEqual(['Was']);
        expect((await listEvents(ORG, viewer(M.none), { filter: 'cancelled' })).rows.map((r) => r.title)).toEqual(['Off']);
    });
});

describe('answers close 24 h after the start', () => {
    it('an hour after the start still answers; a day and an hour after does not; a cancelled event never', async () => {
        db.tables.org_events[0].starts_at = future(-1);
        await expect(answerEvent(ORG, viewer(M.none), { eventId: E.id, answer: 'going' })).resolves.toMatchObject({ myAnswer: 'going' });
        db.tables.org_events[0].starts_at = future(-25);
        await expect(answerEvent(ORG, viewer(M.none), { eventId: E.id, answer: 'maybe' })).rejects.toMatchObject({ httpStatus: 409, clientCode: 'EVENT_ANSWERS_CLOSED' });
        db.tables.org_events[0].starts_at = future(5);
        db.tables.org_events[0].cancelled_at = future(-1);
        await expect(answerEvent(ORG, viewer(M.none), { eventId: E.id, answer: 'maybe' })).rejects.toMatchObject({ httpStatus: 409 });
    });

    it('the same word again takes the answer back; an unknown word is refused', async () => {
        await answerEvent(ORG, viewer(M.a), { eventId: E.id, answer: 'going' });
        expect(db.tables.org_event_answers.some((a) => a.user_id === M.a)).toBe(false);
        await expect(answerEvent(ORG, viewer(M.a), { eventId: E.id, answer: 'yes' })).rejects.toMatchObject({ httpStatus: 400 });
    });
});

describe('correctness 5, 6 and 7a', () => {
    it('mayChange is false on a cancelled event, even for operations:manage', async () => {
        db.tables.org_events[0].cancelled_at = future(-1);
        expect(await readEventDetail(ORG, viewer(M.manager, 'operations:view', 'operations:manage'), E.id)).toMatchObject({ mayChange: false });
        db.tables.org_events[0].cancelled_at = null;
        expect(await readEventDetail(ORG, viewer(M.manager, 'operations:view', 'operations:manage'), E.id)).toMatchObject({ mayChange: true });
    });

    it('an event under way: the same start resent with a new title is not refused; a changed start still is', async () => {
        const startedAt = future(-1);
        db.tables.org_events[0].starts_at = startedAt;
        const mgr = viewer(M.manager, 'operations:view', 'operations:manage');
        await expect(updateEvent(ORG, mgr, { eventId: E.id, title: 'Race 2', startsAt: startedAt })).resolves.toMatchObject({ title: 'Race 2' });
        await expect(updateEvent(ORG, mgr, { eventId: E.id, startsAt: future(-2) })).rejects.toMatchObject({ clientCode: 'EVENT_PAST' });
        await cancelEvent(ORG, mgr, { eventId: E.id });
    });

    it('an empty ?month= pages as the tab: a full page carries its cursor', async () => {
        db.tables.org_events = Array.from({ length: 30 }, (_, i) => eventRow({ title: `E${i}`, starts_at: future(2 + i) }));
        const first = await listEvents(ORG, viewer(M.none), { month: '' });
        expect(first.rows).toHaveLength(EVENTS_PAGE);
        expect(first.next).not.toBeNull();
        expect((await listEvents(ORG, viewer(M.none), { month: '', after: first.next })).rows.map((r) => r.title)).toEqual(['E25', 'E26', 'E27', 'E28', 'E29']);
    });
});
