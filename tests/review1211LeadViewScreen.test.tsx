import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within, act as settle } from '@testing-library/react';

// =============================================================================
// Review 1211, the lead view's screen (TransferLeadFile in CaseFileView). Each FIXED probe holds its fix; each HOLD probe
// passes while the property holds.
//
//         the act's re-read was the ONE 404 (a decided transfer gives a lead nothing, readPeopleCase), and CaseFileView turned
//         a 404 into its `gone` state, dropping the file, the "Declined." it had just said, and the Action required crumb.
//   HOLD  An endorsement's re-read (the transfer still open) keeps the lead view and its Action required crumb.
// =============================================================================

vi.mock('../contexts/NotificationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NotificationContext')>()), useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));
vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn(), getStateSubset: vi.fn() } }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [], allUsers: [] }) }));

import CaseFileView, { CASE_GONE_WORDS, type CaseFileProps } from '../components/views/peopleOps/caseFile/CaseFileView';
import { landPeopleCase, type CaseRead } from '../components/views/peopleOps/caseFile/caseFileModel';
import { LEAD_ENDED_WORDS } from '../components/views/peopleOps/caseFile/TransferLeadFile';
import { PEOPLE_OPS_UPDATE_EVENT } from '../lib/peopleOpsRealtime';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-11T12:00:00Z');
const CASE_ID = '0181aaaa-0000-4000-8000-0000000000c1';

const leadRead = (o: Record<string, unknown> = {}, stages: Record<string, unknown> = {}): CaseRead => landPeopleCase({
    peopleCase: {
        view: 'lead',
        lead: {
            caseId: CASE_ID, member: { userId: 20, name: 'Ria Vance', handle: 'riav' }, fromUnit: 'Squad', toUnit: 'Gamma', why: 'I fly with Gamma now.',
            stages: { losing: 'waiting', gaining: 'waiting', peopleOps: 'not_yet', ...stages },
            dueAt: new Date(NOW + 3 * DAY).toISOString(), losingComments: null, answers: 'losing', ...o,
        },
    },
});

function show(loads: Array<CaseRead | 'gone'>) {
    const queue = [...loads];
    const load = vi.fn(async () => {
        const next = queue.length > 1 ? queue.shift() : queue[0];
        if (next === 'gone') throw Object.assign(new Error("That case wasn't found."), { status: 404 });
        return next as CaseRead;
    });
    const act = vi.fn(async (..._a: unknown[]) => ({}));
    const onToast = vi.fn();
    const props: CaseFileProps = {
        caseId: CASE_ID, now: NOW, selfId: 30, can: () => false, load, act, onPeopleOps: vi.fn(), onCasework: vi.fn(), onNeedsYou: vi.fn(),
        members: [], clearances: [], ranks: [], units: [], finances: false, government: false, onToast,
    };
    render(<CaseFileView {...props} />);
    return { load, act, onToast };
}
const step = (key: string) => document.querySelector(`[data-step="${key}"]`) as HTMLElement;

afterEach(cleanup);

// A Decline is not read again (case is decided, so a lead's read of it is the ONE 404); the file stays, its step saying "You
// declined it." with no act. A re-read that lands on the 404 anyway (the relay's hr_update, which a caseworker lead's tab
// hears) keeps that file; over a view with no decline of theirs it says the transfer is no longer open to them, in words, with
// the Action required crumb, never "That case wasn't found." under Casework.
const relay = () => settle(() => { window.dispatchEvent(new CustomEvent(PEOPLE_OPS_UPDATE_EVENT, { detail: { kind: 'case' } })); });
const declineLosing = async () => {
    fireEvent.click(within(step('losing')).getByRole('button', { name: /^Decline/ }));
    const form = step('losing').querySelector('[data-transfer-decline]') as HTMLElement;
    fireEvent.change(within(form).getByRole('textbox'), { target: { value: 'Mid-deployment.' } });
    fireEvent.click(form.querySelector('[data-transfer-act="decline-send"]') as HTMLElement);
};

