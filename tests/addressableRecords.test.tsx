import React, { Profiler, StrictMode, useState } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';

// WHY THIS INVARIANT MATTERS
// --------------------------
// `/?view=<view>&request=<id>` is read ONCE after auth and written back on every navigation
// (lib/addressable.ts, components/layout/AddressableRecords.tsx). Three things can go wrong
// that a component mounted with a fixed URL never shows.
//
//   - the address is rewritten while the by-id fetch is still in flight, so a refresh during
//     a slow answer lands on the dashboard and the link is gone;
//   - a login round trip (Discord strips the query) loses the deep link unless the stash is
//     taken back exactly once, after auth — and never before;
//   - the id in the address bar reaches the fetcher unvalidated, or the fetcher's null (the
//     server's one answer for "not yours", "not here" and "gone") is treated as an error.
//
// So the harness drives the URL, the auth boundary and the fetch's timing itself.

const { addToast, getServiceRequest, gate } = vi.hoisted(() => ({
    addToast: vi.fn(),
    getServiceRequest: vi.fn(),
    // The viewer as the gate hooks describe them; tests override per case.
    gate: { perms: new Set<string>(), role: 'Member', features: {} as Record<string, unknown>, governmentsEnabled: false, refuseWhole: false },
}));
vi.mock('../contexts/NotificationContext', () => ({
    useNotification: () => ({ addToast }),
}));
vi.mock('../services/apiService', () => ({
    default: { getServiceRequest: (...args: unknown[]) => getServiceRequest(...args) },
}));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { role: gate.role }, hasPermission: (p: string) => gate.perms.has(p) }),
}));
vi.mock('../contexts/DataContext', () => ({
    // The by-id door a request's address reads through (DataContext readEntityNow), answering as its gated fetcher does.
    useData: () => {
        // Under the field store the address bar reads by field; the whole value is refused there.
        if (gate.refuseWhole) throw new Error('AddressableRecords read the whole data value (useData); it reads by field');
        return { orgMeta: { features: gate.features }, readEntityNow: (_subset: string, id: string) => getServiceRequest(id) as unknown };
    },
}));
vi.mock('../contexts/GovernmentContext', () => ({
    useGovernment: () => ({ governmentsFeatureConfig: { enabled: gate.governmentsEnabled } }),
}));
// The `eam` kind's resolver, at its boundary: what it decides (takeover, Broadcasts, the card, the
// words) is pinned in tests/eamContext.test.tsx; here it answers what each case needs, and a
// holder's answer navigates the way the real one does (viewEam, after beforeNavigate).
const { openEam } = vi.hoisted(() => ({ openEam: vi.fn() }));
vi.mock('../contexts/EamContext', async () => {
    const { useNavigation: useNav } = await import('../contexts/NavigationContext');
    return {
        useOpenEam: () => {
            const { viewEam } = useNav();
            return async (id: string, g: unknown, opts?: { stillWanted?: () => boolean; beforeNavigate?: () => void }) => {
                const outcome: unknown = await openEam(id, g, opts);
                if (outcome === 'broadcasts' && (!opts?.stillWanted || opts.stillWanted())) {
                    opts?.beforeNavigate?.();
                    viewEam(id);
                }
                return outcome;
            };
        },
    };
});

import { NavigationProvider, useNavigation } from '../contexts/NavigationContext';
import AddressableRecords from '../components/layout/AddressableRecords';
import {
    parseAddress,
    memberAddressTarget,
    formatAddress,
    stashPendingAddress,
    takePendingAddress,
    takePendingStash,
    takeHeldChangelogAnchor,
    peekBootAddress,
    PENDING_ADDRESS_KEY,
} from '../lib/addressable';
import { canOpenView, GATED_VIEWS } from '../lib/viewGates';
import { eamAddress } from '../lib/eam';
import { createDataFieldStore, DataFieldContext } from '../contexts/dataFieldContext';
import type { DataContextType } from '../types';

// Real service-request ids: `SR-` + six base-36 characters (generateRequestId, lib/db/requests.ts),
// stored upper-case. 1c shipped pinned to a uuid that no real request could carry.
const U1 = 'SR-A1B2C3';
const U2 = 'SR-ZZ9Y8X';
const A_UUID = '0f1e2d3c-4b5a-4c6d-8e7f-9a0b1c2d3e4f';
// An emergency message's id: a uuid, compared lower-case.
const E1 = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

const here = () => window.location.pathname + window.location.search;
const setUrl = (to: string) => window.history.replaceState({}, '', to);

function Probe() {
    const nav = useNavigation();
    return (
        <div>
            <span data-testid="view">{nav.activeView}</span>
            <span data-testid="req">{nav.selectedRequest?.id ?? 'none'}</span>
            <button type="button" onClick={() => nav.viewRequestDetails({ id: U2 } as never)}>open-request</button>
            <button type="button" onClick={() => nav.setActiveView('requests')}>go-requests</button>
            <button type="button" onClick={() => nav.setActiveView('operations')}>go-operations</button>
            <button type="button" onClick={() => nav.setActiveView('admin')}>go-admin</button>
            <button type="button" onClick={() => nav.viewEam(E1)}>view-eam</button>
            <span data-testid="eam">{nav.viewingEamId ?? 'none'}</span>
        </div>
    );
}

/** The authed tree exactly as DashboardApp mounts it: the address bar lives inside it. */
function Authed() {
    return (
        <NavigationProvider>
            <AddressableRecords />
            <Probe />
        </NavigationProvider>
    );
}

