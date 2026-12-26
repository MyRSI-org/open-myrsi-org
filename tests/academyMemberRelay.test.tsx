import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, act, waitFor } from '@testing-library/react';

// =============================================================================
// The member's relay: `academy_update` is a staff event, so a member's screens read again when their inbox (re-read on
// their own id-only notification_update) brings an Academy row it had not seen. The inbox's first load is the baseline
// (no read); a row about anything else reads nothing; a row seen before reads nothing again; with no inbox mounted the
// relay does nothing. Learning's read is wired to it.
// =============================================================================

const inbox = vi.hoisted(() => ({ value: null as null | { loaded: boolean; notifications: unknown[] } }));
vi.mock('../contexts/PersistentNotificationsContext', () => ({ usePersistentNotificationsIfAny: () => inbox.value }));
const reads = vi.hoisted(() => [] as string[]);
vi.mock('../services/apiService', () => ({ default: { getStateSubset: async (s: string) => { reads.push(s); return { academyLearning: {} }; } } }));

import { academyRowsArrived, useAcademyMemberRelay } from '../hooks/useAcademyMemberRelay';
import { useAcademyLearning } from '../components/views/academy/learning/useAcademyLearning';
import type { PersistentNotification } from '../types';

const row = (id: number, more: Partial<PersistentNotification> = {}): PersistentNotification => ({
    id, type: 'academy_run_nudge', title: 'A run needs your answer', body: '', link: 'academy', metadata: {}, readAt: null, createdAt: '2026-10-21T00:00:00.000Z',
    kind: 'fyi', category: 'about_me', source: 'academy', sourceId: 's1', resolvedAt: null, resolvedBy: null, voice: null, recipients: null, ...more,
});

function Learning() {
    useAcademyLearning();
    return null;
}

function Probe({ onArrive }: { onArrive: () => void }) {
    useAcademyMemberRelay(onArrive);
    return null;
}

describe('the relay rule', () => {
    it('the first load is the baseline; a new Academy row arrives; a row about anything else, or one seen, does not', () => {
        const first = academyRowsArrived(null, [row(1), row(2, { source: 'operations', type: 'op_update' })]);
        expect(first.arrived).toBe(false);
        expect([...first.seen]).toEqual([1]);
        expect(academyRowsArrived(first.seen, [row(1)]).arrived).toBe(false);
        expect(academyRowsArrived(first.seen, [row(3, { source: 'government', type: 'gov_vote' }), row(1)]).arrived).toBe(false);
        expect(academyRowsArrived(first.seen, [row(4), row(1)]).arrived).toBe(true);
        expect(academyRowsArrived(first.seen, [row(5, { source: null, type: 'academy_enrolled' })]).arrived).toBe(true);
    });
});

describe('useAcademyMemberRelay', () => {
    it('reads again once per Academy row that arrives, never on the first load or another module\'s row', async () => {
        const onArrive = vi.fn();
        inbox.value = { loaded: false, notifications: [] };
        const r = render(<Probe onArrive={onArrive} />);
        inbox.value = { loaded: true, notifications: [row(1)] };
        r.rerender(<Probe onArrive={onArrive} />);
        expect(onArrive).not.toHaveBeenCalled();
        inbox.value = { loaded: true, notifications: [row(9, { source: 'operations', type: 'op_update' }), row(1)] };
        r.rerender(<Probe onArrive={onArrive} />);
        expect(onArrive).not.toHaveBeenCalled();
        inbox.value = { loaded: true, notifications: [row(10), row(9, { source: 'operations', type: 'op_update' }), row(1)] };
        await act(async () => { r.rerender(<Probe onArrive={onArrive} />); });
        expect(onArrive).toHaveBeenCalledTimes(1);
        // The same inbox read again (a new array, the same rows): nothing new.
        inbox.value = { loaded: true, notifications: [row(10), row(9, { source: 'operations', type: 'op_update' }), row(1)] };
        r.rerender(<Probe onArrive={onArrive} />);
        expect(onArrive).toHaveBeenCalledTimes(1);
    });

    it('with no inbox mounted it does nothing', () => {
        const onArrive = vi.fn();
        inbox.value = null;
        const r = render(<Probe onArrive={onArrive} />);
        r.rerender(<Probe onArrive={onArrive} />);
        expect(onArrive).not.toHaveBeenCalled();
    });

    it('Learning and Home read academy_learning again when an Academy row arrives', async () => {
        reads.length = 0;
        inbox.value = { loaded: true, notifications: [row(1)] };
        const r = render(<Learning />);
        await waitFor(() => expect(reads).toEqual(['academy_learning']));
        inbox.value = { loaded: true, notifications: [row(2), row(1)] };
        await act(async () => { r.rerender(<Learning />); });
        await waitFor(() => expect(reads).toEqual(['academy_learning', 'academy_learning']));
    });
});
