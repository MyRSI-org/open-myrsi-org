import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, waitFor, fireEvent, cleanup } from '@testing-library/react';
import { bootSettled } from './helpers/addressBoot';

// =============================================================================
// The `operation` address, with its tab
// =============================================================================
// `?view=operation-detail&operation=<uuid>&tab=situation|mission|execution|admin|command|live|debrief`:
//   - the scheme: the uuid normalised lower, the tab read only on an operation and only from OP_TABS (the server's
//     notice tabs), and parse(format(a)) === a with and without a tab;
//   - links stored before the tabs name a PHASE: `phase=plan` opens the status's own tab, `phase=run` Live,
//     `phase=debrief` Debrief, and the address is written back with the tab by replaceState (no new entry);
//   - the boot read goes through the Operations gate, then the gated by-id read (`operation_detail`);
//     null (missing, foreign and hidden alike) lands on the centre with a notice; the tab opens;
//   - a tab change is a navigation (one history entry); Back moves the tab on the same operation
//     without reading it again, and to another operation through the read;
//   - the bell opens an operation link the same way, an old phase link included.

const { addToast, getOperation, getServiceRequest, gate } = vi.hoisted(() => ({
    addToast: vi.fn(),
    getOperation: vi.fn(),
    getServiceRequest: vi.fn(),
    gate: { perms: new Set<string>(), features: {} as Record<string, unknown> },
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast }) }));
vi.mock('../services/apiService', () => ({
    default: { getOperation: (...a: unknown[]) => getOperation(...a), getServiceRequest: (...a: unknown[]) => getServiceRequest(...a) },
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: { id: 5, role: 'Member' }, hasPermission: (p: string) => gate.perms.has(p) }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: gate.features } }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => async () => 'none' }));

import { NavigationProvider, useNavigation } from '../contexts/NavigationContext';
import AddressableRecords from '../components/layout/AddressableRecords';
import { useOpenNotificationLink } from '../hooks/useOpenNotificationLink';
import { formatAddress, linkTargetView, opTabFromLegacyPhase, parseAddress, stashPendingAddress, takePendingAddress, OP_TABS } from '../lib/addressable';
import { OPERATION_LINK_TABS, operationLink } from '../lib/operations/phase';

const OP1 = '4b71c9aa-1111-4c9a-8e00-000000000001';
const OP2 = '9e20a4bb-2222-4c9a-8e00-000000000002';
const here = () => window.location.pathname + window.location.search;
const setUrl = (to: string) => window.history.replaceState({}, '', to);

function Probe() {
    const nav = useNavigation();
    const openLink = useOpenNotificationLink();
    return (
        <div>
            <span data-testid="view">{nav.activeView}</span>
            <span data-testid="op">{nav.selectedOperation?.id ?? 'none'}</span>
            <span data-testid="tab">{nav.operationTab ?? 'implied'}</span>
            <button type="button" onClick={() => nav.setOperationTab('debrief')}>to-debrief</button>
            <button type="button" onClick={() => nav.setOperationTab(null)}>to-implied</button>
            <button type="button" onClick={() => nav.replaceOperationTab(null)}>correct-tab</button>
            <button type="button" onClick={() => openLink(`?view=operation-detail&operation=${OP2}&tab=live`)}>bell</button>
            <button type="button" onClick={() => openLink(`?view=operation-detail&operation=${OP2}&phase=debrief`)}>old-bell</button>
        </div>
    );
}
const Authed = () => (
    <NavigationProvider>
        <AddressableRecords />
        <Probe />
    </NavigationProvider>
);
const text = (id: string) => screen.getByTestId(id).textContent;

beforeEach(() => {
    addToast.mockReset();
    getOperation.mockReset();
    getServiceRequest.mockReset();
    sessionStorage.clear();
    setUrl('/');
    gate.perms = new Set(['operations:view']);
    gate.features = {};
});

