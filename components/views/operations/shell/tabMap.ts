/**
 * Where everything an operation could do lives now (tabs S · M · E · A · C, then Live and Debrief). Two lists: TAB_HOMES
 * every one of the sixteen old destinations (v15's navigation and its ORBAT sub-views), each on a tab
 *              with the `data-op-home` mark of the element that houses it;
 *   RETURNS    the ten v15 capabilities v16 had dropped and the rework brings back (the walkthrough's G rows), each
 *              with the slice that builds it.
 * tests/opShell.test.tsx renders the shell on each home's tab, as its audience, and asserts the mark is drawn: a home
 * deleted is a failing test. A return is held to the same once its slice has landed.
 */
import type { OpTab } from '../../../../lib/addressable';

export type HomeAudience = 'member' | 'run-staff' | 'staff';
export type HomeStatus = 'Planning' | 'Scheduled' | 'Active' | 'Concluded';

export interface TabHome {
    /** The old destination's name, as v15's navigation said it. */
    tab: string;
    /** The tab it lives on now; `header` for what sits in the header on every tab. */
    home: OpTab | 'header';
    /** The `data-op-home` value on the element that houses it. */
    anchor: string;
    /** Who is shown it: anyone who sees the operation, its run staff (staff and deputies), or its staff only. */
    audience: HomeAudience;
    /** The status it is drawn in. */
    status: HomeStatus;
}

export const TAB_HOMES: readonly TabHome[] = Object.freeze([
    { tab: 'My Status', home: 'live', anchor: 'hud', audience: 'member', status: 'Active' },
    { tab: 'Overview', home: 'live', anchor: 'formation', audience: 'member', status: 'Active' },
    { tab: 'Command', home: 'live', anchor: 'wall', audience: 'run-staff', status: 'Active' },
    { tab: 'S1 Situation', home: 'situation', anchor: 'situation', audience: 'member', status: 'Scheduled' },
    { tab: 'S2 Mission', home: 'mission', anchor: 'mission', audience: 'member', status: 'Scheduled' },
    { tab: 'S3 Execution', home: 'execution', anchor: 'execution', audience: 'member', status: 'Scheduled' },
    { tab: 'S4 Admin & Log', home: 'admin', anchor: 'admin', audience: 'member', status: 'Scheduled' },
    { tab: 'S5 Cmd & Sig', home: 'command', anchor: 'command', audience: 'member', status: 'Scheduled' },
    // The roster is everyone's now (the rework): intents, seats and ready for all; the marks stay the staff's.
    { tab: 'Roster & ORBAT · Roster', home: 'admin', anchor: 'roster', audience: 'member', status: 'Scheduled' },
    { tab: 'Roster & ORBAT · Structure', home: 'command', anchor: 'orbat', audience: 'member', status: 'Scheduled' },
    { tab: 'Roster & ORBAT · Ships & Seats', home: 'admin', anchor: 'seats', audience: 'member', status: 'Scheduled' },
    { tab: 'Logistics', home: 'admin', anchor: 'logistics', audience: 'member', status: 'Scheduled' },
    { tab: 'Ledger', home: 'live', anchor: 'ledger', audience: 'run-staff', status: 'Active' },
    { tab: 'Comms Plan', home: 'command', anchor: 'comms', audience: 'member', status: 'Scheduled' },
    { tab: 'Tactical Board', home: 'live', anchor: 'board', audience: 'member', status: 'Active' },
    { tab: 'Ops Log', home: 'live', anchor: 'ops-log', audience: 'member', status: 'Active' },
    { tab: 'Administer', home: 'header', anchor: 'administer', audience: 'staff', status: 'Scheduled' },
    { tab: 'S7 After Action', home: 'debrief', anchor: 'debrief', audience: 'member', status: 'Concluded' },
]);

export type ReturnSlice = 'S3' | 'S4' | 'S5' | 'S6' | 'S7';

export interface CapabilityReturn {
    /** The walkthrough's capability row (#n). */
    row: number;
    what: string;
    /** The tab it returns to, the header, or the centre (outside the shell). */
    home: OpTab | 'header' | 'centre';
    anchor: string;
    audience: HomeAudience;
    status: HomeStatus;
    slice: ReturnSlice;
}

export const RETURNS: readonly CapabilityReturn[] = Object.freeze([
    { row: 8, what: 'Calendar week and day views', home: 'centre', anchor: 'calendar-week', audience: 'member', status: 'Scheduled', slice: 'S7' },
    { row: 9, what: 'Status moves from the calendar', home: 'centre', anchor: 'calendar-status', audience: 'staff', status: 'Scheduled', slice: 'S7' },
    { row: 14, what: 'Additional places', home: 'situation', anchor: 'places', audience: 'member', status: 'Scheduled', slice: 'S3' },
    { row: 24, what: "I'm in, Maybe, Can't", home: 'header', anchor: 'intent', audience: 'member', status: 'Scheduled', slice: 'S3' },
    { row: 25, what: 'Ready before go-live', home: 'admin', anchor: 'prelive-ready', audience: 'member', status: 'Scheduled', slice: 'S5' },
    { row: 37, what: 'The command tree', home: 'command', anchor: 'command-tree', audience: 'member', status: 'Scheduled', slice: 'S4' },
    { row: 39, what: 'Seat requests', home: 'admin', anchor: 'seat-asks', audience: 'staff', status: 'Scheduled', slice: 'S5' },
    { row: 42, what: 'Paid, from the treasury', home: 'debrief', anchor: 'paid', audience: 'staff', status: 'Concluded', slice: 'S6' },
    { row: 55, what: 'Room for N', home: 'admin', anchor: 'room-for', audience: 'staff', status: 'Scheduled', slice: 'S5' },
    { row: 65, what: 'Live re-assign of command', home: 'command', anchor: 'command-reassign', audience: 'run-staff', status: 'Active', slice: 'S4' },
]);
