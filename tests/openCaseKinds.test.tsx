import React from 'react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';

// The discard question (useDiscardQuestion) asks through useNotification's confirm.
vi.mock('../contexts/NotificationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NotificationContext')>()), useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));

// =============================================================================
// Open a case asks the kind first and offers only the kinds the viewer can use. Conduct as before; Vetting with the org's
// levels, on hr:open_vetting; Transfer with the units (passed for hr:manager alone), on hr:propose_transfer (the units
// other than the member's own). A refusal is shown in the writer's words.
// =============================================================================

const h = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../services/apiService', () => ({ default: { rpc: h.rpc, getStateSubset: vi.fn() } }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [] }) }));

import OpenCaseSheet from '../components/views/peopleOps/casework/OpenCaseSheet';
import { pickMember } from './helpers/memberPick';

const CASE_ID = '00000000-0000-4000-8000-000000000009';
const MEMBERS = [
    { id: 11, name: 'Alpha', clearanceLevel: { id: 3, level: 3, name: 'Secret' }, unit: { id: 7, name: 'Wing' } },
    { id: 12, name: 'Bravo', clearanceLevel: { id: 5, level: 5, name: 'Top Secret' } },
    { id: 13, name: 'Charlie' },
];
const LEVELS = [{ id: 1, level: 1, name: 'Official' }, { id: 3, level: 3, name: 'Secret' }, { id: 5, level: 5, name: 'Top Secret' }];
const UNITS = [{ id: 7, name: 'Wing' }, { id: 8, name: 'Flight' }, { id: 9, name: 'Anchor' }];

beforeEach(() => { h.rpc.mockReset(); });
afterEach(cleanup);

const kinds = () => {
    const row = within(screen.getByTestId('people-open-case-kind'));
    expect(row.getAllByRole('radio').length).toBeGreaterThan(1);
    return ['Conduct', 'Vetting', 'Transfer'].filter((name) => row.queryByRole('radio', { name }) !== null)
        .concat(row.getAllByRole('radio').length > 3 ? ['?'] : []);
};
const options = (testId: string) => Array.from(screen.getByTestId(testId).querySelectorAll('option')).map((o) => o.textContent);

describe('the kinds offered', () => {
    it('conduct alone without levels or units: the kind is said, not chosen', () => {
        render(<OpenCaseSheet open onClose={vi.fn()} members={MEMBERS} onOpened={vi.fn()} />);
        expect(screen.queryByTestId('people-open-case-kind')).toBeNull();
        expect(screen.getByText('Conduct')).toBeInTheDocument();
    });

    it('vetting with the levels; transfer only with the units (hr:manager)', () => {
        render(<OpenCaseSheet open onClose={vi.fn()} members={MEMBERS} onOpened={vi.fn()} levels={LEVELS} />);
        expect(kinds()).toEqual(['Conduct', 'Vetting']);
        cleanup();
        render(<OpenCaseSheet open onClose={vi.fn()} members={MEMBERS} onOpened={vi.fn()} levels={LEVELS} units={UNITS} />);
        expect(kinds()).toEqual(['Conduct', 'Vetting', 'Transfer']);
    });
});

