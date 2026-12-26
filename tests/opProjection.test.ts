import { describe, it, expect } from 'vitest';
import {
    projectOperationForViewer, operationVerdict, operationViewerFlags, operationStubOf, isOperationStaff, isOperationStub,
} from '../lib/operations/projection';
import { viewerCanSeeOperation } from '../lib/opVisibility';
import { operationChecklist, checklistGaps, notReadyWords } from '../lib/operations/checklist';
import { seatIntervals, seatTimeByMember, LATE_AFTER_MS, type SeatEventInput } from '../lib/operations/seatTime';
import { debriefFacts, durationWords } from '../lib/operations/debriefFacts';
import { projectOperationGuests, mirrorOperationForAlly, personIdsOf, type GuestPerson } from '../lib/operations/guestProjection';
import { OperationStatus, type HydratedOperation } from '../types';

// =============================================================================
// What one viewer may read of one operation (lib/operations/projection.ts), and the pure facts the
// debrief and the publish step are built on.
//   - a DRAFT is hidden from a member who is not its staff, a deputy or on its roster;
//   - a PIN operation off the roster is exactly the seven-key stub — no name, brief, roster or code;
//   - the join code and the commander's notes go to the staff and the deputies only;
//   - the operations:manage bypass holds only in the HOST org: an accepted ally's manager gets
//     the clearance and marker checks like anyone, and is never the operation's staff.
//   - a run grant makes a deputy only in the host org.
// =============================================================================

const HOST = 'org-host';
const ALLY = 'org-ally';

function op(over: Partial<HydratedOperation> = {}): HydratedOperation {
    return {
        id: 'op-1', organizationId: HOST, name: 'IRON TIDE', type: 'Combat' as HydratedOperation['type'], status: OperationStatus.Scheduled,
        ownerId: 1, description: 'Hold the gate.', isSpecial: false, joinCode: 'SECRET', commanderNotes: 'Staff only.',
        clearanceLevel: 0, limitingMarkers: [], participants: [], scheduledStart: '2026-10-10T18:00:00.000Z', scheduledEnd: '2026-10-10T21:00:00.000Z',
        createdAt: '2026-10-01T00:00:00.000Z',
        ...over,
    } as unknown as HydratedOperation;
}
const member = (over: Record<string, unknown> = {}) => ({ id: 2, organizationId: HOST, permissions: ['operations:view'], ...over });
const manager = (org = HOST) => ({ id: 3, organizationId: org, permissions: ['operations:view', 'operations:manage'] });
const NONE = { staff: false, deputy: false, onRoster: false };

describe('the verdict', () => {
    it('a draft is hidden from a member off its roster; its staff, a deputy and the roster see it', () => {
        const draft = op({ status: OperationStatus.Planning });
        expect(projectOperationForViewer(draft, member(), NONE)).toBeNull();
        expect(projectOperationForViewer(draft, member(), { ...NONE, onRoster: true })?.id).toBe('op-1');
        expect(projectOperationForViewer(draft, member(), { ...NONE, deputy: true })?.id).toBe('op-1');
        expect(projectOperationForViewer(draft, manager(), { ...NONE, staff: true })?.id).toBe('op-1');
    });

    it('a published operation is full to any member who can see it', () => {
        expect(operationVerdict(op(), member(), NONE)).toBe('full');
    });

    it('a PIN operation off the roster is the stub, with exactly its seven keys', () => {
        const pin = op({ isSpecial: true });
        const stub = projectOperationForViewer(pin, member(), NONE);
        expect(isOperationStub(stub)).toBe(true);
        expect(Object.keys(stub as object).sort()).toEqual(['id', 'isSpecial', 'scheduledEnd', 'scheduledStart', 'status', 'type', 'withheld']);
        expect(stub).toEqual({
            id: 'op-1', status: OperationStatus.Scheduled, type: 'Combat', isSpecial: true, withheld: 'code',
            scheduledStart: '2026-10-10T18:00:00.000Z', scheduledEnd: '2026-10-10T21:00:00.000Z',
        });
        expect(JSON.stringify(stub)).not.toMatch(/IRON TIDE|Hold the gate|SECRET|Staff only/);
    });

    it('a stub without times carries five keys, never an empty time', () => {
        const stub = operationStubOf({ id: 'op-9', status: 'Scheduled', type: 'Combat' as HydratedOperation['type'] });
        expect(Object.keys(stub).sort()).toEqual(['id', 'isSpecial', 'status', 'type', 'withheld']);
    });

    it('a PIN operation is full to its roster, its staff and a deputy', () => {
        const pin = op({ isSpecial: true });
        for (const flags of [{ ...NONE, onRoster: true }, { ...NONE, staff: true }, { ...NONE, deputy: true }]) {
            expect(isOperationStub(projectOperationForViewer(pin, member(), flags))).toBe(false);
        }
    });

    it('a classified or marked operation is hidden from a member without the clearance or the markers, whatever their flags', () => {
        const classified = op({ clearanceLevel: 3 });
        const marked = op({ limitingMarkers: [{ id: 7 }] as HydratedOperation['limitingMarkers'] });
        expect(projectOperationForViewer(classified, member(), { ...NONE, onRoster: true })).toBeNull();
        expect(projectOperationForViewer(marked, member(), { ...NONE, deputy: true })).toBeNull();
        expect(projectOperationForViewer(classified, member({ clearanceLevel: { level: 3 } }), NONE)?.id).toBe('op-1');
        expect(projectOperationForViewer(marked, member({ limitingMarkers: [{ id: 7 }] }), NONE)?.id).toBe('op-1');
    });
});

