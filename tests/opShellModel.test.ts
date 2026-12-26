// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { OperationStatus } from '../types';
import {
    abilitiesOf, claimableSeatCount, commandMovesOf, defaultTab, headerFactsOf, intentBarShows, moveLabel, opTabsOf, planChecklistOf, shownTab, spanWords,
    statusLineOf, tabsFor, titleOf,
} from '../components/views/operations/shell/shellModel';
import { TAB_HOMES } from '../components/views/operations/shell/tabMap';
import { commandGroups, locationPatch, ordersBySection, phaseGroupsOf, placesOf, placesPatch, visibilityWords } from '../components/views/operations/plan/planModel';
import {
    activePhaseOf, alertAudience, changedLines, crewOf, filterLog, jobOf, nextPhaseOf, newSince, readinessRows, readinessSummary, seatOf, whatYouMissed,
} from '../components/views/operations/run/runModel';
import { closed, iso, lantern, logLine, MIN, NOW, participant, phase, slot, task, thresher, T_START } from './fixtures/opShellFixtures';


const day = (s: string) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(s));

describe('the tabs a status opens, and the one it opens on', () => {
    it('S M E A C before go-live, + Live from Active, + Debrief at Concluded (absent otherwise)', () => {
        const order = ['situation', 'mission', 'execution', 'admin', 'command'];
        expect(tabsFor(OperationStatus.Planning)).toEqual(order);
        expect(tabsFor(OperationStatus.Scheduled)).toEqual(order);
        expect(tabsFor(OperationStatus.Active)).toEqual([...order, 'live']);
        expect(tabsFor(OperationStatus.Concluded)).toEqual([...order, 'live', 'debrief']);
    });

    it('follows the status when the address names none, and honours one it names while the tab exists', () => {
        expect(defaultTab(OperationStatus.Planning)).toBe('situation');
        expect(defaultTab(OperationStatus.Scheduled)).toBe('situation');
        expect(defaultTab(OperationStatus.Active)).toBe('live');
        expect(defaultTab(OperationStatus.Concluded)).toBe('debrief');
        expect(shownTab(null, OperationStatus.Active)).toBe('live');
        expect(shownTab('mission', OperationStatus.Active)).toBe('mission');
        expect(shownTab('live', OperationStatus.Concluded)).toBe('live');
        expect(shownTab('debrief', OperationStatus.Scheduled)).toBe('situation');
        expect(shownTab('live', OperationStatus.Planning)).toBe('situation');
    });

    it('each tab its letter or glyph and its word; Live marked while it runs; a gap marks the tab that fixes it', () => {
        const items = opTabsOf(OperationStatus.Concluded);
        expect(items.map((i) => ('letter' in i.glyph ? i.glyph.letter : i.glyph.icon))).toEqual(['S', 'M', 'E', 'A', 'C', 'fa-bolt', 'fa-flag-checkered']);
        expect(items.map((i) => i.word)).toEqual(['Situation', 'Mission', 'Execution', 'Admin & Logistics', 'Command & Signal', 'Live', 'Debrief']);
        expect(items.find((i) => i.key === 'live')?.live).toBe(false);
        expect(opTabsOf(OperationStatus.Active).find((i) => i.key === 'live')?.live).toBe(true);
        const marked = opTabsOf(OperationStatus.Planning, ['start', 'mission', 'seat', 'comms']).filter((i) => i.gap).map((i) => i.key);
        expect(marked).toEqual(['mission', 'admin', 'command']);
    });
});

