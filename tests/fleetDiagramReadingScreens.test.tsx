import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, within, cleanup, waitFor } from '@testing-library/react';

// =============================================================================
// The readings on screen; Read it as (Formation, Chain of command, By berth) re-lays the same tiles from the live
// reading, in ONE View Transition folded under both reduce rules (the device and the in-app Reduce motion); the address
// carries the reading (replaced); "Not in this structure" with Place them for fleet staff only (hidden, never greyed); a
// template reads only as itself; the live chain and a berth map, and the library's two live cards; ⌘K's New diagram opens
// the dialog for fleet staff only.
// =============================================================================

const D1 = '11111111-1111-4111-8111-111111111111';
const NODE = (n: number) => `a0000000-0000-4000-8000-00000000000${n}`;

const h = vi.hoisted(() => ({
    perms: new Set<string>(['fleet:view', 'fleet:manage']),
    diagram: null as string | null,
    hull: null as number | null,
    fleetAct: null as string | null,
    answers: {} as Record<string, unknown>,
    reads: [] as string[],
    openFleet: vi.fn(),
    openFleetDiagram: vi.fn(),
    replaceFleet: vi.fn(),
    replaceFleetDiagram: vi.fn(),
    clearFleetAct: vi.fn(),
    fmt: Object.assign((s?: string | null) => String(s ?? ''), { date: (s?: string | null) => String(s ?? ''), time: (s?: string | null) => String(s ?? ''), prefs: { timezone: 'UTC' } }),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 1, name: 'Jo Vance', organizationId: 'org-1', roleId: 3 }, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ rpcAction: vi.fn(async () => ({})), orgMeta: { memberCount: 40, clientRoleId: 9, features: { fleet: { enabled: true } } }, refreshOperations: async () => undefined }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: 'Org' } }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({
        fleetPage: h.diagram ? null : 'diagrams', fleetHull: h.hull, fleetQuery: {}, fleetDiagram: h.diagram, fleetAct: h.fleetAct,
        openFleet: h.openFleet, openFleetDiagram: h.openFleetDiagram, replaceFleet: h.replaceFleet, replaceFleetDiagram: h.replaceFleetDiagram,
        clearFleetAct: h.clearFleetAct, viewOperationDetails: vi.fn(),
    }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: vi.fn(async () => true), addToast: vi.fn() }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({ operations: [], operationsLoaded: true, operationsUnavailable: false }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: [], members: [], usersMeta: null }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (q: string) => {
            h.reads.push(q);
            const subset = q.split('&')[0];
            const v = q in h.answers ? h.answers[q] : h.answers[subset];
            if (v === 404) throw Object.assign(new Error('not found'), { status: 404 });
            if (v === undefined || v === 500) throw Object.assign(new Error('no'), { status: 500 });
            return v;
        },
        getOperation: async () => null,
    },
}));

const { default: FleetManagerView } = await import('../components/views/fleet/FleetManagerView');
const { forgetGlanceLayouts } = await import('../components/views/fleet/diagrams/glanceMemory');

const hull = (id: number, name: string, extra: Record<string, unknown> = {}) => ({
    id, ownerId: 7, owner: { id: 7, name: 'Mira Sovik', avatarUrl: null }, orgOwned: false, mine: false, name, claimLevel: 'visible', condition: 'flyable',
    berthId: null, coverUntil: null, coverLti: false, lentOut: false, inStorage: false, isPrimary: false, capability: 'medical', size: 'small', archived: null, createdAt: null,
    ship: { id: 2, name: 'Cutlass Red', manufacturer: 'Drake', role: 'Medical', career: 'Support', size: 'small', crewMin: 1, crewMax: 2, cargoCapacity: 0, imageUrl: null },
    ...extra,
});
const record = (extra: Record<string, unknown> = {}) => ({
    id: D1, name: 'RUSTED CROWN task force', kind: 'formation', isTemplate: false, fromTemplate: null, updatedAt: null,
    layout: { status: 'ok', withheld: 1, elements: [{ id: 'e1', name: 'ALPHA', purpose: 'Search', col: 0, row: 0, cols: 8, rows: 4, sortOrder: 0, group: null, hollow: null }],
        nodes: [
            { id: NODE(1), elementId: 'e1', col: 0, row: 0, sortOrder: 0, tile: { kind: 'hull', hull: hull(3, 'MERCY'), reasons: [] } },
            { id: NODE(2), elementId: 'e1', col: 2, row: 0, sortOrder: 1, tile: { kind: 'empty', wantSize: 'small', wantCapability: 'escort' } },
            { id: NODE(3), elementId: 'e1', col: 4, row: 0, sortOrder: 2, tile: { kind: 'withheld' } },
        ] },
    ...extra,
});
const reading = (as: 'command' | 'berth') => ({
    as, diagram: record(),
    places: { status: 'ok', withheld: 1, outside: [NODE(2)],
        rows: [{ key: 'g:50', kind: 'group', id: 50, name: 'Medical Flight', type: 'Flight', parentKey: null, commanderId: null, site: null, nodeIds: [NODE(1)], hollow: true }] },
});

