import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';

// =============================================================================
// The old pages are aliases, the list's filters ride the address
// =============================================================================
// `page=readiness` lands on the Overview, `page=fleet` on Hulls, an old `page=maintenance` link carrying `state=` on Hulls showing what needs work or is in repair (the bare `page=maintenance` is
// Maintenance's Repairs). The old link is corrected by the boot paint with replaceState, never pushed as a second entry. Each filter param is shape-checked: anything else is dropped before it can reach a
// read.

const gate = vi.hoisted(() => ({ perms: new Set<string>(['fleet:manage', 'fleet:view', 'fleet:manage_own']) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn() }) }));
vi.mock('../services/apiService', () => ({ default: { getServiceRequest: vi.fn() } }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: { id: 1, role: 'Member' }, hasPermission: (p: string) => gate.perms.has(p) }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: { fleet: { enabled: true } } } }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => async () => null }));

import { NavigationProvider, useNavigation } from '../contexts/NavigationContext';
import AddressableRecords from '../components/layout/AddressableRecords';
import { diagramKeyOf, diagramTargetOf, formatAddress, linkTargetView, parseAddress, parseFleetQuery } from '../lib/addressable';

const here = () => window.location.pathname + window.location.search;
const DIAGRAM = '8a1d2c3b-aaaa-4bbb-8ccc-ddddeeeeffff';
const setUrl = (to: string) => window.history.replaceState({}, '', to);

function Probe() {
    const nav = useNavigation();
    return (
        <div>
            <span data-testid="where">{`${nav.activeView}|${nav.fleetPage ?? ''}|${JSON.stringify(nav.fleetQuery)}`}</span>
            <button type="button" onClick={() => nav.replaceFleet('hulls', null, { ...nav.fleetQuery, cap: 'medical' })}>filter</button>
            <button type="button" onClick={() => nav.openFleet('hulls', null, { op: '6f1d2c3b-aaaa-4bbb-8ccc-ddddeeeeffff' })}>plan</button>
            <span data-testid="diagram">{nav.fleetDiagram ?? ''}</span>
            <button type="button" onClick={() => nav.openFleetDiagram(DIAGRAM.toUpperCase())}>open diagram</button>
            <button type="button" onClick={() => nav.openFleet('diagrams')}>library</button>
            <button type="button" onClick={() => nav.replaceFleetDiagram(`${DIAGRAM}:command`)}>read as command</button>
        </div>
    );
}
const mount = () => render(<NavigationProvider><AddressableRecords /><Probe /></NavigationProvider>);

beforeEach(() => { gate.perms = new Set(['fleet:manage', 'fleet:view', 'fleet:manage_own']); });

describe('the old Fleet pages are aliases, corrected in place', () => {
    it('parses each alias to its new page (and an old needs-work link carrying state= to what needs work or is in repair)', () => {
        expect(parseAddress('?view=fleet&page=readiness')).toEqual({ view: 'fleet', fleetPage: 'overview' });
        expect(parseAddress('?view=fleet&page=fleet')).toEqual({ view: 'fleet', fleetPage: 'hulls' });
        expect(parseAddress('?view=fleet&page=maintenance&state=needs_work')).toEqual({ view: 'fleet', fleetPage: 'hulls', fleetQuery: { state: 'needs_work,in_repair' } });
        expect(formatAddress('/', parseAddress('?view=fleet&page=maintenance&state=needs_work'))).toBe('/?view=fleet&page=hulls&state=needs_work%2Cin_repair');
        // An alias keeps the filters a link carried with it.
        expect(parseAddress('?view=fleet&page=fleet&cap=medical').fleetQuery).toEqual({ cap: 'medical' });
    });

    it('the boot paint writes the new address with replaceState; nothing is pushed', async () => {
        for (const [from, to] of [
            ['/?view=fleet&page=readiness', '/?view=fleet&page=overview'],
            ['/?view=fleet&page=maintenance', '/?view=fleet&page=maintenance&tab=repairs'],
            ['/?view=fleet&page=maintenance&state=in_repair', '/?view=fleet&page=hulls&state=needs_work%2Cin_repair'],
            ['/?view=fleet&page=fleet', '/?view=fleet&page=hulls'],
        ]) {
            setUrl(from);
            const length = window.history.length;
            const push = vi.spyOn(window.history, 'pushState');
            const { unmount } = mount();
            await waitFor(() => expect(here()).toBe(to));
            expect(push).not.toHaveBeenCalled();
            expect(window.history.length).toBe(length);
            push.mockRestore();
            unmount();
        }
    });

    it('a filter changed on the list replaces the entry; opening the list from elsewhere is one new entry', async () => {
        setUrl('/?view=fleet&page=hulls&state=lent');
        mount();
        await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('fleet|hulls|{"state":"lent"}'));
        const length = window.history.length;
        await act(async () => { screen.getByText('filter').click(); });
        await waitFor(() => expect(here()).toBe('/?view=fleet&page=hulls&state=lent&cap=medical'));
        expect(window.history.length).toBe(length);
        await act(async () => { screen.getByText('plan').click(); });
        await waitFor(() => expect(here()).toBe('/?view=fleet&page=hulls&op=6f1d2c3b-aaaa-4bbb-8ccc-ddddeeeeffff'));
        expect(window.history.length).toBe(length + 1);
    });
});

