import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

// Two boots that brought nothing of what a screen stands on, through the REAL MembersProvider and OperationsProvider: the
// degraded one (a list failed and the whole boot answered 200 with an error, api/query.ts handleInitialState's catch;
// bootBeside holds the body) is could-not-tell on every screen, with a way out; and one made with Operations off, whose Home
// asks for the operations once when the module is switched on in the open tab.

const h = vi.hoisted(() => ({
    setters: new Map<string, Array<(d: unknown) => void>>(),
    reg: (k: string, fn: (d: unknown) => void) => { h.setters.set(k, [...(h.setters.get(k) ?? []), fn]); return () => undefined; },
    rpc: async () => ({}),
    noop: () => undefined,
    fmt: Object.assign((iso?: string | null) => String(iso ?? ''), { date: String, time: String, prefs: {} }),
    features: undefined as Record<string, { enabled?: boolean }> | undefined,
    refresh: vi.fn(async (): Promise<void> => undefined),
}));
vi.mock('../contexts/DataCoreContext', () => ({ useDataCore: () => ({ rpcAction: h.rpc, registerSliceSetter: h.reg, touchMember: h.noop, beginRead: h.noop }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 1, name: 'Ada' }, hasPermission: () => true }),
    useFormatDate: () => h.fmt,
    useIsClient: () => false,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: h.features }, refreshOperations: h.refresh, hydratedServiceRequests: [] }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ viewOperationDetails: h.noop, viewRequestDetails: h.noop }) }));
vi.mock('../contexts/RequestsContext', () => ({
    useRequests: () => ({ hydratedServiceRequests: [], requestCounts: null, requestsMeta: null, requestCountsBehind: false, watchRequestCounts: () => undefined }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ serviceTypes: [] }) }));
vi.mock('../hooks/useJumpTo', () => ({ useViewGateContext: () => ({ hasPermission: () => false, features: {}, isClient: false }) }));

import { MembersProvider, useMembers } from '../contexts/MembersContext';
import { OperationsProvider } from '../contexts/OperationsContext';
import OperationsWidget from '../components/views/home/widgets/OperationsWidget';
import AssignedWorkWidget from '../components/views/home/widgets/AssignedWorkWidget';
import HomeStrip from '../components/views/home/HomeStrip';
import MemberPickEmpty from '../components/shared/MemberPickEmpty';
import { homeLede, crewChipLabel, orgAnswering } from '../lib/clientThread';
import { RequestDutyWarning } from '../components/modals/CreateRequestModal';

const NOW = Date.parse('2026-11-25T10:00:00Z');
const land = (body: Record<string, unknown>) => act(() => { for (const fns of [...h.setters.values()]) for (const fn of fns) fn(body); });

/** The Client's chip, lede and form, off the duty this tab holds (ClientHome's own lines). */
function ClientWords() {
    const m = useMembers();
    const unread = m.dutyUnknown && m.dutyMode !== 'off';
    const answering = !unread && orgAnswering(m.dutyMode, m.onDutyCount);
    return (
        <div data-testid="client">
            <p>{crewChipLabel(m.dutyMode, m.onDutyCount, unread)}</p>
            <p>{homeLede(answering, 'Aurora', unread)}</p>
            <RequestDutyWarning mode={m.dutyMode} onDutyCount={m.onDutyCount} unread={unread} orgName="Aurora" />
        </div>
    );
}
const home = (booted = true) => (
    <MembersProvider><OperationsProvider>{booted && <>
        <HomeStrip now={NOW} headingRef={React.createRef()} />
        <section aria-label="operations"><OperationsWidget size="S" now={NOW} /></section>
        <section aria-label="assigned"><AssignedWorkWidget size="S" now={NOW} /></section>
        <ClientWords />
        <MemberPickEmpty testId="pick" />
    </>}</OperationsProvider></MembersProvider>
);
const region = (name: string) => screen.getByRole('region', { name });

beforeEach(() => {
    h.setters.clear();
    h.features = undefined;
    h.refresh.mockReset().mockResolvedValue(undefined);
});
afterEach(cleanup);

