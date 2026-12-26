// Builders for the op shell's tests (PLAN, RUN, the shell). Plain data, no mocks: each test file mocks its
// own contexts. Ids and names follow the drawings (OP LANTERN scheduled, OP THRESHER live).
import {
    OperationStatus, OperationType,
    type HydratedOperation, type OperationLogEntry, type OperationPhase, type OperationShipSlot, type OperationTask,
} from '../../types';

type Participant = HydratedOperation['participants'][number];

export const NOW = Date.parse('2026-09-15T17:50:00Z');
export const MIN = 60_000;
export const iso = (ms: number): string => new Date(ms).toISOString();

const NAMES: Record<number, string> = {
    1: 'Rhea Voss', 2: 'Kael Drexler', 3: 'Mira Sovik', 4: 'Jax Ornell', 5: 'Pell Amaro', 6: 'Nia Halden', 7: 'Odis Vane',
    8: 'Bex Roan', 9: 'Lena Brandt', 10: 'Tam Corrin', 11: 'Sable Voss', 12: 'Dov Keel', 13: 'Ida Merrow',
};

export const person = (id: number) => ({ id, name: NAMES[id] ?? `Member ${id}`, avatarUrl: '', organizationId: 'org-1' });

export function participant(id: number, extra: Record<string, unknown> = {}): Participant {
    return { userId: id, user: person(id), timeJoined: iso(NOW - 600 * MIN), isReady: false, attendanceStatus: 'Registered', rsvpStatus: 'Accepted', ...extra } as unknown as Participant;
}

let seq = 1;
export function slot(id: number, label: string, extra: Record<string, unknown> = {}, holders: number[] = []): OperationShipSlot {
    return {
        id, operationId: 'op', label, capacity: 1, sortOrder: id, createdAt: iso(NOW - 1440 * MIN),
        assignments: holders.map((u) => ({ id: seq++, operationId: 'op', slotId: id, userId: u, status: 'assigned', createdAt: iso(NOW - 600 * MIN) })),
        ...extra,
    } as unknown as OperationShipSlot;
}

export function phase(id: number, name: string, description: string, sortOrder: number, status = 'Pending', extra: Record<string, unknown> = {}): OperationPhase {
    return { id, operationId: 'op', name, description, phaseType: 'sequential', sortOrder, status, createdAt: iso(NOW - 1440 * MIN), ...extra } as unknown as OperationPhase;
}

export function task(id: number, title: string, phaseId: number | undefined, extra: Record<string, unknown> = {}): OperationTask {
    return { id, operationId: 'op', title, taskType: 'primary', phaseId, status: 'Pending', priority: 'Normal', sortOrder: id, createdAt: iso(NOW), ...extra } as unknown as OperationTask;
}

export function logLine(id: number, entryType: string, logEntry: string, at: number, author: number | null = 1, extra: Record<string, unknown> = {}): OperationLogEntry {
    return { id, entryType, logEntry, createdAt: iso(at), ...(author ? { author: person(author) } : {}), ...extra } as unknown as OperationLogEntry;
}

/** OP LANTERN, scheduled for 20:00, seen by its commander unless `viewer` says otherwise. */
export function lantern(over: Partial<HydratedOperation> & Record<string, unknown> = {}): HydratedOperation {
    const start = Date.parse('2026-09-15T20:00:00Z');
    return {
        id: '4b71c9e2-5a3d-4c11-9b7e-0f3a2d1c5e88', name: 'OP LANTERN — Night SAR sweep', ownerId: 1, owner: person(1), organizationId: 'org-1',
        status: OperationStatus.Scheduled, type: OperationType.NonCombat, tracksUec: false, totalUec: 0, totalCosts: 0, payoutMode: 'equal',
        description: 'Sweep the Yela belt for distress beacons.', situation: 'Two caution flags on the belt.', roe: 'Return fire only.',
        commanderNotes: 'Pair the recruits with Mira.', createdAt: iso(NOW - 2880 * MIN), updatedAt: iso(NOW),
        scheduledStart: iso(start), scheduledEnd: iso(start + 120 * MIN), isSpecial: false, clearanceLevel: 0, isTraining: false,
        limitingMarkers: [], isJoint: false, commsPlan: [{ id: 'n1', provider: 'op_radio', purpose: 'OPS-LANTERN' }], log: [],
        viewer: { staff: true, deputy: false, onRoster: true }, runDeputies: [],
        participants: [participant(1), participant(2), participant(3), participant(10)],
        phases: [phase(1, 'Form up at Grim HEX', 'Seats claimed, ready call.', 0), phase(2, 'Sweep grid west to east', 'Call every beacon.', 1)],
        scheduleEntries: [], tasks: [], logistics: [], commandNodes: [],
        shipSlots: [
            slot(20, 'Vanduul-Bait'), slot(21, 'Seat 1', { parentSlotId: 20, seatRole: 'Pilot' }, [2]), slot(22, 'Seat 2', { parentSlotId: 20, seatRole: 'Turret' }, [3]),
            slot(23, 'Seat 3', { parentSlotId: 20, seatRole: 'Turret' }),
        ],
        ...over,
    } as unknown as HydratedOperation;
}

