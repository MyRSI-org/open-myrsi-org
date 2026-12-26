// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { askedForOp, countWords, crewLine, crewNotes, crewWindowWords, missingParts, readinessHeadline, readinessHullLine, requestedInWindow, rowAsk, rowState, windowParams, windowReadable, windowWords } from '../components/views/fleet/readiness/readinessModel';
import { bookingBlock, calendarFroms, dayCover, mayEnd, rowOrder, waitingRequests, weekBlocks, weekStartOf } from '../components/views/fleet/bookings/bookingsModel';
import { conditionCells, maintenanceEmpty, maintenanceSummary, needsWorkRows, toldWords } from '../components/views/fleet/maintenance/maintenanceModel';
import { isOpenRequest, opLabel } from '../components/views/fleet/fleetModel';
import type { FleetBookingView, FleetHull, FleetReadinessRow } from '../types';

// The words and arithmetic of Readiness, Bookings and Maintenance, pinned without a screen.

const hull = (id: number, extra: Partial<FleetHull> = {}): FleetHull => ({
    id, ownerId: 3, owner: { id: 3, name: 'Mira Sovik', avatarUrl: null }, orgOwned: false, mine: false,
    ship: { id: 1, name: 'Carrack', manufacturer: 'RSI', role: 'Exploration', career: null, size: 'Large', crewMin: 4, crewMax: 6, cargoCapacity: 0, imageUrl: null },
    name: `H${id}`, claimLevel: 'pledged', condition: 'flyable', berthId: null, coverUntil: null, coverLti: false, lentOut: false, inStorage: false,
    isPrimary: false, capability: 'other', size: 'large', archived: null, createdAt: null, ...extra,
});
const row = (failures: string[], extra: Partial<FleetReadinessRow> = {}): FleetReadinessRow => ({
    hull: hull(1), failures, clear: failures.length === 0, crew: { state: 'not_assessed', reason: 'no_operation' }, coverNote: null, ownerGated: true, marked: null, clash: null, ...extra,
});
const ctx = { todayIso: '2026-10-05', short: (iso: string) => `D ${iso.slice(5, 10)}, ${iso.slice(11, 16)}`, time: (iso: string) => iso.slice(11, 16), day: (iso: string) => `D ${iso.slice(5, 10)}` };
// A guest is their own part (drawn as a name the report's picture leaves out): read here as its label, in [brackets].
const text = (parts: ReturnType<typeof missingParts>) => parts.map((p) => ('text' in p ? p.text : 'guest' in p ? `[${p.guest.handle} · ${p.guest.orgCode}]` : `<${p.member}>`)).join('');
const bk = (id: string, state: FleetBookingView['state'], extra: Partial<FleetBookingView> = {}): FleetBookingView => ({
    id, userShipId: 1, state, holderKind: 'operation', startsAt: '2026-10-10T20:00:00Z', endsAt: '2026-10-10T23:00:00Z', requestedUntil: null,
    operation: { visible: true, id: 'op', name: 'RUSTED CROWN' }, mineToAnswer: false, createdBy: 1, ...extra,
});

