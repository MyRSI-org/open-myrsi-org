import React from 'react';
import { it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';

vi.mock('../contexts/NotificationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NotificationContext')>()), useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));
vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn(), getStateSubset: vi.fn() } }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [], allUsers: [] }) }));

import CaseFileView, { type CaseFileProps } from '../components/views/peopleOps/caseFile/CaseFileView';
import { landPeopleCase, type CaseRead } from '../components/views/peopleOps/caseFile/caseFileModel';

// Each row on a case's access list has Remove (hr:remove_from_access) for a caseworker who may write the case, hidden for anyone
// else (never greyed); it takes them off, then the case is read again; a refusal says the server's words.

const MIN = 60_000;
const NOW = Date.parse('2026-10-18T12:00:00Z');
const CASE_ID = '0181aaaa-0000-4000-8000-000000000001';
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const acc = (userId: number) => ({ userId, canWrite: true, addedBy: 10, addedAt: ago(MIN), addedReason: null });
function full(accessList: unknown[], sensitivity = 'restricted', canWrite = true): CaseRead {
    return landPeopleCase({
        peopleCase: {
            view: 'full', canWrite,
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

function mount(reads: CaseRead[], act: CaseFileProps['act'], can: CaseFileProps['can'] = (p) => p === 'hr:recruiter') {
    let n = 0;
    const load = vi.fn(async () => reads[Math.min(n++, reads.length - 1)]);
    const props: CaseFileProps = {
        caseId: CASE_ID, now: NOW, selfId: 10, can, load, act, onPeopleOps: vi.fn(), onCasework: vi.fn(),
        members: [{ id: 30, name: 'Tomas Grell' }, { id: 31, name: 'Vera Okafor' }], clearances: [], ranks: [], units: [], finances: false, government: false, onToast: vi.fn(),
    };
    render(<CaseFileView {...props} />);
    return load;
}

const removes = () => screen.queryAllByTestId('case-access-remove');

it('a caseworker who may write takes someone off: the act, then the case read again', async () => {
    const act = vi.fn(async () => ({}));
    const load = mount([full([acc(10), acc(30)]), full([acc(10)])], act);
    await screen.findByTestId('case-access');
    fireEvent.click(screen.getByTestId('case-manage-access'));
    expect(removes()).toHaveLength(2);
    fireEvent.click(removes()[1]);
    await waitFor(() => expect(act).toHaveBeenCalledWith('hr:remove_from_access', { caseId: CASE_ID, memberId: 30 }));
    await waitFor(() => expect(load.mock.calls.length).toBeGreaterThan(1));
    await waitFor(() => expect(removes()).toHaveLength(1));
});

it('hidden without casework, and on a case the viewer may only read', async () => {
    mount([full([acc(10), acc(30)])], vi.fn(async () => ({})), () => false);
    await screen.findByTestId('case-access');
    fireEvent.click(screen.getByTestId('case-manage-access'));
    expect(removes()).toHaveLength(0);
    cleanup();
    mount([full([acc(10), acc(30)], 'restricted', false)], vi.fn(async () => ({})));
    await screen.findByTestId('case-access');
    expect(removes()).toHaveLength(0);
});

// A break-glass opener's row stays on the list (the server refuses its removal); no Remove on it.
it("no Remove on a break-glass opener's row", async () => {
    mount([full([acc(10), { ...acc(30), addedReason: 'Break glass', brokeGlass: true }])], vi.fn(async () => ({})));
    await screen.findByTestId('case-access');
    fireEvent.click(screen.getByTestId('case-manage-access'));
    expect(removes()).toHaveLength(1);
});

it("a refusal says the server's words", async () => {
    const act = vi.fn(async () => { throw new Error('They opened this case by break glass. That stays on the case.'); });
    mount([full([acc(10), acc(30)])], act as CaseFileProps['act']);
    await screen.findByTestId('case-access');
    fireEvent.click(screen.getByTestId('case-manage-access'));
    fireEvent.click(removes()[1]);
    expect(await screen.findByText('They opened this case by break glass. That stays on the case.')).toBeInTheDocument();
});