export const T_START = NOW - (42 * MIN + 18_000);

/** Kael (2) holds Vanduul-Bait seat 1 and the open phase's task. */
export function thresher(over: Partial<HydratedOperation> & Record<string, unknown> = {}): HydratedOperation {
    return {
        id: '9c2e7f10-3b4d-4a6e-8f21-7d5c3b2a1e09', name: 'OP THRESHER — Hull salvage escort', ownerId: 1, owner: person(1), organizationId: 'org-1',
        status: OperationStatus.Active, type: OperationType.PvE, tracksUec: true, totalUec: 0, totalCosts: 0, payoutMode: 'weighted', liveStatus: 'Engaged',
        description: 'Escort a salvage hull from Everus to Port Olisar.', roe: 'Return fire only.',
        createdAt: iso(NOW - 2880 * MIN), updatedAt: iso(NOW), scheduledStart: iso(T_START), scheduledEnd: iso(T_START + 120 * MIN), activeStartTime: iso(T_START),
        isSpecial: false, clearanceLevel: 0, isTraining: false, limitingMarkers: [], isJoint: false,
        commsPlan: [{ id: 'n1', provider: 'op_radio', purpose: 'OPS-THRESHER' }],
        viewer: { staff: false, deputy: false, onRoster: true }, runDeputies: [],
        participants: [
            participant(1, { isReady: true }), participant(2, { isReady: true, liveStatus: 'Engaged' }), participant(3, { isReady: true }),
            participant(9), participant(7), participant(10),
        ],
        phases: [
            phase(1, 'Form up at Everus', 'Seats claimed, ready call.', 0, 'Completed'),
            phase(2, 'Escort leg to Olisar', 'Hold the screen around the hull.', 1, 'Active'),
            phase(3, 'Push the wreck field', 'Escorts hold the perimeter.', 2),
            phase(4, 'Cash out, debrief', 'Sell the haul.', 3),
        ],
        tasks: [task(1, 'Screen the salvage hull to Port Olisar.', 2, { assignedUserId: 2, status: 'Active' })],
        scheduleEntries: [], logistics: [], commandNodes: [],
        shipSlots: [
            slot(20, 'Vanduul-Bait', { liveStatus: 'Engaged' }), slot(21, 'Seat 1', { parentSlotId: 20, seatRole: 'Pilot' }, [2]),
            slot(22, 'Seat 2', { parentSlotId: 20, seatRole: 'Turret' }, [3]), slot(23, 'Seat 3', { parentSlotId: 20, seatRole: 'Turret' }),
            slot(30, 'Nightjar'), slot(31, 'Seat 1', { parentSlotId: 30, seatRole: 'Pilot' }, [9]), slot(32, 'Seat 2', { parentSlotId: 30, seatRole: 'Turret' }, [7]),
        ],
        log: [
            logLine(101, 'STATUS_CHANGE', 'Rhea Voss took the operation live', T_START),
            logLine(102, 'PHASE', 'Rhea Voss opened Escort leg to Olisar (Form up at Everus completed)', T_START + 14 * MIN),
            logLine(103, 'ORDER', 'Stay inside 2km, call contacts.', T_START + 31 * MIN, 1, { section: 'execution' }),
            logLine(104, 'NOTE', 'Waypoint 3 reached.', T_START + 38 * MIN, 3),
            logLine(105, 'ALERT', 'Operations Alert: Two contacts on the hull’s six', T_START + 41 * MIN),
            logLine(106, 'UEC_DEPOSIT', 'Rhea Voss deposited 1000 aUEC', T_START + 40 * MIN),
        ],
        ...over,
    } as unknown as HydratedOperation;
}

/** A closed operation (DEBRIEF), its window open. */
export function closed(over: Partial<HydratedOperation> & Record<string, unknown> = {}): HydratedOperation {
    return thresher({
        status: OperationStatus.Concluded, activeEndTime: iso(NOW - 12 * MIN), debriefLocksAt: iso(NOW + 14 * 1440 * MIN), ...over,
    });
}