/** As api/query.ts answers it. */
const DEGRADED = {
    config: { buildVersion: 'x' }, needsSetup: false, currentUser: { id: 1, name: 'Ada' },
    duty: { mode: 'availability', onDutyCount: 0, shifts: [], unknown: true }, operationsUnread: true, rosterUnread: true,
    error: 'Database Connection Error',
};

/** The screens draw once the boot has landed. */
const openOn = async (body: Record<string, unknown>) => {
    const r = render(home(false));
    land(body);
    r.rerender(home());
    await act(async () => { await Promise.resolve(); });
    return r;
};

describe('the boot that failed whole', () => {
    it('nobody on duty, no operation and no member are said of nothing read, and nothing waits for ever', async () => {
        await openOn(DEGRADED);
        // Said by the boot: nothing is asked to find it out.
        expect(h.refresh).not.toHaveBeenCalled();
        const client = screen.getByTestId('client');
        for (const words of [/No crews on duty/, /Nobody is on shift/, /No units are on duty/]) expect(client).not.toHaveTextContent(words);
        expect(region('operations')).toHaveTextContent("Operations couldn't be read.");
        expect(within(region('operations')).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
        expect(region('assigned')).toHaveTextContent("Operations couldn't be read.");
        // The band's live line says the board was not read; ASSIGNED's figure is the widget's (above).
        expect(screen.getByTestId('band-live')).toHaveTextContent("Couldn't read duty");
        expect(screen.getByTestId('home-band')).not.toHaveTextContent(/\d on duty|Nobody on duty/);
        expect(screen.getByTestId('pick')).toHaveTextContent("Couldn't read the members.");
        expect(within(screen.getByTestId('pick')).getByRole('button')).toBeInTheDocument();
    });

    it('the reads that answer next settle each, and the mode the org runs was never taken from it', async () => {
        await openOn({ dutyMode: 'off', onDutyCount: 0 });
        land(DEGRADED);
        land({ users: [], ranks: [], usersMeta: null });
        land({ operations: [], operationTemplates: [] });
        await act(async () => { await Promise.resolve(); });
        expect(screen.getByTestId('pick')).toHaveTextContent('Nobody matches.');
        expect(region('operations')).toHaveTextContent('No operation is scheduled or running.');
        expect(region('assigned')).toHaveTextContent('Nothing is assigned to you.');
        // Off is the org's word, not the stand-in's: no duty words are drawn for it.
        expect(screen.getByTestId('home-band')).not.toHaveTextContent(/duty/i);
    });
});

describe('Operations switched on in an open tab (its boot brought none)', () => {
    const boot = { users: [], ranks: [], duty: { mode: 'availability', onDutyCount: 0, shifts: [] } };
    const switchOn = async () => {
        h.features = { operations: { enabled: false } };
        const r = await openOn(boot);
        expect(h.refresh).not.toHaveBeenCalled();
        h.features = { operations: { enabled: true } };
        r.rerender(home());
        await act(async () => { await Promise.resolve(); });
        return r;
    };

    it('Home asks once for the page, waits while it is out, and draws what lands', async () => {
        let answer: () => void = () => undefined;
        h.refresh.mockImplementation(() => new Promise<void>((r) => { answer = r; }));
        await switchOn();
        expect(h.refresh).toHaveBeenCalledTimes(1);
        expect(await within(region('operations')).findByRole('status', { name: 'Reading operations' })).toBeInTheDocument();
        await act(async () => { for (const fn of h.setters.get('operations') ?? []) fn({ operations: [], operationTemplates: [] }); answer(); });
        expect(region('operations')).toHaveTextContent('No operation is scheduled or running.');
        expect(region('assigned')).toHaveTextContent('Nothing is assigned to you.');
        expect(h.refresh).toHaveBeenCalledTimes(1);
    });

    it('an ask that lands nothing ends the wait everywhere on the page; Try again asks again', async () => {
        await switchOn();
        expect(h.refresh).toHaveBeenCalledTimes(1);
        expect(region('operations')).toHaveTextContent("Operations couldn't be read.");
        expect(region('assigned')).toHaveTextContent("Operations couldn't be read.");
        h.refresh.mockImplementation(async () => { for (const fn of h.setters.get('operations') ?? []) fn({ operations: [], operationTemplates: [] }); });
        await act(async () => { fireEvent.click(within(region('operations')).getByRole('button', { name: 'Try again' })); });
        expect(h.refresh).toHaveBeenCalledTimes(2);
        expect(region('operations')).toHaveTextContent('No operation is scheduled or running.');
        expect(region('assigned')).toHaveTextContent('Nothing is assigned to you.');
    });
});

describe('an operations read that never settles (a connection lost mid-read)', () => {
    const boot = { users: [], ranks: [], duty: { mode: 'availability', onDutyCount: 0, shifts: [] } };
    const answers = async () => { for (const fn of h.setters.get('operations') ?? []) fn({ operations: [], operationTemplates: [] }); };
    const hung = () => new Promise<void>(() => undefined);
    beforeEach(() => { h.features = { operations: { enabled: true } }; });
    afterEach(() => { vi.restoreAllMocks(); });

    it('is nobody else\'s: leaving Home and coming back asks again', async () => {
        h.refresh.mockImplementationOnce(hung);
        const first = await openOn(boot);
        expect(h.refresh).toHaveBeenCalledTimes(1);
        expect(await within(region('operations')).findByRole('status', { name: 'Reading operations' })).toBeInTheDocument();
        first.unmount();
        h.setters.clear();
        h.refresh.mockImplementation(answers);
        await openOn(boot);
        expect(h.refresh).toHaveBeenCalledTimes(2);
        expect(region('operations')).toHaveTextContent('No operation is scheduled or running.');
    });

    it('a screen opened over it shares it only while it is young', async () => {
        const at = vi.spyOn(Date, 'now').mockReturnValue(NOW);
        h.refresh.mockImplementation(hung);
        await openOn(boot);
        expect(h.refresh).toHaveBeenCalledTimes(1);
        at.mockReturnValue(NOW + 1900);
        render(home());
        expect(h.refresh).toHaveBeenCalledTimes(1);
        // A screen that shared it and went leaves it to the ones still up.
        render(home()).unmount();
        render(home());
        expect(h.refresh).toHaveBeenCalledTimes(1);
        at.mockReturnValue(NOW + 2000);
        render(home());
        expect(h.refresh).toHaveBeenCalledTimes(2);
    });

    it('Try again reads whatever is out, and that read alone ends its wait', async () => {
        await openOn(boot);
        h.refresh.mockReset();
        expect(region('operations')).toHaveTextContent("Operations couldn't be read.");
        let first: () => void = () => undefined;
        h.refresh.mockImplementationOnce(() => new Promise<void>((r) => { first = r; })).mockImplementationOnce(hung);
        const again = (name: string) => act(async () => { fireEvent.click(within(region(name)).getByRole('button', { name: 'Try again' })); });
        await again('operations');
        expect(h.refresh).toHaveBeenCalledTimes(1);
        await again('assigned');
        expect(h.refresh).toHaveBeenCalledTimes(2);
        // The first, overtaken, answers: the second press's wait is not over.
        await act(async () => { first(); });
        expect(await within(region('assigned')).findByRole('status', { name: 'Reading your work' })).toBeInTheDocument();
        // Nor is its place taken: a screen opened now shares the second press's read.
        render(home());
        expect(h.refresh).toHaveBeenCalledTimes(2);
    });

    it('an ask of its own that a press overtook does not end the press\'s wait', async () => {
        let mountAsk: () => void = () => undefined;
        h.refresh.mockImplementationOnce(() => new Promise<void>((r) => { mountAsk = r; })).mockImplementation(hung);
        await openOn(boot);
        land({ operationsUnread: true });
        expect(region('operations')).toHaveTextContent("Operations couldn't be read.");
        await act(async () => { fireEvent.click(within(region('operations')).getByRole('button', { name: 'Try again' })); });
        expect(h.refresh).toHaveBeenCalledTimes(2);
        await act(async () => { mountAsk(); });
        expect(await within(region('operations')).findByRole('status', { name: 'Reading operations' })).toBeInTheDocument();
    });
});
