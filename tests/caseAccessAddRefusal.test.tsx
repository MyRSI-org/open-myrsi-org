import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within, act as rtlAct } from '@testing-library/react';

vi.mock('../contexts/NotificationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NotificationContext')>()), useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));
vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn(), getStateSubset: vi.fn() } }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [], allUsers: [] }) }));

import CaseFileView, { type CaseFileProps } from '../components/views/peopleOps/caseFile/CaseFileView';
import { pickMember, pickedMember } from './helpers/memberPick';
import { landPeopleCase, type CaseRead } from '../components/views/peopleOps/caseFile/caseFileModel';

// A refused access add (hr:add_to_access) puts its pick, switch and reason back only while the add form is empty, as the
// Composer does. A next add begun while it was out is kept, and the words name who was not added.

const MIN = 60_000;
const NOW = Date.parse('2026-10-18T12:00:00Z');
const CASE_ID = '0181aaaa-0000-4000-8000-000000000001';
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const acc = (userId: number) => ({ userId, canWrite: true, addedBy: 10, addedAt: ago(MIN), addedReason: null });
function full(accessList: unknown[]): CaseRead {
    return landPeopleCase({
        peopleCase: {
            view: 'full', canWrite: true,
            caseFile: {
                id: CASE_ID, kind: 'conduct', sensitivity: 'restricted', subjectName: 'Ilya Brandt', subjectHandle: 'ibrandt', subjectUserId: 20,
                applicantUserId: null, complainantUserId: 21, complainantWithheld: false, ownerId: 10, ladderStage: 'statement_taken',
                courtFromStage: null, outcome: null, outcomeReason: null, outcomeShown: null, decidedAt: null,
                allegation: 'Pressured a probationary member.', createdAt: ago(10 * 24 * 60 * MIN), stageDueAt: null,
            },
            entries: [], entriesNext: null, accessList, recused: [], recusedComplete: true, courtRef: null, appealId: null,
        },
    });
}
const refused = (words: string) => Object.assign(new Error(words), { status: 403 });

function setup() {
    const rejects = new Map<number, (e: unknown) => void>();
    const act = vi.fn((action: string, payload: Record<string, unknown>) => (action === 'hr:add_to_access'
        ? new Promise<unknown>((_, rej) => { rejects.set(payload.memberId as number, rej); })
        : Promise.resolve({})));
    const props: CaseFileProps = {
        caseId: CASE_ID, now: NOW, selfId: 10, can: (p) => p === 'hr:recruiter', load: vi.fn(async () => full([acc(10)])), act: act as CaseFileProps['act'],
        onPeopleOps: vi.fn(), onCasework: vi.fn(),
        members: [{ id: 30, name: 'Tomas Grell' }, { id: 31, name: 'Vera Okafor' }, { id: 32, name: 'Ana Reyes' }], clearances: [], ranks: [], units: [], finances: false, government: false, onToast: vi.fn(),
    };
    render(<CaseFileView {...props} />);
    return { rejects };
}
const pickOf = () => pickedMember('case-access-add-member');
const reasonOf = () => (screen.getByRole('textbox', { name: 'Why they need it' }) as HTMLInputElement).value;
const fill = (memberId: string, reason: string) => {
    pickMember('case-access-add-member', memberId);
    fireEvent.change(screen.getByRole('textbox', { name: 'Why they need it' }), { target: { value: reason } });
};
async function openAccess() {
    await screen.findByTestId('case-access');
    fireEvent.click(screen.getByTestId('case-manage-access'));
}

afterEach(cleanup);

