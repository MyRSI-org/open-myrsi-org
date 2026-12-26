import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';
import { bootSettled } from './helpers/addressBoot';

// =============================================================================
// Government's address: `?view=government&page=<page>` and a record on it (`&election=`, `&bill=`, `&motion=`,
// `&order=`, `&office=`; lib/addressable.ts). It round-trips through the boot, Back and Forward, and a
// notification link, each through the view's gate. An old tab word (`tab=legislation`, or the stored key in
// `page=legislation`) is read as its page and the entry is REPLACED, never history. A bad id never reaches a page.
// Driven with the real NavigationProvider and AddressableRecords, as consoleAddress.test.tsx drives the console.
// =============================================================================

const { addToast, gate } = vi.hoisted(() => ({
    addToast: vi.fn(),
    gate: { perms: new Set<string>(), governmentsEnabled: true, client: false },
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast }) }));
vi.mock('../services/apiService', () => ({ default: { getServiceRequest: vi.fn(), getOperation: vi.fn() } }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 3, role: 'Member', roleId: gate.client ? 1 : 2 }, hasPermission: (p: string) => gate.perms.has(p) }),
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: {}, clientRoleId: 1 } }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: gate.governmentsEnabled } }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => vi.fn() }));

import { NavigationProvider, useNavigation } from '../contexts/NavigationContext';
import AddressableRecords from '../components/layout/AddressableRecords';
import { clearHeldCard, currentHeldCard } from '../components/layout/heldCardStore';
import { useOpenNotificationLink } from '../hooks/useOpenNotificationLink';
import { GOVERNMENT_PAGES, formatAddress, linkTargetView, parseAddress } from '../lib/addressable';

const here = () => window.location.pathname + window.location.search;
const setUrl = (to: string) => window.history.replaceState({}, '', to);
const ORDER = '0b6c2d4e-1f3a-4b5c-8d7e-9f0a1b2c3d4e';
// A court case and a judgment (uuids).
const CASE = '6a7b8c9d-0e1f-4a2b-9c3d-4e5f60718293';
const JUDGMENT = '1d2e3f40-5a6b-4c7d-8e9f-a0b1c2d3e4f5';

function Probe() {
    const nav = useNavigation();
    const openLink = useOpenNotificationLink();
    const rec = nav.govRecord ? `${nav.govRecord.kind}=${nav.govRecord.id}` : '';
    return (
        <div>
            <span data-testid="where">{`${nav.activeView}:${nav.govPage}:${rec}`}</span>
            <span data-testid="form">{nav.govForm ?? ''}</span>
            <button type="button" onClick={() => nav.openGovernment('cases', null, null, 'refer')}>open-refer</button>
            <button type="button" onClick={() => nav.openGovernment('cases', { kind: 'case', id: CASE }, null, 'judgment')}>open-judgment</button>
            <button type="button" onClick={() => nav.openGovernment('motions')}>open-motions</button>
            <button type="button" onClick={() => nav.openGovernment('elections', { kind: 'election', id: '12' })}>open-election</button>
            <button type="button" onClick={() => nav.setActiveView('government')}>go-government</button>
            <button type="button" onClick={() => nav.setActiveView('dashboard')}>go-dashboard</button>
            <button type="button" onClick={() => openLink('government')}>link-bare</button>
            <button type="button" onClick={() => openLink('?view=government&page=bills&bill=7')}>link-bill</button>
            <button type="button" onClick={() => openLink(`?view=government&page=cases&case=${CASE}`)}>link-case</button>
            <button type="button" onClick={() => openLink('?view=government&page=cases')}>link-cases</button>
            <button type="button" onClick={() => nav.openGovernment('cases', { kind: 'case', id: CASE })}>open-case</button>
            <button type="button" onClick={() => nav.replaceGovernment('cases', null)}>replace-cases</button>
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
    gate.perms = new Set(['gov:view']);
    gate.governmentsEnabled = true;
    gate.client = false;
});

