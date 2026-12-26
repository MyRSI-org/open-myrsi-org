import React, { StrictMode, useEffect } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, cleanup, fireEvent } from '@testing-library/react';

// =============================================================================
// A push tap opens its record
// =============================================================================
// While the boot address names a record or a page, Home is never mounted (hooks/useAddressHold.ts), so nothing of it is read;
// an operation's read and a request's start with their screens' code, behind the gate, once; every refusal lands where it did;
// a member who presses something else wins; Back reads once. The real NavigationProvider, AddressableRecords and hook; the
// shell here does what DashboardApp does with them (tests/dashboardGates.test.tsx holds DashboardApp to it).

const h = vi.hoisted(() => ({
    addToast: vi.fn(),
    rpc: vi.fn(),
    getOperation: vi.fn(),
    readEntityNow: vi.fn(),
    openEam: vi.fn(),
    homeMounts: 0,
    perms: new Set<string>(),
    client: false,
    governments: false,
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast }) }));
vi.mock('../services/apiService', () => ({ default: { rpc: (...a: unknown[]) => h.rpc(...a), getOperation: (...a: unknown[]) => h.getOperation(...a) } }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: { id: 5, role: 'Member', roleId: h.client ? 1 : 9 }, hasPermission: (p: string) => h.perms.has(p) }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: {}, clientRoleId: 1 }, readEntityNow: h.readEntityNow }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: h.governments } }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => (...a: unknown[]) => h.openEam(...a) }));

import { NavigationProvider, useNavigation } from '../contexts/NavigationContext';
import AddressableRecords from '../components/layout/AddressableRecords';
import { useAddressHold, useShellNavigate } from '../hooks/useAddressHold';
import { ADDRESS_HOLD_MS } from '../lib/bootAddress';
import type { ViewGateContext } from '../lib/viewGates';
import { PENDING_ADDRESS_KEY, stashPendingAddress } from '../lib/addressable';
import { dropHandedRead, dropHandedRequest, peekHandedRead, takeHandedRead, takeHandedRequest } from '../components/views/operations/addressRead';
import { OPERATION_DETAIL_REFRESH_EVENT, announceDetailChanged } from '../components/views/operations/debrief/debriefClient';
import { registerViewCode, setClientApp, type ScreenCode } from '../lib/screenPreload';
import { SearchProvider } from '../contexts/SearchContext';
import JumpTo from '../components/layout/JumpTo';
import { preloadJumpToCode } from '../components/layout/jumpToCode';
import { JUMP_TO_EVENT } from '../hooks/useJumpTo';
// The palette is code of its own: here, as a first ⌘K leaves it.
await preloadJumpToCode();

const OP1 = '4b71c9aa-1111-4c9a-8e00-000000000001';
const OP2 = '9e20a4bb-2222-4c9a-8e00-000000000002';
const SR = 'SR-A1B2C3';
const here = () => window.location.pathname + window.location.search;
const setUrl = (to: string) => window.history.replaceState({}, '', to);
const answer = (row: unknown) => ({ data: row });
const deferred = <T,>() => {
    let resolve!: (v: T) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<T>((a, b) => { resolve = a; reject = b; });
    return { promise, resolve, reject };
};
const tick = () => act(async () => { await new Promise((r) => { setTimeout(r, 0); }); });

function Home() {
    useEffect(() => { h.homeMounts += 1; }, []);
    return <div data-testid="home">Home</div>;
}

