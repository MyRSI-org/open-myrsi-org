import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';

// A unit's page is in tabs, and the open tab is a place in the address (`?view=unit-detail&unit=<id>&tab=members`,
// lib/addressable.ts, read and written by AddressableRecords): a reload opens the tab it names, a press is a history step
// (Back returns to the tab before, then leaves the page), Overview is the bare page. Driven through the real
// NavigationProvider and AddressableRecords, the URL and the history the harness owns.

const { gate } = vi.hoisted(() => ({
    gate: { perms: new Set<string>(), user: { role: 'Member' } as Record<string, unknown> },
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn() }) }));
vi.mock('../services/apiService', () => ({ default: { getServiceRequest: vi.fn() } }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: gate.user, hasPermission: (p: string) => gate.perms.has(p) }),
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: { hr: { enabled: true } }, clientRoleId: undefined }, readEntityNow: vi.fn() }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => vi.fn() }));

import { NavigationProvider, useNavigation } from '../contexts/NavigationContext';
import AddressableRecords from '../components/layout/AddressableRecords';
import { formatAddress, parseAddress } from '../lib/addressable';

const here = () => window.location.pathname + window.location.search;
const setUrl = (to: string) => window.history.replaceState({}, '', to);

function Probe() {
    const nav = useNavigation();
    return (
        <div>
            <span data-testid="view">{nav.activeView}</span>
            <span data-testid="unit">{String(nav.selectedUnitDetailId)}</span>
            <span data-testid="tab">{nav.unitTab}</span>
            <button type="button" onClick={() => nav.switchUnitTab('members')}>to-members</button>
            <button type="button" onClick={() => nav.switchUnitTab('fleet')}>to-fleet</button>
            <button type="button" onClick={() => nav.switchUnitTab('overview')}>to-overview</button>
            <button type="button" onClick={() => nav.replaceUnitTab('activity')}>key-activity</button>
            <button type="button" onClick={() => nav.viewUnitDetail(12)}>open-12</button>
            <button type="button" onClick={() => nav.setActiveView('org-chart')}>go-chart</button>
            <button type="button" onClick={() => nav.openPeopleOps('openings', { tab: 'my-unit' })}>my-unit</button>
            <span data-testid="po">{`${nav.peopleOpsPage ?? ''}/${nav.peopleOpsTab ?? ''}`}</span>
        </div>
    );
}
const mount = () => render(<NavigationProvider><AddressableRecords /><Probe /></NavigationProvider>);
const text = (id: string) => screen.getByTestId(id).textContent;
const click = async (name: string) => { await act(async () => { screen.getByText(name).click(); }); };
/** The real Back: jsdom fires popstate on history.back(). */
const back = async () => { await act(async () => { window.history.back(); await new Promise((r) => setTimeout(r, 30)); }); };

beforeEach(() => {
    sessionStorage.clear();
    setUrl('/');
    gate.perms = new Set(['user:view:roster']);
    gate.user = { role: 'Member' };
});

