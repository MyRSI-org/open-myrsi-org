import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { TriageLaneRow } from '../lib/support/triageLanes';

// =============================================================================
// Member reports. Admin Console › Server › Member reports on support:triage: absent without it and for the system Client ROLE
// ID. Three lanes; a row opens to its envelope and its acts; Answer and close and Not for us need words before they send; a
// report passed up reads With the platform and has no acts, one way; the picture is offered only where one exists, unticked; a
// failed read says Couldn't read with Try again and never draws a lane.
// =============================================================================

const h = vi.hoisted(() => ({
    getStateSubset: vi.fn(),
    rpc: vi.fn(),
    addToast: vi.fn(),
}));
vi.mock('../services/apiService', () => ({ default: { getStateSubset: h.getStateSubset, rpc: h.rpc } }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: vi.fn(async () => true) }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: vi.fn() }) }));
// The frame's chrome (the area header, the footnote's own read) is the console shell's, tested there.
vi.mock('../components/views/admin/console/shell/ConsolePage', () => ({
    default: ({ children }: { children?: React.ReactNode }) => <div data-console-page-stub="">{children}</div>,
}));

const MemberReportsPage = (await import('../components/views/admin/console/support/MemberReportsPage')).default;
const { canOpenConsolePage } = await import('../lib/navManifest');
const { canOpenPage, consolePagesFor, placeOf } = await import('../lib/adminConsole/pages');
const { isClientTier } = await import('../lib/clientTier');
const { permissionSatisfied } = await import('../lib/permissionImplications');

const AT = '2026-11-01T10:00:00.000Z';
const row = (over: Partial<TriageLaneRow>): TriageLaneRow => ({
    id: '00000000-0000-4000-8000-000000000001', kind: 'bug', lane: 'ours', words: 'Refuse is greyed out', whatInstead: null, screen: 'dispatch',
    blocking: false, reporterId: 7, createdAt: AT, lastMovedAt: AT, untouched: true, valveOffered: false, consoleLine: null, helpAnswerId: null,
    witnesses: 1, witnessMembers: 1, witnessIds: [7], mergedCount: 0,
    ...over,
});
const lane = (rows: TriageLaneRow[], next: string | null = null) => ({
    rows, meta: { cap: 50, returned: rows.length, saturated: next !== null, oldestIncludedAt: null }, next,
});
const ID = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const OURS = row({ id: ID(1), consoleLine: '403 request:triage permission not held' });
const APP = row({ id: ID(2), lane: 'app', words: 'Ops calendar shows last week twice', screen: 'operations', witnesses: 3, witnessMembers: 3, witnessIds: [7, 8, 9], mergedCount: 2 });
const APP2 = row({ id: ID(3), lane: 'app', words: 'Push stopped after my phone updated', screen: 'settings', helpAnswerId: 'push-notifications' });
const ASK = row({ id: ID(4), kind: 'ask', lane: 'ask', words: 'Minimum stock level per item', whatInstead: 'A spreadsheet', screen: 'quartermaster' });
const read = (l: Partial<Record<'ours' | 'app' | 'ask', ReturnType<typeof lane>>> = {}) => ({
    supportTriage: { ours: lane([OURS]), app: lane([APP, APP2]), ask: lane([ASK]), ...l },
});
const ENVELOPE = { envelope: { screen: { view: 'dispatch', record: null }, build: { version: '16.0.0', deploy: null }, when: null, running: null, viewport: null, role: null, network: null, clicks: null, console: ['403 request:triage'], struck: ['when'] } };

const laneOf = (id: string) => document.querySelector(`[data-lane="${id}"]`) as HTMLElement;
const reportOf = (id: string) => document.querySelector(`[data-triage-report="${id}"]`) as HTMLElement;
const triageReads = () => h.getStateSubset.mock.calls.filter(([q]) => q === 'support_triage').length;

function serve(lanes: () => unknown = () => read()) {
    h.getStateSubset.mockImplementation(async (q: string) => {
        if (q === 'support_triage') return lanes();
        if (q.startsWith('support_report&')) return ENVELOPE;
        throw new Error(`unexpected read ${q}`);
    });
}

async function openRow(id: string, words: string) {
    await waitFor(() => expect(reportOf(id)).toBeTruthy());
    fireEvent.click(within(reportOf(id)).getByRole('button', { name: words }));
    await waitFor(() => expect(reportOf(id).querySelector('[data-envelope-readout]')).toBeTruthy());
}

beforeEach(() => {
    h.getStateSubset.mockReset();
    h.rpc.mockReset();
    h.addToast.mockReset();
    h.rpc.mockResolvedValue({ success: true });
});
afterEach(cleanup);

