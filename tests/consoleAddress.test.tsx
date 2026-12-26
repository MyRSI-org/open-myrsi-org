import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, waitFor, cleanup, configure } from '@testing-library/react';
import { timeBudget } from './helpers/timeBudget';
import { bootSettled } from './helpers/addressBoot';

// =============================================================================
// `?view=admin&page=<id>&item=<thing>` (lib/addressable.ts). Every console page has an address, so it
// round-trips three ways, each through the console's OWN gate (lib/navManifest.ts canOpenConsolePage — the page
// registry's rule, never admin:access alone).
//   - the boot: a link the viewer follows opens on its page; a page they cannot open is refused with the view
//     notice and the console opens on Home, and the bar says Home;
//   - Back and Forward: each page is one history entry, applied through the gate, minting nothing;
//   - a notification link (the bell, the release card): `?view=admin&page=modules` opens Modules, refused for a
//     viewer who cannot open it;
//   - Every OLD address (Identity & theme with or without its section, the Broadcast area's pages) is read as
//     its new place and the entry is REPLACED (NavigationContext.replaceConsole).
// Driven with the real NavigationProvider and AddressableRecords, the way addressableRecords.test.tsx drives
// the rest of the scheme.
// =============================================================================

const { addToast, gate } = vi.hoisted(() => ({
    addToast: vi.fn(),
    gate: { perms: new Set<string>(), features: {} as Record<string, unknown>, governmentsEnabled: false },
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast }) }));
vi.mock('../services/apiService', () => ({ default: { getServiceRequest: vi.fn(), getOperation: vi.fn() } }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 3, role: 'Member', roleId: 2 }, hasPermission: (p: string) => gate.perms.has(p) }),
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: gate.features, clientRoleId: 1 } }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: gate.governmentsEnabled } }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => vi.fn() }));

import { NavigationProvider, useNavigation } from '../contexts/NavigationContext';
import AddressableRecords from '../components/layout/AddressableRecords';
import { useOpenNotificationLink } from '../hooks/useOpenNotificationLink';
import { formatAddress, parseAddress, stashPendingAddress, takePendingAddress } from '../lib/addressable';

// Under load a lazy page or an effect's address write can take seconds: wait for the state, on a budget that means a hang.
configure({ asyncUtilTimeout: timeBudget(15_000) });
vi.setConfig({ testTimeout: timeBudget(30_000) });
const here = () => window.location.pathname + window.location.search;
const setUrl = (to: string) => window.history.replaceState({}, '', to);