/**
 * The auth boundary as a switch: unauthed renders the providers WITHOUT the address bar
 * (DashboardApp returns the login view above it), and flipping to authed mounts it.
 */
function AuthFlip() {
    const [authed, setAuthed] = useState(false);
    return (
        <NavigationProvider>
            {authed ? <AddressableRecords /> : null}
            <Probe />
            <button type="button" onClick={() => setAuthed(true)}>auth</button>
        </NavigationProvider>
    );
}

const view = () => screen.getByTestId('view').textContent;
const req = () => screen.getByTestId('req').textContent;

function deferred<T>() {
    let resolve!: (v: T) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}

beforeEach(() => {
    addToast.mockReset();
    getServiceRequest.mockReset();
    openEam.mockReset();
    sessionStorage.clear();
    setUrl('/');
    gate.perms = new Set();
    gate.role = 'Member';
    gate.features = {};
    gate.governmentsEnabled = false;
    gate.refuseWhole = false;
});

describe('lib/addressable — the scheme', () => {
    it('parses a view and rejects anything that is not a view key', () => {
        expect(parseAddress('?view=operations')).toEqual({ view: 'operations' });
        expect(parseAddress('view=request-detail')).toEqual({ view: 'request-detail' });
        expect(parseAddress('?view=<script>')).toEqual({});
        expect(parseAddress('?view=Admin')).toEqual({});
        expect(parseAddress('?view=' + 'a'.repeat(60))).toEqual({});
        expect(parseAddress('')).toEqual({});
    });

    it('accepts only an SR- request id, normalises its case UP, and lets the entity pick the view', () => {
        expect(parseAddress(`?request=${U1.toLowerCase()}`)).toEqual({ view: 'request-detail', entity: { kind: 'request', id: U1 } });
        expect(parseAddress(`?view=dashboard&request=${U1}`).view).toBe('request-detail');
        // The id the fetcher compares with .eq() is upper-case in the table — never lower-cased.
        expect(parseAddress(`?request=${U1}`).entity?.id).toBe('SR-A1B2C3');
        expect(parseAddress(`?request=${A_UUID}`)).toEqual({});
        expect(parseAddress('?request=4172')).toEqual({});
        expect(parseAddress('?request=SR-12345')).toEqual({});
        expect(parseAddress('?request=SR-1234567')).toEqual({});
        expect(parseAddress('?request=../../etc')).toEqual({});
        expect(parseAddress(`?request=${U1}%00`)).toEqual({});
        expect(parseAddress('?request=')).toEqual({});
    });

    it('A member id is a positive integer, at most ten digits, no sign or leading zero; its view is member-record', () => {
        expect(parseAddress('?view=member-record&member=12')).toEqual({ view: 'member-record', entity: { kind: 'member', id: '12' } });
        expect(parseAddress('?view=dashboard&member=9999999999').view).toBe('member-record');
        for (const bad of ['0', '012', '-3', '+3', '1e3', '12345678901', '1.5', 'abc', '', '12%00']) {
            expect(parseAddress(`?member=${bad}`), bad).toEqual({});
        }
        expect(formatAddress('/', { view: 'member-record', entity: { kind: 'member', id: '12' } })).toBe('/?view=member-record&member=12');
    });

    it("Your own id lands on your own surface; anyone else's is a member record; a shape the scheme refuses is nothing", () => {
        expect(memberAddressTarget('5', 5)).toEqual({ kind: 'self' });
        expect(memberAddressTarget('12', 5)).toEqual({ kind: 'member', id: 12 });
        expect(memberAddressTarget('12', null)).toEqual({ kind: 'member', id: 12 });
        expect(memberAddressTarget('012', 12)).toBeNull();
        expect(memberAddressTarget('0', 0)).toBeNull();
    });

    it('formats only its own params and never carries a foreign one', () => {
        expect(formatAddress('/', { view: 'request-detail', entity: { kind: 'request', id: U1 } })).toBe(`/?view=request-detail&request=${U1}`);
        expect(formatAddress('/', { view: 'requests' })).toBe('/?view=requests');
        expect(formatAddress('/login', {})).toBe('/login');
        expect(formatAddress('/', { view: 'not a view' })).toBe('/');
        // `//host` is scheme-relative: a parser resolves it to another origin and
        // replaceState throws on it. It is written as `/`, never verbatim.
        expect(formatAddress('//evil.example/x', { view: 'dashboard' })).toBe('/?view=dashboard');
        expect(formatAddress('//', { view: 'requests' })).toBe('/?view=requests');
    });

    it('stashes a deep link for the login round trip, and takes it back exactly once', () => {
        stashPendingAddress('?code=abc');
        expect(sessionStorage.getItem(PENDING_ADDRESS_KEY)).toBeNull();

        stashPendingAddress(`?request=${U1}&code=abc`);
        expect(sessionStorage.getItem(PENDING_ADDRESS_KEY)).toBe(`?view=request-detail&request=${U1}`);
        expect(takePendingAddress()).toEqual({ view: 'request-detail', entity: { kind: 'request', id: U1 } });
        expect(sessionStorage.getItem(PENDING_ADDRESS_KEY)).toBeNull();
        expect(takePendingAddress()).toEqual({});

        sessionStorage.setItem(PENDING_ADDRESS_KEY, 'https://evil.example/?view=dashboard');
        expect(takePendingAddress()).toEqual({}); // a URL is not a query string; nothing is followed
        sessionStorage.setItem(PENDING_ADDRESS_KEY, '{not json');
        expect(takePendingAddress()).toEqual({});
        expect(sessionStorage.getItem(PENDING_ADDRESS_KEY)).toBeNull();
    });

    it('keeps a changelog version\'s anchor beside the query, and no other anchor, checked going in and coming out', () => {
        stashPendingAddress('?view=changelog&utm=x', '#v15.5.0');
        expect(sessionStorage.getItem(PENDING_ADDRESS_KEY)).toBe('?view=changelog#v15.5.0');
        setUrl('/');
        expect(peekBootAddress()).toEqual({ view: 'changelog' });
        expect(takePendingStash()).toEqual({ address: { view: 'changelog' }, anchor: '#v15.5.0' });
        expect(sessionStorage.getItem(PENDING_ADDRESS_KEY)).toBeNull();
        expect(takePendingStash()).toEqual({ address: {}, anchor: '' });

        // Any other anchor, or a version's anchor on another page, is not kept.
        for (const hash of ['#elsewhere', '#unreleased', '#v15.5', '#v1.2.3x', '#v1.2.3#v1.2.4', '#%76%31%2E%32%2E%33', '#']) {
            stashPendingAddress('?view=changelog', hash);
            expect(sessionStorage.getItem(PENDING_ADDRESS_KEY), hash).toBe('?view=changelog');
        }
        stashPendingAddress(`?request=${U1}`, '#v15.5.0');
        expect(sessionStorage.getItem(PENDING_ADDRESS_KEY)).toBe(`?view=request-detail&request=${U1}`);
        // A stash written by hand is read as strictly: the query parsed again, the anchor checked again.
        sessionStorage.setItem(PENDING_ADDRESS_KEY, '?view=requests#v15.5.0');
        expect(takePendingStash()).toEqual({ address: { view: 'requests' }, anchor: '' });
        sessionStorage.setItem(PENDING_ADDRESS_KEY, '?view=changelog#javascript:alert(1)');
        expect(takePendingStash()).toEqual({ address: { view: 'changelog' }, anchor: '' });
    });
});

