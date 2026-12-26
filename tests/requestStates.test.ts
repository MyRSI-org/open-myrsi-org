// Clients — the request ladder (lib/requestStates.ts). The stored status is the ten pre-v16 enum
// words.

import { describe, it, expect } from 'vitest';
import { ServiceRequestStatus as S, UrgencyLevel } from '../types';
import {
    ACTIVE_REQUEST_STATUSES, TERMINAL_REQUEST_STATUSES, COMPLETED_STATUSES, STOOD_DOWN_STATUSES, CLIENT_CANCELLABLE,
    requestWord, ladderStop, litStops, allowedTransitions, canTransition, needsReason,
    REQUEST_TABS, ALL_TAB, requestTabs, countTabs, windowCounts, startOfTodayUtc,
    REQUEST_PAGE_SIZE, REQUEST_PAGE_MAX,
    pickupMs, pickupRemainingMs, isOverPickup, pickupLabel, pickupTargetMinutes, formatDuration,
    requestDoorLabel, requestDoorPhrase, queuedReasonLabel,
} from '../lib/requestStates';

const NOW = Date.parse('2026-09-20T14:30:00.000Z');
const MIN = 60_000;
const at = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();
const ALL = Object.values(S);

describe('the sets partition the ten statuses', () => {
    it('active + terminal = every status, and the two closes partition the terminal set', () => {
        expect([...ACTIVE_REQUEST_STATUSES, ...TERMINAL_REQUEST_STATUSES].sort()).toEqual([...ALL].sort());
        expect([...COMPLETED_STATUSES, ...STOOD_DOWN_STATUSES].sort()).toEqual([...TERMINAL_REQUEST_STATUSES].sort());
        expect(CLIENT_CANCELLABLE).toEqual([S.Submitted, S.Triaged, S.Accepted]);
    });
});

describe('requestWord — the words, derived', () => {
    it('maps every status, and QUEUED is a filed row with a reason', () => {
        expect(requestWord({ status: S.Submitted })).toBe('Needs triage');
        expect(requestWord({ status: S.Submitted, queuedReason: null })).toBe('Needs triage');
        expect(requestWord({ status: S.Submitted, queuedReason: 'no_units' })).toBe('Queued');
        expect(requestWord({ status: S.Submitted, queuedReason: 'duty_off' })).toBe('Queued');
        expect(requestWord({ status: S.Triaged })).toBe('Triaged');
        // a stale reason never leaks past triage: the word follows the status first
        expect(requestWord({ status: S.Triaged, queuedReason: 'no_units' })).toBe('Triaged');
        expect(requestWord({ status: S.Accepted })).toBe('Accepted');
        expect(requestWord({ status: S.InProgress })).toBe('En route');
        expect(requestWord({ status: S.Success })).toBe('Completed');
        expect(requestWord({ status: S.Failed })).toBe('Failed');
        expect(requestWord({ status: S.GameError })).toBe('Failed');
        expect(requestWord({ status: S.Cancelled })).toBe('Stood down');
        expect(requestWord({ status: S.Refused })).toBe('Stood down');
        expect(requestWord({ status: S.Aborted })).toBe('Stood down');
    });
});

describe('ladderStop — the four stops of the 3b rail', () => {
    it('Accepted lights TRIAGED; every terminal status is CLOSED', () => {
        expect(ladderStop(S.Submitted)).toBe('filed');
        expect(ladderStop(S.Triaged)).toBe('triaged');
        expect(ladderStop(S.Accepted)).toBe('triaged');
        expect(ladderStop(S.InProgress)).toBe('en_route');
        for (const t of TERMINAL_REQUEST_STATUSES) expect(ladderStop(t)).toBe('closed');
    });
});