function Probe() {
    const nav = useNavigation();
    const openLink = useOpenNotificationLink();
    return (
        <div>
            <span data-testid="where">{`${nav.activeView}:${nav.consolePage}:${nav.consoleItem ?? ''}`}</span>
            <button type="button" onClick={() => nav.openConsole('modules')}>open-modules</button>
            <button type="button" onClick={() => nav.openConsole('home', 'setup')}>open-setup</button>
            <button type="button" onClick={() => nav.setActiveView('admin')}>go-admin</button>
            <button type="button" onClick={() => nav.setActiveView('dashboard')}>go-dashboard</button>
            <button type="button" onClick={() => openLink('?view=admin&page=modules')}>link-modules</button>
            <button type="button" onClick={() => openLink('?view=admin&page=public.identity&item=metadata')}>link-old-metadata</button>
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
const click = async (label: string) => { await act(async () => { screen.getByText(label).click(); }); };
const back = async () => { await act(async () => { window.history.back(); }); };
const forward = async () => { await act(async () => { window.history.forward(); }); };

beforeEach(() => {
    addToast.mockReset();
    sessionStorage.clear();
    setUrl('/');
    gate.perms = new Set();
    gate.features = {};
    gate.governmentsEnabled = false;
});

describe('lib/addressable — the console\'s page and item', () => {
    it('reads a page and an item only on `admin`, only in their shapes', () => {
        expect(parseAddress('?view=admin&page=structure.units&item=12')).toEqual({ view: 'admin', page: 'structure.units', item: '12' });
        expect(parseAddress('?view=admin&page=home&item=setup')).toEqual({ view: 'admin', page: 'home', item: 'setup' });
        expect(parseAddress('?view=admin')).toEqual({ view: 'admin' });
        // Not a page id, or an item with no page: dropped, never guessed.
        expect(parseAddress('?view=admin&page=people.everyone')).toEqual({ view: 'admin' });
        expect(parseAddress('?view=admin&item=setup')).toEqual({ view: 'admin' });
        for (const bad of ['../x', 'a b', '-1', '_x', 'x'.repeat(65), '%00']) {
            expect(parseAddress(`?view=admin&page=home&item=${encodeURIComponent(bad)}`), bad).toEqual({ view: 'admin', page: 'home' });
        }
        // Another view never reads them.
        expect(parseAddress('?view=operations&page=modules&item=3')).toEqual({ view: 'operations' });
    });

    it('writes a page only when it is not Home or carries an item, and never on another view', () => {
        expect(formatAddress('/', { view: 'admin', page: 'home' })).toBe('/?view=admin');
        expect(formatAddress('/', { view: 'admin', page: 'modules' })).toBe('/?view=admin&page=modules');
        expect(formatAddress('/', { view: 'admin', page: 'home', item: 'setup' })).toBe('/?view=admin&page=home&item=setup');
        expect(formatAddress('/', { view: 'admin', page: 'people.members', item: '42' })).toBe('/?view=admin&page=people.members&item=42');
        expect(formatAddress('/', { view: 'operations', page: 'modules', item: '3' })).toBe('/?view=operations');
        // A page and an item survive the login round trip.
        stashPendingAddress('?view=admin&page=platform.data');
        expect(takePendingAddress()).toEqual({ view: 'admin', page: 'platform.data' });
    });
});

describe('the boot', () => {
    it('a link the viewer can follow opens on its page and item', async () => {
        gate.perms = new Set(['admin:config:features']);
        setUrl('/?view=admin&page=home&item=setup');
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('admin:home:setup'));
        expect(here()).toBe('/?view=admin&page=home&item=setup');
        cleanup();
        setUrl('/?view=admin&page=modules');
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('admin:modules:'));
        expect(addToast).not.toHaveBeenCalled();
    });

    it('a page the viewer cannot open is refused with the view notice; the console opens on Home and the bar says so', async () => {
        gate.perms = new Set(['admin:config:tools']);
        setUrl('/?view=admin&page=people.sets');
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('admin:home:'));
        // The address is rewritten an effect after the page settles: under the gate's load it lags one render.
        await waitFor(() => expect(here()).toBe('/?view=admin'));
        expect(addToast).toHaveBeenCalledWith('That page could not be opened', expect.anything(), '', expect.objectContaining({ description: 'It is outside what you can see.' }));
    });

    it('a viewer the console does not open for stays on the dashboard', async () => {
        gate.perms = new Set(['operations:view']);
        setUrl('/?view=admin&page=modules');
        render(<Authed />);
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        expect(where()).toBe('dashboard:home:');
    });

    it('walking into the console (the sidebar, the avatar menu) opens Home with no item', async () => {
        gate.perms = new Set(['admin:config:features']);
        setUrl('/?view=admin&page=modules');
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('admin:modules:'));
        await click('go-dashboard');
        await click('go-admin');
        expect(where()).toBe('admin:home:');
        expect(here()).toBe('/?view=admin');
    });
});