const settle = async () => { for (let i = 0; i < 10; i++) await act(async () => { await Promise.resolve(); }); };
/** A stored diagram opens At a glance; the tiles are fleet staff's Edit layout (w6-fleet), so staff switch to them first. */
const editLayout = () => Array.from(document.querySelectorAll('[role="radio"]')).find((b) => b.textContent === 'Edit layout') as HTMLElement | undefined;
async function show() {
    const r = render(<FleetManagerView />);
    await settle();
    const edit = editLayout();
    if (edit) { fireEvent.click(edit); await settle(); }
    return r;
}

type VTDoc = { startViewTransition?: (cb: () => void) => { finished: Promise<void>; updateCallbackDone: Promise<void> } };
const vtCalls: string[] = [];
function stubTransitions() {
    (document as unknown as VTDoc).startViewTransition = (cb: () => void) => {
        vtCalls.push(document.documentElement.getAttribute('data-transition') ?? '');
        cb();
        return { finished: Promise.resolve(), updateCallbackDone: Promise.resolve() };
    };
}

beforeEach(() => {
    cleanup();
    h.perms = new Set(['fleet:view', 'fleet:manage']);
    h.diagram = null;
    h.hull = null;
    forgetGlanceLayouts();
    h.fleetAct = null;
    h.reads = [];
    h.answers = {};
    h.openFleet = vi.fn();
    h.openFleetDiagram = vi.fn();
    h.replaceFleetDiagram = vi.fn();
    h.clearFleetAct = vi.fn();
    vtCalls.length = 0;
    document.documentElement.removeAttribute('data-motion');
});
afterEach(() => { delete (document as unknown as VTDoc).startViewTransition; });