describe('litStops — the stops a row actually passed (a lit stop means it was there)', () => {
    it('an open row lights up to its stop; Accepted lights TRIAGED', () => {
        expect(litStops({ status: S.Submitted })).toEqual(['filed']);
        expect(litStops({ status: S.Triaged })).toEqual(['filed', 'triaged']);
        expect(litStops({ status: S.Accepted })).toEqual(['filed', 'triaged']);
        expect(litStops({ status: S.InProgress })).toEqual(['filed', 'triaged', 'en_route']);
    });
    it('a stand-down lights only what came before it — never EN ROUTE for a crew that never moved', () => {
        expect(litStops({ status: S.Refused })).toEqual(['filed', 'closed']);
        expect(litStops({ status: S.Cancelled, triagedAt: at(-MIN) })).toEqual(['filed', 'triaged', 'closed']);
        expect(litStops({ status: S.Aborted, acceptedAt: at(-MIN) })).toEqual(['filed', 'triaged', 'closed']);
        expect(litStops({ status: S.Aborted, acceptedAt: at(-MIN), statusHistory: [{ status: S.InProgress }] })).toEqual(['filed', 'triaged', 'en_route', 'closed']);
    });
    it('a completion lights every stop — the crew that never pressed Launch still went', () => {
        for (const s of COMPLETED_STATUSES) expect(litStops({ status: s })).toEqual(['filed', 'triaged', 'en_route', 'closed']);
    });
    it('reads the history when the stamps are missing (a row behind 003)', () => {
        expect(litStops({ status: S.Cancelled, statusHistory: [{ status: S.Submitted }, { status: S.Triaged }] })).toEqual(['filed', 'triaged', 'closed']);
    });
});

describe('allowedTransitions — the one table the server guards and the modal offers', () => {
    it('nothing leaves a terminal status; a stand-down is reachable from every active stop', () => {
        for (const t of TERMINAL_REQUEST_STATUSES) expect(allowedTransitions(t)).toEqual([]);
        for (const a of ACTIVE_REQUEST_STATUSES) {
            expect(allowedTransitions(a).some((n) => STOOD_DOWN_STATUSES.includes(n))).toBe(true);
        }
    });
    it('follows the ladder and nothing else', () => {
        expect(canTransition(S.Submitted, S.Triaged)).toBe(true);
        expect(canTransition(S.Submitted, S.Accepted)).toBe(true);
        expect(canTransition(S.Submitted, S.InProgress)).toBe(false);
        expect(canTransition(S.Submitted, S.Success)).toBe(false);
        expect(canTransition(S.Triaged, S.Submitted)).toBe(false);
        expect(canTransition(S.Accepted, S.InProgress)).toBe(true);
        expect(canTransition(S.Accepted, S.Success)).toBe(true);        // the crew never pressed Launch
        expect(canTransition(S.Accepted, S.Failed)).toBe(true);
        expect(canTransition(S.Accepted, S.Refused)).toBe(false);
        expect(canTransition(S.Triaged, S.Triaged)).toBe(true);        // a re-triage is not a move
        expect(allowedTransitions(S.Triaged)).not.toContain(S.Triaged);  // and is not offered as one
        expect(canTransition(S.Submitted, S.Submitted)).toBe(false);
        expect(canTransition(S.InProgress, S.Success)).toBe(true);
        expect(canTransition(S.InProgress, S.Failed)).toBe(true);
        expect(canTransition(S.InProgress, S.GameError)).toBe(true);
        expect(canTransition(S.InProgress, S.Cancelled)).toBe(false);   // the crew is on site: abort, never cancel
        expect(canTransition(S.Success, S.InProgress)).toBe(false);
        expect(canTransition(S.Cancelled, S.Submitted)).toBe(false);
    });
    it('a stand-down needs a reason; a completion needs an outcome, not a reason', () => {
        for (const s of STOOD_DOWN_STATUSES) expect(needsReason(s)).toBe(true);
        for (const s of COMPLETED_STATUSES) expect(needsReason(s)).toBe(false);
        for (const s of ACTIVE_REQUEST_STATUSES) expect(needsReason(s)).toBe(false);
    });
});

