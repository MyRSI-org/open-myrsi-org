import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// Awarding one commendation to several members is ONE bulk call
// =============================================================================
// Admin › Commendations › Award fired one `admin:award_commendation` per picked member, in parallel:
// forty members were forty notify() calls, forty notification_update emits on the base channel and
// forty main refreshes, while the server's bulk path sat unused. The modal now sends one member
// through the single award and several through `admin:bulk_grant_commendation`, in calls of at most
// the server's 100, and says what it did.
//
// The dispatcher is faked the way the server behaves: the bulk call refuses more than 100 ids
// (bulkAwardCommendation throws), awards only ids in the org, answers { updated, total, skipped },
// and each call is ONE notice to the members it awarded (tellCommended once per call).

const h = vi.hoisted(() => ({
    members: [] as Array<{ id: number; name: string; avatarUrl: string; rank: null }>,
    me: 9000,
    inOrg: new Set<number>(),
    calls: [] as Array<{ action: string; payload: { targetUserIds: number[]; commendationId: number; reason: string } }>,
    notices: [] as number[][],
    failOnCall: null as number | null,
    awardCommendation: vi.fn(async (..._a: unknown[]) => undefined),
    refreshRosterSoon: vi.fn(),
    addToast: vi.fn(),
}));

vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({ members: h.members, awardCommendation: h.awardCommendation, refreshRosterSoon: h.refreshRosterSoon }),
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: { id: h.me } }) }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({
        rpcAction: async (action: string, payload: { targetUserIds: number[]; commendationId: number; reason: string }) => {
            h.calls.push({ action, payload });
            if (action !== 'admin:bulk_grant_commendation') throw new Error(`unexpected ${action}`);
            if (h.failOnCall === h.calls.length) throw new Error('The commendations were not awarded.');
            if (payload.targetUserIds.length > 100) throw new Error(`bulkAwardCommendation: bulk action capped at 100 users per call (got ${payload.targetUserIds.length}).`);
            const awarded = [...new Set(payload.targetUserIds)].filter((id) => h.inOrg.has(id));
            h.notices.push(awarded);
            return { updated: awarded.length, total: payload.targetUserIds.length, skipped: payload.targetUserIds.length - awarded.length };
        },
    }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast }) }));

const AwardCommendationModal = (await import('../components/modals/AwardCommendationModal')).default;

const COMMENDATION = { id: 7, name: 'Rescue Star' } as never;
const seedMembers = (n: number) => {
    h.members = Array.from({ length: n }, (_, i) => ({ id: i + 1, name: `Pilot ${String(i + 1).padStart(3, '0')}`, avatarUrl: '', rank: null }));
    h.inOrg = new Set(h.members.map((m) => m.id));
};
const pick = (...ids: number[]) => ids.forEach((id) => fireEvent.click(screen.getByText(`Pilot ${String(id).padStart(3, '0')}`)));
const cite = (text: string) => fireEvent.change(screen.getByRole('textbox', { name: /citation/i }), { target: { value: text } });
const award = async () => { await act(async () => { fireEvent.click(screen.getByRole('button', { name: /award selected/i })); }); };
const bulkCalls = () => h.calls.filter((c) => c.action === 'admin:bulk_grant_commendation');

let onClose: ReturnType<typeof vi.fn<() => void>>;
beforeEach(() => {
    h.calls = [];
    h.me = 9000;
    h.notices = [];
    h.failOnCall = null;
    h.awardCommendation.mockClear();
    h.refreshRosterSoon.mockClear();
    h.addToast.mockClear();
    onClose = vi.fn();
});
afterEach(cleanup);

const open = () => render(<AwardCommendationModal isOpen onClose={onClose} commendation={COMMENDATION} />);

describe('the presser is not on the list', () => {
    it('the server refuses a commendation to yourself, and with it a whole call: you cannot be picked', async () => {
        seedMembers(3);
        h.me = 2;
        open();
        expect(screen.getByText('Pilot 001')).toBeInTheDocument();
        expect(screen.queryByText('Pilot 002')).toBeNull();
        expect(screen.getByText('Pilot 003')).toBeInTheDocument();
    });
});

