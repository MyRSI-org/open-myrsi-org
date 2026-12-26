// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { OperationStatus, type HydratedOperation } from '../types';
import {
    DEBRIEF_COPY, abilitiesOf, agoWords, auecOf, canCompleteAction, canRemoveEntry, clockWords, contributedWords, daysLeftWords, debriefHeadline,
    debriefTiles, debriefWindowOf, foldMarkedRows, ledgerOf, lockStateOf, markedOnPageOne, paragraphWithoutSeats, payoutsOf, pickedFirst, picksFor, seatLogStateOf, shareOf,
    sharesAddUp, suggestionsFor, whatHappenedText,
    type DebriefViewer,
} from '../components/views/operations/debrief/debriefModel';
import { pickOperationsConfig } from '../contexts/OperationsContext';
import { debriefFacts, whatHappened } from '../lib/operations/debriefFacts';

// =============================================================================
// The debrief's words and numbers (debriefModel), pure
// =============================================================================
// What the debrief and the payout side draw, worked out without React: the seat log's states
// (unreadable is never zeros), the lock (the shared rule on the viewer's clock OR the server's
// verdict), the chips lifted from the log, the ledger sorted by the six words with the columns as the
// totals, the ONE split and the paid mirror, and who may do what (hide, never grey).

const MIN = 60_000;
const DAY = 1440 * MIN;
const NOW = Date.parse('2026-10-03T12:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString();

type Participant = HydratedOperation['participants'][number];
const person = (id: number, name: string, org = 'org-host', over: Partial<Participant> = {}): Participant => ({
    userId: id, user: { id, name, organizationId: org } as Participant['user'], timeJoined: iso(NOW - 300 * MIN), isReady: false, ...over,
});

function op(over: Partial<HydratedOperation> = {}): HydratedOperation {
    return {
        id: 'op-1', name: 'Thresher', ownerId: 1, organizationId: 'org-host', status: OperationStatus.Concluded,
        tracksUec: true, totalUec: 1000, totalCosts: 200, payoutMode: 'equal',
        activeStartTime: iso(NOW - 130 * MIN), activeEndTime: iso(NOW - 12 * MIN), debriefLocksAt: iso(NOW + 14 * DAY - 12 * MIN),
        settleReadyAt: iso(NOW - 12 * MIN), settledAt: null, viewer: { staff: true, deputy: false, onRoster: true },
        participants: [person(1, 'Rhea'), person(2, 'Kael')], log: [], aarEntries: [], isJoint: false, commsPlan: [],
        ...over,
    } as HydratedOperation;
}

const facts = { ranMinutes: 118, tookASeat: 13, neverSeated: 1, late: 1, phasesDone: 4, phasesTotal: 4, paragraph: 'p' };
const debrief = (over: Partial<NonNullable<HydratedOperation['debrief']>> = {}) => ({
    locksAt: iso(NOW + 14 * DAY), locked: false, logged: true, vouched: true, facts, whoFlew: [], neverSeated: [], ...over,
});

describe('words for time', () => {
    it('clocks, ago and days left', () => {
        expect([clockWords(118), clockWords(0), clockWords(65), clockWords(null), clockWords(-1)]).toEqual(['1:58', '0:00', '1:05', '·', '·']);
        expect(agoWords(iso(NOW - 30_000), NOW)).toBe('just now');
        expect(agoWords(iso(NOW - 12 * MIN), NOW)).toBe('12m ago');
        expect(agoWords(iso(NOW - 3 * 60 * MIN), NOW)).toBe('3h ago');
        expect(agoWords(iso(NOW - 4 * DAY), NOW)).toBe('4d ago');
        expect(agoWords(iso(NOW - 40 * DAY), NOW)).toBeNull();
        expect(daysLeftWords(iso(NOW + 14 * DAY), NOW)).toBe('14 days');
        expect(daysLeftWords(iso(NOW + 1.5 * DAY), NOW)).toBe('2 days');
        expect(daysLeftWords(iso(NOW + DAY), NOW)).toBe('1 day');
        expect(daysLeftWords(iso(NOW + 3 * 60 * MIN), NOW)).toBe('today');
        expect(daysLeftWords(iso(NOW - MIN), NOW)).toBeNull();
    });
});

describe('the seat log states (what could not be read is never a zero)', () => {
    it('reading, unavailable, closed before v16, empty and logged', () => {
        expect(seatLogStateOf(op())).toBe('reading');
        expect(seatLogStateOf(op({ debrief: debrief({ facts: null, logged: false, vouched: false }) }))).toBe('unavailable');
        expect(seatLogStateOf(op({ debrief: debrief({ logged: false, vouched: false }), debriefLocksAt: null }))).toBe('not_logged');
        expect(seatLogStateOf(op({ debrief: debrief({ logged: false, vouched: true }) }))).toBe('empty');
        expect(seatLogStateOf(op({ debrief: debrief() }))).toBe('logged');
    });

    it('tiles: none when the log is unreadable; the seat counts are the glyph before v16, never a zero', () => {
        expect(debriefTiles(op({ debrief: debrief({ facts: null, logged: false }) }))).toBeNull();
        expect(debriefTiles(op({ debrief: debrief() }))?.map((t) => t.value)).toEqual(['1:58', '13', '1', '4/4']);
        const before = debriefTiles(op({ debrief: debrief({ logged: false, facts: { ...facts, tookASeat: 0, neverSeated: 2 } }), debriefLocksAt: null }));
        expect(before?.map((t) => t.value)).toEqual(['1:58', '·', '·', '4/4']);
    });

    it('the headline says only what it knows', () => {
        const fmtDate = (s: string) => `D(${s.slice(0, 10)})`;
        const o = op({ debrief: debrief() });
        const lock = lockStateOf(o, NOW);
        expect(debriefHeadline({ closedAt: o.activeEndTime, debrief: o.debrief, seatLog: 'logged', lock, now: NOW, formatDate: fmtDate }))
            .toEqual(['Closed 12m ago', 'ran 1h 58m', '13 took a seat', `locks ${fmtDate(lock.locksAt as string)} (14 days)`]);
        const unreadable = op({ debrief: debrief({ facts: null, logged: false }) });
        expect(debriefHeadline({ closedAt: unreadable.activeEndTime, debrief: unreadable.debrief, seatLog: 'unavailable', lock, now: NOW, formatDate: fmtDate }).join(' · '))
            .not.toMatch(/took a seat|ran /);
    });
});

describe('the lock', () => {
    it('the shared rule on the viewer\'s clock, or the server\'s verdict — whichever says locked', () => {
        expect(lockStateOf(op(), NOW).locked).toBe(false);
        expect(lockStateOf(op(), NOW + 15 * DAY).locked).toBe(true);
        expect(lockStateOf(op({ debrief: debrief({ locked: true }) }), NOW).locked).toBe(true);
        expect(lockStateOf(op({ debriefLocksAt: null, activeEndTime: iso(NOW - 20 * DAY) }), NOW).locked).toBe(true);
        // Not concluded: no lock.
        expect(lockStateOf(op({ status: OperationStatus.Active }), NOW)).toEqual({ locksAt: null, locked: false });
    });
});

describe('the chips lifted from the log', () => {
    const log = [
        { id: 3, entryType: 'NOTE', logEntry: 'Medical held station under fire', createdAt: iso(NOW - 40 * MIN) },
        { id: 1, entryType: 'NOTE', logEntry: 'Ready call cleared in 35s', createdAt: iso(NOW - 100 * MIN) },
        { id: 2, entryType: 'NOTE', logEntry: 'Phase completed — auto-marked 2 tasks as Completed.', createdAt: iso(NOW - 90 * MIN) },
        { id: 7, entryType: 'NOTE', logEntry: 'Phase completed. Auto-marked 1 task(s) as Completed.', createdAt: iso(NOW - 85 * MIN) },
        { id: 4, entryType: 'ALERT', logEntry: 'Operations Alert: Lifeline had no escort', createdAt: iso(NOW - 80 * MIN) },
        { id: 5, entryType: 'EAM', logEntry: 'Emergency message from Rhea: hold', createdAt: iso(NOW - 70 * MIN) },
        { id: 6, entryType: 'UEC_DEPOSIT', logEntry: 'deposit', createdAt: iso(NOW - 60 * MIN) },
    ];

    it('keep doing: the members\' own posts, oldest first, never the system\'s phase notes', () => {
        expect(suggestionsFor('sustain', op({ log }))).toEqual(['Ready call cleared in 35s', 'Medical held station under fire']);
    });

    it('Alerts and emergency messages, then the seat log\'s facts (only when it was logged)', () => {
        expect(suggestionsFor('improve', op({ log, debrief: debrief() }))).toEqual([
            'Lifeline had no escort', 'Emergency message from Rhea: hold', DEBRIEF_COPY.neverSeatedChip(1), DEBRIEF_COPY.lateChip(1),
        ]);
        // Closed before v16: no seat facts are offered.
        expect(suggestionsFor('improve', op({ log, debrief: debrief({ logged: false }), debriefLocksAt: null }))).toEqual(['Lifeline had no escort', 'Emergency message from Rhea: hold']);
    });

    it('a picked chip carries its entry; an entry in the commander\'s own words is kept apart', () => {
        const aarEntries = [
            { id: 9, operationId: 'op-1', authorId: 1, category: 'sustain', content: 'Ready call cleared in 35s', upvotes: 0, createdAt: iso(NOW) },
            { id: 10, operationId: 'op-1', authorId: 1, category: 'sustain', content: 'Escort discipline won it', upvotes: 0, createdAt: iso(NOW) },
            { id: 11, operationId: 'op-1', authorId: 2, category: 'observation', content: 'Ready call cleared in 35s', upvotes: 0, createdAt: iso(NOW) },
        ] as HydratedOperation['aarEntries'];
        const picks = picksFor('sustain', op({ log, aarEntries }));
        expect(picks.chips).toEqual([{ text: 'Ready call cleared in 35s', entryId: 9 }, { text: 'Medical held station under fire', entryId: null }]);
        expect(picks.ownWords.map((e) => e.id)).toEqual([10]);
    });
});

describe('the ledger: sorted by the log, totalled by the columns', () => {
    it('take lines, costs by the six words, and what the log does not cover', () => {
        const log = [
            { id: 1, entryType: 'UEC_DEPOSIT', logEntry: 'X deposited 600 aUEC. Reason: Salvage sold', uecAmount: 600, createdAt: iso(NOW - 50 * MIN) },
            { id: 2, entryType: 'UEC_COST', logEntry: 'c', uecAmount: 50, costCategory: 'fuel', createdAt: iso(NOW - 40 * MIN) },
            { id: 3, entryType: 'UEC_COST', logEntry: 'c', uecAmount: 70, costCategory: 'repairs', costDescription: 'Lifeline hull', createdAt: iso(NOW - 30 * MIN) },
            { id: 4, entryType: 'UEC_COST', logEntry: 'c', uecAmount: 30, createdAt: iso(NOW - 20 * MIN) },
        ];
        const l = ledgerOf(op({ log: log as HydratedOperation['log'], totalUec: 1000, totalCosts: 200 }));
        expect(l.lines.map((x) => [x.kind, x.label, x.amount])).toEqual([
            ['take', 'Salvage sold', 600],
            ['take', 'Take, not itemised', 400],
            ['cost', 'Fuel', 50],
            ['cost', 'Repairs · Lifeline hull', 70],
            ['cost', 'Unsorted', 80],
        ]);
        expect([l.take, l.costs, l.net]).toEqual([1000, 200, 800]);
    });
});

describe('the split and the paid mirror', () => {
    it('settled: paid from the mirror, a guest named not claimed, a share of nothing owed nothing', () => {
        const o = op({
            settledAt: iso(NOW), payoutMode: 'custom', totalUec: 1000, totalCosts: 0,
            participants: [
                person(1, 'Rhea', 'org-host', { payoutSharePercent: 60, payoutPaidAt: iso(NOW), payoutPaidBy: 9 }),
                person(2, 'Kael', 'org-host', { payoutSharePercent: 40 }),
                person(3, 'Vex', 'org-ally', { payoutSharePercent: 0 }),
            ],
        });
        const s = payoutsOf(o, NOW);
        const by = (id: number) => s.rows.find((r) => r.userId === id);
        expect(by(1)?.paid).toEqual({ word: 'Paid', at: iso(NOW), by: 9 });
        expect(by(2)?.paid.word).toBe('Not paid');
        expect(by(3)?.paid.word).toBe('Nothing owed');
        expect(by(1)?.amount).toBe(600);
        expect([s.paidCount, s.owed]).toEqual([1, 2]);
    });

    it('settled, a line marked paid by hand before settling (who marked it, no time) reads Paid by hand, never Paid, and is not counted paid', () => {
        const o = op({
            settledAt: iso(NOW), payoutMode: 'custom', totalUec: 1000, totalCosts: 0,
            participants: [
                person(1, 'Rhea', 'org-host', { payoutSharePercent: 60, payoutPaidAt: iso(NOW), payoutPaidBy: 9 }),
                person(2, 'Kael', 'org-host', { payoutSharePercent: 40, payoutPaidBy: 50 }),
            ],
        });
        const s = payoutsOf(o, NOW);
        expect(s.rows.map((r) => r.paid)).toEqual([{ word: 'Paid', at: iso(NOW), by: 9 }, { word: 'Paid by hand', by: 50 }]);
        expect([s.paidCount, s.owed]).toEqual([1, 2]);
        // Before settling a mark is the stamp itself (set_payout_paid writes both); a marker with no time is not read as one.
        const open = payoutsOf({ ...o, settledAt: null }, NOW);
        expect(open.rows.find((r) => r.userId === 2)?.paid.word).toBe('Not paid');
    });

    it('Settled under a basis this read lacks, who is owed cannot be told: no count, no "Nothing owed"; a stamp stays Paid', () => {
        const o = op({
            settledAt: iso(NOW), payoutMode: 'equal', totalUec: 1000, totalCosts: 0, splitBasis: { state: 'unread' },
            participants: [
                person(1, 'Rhea', 'org-host', { payoutPaidAt: iso(NOW), payoutPaidBy: 9 }),
                person(2, 'Kael', 'org-host'),
                person(3, 'Vex', 'org-ally'),
            ],
        });
        const s = payoutsOf(o, NOW);
        expect(s.owed).toBeNull();
        expect(s.paidCount).toBeNull();
        expect(s.rows.map((r) => r.paid.word)).toEqual(['Paid', 'Unavailable', 'Unavailable']);
        // Custom needs no basis: the same read vouches for it.
        const custom = payoutsOf({ ...o, payoutMode: 'custom' }, NOW);
        expect(typeof custom.owed).toBe('number');
        expect(typeof custom.paidCount).toBe('number');
    });

    it('a loss splits nothing', () => {
        const s = payoutsOf(op({ totalUec: 100, totalCosts: 600 }), NOW);
        expect(s.pool).toBe(0);
        expect(s.rows.every((r) => r.amount === 0)).toBe(true);
    });

    it('a guest is a member of another org than the host (the allied list only when the host is unnamed)', () => {
        const o = op({ settledAt: iso(NOW), participants: [person(1, 'Rhea', 'org-host'), person(3, 'Vex', 'org-ally')] });
        expect(payoutsOf(o, NOW).rows.find((r) => r.userId === 3)?.paid.word).toBe('Allied guest');
        const legacy = op({ settledAt: iso(NOW), organizationId: undefined, alliedOrgs: [{ id: 1, operationId: 'op-1', organizationId: 'org-ally', accepted: true, invitedAt: iso(NOW) }] as HydratedOperation['alliedOrgs'], participants: [person(1, 'Rhea', 'org-host'), person(3, 'Vex', 'org-ally')] });
        expect(payoutsOf(legacy, NOW).rows.find((r) => r.userId === 3)?.paid.word).toBe('Allied guest');
    });

    it('time on the roster while it ran, and the late / never-seated marks from the seat log', () => {
        const o = op({
            payoutMode: 'weighted',
            participants: [person(1, 'Rhea'), person(5, 'Dov', 'org-host', { timeJoined: iso(NOW - 96 * MIN) })],
            debrief: debrief({ whoFlew: [{ userId: 5, seat: 'Wing', element: 'Escort', minutes: 84, late: true }], neverSeated: [{ userId: 1, rosterMinutes: 118 }] }),
        });
        const s = payoutsOf(o, NOW);
        expect(s.rows.find((r) => r.userId === 1)?.minutes).toBe(118);
        expect(s.rows.find((r) => r.userId === 5)?.minutes).toBe(84);
        expect(s.rows.find((r) => r.userId === 5)?.late).toBe(true);
        expect(s.rows.find((r) => r.userId === 1)?.neverSeated).toBe(true);
    });

    it('a row\'s minutes leave out every span it stood closed between a close and a reopen, as By time does', () => {
        // Ran 118 minutes go-live to close, closed twice in between for 20 and 15 minutes: 83 minutes of run.
        const spans = [{ from: iso(NOW - 110 * MIN), to: iso(NOW - 90 * MIN) }, { from: iso(NOW - 60 * MIN), to: iso(NOW - 45 * MIN) }];
        const o = op({
            payoutMode: 'weighted',
            closedSpans: spans,
            // Dov joined after the first span: only the second is his to lose.
            participants: [person(1, 'Rhea'), person(5, 'Dov', 'org-host', { timeJoined: iso(NOW - 80 * MIN) })],
        });
        const s = payoutsOf(o, NOW);
        expect(s.rows.find((r) => r.userId === 1)?.minutes).toBe(118 - 20 - 15);
        expect(s.rows.find((r) => r.userId === 5)?.minutes).toBe(68 - 15);
        // The figure beside the share is the split's own time: 83 : 53, as computePayouts weighs it.
        expect(s.rows.find((r) => r.userId === 1)?.sharePercent).toBeCloseTo((83 / (83 + 53)) * 100, 6);
        // Without the spans the rows are the plain run again.
        expect(payoutsOf(op({ ...o, closedSpans: [] }), NOW).rows.find((r) => r.userId === 1)?.minutes).toBe(118);
    });
});

describe('who may do what — drawn from the server\'s verdicts, hidden when not', () => {
    const staffViewer: DebriefViewer = { id: 1, organizationId: 'org-host', financeManage: true, financesOn: true };
    const lockOpen = { locksAt: iso(NOW + DAY), locked: false };
    const lockShut = { locksAt: iso(NOW - DAY), locked: true };

    it('staff edit the debrief and the money before the lock; a member contributes only', () => {
        const a = abilitiesOf(op(), staffViewer, lockOpen, false);
        expect([a.editDebrief, a.contribute, a.editMoney, a.settle]).toEqual([true, true, true, true]);
        const m = abilitiesOf(op({ viewer: { staff: false, deputy: false, onRoster: true } }), { ...staffViewer, financeManage: false }, lockOpen, false);
        expect([m.editDebrief, m.contribute, m.editMoney, m.settle]).toEqual([false, true, false, false]);
    });

    it('staff is the server\'s verdict only: an operation read without `viewer` draws no staff control', () => {
        const unread = abilitiesOf(op({ viewer: undefined }), staffViewer, lockOpen, false);
        expect([unread.staff, unread.editDebrief, unread.editMoney, unread.contribute]).toEqual([false, false, false, true]);
    });

    it('the lock and readOnly take every write away; settling survives the lock but not readOnly', () => {
        const locked = abilitiesOf(op(), staffViewer, lockShut, false);
        expect([locked.editDebrief, locked.contribute, locked.editMoney, locked.settle]).toEqual([false, false, false, true]);
        const ro = abilitiesOf(op(), staffViewer, lockOpen, true);
        expect([ro.editDebrief, ro.contribute, ro.editMoney, ro.settle]).toEqual([false, false, false, false]);
    });

    it('settle: treasury authority, Finances on, the host org, closed under v16, not settled', () => {
        const base = op();
        expect(abilitiesOf(base, { ...staffViewer, financeManage: false }, lockOpen, false).settle).toBe(false);
        expect(abilitiesOf(base, { ...staffViewer, financesOn: false }, lockOpen, false).settle).toBe(false);
        expect(abilitiesOf(base, { ...staffViewer, organizationId: 'org-ally' }, lockOpen, false).settle).toBe(false);
        expect(abilitiesOf(op({ settledAt: iso(NOW) }), staffViewer, lockOpen, false).settle).toBe(false);
        expect(abilitiesOf(op({ status: OperationStatus.Active }), staffViewer, lockOpen, false).settle).toBe(false);
        const before = abilitiesOf(op({ settleReadyAt: null }), staffViewer, lockOpen, false);
        expect([before.settle, before.closedBeforeV16]).toEqual([false, true]);
    });

    it('an action: its assignee or the staff mark it done, any time; an entry: its author or the staff remove it, before the lock', () => {
        const member = abilitiesOf(op({ viewer: { staff: false, deputy: false, onRoster: true } }), { ...staffViewer, id: 2 }, lockShut, false);
        const action = { id: 1, operationId: 'op-1', authorId: 1, category: 'action_item', content: 'x', upvotes: 0, createdAt: iso(NOW), assigneeId: 2 } as never;
        expect(canCompleteAction(action, 2, member, false)).toBe(true);
        expect(canCompleteAction(action, 3, member, false)).toBe(false);
        expect(canCompleteAction(action, 2, member, true)).toBe(false);
        expect(canCompleteAction({ ...(action as object), doneAt: iso(NOW) } as never, 2, member, false)).toBe(false);
        const open = abilitiesOf(op({ viewer: { staff: false, deputy: false, onRoster: true } }), { ...staffViewer, id: 2 }, lockOpen, false);
        const own = { id: 2, operationId: 'op-1', authorId: 2, category: 'observation', content: 'y', upvotes: 0, createdAt: iso(NOW) } as never;
        expect(canRemoveEntry(own, 2, open, false)).toBe(true);
        expect(canRemoveEntry(own, 3, open, false)).toBe(false);
        expect(canRemoveEntry(own, 2, member, false)).toBe(false);
    });
});

describe('typed numbers', () => {
    it('aUEC, shares and the debrief window take only what the server would', () => {
        expect([auecOf('260,000'), auecOf(' 5 '), auecOf('0'), auecOf('-5'), auecOf('1.5'), auecOf('abc')]).toEqual([260000, 5, null, null, null, null]);
        expect([shareOf('33.33'), shareOf('100'), shareOf('100.01'), shareOf('1.234'), shareOf('')]).toEqual([33.33, 100, null, null, null]);
        expect([sharesAddUp([33.33, 33.33, 33.34]), sharesAddUp([50, 49])]).toEqual([true, false]);
        expect([debriefWindowOf('7'), debriefWindowOf('60'), debriefWindowOf('14'), debriefWindowOf('6'), debriefWindowOf('61'), debriefWindowOf('14.5'), debriefWindowOf('')])
            .toEqual([7, 60, 14, null, null, null, null]);
    });

    it('the bundle\'s operationsConfig lands only as itself (the 7-60 rule applied)', () => {
        expect(pickOperationsConfig({ debriefLockDays: 30 })).toEqual({ debriefLockDays: 30 });
        expect(pickOperationsConfig({ debriefLockDays: 99 })).toEqual({ debriefLockDays: 14 });
        expect([pickOperationsConfig(undefined), pickOperationsConfig({}), pickOperationsConfig('x')]).toEqual([null, null, null]);
    });
});

// -----------------------------------------------------------------------------------------------
// Review: what a seat log that cannot vouch for the seats may still say, the chips' order.
// -----------------------------------------------------------------------------------------------
describe('review: an operation whose seats the log cannot vouch for says nothing about seats', () => {
    // The server's own facts for an operation with no seat event at all (lib/db/opDebrief.ts reads an
    // empty log): nobody "took a seat", everyone on the roster "never took a seat".
    const emptyLog = debriefFacts({
        goLiveAt: iso(NOW - 130 * MIN), closedAt: iso(NOW - 12 * MIN), rosterUserIds: [1, 2, 3, 4],
        closed: [], seatTime: new Map(), phases: { done: 2, total: 3 },
    });
    const held = [{ id: 7, operationId: 'op-1', label: 'Lead', capacity: 1, sortOrder: 0, assignments: [{ id: 1, slotId: 7, operationId: 'op-1', userId: 2, status: 'assigned' as const }] }] as unknown as NonNullable<HydratedOperation['shipSlots']>;

    it('closed before v16, nothing stored: the paragraph keeps to the run time and the phases', () => {
        const before = op({ debriefLocksAt: null, aarSummary: undefined, debrief: debrief({ logged: false, facts: emptyLog }) });
        expect(emptyLog.paragraph).toContain('Nobody took a seat.');
        expect(whatHappenedText(before)).toBe('The operation ran for 1h 58m. 2 of 3 phases were completed.');
        expect(whatHappenedText(before)).not.toMatch(/seat/i);
    });

    it('stored words are the staff\'s and are shown as written; the machine\'s own seat paragraph is not', () => {
        const staffWords = op({ debriefLocksAt: null, aarSummary: 'We held the line.', debrief: debrief({ logged: false, facts: emptyLog }) });
        expect(whatHappenedText(staffWords)).toBe('We held the line.');
        const preWritten = op({ aarSummary: emptyLog.paragraph, shipSlots: held, debrief: debrief({ logged: false, facts: emptyLog }) });
        expect(whatHappenedText(preWritten)).toBe('The operation ran for 1h 58m. 2 of 3 phases were completed.');
    });

    it('live across the upgrade: a stamped lock, seats held and an empty log is "not logged", never "nobody sat"', () => {
        const across = op({ shipSlots: held, debrief: debrief({ logged: false, facts: emptyLog }) });
        expect(seatLogStateOf(across)).toBe('not_logged');
        expect(debriefTiles(across)?.map((t) => t.value)).toEqual(['1:58', '·', '·', '2/3']);
        expect(suggestionsFor('improve', across)).not.toContain(DEBRIEF_COPY.neverSeatedChip(4));
        // A v16 close where nobody held a seat at all is still "empty" (its paragraph is the truth).
        const nobody = op({ shipSlots: [], aarSummary: undefined, debrief: debrief({ logged: false, facts: emptyLog }) });
        expect(seatLogStateOf(nobody)).toBe('empty');
        expect(whatHappenedText(nobody)).toBe(emptyLog.paragraph);
        // An application is not a hold.
        const applied = [{ ...held[0], assignments: [{ ...held[0].assignments[0], status: 'applied' as const }] }] as HydratedOperation['shipSlots'];
        expect(seatLogStateOf(op({ shipSlots: applied, debrief: debrief({ logged: false, facts: emptyLog }) }))).toBe('empty');
    });

    it('A log that does not vouch with nobody holding a seat now (pre-015 sitters unseated before the close: releases only) is "not logged" — never "0 took a seat", never everyone "never took a seat"', () => {
        const released = op({ shipSlots: [], aarSummary: undefined, debrief: debrief({ logged: false, vouched: false, facts: emptyLog, neverSeated: [1, 2, 3, 4].map((userId) => ({ userId, rosterMinutes: 118 })) }) });
        expect(seatLogStateOf(released)).toBe('not_logged');
        expect(debriefTiles(released)?.map((t) => t.value)).toEqual(['1:58', '·', '·', '2/3']);
        expect(suggestionsFor('improve', released)).not.toContain(DEBRIEF_COPY.neverSeatedChip(4));
        expect(whatHappenedText(released)).toBe('The operation ran for 1h 58m. 2 of 3 phases were completed.');
        const fmtDate = (s: string) => `D(${s.slice(0, 10)})`;
        expect(debriefHeadline({ closedAt: released.activeEndTime, debrief: released.debrief, seatLog: seatLogStateOf(released), lock: lockStateOf(released, NOW), now: NOW, formatDate: fmtDate }).join(' · '))
            .not.toMatch(/took a seat/);
        // Only the server's word makes "nobody": a log that vouches, a stamped lock, and nobody holding a seat.
        expect(seatLogStateOf(op({ shipSlots: [], debrief: debrief({ logged: false, vouched: true, facts: emptyLog }) }))).toBe('empty');
        expect(seatLogStateOf(op({ shipSlots: [], debriefLocksAt: null, debrief: debrief({ logged: false, vouched: true, facts: emptyLog }) }))).toBe('not_logged');
    });

    it('the seat-free sentences are the shared pre-write\'s own, word for word', () => {
        for (const f of [emptyLog, { ...emptyLog, ranMinutes: null }, { ...emptyLog, phasesTotal: 0, phasesDone: 0 }]) {
            const full = whatHappened(f);
            const [run, phases] = [paragraphWithoutSeats({ ...f, phasesTotal: 0 }), f.phasesTotal > 0 ? `${f.phasesDone} of ${f.phasesTotal} phases were completed.` : ''];
            expect(full.startsWith(run)).toBe(true);
            if (phases) expect(full.endsWith(phases)).toBe(true);
            expect(paragraphWithoutSeats(f)).toBe([run, phases].filter(Boolean).join(' '));
        }
    });
});

describe('review: the order chips are drawn in, and the contributions count', () => {
    it('picked first, each group in the suggestions\' own order', () => {
        const chips = ['a', 'b', 'c', 'd'].map((text, i) => ({ text, entryId: i % 2 ? i : null }));
        expect(pickedFirst(chips, (c) => c.entryId !== null).map((c) => c.text)).toEqual(['b', 'd', 'a', 'c']);
        expect(pickedFirst(chips, () => false).map((c) => c.text)).toEqual(['a', 'b', 'c', 'd']);
    });

    it('9g\'s words for the count, and nothing for none', () => {
        expect([contributedWords(0), contributedWords(1), contributedWords(2), contributedWords(3), contributedWords(12)])
            .toEqual([null, 'One has.', 'Two have.', 'Three have.', '12 have.']);
    });
});

describe('review: the payout table\'s order and fold', () => {
    it('the roster as it joined, then who joined late, then who never took a seat', () => {
        const crew = [person(1, 'Rhea'), person(2, 'Kael'), person(3, 'Sable'), person(4, 'Jax', 'org-host', { timeJoined: iso(NOW - 400 * MIN) }),
            // The late joiner and the never-seated joined the ROSTER first: the order is not join order alone.
            person(5, 'Dov', 'org-host', { timeJoined: iso(NOW - 500 * MIN) }), person(6, 'Odis', 'org-host', { timeJoined: iso(NOW - 450 * MIN) })];
        const o = op({
            participants: crew, payoutMode: 'equal',
            debrief: debrief({ whoFlew: [1, 2, 3, 4].map((userId) => ({ userId, seat: 'Lead', element: null, minutes: 118, late: false })).concat([{ userId: 5, seat: 'Wing', element: null, minutes: 84, late: true }]), neverSeated: [{ userId: 6, rosterMinutes: 38 }] }),
        });
        expect(payoutsOf(o, NOW).rows.map((r) => r.userId)).toEqual([4, 1, 2, 3, 5, 6]);
    });

    it('folded, the marked rows stay in view and the first of the rest fill the places; the count is what it hides', () => {
        const row = (id: number, late = false, neverSeated = false) => ({ id, late, neverSeated });
        const rows = [...Array.from({ length: 12 }, (_, i) => row(i + 1)), row(13, true), row(14, false, true)];
        const { visible, more } = foldMarkedRows(rows, 6);
        expect(visible.map((r) => r.id)).toEqual([1, 2, 3, 4, 13, 14]);
        expect(more).toBe(8);
        expect(foldMarkedRows(rows.slice(0, 6), 6)).toEqual({ visible: rows.slice(0, 6), more: 0 });
        const allMarked = Array.from({ length: 8 }, (_, i) => row(i + 1, true));
        expect(foldMarkedRows(allMarked, 6).visible.map((r) => r.id)).toEqual([1, 2, 3, 4, 5, 6]);
    });

    it('paged, page 1 is the fold (the marked rows on it, in order) and the later pages the rest in order; nothing lost or repeated', () => {
        const row = (id: number, late = false, neverSeated = false) => ({ id, late, neverSeated });
        const rows = [...Array.from({ length: 30 }, (_, i) => row(i + 1)), row(31, true), row(32, false, true)];
        const paged = markedOnPageOne(rows, 25);
        expect(paged.slice(0, 25).map((r) => r.id)).toEqual([...Array.from({ length: 23 }, (_, i) => i + 1), 31, 32]);
        expect(paged.slice(25).map((r) => r.id)).toEqual([24, 25, 26, 27, 28, 29, 30]);
        expect(new Set(paged).size).toBe(rows.length);
        expect(markedOnPageOne(rows.slice(0, 10), 25)).toEqual(rows.slice(0, 10));
    });
});