describe('Back and Forward', () => {
    it('each console page is one entry; Back and Forward apply it through the gate and mint none', async () => {
        gate.perms = new Set(['admin:config:features']);
        setUrl('/?view=admin');
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('admin:home:'));
        const length = window.history.length;
        await click('open-modules');
        await waitFor(() => expect(here()).toBe('/?view=admin&page=modules'));
        expect(window.history.length).toBe(length + 1);
        await click('open-setup');
        await waitFor(() => expect(here()).toBe('/?view=admin&page=home&item=setup'));
        expect(window.history.length).toBe(length + 2);

        await back();
        await waitFor(() => expect(where()).toBe('admin:modules:'));
        await waitFor(() => expect(here()).toBe('/?view=admin&page=modules'));
        await back();
        await waitFor(() => expect(where()).toBe('admin:home:'));
        await forward();
        await waitFor(() => expect(where()).toBe('admin:modules:'));
        expect(window.history.length).toBe(length + 2);
    });

    it('Back to a page the viewer can no longer open is refused, and the entry is corrected to the screen showing', async () => {
        gate.perms = new Set(['admin:config:features', 'admin:config:tools']);
        setUrl('/?view=admin');
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('admin:home:'));
        await click('open-modules');
        await waitFor(() => expect(here()).toBe('/?view=admin&page=modules'));
        await click('go-dashboard');
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        // The Modules permission is withdrawn mid-session.
        gate.perms = new Set(['admin:config:tools']);
        await click('go-dashboard'); // a render, so the gate sees the new permissions
        await back();
        await waitFor(() => expect(addToast).toHaveBeenCalledWith('That page could not be opened', expect.anything(), '', expect.anything()));
        await waitFor(() => expect(where()).toBe('dashboard:modules:'));
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
    });
});

describe('a notification link', () => {
    it('`?view=admin&page=modules` opens Modules for a viewer who can open it, and is refused otherwise', async () => {
        gate.perms = new Set(['admin:config:features']);
        setUrl('/?view=dashboard');
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('dashboard:home:'));
        await click('link-modules');
        expect(where()).toBe('admin:modules:');
        cleanup();
        gate.perms = new Set(['admin:config:tools']);
        setUrl('/?view=dashboard');
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('dashboard:home:'));
        await click('link-modules');
        expect(where()).toBe('dashboard:home:');
        expect(addToast).toHaveBeenCalledWith("That can't be opened from here. It may be outside what you can see.", null, '', { variant: 'warning' });
    });
});

