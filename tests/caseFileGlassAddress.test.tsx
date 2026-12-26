import React from 'react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';

// =============================================================================
// Release row 155 (wh-handle): a withheld case is opened by a handle that lasts a day. When an override or break glass
// answers the case's id (the case is readable by it now), the address holds the id in place of the handle, replaced in
// place (never a new entry), so the same address still opens the case the next day. An answer with no id (a Sealed case
// the holder is not on) leaves the handle. The real case file; People Ops' navigation is a stand-in that records the
// replace (components/layout/AddressableRecords.tsx writes the address from it).
// =============================================================================

vi.mock('../contexts/NotificationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NotificationContext')>()), useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));
vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn(), getStateSubset: vi.fn() } }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [], allUsers: [] }) }));
const nav = vi.hoisted(() => ({ replacePeopleOps: vi.fn(), openPeopleOps: vi.fn(), peopleOpsPage: 'casework' as string | null, peopleOpsTab: 'cases' as string | null }));
vi.mock('../contexts/NavigationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NavigationContext')>()), useNavigation: () => nav }));

import CaseFileView, { type CaseFileProps } from '../components/views/peopleOps/caseFile/CaseFileView';
import { landPeopleCase, type CaseRead } from '../components/views/peopleOps/caseFile/caseFileModel';

const NOW = Date.parse('2026-10-18T12:00:00Z');
const CASE_ID = '0181aaaa-0000-4000-8000-000000000001';
const HANDLE = `h1_${'Zx9_-'.repeat(20)}`;
const withheld = (): CaseRead => landPeopleCase({ peopleCase: { view: 'withheld', caseRow: { handle: HANDLE, withheld: true, sensitivity: 'restricted', createdAt: new Date(NOW - 86_400_000).toISOString() } } });

// `data` is the handler's answer; the act hands back the dispatcher's whole reply round it (api/services.ts), as peopleOpsAct does.
function show(data: unknown, held: string[]) {
    const act = vi.fn(async () => ({ success: true, data }));
    const props: CaseFileProps = {
        caseId: HANDLE, now: NOW, selfId: 10, can: (p) => held.includes(p), load: vi.fn(async () => withheld()), act,
        onPeopleOps: vi.fn(), onCasework: vi.fn(), members: [], clearances: [], ranks: [], units: [], finances: false, government: false,
    };
    render(<CaseFileView {...props} />);
    return { act };
}

async function override() {
    fireEvent.click(await screen.findByTestId('case-override'));
    fireEvent.change(screen.getByTestId('case-override-dialog-reason'), { target: { value: 'Needed for the review' } });
    fireEvent.click(screen.getByTestId('case-override-dialog-submit'));
}

beforeEach(() => { nav.replacePeopleOps.mockReset(); nav.openPeopleOps.mockReset(); });
afterEach(cleanup);

describe('the address after an override or break glass', () => {
    it('an override answering the case id: the address holds the id, replaced in place on the same page and tab', async () => {
        const { act } = show({ caseId: CASE_ID }, ['hr:recruiter', 'hr:case:override_recusal']);
        await override();
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:override_recusal', { caseId: HANDLE, reason: 'Needed for the review' }));
        await waitFor(() => expect(nav.replacePeopleOps).toHaveBeenCalledWith('casework', { tab: 'cases', caseId: CASE_ID }));
        expect(nav.openPeopleOps).not.toHaveBeenCalled();
    });

    it('break glass answering the case id does the same', async () => {
        show({ caseId: CASE_ID }, ['hr:case:break_glass']);
        fireEvent.click(await screen.findByTestId('case-break-glass'));
        fireEvent.change(screen.getByTestId('case-glass-reason'), { target: { value: 'An urgent safeguarding concern was raised' } });
        fireEvent.click(screen.getByTestId('case-glass-submit'));
        await waitFor(() => expect(nav.replacePeopleOps).toHaveBeenCalledWith('casework', { tab: 'cases', caseId: CASE_ID }));
    });

    it('an answer with no id: the handle stays in the address', async () => {
        const { act } = show({ caseId: null }, ['hr:recruiter', 'hr:case:override_recusal']);
        await override();
        await waitFor(() => expect(act).toHaveBeenCalled());
        await screen.findByTestId('case-withheld-view');
        expect(nav.replacePeopleOps).not.toHaveBeenCalled();
    });
});