describe('AddressableRecords — read once after auth', () => {
    it('opens a deep-linked request through the gated fetch and keeps the address untouched while the fetch is in flight', async () => {
        const d = deferred<{ id: string }>();
        getServiceRequest.mockReturnValue(d.promise);
        // The short form a link carries — the canonical form is what the sync writes back.
        setUrl(`/?request=${U1}`);

        render(<Authed />);
        await act(async () => {});

        expect(getServiceRequest).toHaveBeenCalledTimes(1);
        expect(getServiceRequest).toHaveBeenCalledWith(U1);
        // Pending: nothing has been decided, so the address bar still says what the link said.
        expect(here()).toBe(`/?request=${U1}`);
        expect(view()).toBe('dashboard');

        await act(async () => { d.resolve({ id: U1 }); });
        await waitFor(() => expect(view()).toBe('request-detail'));
        expect(req()).toBe(U1);
        await waitFor(() => expect(here()).toBe(`/?view=request-detail&request=${U1}`));
        expect(addToast).not.toHaveBeenCalled();
    });

    it('lands on the list with an honest notice when the server answers null (out of scope, not yours, or gone)', async () => {
        getServiceRequest.mockResolvedValue(null);
        setUrl(`/?request=${U1}`);

        render(<Authed />);

        await waitFor(() => expect(view()).toBe('requests'));
        expect(req()).toBe('none');
        await waitFor(() => expect(here()).toBe('/?view=requests'));
        expect(addToast).toHaveBeenCalledTimes(1);
        expect(addToast.mock.calls[0][0]).toMatch(/could not be opened/i);
        expect(addToast.mock.calls[0][3]).toMatchObject({ variant: 'warning' });
    });

    it('lands on the list when the fetch itself fails, and never leaves the app on the dashboard silently', async () => {
        getServiceRequest.mockRejectedValue(new Error('network'));
        setUrl(`/?request=${U1}`);

        render(<Authed />);

        await waitFor(() => expect(view()).toBe('requests'));
        expect(addToast).toHaveBeenCalledTimes(1);
        await waitFor(() => expect(here()).toBe('/?view=requests'));
    });

    it('never fetches for an id that is not an SR- id, and ignores a view key that is not one', async () => {
        setUrl('/?view=Admin&request=4172');
        render(<Authed />);
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        expect(getServiceRequest).not.toHaveBeenCalled();
        expect(view()).toBe('dashboard');
    });

    it('switches to a bare ?view= without any fetch', async () => {
        gate.perms = new Set(['operations:view']);
        setUrl('/?view=operations');
        render(<Authed />);
        await waitFor(() => expect(view()).toBe('operations'));
        expect(getServiceRequest).not.toHaveBeenCalled();
        await waitFor(() => expect(here()).toBe('/?view=operations'));
    });

    it('reads the address once: a later change to the URL is not a navigation', async () => {
        getServiceRequest.mockResolvedValue({ id: U1 });
        setUrl(`/?request=${U1}`);
        const { rerender } = render(<Authed />);
        await waitFor(() => expect(view()).toBe('request-detail'));

        setUrl(`/?request=${U2}`);
        rerender(<Authed />);
        await act(async () => {});

        expect(getServiceRequest).toHaveBeenCalledTimes(1);
        expect(req()).toBe(U1);
    });
});

