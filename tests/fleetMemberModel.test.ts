// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { formatAddress, linkTargetView, parseAddress } from '../lib/addressable';
import { canOpenView } from '../lib/viewGates';
import { ageWords, committedThisWeek, eventSentence, hullNext, hullTitle, modelLine, opLabel, retireConfirmName, RUNG, shortName, sortByNeed } from '../components/views/fleet/fleetModel';
import { CLAIM_HISTORY_LABELS, CLAIM_LEVELS, VISIBILITY_NAMES, storedVisibility } from '../lib/fleet/claim';
import { fleetLanding, resolveFleetPage } from '../components/views/fleet/shell/fleetPages';
import type { FleetBookingView, FleetHull } from '../types';

// =============================================================================
// Fleet's address, its destinations' gates and the member pages' words (pure)
// =============================================================================

const ship = { id: 1, name: 'Carrack', manufacturer: 'RSI', role: 'Exploration', career: null, size: 'Large', crewMin: 4, crewMax: 6, cargoCapacity: 456, imageUrl: null };
const hull = (over: Partial<FleetHull> = {}): FleetHull => ({
    id: 1, ownerId: 3, owner: { id: 3, name: 'Mira Sovik', avatarUrl: null }, orgOwned: false, mine: true, ship, name: null, claimLevel: 'visible',
    condition: 'flyable', berthId: null, coverUntil: null, coverLti: false, lentOut: false, inStorage: false, isPrimary: false,
    capability: 'search_recovery', size: 'large', archived: null, createdAt: null, ...over,
});
const booking = (over: Partial<FleetBookingView>): FleetBookingView => ({
    id: 'b', userShipId: 1, state: 'held', holderKind: 'operation', startsAt: '2026-10-10T20:00:00Z', endsAt: '2026-10-10T23:00:00Z', requestedUntil: null,
    operation: { visible: true, id: 'op', name: 'RUSTED CROWN' }, mineToAnswer: false, createdBy: 1, ...over,
});
const ctx = (ahead: FleetBookingView[] = []) => ({ todayIso: '2026-10-05', nowMs: Date.parse('2026-10-05T12:00:00Z'), ahead, when: (i: string) => i.slice(5, 16) });

describe('the address: ?view=fleet&hull=<id> and ?view=fleet&page=…', () => {
    it('a hull round-trips and opens the Fleet view', () => {
        const a = parseAddress('?view=fleet&hull=1184');
        expect(a).toEqual({ view: 'fleet', entity: { kind: 'hull', id: '1184' } });
        expect(formatAddress('/', a)).toBe('/?view=fleet&hull=1184');
        expect(linkTargetView('?view=fleet&hull=1184', 3)).toBe('fleet');
    });
    it('a malformed hull id never becomes a read', () => {
        for (const bad of ['0', '-1', '01', 'abc', '12345678901', '1;drop']) expect(parseAddress(`?view=fleet&hull=${bad}`).entity).toBeUndefined();
    });
    it('a destination is written only when one was named; an unknown page is ignored', () => {
        expect(formatAddress('/', parseAddress('?view=fleet&page=hulls'))).toBe('/?view=fleet&page=hulls');
        expect(formatAddress('/', parseAddress('?view=fleet&page=overview'))).toBe('/?view=fleet&page=overview');
        expect(formatAddress('/', parseAddress('?view=fleet'))).toBe('/?view=fleet');
        expect(parseAddress('?view=fleet&page=hack').fleetPage).toBeUndefined();
        // `page` belongs to Fleet here only: Finances' and the console's pages are not read as Fleet's.
        expect(parseAddress('?view=finances&page=setup').fleetPage).toBeUndefined();
    });
    it('the view gate: any fleet permission opens Fleet, a Client never does, an off module never does', () => {
        const gate = (perms: string[], isClient = false, on = true) => canOpenView('fleet', {
            hasPermission: (p) => perms.includes(p), isClient, governmentsEnabled: false, features: { fleet: { enabled: on } },
        });
        expect(gate(['fleet:manage_own'])).toBe(true);
        expect(gate(['fleet:view'])).toBe(true);
        expect(gate(['fleet:manage'])).toBe(true);
        expect(gate([])).toBe(false);
        expect(gate(['fleet:manage_own', 'fleet:view', 'fleet:manage'], true)).toBe(false);
        expect(gate(['fleet:view'], false, false)).toBe(false);
    });
});

