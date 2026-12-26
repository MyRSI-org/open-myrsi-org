import { describe, it, expect } from 'vitest';
import { motionPassage, motionVerbs } from '../components/views/government/motions/motionModel';
import { MOTION_QUICK } from '../components/views/government/shell/govList';
import { MOTION_LIST_STATUSES } from '../lib/governmentReads';
import { MotionStatus } from '../types';

// An Open motion its mover withdrew (gov:withdraw_motion), the pure half: who is offered Withdraw motion, the rail of a
// withdrawn motion, and the Motions list's stage row still a partition of its statuses.

const record = (status: string, createdBy: { id: number } | null = { id: 5 }) => ({
    motion: { status, createdBy, closesAt: null, restrictedToOfficeIds: [], restrictedOffices: [] }, me: { hasVoted: false }, voted: null,
}) as never;
const viewer = (id: number | null, canManage = false) => ({ id, canManage, canParticipate: true, liveOfficeIds: [] });

describe('Withdraw motion is the mover’s, on an Open motion only', () => {
    it('the mover is offered it with or without gov:manage; nobody else, and in no other status', () => {
        expect(motionVerbs(record('Open'), viewer(5), 0)).toMatchObject({ withdraw: true, cancel: false, openVote: false });
        expect(motionVerbs(record('Open'), viewer(5, true), 0)).toMatchObject({ withdraw: true, cancel: true });
        expect(motionVerbs(record('Open'), viewer(6, true), 0)).toMatchObject({ withdraw: false, cancel: true });
        expect(motionVerbs(record('Open', null), viewer(null), 0).withdraw).toBe(false);
        for (const status of MOTION_LIST_STATUSES.filter((s) => s !== 'Open')) expect(motionVerbs(record(status), viewer(5, true), 0).withdraw, status).toBe(false);
        expect(motionVerbs(record('Withdrawn'), viewer(5, true), 0)).toMatchObject({ openVote: false, conclude: false, cancel: false, vote: false });
    });
});

describe('a withdrawn motion', () => {
    it('ends its rail in its own word, quiet', () => {
        const rail = motionPassage(record('Withdrawn'));
        expect(rail.steps.map((s) => s.label)).toEqual(['Raised', 'Withdrawn']);
        expect(rail.steps[1]).toMatchObject({ tone: 'mute' });
        expect(rail.current).toBe('');
    });

    it('is listed: every status sits in exactly one pill, Withdrawn in its own', () => {
        expect([...MOTION_LIST_STATUSES].sort()).toEqual(Object.values(MotionStatus).sort());
        const all = MOTION_QUICK.flatMap((o) => [...(o.statuses ?? [])]);
        expect([...all].sort()).toEqual([...MOTION_LIST_STATUSES].sort());
        expect(MOTION_QUICK.find((o) => o.statuses?.includes('Withdrawn'))?.label).toBe('Withdrawn');
    });
});
