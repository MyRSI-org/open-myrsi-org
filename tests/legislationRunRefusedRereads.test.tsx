import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';

// A bill's act the server refuses because the bill moved on (409 BILL_NOT_PROPOSED) reads the bill again, so the page stops
// offering Open debate; the toast says nothing changed. The real view; the contexts are stubs.

const h = vi.hoisted(() => ({
    rpc: vi.fn(),
    addToast: vi.fn(),
    confirm: vi.fn(async () => true),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5, name: 'Speaker' }, hasPermission: (p: string) => p === 'gov:manage' || p === 'gov:view' }),
    useFormatDate: () => ({ date: (iso: string) => iso.slice(0, 10), time: (iso: string) => iso, dateTime: (iso: string) => iso }),
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentPositions: [], governmentPositionHolders: [] }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: h.confirm }) }));
vi.mock('../components/views/wiki/WikiEditor', () => ({ default: () => null }));
vi.mock('../services/apiService', () => ({ default: { getStateSubset: vi.fn(async () => ({ govStatutes: [], next: null })) } }));

import LegislationDetailView from '../components/views/government/LegislationDetailView';
import type { GovBillRecord } from '../lib/governmentReads';

const record = (status: string): GovBillRecord => ({
    bill: {
        id: 31, title: 'Hangar hours', summary: null, status, author: { id: 9, name: 'Author' } as never, sponsorOffice: null,
        isConstitutionalAmendment: false, votingStart: null, votingEnd: null, tally: { for: 0, against: 0, abstain: 0 } as never,
        stalled: false, createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z', body: null, parentBillId: null,
        parentAction: null, passedAt: null, vetoedAt: null, vetoedBy: null, vetoReason: null, repealedAt: null, repealedByBillId: null,
        stalledFlaggedAt: null,
    },
    parent: null,
    comments: { state: 'ok', data: { rows: [], meta: { cap: 100, returned: 0, saturated: false, oldestIncludedAt: null } } } as never,
    division: null,
});

beforeEach(() => {
    h.rpc.mockReset();
    h.addToast.mockReset();
    h.confirm.mockClear();
});

describe("a bill's act the server refuses", () => {
    it('Open debate answered 409: the bill is read again once, the toast says nothing changed', async () => {
        h.rpc.mockRejectedValue(Object.assign(new Error('Only a proposed bill can be opened for debate.'), { status: 409, code: 'BILL_NOT_PROPOSED' }));
        let current = record('Proposed');
        const onChanged = vi.fn(async () => { current = record('Debate'); view.rerender(<LegislationDetailView record={current} onChanged={onChanged} onOpenBill={vi.fn()} onEdit={vi.fn()} />); });
        const view = render(<LegislationDetailView record={current} onChanged={onChanged} onOpenBill={vi.fn()} onEdit={vi.fn()} />);
        await act(async () => { fireEvent.click(screen.getByTestId('bill-debate-open')); });
        await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
        expect(h.rpc).toHaveBeenCalledWith('gov:start_legislation_debate', { legislationId: 31 });
        expect(h.addToast).toHaveBeenCalledTimes(1);
        expect(h.addToast.mock.calls[0][0]).toBe('Nothing changed');
        expect(h.addToast.mock.calls[0][3]).toMatchObject({ variant: 'error', description: 'Only a proposed bill can be opened for debate.' });
        expect(screen.queryByTestId('bill-debate-open')).toBeNull();
    });
});