describe('the scheme', () => {
    it('an operation is a uuid (normalised lower) whose view is operation-detail; the tab rides with it', () => {
        expect(parseAddress(`?view=operation-detail&operation=${OP1.toUpperCase()}&tab=live`)).toEqual({
            view: 'operation-detail', entity: { kind: 'operation', id: OP1 }, opTab: 'live',
        });
        expect(parseAddress(`?operation=${OP1}`)).toEqual({ view: 'operation-detail', entity: { kind: 'operation', id: OP1 } });
        expect(parseAddress('?operation=OP-4B71C9')).toEqual({});
        expect(parseAddress(`?operation=${OP1}x`)).toEqual({});
    });

    it("only the seven tabs are read (the server's notice tabs, in SMEAC order), and only on an operation", () => {
        expect(OP_TABS).toEqual(['situation', 'mission', 'execution', 'admin', 'command', 'live', 'debrief']);
        expect(OP_TABS).toBe(OPERATION_LINK_TABS);
        for (const t of OP_TABS) expect(parseAddress(`?operation=${OP1}&tab=${t}`).opTab).toBe(t);
        expect(parseAddress(`?operation=${OP1}&tab=edit`).opTab).toBeUndefined();
        expect(parseAddress(`?operation=${OP1}&tab=LIVE`).opTab).toBeUndefined();
        expect(parseAddress(`?operation=${OP1}&tab=plan`).opTab).toBeUndefined();
        expect(parseAddress('?view=request-detail&request=SR-ABC123&tab=live').opTab).toBeUndefined();
        expect(parseAddress('?view=operations&tab=live')).toEqual({ view: 'operations' });
    });

    it("a stored phase link is redirected: plan to the status's own tab, run to Live, debrief to Debrief; a tab beside it wins", () => {
        expect(parseAddress(`?view=operation-detail&operation=${OP1}&phase=plan`)).toEqual({ view: 'operation-detail', entity: { kind: 'operation', id: OP1 } });
        expect(parseAddress(`?view=operation-detail&operation=${OP1}&phase=run`).opTab).toBe('live');
        expect(parseAddress(`?view=operation-detail&operation=${OP1}&phase=debrief`).opTab).toBe('debrief');
        expect(parseAddress(`?view=operation-detail&operation=${OP1}&phase=edit`).opTab).toBeUndefined();
        expect(parseAddress(`?view=operation-detail&operation=${OP1}&phase=run&tab=mission`).opTab).toBe('mission');
        expect(opTabFromLegacyPhase('RUN')).toBeNull();
        // Written back, the redirected link names the tab and never the phase.
        expect(formatAddress('/', parseAddress(`?view=operation-detail&operation=${OP1}&phase=run`))).toBe(`/?view=operation-detail&operation=${OP1}&tab=live`);
        expect(formatAddress('/', parseAddress(`?view=operation-detail&operation=${OP1}&phase=plan`))).toBe(`/?view=operation-detail&operation=${OP1}`);
    });

    it("round-trips, with a tab and without one; the server's link builder writes what the parser reads", () => {
        for (const q of [`?view=operation-detail&operation=${OP1}&tab=debrief`, `?view=operation-detail&operation=${OP1}`]) {
            expect(formatAddress('/', parseAddress(q))).toBe(`/${q}`);
            expect(parseAddress(formatAddress('/', parseAddress(q)))).toEqual(parseAddress(q));
        }
        for (const t of OPERATION_LINK_TABS) expect(parseAddress(operationLink(OP1, t)).opTab).toBe(t);
        expect(parseAddress(operationLink(OP1, null)).opTab).toBeUndefined();
        // A tab is written only beside an operation.
        expect(formatAddress('/', { view: 'operations', opTab: 'live' })).toBe('/?view=operations');
    });

    it('survives the login round trip, tab and all (an old phase link arrives as its tab)', () => {
        stashPendingAddress(`?view=operation-detail&operation=${OP1}&tab=live`);
        expect(takePendingAddress()).toEqual({ view: 'operation-detail', entity: { kind: 'operation', id: OP1 }, opTab: 'live' });
        stashPendingAddress(`?view=operation-detail&operation=${OP1}&phase=debrief`);
        expect(takePendingAddress()).toEqual({ view: 'operation-detail', entity: { kind: 'operation', id: OP1 }, opTab: 'debrief' });
    });

    it("a notice link to an operation targets the Operations destination (for the bell's gate)", () => {
        expect(linkTargetView(`?view=operation-detail&operation=${OP1}&tab=admin`, 5)).toBe('operation-detail');
        expect(linkTargetView(`?view=operation-detail&operation=${OP1}&phase=plan`, 5)).toBe('operation-detail');
    });
});