describe('the scheme', () => {
    it('reads and writes the tab on a unit; Overview is the bare page; any other word is dropped', () => {
        expect(parseAddress('?view=unit-detail&unit=10&tab=members')).toMatchObject({ view: 'unit-detail', entity: { kind: 'unit', id: '10' }, unitTab: 'members' });
        expect(parseAddress('?view=unit-detail&unit=10&tab=fleet').unitTab).toBe('fleet');
        expect(parseAddress('?view=unit-detail&unit=10&tab=activity').unitTab).toBe('activity');
        expect(parseAddress('?view=unit-detail&unit=10&tab=overview').unitTab).toBeUndefined();
        expect(parseAddress('?view=unit-detail&unit=10&tab=payroll').unitTab).toBeUndefined();
        // The word belongs to a unit: on another record it is never read as a unit tab.
        expect(parseAddress('?view=member-record&member=4&tab=members').unitTab).toBeUndefined();
        expect(formatAddress('/', { view: 'unit-detail', entity: { kind: 'unit', id: '10' }, unitTab: 'members' })).toBe('/?view=unit-detail&unit=10&tab=members');
        expect(formatAddress('/', { view: 'unit-detail', entity: { kind: 'unit', id: '10' }, unitTab: 'overview' })).toBe('/?view=unit-detail&unit=10');
    });

    it('"See all in Fleet": on a Fleet address `unit=` is the Hulls list\'s filter, never the unit\'s page; a bad id is dropped', () => {
        const a = parseAddress('?view=fleet&page=hulls&unit=12');
        expect(a.entity).toBeUndefined();
        expect(a).toMatchObject({ view: 'fleet', fleetPage: 'hulls', fleetQuery: { unit: 12 } });
        expect(formatAddress('/', { view: 'fleet', fleetPage: 'hulls', fleetQuery: { unit: 12, cap: 'medical' } })).toBe('/?view=fleet&page=hulls&cap=medical&unit=12');
        expect(parseAddress('?view=fleet&page=hulls&unit=0').fleetQuery?.unit).toBeUndefined();
        expect(parseAddress('?view=fleet&page=hulls&unit=12x').fleetQuery?.unit).toBeUndefined();
        // Only the Hulls list carries it: Bookings drops it.
        expect(parseAddress('?view=fleet&page=bookings&unit=12').fleetQuery?.unit).toBeUndefined();
        // Off a Fleet address it is still the unit's page.
        expect(parseAddress('?unit=12').entity).toEqual({ kind: 'unit', id: '12' });
    });
});

describe('a refresh keeps the tab', () => {
    it('a reload on a unit\'s Members opens that unit on Members, and the address stays', async () => {
        setUrl('/?view=unit-detail&unit=10&tab=members');
        mount();
        await waitFor(() => expect(text('view')).toBe('unit-detail'));
        expect(text('unit')).toBe('10');
        expect(text('tab')).toBe('members');
        expect(here()).toBe('/?view=unit-detail&unit=10&tab=members');
    });
});

describe('a press is a history step: Back returns to the tab before, then leaves the page', () => {
    it('Overview to Members to Fleet mints two entries; Back walks them to Overview, a third Back leaves the unit', async () => {
        setUrl('/?view=org-chart');
        mount();
        await waitFor(() => expect(text('view')).toBe('org-chart'));
        await click('open-12');
        expect(here()).toBe('/?view=unit-detail&unit=12');
        expect(text('tab')).toBe('overview');
        const length = window.history.length;
        await click('to-members');
        expect(here()).toBe('/?view=unit-detail&unit=12&tab=members');
        await click('to-fleet');
        expect(here()).toBe('/?view=unit-detail&unit=12&tab=fleet');
        expect(window.history.length).toBe(length + 2);
        await back();
        await waitFor(() => expect(text('tab')).toBe('members'));
        expect(text('view')).toBe('unit-detail');
        expect(here()).toBe('/?view=unit-detail&unit=12&tab=members');
        await back();
        await waitFor(() => expect(text('tab')).toBe('overview'));
        expect(here()).toBe('/?view=unit-detail&unit=12');
        await back();
        await waitFor(() => expect(text('view')).toBe('org-chart'));
    });

    it('another unit opens on Overview, whatever tab the last one was on', async () => {
        setUrl('/?view=unit-detail&unit=10&tab=fleet');
        mount();
        await waitFor(() => expect(text('tab')).toBe('fleet'));
        await click('open-12');
        expect(text('unit')).toBe('12');
        expect(text('tab')).toBe('overview');
        expect(here()).toBe('/?view=unit-detail&unit=12');
    });

    it('a tab reached from the keyboard swaps the entry in place: no history step, and Back leaves the tab it replaced', async () => {
        setUrl('/?view=org-chart');
        mount();
        await waitFor(() => expect(text('view')).toBe('org-chart'));
        await click('open-12');
        await click('to-members');
        const length = window.history.length;
        await click('key-activity');
        expect(here()).toBe('/?view=unit-detail&unit=12&tab=activity');
        expect(window.history.length).toBe(length);
        await back();
        await waitFor(() => expect(text('tab')).toBe('overview'));
        expect(here()).toBe('/?view=unit-detail&unit=12');
    });
});