describe('destinations and landings (1a)', () => {
    const has = (perms: string[]) => (p: string) => perms.includes(p);
    it('Fleet staff land on the Overview, a member on My hangar, a viewer on Hulls, anyone else nowhere', () => {
        expect(fleetLanding(has(['fleet:manage', 'fleet:manage_own', 'fleet:view']))).toBe('overview');
        expect(fleetLanding(has(['fleet:manage']))).toBe('overview');
        expect(fleetLanding(has(['fleet:manage_own', 'fleet:view']))).toBe('hangar');
        expect(fleetLanding(has(['fleet:view']))).toBe('hulls');
        expect(fleetLanding(has([]))).toBeNull();
    });
    it('a page the viewer cannot open resolves to their landing', () => {
        expect(resolveFleetPage('setup', has(['fleet:manage_own', 'fleet:view']))).toBe('hangar');
        expect(resolveFleetPage('register', has(['fleet:view']))).toBe('hulls');
        expect(resolveFleetPage('setup', has(['fleet:manage']))).toBe('setup');
    });
    it('the staff pages (Overview, Bookings, Setup) open for fleet:manage alone; an address naming one lands a member on My hangar', () => {
        const staff = has(['fleet:manage', 'fleet:manage_own', 'fleet:view']);
        for (const p of ['overview', 'bookings', 'setup'] as const) {
            expect(resolveFleetPage(p, staff), p).toBe(p);
            expect(resolveFleetPage(p, has(['fleet:manage_own', 'fleet:view'])), p).toBe('hangar');
            expect(resolveFleetPage(p, has(['fleet:view'])), p).toBe('hulls');
        }
    });
});

