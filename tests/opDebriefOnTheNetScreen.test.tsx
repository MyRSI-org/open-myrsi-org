import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import type { HydratedOperation } from '../types';
import type { OpCommsRecordLine } from '../lib/commsLogShapes';

// =============================================================================
// The debrief's On the net, drawn from `debrief.onTheNet` (the operation's comms record, copied at conclude). The log's own
// grammar, people as chips; null (the record could not be read) is said, never an empty record; absent (an ally's reader)
// draws nothing; a long record pages, never scrolls inside.
// =============================================================================

const FMT = vi.hoisted(() => Object.assign((iso: string) => iso, { date: (iso: string) => iso.slice(0, 10), time: (iso: string) => iso.slice(11, 19), prefs: {} }));
vi.mock('../contexts/AuthContext', () => ({ useFormatDate: () => FMT }));
vi.mock('../components/shared/ui', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../components/shared/ui')>();
    return { ...actual, MemberChip: ({ userId }: { userId: number }) => <span data-testid="member-chip">{`member ${userId}`}</span> };
});

const OnTheNet = (await import('../components/views/operations/debrief/OnTheNet')).default;
const { ON_THE_NET_PAGE } = await import('../components/views/operations/debrief/OnTheNet');

const rec = (n: number, over: Partial<OpCommsRecordLine> = {}): OpCommsRecordLine => ({
    at: `2026-11-17T21:${String(n % 60).padStart(2, '0')}:00.000Z`, kind: 'joined', netName: 'Op Night Owl', fromNetName: null, actorId: null, subjectId: 5, reached: null, words: null, ...over,
});
const op = (onTheNet: OpCommsRecordLine[] | null | undefined) =>
    ({ id: 'op-1', debrief: { facts: null, whoFlew: [], neverSeated: [], ...(onTheNet === undefined ? {} : { onTheNet }) } }) as unknown as HydratedOperation;

afterEach(() => cleanup());

describe('On the net', () => {
    it('the record in the log\'s grammar, oldest first as copied', () => {
        render(<OnTheNet concluded operation={op([
            rec(1, { kind: 'net_opened', actorId: 7, subjectId: null }),
            rec(2, { kind: 'joined', subjectId: 5 }),
            rec(3, { kind: 'all_stations', actorId: 7, subjectId: null, words: 'Push to the wreck', reached: 6 }),
        ])} />);
        expect(screen.getByText('On the net')).toBeInTheDocument();
        expect(screen.getAllByTestId('comms-log-sentence').map((p) => p.textContent)).toEqual([
            'Op Night Owl opened by member 7',
            'member 5 joined Op Night Owl',
            'Push to the wreck · member 7 to Op Night Owl · 6 reached',
        ]);
    });

    it('a record that could not be read is said, never drawn as an empty one', () => {
        render(<OnTheNet concluded operation={op(null)} />);
        expect(screen.getByText('Couldn\'t read what happened on its nets.')).toBeInTheDocument();
        expect(screen.queryByText('Nothing was logged on its nets.')).toBeNull();
    });

    it('an empty record says nothing was logged', () => {
        render(<OnTheNet concluded operation={op([])} />);
        expect(screen.getByText('Nothing was logged on its nets.')).toBeInTheDocument();
    });

    it('an ally\'s reader (no record sent) sees no card at all', () => {
        render(<OnTheNet concluded operation={op(undefined)} />);
        expect(screen.queryByTestId('debrief-on-the-net')).toBeNull();
    });

    it('a running operation has no record yet: no card, never "nothing was logged"', () => {
        render(<OnTheNet concluded={false} operation={op([])} />);
        expect(screen.queryByTestId('debrief-on-the-net')).toBeNull();
    });

    it('a long record pages, oldest first, never a scroll inside the card', () => {
        const lines = Array.from({ length: ON_THE_NET_PAGE + 3 }, (_, i) => rec(i, { subjectId: 100 + i }));
        render(<OnTheNet concluded operation={op(lines)} />);
        expect(screen.getAllByTestId('comms-log-line')).toHaveLength(ON_THE_NET_PAGE);
        fireEvent.click(screen.getByRole('button', { name: /Next/ }));
        expect(screen.getAllByTestId('comms-log-sentence').map((p) => p.textContent)).toEqual([
            'member 125 joined Op Night Owl', 'member 126 joined Op Night Owl', 'member 127 joined Op Night Owl',
        ]);
    });

    it('a record longer than the debrief carries says so; a whole one says nothing of it', () => {
        const lines = Array.from({ length: 3 }, (_, i) => rec(i));
        const cut = { id: 'op-1', debrief: { facts: null, whoFlew: [], neverSeated: [], onTheNet: lines, onTheNetCut: true } } as unknown as HydratedOperation;
        render(<OnTheNet concluded operation={cut} />);
        expect(screen.getByTestId('debrief-on-the-net-cut')).toHaveTextContent('The record runs longer: these are its first 2,000 lines.');
        cleanup();
        render(<OnTheNet concluded operation={op(lines)} />);
        expect(screen.queryByTestId('debrief-on-the-net-cut')).toBeNull();
    });
});