describe('AddressableRecords — write on navigation', () => {
    it('mirrors the open request and the view into the address, dropping the entity when the view moves on', async () => {
        setUrl('/');
        render(<Authed />);
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));

        await act(async () => { screen.getByText('open-request').click(); });
        expect(view()).toBe('request-detail');
        expect(here()).toBe(`/?view=request-detail&request=${U2}`);

        await act(async () => { screen.getByText('go-requests').click(); });
        expect(here()).toBe('/?view=requests');
    });

    it('preserves the path it is on: the boot paint replaces the entry it arrived on, a navigation mints one', async () => {
        setUrl('/login');
        const length = window.history.length;
        render(<Authed />);
        await waitFor(() => expect(here()).toBe('/login?view=dashboard'));
        expect(window.history.length).toBe(length);
        await act(async () => { screen.getByText('go-requests').click(); });
        expect(here()).toBe('/login?view=requests');
        expect(window.history.length).toBe(length + 1);
    });
});

describe('AddressableRecords — the login round trip', () => {
    it('does nothing before auth, then takes the stashed deep link exactly once when the authed tree mounts', async () => {
        getServiceRequest.mockResolvedValue({ id: U1 });

        // 1. The visitor arrives on a deep link, unauthenticated: nothing is read, nothing is written.
        setUrl(`/?view=request-detail&request=${U1}`);
        render(<AuthFlip />);
        await act(async () => {});
        expect(getServiceRequest).not.toHaveBeenCalled();
        expect(here()).toBe(`/?view=request-detail&request=${U1}`);

        // 2. login() stashes the address; Discord's callback comes back with our query gone.
        stashPendingAddress(window.location.search);
        setUrl('/?code=oauth-code&state=login:nonce');
        setUrl('/'); // SessionContext strips the callback params after the exchange

        // 3. Auth completes: the address bar mounts, takes the stash once, opens the record.
        await act(async () => { screen.getByText('auth').click(); });
        await waitFor(() => expect(view()).toBe('request-detail'));
        expect(getServiceRequest).toHaveBeenCalledTimes(1);
        expect(getServiceRequest).toHaveBeenCalledWith(U1);
        expect(req()).toBe(U1);
        await waitFor(() => expect(here()).toBe(`/?view=request-detail&request=${U1}`));
        expect(sessionStorage.getItem(PENDING_ADDRESS_KEY)).toBeNull();
    });

    it('prefers a live address over a stale stash, and still clears the stash', async () => {
        getServiceRequest.mockResolvedValue({ id: U2 });
        sessionStorage.setItem(PENDING_ADDRESS_KEY, `?view=request-detail&request=${U1}`);
        setUrl(`/?request=${U2}`);

        render(<Authed />);
        await waitFor(() => expect(req()).toBe(U2));
        expect(getServiceRequest).toHaveBeenCalledTimes(1);
        expect(getServiceRequest).toHaveBeenCalledWith(U2);
        // A stash left behind would replay a stale link on the next login.
        expect(sessionStorage.getItem(PENDING_ADDRESS_KEY)).toBeNull();
    });

    it('a followed stash holds its changelog version\'s anchor for the page, once', async () => {
        takeHeldChangelogAnchor();
        stashPendingAddress('?view=changelog', '#v15.5.0');
        setUrl('/');
        render(<Authed />);
        await waitFor(() => expect(view()).toBe('changelog'));
        expect(takeHeldChangelogAnchor()).toBe('v15.5.0');
        expect(takeHeldChangelogAnchor()).toBeNull();
    });

    it('a stash the live address beats holds no anchor', async () => {
        takeHeldChangelogAnchor();
        sessionStorage.setItem(PENDING_ADDRESS_KEY, '?view=changelog#v15.0.0');
        setUrl('/?view=changelog');
        render(<Authed />);
        await waitFor(() => expect(view()).toBe('changelog'));
        expect(takeHeldChangelogAnchor()).toBeNull();
        expect(sessionStorage.getItem(PENDING_ADDRESS_KEY)).toBeNull();
    });
});

describe('lib/viewGates — a link reaches nothing the sidebar would not show', () => {
    const ctx = (perms: string[], extra: Partial<Parameters<typeof canOpenView>[1]> = {}) => ({
        hasPermission: (p: string) => perms.includes(p),
        isClient: false,
        features: {},
        governmentsEnabled: false,
        ...extra,
    });

    it("opens ungated views for everyone and gated views only on the sidebar's own condition", () => {
        for (const v of ['dashboard', 'requests', 'request-detail', 'profile', 'help', 'search']) expect(canOpenView(v, ctx([]))).toBe(true);
        // External tools opens for every member, one holding nothing included (its module switch the gate).
        for (const v of GATED_VIEWS) expect(canOpenView(v, ctx([])), v).toBe(v === 'external-tools');
        expect(canOpenView('admin', ctx(['admin:access']))).toBe(true);
        expect(canOpenView('hr', ctx(['hr:view']))).toBe(true);
        expect(canOpenView('applicant-detail', ctx(['hr:view']))).toBe(true);
        expect(canOpenView('operation-detail', ctx(['operations:view']))).toBe(true);
        expect(canOpenView('intel', ctx(['intel:create']))).toBe(true);
    });

    it('applies the feature switches the way the sidebar does, including the client sub-toggles', () => {
        expect(canOpenView('finances', ctx(['finance:view']))).toBe(false);
        expect(canOpenView('finances', ctx(['finance:view'], { features: { finances: { enabled: true } } }))).toBe(true);
        expect(canOpenView('government', ctx(['gov:view']))).toBe(false);
        expect(canOpenView('government', ctx(['gov:view'], { governmentsEnabled: true }))).toBe(true);
        expect(canOpenView('external-tools', ctx(['user:toggle_duty']))).toBe(true); // default-on
        expect(canOpenView('external-tools', ctx(['user:toggle_duty'], { features: { externalTools: { enabled: false } } }))).toBe(false);
        // No item gates it any more, and a stale features.leaderboard switch in the JSONB decides
        // nothing.
        expect(GATED_VIEWS).not.toContain('leaderboard');
        const mk = { marketplace: { enabled: true, client_visible: false } };
        expect(canOpenView('marketplace', ctx(['marketplace:view'], { features: mk }))).toBe(true);
        expect(canOpenView('marketplace', ctx(['marketplace:view'], { features: mk, isClient: true }))).toBe(false);
        expect(canOpenView('academy', ctx(['academy:view'], { features: { academy: { enabled: true } }, isClient: true }))).toBe(false);
        expect(canOpenView('academy', ctx(['academy:view'], { features: { academy: { enabled: true } } }))).toBe(true);
        // Alliances on alliance:view with the module on; never a Client, whatever it holds.
        const al = { alliances: { enabled: true } };
        expect(canOpenView('alliances', ctx(['alliance:view'], { features: al }))).toBe(true);
        expect(canOpenView('alliances', ctx(['alliance:view'], { features: { alliances: { enabled: false } } }))).toBe(false);
        expect(canOpenView('alliances', ctx(['alliance:view', 'alliance:manage', 'alliance:sign'], { features: al, isClient: true }))).toBe(false);
    });
});