describe('the command control: one status move in the header', () => {
    const STAFF = { staff: true, deputy: false };
    const DEPUTY = { staff: false, deputy: true };
    const MEMBER = { staff: false, deputy: false };
    const moves = (op: ReturnType<typeof lantern>, who: { staff: boolean; deputy: boolean }) => commandMovesOf(op, who, NOW).map((m) => m.move);

    it('the staff: Publish then Go live now; Go live then Back to draft; Close; Reopen while unsettled and open', () => {
        expect(moves(lantern({ status: OperationStatus.Planning }), STAFF)).toEqual(['publish', 'goLive']);
        expect(moves(lantern(), STAFF)).toEqual(['goLive', 'unpublish']);
        expect(moves(thresher(), STAFF)).toEqual(['close']);
        expect(moves(closed(), STAFF)).toEqual(['reopen']);
        expect(moves(closed({ debriefLocksAt: iso(NOW - MIN) }), STAFF)).toEqual([]);
        expect(moves(closed({ settledAt: iso(NOW - MIN) }), STAFF)).toEqual([]);
    });

    it('a deputy: Go live and Close only (DEPUTY_TRANSITIONS); a member: nothing', () => {
        expect(moves(lantern(), DEPUTY)).toEqual(['goLive']);
        expect(moves(thresher(), DEPUTY)).toEqual(['close']);
        expect(moves(closed(), DEPUTY)).toEqual([]);
        for (const op of [lantern({ status: OperationStatus.Planning }), lantern(), thresher(), closed()]) expect(moves(op, MEMBER)).toEqual([]);
    });

    it('publish and go live are held to their own checklists; the others to none; going live from a draft says "now"', () => {
        const [publish, goLive] = commandMovesOf(lantern({ status: OperationStatus.Planning }), STAFF, NOW);
        expect(publish.purpose).toBe('publish');
        expect(goLive.purpose).toBe('goLive');
        expect(moveLabel(goLive, OperationStatus.Planning)).toBe('Go live now');
        expect(moveLabel(goLive, OperationStatus.Scheduled)).toBe('Go live');
        expect(commandMovesOf(thresher(), STAFF, NOW)[0].purpose).toBeNull();
    });
});

describe('the intent bar: who gets it', () => {
    it('anyone who reads the operation in full while it can be joined; never closed, never without the view permission or a viewer', () => {
        expect(intentBarShows(lantern({ status: OperationStatus.Planning }), true)).toBe(true);
        expect(intentBarShows(lantern(), true)).toBe(true);
        expect(intentBarShows(thresher(), true)).toBe(true);
        expect(intentBarShows(closed(), true)).toBe(false);
        expect(intentBarShows(lantern(), false)).toBe(false);
        expect(intentBarShows(lantern({ viewer: undefined }), true)).toBe(false);
    });
});

describe('the status line', () => {
    it('says Draft, when a scheduled one starts, how long a live one has run, and the debrief lock', () => {
        expect(statusLineOf(lantern({ status: OperationStatus.Planning }), NOW, 'UTC', day)).toEqual({ word: 'Draft', rest: '' });
        expect(statusLineOf(lantern(), NOW, 'UTC', day)).toEqual({ word: 'Scheduled', rest: 'starts Tue 20:00 · in 2h 10m' });
        expect(statusLineOf(thresher(), NOW, 'UTC', day)).toEqual({ word: 'Live', rest: '0:42 in' });
        expect(statusLineOf(closed(), NOW, 'UTC', day)).toEqual({ word: 'Concluded', rest: `debrief locks ${day(iso(NOW + 14 * 1440 * MIN))}` });
        expect(statusLineOf(closed({ debriefLocksAt: iso(NOW - MIN) }), NOW, 'UTC', day).rest).toMatch(/^debrief locked /);
    });

    it('a start that passed with nobody going live stays Scheduled: "was due"', () => {
        expect(statusLineOf(lantern({ scheduledStart: iso(NOW - 30 * MIN) }), NOW, 'UTC', day)).toEqual({ word: 'Scheduled', rest: 'was due Tue 17:20' });
    });

    it('spans read as hours and minutes; the title is the name before its dash', () => {
        expect(spanWords(130 * MIN)).toBe('2h 10m');
        expect(spanWords(45 * MIN)).toBe('45m');
        expect(spanWords(3 * 1440 * MIN + 4 * 60 * MIN)).toBe('3d 4h');
        expect(titleOf('OP LANTERN — Night SAR sweep')).toBe('OP LANTERN');
        expect(headerFactsOf(lantern({ locationText: 'Stanton > Crusader > Yela belt', clearanceLevel: 1 }), 'UTC', 'UTC'))
            .toEqual(['Night SAR sweep', 'Yela belt', '15 SEP 20:00 UTC', 'Non-Combat', 'CLR 1']);
    });
});

