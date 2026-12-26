import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';

// The sheet offers what the writer takes.

const h = vi.hoisted(() => ({ currentUser: null as null | Record<string, unknown> }));

vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: h.currentUser }) }));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        units: [],
        securityClearances: [
            { id: 11, level: 1, name: 'Official' }, { id: 13, level: 3, name: 'Secret' },
            { id: 14, level: 4, name: 'Restricted' }, { id: 15, level: 5, name: 'Top Secret' },
        ],
    }),
}));
vi.mock('../components/views/peopleOps/peopleOpsClient', () => ({ peopleOpsAct: vi.fn(), wordsOf: (_e: unknown, f: string) => f }));

const { default: RequestSheet } = await import('../components/views/personnel/record/RequestSheet');

const offered = () => Array.from((screen.getByTestId('request-sheet-target') as HTMLSelectElement).options)
    .filter((o) => o.value !== '').map((o) => o.textContent);
const holding = (level: number) => { h.currentUser = { id: 7, clearanceLevel: { id: 10 + level, level, name: 'x' } }; };

beforeEach(() => { h.currentUser = null; });

describe('the clearance request sheet offers what hr:request_clearance takes', () => {
    it('The held level again as its renewal, and the one above', () => {
        holding(4);
        render(<RequestSheet kind="clearance" onClose={vi.fn()} onFiled={vi.fn()} />);
        expect(offered()).toEqual(['L4 Restricted (renewal)', 'L5 Top Secret']);
    });

    it('holding: only the levels above (below the held level is not asked for again)', () => {
        holding(3);
        render(<RequestSheet kind="clearance" onClose={vi.fn()} onFiled={vi.fn()} />);
        expect(offered()).toEqual(['L4 Restricted', 'L5 Top Secret']);
    });
});

// The transfer sheet told a member with no unit that "your unit lead sees this first"; their request starts at the gaining
// unit (lib/db/transfers.ts openTransferCase), so the lead of the unit they pick does.
describe('the transfer request sheet says who sees it first', () => {
    it('with a unit, their own lead; with none, the lead of the unit they pick', () => {
        h.currentUser = { id: 7, unit: { id: 3, name: 'Wing' } };
        const { unmount } = render(<RequestSheet kind="transfer" onClose={vi.fn()} onFiled={vi.fn()} />);
        expect(screen.getByTestId('request-sheet')).toHaveTextContent('Your unit lead sees this first. You can withdraw at any stage.');
        expect(screen.getByTestId('request-sheet')).toHaveTextContent('Why (seen by both unit leads)');
        unmount();
        h.currentUser = { id: 7 };
        render(<RequestSheet kind="transfer" onClose={vi.fn()} onFiled={vi.fn()} />);
        const sheet = screen.getByTestId('request-sheet');
        expect(sheet).toHaveTextContent('The lead of the unit you pick sees this first. You can withdraw at any stage.');
        expect(sheet).toHaveTextContent("Why (seen by that unit's lead)");
        expect(sheet).not.toHaveTextContent(/Your unit lead|both unit leads/);
    });
});