describe('Member reports is a console page on support:triage, absent otherwise', () => {
    const ctx = (held: string[], roleId: number) => ({
        hasPermission: (p: string) => permissionSatisfied(held, p),
        isClient: isClientTier({ roleId }, { clientRoleId: 9 }),
        features: {},
        governmentsEnabled: false,
    });

    it('opens for a holder of support:triage, and is called Admin console › Server › Member reports', () => {
        expect(canOpenConsolePage('platform.support', ctx(['support:triage'], 3))).toBe(true);
        expect(canOpenPage(['support:triage'], 'platform.support', () => true)).toBe(true);
        expect(consolePagesFor(['support:triage'], () => true)).toContain('platform.support');
        expect(placeOf('platform.support')).toBe('Admin console › Server › Member reports');
    });

    it('is absent for a member without it, whatever else they hold', () => {
        expect(canOpenConsolePage('platform.support', ctx(['admin:access', 'admin:view:roster', 'admin:data:purge'], 3))).toBe(false);
        expect(consolePagesFor(['admin:access', 'admin:data:purge'], () => true)).not.toContain('platform.support');
    });

    it('is absent for the system Client role by its id, even holding support:triage', () => {
        expect(canOpenConsolePage('platform.support', ctx(['support:triage'], 9))).toBe(false);
        expect(canOpenConsolePage('home', ctx(['support:triage'], 9))).toBe(false);
    });
});

