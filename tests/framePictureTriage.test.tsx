import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import type { TriageLaneRow } from '../lib/support/triageLanes';

// =============================================================================
// The lanes say only that a picture exists (the escalate tick); the opened row reads `support_report` and draws the
// picture the server signed, or its words where the server withheld it (a screen this holder can't open). A picture that
// does not land fails the opened row's read, never a blank.
// =============================================================================

const h = vi.hoisted(() => ({ getStateSubset: vi.fn(), rpc: vi.fn() }));
vi.mock('../services/apiService', () => ({ default: { getStateSubset: h.getStateSubset, rpc: h.rpc } }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: vi.fn() }) }));
vi.mock('../components/views/admin/console/shell/ConsolePage', () => ({
    default: ({ children }: { children?: React.ReactNode }) => <div data-console-page-stub="">{children}</div>,
}));

const MemberReportsPage = (await import('../components/views/admin/console/support/MemberReportsPage')).default;
const { FRAME_WORDS } = await import('../lib/support/frames');

const AT = '2026-11-01T10:00:00.000Z';
const ID = '00000000-0000-4000-8000-000000000002';
const ROW: TriageLaneRow = {
    id: ID, kind: 'bug', lane: 'app', words: 'Ops calendar shows last week twice', whatInstead: null, screen: 'operations', blocking: false,
    reporterId: 7, createdAt: AT, lastMovedAt: AT, untouched: true, valveOffered: false, consoleLine: null, helpAnswerId: null,
    witnesses: 1, witnessMembers: 1, witnessIds: [7], mergedCount: 0, hasFrame: true,
};
const lane = (rows: TriageLaneRow[]) => ({ rows, meta: { cap: 50, returned: rows.length, saturated: false, oldestIncludedAt: null }, next: null });
const reportOf = () => document.querySelector(`[data-triage-report="${ID}"]`) as HTMLElement;

function serve(frame: unknown) {
    h.getStateSubset.mockImplementation(async (q: string) => {
        if (q === 'support_triage') return { supportTriage: { ours: lane([]), app: lane([ROW]), ask: lane([]) } };
        if (q.startsWith('support_report&')) return { envelope: { struck: [] }, frame };
        throw new Error(`unexpected read ${q}`);
    });
}
async function open() {
    render(<MemberReportsPage page="platform.support" item={null} />);
    await waitFor(() => expect(reportOf()).toBeTruthy());
    fireEvent.click(within(reportOf()).getByRole('button', { name: ROW.words }));
}

beforeEach(() => { h.getStateSubset.mockReset(); h.rpc.mockReset(); });
afterEach(cleanup);

describe('Member reports: the picture in the opened row', () => {
    it('the lanes carry no picture; opened, the signed picture is drawn', async () => {
        serve({ state: 'shown', url: 'https://store.test/sign/a.webp' });
        render(<MemberReportsPage page="platform.support" item={null} />);
        await waitFor(() => expect(reportOf()).toBeTruthy());
        expect(document.querySelector('img')).toBeNull();
        fireEvent.click(within(reportOf()).getByRole('button', { name: ROW.words }));
        const img = await within(reportOf()).findByRole('img', { name: 'The redacted picture sent with this report' });
        expect(img).toHaveAttribute('src', 'https://store.test/sign/a.webp');
    });

    it('withheld: the server\'s words, and no image', async () => {
        serve({ state: 'withheld', words: FRAME_WORDS.withheld });
        await open();
        expect(await within(reportOf()).findByText(FRAME_WORDS.withheld)).toBeInTheDocument();
        expect(reportOf().querySelector('img')).toBeNull();
    });

    it('a picture that does not land fails the opened row\'s read, never a blank', async () => {
        serve({ state: 'shown', url: 'javascript:alert(1)' });
        await open();
        await waitFor(() => expect(within(reportOf()).getByRole('button', { name: /try again/i })).toBeInTheDocument());
        expect(reportOf().querySelector('img')).toBeNull();
    });
});