function Shell() {
    const nav = useNavigation();
    const gate: ViewGateContext = { hasPermission: (p) => h.perms.has(p), isClient: h.client, features: {}, governmentsEnabled: h.governments };
    const { heldView, settleAddress, declineAddress, declined } = useAddressHold(5, nav.activeView, gate);
    // DashboardApp's goTo (the sidebar and the header); `roster` and `home-direct` are a move the shell's press does not see.
    const goTo = useShellNavigate(declineAddress, nav.setActiveView);
    return (
        <div>
            <AddressableRecords onSettled={settleAddress} declined={declined} />
            {/* DashboardApp hands Jump to the same decline. */}
            <JumpTo onNavigate={declineAddress} />
            <span data-testid="held">{heldView ?? 'none'}</span>
            <span data-testid="view">{nav.activeView}</span>
            <span data-testid="op">{nav.selectedOperation?.id ?? 'none'}</span>
            <span data-testid="req">{nav.selectedRequest?.id ?? 'none'}</span>
            <button type="button" onClick={() => nav.setActiveView('roster')}>roster</button>
            <button type="button" onClick={() => goTo('dashboard')}>go-home</button>
            <button type="button" onClick={() => nav.setActiveView('dashboard')}>home-direct</button>
            <main>{heldView !== null ? <div data-testid="frame" /> : nav.activeView === 'dashboard' ? <Home /> : <div data-testid="page">{nav.activeView}</div>}</main>
        </div>
    );
}
const App = () => <NavigationProvider><SearchProvider><Shell /></SearchProvider></NavigationProvider>;
const text = (id: string) => screen.getByTestId(id).textContent;
const press = (name: string) => act(async () => { screen.getByRole('button', { name }).click(); });
const back = async () => {
    await act(async () => {
        await new Promise<void>((res) => {
            const on = () => { window.removeEventListener('popstate', on); res(); };
            window.addEventListener('popstate', on);
            window.history.back();
        });
    });
    await tick();
};

const code = () => ({ preload: vi.fn(async () => undefined), isLoaded: () => true });
let member: Record<string, ReturnType<typeof code>>;
let client: Record<string, ReturnType<typeof code>>;

beforeEach(() => {
    for (const f of [h.addToast, h.rpc, h.getOperation, h.readEntityNow, h.openEam]) f.mockReset();
    h.homeMounts = 0;
    h.perms = new Set(['operations:view']);
    h.client = false;
    h.governments = false;
    sessionStorage.clear();
    member = { 'operation-detail': code(), 'operation-settle': code(), 'request-detail': code(), dashboard: code() };
    client = { 'request-detail': code() };
    registerViewCode(member as unknown as Record<string, ScreenCode>, client as unknown as Record<string, ScreenCode>);
    setClientApp(false);
    setUrl('/');
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
    for (const id of [OP1, OP2]) dropHandedRead(id);
    dropHandedRequest(SR);
    registerViewCode({}, {});
    setClientApp(false);
});