describe('the six counted tabs (canvas 3a) + ALL — filters over one list, never seven queues', () => {
    // ALL is the seventh, LAST tab (no way to find historic requests). It is the un-filter: the
    // one tab that pages past the window, so it comes after the six states.
    it('are in the order with the labels, ALL last', () => {
        expect(REQUEST_TABS.map((t) => t.label)).toEqual(['All open', 'Needs triage', 'Accepted', 'En route', 'Queued', 'Closed today', 'All']);
        expect(REQUEST_TABS[REQUEST_TABS.length - 1].key).toBe(ALL_TAB);
        expect(ALL_TAB).toBe('all');
    });
    it('places every row, and a queued row is open but never "needs triage"', () => {
        expect(requestTabs({ status: S.Submitted }, NOW)).toEqual(['open', 'needs_triage']);
        expect(requestTabs({ status: S.Submitted, queuedReason: 'no_units' }, NOW)).toEqual(['open', 'queued']);
        expect(requestTabs({ status: S.Triaged }, NOW)).toEqual(['open']);
        expect(requestTabs({ status: S.Accepted }, NOW)).toEqual(['open', 'accepted']);
        expect(requestTabs({ status: S.InProgress }, NOW)).toEqual(['open', 'en_route']);
    });
    it('never lists ALL for a row — every row is in ALL by definition, and a row\'s tabs are the STATES it is in', () => {
        const rows = [
            { status: S.Submitted }, { status: S.Submitted, queuedReason: 'no_units' as const }, { status: S.Triaged },
            { status: S.Accepted }, { status: S.InProgress }, { status: S.Success, closedAt: at(-MIN) },
            { status: S.Cancelled, closedAt: at(-30 * 60 * MIN) }, { status: S.Failed, closedAt: null },
        ];
        for (const r of rows) expect(requestTabs(r, NOW)).not.toContain(ALL_TAB);
    });
    it('"closed today" is a close on the same UTC day, never a creation date and never the future', () => {
        expect(requestTabs({ status: S.Success, closedAt: at(-MIN) }, NOW)).toEqual(['closed_today']);
        expect(requestTabs({ status: S.Cancelled, closedAt: at(-14 * 60 * MIN) }, NOW)).toEqual(['closed_today']);   // 00:30 UTC today
        expect(requestTabs({ status: S.Success, closedAt: at(-15 * 60 * MIN) }, NOW)).toEqual([]);                    // 23:30 yesterday
        expect(requestTabs({ status: S.Success, closedAt: at(+MIN) }, NOW)).toEqual([]);                              // a clock ahead of us
        expect(requestTabs({ status: S.Success, closedAt: null }, NOW)).toEqual([]);                                  // no stamp: honestly nowhere
        expect(startOfTodayUtc(NOW)).toBe(Date.parse('2026-09-20T00:00:00.000Z'));
    });
    it('counts are derived from the rows they would show; ALL is every row, closed-yesterday included', () => {
        const rows = [
            { status: S.Submitted }, { status: S.Submitted, queuedReason: 'no_units' as const },
            { status: S.Accepted }, { status: S.InProgress }, { status: S.Success, closedAt: at(-MIN) },
            // Stood down yesterday: in no state tab, still one of ALL.
            { status: S.Cancelled, closedAt: at(-30 * 60 * MIN) },
        ];
        expect(countTabs(rows, NOW)).toEqual({ open: 4, needs_triage: 1, accepted: 1, en_route: 1, queued: 1, closed_today: 1, all: 6 });
        expect(countTabs([], NOW).all).toBe(0);
    });
    it('a list that may be cut is counted from its rows while the window holds them all, from the server when it does not, from nothing when neither vouches', () => {
        const rows = [{ status: S.Submitted }, { status: S.Accepted }];
        const server = { open: 41, needs_triage: 7, accepted: 9, en_route: 12, queued: 3, closed_today: 15, all: 312 };
        const own = countTabs(rows, NOW);
        // Whole: the rows, whatever the server counted when the list was read.
        expect(windowCounts(rows, NOW, { saturated: false }, server)).toEqual({ rows: own, whole: true, counts: own });
        expect(windowCounts(rows, NOW, { saturated: false }, null).counts).toEqual(own);
        // Cut, or no word on it: the server's, and null (never the rows' under-count) when it has none.
        expect(windowCounts(rows, NOW, { saturated: true }, server)).toEqual({ rows: own, whole: false, counts: server });
        expect(windowCounts(rows, NOW, null, server).counts).toEqual(server);
        expect(windowCounts(rows, NOW, { saturated: true }, null).counts).toBeNull();
        expect(windowCounts(rows, NOW, null, null).counts).toBeNull();
    });
    it('the page past the window is 50 rows, and a caller may ask for no more than 100 (the server clamps to the same)', () => {
        expect(REQUEST_PAGE_SIZE).toBe(50);
        expect(REQUEST_PAGE_MAX).toBe(100);
        expect(REQUEST_PAGE_SIZE).toBeLessThanOrEqual(REQUEST_PAGE_MAX);
    });
});