describe('several members: one bulk call, one notice', () => {
    it('three members are ONE admin:bulk_grant_commendation with the trimmed citation, and one notice', async () => {
        seedMembers(5);
        open();
        pick(1, 3, 4);
        cite('  For the Yela evacuation.  ');
        await award();
        expect(h.awardCommendation).not.toHaveBeenCalled();
        expect(bulkCalls()).toHaveLength(1);
        expect(bulkCalls()[0].payload).toEqual({ targetUserIds: [1, 3, 4], commendationId: 7, reason: 'For the Yela evacuation.' });
        expect(h.notices).toEqual([[1, 3, 4]]);
        expect(h.refreshRosterSoon).toHaveBeenCalledTimes(1);
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('one member is the single award, as before', async () => {
        seedMembers(3);
        open();
        pick(2);
        cite('Brought four people home.');
        await award();
        expect(h.awardCommendation).toHaveBeenCalledTimes(1);
        expect(h.awardCommendation).toHaveBeenCalledWith(2, 7, 'Brought four people home.');
        expect(bulkCalls()).toHaveLength(0);
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    // 150 label clicks: slow under a loaded parallel run, so these two carry their own budget.
    it('150 members are two calls within the server cap (100 + 50): two notices, not 150', { timeout: timeBudget(30_000) }, async () => {
        seedMembers(150);
        open();
        pick(...h.members.map((m) => m.id));
        cite('Operation Longshot.');
        await award();
        expect(bulkCalls().map((c) => c.payload.targetUserIds.length)).toEqual([100, 50]);
        expect(h.notices).toHaveLength(2);
        expect(h.notices.flat().sort((a, b) => a - b)).toEqual(h.members.map((m) => m.id));
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});

describe('it says what it did', () => {
    it('a member the org no longer holds is not claimed: "Awarded to 2 of 3"', async () => {
        seedMembers(3);
        h.inOrg.delete(2);
        open();
        pick(1, 2, 3);
        cite('For the Yela evacuation.');
        await award();
        expect(h.addToast).toHaveBeenCalledTimes(1);
        expect(h.addToast.mock.calls[0][0]).toBe('Awarded to 2 of 3');
        expect(h.addToast.mock.calls[0][3]).toMatchObject({ variant: 'warning' });
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('a refused first call awards nobody, says so in the server\'s words, and keeps the dialog and the picks', async () => {
        seedMembers(3);
        h.failOnCall = 1;
        open();
        pick(1, 2);
        cite('For the Yela evacuation.');
        await award();
        // Said in the dialog (a toast would sit under its backdrop), in the server's words.
        expect(screen.getByRole('alert')).toHaveTextContent('Not awarded. The commendations were not awarded.');
        expect(h.addToast).not.toHaveBeenCalled();
        expect(onClose).not.toHaveBeenCalled();
        expect(screen.getByText('2 selected')).toBeInTheDocument();
        expect(h.refreshRosterSoon).not.toHaveBeenCalled();
    });

    it('a later call that fails: "Awarded to 100 of 150", and trying again awards only the 50 still owed', { timeout: timeBudget(30_000) }, async () => {
        seedMembers(150);
        h.failOnCall = 2;
        open();
        pick(...h.members.map((m) => m.id));
        cite('Operation Longshot.');
        await award();
        expect(screen.getByRole('alert')).toHaveTextContent('Awarded to 100 of 150. The commendations were not awarded.');
        expect(h.addToast).not.toHaveBeenCalled();
        expect(onClose).not.toHaveBeenCalled();
        expect(screen.getByText('50 selected')).toBeInTheDocument();
        expect(h.refreshRosterSoon).toHaveBeenCalledTimes(1);

        h.failOnCall = null;
        await award();
        const last = bulkCalls()[bulkCalls().length - 1].payload.targetUserIds;
        expect(last).toHaveLength(50);
        expect(last.every((id) => id > 100)).toBe(true);
        // Nobody was awarded twice across the two presses.
        const awarded = h.notices.flat();
        expect(new Set(awarded).size).toBe(awarded.length);
        expect(awarded).toHaveLength(150);
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});