describe('lib/addressable: the Government page and its record', () => {
    it('every page round-trips; the Overview is the bare view', () => {
        for (const page of GOVERNMENT_PAGES) {
            const written = formatAddress('/', { view: 'government', govPage: page });
            expect(written, page).toBe(page === 'overview' ? '/?view=government' : `/?view=government&page=${page}`);
            const read = parseAddress(written.slice(1));
            expect(read.view).toBe('government');
            expect(read.govPage ?? 'overview', page).toBe(page);
            expect(read.govLegacy).toBeUndefined();
        }
    });

    it('every record param is read on its page, and written back with it', () => {
        const cases: Array<[string, string, string, string]> = [
            ['election=12', 'elections', 'election', '12'],
            ['page=bills&bill=7', 'bills', 'bill', '7'],
            ['page=statute&bill=7', 'statute', 'bill', '7'],
            ['motion=4', 'motions', 'motion', '4'],
            [`page=all-orders&order=${ORDER.toUpperCase()}`, 'all-orders', 'order', ORDER],
            ['office=9', 'overview', 'office', '9'],
        ];
        for (const [query, page, kind, id] of cases) {
            const read = parseAddress(`?view=government&${query}`);
            expect(read.govPage, query).toBe(page);
            expect(read.govRecord, query).toEqual({ kind, id });
            const written = formatAddress('/', read);
            expect(written, query).toBe(`/?view=government&page=${page}&${kind}=${id}`);
        }
    });

    it('a record opens on its own page when the page named is not one it sits on', () => {
        expect(parseAddress('?view=government&page=motions&election=12')).toMatchObject({ govPage: 'elections', govRecord: { kind: 'election', id: '12' } });
        expect(parseAddress(`?view=government&page=constitution&order=${ORDER}`)).toMatchObject({ govPage: 'orders' });
    });

    it('a bad id never becomes a record: the page stands, the id is dropped', () => {
        for (const bad of ['election=0', 'election=-3', 'election=1e3', 'bill=../x', 'motion=12345678901', 'order=not-a-uuid', 'office=%00', 'order=12']) {
            const read = parseAddress(`?view=government&page=motions&${bad}`);
            expect(read.govRecord, bad).toBeUndefined();
            expect(read.govPage, bad).toBe('motions');
        }
        expect(parseAddress('?view=government&page=nonsense')).toEqual({ view: 'government' });
    });

    it('only `government` reads these params: another view ignores them', () => {
        expect(parseAddress('?view=fleet&page=bills&election=3')).toEqual({ view: 'fleet' });
        expect(formatAddress('/', { view: 'fleet', govPage: 'bills', govRecord: { kind: 'bill', id: '3' } })).toBe('/?view=fleet');
    });

    it('an old tab word or the stored tab key reads as its page and marks the address legacy', () => {
        expect(parseAddress('?view=government&tab=legislation')).toEqual({ view: 'government', govPage: 'bills', govLegacy: true });
        expect(parseAddress('?view=government&tab=orders')).toEqual({ view: 'government', govPage: 'orders', govLegacy: true });
        expect(parseAddress('?view=government&page=legislation')).toEqual({ view: 'government', govPage: 'bills', govLegacy: true });
        // A junk tab beside a good page is dropped from the bar all the same.
        expect(parseAddress('?view=government&page=motions&tab=zz')).toEqual({ view: 'government', govPage: 'motions', govLegacy: true });
        // The legacy mark is never written: the bar gets the page.
        expect(formatAddress('/', parseAddress('?view=government&tab=legislation'))).toBe('/?view=government&page=bills');
    });

    it('A form page rides as form= where it fits, and is dropped where it does not', () => {
        const cases: Array<[string, string]> = [
            ['?view=government&page=cases&form=refer', '/?view=government&page=cases&form=refer'],
            ['?view=government&form=restructure', '/?view=government&form=restructure'],
            [`?view=government&page=cases&case=${CASE}&form=judgment`, `/?view=government&page=cases&case=${CASE}&form=judgment`],
            ['?view=government&page=bills&bill=7&form=edit', '/?view=government&page=bills&bill=7&form=edit'],
            [`?view=government&page=orders&order=${ORDER}&form=edit`, `/?view=government&page=orders&order=${ORDER}&form=edit`],
        ];
        for (const [query, written] of cases) expect(formatAddress('/', parseAddress(query)), query).toBe(written);
        // Out of place, or not a form: the place stands and the form is dropped.
        expect(parseAddress('?view=government&page=bills&form=refer')).toEqual({ view: 'government', govPage: 'bills' });
        expect(parseAddress('?view=government&page=cases&form=restructure')).toEqual({ view: 'government', govPage: 'cases' });
        expect(parseAddress('?view=government&page=bills&bill=7&form=judgment')).toMatchObject({ govRecord: { kind: 'bill', id: '7' } });
        expect(parseAddress('?view=government&page=bills&bill=7&form=judgment').govForm).toBeUndefined();
        expect(parseAddress('?view=government&page=motions&motion=3&form=edit').govForm).toBeUndefined();
        expect(parseAddress('?view=government&page=cases&form=nonsense')).toEqual({ view: 'government', govPage: 'cases' });
        expect(formatAddress('/', { view: 'government', govPage: 'elections', govForm: 'refer' })).toBe('/?view=government&page=elections');
    });

    it('a notification link to a page or a record targets the Government view (the gate it is offered on)', () => {
        expect(linkTargetView('government', 3)).toBe('government');
        expect(linkTargetView('?view=government&page=bills&bill=7', 3)).toBe('government');
    });
});