describe('Readiness words (1g)', () => {
    it('counts are words in a sentence, never a percentage', () => {
        expect(countWords(9)).toBe('nine');
        expect(countWords(22)).toBe('twenty-two');
        expect(countWords(100)).toBe('100');
        const lines = [readinessHeadline(9, 31, 'Op X'), readinessHeadline(0, 4, 'Op X'), readinessHeadline(3, 3, 'Op X'), readinessHeadline(1, 2, 'Op X'), readinessHeadline(0, 0, 'Op X')];
        expect(lines).toEqual([
            'Nine hulls are clear for Op X. The other twenty-two each fail a test.',
            'No hull is clear for Op X. All four fail a test.',
            'All three shared hulls are clear for Op X.',
            'One hull is clear for Op X. The other one fails a test.',
            'No shared hull to assess.',
        ]);
        for (const l of lines) expect(l).not.toMatch(/%|—/);
    });

    it('the shortfall is named: who marked it and when, what holds it, when cover lapsed; a clear hull says Nothing missing', () => {
        expect(text(missingParts(row(['needs_work'], { marked: { at: '2026-09-23T10:00:00Z', actorId: 5 } }), ctx))).toBe('Marked needs work by <5> on D 09-23.');
        expect(text(missingParts(row(['booked'], { clash: { startsAt: '2026-10-10T20:00:00Z', endsAt: '2026-10-10T23:00:00Z', operation: { visible: false } } }), ctx)))
            .toBe('Booked for another operation, D 10-10, 20:00 to 23:00.');
        expect(text(missingParts(row(['booked'], { clash: { startsAt: '2026-10-10T20:00:00Z', endsAt: '2026-10-10T23:00:00Z', operation: null } }), ctx))).toMatch(/^Reserved by its owner/);
        expect(text(missingParts(row(['cover_lapsed'], { hull: hull(1, { coverUntil: '2026-09-28' }) }), ctx))).toMatch(/^Cover lapsed on 28 Sept?.$/);
        expect(text(missingParts(row([], { coverNote: 'not_recorded' }), ctx))).toBe('Nothing missing. Cover not recorded.');
        // An unknown failure word is left out, never shown raw.
        expect(text(missingParts(row(['crew_short']), ctx))).toBe('Nothing missing.');
        expect(rowState(row(['in_storage', 'lent']))).toBe('In storage');
        expect(rowState(row([]))).toBe('Clear');
    });

    it('what an officer may ask for an operation: request a pledged hull, book an org-owned or own one, ask a Visible one to pledge', () => {
        expect(rowAsk(row([]), true)).toBe('request');
        expect(rowAsk(row([], { hull: hull(1, { orgOwned: true, ownerId: null, owner: null, claimLevel: 'loanable' }) }), true)).toBe('book');
        expect(rowAsk(row([], { hull: hull(1, { mine: true }) }), true)).toBe('book');
        expect(rowAsk(row([], { hull: hull(1, { claimLevel: 'visible' }) }), true)).toBe('ask');
        expect(rowAsk(row([]), false)).toBeNull();
        expect(rowAsk(row([], { hull: hull(1, { archived: { at: null, reason: 'sold' } }) }), true)).toBeNull();
    });

    it('no ask the server would refuse for certain: booked across the window or destroyed; needs work, lent and lapsed cover stay bookable', () => {
        expect(rowAsk(row(['booked']), true)).toBeNull();
        expect(rowAsk(row(['destroyed'], { hull: hull(1, { orgOwned: true, ownerId: null, owner: null }) }), true)).toBeNull();
        expect(rowAsk(row(['needs_work']), true)).toBe('request');
        expect(rowAsk(row(['lent']), true)).toBe('request');
        expect(rowAsk(row(['cover_lapsed'], { hull: hull(1, { mine: true }) }), true)).toBe('book');
    });

    it('a request or hold for the chosen operation marks its hull; another operation does not; a request past its answer-by does not either', () => {
        const now = Date.parse('2026-10-05T00:00:00Z');
        const m = askedForOp([
            bk('a', 'requested'), bk('b', 'held', { userShipId: 2 }), bk('c', 'requested', { userShipId: 3, operation: { visible: true, id: 'other', name: 'Y' } }),
            bk('d', 'requested', { userShipId: 4, requestedUntil: '2026-10-04T00:00:00Z' }),
        ], 'op', now);
        expect([...m.entries()]).toEqual([[1, 'requested'], [2, 'held']]);
        const w = requestedInWindow([bk('a', 'requested'), bk('d', 'requested', { userShipId: 4, requestedUntil: '2026-10-04T00:00:00Z' })], Date.parse('2026-10-10T19:00:00Z'), Date.parse('2026-10-10T22:00:00Z'), now);
        expect([...w]).toEqual([1]);
        expect(isOpenRequest(bk('x', 'requested', { requestedUntil: '2026-10-05T00:00:01Z' }), now)).toBe(true);
        expect(isOpenRequest(bk('x', 'requested', { requestedUntil: '2026-10-05T00:00:00Z' }), now)).toBe(false);
        expect(isOpenRequest(bk('x', 'held'), now)).toBe(false);
    });

    it('an operation longer than a day is read for its first 24 hours, and the words say so; only windows the read accepts are offered', () => {
        const long = { kind: 'op' as const, id: 'x', name: 'LONG HAUL', startsAt: '2026-10-10T20:00:00Z', endsAt: '2026-10-12T20:00:00Z' };
        expect(windowWords(long, () => '')).toBe('the first 24 hours of Op LONG HAUL');
        expect(windowWords({ ...long, endsAt: '2026-10-10T23:00:00Z' }, () => '')).toBe('Op LONG HAUL');
        const now = Date.parse('2026-10-05T12:00:00Z');
        expect(windowReadable(now - 2 * 86_400_000, now)).toBe(false);
        expect(windowReadable(now - 3_600_000, now)).toBe(true);
        expect(windowReadable(now + 59 * 86_400_000, now)).toBe(true);
        expect(windowReadable(now + 61 * 86_400_000, now)).toBe(false);
    });

    it('the hull line carries the crew size (test 4 has no column); the owner gate is not on the line', () => {
        expect(readinessHullLine(row([], { ownerGated: true }))).toBe('RSI Carrack · M. Sovik · pledged · crew 4–6');
        expect(readinessHullLine(row([], { hull: hull(1, { orgOwned: true, owner: null, ownerId: null }) }))).toBe('RSI Carrack · org-owned · crew 4–6');
    });

    it('the window off the page: the next three hours sends nothing (the server judges now); an op asks for its whole span, ≤ 24 h', () => {
        expect(windowParams({ kind: 'next' })).toEqual({});
        // The operation ties the window, so the read can assess crew (test 4).
        expect(windowParams({ kind: 'op', id: 'x', name: 'X', startsAt: '2026-10-10T20:00:00Z', endsAt: '2026-10-10T23:30:00Z' })).toEqual({ from: '2026-10-10T20:00:00.000Z', hours: 4, op: 'x' });
        expect(windowParams({ kind: 'op', id: 'x', name: 'X', startsAt: '2026-10-10T20:00:00Z', endsAt: '2026-10-13T20:00:00Z' }).hours).toBe(24);
        expect(windowParams({ kind: 'time', startsAt: '2026-10-10T20:00:00Z', hours: 3 })).not.toHaveProperty('op');
    });
});