describe('the join code and the commander\'s notes', () => {
    it('are removed for a member and kept for the staff and a deputy', () => {
        const seen = projectOperationForViewer(op(), member(), NONE) as HydratedOperation;
        expect('joinCode' in seen).toBe(false);
        expect('commanderNotes' in seen).toBe(false);
        expect(seen.viewer).toEqual(NONE);
        for (const flags of [{ ...NONE, staff: true }, { ...NONE, deputy: true }]) {
            const full = projectOperationForViewer(op(), manager(), flags) as HydratedOperation;
            expect(full.joinCode).toBe('SECRET');
            expect(full.commanderNotes).toBe('Staff only.');
            expect(full.viewer).toEqual(flags);
        }
    });

    it('the projection never mutates the operation it was given', () => {
        const source = op();
        projectOperationForViewer(source, member(), NONE);
        expect(source.joinCode).toBe('SECRET');
        expect(source.commanderNotes).toBe('Staff only.');
        expect('viewer' in source).toBe(false);
    });
});

describe("an accepted ally's manager", () => {
    it('is held to clearance and markers on the host\'s operation; the host\'s own manager is not', () => {
        const classified = { organizationId: HOST, clearanceLevel: 3, limitingMarkers: [{ id: 7 }] };
        expect(viewerCanSeeOperation(classified, manager(ALLY))).toBe(false);
        expect(viewerCanSeeOperation(classified, manager(HOST))).toBe(true);
        // Both orgs unknown (an older caller): the bypass stands, as before.
        expect(viewerCanSeeOperation({ clearanceLevel: 3 }, { id: 3, permissions: ['operations:manage'] })).toBe(true);
    });

    it('is never the operation\'s staff, and a run grant makes a deputy only in the host org', () => {
        const hostOp = { organizationId: HOST, ownerId: 1 };
        expect(isOperationStaff(hostOp, manager(ALLY))).toBe(false);
        expect(isOperationStaff(hostOp, manager(HOST))).toBe(true);
        expect(isOperationStaff(hostOp, { id: 1, organizationId: HOST, permissions: [] })).toBe(true);
        expect(isOperationStaff(hostOp, { id: 1, organizationId: ALLY, permissions: [] })).toBe(false);
        expect(operationViewerFlags(hostOp, manager(ALLY), { onRoster: true, liveRunGrant: true })).toEqual({ staff: false, deputy: false, onRoster: true, allyOfficer: false });
        expect(operationViewerFlags(hostOp, member(), { onRoster: false, liveRunGrant: true })).toEqual({ staff: false, deputy: true, onRoster: false, allyOfficer: false });
    });

    it('the rework: an ACCEPTED ally\'s manager is that ally\'s officer — never staff, never without the accepted link, never the host\'s own', () => {
        const hostOp = { organizationId: HOST, ownerId: 1 };
        expect(operationViewerFlags(hostOp, manager(ALLY), { onRoster: false, liveRunGrant: false, acceptedAlly: true }))
            .toEqual({ staff: false, deputy: false, onRoster: false, allyOfficer: true });
        expect(operationViewerFlags(hostOp, manager(ALLY), { onRoster: false, liveRunGrant: false }).allyOfficer).toBe(false);
        expect(operationViewerFlags(hostOp, manager(HOST), { onRoster: false, liveRunGrant: false, acceptedAlly: true }).allyOfficer).toBe(false);
        expect(operationViewerFlags(hostOp, { id: 9, organizationId: ALLY, permissions: ['operations:view'] }, { onRoster: false, liveRunGrant: false, acceptedAlly: true }).allyOfficer).toBe(false);
    });

    it('a viewer with no org is never staff', () => {
        expect(isOperationStaff({ organizationId: HOST, ownerId: 1 }, { id: 3, permissions: ['operations:manage'] })).toBe(false);
        expect(isOperationStaff({ organizationId: HOST, ownerId: 1 }, null)).toBe(false);
    });
});