describe('the member pages’ words', () => {
    it('a hull goes by its name, else its model; someone else’s unnamed hull carries its owner', () => {
        expect(hullTitle(hull({ name: 'ALBATROSS' }))).toBe('ALBATROSS');
        expect(hullTitle(hull())).toBe('Carrack');
        expect(hullTitle(hull({ mine: false }))).toBe('Carrack (M. Sovik)');
        expect(hullTitle(hull({ mine: false, orgOwned: true, owner: null, ownerId: null }))).toBe('Carrack');
        expect(shortName('Mira')).toBe('Mira');
    });
    it('the model line: maker and model, role, crew; size and cargo when asked', () => {
        expect(modelLine(ship)).toBe('RSI Carrack · exploration · crew 4–6');
        expect(modelLine(ship, { size: true, cargo: true })).toBe('RSI Carrack · large · exploration · crew 4–6 · 456 SCU');
        expect(modelLine(null)).toBe('Model not in the catalogue');
    });
    it('Visibility has one set of names, each one plain word with one short line, on every screen', () => {
        expect(CLAIM_LEVELS.map((l) => VISIBILITY_NAMES[l])).toEqual(['Private', 'Visible', 'Pledged', 'Loanable']);
        for (const l of CLAIM_LEVELS) {
            expect(RUNG[l].label, l).toBe(VISIBILITY_NAMES[l]);
            expect(RUNG[l].line, l).not.toMatch(/—/);
            expect(RUNG[l].line.length, l).toBeLessThanOrEqual(80);
        }
        // What is easy to miss about a level stays said: a Private hull is still counted, and Loanable shares the loadout notes.
        expect(RUNG.private.line).toMatch(/counted/i);
        expect(RUNG.loanable.line).toMatch(/loadout notes/i);
    });
    it('history stored with the old names reads with the names on screen, for every level', () => {
        for (const l of CLAIM_LEVELS) expect(storedVisibility(CLAIM_HISTORY_LABELS[l]), l).toBe(VISIBILITY_NAMES[l]);
        expect(storedVisibility('Something else')).toBe('Something else');
    });
    it('NEXT: a request to answer first, then lapsed cover, not flyable, lent, cover lapsing, booked, storage, free', () => {
        const ask = booking({ state: 'requested', mineToAnswer: true });
        expect(hullNext(hull(), ctx([ask])).rank).toBe(0);
        expect(hullNext(hull({ coverUntil: '2026-10-01' }), ctx()).text).toBe('Cover lapsed 1 Oct');
        // The condition chip and the berth’s Lent out already say these: NEXT names what comes next in time.
        expect(hullNext(hull({ condition: 'needs_work' }), ctx())).toMatchObject({ rank: 2, text: 'Free' });
        expect(hullNext(hull({ lentOut: true }), ctx([booking({})]))).toMatchObject({ rank: 3, text: '10-10T20:00 · RUSTED CROWN' });
        expect(hullNext(hull({ coverUntil: '2026-10-14' }), ctx()).text).toBe('Cover lapses 14 Oct (in 9d)');
        expect(hullNext(hull(), ctx([booking({})])).text).toBe('10-10T20:00 · RUSTED CROWN');
        expect(hullNext(hull(), ctx([booking({ operation: { visible: false } })])).text).toMatch(/Another operation$/);
        expect(hullNext(hull({ inStorage: true }), ctx())).toMatchObject({ rank: 6, text: 'Free' });
        expect(hullNext(hull(), ctx()).text).toBe('Free');
    });
    it('A hull out on loan says when it is due back, overdue flagged; never "Free" and never an operation', () => {
        const loans = new Map([
            [1, { dueAt: '2026-10-08T20:00:00Z', state: 'out' as const, daysOverdue: 0 }],
            [2, { dueAt: '2026-10-03T20:00:00Z', state: 'overdue' as const, daysOverdue: 2 }],
            [3, { dueAt: null, state: 'out' as const, daysOverdue: 0 }],
        ]);
        const on = { ...ctx(), loans, day: (i: string) => i.slice(5, 10) };
        expect(hullNext(hull({ id: 1, lentOut: true }), on)).toMatchObject({ rank: 3, tone: 'ink', text: 'Due back 10-08' });
        expect(hullNext(hull({ id: 2, lentOut: true }), on)).toMatchObject({ rank: 3, tone: 'warn', text: 'Due back 10-03 · 2 days overdue' });
        expect(hullNext(hull({ id: 3, lentOut: true }), on).text).toBe('On loan, no due date');
        // A loan's hold that reaches a row is "On loan", never "Another operation".
        expect(opLabel(booking({ holderKind: 'loan', operation: null }))).toBe('On loan');
    });
    it('With the bookings unread, NEXT is "Not loaded" (never "Free") and the order skips the booking keys', () => {
        const ask = booking({ state: 'requested', mineToAnswer: true });
        const off = { ...ctx([ask]), aheadOk: false };
        expect(hullNext(hull(), off)).toMatchObject({ rank: 7, tone: 'mute', text: 'Not loaded' });
        expect(hullNext(hull({ condition: 'needs_work' }), off)).toMatchObject({ rank: 2, text: 'Not loaded' });
        expect(hullNext(hull({ coverUntil: '2026-10-01' }), off).text).toBe('Cover lapsed 1 Oct');
    });
    it('sorted by what needs the owner; retired hulls apart', () => {
        const rows = [hull({ id: 1, name: 'B' }), hull({ id: 2, name: 'A', condition: 'needs_work' }), hull({ id: 3, name: 'C', archived: { at: null, reason: 'sold' } })];
        const s = sortByNeed(rows, ctx());
        expect(s.live.map((r) => r.hull.id)).toEqual([2, 1]);
        expect(s.retired.map((r) => r.id)).toEqual([3]);
    });
    it('committed this week: the next seven days, and every request to answer', () => {
        const now = Date.parse('2026-10-05T12:00:00Z');
        const soon = booking({ id: 's' });
        const far = booking({ id: 'f', startsAt: '2026-10-20T20:00:00Z', endsAt: '2026-10-20T23:00:00Z' });
        const ask = booking({ id: 'a', state: 'requested', mineToAnswer: true, startsAt: '2026-10-25T20:00:00Z', endsAt: '2026-10-25T23:00:00Z' });
        expect(committedThisWeek([soon, far, ask], now).map((b) => b.id)).toEqual(['a', 's']);
    });
    it('history lines in plain words, an operation the viewer cannot read never named', () => {
        const ev = (kind: string, from: string | null, to: string | null, operation: FleetBookingView['operation'] = null) =>
            ({ id: 1, kind, fromLabel: from, toLabel: to, actorId: 3, operation, createdAt: '' }) as never;
        expect(eventSentence(ev('claim', 'Visible', 'Pledge'))).toBe('Visibility set to Pledged (was Visible)');
        expect(eventSentence(ev('condition', 'Flyable', 'Needs work'))).toBe('Marked needs work');
        expect(eventSentence(ev('condition', 'Needs work', 'Flyable'))).toBe('Marked flyable');
        expect(eventSentence(ev('berth', null, 'Area18 · Hangar A'))).toBe('Moved to Area18 · Hangar A');
        expect(eventSentence(ev('flown', null, null, { visible: true, id: 'o', name: 'TIDE LINE' }))).toBe('Flew Op TIDE LINE');
        expect(eventSentence(ev('flown', null, null, { visible: false }))).toBe('Flew another operation');
        expect(eventSentence(ev('lent', 'Here', 'Lent out'))).toBe('Marked lent out');
        expect(eventSentence(ev('cover', 'LTI', 'Not recorded'))).toBe('Cover cleared');
        // The loan, repair and claim lines, from the labels 039's functions and the writers record (name-free).
        expect(eventSentence(ev('loan', 'Here', 'Lent'))).toBe('Lent out');
        expect(eventSentence(ev('loan', 'Here', 'Lent out'))).toBe('Marked lent out');
        expect(eventSentence(ev('loan', 'Lent', 'Borrower recorded'))).toBe('Borrower recorded');
        expect(eventSentence(ev('loan', 'Lent', 'Extended'))).toBe('Loan extended');
        expect(eventSentence(ev('loan', 'Lent', 'Returned'))).toBe('Returned from loan');
        expect(eventSentence(ev('loan', 'Lent', 'Returned · needs work'))).toBe('Returned, needs work');
        expect(eventSentence(ev('loan', 'Lent', 'Not returned'))).toBe('Not returned from loan');
        expect(eventSentence(ev('loan', 'Lent', 'Retired'))).toBe('Loan ended: ship retired');
        expect(eventSentence(ev('repair', null, 'Repair raised'))).toBe('Repair raised');
        expect(eventSentence(ev('insurance', null, 'Claim open'))).toBe('Insurance claim opened');
        expect(eventSentence(ev('insurance', null, 'Claim settled'))).toBe('Insurance claim settled');
        expect(eventSentence(ev('insurance', null, 'Claim cleared'))).toBe('Insurance claim cleared');
        // A label the screen does not know is never echoed raw.
        expect(eventSentence(ev('loan', 'Lent', 'Something new'))).toBe('Loan changed');
    });
    it('the history’s age column: relative, short', () => {
        const now = Date.parse('2026-10-05T12:00:00Z');
        expect(ageWords('2026-10-05T08:00:00Z', now)).toBe('Today');
        expect(ageWords('2026-10-04T08:00:00Z', now)).toBe('Yesterday');
        expect(ageWords('2026-09-29T12:00:00Z', now)).toBe('6 days ago');
        expect(ageWords('2026-09-14T12:00:00Z', now)).toBe('3 weeks ago');
        expect(ageWords('2026-02-05T12:00:00Z', now)).toBe('8 months ago');
    });
    it('retire asks for the words the server checks (hullLabelOf): the trimmed name, else the model, else "your ship"', () => {
        expect(retireConfirmName({ name: '  ALBATROSS ', ship })).toBe('ALBATROSS');
        expect(retireConfirmName({ name: null, ship })).toBe('Carrack');
        expect(retireConfirmName({ name: '   ', ship: null })).toBe('your ship');
        expect(retireConfirmName({ name: null, ship: null })).toBe('your ship');
    });
});