describe('AddressableRecords — what the s found', () => {
    it('drops a ?view= the viewer may not open', async () => {
        setUrl('/?view=admin');
        render(<Authed />);
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        expect(view()).toBe('dashboard');
    });

    it('opens a gated view for a viewer who holds its permission', async () => {
        gate.perms = new Set(['admin:access']);
        setUrl('/?view=admin');
        render(<Authed />);
        await waitFor(() => expect(view()).toBe('admin'));
        expect(here()).toBe('/?view=admin');
    });

    it('survives a browser that refuses the history write instead of unmounting the authed tree', async () => {
        // jsdom will not let a test set a `//host` path; formatAddress is the guard for
        // that (proved above) and the try/catch is what keeps a refusal from taking the
        // tree down. The refusal is injected on a write that must happen (a navigation,
        // which pushes), not on boot, where a canonical URL means no write at all.
        setUrl('/');
        render(<Authed />);
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        const spy = vi.spyOn(window.history, 'pushState')
            .mockImplementationOnce(() => { throw new DOMException('refused', 'SecurityError'); });
        await act(async () => { screen.getByText('open-request').click(); });
        expect(spy).toHaveBeenCalledTimes(1);
        expect(view()).toBe('request-detail');            // the navigation happened
        expect(screen.getByTestId('view')).toBeTruthy();  // and the tree is still mounted
        expect(here()).toBe('/?view=dashboard');          // the refused write simply did not land
        spy.mockRestore();
    });

    it('a null answer while the viewer already sits on the list still writes the honest address', async () => {
        const d = deferred<null>();
        getServiceRequest.mockReturnValue(d.promise);
        setUrl(`/?request=${U1}`);
        render(<Authed />);
        await act(async () => {});
        // The viewer moves to the list before the fetch answers; the landing view then
        // changes nothing, so only the booted flag can produce the write.
        await act(async () => { screen.getByText('go-requests').click(); });
        expect(here()).toBe(`/?request=${U1}`);
        await act(async () => { d.resolve(null); });
        await waitFor(() => expect(here()).toBe('/?view=requests'));
    });

    it('a viewer who navigates during the fetch is not yanked to the late answer', async () => {
        const d = deferred<{ id: string }>();
        getServiceRequest.mockReturnValue(d.promise);
        setUrl(`/?request=${U1}`);
        render(<Authed />);
        await act(async () => {});
        await act(async () => { screen.getByText('go-requests').click(); });
        expect(view()).toBe('requests');
        await act(async () => { d.resolve({ id: U1 }); });
        await act(async () => {});
        expect(view()).toBe('requests');
        expect(req()).toBe('none');
        expect(addToast).not.toHaveBeenCalled();
        await waitFor(() => expect(here()).toBe('/?view=requests'));
    });

    it('opens only the row it asked for — a truthy non-row never becomes request=undefined', async () => {
        getServiceRequest.mockResolvedValue({ message: 'weird envelope' });
        setUrl(`/?request=${U1}`);
        render(<Authed />);
        await waitFor(() => expect(view()).toBe('requests'));
        expect(req()).toBe('none');
        expect(addToast).toHaveBeenCalledTimes(1);
        await waitFor(() => expect(here()).toBe('/?view=requests'));
    });

    it("survives StrictMode's double-invoked effects: the link is applied exactly once", async () => {
        getServiceRequest.mockResolvedValue({ id: U1 });
        setUrl(`/?request=${U1}`);
        render(<StrictMode><Authed /></StrictMode>);
        await waitFor(() => expect(view()).toBe('request-detail'));
        expect(req()).toBe(U1);
        expect(getServiceRequest).toHaveBeenCalledTimes(1);
        await waitFor(() => expect(here()).toBe(`/?view=request-detail&request=${U1}`));
        expect(addToast).not.toHaveBeenCalled();
    });

    it("survives StrictMode on the stash path: consumed once, applied once", async () => {
        sessionStorage.setItem(PENDING_ADDRESS_KEY, '?view=requests');
        setUrl('/');
        render(<StrictMode><Authed /></StrictMode>);
        await waitFor(() => expect(view()).toBe('requests'));
        await waitFor(() => expect(here()).toBe('/?view=requests'));
        expect(sessionStorage.getItem(PENDING_ADDRESS_KEY)).toBeNull();
    });
});