describe('Readiness test 4, crew', () => {
    type Assessed = Extract<FleetReadinessRow['crew'], { state: 'assessed' }>;
    const assessed = (over: Partial<Assessed> = {}): Assessed => ({ state: 'assessed', met: false, seatless: false, open: [], lacking: [], allied: [], ...over });
    const crewRow = (crew: FleetReadinessRow['crew']) => {
        const short = crew.state === 'assessed' && !crew.met;
        return row(short ? ['crew_short'] : [], { crew });
    };

    it('open seats are named by seat (a seat of several says its places), never a figure of merit', () => {
        const r = crewRow(assessed({ open: [{ slotId: 1, label: 'Seat 3 · Medic', open: 1 }, { slotId: 2, label: 'Seat 4 · Turret', open: 1 }, { slotId: 3, label: 'Fighters', open: 3 }] }));
        expect(text(missingParts(r, ctx))).toBe('Five seats open: Seat 3 · Medic, Seat 4 · Turret and Fighters (three places).');
        expect(rowState(r)).toBe('Crew short');
        expect(text(missingParts(crewRow(assessed({ seatless: true })), ctx))).toBe('No seat is planned on it.');
    });

    it('a seated member short of a certificate is named by chip; a stale one "needs review"', () => {
        const r = crewRow(assessed({ lacking: [{ slotId: 1, label: 'Seat 3 · Medic', userId: 7, certificates: [{ id: 5, name: 'Medical II', stale: false }, { id: 6, name: 'Triage', stale: true }] }] }));
        expect(text(missingParts(r, ctx))).toBe('<7> in Seat 3 · Medic needs Medical II, and holds Triage, which needs review.');
    });

    it('allied crew by guest label, "Not assessed: allied crew", even on a clear hull', () => {
        const r = crewRow(assessed({ met: true, allied: [{ slotId: 1, label: 'Seat 2 · Turret', handle: 'Raven', orgCode: 'KSTRL' }] }));
        expect(r.clear).toBe(true);
        expect(crewNotes(r, false)).toBe(true);
        // The guest is a part of its own, never inside the words.
        expect(text(missingParts(r, ctx))).toBe('Nothing missing. [Raven · KSTRL] in Seat 2 · Turret. Not assessed: allied crew.');
        expect(missingParts(r, ctx).some((p) => 'text' in p && p.text.includes('Raven'))).toBe(false);
        expect(crewNotes(crewRow(assessed({ met: true })), false)).toBe(false);
    });

    it('the list says once why crew was not assessed, that it could not be read, or how many hulls it was assessed for', () => {
        const na = (reason: 'no_operation' | 'not_on_operation' | 'op_withheld' | 'academy_off') => crewRow({ state: 'not_assessed', reason });
        expect(crewLine([na('no_operation'), na('no_operation')], 'the next three hours')).toBe('Crew not assessed: no operation chosen.');
        expect(crewLine([na('op_withheld')], 'Op X')).toBe('Crew not assessed: the operation is withheld from you.');
        expect(crewLine([na('academy_off')], 'Op X')).toBe('Crew not assessed: the Academy is off.');
        // Open seats counted with the Academy off, and the line says the certificates were not looked at.
        const counted = crewRow({ state: 'assessed', met: true, seatless: false, open: [], lacking: [], allied: [], certificatesUnchecked: true });
        expect(crewLine([counted, counted], 'Op X')).toBe('Crew assessed for the two hulls on Op X. Certificates not checked: the Academy is off.');
        expect(crewLine([crewRow({ state: 'assessed', met: true, seatless: false, open: [], lacking: [], allied: [] })], 'Op X')).toBe('Crew assessed for the one hull on Op X.');
        expect(crewLine([na('not_on_operation')], 'Op X')).toBe('Crew not assessed: no hull is on Op X.');
        expect(crewLine([crewRow({ state: 'unavailable' })], 'Op X')).toBe("Couldn't read the crew.");
        expect(crewLine([crewRow(assessed()), crewRow(assessed()), na('not_on_operation')], 'Op X')).toBe('Crew assessed for the two hulls on Op X.');
        expect(crewLine([crewRow(assessed()), crewRow({ state: 'unavailable' })], 'Op X')).toBe("Crew assessed for the one hull on Op X. Couldn't read the crew of one other.");
        expect(crewLine([], 'Op X')).toBeNull();
        // Operations switched off is said as it is, never as a withholding.
        expect(crewLine([crewRow({ state: 'not_assessed', reason: 'operations_off' })], 'Op X')).toBe('Crew not assessed: Operations is off.');
    });

    it('a cut operation\'s crew line names the operation, never "the hulls on the first 24 hours of" it', () => {
        const long = { kind: 'op' as const, id: 'x', name: 'LONG HAUL', startsAt: '2026-10-10T20:00:00Z', endsAt: '2026-10-12T20:00:00Z' };
        const two = [crewRow(assessed()), crewRow(assessed())];
        expect(crewLine(two, crewWindowWords(long, () => ''))).toBe('Crew assessed for the two hulls on Op LONG HAUL.');
        expect(crewLine([crewRow({ state: 'not_assessed', reason: 'not_on_operation' })], crewWindowWords(long, () => ''))).toBe('Crew not assessed: no hull is on Op LONG HAUL.');
        expect(crewWindowWords({ ...long, endsAt: '2026-10-10T23:00:00Z' }, () => '')).toBe('Op LONG HAUL');
        expect(crewWindowWords({ kind: 'next' }, () => '')).toBe('the next three hours');
    });

    it('In a mixed list a hull whose crew could not be read says so on its row', () => {
        const r = crewRow({ state: 'unavailable' });
        expect(crewNotes(r, true)).toBe(true);
        expect(text(missingParts(r, { ...ctx, crewRows: true }))).toBe("Nothing missing. Couldn't read its crew.");
        expect(crewNotes(r, false)).toBe(false);
    });
});