describe('the publish checklist', () => {
    const ready = { scheduledStart: '2026-10-10T18:00:00.000Z', description: 'Hold the gate.', seatCount: 2, commsPlanCount: 1, payoutMode: null };
    it('names its gaps in order, and the payout model never blocks', () => {
        expect(checklistGaps(operationChecklist(ready))).toEqual([]);
        expect(checklistGaps(operationChecklist({ seatCount: 0, commsPlanCount: 0, description: '  ' }))).toEqual(['start', 'mission', 'seat', 'comms']);
        expect(notReadyWords('publish', ['mission', 'comms'])).toBe('Not ready to publish: no mission line, no comms net.');
    });
    it('going live needs no start time; an unreadable start is no start', () => {
        expect(checklistGaps(operationChecklist({ ...ready, scheduledStart: null }, 'goLive'))).toEqual([]);
        expect(checklistGaps(operationChecklist({ ...ready, scheduledStart: 'soon' }))).toEqual(['start']);
        expect(notReadyWords('goLive', ['seat'])).toBe('Not ready to go live: no seat.');
    });
});

describe('seat time from the seat log', () => {
    const T0 = Date.parse('2026-10-10T18:00:00.000Z');
    const at = (min: number) => new Date(T0 + min * 60_000).toISOString();
    const run = { startMs: T0, endMs: T0 + 120 * 60_000 };
    let id = 0;
    const ev = (kind: 'claim' | 'release', userId: number | null, slotId: number | null, min: number): SeatEventInput => ({ id: ++id, kind, userId, slotId, at: at(min) });

    it('a seat claimed before go-live counts from go-live; nothing counts after the close', () => {
        const t = seatTimeByMember([ev('claim', 1, 10, -30)], run).get(1);
        expect(t).toMatchObject({ minutes: 120, late: false, firstSeatMs: T0, mainSlotId: 10 });
    });

    it('a move is a release then a claim: the time adds up across seats, and the main seat is the longest', () => {
        const t = seatTimeByMember([ev('claim', 2, 10, 0), ev('release', 2, 10, 30), ev('claim', 2, 11, 30), ev('release', 2, 11, 100)], run).get(2);
        expect(t).toMatchObject({ minutes: 100, mainSlotId: 11, late: false });
    });

    it('late is a first seat more than ten minutes after go-live', () => {
        const m = seatTimeByMember([ev('claim', 3, 10, 10), ev('claim', 4, 11, 11)], run);
        expect(m.get(3)?.late).toBe(false);
        expect(m.get(4)?.late).toBe(true);
        expect(LATE_AFTER_MS).toBe(10 * 60_000);
    });

    it('a seat held only before go-live, a deleted member and a zero-length hold count for nothing', () => {
        const m = seatTimeByMember([ev('claim', 5, 10, -60), ev('release', 5, 10, -10), ev('claim', null, 10, 5), ev('claim', 6, 10, 50), ev('release', 6, 10, 50)], run);
        expect([...m.keys()]).toEqual([]);
        expect(seatIntervals([ev('claim', 7, 10, 0)], { startMs: T0, endMs: T0 })).toEqual([]);
    });
});

describe('the debrief facts and the pre-write', () => {
    it('says what the seat log shows, in durations, never a clock time', () => {
        const T0 = Date.parse('2026-10-10T18:00:00.000Z');
        const seatTime = new Map([
            [1, { userId: 1, minutes: 118, firstSeatMs: T0, late: false, mainSlotId: 10 }],
            [2, { userId: 2, minutes: 90, firstSeatMs: T0 + 20 * 60_000, late: true, mainSlotId: 11 }],
        ]);
        const f = debriefFacts({ goLiveAt: '2026-10-10T18:00:00.000Z', closedAt: '2026-10-10T19:58:00.000Z', closed: [], rosterUserIds: [1, 2, 3], seatTime, phases: { done: 2, total: 3 } });
        expect(f).toMatchObject({ ranMinutes: 118, tookASeat: 2, neverSeated: 1, late: 1, phasesDone: 2, phasesTotal: 3 });
        expect(f.paragraph).toBe('The operation ran for 1h 58m. 2 members took a seat, 1 of them more than ten minutes after it went live. 1 member on the roster never took a seat. 2 of 3 phases were completed.');
        expect(f.paragraph).not.toMatch(/\d{1,2}:\d{2}/);
    });

    it('an unknown run length is said, never zero; nobody seated is said', () => {
        const f = debriefFacts({ goLiveAt: null, closedAt: '2026-10-10T19:58:00.000Z', closed: [], rosterUserIds: [], seatTime: new Map(), phases: { done: 0, total: 0 } });
        expect(f.paragraph).toBe('The operation ran; how long was not recorded. Nobody took a seat.');
        expect([0, 42, 60, 118].map(durationWords)).toEqual(['0m', '42m', '1h', '1h 58m']);
    });
});