describe('Maintenance and its tabs', () => {
    it('page=maintenance with a tab opens Maintenance on it; the bare page=maintenance, or any other tab, opens Repairs', () => {
        expect(parseAddress('?view=fleet&page=maintenance&tab=loans')).toEqual({ view: 'fleet', fleetPage: 'maintenance', fleetQuery: { tab: 'loans' } });
        expect(parseAddress('?view=fleet&page=maintenance&tab=cover')).toEqual({ view: 'fleet', fleetPage: 'maintenance', fleetQuery: { tab: 'cover' } });
        expect(parseAddress('?view=fleet&page=maintenance&tab=repairs')).toEqual({ view: 'fleet', fleetPage: 'maintenance', fleetQuery: { tab: 'repairs' } });
        expect(parseAddress('?view=fleet&page=maintenance')).toEqual({ view: 'fleet', fleetPage: 'maintenance', fleetQuery: { tab: 'repairs' } });
        expect(parseAddress('?view=fleet&page=maintenance&tab=groups')).toEqual({ view: 'fleet', fleetPage: 'maintenance', fleetQuery: { tab: 'repairs' } });
        // A tab of Maintenance's wins over a stray state=: it is Maintenance's link, not an old needs-work one.
        expect(parseAddress('?view=fleet&page=maintenance&tab=cover&state=lent')).toEqual({ view: 'fleet', fleetPage: 'maintenance', fleetQuery: { tab: 'cover' } });
        // Another page carries none of its tabs; Setup keeps only its own.
        expect(parseAddress('?view=fleet&page=setup&tab=loans').fleetQuery).toBeUndefined();
        expect(parseAddress('?view=fleet&page=setup&tab=repairs').fleetQuery).toBeUndefined();
        expect(parseAddress('?view=fleet&page=hulls&tab=cover').fleetQuery).toBeUndefined();
    });

    it('Maintenance always writes its tab; the filters stay off it', () => {
        expect(formatAddress('/', { view: 'fleet', fleetPage: 'maintenance' })).toBe('/?view=fleet&page=maintenance&tab=repairs');
        expect(formatAddress('/', { view: 'fleet', fleetPage: 'maintenance', fleetQuery: { tab: 'cover', state: 'lent' } })).toBe('/?view=fleet&page=maintenance&tab=cover');
        expect(formatAddress('/', { view: 'fleet', fleetPage: 'maintenance', fleetQuery: { tab: 'loans' } })).toBe('/?view=fleet&page=maintenance&tab=loans');
        expect(parseAddress(formatAddress('/', { view: 'fleet', fleetPage: 'maintenance' }).slice(1))).toEqual({ view: 'fleet', fleetPage: 'maintenance', fleetQuery: { tab: 'repairs' } });
    });

    it('a tab change replaces the entry; nothing is pushed', async () => {
        setUrl('/?view=fleet&page=maintenance&tab=loans');
        function Tabs() {
            const nav = useNavigation();
            return <button type="button" onClick={() => nav.replaceFleet('maintenance', null, { tab: 'cover' })}>cover</button>;
        }
        render(<NavigationProvider><AddressableRecords /><Probe /><Tabs /></NavigationProvider>);
        await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('fleet|maintenance|{"tab":"loans"}'));
        const length = window.history.length;
        await act(async () => { screen.getByText('cover').click(); });
        await waitFor(() => expect(here()).toBe('/?view=fleet&page=maintenance&tab=cover'));
        expect(window.history.length).toBe(length);
    });
});