describe('the publish checklist, as the client reads it', () => {
    it('counts claimable seats the server\'s way: a ship with seats is not itself a seat', () => {
        expect(claimableSeatCount([{ id: 1 }, { id: 2, parentSlotId: 1 }, { id: 3, parentSlotId: 1 }, { id: 4 }] as never)).toBe(3);
        expect(claimableSeatCount([])).toBe(0);
    });

    it('names the gaps in order; a seat count it could not read is neither a gap nor done', () => {
        const op = lantern({ commsPlan: [], description: '' });
        expect(planChecklistOf(op).gaps).toEqual(['mission', 'comms']);
        const unread = planChecklistOf(lantern({ shipSlots: [], seatsUnavailable: true }));
        expect(unread.gaps).toEqual([]);
        expect(unread.items.find((i) => i.key === 'seat')).toMatchObject({ unknown: true, done: false });
        expect(planChecklistOf(lantern({ scheduledStart: undefined }), 'goLive').gaps).toEqual([]);
        // The rework: seat and comms block a publish only; going live needs neither.
        expect(planChecklistOf(lantern({ commsPlan: [], shipSlots: [] }), 'goLive').gaps).toEqual([]);
        expect(planChecklistOf(lantern({ commsPlan: [], shipSlots: [] }), 'publish').gaps).toEqual(['seat', 'comms']);
    });
});

describe('who may do what: the server\'s verdicts only (hide, never guess)', () => {
    const me = { id: 3, organizationId: 'org-1' };
    it('staff edit the order before go-live and the settings until close; a deputy runs it; a missing viewer draws nothing', () => {
        expect(abilitiesOf(lantern(), me)).toMatchObject({ staff: true, editOrder: true, editSettings: true, runStaff: true, host: true });
        expect(abilitiesOf(thresher({ viewer: { staff: true, deputy: false, onRoster: true } }), me)).toMatchObject({ editOrder: false, editSettings: true });
        expect(abilitiesOf(closed({ viewer: { staff: true, deputy: false, onRoster: true } }), me)).toMatchObject({ editSettings: false });
        expect(abilitiesOf(thresher({ viewer: { staff: false, deputy: true, onRoster: true } }), me)).toMatchObject({ staff: false, deputy: true, runStaff: true, editOrder: false });
        expect(abilitiesOf(lantern({ viewer: undefined }), me)).toMatchObject({ staff: false, deputy: false, runStaff: false, editOrder: false, editSettings: false });
        expect(abilitiesOf(lantern({ organizationId: 'org-2' }), me).host).toBe(false);
        // An accepted ally's officer, from the server's flag only, and only until the close.
        expect(abilitiesOf(thresher({ viewer: { staff: false, deputy: false, onRoster: false, allyOfficer: true } }), me)).toMatchObject({ allyOfficer: true, staff: false, runStaff: false });
        expect(abilitiesOf(closed({ viewer: { staff: false, deputy: false, onRoster: false, allyOfficer: true } }), me).allyOfficer).toBe(false);
        expect(abilitiesOf(thresher(), me).allyOfficer).toBe(false);
    });
});