describe('the pickup clock — from send to acceptance, never restarted', () => {
    const critical = { createdAt: at(-20 * MIN), urgency: UrgencyLevel.Critical };
    it('runs from filing until accepted, then stops', () => {
        expect(pickupMs(critical, NOW)).toBe(20 * MIN);
        expect(pickupMs({ ...critical, acceptedAt: at(-5 * MIN) }, NOW)).toBe(15 * MIN);
        expect(pickupMs({ ...critical, acceptedAt: at(-5 * MIN) }, NOW + 60 * MIN)).toBe(15 * MIN);
        expect(pickupMs({ createdAt: 'garbage', urgency: UrgencyLevel.Low }, NOW)).toBeNull();
    });
    it('the target is the urgency window; the label says left or over', () => {
        expect(pickupTargetMinutes(UrgencyLevel.Critical)).toBe(60);
        expect(pickupTargetMinutes(UrgencyLevel.Low)).toBe(2880);
        expect(pickupRemainingMs(critical, NOW)).toBe(40 * MIN);
        expect(isOverPickup(critical, NOW)).toBe(false);
        expect(pickupLabel(critical, NOW)).toBe('40m left');
        const late = { createdAt: at(-66 * MIN), urgency: UrgencyLevel.Critical };
        expect(isOverPickup(late, NOW)).toBe(true);
        expect(pickupLabel(late, NOW)).toBe('+6m over pickup');
        expect(pickupLabel({ createdAt: 'garbage', urgency: UrgencyLevel.Low }, NOW)).toBe('·');
    });
    it('formats durations in the row\'s own units', () => {
        expect(formatDuration(14 * MIN)).toBe('14m');
        expect(formatDuration(130 * MIN)).toBe('2h 10m');
        expect(formatDuration(27 * 60 * MIN)).toBe('1d 3h');
        expect(formatDuration(-6 * MIN)).toBe('6m');
    });
});

describe('doors and reasons — words for the record', () => {
    it('labels the four doors and a dash for a pre-v16 row', () => {
        expect(requestDoorLabel('public_page')).toBe('Public page');
        expect(requestDoorLabel('directory')).toBe('Directory');
        expect(requestDoorLabel('client_home')).toBe('Client home');
        expect(requestDoorLabel('logged_by_member')).toBe('Logged by a member');
        expect(requestDoorLabel(null)).toBe('·');
    });
    it('phrases the door as a clause for the log, and nothing for a row older than the door', () => {
        expect(requestDoorPhrase('public_page')).toBe('from the public page');
        expect(requestDoorPhrase('directory')).toBe('from the directory');
        expect(requestDoorPhrase('client_home')).toBe('from client home');
        expect(requestDoorPhrase('logged_by_member')).toBe('logged by a member');
        expect(requestDoorPhrase(null)).toBeNull();
    });
    it('names the queued reason as the org\'s fault, in words', () => {
        expect(queuedReasonLabel('no_units')).toMatch(/no units were on duty/);
        expect(queuedReasonLabel('duty_off')).toMatch(/does not run shifts/);
        expect(queuedReasonLabel(null)).toBeNull();
    });
});