describe('the list\'s filters are shape-checked', () => {
    const q = (s: string) => parseFleetQuery(new URLSearchParams(s));
    it('keeps what it knows, in its own shape', () => {
        expect(q('q=mercy&state=clear&cap=medical&berth=7&maker=Drake&size=small&by=berth&p=3&op=6F1D2C3B-AAAA-4BBB-8CCC-DDDDEEEEFFFF')).toEqual({
            q: 'mercy', state: 'clear', cap: 'medical', berth: '7', maker: 'Drake', size: 'small', by: 'berth', p: 3, op: '6f1d2c3b-aaaa-4bbb-8ccc-ddddeeeeffff',
        });
        expect(q('at=2026-10-07T19:00:00Z&hours=3')).toEqual({ at: '2026-10-07T19:00:00Z', hours: 3 });
        expect(q('ready=next')).toEqual({ ready: 'next' });
        expect(q('berth=none')).toEqual({ berth: 'none' });
    });
    it('drops anything else: unknown states, repeats, bad ids, odd hours, the defaults, control characters', () => {
        expect(q('state=clear,clear')).toEqual({});
        expect(q('state=hacked')).toEqual({});
        expect(q('cap=spaceships&size=huge&by=everything')).toEqual({});
        expect(q('berth=0&berth=-1')).toEqual({});
        expect(q('p=0')).toEqual({});
        expect(q('p=1&by=capability')).toEqual({});
        expect(q('op=not-a-uuid')).toEqual({});
        expect(q('at=2026-10-07T19:00:00Z&hours=5')).toEqual({});
        expect(q('at=tomorrow&hours=3')).toEqual({});
        expect(q('maker=%3Cscript%3E')).toEqual({});
        expect(q(`q=${'x'.repeat(81)}`)).toEqual({});
        expect(q('q=a%00b')).toEqual({});
        // The filters belong to Hulls alone: another Fleet page carries none.
        expect(parseAddress('?view=fleet&page=overview&state=lent').fleetQuery).toBeUndefined();
        expect(formatAddress('/', { view: 'fleet', fleetPage: 'overview', fleetQuery: { state: 'lent' } })).toBe('/?view=fleet&page=overview');
    });
});

describe("The diagrams library and a diagram’s record", () => {
    it("page=diagrams is the library and carries no keys (its pages are the Pager’s)", () => {
        expect(parseAddress('?view=fleet&page=diagrams')).toEqual({ view: 'fleet', fleetPage: 'diagrams' });
        expect(parseAddress('?view=fleet&page=diagrams&tab=loans&state=lent&p=2').fleetQuery).toBeUndefined();
        expect(formatAddress('/', { view: 'fleet', fleetPage: 'diagrams' })).toBe('/?view=fleet&page=diagrams');
        expect(formatAddress('/', { view: 'fleet', fleetPage: 'diagrams', fleetQuery: { tab: 'loans', p: 2 } })).toBe('/?view=fleet&page=diagrams');
    });

    it('diagram=<uuid> is the record on the Fleet view, lower-cased; anything else is dropped', () => {
        expect(parseAddress(`?view=fleet&diagram=${DIAGRAM.toUpperCase()}`)).toEqual({ entity: { kind: 'diagram', id: DIAGRAM }, view: 'fleet' });
        // The entity's own view wins, as every record's does.
        expect(parseAddress(`?view=hr&diagram=${DIAGRAM}`).view).toBe('fleet');
        expect(parseAddress('?view=fleet&diagram=12')).toEqual({ view: 'fleet' });
        expect(parseAddress('?view=fleet&diagram=not-a-uuid').entity).toBeUndefined();
        expect(formatAddress('/', { entity: { kind: 'diagram', id: DIAGRAM } })).toBe(`/?view=fleet&diagram=${DIAGRAM}`);
        expect(linkTargetView(`?view=fleet&diagram=${DIAGRAM}`, 1)).toBe('fleet');
    });

    it("a diagram’s address opens its record by the boot paint (written back lower-case, nothing pushed)", async () => {
        setUrl(`/?view=fleet&diagram=${DIAGRAM.toUpperCase()}`);
        const length = window.history.length;
        const push = vi.spyOn(window.history, 'pushState');
        mount();
        await waitFor(() => expect(screen.getByTestId('diagram').textContent).toBe(DIAGRAM));
        await waitFor(() => expect(here()).toBe(`/?view=fleet&diagram=${DIAGRAM}`));
        expect(push).not.toHaveBeenCalled();
        expect(window.history.length).toBe(length);
        push.mockRestore();
    });

    it('opening a diagram from the library is one new entry; the library again closes it', async () => {
        setUrl('/?view=fleet&page=diagrams');
        mount();
        await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('fleet|diagrams|{}'));
        const length = window.history.length;
        await act(async () => { screen.getByText('open diagram').click(); });
        await waitFor(() => expect(here()).toBe(`/?view=fleet&diagram=${DIAGRAM}`));
        expect(screen.getByTestId('diagram').textContent).toBe(DIAGRAM);
        expect(screen.getByTestId('where').textContent).toBe('fleet||{}');
        expect(window.history.length).toBe(length + 1);
        await act(async () => { screen.getByText('library').click(); });
        await waitFor(() => expect(here()).toBe('/?view=fleet&page=diagrams'));
        expect(screen.getByTestId('diagram').textContent).toBe('');
        expect(window.history.length).toBe(length + 2);
    });
});