describe('the order: logged orders, the command list, the places', () => {
    it('logged orders sit under their headings, oldest first; one with no heading under Execution', () => {
        const log = [
            logLine(3, 'ORDER', 'Second', NOW, 1, { section: 'mission' }),
            logLine(1, 'NOTE', 'Not an order', NOW - MIN),
            logLine(2, 'ORDER', 'First', NOW - 2 * MIN, 1, { section: 'mission' }),
            logLine(4, 'ORDER', 'Loose', NOW, 1),
        ];
        const by = ordersBySection(log as never);
        expect(by.mission.map((l) => l.logEntry)).toEqual(['First', 'Second']);
        expect(by.execution.map((l) => l.logEntry)).toEqual(['Loose']);
        expect(by.situation).toEqual([]);
    });

    it('the command list keeps the tree as groups, counts held positions, and survives a cycle', () => {
        const node = (id: number, nodeType: string, parentId?: number, assignedUserId?: number) => ({ id, label: `N${id}`, nodeType, parentId, assignedUserId, sortOrder: id });
        const groups = commandGroups([node(1, 'unit'), node(2, 'position', 1, 5), node(3, 'position', 1), node(4, 'unit', 1), node(5, 'position', 4, 6), node(6, 'command', 7), node(7, 'command', 6)] as never);
        expect(groups.map((g) => g.node.id)).toEqual([1, 6]);
        expect(groups[0].rows.map((r) => [r.node.id, r.depth])).toEqual([[2, 1], [3, 1], [4, 1], [5, 2]]);
        expect(groups[0]).toMatchObject({ filled: 2, positions: 3 });
        // 6 and 7 point at each other (no root): neither is lost.
        const cyc = commandGroups([node(7, 'command', 6), node(6, 'command', 7)] as never);
        expect(cyc.map((g) => [g.node.id, g.rows.map((r) => r.node.id)])).toEqual([[6, [7]]]);
    });

    it('phases carry their tasks and milestones; work outside a phase is a first "General" group', () => {
        const groups = phaseGroupsOf({
            phases: [phase(2, 'B', '', 1), phase(1, 'A', '', 0)] as never,
            tasks: [task(9, 'loose', undefined), task(8, 'in A', 1)] as never,
            scheduleEntries: [],
        });
        expect(groups.map((g) => g.phase?.name ?? 'General')).toEqual(['General', 'A', 'B']);
        expect(groups[1].tasks.map((t) => t.title)).toEqual(['in A']);
    });

    it('the location a save sends', () => {
        expect(locationPatch('Grim HEX', ' Grim HEX ')).toEqual({});
        expect(locationPatch('Grim HEX', '')).toEqual({ locationText: null, locationId: null });
        expect(locationPatch('Grim HEX', ' Lorville ')).toEqual({ locationText: 'Lorville' });
    });

    it('the places (#13, #14): the primary, then the others each once; legacy rows only when no text was written', () => {
        expect(placesOf(lantern({ locationText: 'Yela belt', additionalLocationTexts: ['Grim HEX', ' Yela belt ', 'Grim HEX', ''] }))).toEqual({ primary: 'Yela belt', more: ['Grim HEX'] });
        expect(placesOf(lantern({ locationText: undefined, location: { id: 1, name: 'Lorville' }, additionalLocations: [{ id: 2, name: 'Area18' }] } as never))).toEqual({ primary: 'Lorville', more: ['Area18'] });
        expect(placesOf(lantern({ locationText: undefined }))).toEqual({ primary: null, more: [] });
    });

    it('the other places a save sends: nothing when unchanged (spaces and blanks aside), else the clean list', () => {
        expect(placesPatch(['Grim HEX'], [' Grim HEX ', ''])).toEqual({});
        expect(placesPatch(['Grim HEX'], ['Grim HEX', 'Area18'])).toEqual({ additionalLocationTexts: ['Grim HEX', 'Area18'] });
        expect(placesPatch(['Grim HEX', 'Area18'], ['Area18', 'Grim HEX'])).toEqual({ additionalLocationTexts: ['Area18', 'Grim HEX'] });
        expect(placesPatch(['Grim HEX'], [])).toEqual({ additionalLocationTexts: [] });
    });

    it('who can see it, in words', () => {
        expect(visibilityWords(lantern({ clearanceLevel: 2, isSpecial: true, limitingMarkers: [{ id: 1, name: 'SAR', code: 'SAR CERT' }],
            alliedOrgs: [{ id: 1, organizationId: 'o2', accepted: true, profile: { displayName: 'Crusader Sec' } }, { id: 2, organizationId: 'o3', accepted: false }] } as never)))
            .toEqual(['Clearance 2+', 'SAR CERT', 'Code required', 'Crusader Sec']);
    });
});