describe('Bookings arithmetic (1h)', () => {
    it('the local week is covered by one calendar read, or two when it does not start on a UTC midnight', () => {
        const ws = weekStartOf(Date.parse('2026-10-08T12:00:00Z'));
        expect(ws.getDay()).toBe(1);
        const froms = calendarFroms(ws);
        expect(froms.length).toBe(ws.getTimezoneOffset() === 0 ? 1 : 2);
        expect(calendarFroms(new Date(Date.parse('2026-10-05T00:00:00Z')))).toEqual(['2026-10-05']);
        expect(calendarFroms(new Date(Date.parse('2026-10-04T22:00:00Z')))).toEqual(['2026-10-04', '2026-10-11']);
    });

    it('a booking fills the days it touches; declined, lapsed, cancelled and released are off the grid', () => {
        const c = dayCover('2026-10-10T20:00:00', '2026-10-10T23:00:00');
        expect(new Date(c.startsAt).getHours()).toBe(0);
        expect(Date.parse(c.endsAt) - Date.parse(c.startsAt)).toBe(86_400_000);
        for (const s of ['declined', 'lapsed', 'cancelled', 'released'] as const) expect(bookingBlock(bk('x', s), 0)).toBeNull();
        // The block says the operation only; the time rides in its spoken words.
        expect(bookingBlock(bk('x', 'requested'), 0)?.label).toBe('RUSTED CROWN');
        expect(bookingBlock(bk('x', 'held'), 0, () => '20:00')).toMatchObject({ label: 'RUSTED CROWN', words: 'RUSTED CROWN, 20:00' });
        // A request past its answer-by is off the grid before the clock sweeps it.
        expect(bookingBlock(bk('x', 'requested', { requestedUntil: '2026-10-04T00:00:00Z' }), Date.parse('2026-10-05T00:00:00Z'))).toBeNull();
        // A lent hull with no hold in the week (a carried loan) is on loan across it.
        expect(weekBlocks([hull(1, { lentOut: true })], [], new Date('2026-10-05T00:00:00Z'), 0).map((b) => [b.label, b.state])).toEqual([['On loan', 'loan']]);
        // A loan's hold reads "On loan" over its days and opens nothing (never a booking dialog, never the borrower).
        const hold = bk('h1', 'held', { holderKind: 'loan', operation: null, startsAt: '2026-10-06T10:00:00Z', endsAt: '2026-10-08T10:00:00Z' });
        expect(bookingBlock(hold, 0)).toMatchObject({ label: 'On loan', words: 'On loan', state: 'loan', booking: null });
        const week = new Date('2026-10-05T00:00:00');
        const before = Date.parse('2026-10-07T00:00:00Z');
        expect(weekBlocks([hull(1, { lentOut: true })], [hold], week, before).map((b) => [b.key, b.state])).toEqual([['h1', 'loan']]);
        // Overdue: the hold has ended and the hull is still out, so it runs on to the week's end.
        const after = Date.parse('2026-10-09T12:00:00Z');
        const blocks = weekBlocks([hull(1, { lentOut: true })], [hold], week, after);
        const late = blocks.find((b) => b.key === 'h1-overdue') as (typeof blocks)[number];
        expect(late.endsAt).toBe(new Date('2026-10-12T00:00:00').toISOString());
        // ...drawn as overdue from the hold's end, never like a current loan; the hold's own days stay "On loan".
        const own = blocks.find((b) => b.key === 'h1') as (typeof blocks)[number];
        expect({ label: late.label, words: late.words, state: late.state, from: late.startsAt }).toEqual({ label: 'Overdue', words: 'On loan and overdue', state: 'loan', from: own.endsAt });
        expect(own.label).toBe('On loan');
        // Before its end it is a current loan only.
        expect(weekBlocks([hull(1, { lentOut: true })], [hold], week, before).map((b) => b.label)).toEqual(['On loan']);
        // A hold that ended in an earlier week: the overdue block covers this week from its start.
        const next = new Date('2026-10-12T00:00:00');
        const later = Date.parse('2026-10-13T12:00:00Z');
        expect(weekBlocks([hull(1, { lentOut: true })], [hold], next, later).map((b) => [b.key, b.label, b.startsAt])).toEqual([['h1-overdue', 'Overdue', next.toISOString()]]);
        // Browsing back to a past week after the due date (the hull still out now): overdue across it, never "On loan".
        const muchLater = Date.parse('2026-10-28T12:00:00Z');
        expect(weekBlocks([hull(1, { lentOut: true })], [hold], next, muchLater).map((b) => [b.key, b.label, b.startsAt])).toEqual([['h1-overdue', 'Overdue', next.toISOString()]]);
        expect(opLabel(bk('x', 'held'))).toBe('Op RUSTED CROWN');
        expect(opLabel(bk('x', 'held', { operation: { visible: false } }))).toBe('Another operation');
        expect(bookingBlock(bk('x', 'held', { holderKind: 'owner_reserved', operation: null }), 0)).toMatchObject({ state: 'reserved', label: 'Owner reserved' });
        // Live while the operation holds it now (PULSE); a request never pulses.
        const live = Date.parse('2026-10-10T21:00:00Z');
        expect(bookingBlock(bk('x', 'held'), live)?.live).toBe(true);
        expect(bookingBlock(bk('x', 'requested'), live)?.live).toBe(false);
    });

    it('rows with something this week come first, soonest first; the waiting list leads with the viewer’s own to answer, then the soonest to lapse', () => {
        const blocks = [{ key: 'a', row: '2', startsAt: '2026-10-08T00:00:00Z', endsAt: '', label: '', words: '', state: 'held' as const, booking: null, live: false }];
        expect(rowOrder([hull(1, { name: 'A' }), hull(2, { name: 'B' })], blocks).map((x) => x.id)).toEqual([2, 1]);
        const w = waitingRequests([
            bk('late', 'requested', { requestedUntil: '2026-10-09T00:00:00Z' }),
            bk('soon', 'requested', { requestedUntil: '2026-10-07T00:00:00Z' }),
            bk('mine', 'requested', { requestedUntil: '2026-10-09T00:00:00Z', mineToAnswer: true }),
            bk('gone', 'requested', { requestedUntil: '2026-10-01T00:00:00Z' }),
            bk('held', 'held'),
        ], Date.parse('2026-10-05T00:00:00Z'));
        expect(w.map((b) => b.id)).toEqual(['mine', 'soon', 'late']);
    });

    it('ending a booking from the page needs fleet:manage_own, then fleet staff or its maker', () => {
        const has = (perms: string[]) => (p: string) => perms.includes(p);
        expect(mayEnd(bk('x', 'requested'), 1, has(['fleet:manage']))).toBe(false);
        expect(mayEnd(bk('x', 'requested'), 1, has(['fleet:manage_own', 'fleet:manage']))).toBe(true);
        expect(mayEnd(bk('x', 'requested', { createdBy: 9 }), 1, has(['fleet:manage_own']))).toBe(false);
        expect(mayEnd(bk('x', 'requested', { createdBy: 1 }), 1, has(['fleet:manage_own']))).toBe(true);
    });
});