describe('The lead\'s own Decline stays said on its file', () => {
    it('Decline sends, case is not read again, the step says "You declined it." with no act, and the Action required crumb stays', async () => {
        const { act: send, load, onToast } = show([leadRead(), 'gone']);
        await waitFor(() => expect(screen.getByTestId('case-lead-view')).toBeInTheDocument());
        await declineLosing();
        await waitFor(() => expect(send).toHaveBeenCalledWith('hr:answer_transfer_stage', { caseId: CASE_ID, stage: 'losing', answer: 'declined', reason: 'Mid-deployment.' }));
        await waitFor(() => expect(onToast).toHaveBeenCalledWith('Declined.', 'success'));
        await waitFor(() => expect(step('losing')).toHaveAttribute('data-step-state', 'declined'));
        expect(load).toHaveBeenCalledTimes(1);
        expect(step('losing')).toHaveTextContent('Declined by you.');
        expect(screen.getByTestId('case-now-move')).toHaveTextContent('Declined by you.');
        expect(step('gaining')).toHaveTextContent('Not reached');
        expect(document.querySelectorAll('[data-decision]')).toHaveLength(0);
        expect(screen.queryByTestId('case-gone')).toBeNull();
        const nav = screen.getByRole('navigation');
        expect(within(nav).getByText('Action required')).toBeInTheDocument();
        expect(within(nav).queryByText('Casework')).toBeNull();
    });

    it('the relay\'s re-read after it lands on the ONE 404 and keeps the declined file', async () => {
        const { load } = show([leadRead(), 'gone']);
        await waitFor(() => expect(screen.getByTestId('case-lead-view')).toBeInTheDocument());
        await declineLosing();
        await waitFor(() => expect(step('losing')).toHaveAttribute('data-step-state', 'declined'));
        relay();
        await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
        await new Promise((r) => setTimeout(r, 0));
        expect(screen.getByTestId('case-lead-view')).toBeInTheDocument();
        expect(step('losing')).toHaveTextContent('Losing unitDeclinedDeclined by you.');
        expect(screen.queryByTestId('case-gone')).toBeNull();
        expect(screen.queryByText(CASE_GONE_WORDS)).toBeNull();
    });

    it('a re-read that finds the transfer no longer theirs (decided elsewhere) says so in words, under the Action required crumb', async () => {
        const { load } = show([leadRead(), 'gone']);
        await waitFor(() => expect(screen.getByTestId('case-lead-view')).toBeInTheDocument());
        relay();
        await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
        await waitFor(() => expect(screen.getByTestId('case-lead-ended')).toHaveTextContent(LEAD_ENDED_WORDS));
        expect(screen.queryByTestId('case-gone')).toBeNull();
        expect(document.querySelectorAll('[data-decision]')).toHaveLength(0);
        const nav = screen.getByRole('navigation');
        expect(within(nav).getByText('Action required')).toBeInTheDocument();
        expect(within(nav).queryByText('Casework')).toBeNull();
    });

    it('a first read that is the ONE 404 is still "That case wasn\'t found." (nothing was shown to keep)', async () => {
        show(['gone']);
        await waitFor(() => expect(screen.getByTestId('case-gone')).toHaveTextContent(CASE_GONE_WORDS));
        expect(screen.queryByTestId('case-lead-ended')).toBeNull();
    });
});

describe('HOLD: an endorsement keeps the lead view', () => {
    it('the losing lead endorses with comments; the re-read is the lead view with the step done and the Action required crumb', async () => {
        const { act } = show([leadRead(), leadRead({ answers: null }, { losing: 'endorsed' })]);
        await waitFor(() => expect(screen.getByTestId('case-lead-view')).toBeInTheDocument());
        fireEvent.click(within(step('losing')).getByRole('button', { name: /Endorse transfer/ }));
        const form = step('losing').querySelector('[data-transfer-endorse]') as HTMLElement;
        fireEvent.change(within(form).getByRole('textbox'), { target: { value: 'Good pilot.' } });
        fireEvent.click(form.querySelector('[data-transfer-act="endorse-send"]') as HTMLElement);
        await waitFor(() => expect(act).toHaveBeenCalledTimes(1));
        await waitFor(() => expect(step('losing')).toHaveAttribute('data-step-state', 'done'));
        expect(within(screen.getByRole('navigation')).getByText('Action required')).toBeInTheDocument();
    });
});