describe('vetting on hr:open_vetting', () => {
    it('The levels above the member\'s; every level when theirs is not shown', () => {
        render(<OpenCaseSheet open onClose={vi.fn()} members={MEMBERS} onOpened={vi.fn()} levels={LEVELS} />);
        fireEvent.click(screen.getByRole('radio', { name: 'Vetting' }));
        pickMember('people-open-case-subject', 11);
        expect(options('people-open-case-level')).toEqual(['Choose a level', 'L5 Top Secret']);
        pickMember('people-open-case-subject', 12);
        expect(options('people-open-case-level')).toEqual(['Choose a level', 'L5 Top Secret (renewal)']);
        pickMember('people-open-case-subject', 13);
        expect(options('people-open-case-level')).toEqual(['Choose a level', 'L1 Official', 'L3 Secret', 'L5 Top Secret']);
        expect(screen.queryByTestId('people-open-case-statement')).toBeNull();
        expect(screen.queryByTestId('people-open-case-complainant')).toBeNull();
    });

    it('sends the member, the level and why, and hands back the case', async () => {
        h.rpc.mockResolvedValue({ success: true, data: { caseId: CASE_ID } });
        const onOpened = vi.fn();
        render(<OpenCaseSheet open onClose={vi.fn()} members={MEMBERS} onOpened={onOpened} levels={LEVELS} />);
        fireEvent.click(screen.getByRole('radio', { name: 'Vetting' }));
        pickMember('people-open-case-subject', 11);
        expect(screen.getByTestId('people-open-case-submit')).toBeDisabled();
        fireEvent.change(screen.getByTestId('people-open-case-level'), { target: { value: '5' } });
        fireEvent.change(screen.getByTestId('people-open-case-why'), { target: { value: '  Up for the deep op.  ' } });
        fireEvent.click(screen.getByTestId('people-open-case-submit'));
        await waitFor(() => expect(onOpened).toHaveBeenCalledWith(CASE_ID));
        expect(h.rpc).toHaveBeenCalledWith('hr:open_vetting', { subjectUserId: 11, levelId: 5, reason: 'Up for the deep op.' });
    });

    it("a refusal is shown in the writer's words, and a new member clears the level chosen", async () => {
        h.rpc.mockRejectedValue(new Error('A vetting case is already open for them.'));
        render(<OpenCaseSheet open onClose={vi.fn()} members={MEMBERS} onOpened={vi.fn()} levels={LEVELS} />);
        fireEvent.click(screen.getByRole('radio', { name: 'Vetting' }));
        pickMember('people-open-case-subject', 13);
        fireEvent.change(screen.getByTestId('people-open-case-level'), { target: { value: '3' } });
        fireEvent.change(screen.getByTestId('people-open-case-why'), { target: { value: 'Why.' } });
        fireEvent.click(screen.getByTestId('people-open-case-submit'));
        expect((await screen.findByTestId('people-open-case-refusal')).textContent).toBe('A vetting case is already open for them.');
        pickMember('people-open-case-subject', 11);
        expect((screen.getByTestId('people-open-case-level') as HTMLSelectElement).value).toBe('');
        expect(screen.getByTestId('people-open-case-submit')).toBeDisabled();
    });
});

describe('transfer on hr:propose_transfer', () => {
    it("the units other than the member's own; sends the member, the unit and why", async () => {
        h.rpc.mockResolvedValue({ success: true, data: { caseId: CASE_ID } });
        const onOpened = vi.fn();
        render(<OpenCaseSheet open onClose={vi.fn()} members={MEMBERS} onOpened={onOpened} levels={LEVELS} units={UNITS} />);
        fireEvent.click(screen.getByRole('radio', { name: 'Transfer' }));
        pickMember('people-open-case-subject', 11);
        expect(options('people-open-case-unit')).toEqual(['Choose a unit', 'Anchor', 'Flight']);
        expect(screen.getByTestId('people-open-case-submit')).toHaveTextContent('Propose the transfer');
        fireEvent.change(screen.getByTestId('people-open-case-unit'), { target: { value: '8' } });
        fireEvent.change(screen.getByTestId('people-open-case-why'), { target: { value: 'Flight needs a pilot.' } });
        fireEvent.click(screen.getByTestId('people-open-case-submit'));
        await waitFor(() => expect(onOpened).toHaveBeenCalledWith(CASE_ID));
        expect(h.rpc).toHaveBeenCalledWith('hr:propose_transfer', { memberId: 11, toUnitId: 8, reason: 'Flight needs a pilot.' });
    });
});

describe('conduct as before', () => {
    it('after looking at another kind, conduct still sends hr:open_case with its own fields only', async () => {
        h.rpc.mockResolvedValue({ success: true, data: { caseId: CASE_ID } });
        render(<OpenCaseSheet open onClose={vi.fn()} members={MEMBERS} onOpened={vi.fn()} levels={LEVELS} units={UNITS} />);
        fireEvent.click(screen.getByRole('radio', { name: 'Vetting' }));
        pickMember('people-open-case-subject', 11);
        fireEvent.change(screen.getByTestId('people-open-case-level'), { target: { value: '5' } });
        fireEvent.click(screen.getByRole('radio', { name: 'Conduct' }));
        fireEvent.change(screen.getByTestId('people-open-case-statement'), { target: { value: 'It happened.' } });
        fireEvent.click(screen.getByTestId('people-open-case-submit'));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('hr:open_case', { kind: 'conduct', subjectUserId: 11, statement: 'It happened.' }));
    });
});
