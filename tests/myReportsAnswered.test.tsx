import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render as rtlRender, waitFor, within } from '@testing-library/react';
import type { MyReportRow } from '../lib/support/myReports';
import type { User } from '../types';

// =============================================================================
// The reporter's side of the org's answer. "Answered by" the member who closed it, drawn by MemberChip, and the words; With the
// platform; Declined and the words; after seven days untouched, the offer to send it to the platform themselves
// (support:go_direct), which asks first and reads the list again once sent. A notice naming the viewer reads it again.
// =============================================================================

const h = vi.hoisted(() => ({
    getMyReports: vi.fn(),
    rpc: vi.fn(),
}));
vi.mock('../services/apiService', () => ({ default: { getMyReports: h.getMyReports, rpc: h.rpc } }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: { id: 1, permissions: [] }, hasPermission: () => false }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ hydratedServiceRequests: [], rpcAction: vi.fn(async () => null), orgMeta: { clientRoleId: 9, features: {} } }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: "Jim's Rescue" } }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: vi.fn() }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));
// The chip's link gate reads the whole app's contexts; here it opens the record, so the chip is drawn as a member's.
vi.mock('../hooks/useJumpTo', () => ({ useViewGateContext: () => ({ hasPermission: () => true, isClient: false, features: {}, governmentsEnabled: false }) }));

const { ChipLinksProvider } = await import('../components/layout/ChipLinksProvider');
/** Every chip here draws under the shell's chip links (ChipLinksProvider), as in the app. */
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) =>
    rtlRender(ui, { wrapper: ChipLinksProvider, ...options })) as typeof rtlRender;
const MyReports = (await import('../components/views/account/MyReports')).default;
const { MemberChipRosterContext, EMPTY_MEMBER_CHIP_ROSTER } = await import('../components/shared/ui/surface/memberChipRoster');

const AT = '2026-11-01T10:00:00.000Z';
const row = (over: Partial<MyReportRow>): MyReportRow => ({
    id: 'r-1', kind: 'bug', words: 'Wiki home images stop loading', screen: 'wiki', build: '16.0.0', state: 'with_org',
    stateWords: null, blocking: false, creditOk: false, merged: false, untouched: false, valveOpen: false, lastMovedAt: AT, createdAt: AT, closedAt: null, closedBy: null, fixedIn: null, alreadyIn: false, namedOn: null, canAnswer: false, answered: false, hasFrame: false,
    ...over,
});
const page = (rows: MyReportRow[]) => ({ supportMine: rows, supportMineMeta: { cap: 50, returned: rows.length, saturated: false, oldestIncludedAt: null }, supportMineNext: null });
const rowOf = (id: string) => document.querySelector(`[data-my-report="${id}"]`) as HTMLElement;

const MERCER = { id: 7, name: 'Mercer' } as unknown as User;
const withRoster = (ui: React.ReactElement) => (
    <MemberChipRosterContext value={{ ...EMPTY_MEMBER_CHIP_ROSTER, byId: new Map([[7, MERCER]]) }}>{ui}</MemberChipRosterContext>
);

beforeEach(() => {
    h.getMyReports.mockReset();
    h.rpc.mockReset();
});
afterEach(cleanup);

describe("My reports: the org's answer", () => {
    it('an answered report says who answered, through the chip, and their words', async () => {
        h.getMyReports.mockResolvedValue(page([row({ id: 'r-1', state: 'answered', stateWords: 'Known, fixed in the next build', closedAt: AT, closedBy: 7 })]));
        render(withRoster(<MyReports isClient={false} />));
        await waitFor(() => expect(rowOf('r-1')).toBeTruthy());
        const state = rowOf('r-1').querySelector('[data-report-state]') as HTMLElement;
        expect(state.textContent?.startsWith('Answered by')).toBe(true);
        expect(state.querySelector('[data-member-chip]')?.textContent).toContain('Mercer');
        expect(within(rowOf('r-1')).getByText('“Known, fixed in the next build”')).toBeInTheDocument();
    });

    it('one the reader cannot see on the roster is answered by their org, never a bare dot', async () => {
        h.getMyReports.mockResolvedValue(page([row({ id: 'r-1', state: 'answered', stateWords: 'Known', closedAt: AT, closedBy: 44 })]));
        render(withRoster(<MyReports isClient />));
        await waitFor(() => expect(rowOf('r-1')).toBeTruthy());
        expect((rowOf('r-1').querySelector('[data-report-state]') as HTMLElement).textContent).toBe('Answered by your org');
    });

    it("an ask the platform answered as Already implemented reads Already in MyRSI and where, never as a no; an org admin's own Answer reads as before", async () => {
        h.getMyReports.mockResolvedValue(page([
            row({ id: 'r-1', kind: 'ask', state: 'answered', alreadyIn: true, stateWords: 'Quartermaster, Stock, Minimum levels.', closedAt: AT }),
            row({ id: 'r-2', kind: 'ask', state: 'answered', stateWords: 'Ask the quartermaster.', closedAt: AT, closedBy: 7 }),
        ]));
        render(withRoster(<MyReports isClient={false} />));
        await waitFor(() => expect(rowOf('r-2')).toBeTruthy());
        expect((rowOf('r-1').querySelector('[data-report-state]') as HTMLElement).textContent).toBe('Already in MyRSI');
        expect(within(rowOf('r-1')).getByText('“Quartermaster, Stock, Minimum levels.”')).toBeInTheDocument();
        expect(within(rowOf('r-1')).queryByText(/Not planned|Declined/)).toBeNull();
        expect((rowOf('r-2').querySelector('[data-report-state]') as HTMLElement).textContent?.startsWith('Answered by')).toBe(true);
        // The browser lands the flag on an answered report alone.
        const { landMyReportRow } = await import('../lib/support/myReports');
        expect(landMyReportRow({ ...row({ state: 'answered' }), alreadyIn: true })?.alreadyIn).toBe(true);
        expect(landMyReportRow({ ...row({ state: 'not_planned' }), alreadyIn: true })?.alreadyIn).toBe(false);
        expect(landMyReportRow({ ...row({ state: 'answered' }), alreadyIn: 'yes' })?.alreadyIn).toBe(false);
    });

    it('a report passed up reads With the platform; a declined one says Declined and the words', async () => {
        h.getMyReports.mockResolvedValue(page([
            row({ id: 'r-1', state: 'with_platform' }),
            row({ id: 'r-2', kind: 'ask', state: 'declined', stateWords: 'We run stock by hand.', closedAt: AT, closedBy: 7 }),
        ]));
        render(withRoster(<MyReports isClient={false} />));
        await waitFor(() => expect(rowOf('r-2')).toBeTruthy());
        expect(within(rowOf('r-1')).getByText('Passed on')).toBeInTheDocument();
        expect((rowOf('r-2').querySelector('[data-report-state]') as HTMLElement).textContent).toBe('Declined');
        expect(within(rowOf('r-2')).getByText('“We run stock by hand.”')).toBeInTheDocument();
        expect(document.querySelector('[data-go-direct]')).toBeNull();
    });



    it('reads again when a notice names the viewer', async () => {
        h.getMyReports.mockResolvedValue(page([row({ id: 'r-1' })]));
        render(withRoster(<MyReports isClient={false} />));
        await waitFor(() => expect(rowOf('r-1')).toBeTruthy());
        const before = h.getMyReports.mock.calls.length;
        act(() => { window.dispatchEvent(new CustomEvent('app:realtime:notification-update', { detail: { targetUserIds: [1] } })); });
        await waitFor(() => expect(h.getMyReports.mock.calls.length).toBe(before + 1));
    });
});