// =============================================================================
// The guest projection and the ally mirror, pure (lib/operations/guestProjection.ts)
// =============================================================================

describe('the guest projection', () => {
    const GUEST = 610;
    const KEY = -4242;
    const named = (id: number, name: string) => ({ id, name, avatarUrl: `https://cdn.example/${id}.png`, rank: { id: 1, name: `Rank of ${name}`, iconUrl: '', sortOrder: 1 } });
    const joint = (): HydratedOperation => op({
        ownerId: 1, owner: named(1, 'Hana Host') as never, aarSubmittedBy: GUEST,
        participants: [
            { userId: 1, user: named(1, 'Hana Host'), timeJoined: 't', isReady: true },
            { userId: GUEST, user: named(GUEST, 'Alice Ally'), timeJoined: 't', isReady: true, roleRequested: 'Medic', shipUtilized: 'Cutlass', userShipId: 900, payoutSharePercent: 50, rsvpStatus: 'Accepted' },
        ] as never,
        log: [{ id: 1, entryType: 'INFO', logEntry: 'x', createdAt: 't', authorId: GUEST, author: named(GUEST, 'Alice Ally') }] as never,
        aarEntries: [{ id: 2, operationId: 'op-1', authorId: GUEST, author: named(GUEST, 'Alice Ally'), assigneeId: GUEST, assignee: named(GUEST, 'Alice Ally'), doneBy: GUEST, category: 'action', content: 'c', upvotes: 0, createdAt: 't' }] as never,
        shipSlots: [{
            id: 3, operationId: 'op-1', label: 'Pilot', capacity: 1, sortOrder: 0, createdAt: 't', hull: { userShipId: 5, name: 'Hull', model: null, ownerId: GUEST, held: true },
            assignments: [{ id: 4, operationId: 'op-1', slotId: 3, userId: GUEST, status: 'assigned', userShipId: 900, assignedBy: GUEST, applicant: named(GUEST, 'Alice Ally'), createdAt: 't' }],
        }] as never,
        tasks: [{ id: 5, assignedUserId: GUEST, assignedUser: named(GUEST, 'Alice Ally') }] as never,
        commandNodes: [{ id: 6, assignedUserId: GUEST, assignedUser: named(GUEST, 'Alice Ally') }] as never,
        runDeputies: [{ userId: GUEST, name: 'Alice Ally', avatarUrl: 'https://cdn.example/610.png' }],
        intents: { counts: { in: 2, maybe: 1, cant: 0 }, people: [{ userId: GUEST, intent: 'maybe', name: 'Alice Ally', avatarUrl: 'https://cdn.example/610.png' }] },
        debrief: { locksAt: null, locked: false, logged: true, vouched: true, facts: null, whoFlew: [{ userId: GUEST, seat: 'Pilot', element: null, minutes: 5, late: false }], neverSeated: [{ userId: GUEST, rosterMinutes: 1 }] },
        logistics: [{ id: 7, operationId: 'op-1', itemName: 'Medpens', quantityNeeded: 1, quantityFulfilled: 1, fulfilledByUserId: GUEST, category: 'medical', status: 'Fulfilled', createdAt: 't' }] as never,
    });
    const guests = new Map<number, GuestPerson>([[GUEST, { key: KEY, label: { handle: 'Sparrow', orgCode: 'ALLY' }, certifications: [{ id: 70, name: 'Field Medic' }] }]]);
    const own = new Set([1]);

    it('every field that names a person of another org carries the key and the label; never their id, name, avatar or rank', () => {
        const out = projectOperationGuests(joint(), own, guests);
        expect(personIdsOf(out)).toEqual([1]);
        expect(JSON.stringify(out)).not.toMatch(/Alice Ally|610\.png|Rank of Alice/);
        const guest = out.participants.find((p) => p.userId === KEY);
        expect(guest).toMatchObject({ roleRequested: 'Medic', shipUtilized: 'Cutlass', rsvpStatus: 'Accepted', user: { id: KEY, name: 'Sparrow · ALLY', avatarUrl: '' } });
        expect(guest?.guest).toEqual({ handle: 'Sparrow', orgCode: 'ALLY', certifications: [{ id: 70, name: 'Field Medic' }] });
        expect(Object.keys(guest ?? {})).not.toContain('userShipId');
        // The share is the host's own payout record (the host pays a guest; the mirror takes it off for anyone else).
        expect(guest?.payoutSharePercent).toBe(50);
        expect(out.log[0].author).toEqual({ id: KEY, name: 'Sparrow · ALLY' });
        expect(out.shipSlots?.[0].assignments[0]).not.toHaveProperty('userShipId');
        expect(out.intents?.people).toEqual([{ userId: KEY, intent: 'maybe', name: 'Sparrow · ALLY', avatarUrl: null }]);
        expect(out.runDeputies).toEqual([{ userId: KEY, name: 'Sparrow · ALLY' }]);
    });

    it("the reader's own people are untouched, and the operation given is never mutated", () => {
        const source = joint();
        const out = projectOperationGuests(source, own, guests);
        expect(out.participants.find((p) => p.userId === 1)?.user.name).toBe('Hana Host');
        expect(out.owner.name).toBe('Hana Host');
        expect(source.participants[1].user.name).toBe('Alice Ally');
        expect(personIdsOf(source)).toEqual([1, GUEST]);
    });

    it('a person of another org who was never read throws: no name is sent on a guess', () => {
        expect(() => projectOperationGuests(joint(), own, new Map())).toThrow(/was not read/);
    });
});