describe('AddressableRecords — Back and Forward (the shell session)', () => {
    // History semantics on the 1c scheme: the boot paint corrects the entry the viewer
    // arrived on (replaceState); every later screen is one entry (pushState); Back and
    // Forward apply the entry's address through the SAME gate the boot read uses and never
    // mint an entry while doing so. jsdom traverses its session history asynchronously and
    // fires `popstate`, so the harness drives the real Back/Forward, not a synthetic event.
    const go = async (label: string) => { await act(async () => { screen.getByText(label).click(); }); };
    const back = async () => { await act(async () => { window.history.back(); }); };
    const forward = async () => { await act(async () => { window.history.forward(); }); };

    it('the boot paint replaces; a view change pushes exactly one entry; the same view pushes none', async () => {
        setUrl('/');
        const length = window.history.length;
        const push = vi.spyOn(window.history, 'pushState');
        const replace = vi.spyOn(window.history, 'replaceState');
        render(<Authed />);
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        expect(replace).toHaveBeenCalledTimes(1);
        expect(push).not.toHaveBeenCalled();
        expect(window.history.length).toBe(length);

        await go('go-requests');
        expect(here()).toBe('/?view=requests');
        expect(push).toHaveBeenCalledTimes(1);
        expect(window.history.length).toBe(length + 1);

        // The same view again: no state change, so no write of any kind.
        await go('go-requests');
        expect(push).toHaveBeenCalledTimes(1);
        expect(replace).toHaveBeenCalledTimes(1);
        expect(window.history.length).toBe(length + 1);

        // The same record opened again is the same address: nothing is written.
        await go('open-request');
        expect(push).toHaveBeenCalledTimes(2);
        await go('open-request');
        expect(push).toHaveBeenCalledTimes(2);
        expect(replace).toHaveBeenCalledTimes(1);
        push.mockRestore();
        replace.mockRestore();
    });

    it('an address already canonical at boot is not written at all, and the first navigation still pushes', async () => {
        setUrl('/?view=dashboard');
        const length = window.history.length;
        const replace = vi.spyOn(window.history, 'replaceState');
        render(<Authed />);
        await act(async () => {});
        expect(replace).not.toHaveBeenCalled();
        await go('go-requests');
        expect(here()).toBe('/?view=requests');
        expect(window.history.length).toBe(length + 1);
        replace.mockRestore();
    });

    it('a changelog timeline press writes its anchor in place: no entry, nothing written back, and Back returns to that version', async () => {
        // ChangeLogView's rail press: `history.replaceState(history.state, '', <the address with #v16.0.1>)`. The address bar
        // compares the path and the query alone, so it writes nothing over the anchor, and Back from the next view opens on it.
        setUrl('/?view=changelog');
        render(<Authed />);
        await waitFor(() => expect(view()).toBe('changelog'));
        const length = window.history.length;
        act(() => { window.history.replaceState(window.history.state, '', '/?view=changelog#v16.0.1'); });
        const push = vi.spyOn(window.history, 'pushState');
        const replace = vi.spyOn(window.history, 'replaceState');
        await act(async () => {});
        expect(window.history.length).toBe(length);
        expect(replace).not.toHaveBeenCalled();

        await go('go-requests');
        expect(here()).toBe('/?view=requests');
        expect(push).toHaveBeenCalledTimes(1);
        await back();
        await waitFor(() => expect(view()).toBe('changelog'));
        expect(here()).toBe('/?view=changelog');
        expect(window.location.hash).toBe('#v16.0.1');
        expect(push).toHaveBeenCalledTimes(1);
        expect(replace).not.toHaveBeenCalled();
        push.mockRestore();
        replace.mockRestore();
    });

    it('Back applies the previous address through the gate and Forward the next; neither mints an entry', async () => {
        gate.perms = new Set(['operations:view']);
        setUrl('/');
        render(<Authed />);
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        await go('go-operations');
        expect(here()).toBe('/?view=operations');
        const length = window.history.length;

        await back();
        await waitFor(() => expect(view()).toBe('dashboard'));
        expect(here()).toBe('/?view=dashboard');
        expect(window.history.length).toBe(length);

        await forward();
        await waitFor(() => expect(view()).toBe('operations'));
        expect(here()).toBe('/?view=operations');
        expect(window.history.length).toBe(length);
        expect(addToast).not.toHaveBeenCalled();
        expect(getServiceRequest).not.toHaveBeenCalled();
    });

    it('a Back to a view the viewer may no longer open is refused: a notice, no navigation, the URL written back to the current view', async () => {
        // An admin page: a page a member may ask for draws the held card instead (tests/heldCardFollowedLink.test.tsx).
        gate.perms = new Set(['admin:access']);
        setUrl('/');
        render(<Authed />);
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        await go('go-admin');
        await go('go-requests');
        expect(here()).toBe('/?view=requests');
        const length = window.history.length;
        // The permission is withdrawn after the entry was minted.
        gate.perms = new Set();

        await back();
        await waitFor(() => expect(addToast).toHaveBeenCalledTimes(1));
        expect(addToast.mock.calls[0][0]).toMatch(/could not be opened/i);
        expect(addToast.mock.calls[0][3]).toMatchObject({ variant: 'warning' });
        expect(view()).toBe('requests');
        expect(here()).toBe('/?view=requests');
        expect(window.history.length).toBe(length);
        expect(getServiceRequest).not.toHaveBeenCalled();
    });

    it('Back to a request address fetches the row through the gated fetcher and opens it without minting an entry', async () => {
        setUrl('/');
        render(<Authed />);
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        await go('open-request');
        expect(here()).toBe(`/?view=request-detail&request=${U2}`);
        await go('go-requests');
        expect(here()).toBe('/?view=requests');
        const length = window.history.length;
        getServiceRequest.mockResolvedValue({ id: U2 });

        await back();
        await waitFor(() => expect(view()).toBe('request-detail'));
        expect(getServiceRequest).toHaveBeenCalledTimes(1);
        expect(getServiceRequest).toHaveBeenCalledWith(U2);
        expect(req()).toBe(U2);
        expect(here()).toBe(`/?view=request-detail&request=${U2}`);
        expect(window.history.length).toBe(length);
        expect(addToast).not.toHaveBeenCalled();
    });

    it('a Back to a request the server will not return lands on the list with the notice, and the entry is corrected', async () => {
        gate.perms = new Set(['operations:view']);
        setUrl('/');
        render(<Authed />);
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        await go('open-request');
        await go('go-operations');
        const length = window.history.length;
        getServiceRequest.mockResolvedValue(null);

        await back();
        await waitFor(() => expect(view()).toBe('requests'));
        expect(addToast).toHaveBeenCalledTimes(1);
        expect(addToast.mock.calls[0][0]).toMatch(/request could not be opened/i);
        await waitFor(() => expect(here()).toBe('/?view=requests'));
        expect(window.history.length).toBe(length);
    });

    it('a viewer who navigates while a Back-fetch is out keeps their place: the late answer is dropped', async () => {
        const d = deferred<{ id: string }>();
        gate.perms = new Set(['operations:view']);
        setUrl('/');
        render(<Authed />);
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        await go('open-request');
        await go('go-requests');
        getServiceRequest.mockReturnValue(d.promise);

        await back();
        await waitFor(() => expect(getServiceRequest).toHaveBeenCalledTimes(1));
        await go('go-operations');
        expect(view()).toBe('operations');
        await act(async () => { d.resolve({ id: U2 }); });
        await act(async () => {});
        expect(view()).toBe('operations');
        expect(here()).toBe('/?view=operations');
        expect(addToast).not.toHaveBeenCalled();
    });

    it('survives StrictMode: one navigation is one entry, and Back applies it once', async () => {
        setUrl('/');
        const length = window.history.length;
        render(<StrictMode><Authed /></StrictMode>);
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        expect(window.history.length).toBe(length);
        await go('go-requests');
        expect(window.history.length).toBe(length + 1);
        await back();
        await waitFor(() => expect(view()).toBe('dashboard'));
        expect(here()).toBe('/?view=dashboard');
        expect(window.history.length).toBe(length + 1);
        expect(addToast).not.toHaveBeenCalled();
    });
});

