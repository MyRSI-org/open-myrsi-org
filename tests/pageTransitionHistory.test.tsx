import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup, act } from '@testing-library/react';

// v16 dashboard shell review: the address bar under the ONE page transition. A real browser runs a View
// Transition's update a frame AFTER startViewTransition returns, so a view change made at boot (a deep link)
// lands after the code that called it has moved on. The boot's first address write must still be for the view
// the link named, as a replace: no extra history entry, and never the default view's address written over the
// link. Driven with a stand-in for the platform API that runs the update on a later task, as the browser does.

const { addToast, gate } = vi.hoisted(() => ({
    addToast: vi.fn(),
    gate: { perms: new Set<string>() },
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast }) }));
vi.mock('../services/apiService', () => ({ default: { getServiceRequest: vi.fn(), getOperation: vi.fn() } }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 3, role: 'Member', roleId: 2 }, hasPermission: (p: string) => gate.perms.has(p) }),
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: {}, clientRoleId: 1 } }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => vi.fn() }));

import { NavigationProvider, useNavigation } from '../contexts/NavigationContext';
import AddressableRecords from '../components/layout/AddressableRecords';

type VTDoc = { startViewTransition?: unknown };
const here = () => window.location.pathname + window.location.search;
const setUrl = (to: string) => window.history.replaceState({}, '', to);

function Probe() {
    const nav = useNavigation();
    return (
        <div>
            <span data-testid="where">{`${nav.activeView}:${nav.consolePage}:${nav.consoleItem ?? ''}`}</span>
            <button type="button" onClick={() => nav.openConsole('modules')}>open-modules</button>
        </div>
    );
}
function Authed() {
    return (
        <NavigationProvider>
            <AddressableRecords />
            <Probe />
        </NavigationProvider>
    );
}
const where = () => screen.getByTestId('where').textContent;

beforeEach(() => {
    addToast.mockReset();
    sessionStorage.clear();
    setUrl('/');
    gate.perms = new Set();
    // The platform API, update on a later task (a frame), as a browser runs it.
    (document as unknown as VTDoc).startViewTransition = (update: () => void) => {
        const updateCallbackDone = new Promise<void>((resolve) => { setTimeout(() => { update(); resolve(); }, 5); });
        return { updateCallbackDone, finished: updateCallbackDone.then(() => undefined) };
    };
});
afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
    Reflect.deleteProperty(document as VTDoc, 'startViewTransition');
});

describe('a deep link at boot, under the page transition', () => {
    it('opens the console page it names, writes its address as a replace, and mints no history entry', async () => {
        gate.perms = new Set(['admin:config:features']);
        setUrl('/?view=admin&page=modules');
        const writes: string[] = [];
        const push = vi.spyOn(window.history, 'pushState').mockImplementation(function (this: History, ...a) {
            writes.push(`push ${String(a[2])}`);
        });
        const replace = vi.spyOn(window.history, 'replaceState');
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('admin:modules:'));
        await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
        expect(writes).toEqual([]);
        expect(here()).toBe('/?view=admin&page=modules');
        // Never the default view's address written over the link, even for a frame.
        for (const call of replace.mock.calls) expect(String(call[2])).not.toBe('/?view=dashboard');
        push.mockRestore();
        replace.mockRestore();
    });

    it('a plain view link lands the same way', async () => {
        gate.perms = new Set(['admin:config:features']);
        setUrl('/?view=admin');
        const push = vi.spyOn(window.history, 'pushState');
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('admin:home:'));
        await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
        expect(push).not.toHaveBeenCalled();
        expect(here()).toBe('/?view=admin');
        push.mockRestore();
    });

    it('a move pushes one entry, and Back lands the view before it with no entry minted', async () => {
        gate.perms = new Set(['admin:config:features']);
        setUrl('/?view=admin');
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('admin:home:'));
        await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
        const push = vi.spyOn(window.history, 'pushState');
        await act(async () => { screen.getByText('open-modules').click(); });
        await waitFor(() => expect(where()).toBe('admin:modules:'));
        expect(push).toHaveBeenCalledTimes(1);
        expect(here()).toBe('/?view=admin&page=modules');
        await act(async () => { window.history.back(); });
        await waitFor(() => expect(where()).toBe('admin:home:'));
        await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
        expect(push).toHaveBeenCalledTimes(1);
        expect(here()).toBe('/?view=admin');
    });
});