describe('the ally mirror', () => {
    const base = (): HydratedOperation => op({
        tracksUec: true, totalUec: 5000, totalCosts: 10, payoutMode: 'custom', commanderNotes: 'Staff only.', joinCode: 'SECRET',
        unitId: 3, unit: { id: 3, name: 'Host Lancers' } as never, discordAnnouncementChannelId: '999', commsPlan: [{ id: 'n1', label: 'Host net' }],
        participants: [{ userId: 9, user: { id: 9, name: 'Own' }, timeJoined: 't', isReady: true, payoutSharePercent: 50, payoutPaidAt: 't', payoutPaidBy: -1 }] as never,
        log: [
            { id: 1, entryType: 'ORDER', section: 'mission', logEntry: 'Hold.', createdAt: 't', authorId: -1 },
            { id: 2, entryType: 'INFO', logEntry: 'Host aside.', createdAt: 't', authorId: -1 },
            { id: 3, entryType: 'INFO', logEntry: 'Ours.', createdAt: 't', authorId: 9 },
            { id: 4, entryType: 'UEC', logEntry: 'Bounty.', createdAt: 't', authorId: -1, uecAmount: 5000 },
        ] as never,
        aarEntries: [{ id: 5, authorId: 9 }, { id: 6, authorId: -1 }, { id: 7, authorId: -1, assigneeId: 9 }] as never,
        alliedOrgs: [
            { id: 1, operationId: 'op-1', organizationId: ALLY, accepted: true, invitedAt: 't' },
            { id: 2, operationId: 'op-1', organizationId: 'org-third', accepted: true, invitedAt: 't' },
        ],
        tasks: [{ id: 8, assignedUnitId: 3, assignedUnit: { id: 3, name: 'Host Lancers' } }] as never,
        intents: { counts: { in: 1, maybe: 0, cant: 0 }, people: [] },
    });

    it('the host reads it unchanged', () => {
        const source = base();
        expect(mirrorOperationForAlly(source, HOST, new Set([9]))).toBe(source);
    });

    it("an ally's reader: no money, comms plan, staff notes, code, unit or Discord; the orders and its own lines kept", () => {
        const out = mirrorOperationForAlly(base(), ALLY, new Set([9]));
        expect(out.mirror).toBe(true);
        expect(out.tracksUec).toBe(false);
        for (const k of ['totalUec', 'totalCosts', 'payoutMode', 'commanderNotes', 'joinCode', 'unit', 'unitId', 'discordAnnouncementChannelId']) {
            expect(out, k).not.toHaveProperty(k);
        }
        expect(out.commsPlan).toEqual([]);
        expect(out.log.map((l) => l.id)).toEqual([1, 3]);
        expect(out.aarEntries?.map((e) => e.id)).toEqual([5, 7]);
        expect(out.alliedOrgs?.map((a) => a.organizationId)).toEqual([ALLY]);
        expect(out.tasks?.[0]).not.toHaveProperty('assignedUnit');
        expect(out.participants[0]).not.toHaveProperty('payoutSharePercent');
        expect(out.intents).toEqual({ counts: { in: 1, maybe: 0, cant: 0 } });
    });
});