describe('the address bar', () => {
    it('opens the operation the address names, on its tab, through the gated read', async () => {
        getOperation.mockResolvedValue({ id: OP1, name: 'OP LANTERN' });
        setUrl(`/?view=operation-detail&operation=${OP1}&tab=live`);
        render(<Authed />);
        await waitFor(() => expect(text('view')).toBe('operation-detail'));
        expect(getOperation).toHaveBeenCalledWith(OP1);
        expect(text('op')).toBe(OP1);
        expect(text('tab')).toBe('live');
        await waitFor(() => expect(here()).toBe(`/?view=operation-detail&operation=${OP1}&tab=live`));
    });

    it('an old phase link opens on its tab, and the address is rewritten in place with the tab (no new entry)', async () => {
        getOperation.mockResolvedValue({ id: OP1, name: 'OP LANTERN' });
        setUrl(`/?view=operation-detail&operation=${OP1}&phase=run`);
        const before = window.history.length;
        render(<Authed />);
        await waitFor(() => expect(text('tab')).toBe('live'));
        await waitFor(() => expect(here()).toBe(`/?view=operation-detail&operation=${OP1}&tab=live`));
        expect(window.history.length).toBe(before);
        cleanup();
        setUrl(`/?view=operation-detail&operation=${OP1}&phase=plan`);
        render(<Authed />);
        await waitFor(() => expect(text('op')).toBe(OP1));
        expect(text('tab')).toBe('implied');
        await waitFor(() => expect(here()).toBe(`/?view=operation-detail&operation=${OP1}`));
    });

    it('without a tab it opens on the one its status implies, and the address says nothing more', async () => {
        getOperation.mockResolvedValue({ id: OP1, name: 'OP LANTERN' });
        setUrl(`/?view=operation-detail&operation=${OP1}`);
        render(<Authed />);
        await waitFor(() => expect(text('op')).toBe(OP1));
        expect(text('tab')).toBe('implied');
        await waitFor(() => expect(here()).toBe(`/?view=operation-detail&operation=${OP1}`));
    });

    it('null (missing, foreign or hidden: one answer) lands on the centre with a notice', async () => {
        getOperation.mockResolvedValue(null);
        setUrl(`/?view=operation-detail&operation=${OP1}&tab=live`);
        render(<Authed />);
        await waitFor(() => expect(text('view')).toBe('operations'));
        expect(addToast).toHaveBeenCalledWith('That operation could not be opened', expect.anything(), '', expect.objectContaining({ description: 'It may no longer exist, or it is outside what you can see.' }));
        await waitFor(() => expect(here()).toBe('/?view=operations'));
    });

    it('a viewer the Operations gate refuses is told, and nothing is read', async () => {
        gate.perms = new Set();
        setUrl(`/?view=operation-detail&operation=${OP1}`);
        render(<Authed />);
        await waitFor(() => expect(addToast).toHaveBeenCalledWith('That page could not be opened', expect.anything(), '', expect.anything()));
        expect(getOperation).not.toHaveBeenCalled();
    });

    it('a tab change is a history entry; Back moves the tab on the same operation without reading it again', async () => {
        getOperation.mockResolvedValue({ id: OP1, name: 'OP LANTERN' });
        setUrl(`/?view=operation-detail&operation=${OP1}&tab=live`);
        render(<Authed />);
        await waitFor(() => expect(here()).toBe(`/?view=operation-detail&operation=${OP1}&tab=live`));
        const before = window.history.length;
        fireEvent.click(screen.getByRole('button', { name: 'to-debrief' }));
        await waitFor(() => expect(here()).toBe(`/?view=operation-detail&operation=${OP1}&tab=debrief`));
        expect(window.history.length).toBe(before + 1);
        // Back to the Live entry (popstate as the browser fires it).
        setUrl(`/?view=operation-detail&operation=${OP1}&tab=live`);
        await act(async () => { window.dispatchEvent(new PopStateEvent('popstate')); });
        await waitFor(() => expect(text('tab')).toBe('live'));
        expect(getOperation).toHaveBeenCalledTimes(1);
    });

    it('a tab the status has not is corrected in place: the address drops it and no entry is added', async () => {
        getOperation.mockResolvedValue({ id: OP1, name: 'OP LANTERN' });
        setUrl(`/?view=operation-detail&operation=${OP1}&tab=live`);
        render(<Authed />);
        await waitFor(() => expect(here()).toBe(`/?view=operation-detail&operation=${OP1}&tab=live`));
        const before = window.history.length;
        // The shell draws Situation for a scheduled operation and corrects the address it was handed.
        fireEvent.click(screen.getByRole('button', { name: 'correct-tab' }));
        await waitFor(() => expect(here()).toBe(`/?view=operation-detail&operation=${OP1}`));
        expect(window.history.length).toBe(before);
        expect(text('tab')).toBe('implied');
        // The next real move is a navigation again.
        fireEvent.click(screen.getByRole('button', { name: 'to-debrief' }));
        await waitFor(() => expect(here()).toBe(`/?view=operation-detail&operation=${OP1}&tab=debrief`));
        expect(window.history.length).toBe(before + 1);
    });

    it('Back to another operation reads it through the gate and opens it on its tab', async () => {
        getOperation.mockImplementation(async (id: string) => ({ id, name: id === OP1 ? 'OP ONE' : 'OP TWO' }));
        setUrl(`/?view=operation-detail&operation=${OP1}&tab=live`);
        // The boot replaces the entry a render after the first paint: wait for it before moving the address (tests/helpers/addressBoot.ts).
        const settled = bootSettled();
        render(<Authed />);
        await waitFor(() => expect(text('op')).toBe(OP1));
        await settled();
        setUrl(`/?view=operation-detail&operation=${OP2}&tab=debrief`);
        await act(async () => { window.dispatchEvent(new PopStateEvent('popstate')); });
        await waitFor(() => expect(text('op')).toBe(OP2));
        expect(text('tab')).toBe('debrief');
        expect(getOperation).toHaveBeenLastCalledWith(OP2);
    });
});