describe('Read it as: the same tiles re-laid from the live reading', () => {
    it('Formation is the canvas; picking Chain of command writes the reading into the address (replaced), nothing read until then', async () => {
        h.diagram = D1;
        h.answers = { fleet_diagram: record() };
        await show();
        const group = screen.getByRole('radiogroup', { name: 'Read it as' });
        expect(within(group).getByRole('radio', { name: 'Formation' })).toHaveAttribute('aria-checked', 'true');
        expect(document.querySelector('[data-diagram-canvas]')).not.toBeNull();
        expect(h.reads.some((q) => q.startsWith('fleet_diagram_reading'))).toBe(false);
        fireEvent.click(within(group).getByRole('radio', { name: 'Chain of command' }));
        expect(h.replaceFleetDiagram).toHaveBeenCalledWith(`${D1}:command`);
        fireEvent.click(within(group).getByRole('radio', { name: 'By berth' }));
        expect(h.replaceFleetDiagram).toHaveBeenLastCalledWith(`${D1}:berth`);
    });

    it('the reading the address names is read and drawn: places with their tiles, Hollow, Not in this structure, kept private counted', async () => {
        h.diagram = `${D1}:command`;
        h.answers = { fleet_diagram: record(), fleet_diagram_reading: reading('command') };
        await show();
        expect(h.reads).toContain(`fleet_diagram_reading&id=${D1}&as=command`);
        // The kind line says the diagram's kind alone; the reading is the picker's (labelled, 1m).
        expect(document.querySelector('[data-diagram-kind]')?.textContent).toBe('Formation');
        const tree = screen.getByTestId('diagram-reading-command');
        const place = tree.querySelector('[data-reading-place="g:50"]') as HTMLElement;
        expect(within(place).getByRole('heading', { name: 'Medical Flight' })).toBeInTheDocument();
        expect(within(place).getByText('Hollow')).toBeInTheDocument();
        expect(within(place).getByText('No commander set ·')).toBeInTheDocument();
        expect(place.querySelector(`[data-diagram-tile="${NODE(1)}"]`)).toHaveTextContent('MERCY');
        const outside = tree.querySelector('[data-reading-outside]') as HTMLElement;
        expect(within(outside).getByText('Not in this structure · 1 slot')).toBeInTheDocument();
        expect(outside.querySelector(`[data-diagram-tile="${NODE(2)}"]`)).not.toBeNull();
        expect(tree.querySelector(`[data-diagram-tile="${NODE(3)}"]`)).toBeNull();
        expect(screen.getByText('1 kept private')).toBeInTheDocument();
        // The same slot keeps its name across the readings (the tile that flies).
        expect((place.querySelector(`[data-diagram-tile="${NODE(1)}"]`) as HTMLElement).style.getPropertyValue('--fly')).toBe(`dt-${NODE(1)}`);
    });

    it('Place them is fleet staff’s (Setup › Command groups), hidden from a fleet reader', async () => {
        h.diagram = `${D1}:command`;
        h.answers = { fleet_diagram: record(), fleet_diagram_reading: reading('command') };
        await show();
        fireEvent.click(screen.getByTestId('reading-place-them'));
        expect(h.openFleet).toHaveBeenCalledWith('setup', null, { tab: 'groups' });
        cleanup();
        h.perms = new Set(['fleet:view']);
        await show();
        // A fleet reader reads the tree (no Edit layout): the slot outside is its own node, and no Place them.
        expect(editLayout()).toBeUndefined();
        expect(within(screen.getByRole('tree')).getByText('Not in this structure')).toBeInTheDocument();
        expect(screen.queryByTestId('reading-place-them')).toBeNull();
    });

    it('By berth: Place them opens the hulls with no berth (a berth is set on the hull), never Setup', async () => {
        h.diagram = `${D1}:berth`;
        h.answers = { fleet_diagram: record(), fleet_diagram_reading: reading('berth') };
        await show();
        h.openFleet.mockClear();
        fireEvent.click(screen.getByTestId('reading-place-them'));
        expect(h.openFleet).toHaveBeenCalledWith('hulls', null, { berth: 'none' });
        expect(h.openFleet).not.toHaveBeenCalledWith('setup', expect.anything(), expect.anything());
    });

    it('a reading that could not be read says so, never an empty structure; a template reads only as itself', async () => {
        h.diagram = `${D1}:berth`;
        h.answers = { fleet_diagram: record(), fleet_diagram_reading: { ...reading('berth'), places: { status: 'unavailable' } } };
        await show();
        expect(screen.getByText(/the berths/)).toBeInTheDocument();
        expect(screen.queryByText(/Not in this structure/)).toBeNull();
        cleanup();
        h.reads = [];
        h.answers = { fleet_diagram: record({ isTemplate: true }), fleet_diagram_reading: reading('berth') };
        await show();
        expect(screen.queryByRole('radiogroup', { name: 'Read it as' })).toBeNull();
        expect(document.querySelector('[data-diagram-canvas]')).not.toBeNull();
        expect(h.reads.some((q) => q.startsWith('fleet_diagram_reading'))).toBe(false);
    });
});