// Identity & theme became pages of their own, and the Broadcast area left the console (its notices are OPERATE › Broadcasts',
// its links Connections'). Colour is Identity's colour band, and the client invite is Clients'. Every address that named one
// of them still lands, on the page that holds it now, and the bar is corrected in place.
const OWNER = ['admin:config:branding', 'admin:config:theme', 'admin:config:metadata', 'admin:config:tools', 'admin:config:discord', 'admin:config:notices', 'admin:config:features'];
describe('old addresses: read as their new place, the entry replaced, never a 404', () => {
    it('the parser reads each old page and section as where it went', () => {
        expect(parseAddress('?view=admin&page=public.identity')).toEqual({
            view: 'admin', page: 'public.name', pageFallbacks: ['public.sounds', 'public.preview'], consoleRetired: true,
        });
        expect(parseAddress('?view=admin&page=public.identity&item=identity')).toEqual({ view: 'admin', page: 'public.name', pageFallbacks: ['public.sounds'], consoleRetired: true });
        expect(parseAddress('?view=admin&page=public.identity&item=theme')).toEqual({ view: 'admin', page: 'public.name', consoleRetired: true });
        expect(parseAddress('?view=admin&page=public.colour')).toEqual({ view: 'admin', page: 'public.name', consoleRetired: true });
        expect(parseAddress('?view=admin&page=public.identity&item=metadata')).toEqual({ view: 'admin', page: 'public.preview', consoleRetired: true });
        expect(parseAddress('?view=admin&page=public.identity&item=client')).toEqual({ view: 'admin', page: 'public.legal', consoleRetired: true });
        // A section the old page never had reads as the page itself.
        expect(parseAddress('?view=admin&page=public.identity&item=__proto__')).toMatchObject({ page: 'public.name', consoleRetired: true });
        expect(parseAddress('?view=admin&page=broadcast.links')).toEqual({ view: 'admin', page: 'connections.links', consoleRetired: true });
        expect(parseAddress('?view=admin&page=broadcast.announcements')).toEqual({ view: 'broadcasts' });
        expect(parseAddress('?view=admin&page=broadcast.announcements&item=12')).toEqual({ view: 'broadcasts' });
        // Only on the console's own view.
        expect(parseAddress('?view=finances&page=public.identity')).toEqual({ view: 'finances' });
    });

    const cases: Array<[string, string, string]> = [
        ['/?view=admin&page=public.identity', 'admin:public.name:', '/?view=admin&page=public.name'],
        ['/?view=admin&page=public.identity&item=identity', 'admin:public.name:', '/?view=admin&page=public.name'],
        ['/?view=admin&page=public.identity&item=theme', 'admin:public.name:', '/?view=admin&page=public.name'],
        ['/?view=admin&page=public.colour', 'admin:public.name:', '/?view=admin&page=public.name'],
        ['/?view=admin&page=public.identity&item=metadata', 'admin:public.preview:', '/?view=admin&page=public.preview'],
        ['/?view=admin&page=public.identity&item=client', 'admin:public.legal:', '/?view=admin&page=public.legal'],
        ['/?view=admin&page=broadcast.links', 'admin:connections.links:', '/?view=admin&page=connections.links'],
        ['/?view=admin&page=broadcast.announcements', 'broadcasts:home:', '/?view=broadcasts'],
    ];
    for (const [from, landed, to] of cases) {
        it(`${from} lands on ${landed} and the bar reads ${to}, with no new entry and no refusal`, async () => {
            gate.perms = new Set(OWNER);
            setUrl(from);
            const length = window.history.length;
            render(<Authed />);
            await waitFor(() => expect(where()).toBe(landed));
            await waitFor(() => expect(here()).toBe(to));
            expect(window.history.length).toBe(length);
            expect(addToast).not.toHaveBeenCalled();
        });
    }

    it('a bare Identity & theme link lands on the first of its pages the viewer may open: Link preview for a metadata holder', async () => {
        gate.perms = new Set(['admin:config:metadata']);
        setUrl('/?view=admin&page=public.identity');
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('admin:public.preview:'));
        expect(here()).toBe('/?view=admin&page=public.preview');
        expect(addToast).not.toHaveBeenCalled();
    });

    it('an old address the viewer may open nothing of is refused like any page: Home, and the view notice', async () => {
        gate.perms = new Set(['admin:config:tools']);
        setUrl('/?view=admin&page=public.identity&item=theme');
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('admin:home:'));
        // The address is rewritten an effect after the page settles: under the gate's load it lags one render.
        await waitFor(() => expect(here()).toBe('/?view=admin'));
        expect(addToast).toHaveBeenCalledWith('That page could not be opened', expect.anything(), '', expect.objectContaining({ description: 'It is outside what you can see.' }));
    });

    it('Back onto an old entry (made before the change) lands on its new page and corrects that entry in place', async () => {
        gate.perms = new Set(OWNER);
        setUrl('/?view=admin');
        const settled = bootSettled();
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('admin:home:'));
        await settled();
        // An entry the old console made, then a later navigation.
        await act(async () => { window.history.pushState(null, '', '/?view=admin&page=broadcast.links'); });
        await click('open-modules');
        await waitFor(() => expect(here()).toBe('/?view=admin&page=modules'));
        const length = window.history.length;
        await back();
        await waitFor(() => expect(where()).toBe('admin:connections.links:'));
        await waitFor(() => expect(here()).toBe('/?view=admin&page=connections.links'));
        expect(window.history.length).toBe(length);
        await forward();
        await waitFor(() => expect(where()).toBe('admin:modules:'));
        await back();
        await waitFor(() => expect(here()).toBe('/?view=admin&page=connections.links'));
    });

    it('no stored notice can name an old page: a notice link carries no dotted page id, so it is refused, never opened wrong', async () => {
        const { isNotificationLink } = await import('../lib/notificationSpine');
        for (const old of ['?view=admin&page=public.identity', '?view=admin&page=broadcast.links', '?view=admin&page=broadcast.announcements']) {
            expect(isNotificationLink(old), old).toBe(false);
        }
        gate.perms = new Set(OWNER);
        setUrl('/?view=dashboard');
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('dashboard:home:'));
        await click('link-old-metadata');
        expect(where()).toBe('dashboard:home:');
        expect(addToast).toHaveBeenCalledWith("That can't be opened from here. It may be outside what you can see.", null, '', { variant: 'warning' });
    });
});