describe('a refused access add, while the next is being written', () => {
    it('keeps the next pick and reason typed while it was out, and names who was not added', async () => {
        const { rejects } = setup();
        await openAccess();
        fill('30', 'First reason.');
        fireEvent.click(screen.getByTestId('case-access-add-submit'));
        await waitFor(() => expect(within(screen.getByTestId('case-access-rows')).getByText('Adding')).toBeInTheDocument());
        fill('31', 'Second reason, typed meanwhile.');
        await rtlAct(async () => { rejects.get(30)!(refused('They are recused from this case.')); await Promise.resolve(); });
        expect(await screen.findByTestId('case-dialog-refusal')).toHaveTextContent('Tomas Grell was not added. They are recused from this case.');
        expect({ pick: pickOf(), reason: reasonOf() }).toEqual({ pick: '31', reason: 'Second reason, typed meanwhile.' });
        expect(within(screen.getByTestId('case-access-rows')).queryByText('Adding')).toBeNull();
    });

    it('two adds out and both refused: the first comes back to the empty form, the second is named', async () => {
        const { rejects } = setup();
        await openAccess();
        fill('30', 'First reason.');
        fireEvent.click(screen.getByTestId('case-access-add-submit'));
        fill('31', 'Second reason.');
        fireEvent.click(screen.getByTestId('case-access-add-submit'));
        await waitFor(() => expect(within(screen.getByTestId('case-access-rows')).getAllByText('Adding')).toHaveLength(2));
        expect({ pick: pickOf(), reason: reasonOf() }).toEqual({ pick: '', reason: '' });
        await rtlAct(async () => { rejects.get(30)!(refused('They are recused from this case.')); await Promise.resolve(); });
        await waitFor(() => expect(pickOf()).toBe('30'));
        expect(reasonOf()).toBe('First reason.');
        await rtlAct(async () => { rejects.get(31)!(refused('They are already on the list.')); await Promise.resolve(); });
        await waitFor(() => expect(screen.getByTestId('case-dialog-refusal')).toHaveTextContent('Vera Okafor was not added. They are already on the list.'));
        expect(screen.getByTestId('case-dialog-refusal')).toHaveTextContent('They are recused from this case.');
        expect({ pick: pickOf(), reason: reasonOf() }).toEqual({ pick: '30', reason: 'First reason.' });
    });

    it('an empty form takes the refused add back, as sent, with the server\'s words alone', async () => {
        const { rejects } = setup();
        await openAccess();
        fill('31', 'Needs the file.');
        fireEvent.click(within(screen.getByTestId('case-access-add')).getByRole('switch', { name: 'May write' }));
        fireEvent.click(screen.getByTestId('case-access-add-submit'));
        await waitFor(() => expect(pickOf()).toBe(''));
        await rtlAct(async () => { rejects.get(31)!(refused('They are recused from this case.')); await Promise.resolve(); });
        await waitFor(() => expect(pickOf()).toBe('31'));
        expect(reasonOf()).toBe('Needs the file.');
        expect(within(screen.getByTestId('case-access-add')).getByRole('switch', { name: 'May write' })).toBeChecked();
        expect(screen.getByTestId('case-dialog-refusal').textContent).toBe('They are recused from this case.');
    });
});

describe('a refused access add while the dialog is closed', () => {
    it('opens the dialog to show its words, and names who was not added through their chip', async () => {
        const { rejects } = setup();
        await openAccess();
        fill('30', 'First reason.');
        fireEvent.click(screen.getByTestId('case-access-add-submit'));
        await waitFor(() => expect(within(screen.getByTestId('case-access-rows')).getByText('Adding')).toBeInTheDocument());
        fill('31', 'Second reason, typed meanwhile.');
        // Closed while it is out.
        fireEvent.click(screen.getByTestId('case-access-done'));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        await rtlAct(async () => { rejects.get(30)!(refused('They are recused from this case.')); await Promise.resolve(); });
        const alert = await screen.findByTestId('case-dialog-refusal');
        await waitFor(() => expect(screen.getByRole('dialog', { name: 'Who can open this case' })).toContainElement(alert));
        await waitFor(() => expect(alert).toBeVisible());
        expect(alert).toHaveTextContent('Tomas Grell was not added. They are recused from this case.');
        const chip = alert.querySelector('[data-member-chip]');
        expect(chip).not.toBeNull();
        expect(chip).toHaveTextContent('Tomas Grell');
    });
});