describe('the boot', () => {
    it('opens the page and record the address names', async () => {
        setUrl('/?view=government&page=statute&bill=7');
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('government:statute:bill=7'));
        expect(here()).toBe('/?view=government&page=statute&bill=7');
    });

    it('an old `tab=` lands on its page and the entry is REPLACED with the new address, never a new one', async () => {
        setUrl('/?view=government&tab=legislation');
        const length = window.history.length;
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('government:bills:'));
        await waitFor(() => expect(here()).toBe('/?view=government&page=bills'));
        expect(window.history.length).toBe(length);
        expect(addToast).not.toHaveBeenCalled();
    });

    it('the stored tab key (`page=legislation`) is read the same way', async () => {
        setUrl('/?view=government&page=legislation');
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('government:bills:'));
        await waitFor(() => expect(here()).toBe('/?view=government&page=bills'));
    });

    it('a Client is refused Government whatever it holds, by the Client ROLE ID', async () => {
        gate.client = true;
        setUrl('/?view=government&page=bills');
        render(<Authed />);
        // The boot opens nothing it may not open, and the bar is written back to the screen that is showing.
        await waitFor(() => expect(here()).not.toMatch(/government/));
        expect(where()).not.toMatch(/^government/);
    });

    it('a viewer without gov:view, or with the module off, is refused', async () => {
        gate.governmentsEnabled = false;
        setUrl('/?view=government&election=12');
        render(<Authed />);
        await waitFor(() => expect(here()).not.toMatch(/government/));
        expect(where()).not.toMatch(/^government/);
    });
});

