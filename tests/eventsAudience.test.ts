// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Events EA: who reads an event. The org's and "Allies too" events reach every reader; a unit's event reaches that unit and
// the units under it (the viewer's unit and every unit ABOVE it, in SQL), its poster, and operations:manage. The list and
// every by-id act answer the same: a unit's event the viewer is not under is a miss (the ONE 404 on the page, the answer,
// the change). A unit's post tells only operations:view holders in that unit and those under it, and never reaches Discord.
//
// Mutation-proved: readableQuery's reach dropped (102 lists unit 11's event: red); the chain walk stopped at the viewer's
// own unit (103 loses unit 10's event: red); unitTree not walked down (103 untold: red).
// =============================================================================

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/eventsDb')).supabaseServerMock());
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/eventsWorld')).notificationsMock());
vi.mock('../lib/db/notificationRooms', async () => (await import('./fixtures/eventsWorld')).roomsMock());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/eventsWorld')).holdersMock());
vi.mock('../lib/db/alliances/terms', async () => (await import('./fixtures/eventsWorld')).termsMock());
vi.mock('../lib/db/alliances/reads/partners', async () => (await import('./fixtures/eventsWorld')).partnersMock());

const { ORG, U, M, rec, db, eventRow, resetWorld, viewer, manager, future } = await import('./fixtures/eventsWorld');
const { listEvents, readEventDetail, answerEvent, updateEvent, cancelEvent, postEvent } = await import('../lib/db/events');

const E = {
    org: eventRow({ title: 'Org night' }),
    allies: eventRow({ title: 'Open race', audience: 'allies' }),
    top: eventRow({ title: 'Top unit', audience: 'unit', unit_id: U.top }),
    a: eventRow({ title: 'Unit A', audience: 'unit', unit_id: U.a }),
    b: eventRow({ title: 'Unit B', audience: 'unit', unit_id: U.b }),
    mineInB: eventRow({ title: 'Posted by A into B', audience: 'unit', unit_id: U.b, posted_by: M.a }),
};

beforeEach(() => {
    resetWorld({ org_events: Object.values(E).map((e) => ({ ...e })) });
});

const titles = async (id: number, ...perms: string[]) =>
    (await listEvents(ORG, viewer(id, ...perms))).rows.map((r) => r.title).sort();

describe('the list: a unit event reaches its unit and the units under it', () => {
    it('a member two levels down reads the org, allies, their unit and every unit above it; never a sibling unit', async () => {
        expect(await titles(M.aa)).toEqual(['Open race', 'Org night', 'Top unit', 'Unit A'].sort());
    });

    it('a member of unit A reads A and the top, not B; one of B reads B and the top, not A', async () => {
        expect(await titles(M.a)).toEqual(['Open race', 'Org night', 'Posted by A into B', 'Top unit', 'Unit A'].sort());
        expect(await titles(M.b)).toEqual(['Open race', 'Org night', 'Posted by A into B', 'Top unit', 'Unit B'].sort());
    });

    it('a member of the top unit reads the top only: an event for a unit under it is not theirs', async () => {
        expect(await titles(M.top)).toEqual(['Open race', 'Org night', 'Top unit']);
    });

    it('a member in no unit reads the org and allies only', async () => {
        expect(await titles(M.none)).toEqual(['Open race', 'Org night']);
    });

    it('operations:manage reads every event', async () => {
        expect((await listEvents(ORG, manager())).rows).toHaveLength(Object.keys(E).length);
    });

    it('the read is org-scoped in SQL: another org\'s event with the same audience is never listed', async () => {
        db.tables.org_events.push(eventRow({ organization_id: '99999999-9999-4999-8999-999999999999', title: 'Elsewhere' }));
        expect(await titles(M.none)).not.toContain('Elsewhere');
        expect((await listEvents(ORG, manager())).rows.map((r) => r.title)).not.toContain('Elsewhere');
    });
});

describe('by id: the same rule, one 404', () => {
    it('the page: a unit event the viewer is not under reads as a miss; one they are under reads', async () => {
        expect(await readEventDetail(ORG, viewer(M.a), E.b.id)).toBeNull();
        expect(await readEventDetail(ORG, viewer(M.top), E.a.id)).toBeNull();
        expect((await readEventDetail(ORG, viewer(M.aa), E.top.id))?.event.title).toBe('Top unit');
    });

    it('an answer, a change and a cancel on it are the same 404 as a missing id', async () => {
        const missing = '12345678-1234-4234-8234-123456789012';
        for (const id of [E.b.id, missing]) {
            await expect(answerEvent(ORG, viewer(M.a), { eventId: id, answer: 'going' })).rejects.toMatchObject({ httpStatus: 404 });
            await expect(updateEvent(ORG, viewer(M.a, 'operations:view', 'operations:create'), { eventId: id, title: 'x' })).rejects.toMatchObject({ httpStatus: 404 });
            await expect(cancelEvent(ORG, viewer(M.a), { eventId: id })).rejects.toMatchObject({ httpStatus: 404 });
        }
        expect(db.tables.org_event_answers).toEqual([]);
    });

    it('a member who can read it but did not post it may answer, never change or cancel it (403)', async () => {
        await expect(answerEvent(ORG, viewer(M.aa), { eventId: E.a.id, answer: 'going' })).resolves.toMatchObject({ myAnswer: 'going' });
        await expect(cancelEvent(ORG, viewer(M.aa), { eventId: E.a.id })).rejects.toMatchObject({ httpStatus: 403 });
        expect(db.tables.org_events.find((e) => e.id === E.a.id)?.cancelled_at).toBeNull();
    });
});

describe("a unit's post tells that unit and those under it, and never Discord", () => {
    it('unit A: the holders posted in A and in A·A; not the top, not B, not a member gone or a Client', async () => {
        const out = await postEvent(ORG, viewer(M.top, 'operations:view', 'operations:create'), {
            title: 'Unit A drill', startsAt: future(48), placeLabel: 'Hangar 2', audience: 'unit', unitId: U.a,
        });
        expect(out.discord).toBeNull();
        expect(rec.announcements).toEqual([]);
        expect(rec.notifies).toHaveLength(1);
        expect(rec.notifies[0].to).toEqual({ users: [M.a, M.aa] });
    });

    it('an org event tells the operations:view audience (Clients left out by the holder read) and posts its Discord line', async () => {
        const out = await postEvent(ORG, viewer(M.top, 'operations:view', 'operations:create'), {
            title: 'Org race', startsAt: future(48), placeLabel: 'Daymar', audience: 'org',
        });
        expect(rec.notifies[0].to).toEqual({ permission: 'operations:view' });
        expect(rec.announcements).toHaveLength(1);
        expect(rec.announcements[0].category).toBe('org_business');
        expect(out.discord).toBe('no_channel');
    });

    it('the Discord line, through the REAL room builder, reads the start as plain UTC words (never a <t:> code it would escape)', async () => {
        const startsAt = future(48);
        await postEvent(ORG, viewer(M.top, 'operations:view', 'operations:create'), {
            title: 'Org race', startsAt, placeLabel: 'Daymar', audience: 'org',
        });
        const { roomPostOf } = await vi.importActual<typeof import('../lib/db/notificationRooms')>('../lib/db/notificationRooms');
        const { content } = roomPostOf(rec.announcements[0].line, null);
        const d = new Date(startsAt);
        expect(content).toBe(`New event: Org race, ${d.toUTCString().slice(8, 11)} ${d.getUTCDate()} ${d.getUTCFullYear()}, ${startsAt.slice(11, 16)} UTC, Daymar`);
        expect(content).not.toMatch(/<|\\/);
    });
});