describe('RUN: your job right now', () => {
    it('is your first open task in the open phase', () => {
        expect(jobOf(thresher(), 2)).toEqual({ text: 'Screen the salvage hull to Port Olisar.', source: 'task', taskId: 1 });
    });

    it('else the open phase\'s description: another\'s task, a done task, a task in another phase are not yours now', () => {
        expect(jobOf(thresher(), 3)).toEqual({ text: 'Hold the screen around the hull.', source: 'phase' });
        expect(jobOf(thresher({ tasks: [task(1, 'Done already', 2, { assignedUserId: 2, status: 'Completed' })] }), 2).source).toBe('phase');
        expect(jobOf(thresher({ tasks: [task(1, 'Later', 3, { assignedUserId: 2 })] }), 2).source).toBe('phase');
    });

    it('else the mission line; with none of the three, nothing is invented', () => {
        const noPhase = thresher({ phases: [phase(1, 'A', 'x', 0, 'Pending')] });
        expect(jobOf(noPhase, 2)).toEqual({ text: 'Escort a salvage hull from Everus to Port Olisar.', source: 'mission' });
        expect(jobOf(thresher({ phases: [phase(2, 'B', '', 0, 'Active')], tasks: [], description: '' }), 2)).toEqual({ text: '', source: 'none' });
    });

    it('the open phase is "2 of 4"; the next to open is 3; at the last there is none', () => {
        expect(activePhaseOf(thresher())).toMatchObject({ index: 2, total: 4 });
        expect(nextPhaseOf(thresher())).toMatchObject({ index: 3 });
        expect(nextPhaseOf(thresher({ phases: [phase(1, 'A', '', 0, 'Completed'), phase(2, 'B', '', 1, 'Active')] }))).toBeNull();
    });

    it('a seat on a ship reads "Seat 1 · Pilot"; an element held as one seat reads as the element', () => {
        expect(seatOf(thresher(), 2)).toMatchObject({ seatWords: 'Seat 1 · Pilot', element: { label: 'Vanduul-Bait' } });
        const group = thresher({ shipSlots: [slot(40, 'Shrike flight', { capacity: 2 }, [12])] });
        expect(seatOf(group, 12)).toMatchObject({ seatWords: 'Shrike flight' });
        expect(seatOf(thresher(), 13)).toBeNull();
    });
});

describe('RUN: your crew (1c)', () => {
    it('a seat of several places lists every holder — the viewer among them — and one open row while a place is free', () => {
        const op = thresher({ shipSlots: [slot(40, 'Shrike flight', { capacity: 3 }, [12, 13])], participants: [participant(12, { isReady: true }), participant(13)] });
        const crew = crewOf(op, 13);
        expect(crew?.element.label).toBe('Shrike flight');
        expect(crew?.seats.map((c) => [c.holder?.name ?? null, c.mine, c.holder?.ready ?? null])).toEqual([['Dov Keel', false, true], ['Ida Merrow', true, false], [null, false, null]]);
        expect(new Set(crew?.seats.map((c) => c.key)).size).toBe(3);
    });

    it('a full seat of several has no open row; a one-place seat stays one row', () => {
        const full = crewOf(thresher({ shipSlots: [slot(40, 'Shrike flight', { capacity: 2 }, [12, 13])], participants: [participant(12), participant(13)] }), 12);
        expect(full?.seats.map((c) => c.holder?.name ?? null)).toEqual(['Dov Keel', 'Ida Merrow']);
        expect(crewOf(thresher(), 2)?.seats.map((c) => [c.words, c.holder?.name ?? null, c.mine])).toEqual([
            ['Seat 1 · Pilot', 'Kael Drexler', true], ['Seat 2 · Turret', 'Mira Sovik', false], ['Seat 3 · Turret', null, false],
        ]);
    });
});