describe("HR's My unit: the unit page's tab rides People Ops' address as `utab=`", () => {
    // People Ops opens for hr:view with the module on (lib/navManifest.ts).
    beforeEach(() => { gate.perms = new Set(['user:view:roster', 'hr:view']); });

    it('reads and writes `utab` on My unit only; Overview is the bare page; elsewhere it is dropped', () => {
        expect(parseAddress('?view=people-ops&page=openings&tab=my-unit&utab=members')).toMatchObject({ view: 'people-ops', peopleOpsPage: 'openings', peopleOpsTab: 'my-unit', peopleOpsUnitTab: 'members' });
        expect(parseAddress('?view=people-ops&page=openings&tab=my-unit&utab=overview').peopleOpsUnitTab).toBeUndefined();
        expect(parseAddress('?view=people-ops&page=openings&tab=my-unit&utab=payroll').peopleOpsUnitTab).toBeUndefined();
        expect(parseAddress('?view=people-ops&page=openings&tab=my-applications&utab=members').peopleOpsUnitTab).toBeUndefined();
        expect(formatAddress('/', { view: 'people-ops', peopleOpsPage: 'openings', peopleOpsTab: 'my-unit', peopleOpsUnitTab: 'fleet' })).toBe('/?view=people-ops&page=openings&tab=my-unit&utab=fleet');
        expect(formatAddress('/', { view: 'people-ops', peopleOpsPage: 'openings', peopleOpsTab: 'my-unit', peopleOpsUnitTab: 'overview' })).toBe('/?view=people-ops&page=openings&tab=my-unit');
        expect(formatAddress('/', { view: 'people-ops', peopleOpsPage: 'openings', peopleOpsTab: 'openings', peopleOpsUnitTab: 'fleet' })).toBe('/?view=people-ops&page=openings');
    });

    it("a reload on My unit's Fleet opens My unit on Fleet, and the address stays", async () => {
        setUrl('/?view=people-ops&page=openings&tab=my-unit&utab=fleet');
        mount();
        await waitFor(() => expect(text('view')).toBe('people-ops'));
        expect(text('po')).toBe('openings/my-unit');
        expect(text('tab')).toBe('fleet');
        expect(here()).toBe('/?view=people-ops&page=openings&tab=my-unit&utab=fleet');
    });

    it('a press is a history step: Members, then away, then Back is My unit on Members; Back again is Overview', async () => {
        setUrl('/?view=org-chart');
        mount();
        await waitFor(() => expect(text('view')).toBe('org-chart'));
        await click('my-unit');
        expect(here()).toBe('/?view=people-ops&page=openings&tab=my-unit');
        expect(text('tab')).toBe('overview');
        await click('to-members');
        expect(here()).toBe('/?view=people-ops&page=openings&tab=my-unit&utab=members');
        await click('go-chart');
        expect(text('view')).toBe('org-chart');
        await back();
        await waitFor(() => expect(text('view')).toBe('people-ops'));
        expect(text('po')).toBe('openings/my-unit');
        expect(text('tab')).toBe('members');
        expect(here()).toBe('/?view=people-ops&page=openings&tab=my-unit&utab=members');
        await back();
        await waitFor(() => expect(text('tab')).toBe('overview'));
        expect(text('view')).toBe('people-ops');
        expect(here()).toBe('/?view=people-ops&page=openings&tab=my-unit');
    });

    it('a tab reached from the keyboard swaps the entry; walking into My unit again opens it on Overview', async () => {
        setUrl('/?view=org-chart');
        mount();
        await waitFor(() => expect(text('view')).toBe('org-chart'));
        await click('my-unit');
        const length = window.history.length;
        await click('key-activity');
        expect(here()).toBe('/?view=people-ops&page=openings&tab=my-unit&utab=activity');
        expect(window.history.length).toBe(length);
        await click('go-chart');
        await click('my-unit');
        expect(text('tab')).toBe('overview');
        expect(here()).toBe('/?view=people-ops&page=openings&tab=my-unit');
    });
});