// -------------------------------------------------------------------------------------------------
// An emergency message is addressable (`?eam=<id>`, lib/eam.ts eamAddress): every EAM bell row
// and push url. The view the scheme names is a HOLDER's screen (OPERATE › Broadcasts on that
// message); the resolver decides per viewer, and the address bar only ever writes the screen that
// is showing.
// -------------------------------------------------------------------------------------------------
describe('AddressableRecords — an emergency message', () => {
    const go = async (label: string) => { await act(async () => { screen.getByText(label).click(); }); };
    const eamOn = () => screen.getByTestId('eam').textContent;

    it('the scheme: a uuid, lower-cased; the link the server writes is one; the screen it names is Broadcasts', () => {
        expect(parseAddress(eamAddress(E1))).toEqual({ view: 'broadcasts', entity: { kind: 'eam', id: E1 } });
        expect(parseAddress(`?eam=${E1.toUpperCase()}`)).toEqual({ view: 'broadcasts', entity: { kind: 'eam', id: E1 } });
        expect(parseAddress(`?view=dashboard&eam=${E1}`).view).toBe('broadcasts');
        for (const bad of [U1, '12', 'not-a-uuid', `${E1}0`, `${E1}%00`, '']) {
            expect(parseAddress(`?eam=${bad}`), bad).toEqual({});
        }
        expect(formatAddress('/', { entity: { kind: 'eam', id: E1 } })).toBe(`/?view=broadcasts&eam=${E1}`);
        // One record per address: a request named first wins.
        expect(parseAddress(`?request=${U1}&eam=${E1}`).entity).toEqual({ kind: 'request', id: U1 });
    });

    it('survives the login round trip like any record', () => {
        stashPendingAddress(`${eamAddress(E1)}&code=abc`);
        expect(takePendingAddress()).toEqual({ view: 'broadcasts', entity: { kind: 'eam', id: E1 } });
    });

    it('at boot: ONE resolution — StrictMode included — and the address is left alone while it is out', async () => {
        const d = deferred<string>();
        openEam.mockReturnValue(d.promise);
        setUrl(`/${eamAddress(E1)}`);
        render(<StrictMode><Authed /></StrictMode>);
        await act(async () => {});
        expect(openEam).toHaveBeenCalledTimes(1);
        expect(openEam.mock.calls[0][0]).toBe(E1);
        expect(here()).toBe(`/?eam=${E1}`);
        // The takeover (or the card, or a notice) leaves the screen where it was: that is what is written.
        await act(async () => { d.resolve('card'); });
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        expect(view()).toBe('dashboard');
        expect(getServiceRequest).not.toHaveBeenCalled();
    });

    it('never resolves an id that is not a uuid', async () => {
        setUrl('/?eam=SR-A1B2C3');
        render(<Authed />);
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        expect(openEam).not.toHaveBeenCalled();
    });

    it("a holder's resolution lands on Broadcasts on that message, and the address says so", async () => {
        openEam.mockResolvedValue('broadcasts');
        setUrl(`/${eamAddress(E1)}`);
        render(<Authed />);
        await waitFor(() => expect(view()).toBe('broadcasts'));
        expect(eamOn()).toBe(E1);
        await waitFor(() => expect(here()).toBe(`/?view=broadcasts&eam=${E1}`));
    });

    it('a viewer who moved on while the boot read was out keeps their place', async () => {
        const d = deferred<string>();
        openEam.mockReturnValue(d.promise);
        setUrl(`/${eamAddress(E1)}`);
        render(<Authed />);
        await act(async () => {});
        await go('go-requests');
        await act(async () => { d.resolve('broadcasts'); });
        await act(async () => {});
        expect(view()).toBe('requests');
    });

    it('the address follows the message Broadcasts is on, as one new entry, and a plain navigation drops it', async () => {
        setUrl('/');
        render(<Authed />);
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        // A spy, not history.length: earlier Back/Forward cases leave forward entries a push truncates.
        const push = vi.spyOn(window.history, 'pushState');
        try {
            await go('view-eam');
            expect(view()).toBe('broadcasts');
            expect(here()).toBe(`/?view=broadcasts&eam=${E1}`);
            expect(push).toHaveBeenCalledTimes(1);
        } finally {
            push.mockRestore();
        }
        await go('go-requests');
        expect(eamOn()).toBe('none');
        expect(here()).toBe('/?view=requests');
    });

    it('Back to an emergency message resolves it again; a card corrects the entry to the screen that is showing', async () => {
        setUrl('/');
        render(<Authed />);
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        await go('view-eam');
        await go('go-requests');
        const length = window.history.length;
        openEam.mockResolvedValue('card');
        await act(async () => { window.history.back(); });
        await waitFor(() => expect(openEam).toHaveBeenCalledTimes(1));
        expect(openEam.mock.calls[0][0]).toBe(E1);
        await waitFor(() => expect(here()).toBe('/?view=requests'));
        expect(view()).toBe('requests');
        expect(window.history.length).toBe(length);
    });

    it("Back to it for a holder lands on Broadcasts on it without minting an entry", async () => {
        setUrl('/');
        render(<Authed />);
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        await go('view-eam');
        await go('go-requests');
        const length = window.history.length;
        openEam.mockResolvedValue('broadcasts');
        await act(async () => { window.history.back(); });
        await waitFor(() => expect(view()).toBe('broadcasts'));
        expect(eamOn()).toBe(E1);
        expect(here()).toBe(`/?view=broadcasts&eam=${E1}`);
        expect(window.history.length).toBe(length);
    });

    it('Back to an entry in the LINK\'s short form corrects that entry in place: Forward still leads where it did', async () => {
        gate.perms = new Set(['operations:view']);
        setUrl('/');
        render(<Authed />);
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        // An entry the app did not write (the push's url, left in the history), then a navigation after it.
        await act(async () => { window.history.pushState(null, '', `/${eamAddress(E1)}`); });
        await go('go-operations');
        expect(here()).toBe('/?view=operations');
        openEam.mockResolvedValue('broadcasts');
        await act(async () => { window.history.back(); });
        await waitFor(() => expect(view()).toBe('broadcasts'));
        // Written in its canonical form OVER the short one — a push here would have cut Forward off. The
        // rewrite lands an effect after the view, so wait for it (asserted at once, it raced under load).
        await waitFor(() => expect(here()).toBe(`/?view=broadcasts&eam=${E1}`));
        await act(async () => { window.history.forward(); });
        await waitFor(() => expect(view()).toBe('operations'));
        expect(here()).toBe('/?view=operations');
    });
});