describe('RUN: the wall\'s readiness, worst first', () => {
    it('orders Not ready, then a lapsed shift, then ready, seated or not (a seat is optional); the ready are not nudged', () => {
        const lapsed = { id: 's', userId: 7, startedAt: iso(NOW - 200 * MIN), endsAt: iso(NOW - 6 * MIN), endedAt: null, state: 'lapsed' };
        const rows = readinessRows(thresher(), { shiftOf: (id) => (id === 7 ? lapsed as never : null), nowMs: NOW });
        expect(rows.map((r) => [r.name, r.word])).toEqual([
            ['Lena Brandt', 'Not ready'], ['Tam Corrin', 'Not ready'], ['Odis Vane', 'Lapsed'],
            ['Kael Drexler', 'Ready'], ['Mira Sovik', 'Ready'], ['Rhea Voss', 'Ready'],
        ]);
        expect(rows.find((r) => r.name === 'Lena Brandt')).toMatchObject({ seatWords: 'Nightjar · Seat 1 · Pilot', sub: null });
        // Tam has no seat: his row carries no seat words (the wall says "No seat" there), and he is not ready like anyone.
        expect(rows.find((r) => r.name === 'Tam Corrin')).toMatchObject({ seatWords: null, word: 'Not ready' });
        expect(rows.find((r) => r.word === 'Lapsed')?.sub).toBe('Shift ran out 6 min ago · seat held');
        expect(rows.filter((r) => r.nudgeable).map((r) => r.word)).toEqual(['Not ready', 'Not ready', 'Lapsed']);
        expect(readinessSummary(rows)).toEqual({ ready: 3, total: 6, pct: 50, notReady: 3 });
    });

    it('a lapsed shift without a seat is plain Not ready: there is no seat to hold', () => {
        const lapsed = { id: 's', userId: 10, startedAt: iso(NOW - 200 * MIN), endsAt: iso(NOW - 6 * MIN), endedAt: null, state: 'lapsed' };
        const rows = readinessRows(thresher(), { shiftOf: (id) => (id === 10 ? lapsed as never : null), nowMs: NOW });
        expect(rows.find((r) => r.name === 'Tam Corrin')?.word).toBe('Not ready');
    });

    it('with duty off nobody reads Lapsed', () => {
        expect(readinessRows(thresher(), { shiftOf: null, nowMs: NOW }).some((r) => r.word === 'Lapsed')).toBe(false);
    });

    it('a broadcast reaches the roster minus those who declined', () => {
        expect(alertAudience(thresher({ participants: [participant(1), participant(2, { rsvpStatus: 'Declined' }), participant(3)] }))).toBe(2);
    });
});

describe('RUN: the log', () => {
    it('what you missed is the last three orders, broadcasts and phase moves, in the order they happened', () => {
        expect(whatYouMissed(thresher().log).map((l) => l.id)).toEqual([102, 103, 105]);
    });

    it('what changed leaves the money out, newest first; "new" is what arrived after the last look', () => {
        const lines = changedLines(thresher().log);
        expect(lines.map((l) => l.id)).toEqual([105, 104, 103, 102, 101]);
        expect(newSince(lines, T_START + 30 * MIN)).toBe(3);
        expect(newSince(lines, null)).toBe(0);
    });

    it('the wall filters to the orders (orders, broadcasts, emergency messages) or to the status changes', () => {
        expect(filterLog(thresher().log, 'orders').map((l) => l.id)).toEqual([105, 103]);
        expect(filterLog(thresher().log, 'status').map((l) => l.id)).toEqual([102, 101]);
    });
});

describe('every one of the sixteen old tabs has a home on a tab (1f, the rework)', () => {
    it('lists the sixteen destinations (and the ORBAT sub-views), each with a tab and a mark', () => {
        const tabs = TAB_HOMES.map((h) => h.tab);
        for (const t of ['My Status', 'Overview', 'Command', 'S1 Situation', 'S2 Mission', 'S3 Execution', 'S4 Admin & Log', 'S5 Cmd & Sig',
            'Logistics', 'Ledger', 'Comms Plan', 'Tactical Board', 'Ops Log', 'Administer', 'S7 After Action']) {
            expect(tabs).toContain(t);
        }
        expect(tabs.some((t) => t.startsWith('Roster & ORBAT'))).toBe(true);
        expect(new Set(TAB_HOMES.map((h) => `${h.home}:${h.anchor}:${h.audience}`)).size).toBe(TAB_HOMES.length);
        // The old S-numbers live on only as the old names; each lands on its SMEAC tab.
        expect(TAB_HOMES.find((h) => h.tab === 'S1 Situation')?.home).toBe('situation');
        expect(TAB_HOMES.find((h) => h.tab === 'S5 Cmd & Sig')?.home).toBe('command');
    });
});