describe('moving, Back and Forward', () => {
    it('a page and a record are one entry each; Back and Forward apply them and mint none', async () => {
        setUrl('/?view=government');
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('government:overview:'));
        const length = window.history.length;
        await click('open-motions');
        expect(here()).toBe('/?view=government&page=motions');
        await click('open-election');
        expect(here()).toBe('/?view=government&page=elections&election=12');
        expect(window.history.length).toBe(length + 2);
        await back();
        await waitFor(() => expect(where()).toBe('government:motions:'));
        await back();
        await waitFor(() => expect(where()).toBe('government:overview:'));
        await forward();
        await waitFor(() => expect(where()).toBe('government:motions:'));
        expect(window.history.length).toBe(length + 2);
    });

    it('a form page is an entry of its own: opening it pushes its address, Back leaves it for the page under it', async () => {
        setUrl('/?view=government&page=cases');
        const settled = bootSettled();
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('government:cases:'));
        await settled();
        await click('open-refer');
        expect(here()).toBe('/?view=government&page=cases&form=refer');
        expect(screen.getByTestId('form').textContent).toBe('refer');
        await click('open-judgment');
        expect(here()).toBe(`/?view=government&page=cases&case=${CASE}&form=judgment`);
        await back();
        await waitFor(() => expect(screen.getByTestId('form').textContent).toBe('refer'));
        expect(here()).toBe('/?view=government&page=cases&form=refer');
        await back();
        // The form page reads `government:cases:` too: only the form's going says Back has landed.
        await waitFor(() => expect(screen.getByTestId('form').textContent).toBe(''));
        expect(where()).toBe('government:cases:');
        expect(here()).toBe('/?view=government&page=cases');
    });

    it('Back onto an old tab entry lands on its page and corrects that entry in place', async () => {
        // Booted on Government, and the boot's paint waited for: an entry made before it is the entry the paint replaces.
        setUrl('/?view=government');
        const settled = bootSettled();
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('government:overview:'));
        await settled();
        await act(async () => { window.history.pushState(null, '', '/?view=government&tab=legislation'); });
        await click('open-motions');
        const length = window.history.length;
        await back();
        await waitFor(() => expect(where()).toBe('government:bills:'));
        await waitFor(() => expect(here()).toBe('/?view=government&page=bills'));
        expect(window.history.length).toBe(length);
    });

    it('walking in from the sidebar opens the Overview with nothing open', async () => {
        setUrl('/?view=government&page=bills&bill=7');
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('government:bills:bill=7'));
        await click('go-dashboard');
        await click('go-government');
        expect(where()).toBe('government:overview:');
        expect(here()).toBe('/?view=government');
    });
});

describe('notification links', () => {
    it('a stored bare `government` link still opens the module, on the Overview', async () => {
        setUrl('/?view=dashboard');
        render(<Authed />);
        await waitFor(() => expect(where()).toMatch(/^dashboard:/));
        await click('link-bare');
        expect(where()).toBe('government:overview:');
    });

    it('a link to a record opens it on its page', async () => {
        setUrl('/?view=dashboard');
        render(<Authed />);
        await waitFor(() => expect(where()).toMatch(/^dashboard:/));
        await click('link-bill');
        expect(where()).toBe('government:bills:bill=7');
        expect(here()).toBe('/?view=government&page=bills&bill=7');
    });

    it('a viewer who cannot open Government is refused the link, and nothing moves', async () => {
        gate.perms = new Set();
        setUrl('/?view=dashboard');
        render(<Authed />);
        await waitFor(() => expect(where()).toMatch(/^dashboard:/));
        await click('link-bill');
        expect(where()).toMatch(/^dashboard/);
        expect(addToast).toHaveBeenCalled();
    });
});

// =============================================================================
// Justice's addresses: `?view=government&page=cases&case=<uuid>` and `&page=judgments&judgment=<uuid>`, read by the one
// parser (never People Ops' `case` entity on a Government address), and the case-only frame's one rule (lib/navManifest.ts
// canOpenGovernmentAddress): a case or a judgment opens for any member who is not a Client while Government is on, through
// the boot, Back and Forward, and a notice's link; any other Government address keeps gov:view.
// =============================================================================
describe('The case and judgment addresses', () => {
    it('a case and a judgment round-trip on their pages, the uuid lower-cased; a bad id is dropped', () => {
        const read = parseAddress(`?view=government&page=cases&case=${CASE.toUpperCase()}`);
        expect(read).toEqual({ view: 'government', govPage: 'cases', govRecord: { kind: 'case', id: CASE } });
        expect(formatAddress('/', read)).toBe(`/?view=government&page=cases&case=${CASE}`);
        const j = parseAddress(`?view=government&judgment=${JUDGMENT}`);
        expect(j).toEqual({ view: 'government', govPage: 'judgments', govRecord: { kind: 'judgment', id: JUDGMENT } });
        expect(formatAddress('/', j)).toBe(`/?view=government&page=judgments&judgment=${JUDGMENT}`);
        expect(parseAddress('?view=government&page=cases&case=12')).toEqual({ view: 'government', govPage: 'cases' });
    });

    it('on a Government address `case=` is the court case, never People Ops\' case entity (which keeps its own address)', () => {
        expect(parseAddress(`?view=government&page=cases&case=${CASE}`).entity).toBeUndefined();
        expect(parseAddress(`?view=people-ops&case=${CASE}`).entity).toEqual({ kind: 'case', id: CASE });
    });
});