describe('The address bar reads the data value by field', () => {
    it('under the field store it never reads the whole value: a slice it does not read commits nothing, orgMeta commits, readEntityNow opens a request', async () => {
        gate.refuseWhole = true;
        gate.perms = new Set(['request:view']);
        getServiceRequest.mockResolvedValue({ id: U1 });
        const store = createDataFieldStore({
            orgMeta: { features: {} },
            readEntityNow: (_subset: string, id: string) => getServiceRequest(id) as unknown,
            wikiPages: [],
        } as unknown as DataContextType);
        let commits = 0;
        setUrl(`/?view=request-detail&request=${U1}`);
        render(
            <DataFieldContext value={store}>
                <Profiler id="address" onRender={() => { commits += 1; }}><Authed /></Profiler>
            </DataFieldContext>,
        );
        await waitFor(() => expect(req()).toBe(U1));
        expect(getServiceRequest).toHaveBeenCalledWith(U1);
        await act(async () => { await Promise.resolve(); });
        let before = commits;
        act(() => store.set({ ...store.get(), wikiPages: [{ id: 'p1' }] } as unknown as DataContextType));
        expect(commits - before).toBe(0);
        before = commits;
        act(() => store.set({ ...store.get(), orgMeta: { features: {}, memberCount: 3 } } as unknown as DataContextType));
        expect(commits - before).toBe(1);
    });
});