describe('The readings, the live chain and berth maps in the address', () => {
    it('as=command|berth rides a stored diagram as one key; formation is never written; anything else is dropped', () => {
        expect(parseAddress(`?view=fleet&diagram=${DIAGRAM}&as=command`)).toEqual({ entity: { kind: 'diagram', id: `${DIAGRAM}:command` }, view: 'fleet' });
        expect(parseAddress(`?view=fleet&diagram=${DIAGRAM}&as=berth`).entity?.id).toBe(`${DIAGRAM}:berth`);
        for (const as of ['formation', 'nonsense', '']) expect(parseAddress(`?view=fleet&diagram=${DIAGRAM}&as=${as}`).entity?.id).toBe(DIAGRAM);
        expect(formatAddress('/', { entity: { kind: 'diagram', id: `${DIAGRAM}:command` } })).toBe(`/?view=fleet&diagram=${DIAGRAM}&as=command`);
        expect(formatAddress('/', { entity: { kind: 'diagram', id: DIAGRAM } })).toBe(`/?view=fleet&diagram=${DIAGRAM}`);
    });

    it('diagram=command is the live chain; diagram=berth&site=<id> a berth map; a berth map with no site is no record', () => {
        expect(parseAddress('?view=fleet&diagram=command')).toEqual({ entity: { kind: 'diagram', id: 'command' }, view: 'fleet' });
        expect(parseAddress('?view=fleet&diagram=COMMAND&as=berth').entity?.id).toBe('command');
        expect(parseAddress('?view=fleet&diagram=berth&site=12')).toEqual({ entity: { kind: 'diagram', id: 'berth:12' }, view: 'fleet' });
        for (const site of ['', '0', '-1', 'x', '12345678901']) expect(parseAddress(`?view=fleet&diagram=berth&site=${site}`)).toEqual({ view: 'fleet' });
        expect(parseAddress('?view=fleet&diagram=berth')).toEqual({ view: 'fleet' });
        expect(formatAddress('/', { entity: { kind: 'diagram', id: 'command' } })).toBe('/?view=fleet&diagram=command');
        expect(formatAddress('/', { entity: { kind: 'diagram', id: 'berth:12' } })).toBe('/?view=fleet&diagram=berth&site=12');
        expect(linkTargetView('?view=fleet&diagram=berth&site=12', 1)).toBe('fleet');
    });

    it('the key and its target are each other’s inverse; a key that names nothing is null', () => {
        for (const key of [DIAGRAM, `${DIAGRAM}:command`, `${DIAGRAM}:berth`, 'command', 'berth:7']) expect(diagramKeyOf(diagramTargetOf(key)!)).toBe(key);
        for (const bad of ['berth', 'berth:0', `${DIAGRAM}:formation`, `${DIAGRAM}:x`, 'command:1', 'nope', null]) expect(diagramTargetOf(bad)).toBeNull();
    });

    it('a reading switched on the record replaces the entry, never pushes one', async () => {
        setUrl(`/?view=fleet&diagram=${DIAGRAM}`);
        mount();
        await waitFor(() => expect(screen.getByTestId('diagram').textContent).toBe(DIAGRAM));
        const length = window.history.length;
        await act(async () => { screen.getByText('read as command').click(); });
        await waitFor(() => expect(here()).toBe(`/?view=fleet&diagram=${DIAGRAM}&as=command`));
        expect(window.history.length).toBe(length);
    });

    it('a berth map address opens on the Fleet view by the boot paint, written back as it came', async () => {
        setUrl('/?view=fleet&diagram=berth&site=12');
        mount();
        await waitFor(() => expect(screen.getByTestId('diagram').textContent).toBe('berth:12'));
        await waitFor(() => expect(here()).toBe('/?view=fleet&diagram=berth&site=12'));
    });
});