describe('Home while the boot address is followed', () => {
    it('is never mounted on the way to an operation: the frame alone, then the record', async () => {
        const d = deferred<unknown>();
        h.rpc.mockReturnValue(d.promise);
        setUrl(`/?view=operation-detail&operation=${OP1}`);
        render(<App />);
        await tick();
        expect(text('held')).toBe('operation-detail');
        expect(screen.getByTestId('frame')).toBeInTheDocument();
        await act(async () => { d.resolve(answer({ id: OP1, name: 'OP LANTERN' })); });
        await tick();
        expect([text('view'), text('op'), text('held')]).toEqual(['operation-detail', OP1, 'none']);
        expect(h.homeMounts).toBe(0);
        expect(here()).toBe(`/?view=operation-detail&operation=${OP1}`);
    });

    it.each([
        ['a page', '/?view=roster', 'roster'],
        ['a member', '/?view=member-record&member=7', 'member-record'],
        ['a wiki page', '/?view=wiki&page=44444444-4444-4444-8444-444444444444', 'wiki'],
        ['your own record', '/?view=member-record&member=5', 'me'],
    ])('nor on the way to %s', async (_what, url, view) => {
        h.perms = new Set(['roster:view', 'wiki:view', 'user:view:roster', 'org:view:roster']);
        setUrl(url);
        render(<App />);
        expect(text('held')).toBe(view);
        await tick();
        expect([text('view'), text('held'), h.homeMounts]).toEqual([view, 'none', 0]);
    });

    it('the stash a sign-in left behind holds it as the live address does, and is still taken', async () => {
        const d = deferred<unknown>();
        h.rpc.mockReturnValue(d.promise);
        stashPendingAddress(`?view=operation-detail&operation=${OP1}`);
        render(<App />);
        await tick();
        expect(text('held')).toBe('operation-detail');
        expect(sessionStorage.getItem(PENDING_ADDRESS_KEY)).toBeNull();
        await act(async () => { d.resolve(answer({ id: OP1 })); });
        await tick();
        expect([text('view'), h.homeMounts]).toEqual(['operation-detail', 0]);
    });

    it('no address, Home itself and the radio link hold nothing', async () => {
        for (const url of ['/', '/?view=dashboard', '/?view=dashboard&arrange=1', '/?view=radio']) {
            h.homeMounts = 0;
            setUrl(url);
            render(<App />);
            expect(h.homeMounts, url).toBe(1);
            await tick();
            cleanup();
        }
    });

    it('an address the gate refuses holds nothing: no read, no code, Home at once and the notice', async () => {
        h.perms = new Set();
        setUrl(`/?view=operation-detail&operation=${OP1}`);
        render(<App />);
        expect(screen.getByTestId('home')).toBeInTheDocument();
        await tick();
        expect(text('view')).toBe('dashboard');
        expect(screen.getByTestId('home')).toBeInTheDocument();
        expect(h.rpc).not.toHaveBeenCalled();
        expect(h.getOperation).not.toHaveBeenCalled();
        expect(member['operation-detail'].preload).not.toHaveBeenCalled();
        expect(h.addToast).toHaveBeenCalledWith('That page could not be opened', expect.anything(), '', expect.anything());
    });

    it('a case or a judgment is held for by the rule it opens by, though the viewer may not open Government itself', async () => {
        h.governments = true;
        for (const [url, held] of [['/?view=government&page=cases&case=44444444-4444-4444-8444-444444444444', 'government'], ['/?view=government', 'none']]) {
            setUrl(url);
            render(<App />);
            expect(text('held'), url).toBe(held);
            cleanup();
        }
    });

    it('an emergency message holds it for a holder until the message has settled; anyone else is shown it over Home', async () => {
        const d = deferred<string>();
        h.openEam.mockReturnValue(d.promise);
        setUrl('/?eam=7c9e6679-7425-40de-944b-e07fc1f90ae7');
        render(<App />);
        expect(screen.getByTestId('home')).toBeInTheDocument();
        cleanup();

        h.homeMounts = 0;
        h.perms.add('admin:broadcast:eam');
        render(<App />);
        await tick();
        expect(h.homeMounts).toBe(0);
        await act(async () => { d.resolve('takeover'); });
        await tick();
        expect([text('view'), h.homeMounts]).toEqual(['dashboard', 1]);
    });

    it('a read that does not answer holds it no longer than the limit, and still lands when it does', async () => {
        vi.useFakeTimers();
        const d = deferred<unknown>();
        h.rpc.mockReturnValue(d.promise);
        setUrl(`/?view=operation-detail&operation=${OP1}`);
        render(<App />);
        await act(async () => { await vi.advanceTimersByTimeAsync(ADDRESS_HOLD_MS - 1); });
        expect(h.homeMounts).toBe(0);
        await act(async () => { await vi.advanceTimersByTimeAsync(1); });
        expect(screen.getByTestId('home')).toBeInTheDocument();
        await act(async () => { d.resolve(answer({ id: OP1 })); await vi.advanceTimersByTimeAsync(0); });
        expect(text('op')).toBe(OP1);
    });

    it('a member who presses something else meanwhile wins: their page, and the answer is dropped', async () => {
        const d = deferred<unknown>();
        h.rpc.mockReturnValue(d.promise);
        setUrl(`/?view=operation-detail&operation=${OP1}`);
        render(<App />);
        await tick();
        await press('roster');
        expect([text('view'), text('held')]).toEqual(['roster', 'none']);
        await act(async () => { d.resolve(answer({ id: OP1 })); });
        await tick();
        expect([text('view'), text('op')]).toEqual(['roster', 'none']);
        expect(peekHandedRead(OP1)).toBeNull();
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('and so does one who presses Home, for a request and for an emergency message too', async () => {
        const d = deferred<unknown>();
        h.readEntityNow.mockReturnValue(d.promise);
        setUrl(`/?view=request-detail&request=${SR}`);
        render(<App />);
        await tick();
        await press('go-home');
        expect(screen.getByTestId('home')).toBeInTheDocument();
        await act(async () => { d.resolve({ id: SR }); });
        await tick();
        expect([text('view'), text('req')]).toEqual(['dashboard', 'none']);
        expect(takeHandedRequest(SR)).toBeNull();
        cleanup();

        h.perms.add('admin:broadcast:eam');
        h.openEam.mockReturnValue(new Promise(() => undefined));
        setUrl('/?eam=7c9e6679-7425-40de-944b-e07fc1f90ae7');
        render(<App />);
        await tick();
        const { stillWanted } = h.openEam.mock.calls[0][2] as { stillWanted: () => boolean };
        expect(stillWanted()).toBe(true);
        await press('go-home');
        expect(stillWanted()).toBe(false);
    });

    // Jump to's presses are the shell's too. Home pressed there while on Home changes no view, so only the decline it is
    // handed gives the address up.
    it("Jump to's Home pressed while on Home: the address is given up and no record opens", async () => {
        const d = deferred<unknown>();
        h.readEntityNow.mockReturnValue(d.promise);
        setUrl(`/?view=request-detail&request=${SR}`);
        render(<App />);
        await tick();
        expect(text('view')).toBe('dashboard');
        await act(async () => { window.dispatchEvent(new CustomEvent(JUMP_TO_EVENT)); });
        fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Dashboard' } });
        expect(screen.getAllByRole('option')[0]).toHaveTextContent('Dashboard');
        await act(async () => { fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' }); });
        expect(screen.getByTestId('home')).toBeInTheDocument();
        await act(async () => { d.resolve({ id: SR }); });
        await tick();
        expect([text('view'), text('req')]).toEqual(['dashboard', 'none']);
        expect(takeHandedRequest(SR)).toBeNull();
    });

    // Any navigation while the address is out declines it, not only a view other than the one at the boot.
    it('Operations then Home inside the wait: the answer lands and the member stays on Home', async () => {
        const d = deferred<unknown>();
        h.readEntityNow.mockReturnValue(d.promise);
        setUrl(`/?view=request-detail&request=${SR}`);
        render(<App />);
        await tick();
        await press('roster');
        await press('home-direct');
        expect(text('view')).toBe('dashboard');
        await act(async () => { d.resolve({ id: SR }); });
        await tick();
        expect([text('view'), text('req')]).toEqual(['dashboard', 'none']);
        expect(takeHandedRequest(SR)).toBeNull();
    });

    it('Home pressed after the hold\'s limit drew Home: the answer lands and the member stays on Home', async () => {
        vi.useFakeTimers();
        const d = deferred<unknown>();
        h.readEntityNow.mockReturnValue(d.promise);
        setUrl(`/?view=request-detail&request=${SR}`);
        render(<App />);
        await act(async () => { await vi.advanceTimersByTimeAsync(ADDRESS_HOLD_MS); });
        expect(screen.getByTestId('home')).toBeInTheDocument();
        await press('go-home');
        await act(async () => { d.resolve({ id: SR }); await vi.advanceTimersByTimeAsync(0); });
        expect([text('view'), text('req')]).toEqual(['dashboard', 'none']);
    });

    it('no press after the limit: the late answer still opens the record', async () => {
        vi.useFakeTimers();
        const d = deferred<unknown>();
        h.readEntityNow.mockReturnValue(d.promise);
        setUrl(`/?view=request-detail&request=${SR}`);
        render(<App />);
        await act(async () => { await vi.advanceTimersByTimeAsync(ADDRESS_HOLD_MS); });
        await act(async () => { d.resolve({ id: SR }); await vi.advanceTimersByTimeAsync(0); });
        expect([text('view'), text('req')]).toEqual(['request-detail', SR]);
    });

    it('once released it never holds again: Home opened later is Home at once', async () => {
        h.rpc.mockResolvedValue(answer({ id: OP1 }));
        setUrl(`/?view=operation-detail&operation=${OP1}`);
        render(<App />);
        await tick();
        expect(text('view')).toBe('operation-detail');
        await press('go-home');
        expect(screen.getByTestId('home')).toBeInTheDocument();
    });
});

describe('an operation the address names', () => {
    const url = `/?view=operation-detail&operation=${OP1}`;

    it('is read once, by its record\'s own read, with the code started beside it; the record takes the answer', async () => {
        h.rpc.mockResolvedValue(answer({ id: OP1, name: 'OP LANTERN' }));
        setUrl(url);
        render(<StrictMode><App /></StrictMode>);
        await tick();
        expect(h.rpc.mock.calls).toEqual([['operation:get_details', { operationId: OP1 }]]);
        expect(h.getOperation).not.toHaveBeenCalled();
        expect(member['operation-detail'].preload).toHaveBeenCalled();
        expect(text('op')).toBe(OP1);
        expect(takeHandedRead(OP1)).toEqual({ read: { detail: { id: OP1, name: 'OP LANTERN' }, refused: null }, changed: false });
        expect(takeHandedRead(OP1)).toBeNull();
    });

    it('that changed between the read and the record is handed over as changed', async () => {
        const d = deferred<unknown>();
        h.rpc.mockReturnValue(d.promise);
        setUrl(url);
        render(<App />);
        await tick();
        announceDetailChanged(OP2);
        await act(async () => { d.resolve(answer({ id: OP1 })); });
        await tick();
        expect(takeHandedRead(OP1)?.changed).toBe(false);
        cleanup();

        const again = deferred<unknown>();
        h.rpc.mockReturnValue(again.promise);
        setUrl(url);
        render(<App />);
        await tick();
        announceDetailChanged(OP1);
        await act(async () => { again.resolve(answer({ id: OP1 })); });
        await tick();
        expect(takeHandedRead(OP1)?.changed).toBe(true);
    });

    it('that is a PIN stub opens as the stub, read once, and no record is handed over', async () => {
        h.rpc.mockResolvedValue(answer({ id: OP1, withheld: 'code' }));
        setUrl(url);
        render(<App />);
        await tick();
        expect([text('view'), text('op')]).toEqual(['operation-detail', OP1]);
        expect(h.getOperation).not.toHaveBeenCalled();
        expect(peekHandedRead(OP1)).toBeNull();
    });

    it('on its Settle address reads the row alone, as its page does', async () => {
        h.getOperation.mockResolvedValue({ id: OP1 });
        setUrl(`/?view=operation-settle&operation=${OP1}`);
        render(<App />);
        expect(text('held')).toBe('operation-settle');
        await tick();
        expect(text('view')).toBe('operation-settle');
        expect(h.rpc).not.toHaveBeenCalled();
        expect(h.getOperation).toHaveBeenCalledTimes(1);
        expect(member['operation-settle'].preload).toHaveBeenCalled();
    });

    it('is read once on Back, and the answer of a Back the member has left is dropped', async () => {
        h.rpc.mockResolvedValue(answer({ id: OP1 }));
        setUrl(url);
        render(<App />);
        await tick();
        takeHandedRead(OP1);
        await press('roster');
        h.rpc.mockClear();
        await back();
        expect(h.rpc.mock.calls).toEqual([['operation:get_details', { operationId: OP1 }]]);
        expect(h.getOperation).not.toHaveBeenCalled();
        expect(text('op')).toBe(OP1);
        expect(takeHandedRead(OP1)?.read.detail).toEqual({ id: OP1 });

        await press('roster');
        const d = deferred<unknown>();
        h.rpc.mockReturnValue(d.promise);
        await back();
        await press('go-home');
        await act(async () => { d.resolve(answer({ id: OP1 })); });
        await tick();
        expect(text('view')).toBe('dashboard');
        expect(peekHandedRead(OP1)).toBeNull();
    });
});

// What the server refuses is asked about ONCE, as it was before the record's own read was the one an address makes: the by-id row is a
// second request only where it could say something else. Each row: what the first read answers, who asks, and what is sent and drawn.
describe('an operation the read does not give', () => {
    const url = `/?view=operation-detail&operation=${OP1}`;
    const MISSING = 'It may no longer exist, or it is outside what you can see.';
    const NO_ANSWER = 'The server did not answer. Try the link again.';
    const refusal = (status: number, message: string, code?: string) => Object.assign(new Error(message), { status, ...(code ? { code, body: { message, code } } : {}) });
    const GONE = () => refusal(404, 'Operation not found or access denied.', 'OP_NOT_FOUND');
    const landedOnTheCentre = (words: string) => {
        expect([text('view'), text('held'), here()]).toEqual(['operations', 'none', '/?view=operations']);
        expect(h.addToast.mock.calls).toEqual([['That operation could not be opened', expect.anything(), '', expect.objectContaining({ description: words })]]);
        expect(h.homeMounts).toBe(0);
        expect(peekHandedRead(OP1)).toBeNull();
    };

    it.each([
        ['hidden from them (null)', () => h.rpc.mockResolvedValue(answer(null)), MISSING],
        ['gone, or another org\'s', () => h.rpc.mockRejectedValue(GONE()), MISSING],
        ['gone, as a server of the last build says it', () => h.rpc.mockRejectedValue(refusal(500, 'Operation not found or access denied. (ref: abc)')), MISSING],
        ['refused (403)', () => h.rpc.mockRejectedValue(refusal(403, 'Insufficient permissions')), NO_ANSWER],
        ['signed out (401)', () => h.rpc.mockRejectedValue(refusal(401, 'Unauthorized')), NO_ANSWER],
        ['over the limit (429)', () => h.rpc.mockRejectedValue(refusal(429, 'Too many requests')), NO_ANSWER],
        ['closed', () => h.rpc.mockRejectedValue(refusal(503, 'Closed', 'PLATFORM_CLOSED')), NO_ANSWER],
    ])('%s: one request, the centre and the notice', async (_what, arrange, words) => {
        arrange();
        const heard = vi.spyOn(window, 'addEventListener');
        const stopped = vi.spyOn(window, 'removeEventListener');
        setUrl(url);
        render(<App />);
        await tick();
        expect(h.rpc).toHaveBeenCalledTimes(1);
        expect(h.getOperation).not.toHaveBeenCalled();
        landedOnTheCentre(words);
        // It no longer listens for the operation's refresh either.
        const of = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.filter(([e]) => e === OPERATION_DETAIL_REFRESH_EVENT).length;
        expect([of(heard), of(stopped)]).toEqual([1, 1]);
        heard.mockRestore();
        stopped.mockRestore();
    });

    it('hidden from an operations:manage holder is the answer too', async () => {
        h.perms.add('operations:manage');
        h.rpc.mockResolvedValue(answer(null));
        setUrl(url);
        render(<App />);
        await tick();
        expect(h.getOperation).not.toHaveBeenCalled();
        landedOnTheCentre(MISSING);
    });

    it('gone, for an operations:manage holder: the row is asked, for it may be an invitation; there is none', async () => {
        h.perms.add('operations:manage');
        h.rpc.mockRejectedValue(GONE());
        h.getOperation.mockResolvedValue(null);
        setUrl(url);
        render(<App />);
        await tick();
        expect([h.rpc.mock.calls.length, h.getOperation.mock.calls]).toEqual([1, [[OP1]]]);
        landedOnTheCentre(MISSING);
    });

    it.each([
        ['an invitation', 'operations:manage', GONE, 'gone'],
        ['saving paused', 'operations:view', () => refusal(403, 'Saving is paused for maintenance.', 'PLATFORM_PAUSED'), 'failed'],
        ['the plan locked', 'operations:view', () => refusal(403, 'Locked.', 'ORG_LOCKED'), 'failed'],
        ['a read the server failed', 'operations:view', () => refusal(500, 'Internal error'), 'failed'],
    ])('%s: opens on its row, and its record is handed the refusal instead of asking for it again', async (_what, perm, refused, says) => {
        h.perms.add(perm);
        h.rpc.mockRejectedValue(refused());
        h.getOperation.mockResolvedValue({ id: OP1, name: 'OP LANTERN' });
        setUrl(url);
        render(<App />);
        await tick();
        expect([h.rpc.mock.calls.length, h.getOperation.mock.calls]).toEqual([1, [[OP1]]]);
        expect([text('view'), text('op')]).toEqual(['operation-detail', OP1]);
        expect(h.addToast).not.toHaveBeenCalled();
        announceDetailChanged(OP1);
        expect(takeHandedRead(OP1)).toEqual({ read: { detail: null, refused: says }, changed: true });
    });

    it('saving paused, and no row: the centre and the notice; a PIN stub: its stub, nothing handed', async () => {
        h.rpc.mockRejectedValue(refusal(403, 'Saving is paused.', 'PLATFORM_PAUSED'));
        h.getOperation.mockResolvedValue(null);
        setUrl(url);
        render(<App />);
        await tick();
        landedOnTheCentre(MISSING);
        cleanup();

        h.addToast.mockReset();
        h.getOperation.mockResolvedValue({ id: OP1, withheld: 'code' });
        setUrl(url);
        render(<App />);
        await tick();
        expect([text('view'), text('op')]).toEqual(['operation-detail', OP1]);
        expect(peekHandedRead(OP1)).toBeNull();
    });

    it.each([
        ['not answered (the network)', () => h.rpc.mockRejectedValue(new Error('network'))],
        ['timed out (408)', () => h.rpc.mockRejectedValue(refusal(408, 'Timeout'))],
        ['answered another row', () => h.rpc.mockResolvedValue(answer({ id: OP2 }))],
        ['answered nothing it could read', () => h.rpc.mockResolvedValue(undefined)],
    ])('%s: the row is asked and opens, and its record reads for itself', async (_what, arrange) => {
        arrange();
        h.getOperation.mockResolvedValue({ id: OP1 });
        setUrl(url);
        render(<App />);
        await tick();
        expect([text('view'), text('op')]).toEqual(['operation-detail', OP1]);
        expect([peekHandedRead(OP1), peekHandedRead(OP2)]).toEqual([null, null]);
    });

    it('that could not be read at all says the server did not answer', async () => {
        h.rpc.mockRejectedValue(new Error('network'));
        h.getOperation.mockRejectedValue(new Error('network'));
        setUrl(url);
        render(<App />);
        await tick();
        landedOnTheCentre(NO_ANSWER);
    });

    it.each([
        ['pressed something else', () => press('roster')],
        ['pressed Home', () => press('go-home')],
        ['gone (a wall, a sign-out)', async () => { cleanup(); }],
    ])('asks nothing more, and keeps nothing, for a member who has %s meanwhile', async (_what, leave) => {
        h.perms.add('operations:manage');
        const d = deferred<unknown>();
        h.rpc.mockReturnValue(d.promise);
        setUrl(url);
        render(<App />);
        await tick();
        await leave();
        await act(async () => { d.reject(GONE()); });
        await tick();
        expect(h.getOperation).not.toHaveBeenCalled();
        expect(h.addToast).not.toHaveBeenCalled();
        cleanup();

        const read = deferred<unknown>();
        h.rpc.mockReturnValue(read.promise);
        setUrl(url);
        render(<App />);
        await tick();
        await leave();
        await act(async () => { read.resolve(answer({ id: OP1, joinCode: 'SECRET' })); });
        await tick();
        expect(peekHandedRead(OP1)).toBeNull();
        cleanup();

        // The row was out when they left: its refusal is not kept either.
        h.rpc.mockRejectedValue(GONE());
        const row = deferred<unknown>();
        h.getOperation.mockReturnValue(row.promise);
        setUrl(url);
        render(<App />);
        await tick();
        expect(h.getOperation).toHaveBeenCalledTimes(1);
        await leave();
        await act(async () => { row.resolve({ id: OP1 }); });
        await tick();
        expect(peekHandedRead(OP1)).toBeNull();
    });

    it('is asked about once on Back too, and an answer the member has left asks nothing more', async () => {
        h.rpc.mockResolvedValue(answer({ id: OP1 }));
        setUrl(url);
        render(<App />);
        await tick();
        takeHandedRead(OP1);
        await press('roster');
        h.rpc.mockReset();
        h.rpc.mockRejectedValue(GONE());
        await back();
        expect(h.rpc).toHaveBeenCalledTimes(1);
        expect(h.getOperation).not.toHaveBeenCalled();
        expect(text('view')).toBe('operations');
        cleanup();

        h.perms.add('operations:manage');
        h.rpc.mockReset();
        h.rpc.mockResolvedValue(answer({ id: OP1 }));
        setUrl(url);
        render(<App />);
        await tick();
        takeHandedRead(OP1);
        await press('roster');
        h.rpc.mockReset();
        h.rpc.mockRejectedValueOnce(GONE());
        h.getOperation.mockResolvedValue({ id: OP1 });
        await back();
        expect(h.getOperation.mock.calls).toEqual([[OP1]]);
        expect(takeHandedRead(OP1)?.read).toEqual({ detail: null, refused: 'gone' });
        await press('roster');
        h.getOperation.mockClear();
        const d = deferred<unknown>();
        h.rpc.mockReturnValue(d.promise);
        await back();
        await press('go-home');
        await act(async () => { d.reject(GONE()); });
        await tick();
        expect(h.getOperation).not.toHaveBeenCalled();
    });
});

describe('a request the address names', () => {
    const url = `/?view=request-detail&request=${SR}`;

    it('is read once through the by-id door, and its record is handed the row', async () => {
        h.readEntityNow.mockResolvedValue({ id: SR, clientHistory: null });
        setUrl(url);
        render(<StrictMode><App /></StrictMode>);
        await tick();
        expect(h.readEntityNow.mock.calls).toEqual([['requests', SR]]);
        expect(member['request-detail'].preload).toHaveBeenCalled();
        expect([text('view'), text('req'), h.homeMounts]).toEqual(['request-detail', SR, 0]);
        expect(takeHandedRequest(SR)).toEqual({ id: SR, clientHistory: null });
    });

    it("a Client's opens the Client app's own screen: its code, never the member's", async () => {
        h.client = true;
        // As the shell does it (ScreenCodeHost), in an effect of the same commit.
        const Says = () => { useEffect(() => { setClientApp(true); }, []); return null; };
        h.readEntityNow.mockResolvedValue({ id: SR });
        setUrl(url);
        render(<NavigationProvider><Shell /><Says /></NavigationProvider>);
        await tick();
        expect(text('view')).toBe('request-detail');
        expect(client['request-detail'].preload).toHaveBeenCalled();
        expect(member['request-detail'].preload).not.toHaveBeenCalled();
    });

    it('that is refused or fails lands on the list with the words it had, and Back reads it once', async () => {
        h.readEntityNow.mockResolvedValue(null);
        setUrl(url);
        render(<App />);
        await tick();
        expect(text('view')).toBe('requests');
        expect(h.addToast).toHaveBeenCalledWith('That request could not be opened', expect.anything(), '', expect.objectContaining({ description: 'It may no longer exist, or it is outside what you can see.' }));
        cleanup();

        h.addToast.mockReset();
        h.readEntityNow.mockRejectedValue(new Error('network'));
        setUrl(url);
        render(<App />);
        await tick();
        expect(text('view')).toBe('requests');
        expect(h.addToast).toHaveBeenCalledWith('That request could not be opened', expect.anything(), '', expect.objectContaining({ description: 'The server did not answer. Try the link again.' }));
        cleanup();

        h.readEntityNow.mockResolvedValue({ id: SR });
        setUrl(url);
        render(<App />);
        await tick();
        await press('roster');
        h.readEntityNow.mockClear();
        takeHandedRequest(SR);
        await back();
        expect(h.readEntityNow.mock.calls).toEqual([['requests', SR]]);
        expect(text('req')).toBe(SR);
        expect(takeHandedRequest(SR)).toEqual({ id: SR });
    });
});