describe('Member reports', () => {
    it('draws the three lanes, each with its own reports and how many', async () => {
        serve();
        render(<MemberReportsPage page="platform.support" item={null} />);
        await waitFor(() => expect(laneOf('ask')).toBeTruthy());
        expect(within(laneOf('ours')).getByRole('heading', { name: 'Ours to answer' })).toBeInTheDocument();
        expect(within(laneOf('app')).getByRole('heading', { name: 'Looks like the app' })).toBeInTheDocument();
        expect(within(laneOf('ask')).getByRole('heading', { name: 'Feature asks' })).toBeInTheDocument();
        expect(within(laneOf('ours')).getByText('Refuse is greyed out')).toBeInTheDocument();
        expect(within(laneOf('app')).getByText('Ops calendar shows last week twice')).toBeInTheDocument();
        expect(within(laneOf('ask')).getByText('Minimum stock level per item')).toBeInTheDocument();
        expect(laneOf('app').querySelector('[data-lane-count]')?.textContent).toBe('2');
        expect(within(reportOf(ID(2))).getByText('+ 2 others')).toBeInTheDocument();
        expect(within(reportOf(ID(3))).getByText('Help has an answer for this')).toBeInTheDocument();
    });

    it('a lane with more behind it says so, never a complete count', async () => {
        serve(() => read({ ours: lane([OURS], 'cursor-1') }));
        render(<MemberReportsPage page="platform.support" item={null} />);
        await waitFor(() => expect(laneOf('ours')).toBeTruthy());
        expect(laneOf('ours').querySelector('[data-lane-count]')?.textContent).toBe('1+');
        expect(within(laneOf('ours')).getByRole('button', { name: 'Show more' })).toBeInTheDocument();
    });

    it("a failed read says Couldn't read with Try again and draws no lane; Try again reads again", async () => {
        let fail = true;
        serve(() => { if (fail) throw Object.assign(new Error('Failed'), { status: 500 }); return read(); });
        render(<MemberReportsPage page="platform.support" item={null} />);
        expect(await screen.findByText(/Couldn.t read this\./)).toBeInTheDocument();
        expect(document.querySelector('[data-lane]')).toBeNull();
        expect(document.querySelector('[data-lane-empty]')).toBeNull();
        fail = false;
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        await waitFor(() => expect(laneOf('ours')).toBeTruthy());
    });

    it("a lane holding a row it cannot read is a failed read, never a shorter lane", async () => {
        serve(() => ({ supportTriage: { ours: lane([OURS, { ...ASK, lane: 'ours' }]), app: lane([]), ask: lane([]) } }));
        render(<MemberReportsPage page="platform.support" item={null} />);
        expect(await screen.findByText(/Couldn.t read this\./)).toBeInTheDocument();
        expect(document.querySelector('[data-lane]')).toBeNull();
    });

    it('opening a row shows its console line, its witnesses and the envelope, a struck line as struck', async () => {
        serve();
        render(<MemberReportsPage page="platform.support" item={null} />);
        await openRow(ID(1), 'Refuse is greyed out');
        const r = reportOf(ID(1));
        expect(within(r).getByText('403 request:triage permission not held')).toBeInTheDocument();
        expect(within(r).getByText('Struck out by the reporter')).toBeInTheDocument();
        expect(within(r).getByText('16.0.0')).toBeInTheDocument();
        await openRow(ID(2), 'Ops calendar shows last week twice');
        expect(within(reportOf(ID(2))).getByText('3 witnesses · 3 members')).toBeInTheDocument();
    });

    it('the CONSOLE label is in the risk tone only when errors were sent', async () => {
        let consoleLines: string[] | null = ['403 request:triage'];
        h.getStateSubset.mockImplementation(async (q: string) => {
            if (q === 'support_triage') return read();
            if (q.startsWith('support_report&')) return { envelope: { ...ENVELOPE.envelope, console: consoleLines } };
            throw new Error(`unexpected read ${q}`);
        });
        render(<MemberReportsPage page="platform.support" item={null} />);
        await openRow(ID(1), 'Refuse is greyed out');
        expect(reportOf(ID(1)).querySelector('[data-envelope-line="console"]')?.className).toContain('text-risk');
        consoleLines = null;
        await openRow(ID(2), 'Ops calendar shows last week twice');
        const label = reportOf(ID(2)).querySelector('[data-envelope-line="console"]');
        expect(within(reportOf(ID(2))).getByText('No errors')).toBeInTheDocument();
        expect(label?.className).not.toContain('text-risk');
        expect(label?.className).toContain('text-faint');
    });

    it('Answer and close needs its words: blank sends nothing; words send, then the lanes are read again', async () => {
        serve();
        render(<MemberReportsPage page="platform.support" item={null} />);
        await openRow(ID(1), 'Refuse is greyed out');
        const r = reportOf(ID(1));
        fireEvent.click(within(r).getByRole('button', { name: 'Answer and close' }));
        fireEvent.change(within(r).getByLabelText(/Your answer/), { target: { value: '   ' } });
        fireEvent.click(within(r).getByRole('button', { name: 'Send and close' }));
        expect(await within(r).findByText('Say a few words to the reporter first.')).toBeInTheDocument();
        expect(h.rpc).not.toHaveBeenCalled();
        const before = triageReads();
        fireEvent.change(within(r).getByLabelText(/Your answer/), { target: { value: 'His role changed on Tuesday.' } });
        fireEvent.click(within(r).getByRole('button', { name: 'Send and close' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('support:triage_answer', { reportId: ID(1), words: 'His role changed on Tuesday.' }));
        await waitFor(() => expect(triageReads()).toBeGreaterThan(before));
    });

    it('Not for us needs its words too', async () => {
        serve();
        render(<MemberReportsPage page="platform.support" item={null} />);
        await openRow(ID(4), 'Minimum stock level per item');
        const r = reportOf(ID(4));
        expect(within(r).queryByRole('button', { name: 'Send to the platform' })).toBeNull();
        fireEvent.click(within(r).getByRole('button', { name: 'Not for us' }));
        fireEvent.click(within(r).getByRole('button', { name: 'Send' }));
        expect(await within(r).findByText('Say a few words to the reporter first.')).toBeInTheDocument();
        expect(h.rpc).not.toHaveBeenCalled();
        fireEvent.change(within(r).getByLabelText(/Why not/), { target: { value: 'We run stock by hand.' } });
        fireEvent.click(within(r).getByRole('button', { name: 'Send' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('support:triage_decline', { reportId: ID(4), words: 'We run stock by hand.' }));
    });




    it('merges into another report of the same kind only', async () => {
        serve();
        render(<MemberReportsPage page="platform.support" item={null} />);
        await openRow(ID(3), 'Push stopped after my phone updated');
        const r = reportOf(ID(3));
        fireEvent.click(within(r).getByRole('button', { name: 'Merge into another' }));
        const select = within(r).getByLabelText(/Merge into/) as HTMLSelectElement;
        const offered = [...select.options].map((o) => o.value).filter(Boolean);
        expect(offered.sort()).toEqual([ID(1), ID(2)]);
        fireEvent.change(select, { target: { value: ID(2) } });
        fireEvent.click(within(r).getByRole('button', { name: 'Merge' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('support:triage_merge', { reportId: ID(3), intoId: ID(2) }));
    });


    it('reads again when a notice names the viewer', async () => {
        serve();
        render(<MemberReportsPage page="platform.support" item={null} />);
        await waitFor(() => expect(laneOf('ours')).toBeTruthy());
        const before = triageReads();
        act(() => { window.dispatchEvent(new CustomEvent('app:realtime:notification-update', { detail: { targetUserIds: [1] } })); });
        await waitFor(() => expect(triageReads()).toBe(before + 1));
    });
});

// A reporter the triager's roster does not carry (a Client) is named from their own report's row, never drawn as a bare glyph.
describe("a reporter off the roster is named from the report's own row", () => {
    it('draws the name the row carries; a row without one stays the glyph', async () => {
        const client = row({ id: ID(1), reporterId: 77, witnessIds: [77], reporter: { id: 77, name: 'Sparrow', avatarUrl: null } });
        const bare = row({ id: ID(2), lane: 'app', reporterId: 78, witnessIds: [78] });
        serve(() => read({ ours: lane([client]), app: lane([bare]), ask: lane([]) }));
        render(<MemberReportsPage page="platform.support" item={null} />);
        await waitFor(() => expect(reportOf(ID(1))).toBeTruthy());
        expect(within(reportOf(ID(1))).getByText('Sparrow')).toBeInTheDocument();
        expect(reportOf(ID(2)).textContent).not.toMatch(/Sparrow/);
    });

    it('a row naming somebody other than its own reporter is a failed read, never a wrong name', async () => {
        const forged = row({ id: ID(1), reporterId: 77, witnessIds: [77], reporter: { id: 78, name: 'Someone else', avatarUrl: null } });
        serve(() => read({ ours: lane([forged]) }));
        render(<MemberReportsPage page="platform.support" item={null} />);
        await waitFor(() => expect(screen.getByText(/Couldn.t read this\./)).toBeInTheDocument());
        expect(document.body.textContent).not.toMatch(/Someone else/);
    });
});
