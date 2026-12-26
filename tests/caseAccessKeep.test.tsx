import React from 'react';
import { it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within, act as rtlAct } from '@testing-library/react';

vi.mock('../contexts/NotificationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NotificationContext')>()), useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));
vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn(), getStateSubset: vi.fn() } }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [], allUsers: [] }) }));

import CaseFileView, { type CaseFileProps } from '../components/views/peopleOps/caseFile/CaseFileView';
import { pickMember } from './helpers/memberPick';
import { landPeopleCase, type CaseRead } from '../components/views/peopleOps/caseFile/caseFileModel';
import { PEOPLE_OPS_UPDATE_EVENT } from '../lib/peopleOpsRealtime';

// =============================================================================
// Who can open a case is a section that lives with the case file across every re-read (it was a dialog mounted on each
// open). Raising to Sealed keeps, by default, everyone on the list as it NOW reads, and anyone still being added: the
// section holds what was unticked, never a set seeded from the first read (hr_raise_sensitivity removes everyone not kept).
// =============================================================================

const MIN = 60_000;
const NOW = Date.parse('2026-10-18T12:00:00Z');
const CASE_ID = '0181aaaa-0000-4000-8000-000000000001';
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const acc = (userId: number) => ({ userId, canWrite: true, addedBy: 10, addedAt: ago(MIN), addedReason: null });
function full(accessList: unknown[], sensitivity = 'restricted'): CaseRead {
    return landPeopleCase({
        peopleCase: {
            view: 'full', canWrite: true,
            caseFile: {
                id: CASE_ID, kind: 'conduct', sensitivity, subjectName: 'Ilya Brandt', subjectHandle: 'ibrandt', subjectUserId: 20,
                applicantUserId: null, complainantUserId: 21, complainantWithheld: false, ownerId: 10, ladderStage: 'statement_taken',
                courtFromStage: null, outcome: null, outcomeReason: null, outcomeShown: null, decidedAt: null,
                allegation: 'Pressured a probationary member.', createdAt: ago(10 * 24 * 60 * MIN), stageDueAt: null,
            },
            entries: [], entriesNext: null, accessList, recused: [], recusedComplete: true, courtRef: null, appealId: null,
        },
    });
}

afterEach(cleanup);

function mount(reads: CaseRead[], act: CaseFileProps['act']) {
    let n = 0;
    const load = vi.fn(async () => reads[Math.min(n++, reads.length - 1)]);
    const props: CaseFileProps = {
        caseId: CASE_ID, now: NOW, selfId: 10, can: (p) => p === 'hr:recruiter', load, act, onPeopleOps: vi.fn(), onCasework: vi.fn(),
        members: [{ id: 30, name: 'Tomas Grell' }, { id: 31, name: 'Vera Okafor' }], clearances: [], ranks: [], units: [], finances: false, government: false, onToast: vi.fn(),
    };
    render(<CaseFileView {...props} />);
}

const keepBoxes = () => within(screen.getByTestId('case-access-keep')).getAllByRole('checkbox') as HTMLInputElement[];
const raiseToSealed = () => {
    fireEvent.change(screen.getByTestId('case-access-tier-reason'), { target: { value: 'Sealed by order.' } });
    fireEvent.click(screen.getByTestId('case-access-raise'));
};

it('someone put on the list since the file was first read is kept when it is sealed', async () => {
    const act = vi.fn(async () => ({}));
    mount([full([acc(10)]), full([acc(10), acc(30)])], act);
    await screen.findByTestId('case-access');
    // A colleague adds member 30; the relay reads the case again.
    await rtlAct(async () => { window.dispatchEvent(new CustomEvent(PEOPLE_OPS_UPDATE_EVENT, { detail: { kind: 'case', id: CASE_ID } })); });
    await waitFor(() => expect(within(screen.getByTestId('case-access')).getByRole('heading', { name: 'Who can open this case · 2' })).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('case-manage-access'));
    fireEvent.click(screen.getByRole('radio', { name: 'Sealed' }));
    expect(keepBoxes().map((b) => b.checked)).toEqual([true, true]);
    raiseToSealed();
    await waitFor(() => expect(act).toHaveBeenCalledWith('hr:raise_sensitivity', expect.objectContaining({ tier: 'sealed', keepUserIds: [10, 30] })));
});

it('someone still being added is on the Kept list and kept; someone unticked is not', async () => {
    const act = vi.fn((action: string) => (action === 'hr:add_to_access' ? new Promise<unknown>(() => undefined) : Promise.resolve({})));
    mount([full([acc(10), acc(30)])], act as CaseFileProps['act']);
    await screen.findByTestId('case-access');
    fireEvent.click(screen.getByTestId('case-manage-access'));
    // Member 31 added: painted as Adding while the write is out.
    pickMember('case-access-add-member', 31);
    fireEvent.change(screen.getByRole('textbox', { name: 'Why they need it' }), { target: { value: 'Second caseworker.' } });
    fireEvent.click(screen.getByTestId('case-access-add-submit'));
    await waitFor(() => expect(within(screen.getByTestId('case-access-rows')).getByText('Adding')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('radio', { name: 'Sealed' }));
    expect(keepBoxes().map((b) => b.checked)).toEqual([true, true, true]);
    // Unticking 30 leaves them off; 10 and the one being added stay.
    fireEvent.click(keepBoxes()[1]);
    expect(keepBoxes().map((b) => b.checked)).toEqual([true, false, true]);
    raiseToSealed();
    await waitFor(() => expect(act).toHaveBeenCalledWith('hr:raise_sensitivity', expect.objectContaining({ tier: 'sealed', keepUserIds: [10, 31] })));
});

it('the tier drawn follows the read when a colleague raises the case', async () => {
    const act = vi.fn(async () => ({}));
    mount([full([acc(10)], 'routine'), full([acc(10)])], act);
    await screen.findByTestId('case-access');
    fireEvent.click(screen.getByTestId('case-manage-access'));
    expect(screen.getByRole('radio', { name: 'Routine' })).toBeChecked();
    // A colleague raises it to Restricted; the relay reads the case again.
    await rtlAct(async () => { window.dispatchEvent(new CustomEvent(PEOPLE_OPS_UPDATE_EVENT, { detail: { kind: 'case', id: CASE_ID } })); });
    await waitFor(() => expect(screen.getByRole('radio', { name: 'Restricted' })).toBeChecked());
    expect(screen.queryByRole('radio', { name: 'Routine' })).toBeNull();
    expect(screen.queryByTestId('case-access-raise')).toBeNull();
});