describe('Maintenance words (1k)', () => {
    it('four condition cards with exact counts; an unread block draws no figure', () => {
        expect(conditionCells({ status: 'ok', flyable: 22, needsWork: 6, inRepair: 2, destroyed: 1 }).map((c) => c.value)).toEqual([22, 6, 2, 1]);
        expect(conditionCells({ status: 'unavailable' }).map((c) => c.value)).toEqual([null, null, null, null]);
        expect(toldWords(0, false)).toBeNull();
        expect(toldWords(1, false)).toBe('Owner told once');
        expect(toldWords(2, true)).toBe('Fleet staff told twice');
    });

    it('the head says what needs the viewer; no shared hull is the empty state; an unread history is unknown, not "none"', () => {
        const cover = { status: 'ok' as const, lti: 0, lapsingSoon: [], lapsed: [hull(9)], notRecorded: 0 };
        const view = (c: Parameters<typeof conditionCells>[0]) => ({ conditions: c, needsWork: { status: 'ok' as const, rows: [] }, cover });
        expect(maintenanceSummary(view({ status: 'ok', flyable: 22, needsWork: 3, inRepair: 1, destroyed: 0 }))).toBe('3 need work · 1 in repair · 1 cover lapsed');
        expect(maintenanceSummary(view({ status: 'ok', flyable: 22, needsWork: 1, inRepair: 0, destroyed: 0 }))).toBe('1 needs work · 1 cover lapsed');
        expect(maintenanceEmpty(view({ status: 'ok', flyable: 0, needsWork: 0, inRepair: 0, destroyed: 0 }))).toBe(true);
        expect(maintenanceEmpty(view({ status: 'unavailable' }))).toBe(false);
        const rows = needsWorkRows({ status: 'ok', rows: [hull(1), hull(2), hull(3)], marks: [{ userShipId: 1, at: '2026-09-01T00:00:00Z', actorId: 5 }], marksUnread: [2] });
        expect(rows.map((r) => [r.hull.id, !!r.mark, r.unread])).toEqual([[1, true, false], [2, false, true], [3, false, false]]);
        // Needs work leads; only it and In repair narrow the list.
        expect(conditionCells({ status: 'ok', flyable: 1, needsWork: 1, inRepair: 0, destroyed: 0 }).map((c) => [c.key, !!c.focal, c.selectable !== false]))
            .toEqual([['flyable', false, false], ['needs_work', true, true], ['in_repair', false, true], ['destroyed', false, false]]);
    });
});