describe('the re-lay is one View Transition, folded under both reduce rules', () => {
    async function switchTo(as: 'command' | 'formation') {
        const r = await show();
        h.diagram = as === 'formation' ? D1 : `${D1}:${as}`;
        r.rerender(<FleetManagerView />);
        await settle();
    }

    it('with motion wanted, the new reading lands inside one transition of kind reading', async () => {
        stubTransitions();
        h.diagram = D1;
        h.answers = { fleet_diagram: record(), fleet_diagram_reading: reading('command') };
        await switchTo('command');
        expect(vtCalls).toEqual(['reading']);
        expect(screen.getByTestId('diagram-reading-command')).toBeInTheDocument();
        expect(document.documentElement.getAttribute('data-transition')).toBeNull();
    });

    it('with the in-app Reduce motion, or the device asking for less, it simply changes', async () => {
        stubTransitions();
        document.documentElement.setAttribute('data-motion', 'reduce');
        h.diagram = D1;
        h.answers = { fleet_diagram: record(), fleet_diagram_reading: reading('command') };
        await switchTo('command');
        expect(vtCalls).toEqual([]);
        expect(screen.getByTestId('diagram-reading-command')).toBeInTheDocument();
        cleanup();
        document.documentElement.removeAttribute('data-motion');
        const mm = window.matchMedia;
        window.matchMedia = ((q: string) => ({ matches: q.includes('prefers-reduced-motion'), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as typeof window.matchMedia;
        try {
            h.diagram = D1;
            await switchTo('command');
            expect(vtCalls).toEqual([]);
            expect(screen.getByTestId('diagram-reading-command')).toBeInTheDocument();
        } finally { window.matchMedia = mm; }
    });
});

describe('no print', () => {
    it('a diagram offers no print and is no print document', async () => {
        h.diagram = D1;
        h.answers = { fleet_diagram: record() };
        await show();
        expect(screen.getByTestId('diagram-read-as')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /print/i })).toBeNull();
        expect(screen.queryByText(/^Annex/)).toBeNull();
        expect(document.querySelector('[data-print-document]')).toBeNull();
    });
});

describe('the live diagrams: the chain of command and a berth map', () => {
    const groups = {
        groups: { status: 'ok', rows: [
            { id: 49, name: 'Rescue Wing', type: 'Wing', parentId: null, commanderId: null, description: null, icon: null, sortOrder: 0, hulls: [], withheld: 0 },
            { id: 50, name: 'Medical Flight', type: 'Flight', parentId: 49, commanderId: null, description: null, icon: null, sortOrder: 0, hulls: [{ assignmentId: 1, hull: hull(3, 'MERCY') }], withheld: 2 },
        ] },
        unplaced: { status: 'ok', count: 6 },
    };

    it('diagram=command reads the chain live: each group, a parent counting what is under it, kept private counted, the hulls in no group with Place them', async () => {
        h.diagram = 'command';
        h.answers = { fleet_command_diagram: groups };
        await show();
        expect(h.reads).toEqual(['fleet_command_diagram']);
        // Fleet at a glance (w6-fleet): the chain is the structure tree, the wing a node over its flight.
        const tree = screen.getByTestId('diagram-command');
        expect([...tree.querySelectorAll('[data-glance-group]')].map((p) => p.getAttribute('data-glance-key'))).toEqual(['g:49', 'g:50']);
        // Rescue Wing holds no hull itself; its flight holds MERCY and two kept private: the wing says its subtree, never "No hulls".
        const wing = tree.querySelector('[data-glance-key="g:49"]') as HTMLElement;
        expect(wing.querySelector('[data-glance-line]')?.textContent).toBe('1 group · 1 hull · 2 kept private');
        const medical = tree.querySelector('[data-glance-key="g:50"]') as HTMLElement;
        expect(medical.querySelector('[data-glance-line]')?.textContent).toBe('1 hull · 2 kept private · Medical');
        // Its model opens to the named hull, which opens the hull's record.
        fireEvent.click(within(medical).getByText('Cutlass Red'));
        fireEvent.click(within(medical).getByText('MERCY'));
        expect(h.openFleet).toHaveBeenCalledWith(null, 3);
        expect(screen.getByLabelText('What is in the chain of command').textContent).toContain('2 kept private');
        expect(screen.getByText('Not in this structure · 6 hulls')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /print/i })).toBeNull();
        expect(document.querySelector('[data-print-document]')).toBeNull();
        fireEvent.click(screen.getByTestId('reading-place-them'));
        expect(h.openFleet).toHaveBeenCalledWith('setup', null, { tab: 'groups' });
        cleanup();
        h.perms = new Set(['fleet:view']);
        await show();
        expect(screen.queryByTestId('reading-place-them')).toBeNull();
    });

    it('w6-fleet: a hull’s record and Back return each tree as it was left, focus on the hull’s row: a stored diagram and the live chain', async () => {
        h.perms = new Set(['fleet:view']);
        h.diagram = D1;
        h.answers = { fleet_diagram: record(), fleet_command_diagram: groups };
        const r = await show();
        // The shell puts the hull's record in the diagram's place (the page is gone), then Back draws the diagram again.
        const backFromHull = async (hullId: number) => {
            expect(h.openFleet).toHaveBeenLastCalledWith(null, hullId);
            h.hull = hullId;
            r.rerender(<FleetManagerView />);
            await settle();
            expect(screen.queryByRole('tree')).toBeNull();
            h.hull = null;
            r.rerender(<FleetManagerView />);
            await settle();
        };
        const model = (group: string) => document.querySelector(`[data-glance-key="${group}"] [data-glance-model]`) as HTMLElement;
        const mercy = () => screen.getByText('MERCY').closest('[role="treeitem"]');
        expect(model('e:e1').getAttribute('aria-expanded')).toBe('false');
        fireEvent.click(within(model('e:e1')).getByText('Cutlass Red'));
        fireEvent.click(screen.getByText('MERCY'));
        await backFromHull(3);
        expect(model('e:e1').getAttribute('aria-expanded')).toBe('true');
        expect(document.activeElement).toBe(mercy());
        // The live chain keeps its own.
        h.diagram = 'command';
        r.rerender(<FleetManagerView />);
        await settle();
        expect(model('g:50').getAttribute('aria-expanded')).toBe('false');
        fireEvent.click(within(model('g:50')).getByText('Cutlass Red'));
        fireEvent.click(screen.getByText('MERCY'));
        await backFromHull(3);
        expect(model('g:50').getAttribute('aria-expanded')).toBe('true');
        expect(document.activeElement).toBe(mercy());
    });

    it('diagram=berth&site= reads that site’s map; a site with no berth of ours is not found', async () => {
        h.diagram = 'berth:1';
        h.answers = { 'fleet_berth_diagram&site=1': { site: { id: 1, name: 'Area18', path: null }, berths: { status: 'ok', rows: [{ id: 101, name: 'Hangar A', maxSize: 'large', capacity: 2, storageOnly: false, hulls: [hull(1, 'ALBATROSS')] }] } } };
        await show();
        expect(h.reads).toEqual(['fleet_berth_diagram&site=1']);
        expect(within(screen.getByTestId('diagram-berth-map')).getByText('ALBATROSS')).toBeInTheDocument();
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Area18');
        expect(screen.queryByRole('button', { name: /print/i })).toBeNull();
        expect(document.querySelector('[data-print-document]')).toBeNull();
        cleanup();
        h.answers = { 'fleet_berth_diagram&site=1': 404 };
        await show();
        expect(screen.getByTestId('diagram-missing')).toHaveTextContent('Berth map not found.');
    });
});