describe('The case-only frame through the boot, Back and a notice', () => {
    it('a member without gov:view opens a case address: the view and the record, nothing else', async () => {
        gate.perms = new Set();
        setUrl(`/?view=government&page=cases&case=${CASE}`);
        render(<Authed />);
        await waitFor(() => expect(where()).toBe(`government:cases:case=${CASE}`));
        expect(here()).toBe(`/?view=government&page=cases&case=${CASE}`);
        expect(addToast).not.toHaveBeenCalled();
    });

    it('without gov:view a Government address that names no case or judgment is refused', async () => {
        gate.perms = new Set();
        setUrl('/?view=government&page=cases');
        render(<Authed />);
        await waitFor(() => expect(here()).not.toMatch(/government/));
        expect(where()).not.toMatch(/^government/);
    });

    it('a Client is refused a case address whatever it holds; so is anyone while Government is off', async () => {
        gate.client = true;
        setUrl(`/?view=government&page=cases&case=${CASE}`);
        const first = render(<Authed />);
        await waitFor(() => expect(here()).not.toMatch(/government/));
        expect(where()).not.toMatch(/^government/);
        first.unmount();
        gate.client = false;
        gate.governmentsEnabled = false;
        setUrl(`/?view=government&page=judgments&judgment=${JUDGMENT}`);
        render(<Authed />);
        await waitFor(() => expect(here()).not.toMatch(/government/));
        expect(where()).not.toMatch(/^government/);
    });

    it('Back onto a case entry opens it for a member without gov:view; a bare Government entry is refused and written back', async () => {
        gate.perms = new Set();
        // Booted on the case, so the boot has applied before any entry below is made.
        setUrl(`/?view=government&page=cases&case=${CASE}`);
        render(<Authed />);
        await waitFor(() => expect(where()).toBe(`government:cases:case=${CASE}`));
        await click('go-dashboard');
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        await back();
        await waitFor(() => expect(where()).toBe(`government:cases:case=${CASE}`));
        expect(addToast).not.toHaveBeenCalled();
        // An entry naming no case (made by hand: this member's app never writes one), then a move past it, then Back onto it.
        await act(async () => { window.history.pushState(null, '', '/?view=government&page=cases'); });
        await click('go-dashboard');
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        await back();
        // Government is a page a member may ask for (on, and not a Client): the card in place of the toast.
        await waitFor(() => expect(currentHeldCard()).toEqual({ view: 'government', on: 'dashboard' }));
        expect(addToast).not.toHaveBeenCalled();
        await waitFor(() => expect(here()).toBe('/?view=dashboard'));
        expect(where()).toMatch(/^dashboard:/);
        clearHeldCard();
    });

    it('a notice\'s case link opens for a member without gov:view; its bare Cases link does not; a Client\'s does not', async () => {
        gate.perms = new Set();
        setUrl('/?view=dashboard');
        const first = render(<Authed />);
        await waitFor(() => expect(where()).toMatch(/^dashboard:/));
        await click('link-cases');
        expect(where()).toMatch(/^dashboard/);
        expect(addToast).toHaveBeenCalledTimes(1);
        await click('link-case');
        expect(where()).toBe(`government:cases:case=${CASE}`);
        first.unmount();
        addToast.mockReset();
        gate.client = true;
        setUrl('/?view=dashboard');
        render(<Authed />);
        await waitFor(() => expect(where()).toMatch(/^dashboard:/));
        await click('link-case');
        expect(where()).toMatch(/^dashboard/);
        expect(addToast).toHaveBeenCalled();
    });

    it('a case that leaves for its list REPLACES its entry: Back goes to the page before it, never back into the case', async () => {
        setUrl('/?view=government');
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('government:overview:'));
        await click('open-motions');
        await click('open-case');
        expect(here()).toBe(`/?view=government&page=cases&case=${CASE}`);
        const length = window.history.length;
        await click('replace-cases');
        await waitFor(() => expect(here()).toBe('/?view=government&page=cases'));
        expect(window.history.length).toBe(length);
        await back();
        await waitFor(() => expect(where()).toBe('government:motions:'));
    });
});