describe('the bell', () => {
    it('opens an operation link through the same read, on the tab the notice names', async () => {
        getOperation.mockResolvedValue({ id: OP2, name: 'OP TWO' });
        render(<Authed />);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'bell' })); });
        await waitFor(() => expect(text('op')).toBe(OP2));
        expect(text('view')).toBe('operation-detail');
        expect(text('tab')).toBe('live');
        expect(getServiceRequest).not.toHaveBeenCalled();
    });

    it('an old bell row that names a phase opens on its tab', async () => {
        getOperation.mockResolvedValue({ id: OP2, name: 'OP TWO' });
        render(<Authed />);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'old-bell' })); });
        await waitFor(() => expect(text('op')).toBe(OP2));
        expect(text('tab')).toBe('debrief');
        await waitFor(() => expect(here()).toBe(`/?view=operation-detail&operation=${OP2}&tab=debrief`));
    });

    it('a refused operation link lands on the centre and says so, without a request fetch', async () => {
        getOperation.mockResolvedValue(null);
        render(<Authed />);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'bell' })); });
        await waitFor(() => expect(text('view')).toBe('operations'));
        expect(addToast).toHaveBeenCalledWith("That can't be opened from here. It may be outside what you can see.", null, '', expect.anything());
        expect(getServiceRequest).not.toHaveBeenCalled();
    });
});