describe('the library: the two live cards, and ⌘K’s New diagram', () => {
    const library = (live: unknown) => ({ diagrams: { status: 'ok', rows: [], next: null }, templates: [], live });

    it('page one shows the chain and a berth map per site, each opening its live diagram; a block not read says so', async () => {
        h.answers = { fleet_diagrams: library({ command: { status: 'ok', groups: 2, hulls: 3, withheld: 1 }, berthMaps: { status: 'ok', rows: [{ siteId: 1, name: 'Area18', berths: 2, hulls: 4 }] } }) };
        await show();
        const cmd = screen.getByTestId('diagram-card-command');
        expect(within(cmd).getByText('2 groups · 3 hulls · 1 kept private')).toBeInTheDocument();
        fireEvent.click(within(cmd).getByRole('button', { name: /Chain of command/ }));
        expect(h.openFleetDiagram).toHaveBeenCalledWith('command');
        const map = screen.getByTestId('diagram-card-berth-1');
        expect(within(map).getByText('2 berths · 4 hulls')).toBeInTheDocument();
        fireEvent.click(within(map).getByRole('button', { name: /Area18/ }));
        expect(h.openFleetDiagram).toHaveBeenLastCalledWith('berth:1');
        cleanup();
        h.answers = { fleet_diagrams: library({ command: { status: 'unavailable' }, berthMaps: { status: 'ok', rows: [] } }) };
        await show();
        expect(screen.queryByTestId('diagram-card-command')).toBeNull();
        expect(screen.getByText(/the chain of command/)).toBeInTheDocument();
        // ...with Try again, which reads page one again and draws what it gets.
        h.answers = { fleet_diagrams: library({ command: { status: 'ok', groups: 2, hulls: 3, withheld: 0 }, berthMaps: { status: 'ok', rows: [] } }) };
        const before = h.reads.filter((q) => q.startsWith('fleet_diagrams')).length;
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
        await waitFor(() => expect(screen.getByTestId('diagram-card-command')).toBeInTheDocument());
        expect(h.reads.filter((q) => q.startsWith('fleet_diagrams')).length).toBeGreaterThan(before);
    });

    it('⌘K’s New diagram opens the dialog once for fleet staff and is cleared; a fleet reader gets no dialog', async () => {
        h.fleetAct = 'new-diagram';
        h.answers = { fleet_diagrams: library(undefined) };
        await show();
        expect(screen.getByRole('dialog')).toBeInTheDocument();
        expect(h.clearFleetAct).toHaveBeenCalled();
        cleanup();
        h.perms = new Set(['fleet:view']);
        await show();
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(h.clearFleetAct).toHaveBeenCalled();
    });
});
