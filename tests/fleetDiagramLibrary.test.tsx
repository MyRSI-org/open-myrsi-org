import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, within, cleanup } from '@testing-library/react';

// =============================================================================
// Fleet › Diagrams, the library; the stored diagrams and the org's templates as cards with their kind, hulls, empty slots
// and hulls kept private (counted, never named), the operation only where the read names it; keyset pages of the server's
// 25 walked by the Pager; New diagram (Blank, From a template, From an operation's ORBAT) and each card's Rename, Save as
// template and Archive for fleet staff only (hidden, never greyed); a failed read is Unavailable in words, never 0 or an
// empty library; the server's refusal in its own words.
// =============================================================================

const OP = '6f1d2c3b-aaaa-4bbb-8ccc-ddddeeeeffff';
const D1 = '11111111-1111-4111-8111-111111111111';
const D2 = '22222222-2222-4222-8222-222222222222';
const T1 = '33333333-3333-4333-8333-333333333333';

const h = vi.hoisted(() => ({
    perms: new Set<string>(['fleet:view', 'fleet:manage', 'operations:view']),
    library: (_cursor: string | null): unknown => null,
    diagram: null as string | null,
    record: null as unknown,
    reads: [] as string[],
    rpc: vi.fn(async (_action: string, _payload?: unknown) => ({}) as unknown),
    toast: vi.fn(),
    confirm: vi.fn(async (_o: unknown) => true),
    openFleet: vi.fn(),
    openFleetDiagram: vi.fn(),
    replaceFleet: vi.fn(),
    operations: [] as Array<Record<string, unknown>>,
    opsLoaded: true,
    refreshOperations: vi.fn(async (): Promise<unknown> => undefined),
    fmt: Object.assign((s?: string | null) => String(s ?? ''), { date: (s?: string | null) => String(s ?? ''), time: (s?: string | null) => String(s ?? ''), prefs: { timezone: 'UTC' } }),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 1, name: 'Jo Vance', organizationId: 'org-1', roleId: 3 }, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ rpcAction: h.rpc, orgMeta: { memberCount: 40, clientRoleId: 9, features: { fleet: { enabled: true } } }, refreshOperations: h.refreshOperations }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: 'Org' } }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ fleetPage: h.diagram ? null : 'diagrams', fleetHull: null, fleetQuery: {}, fleetDiagram: h.diagram, openFleet: h.openFleet, openFleetDiagram: h.openFleetDiagram, replaceFleet: h.replaceFleet, viewOperationDetails: vi.fn() }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: h.confirm, addToast: h.toast }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({ operations: h.operations, operationsLoaded: h.opsLoaded, operationsUnavailable: false }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: [], members: [], usersMeta: null }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (q: string) => {
            h.reads.push(q);
            const [subset, ...rest] = q.split('&');
            if (subset === 'fleet_diagram') {
                if (h.record === 404) throw Object.assign(new Error('Diagram not found'), { status: 404 });
                return h.record;
            }
            if (subset !== 'fleet_diagrams') throw Object.assign(new Error('no'), { status: 500 });
            const cursor = new URLSearchParams(rest.join('&')).get('cursor');
            const v = h.library(cursor);
            if (v === 500) throw Object.assign(new Error('no'), { status: 500 });
            return v;
        },
        getOperation: async () => null,
    },
}));

const { default: FleetManagerView } = await import('../components/views/fleet/FleetManagerView');

const card = (id: string, extra: Record<string, unknown> = {}) => ({
    id, name: `Diagram ${id.slice(0, 2)}`, kind: 'formation', isTemplate: false, fromTemplate: null, updatedAt: '2026-10-30T12:00:00.000Z',
    ships: 0, slots: 0, withheld: 0, ...extra,
});
const PRODUCTS = [{ key: 'convoy_order', name: 'Convoy order', kind: 'formation', groups: 3, slots: 11 }];
const page = (rows: unknown[], next: string | null = null, templates: unknown = PRODUCTS) => ({ diagrams: { status: 'ok', rows, next }, ...(templates ? { templates } : {}) });

const settle = async () => { for (let i = 0; i < 10; i++) await act(async () => { await Promise.resolve(); }); };
async function show() { render(<FleetManagerView />); await settle(); }
/** w6-fleet: a record opens At a glance; fleet staff switch to Edit layout for the canvas and its acts. */
async function editLayout() {
    const edit = Array.from(document.querySelectorAll('[role="radio"]')).find((b) => b.textContent === 'Edit layout') as HTMLElement;
    fireEvent.click(edit);
    await settle();
}
const cardOf = (id: string) => screen.getByTestId(`diagram-card-${id}`);
const meta = () => document.querySelector('[data-module-meta]')?.textContent ?? null;

beforeEach(() => {
    cleanup();
    h.perms = new Set(['fleet:view', 'fleet:manage', 'operations:view']);
    h.reads = [];
    h.rpc = vi.fn(async () => ({}));
    h.toast = vi.fn();
    h.confirm = vi.fn(async () => true);
    h.openFleetDiagram = vi.fn();
    h.operations = [];
    h.opsLoaded = true;
    h.refreshOperations.mockReset().mockResolvedValue(undefined);
    h.diagram = null;
    h.record = null;
    h.openFleet = vi.fn();
    h.library = () => page([
        card(D1, { name: 'RUSTED CROWN task force', ships: 9, slots: 2, withheld: 1, operation: { id: OP, name: 'RUSTED CROWN' } }),
        card(D2, { name: 'Home defence', kind: 'task', ships: 0, slots: 0, withheld: 0 }),
        card(T1, { name: 'Salvage screen', isTemplate: true, kind: 'task', slots: 5 }),
    ]);
});

describe('the cards: kind, counts, kept private, the operation where the read names it', () => {
    it('each card says its kind and what is on it, in words', async () => {
        await show();
        expect(screen.getByTestId('fleet-view')).toHaveAttribute('data-fleet-current', 'diagrams');
        expect(within(cardOf(D1)).getByText('Formation')).toBeInTheDocument();
        expect(within(cardOf(D1)).getByText('9 hulls · 2 empty slots · 1 kept private · attached to RUSTED CROWN')).toBeInTheDocument();
        expect(cardOf(D1)).toHaveAttribute('data-lit', 'true');
        expect(within(cardOf(D2)).getByText('Task')).toBeInTheDocument();
        expect(within(cardOf(D2)).getByText('Nothing on it yet')).toBeInTheDocument();
        expect(cardOf(D2)).not.toHaveAttribute('data-lit');
        expect(within(cardOf(T1)).getByText('Template · Task')).toBeInTheDocument();
        expect(within(cardOf(T1)).getByText('5 empty slots')).toBeInTheDocument();
    });

    it('a hull kept private is counted and drawn as a plain mark, never named; the card says nothing of an operation the read does not name', async () => {
        h.library = () => page([card(D1, { name: 'Escort wing', ships: 1, withheld: 2 })]);
        await show();
        const c = cardOf(D1);
        expect(within(c).getByText('1 hull · 2 kept private')).toBeInTheDocument();
        expect(c.querySelectorAll('[data-mark="kept"]')).toHaveLength(2);
        expect(c.querySelectorAll('[data-mark="ship"]')).toHaveLength(1);
        expect(c.querySelector('[data-diagram-picture]')).toHaveAttribute('aria-hidden', 'true');
        expect(c.textContent).not.toMatch(/attached/);
        expect(c).not.toHaveAttribute('data-lit');
    });

    it('a card opens its diagram from its name', async () => {
        await show();
        fireEvent.click(within(cardOf(D2)).getByRole('button', { name: 'Home defence' }));
        expect(h.openFleetDiagram).toHaveBeenCalledWith(D2);
    });

    it('the header says how many are saved and attached when the whole library is on the page', async () => {
        await show();
        expect(meta()).toBe('3 saved · 1 attached');
        expect(screen.getByRole('navigation', { name: 'Diagram pages' }).textContent).toMatch(/3 diagrams · One page/);
    });
});

describe('fleet staff only: New diagram and each card\'s acts (hidden, never greyed)', () => {
    it('a fleet reader without fleet:manage sees the cards and no control at all', async () => {
        h.perms = new Set(['fleet:view']);
        await show();
        expect(cardOf(D1)).toBeInTheDocument();
        expect(screen.queryByTestId('diagram-new')).toBeNull();
        expect(document.querySelectorAll('[data-diagram-acts]')).toHaveLength(0);
        expect(screen.queryByRole('button', { name: /Rename|Archive|Save as template|Use it/ })).toBeNull();
        expect(document.querySelectorAll('[aria-disabled="true"], button:disabled')).toHaveLength(0);
    });

    it('fleet staff get New diagram, and Rename, Save as template and Archive on a diagram; a template has Use it and no Save as template', async () => {
        await show();
        expect(screen.getByTestId('diagram-new')).toBeInTheDocument();
        const acts = (id: string) => Array.from(cardOf(id).querySelectorAll('[data-diagram-act]')).map((b) => b.getAttribute('data-diagram-act'));
        expect(acts(D1)).toEqual(['rename', 'template', 'archive']);
        expect(acts(T1)).toEqual(['use', 'rename', 'archive']);
    });

    it('without fleet:view (and so no fleet:manage) the page is not drawn at all', async () => {
        h.perms = new Set(['fleet:manage_own']);
        await show();
        expect(screen.queryByTestId('fleet-page-diagrams')).toBeNull();
        expect(h.reads.some((q) => q.startsWith('fleet_diagrams'))).toBe(false);
    });
});

describe('New diagram: the three starts, each through fleet:create_diagram', () => {
    const open = async () => { fireEvent.click(screen.getByTestId('diagram-new')); await settle(); };
    const starts = () => Array.from(screen.getByTestId('new-diagram').querySelectorAll('input[name="diagram-start"]')).map((r) => r.closest('label')?.textContent?.trim());
    const name = (v: string) => fireEvent.change(screen.getByTestId('diagram-name'), { target: { value: v } });
    const create = async () => { await act(async () => { fireEvent.click(screen.getByTestId('diagram-create')); }); await settle(); };

    it('offers Blank, From a template and From an operation\'s ORBAT; the last only to an operations reader', async () => {
        await show();
        await open();
        expect(starts()).toEqual(['Blank', 'From a template', "From an operation's ORBAT"]);
        cleanup();
        h.perms = new Set(['fleet:view', 'fleet:manage']);
        await show();
        await open();
        expect(starts()).toEqual(['Blank', 'From a template']);
    });

    it('Blank sends its name and kind, then opens the new diagram', async () => {
        h.rpc = vi.fn(async () => ({ diagramId: D2, leftOut: 0 }));
        await show();
        await open();
        name('Night patrol');
        fireEvent.click(within(screen.getByTestId('diagram-kind')).getByRole('radio', { name: 'Task' }));
        await create();
        expect(h.rpc).toHaveBeenCalledWith('fleet:create_diagram', { name: 'Night patrol', from: 'blank', kind: 'task' });
        expect(h.openFleetDiagram).toHaveBeenCalledWith(D2);
        expect(h.toast).toHaveBeenCalledWith('Created.', null, '', { variant: 'success' });
    });

    it('From a template lists the product set and the org\'s own, takes the template\'s name and sends no kind', async () => {
        h.rpc = vi.fn(async () => ({ diagramId: D2, leftOut: 0 }));
        await show();
        await open();
        fireEvent.click(within(screen.getByTestId('new-diagram')).getByRole('radio', { name: 'From a template' }));
        const select = screen.getByTestId('diagram-template') as HTMLSelectElement;
        expect(Array.from(select.querySelectorAll('optgroup')).map((g) => g.label)).toEqual(['Ready to fill', "Your org's"]);
        expect(Array.from(select.options).map((o) => o.value)).toEqual(['', 'template:convoy_order', `diagram:${T1}`]);
        fireEvent.change(select, { target: { value: 'template:convoy_order' } });
        expect((screen.getByTestId('diagram-name') as HTMLInputElement).value).toBe('Convoy order');
        expect(screen.queryByTestId('diagram-kind')).toBeNull();
        await create();
        expect(h.rpc).toHaveBeenCalledWith('fleet:create_diagram', { name: 'Convoy order', from: 'template:convoy_order' });
    });

    it('a template\'s Use it opens New diagram on that template', async () => {
        await show();
        fireEvent.click(within(cardOf(T1)).getByRole('button', { name: 'Use it' }));
        await settle();
        expect((screen.getByTestId('diagram-template') as HTMLSelectElement).value).toBe(`diagram:${T1}`);
    });

    it('From an operation\'s ORBAT lists the operations before they close, and says what was left out in words', async () => {
        h.operations = [
            { id: OP, name: 'RUSTED CROWN', status: 'Scheduled', scheduledStart: '2026-11-02T19:00:00.000Z' },
            { id: '7f1d2c3b-aaaa-4bbb-8ccc-ddddeeeeffff', name: 'OLD NEWS', status: 'Concluded', scheduledStart: '2026-10-01T19:00:00.000Z' },
            // A PIN stub (withheld: 'code') names nothing and the server refuses it: never offered, though it is soonest.
            { id: '8f1d2c3b-aaaa-4bbb-8ccc-ddddeeeeffff', name: '', status: 'Scheduled', scheduledStart: '2026-10-31T19:00:00.000Z', withheld: 'code' },
        ];
        h.rpc = vi.fn(async () => ({ diagramId: D2, leftOut: 2 }));
        await show();
        await open();
        fireEvent.click(within(screen.getByTestId('new-diagram')).getByRole('radio', { name: "From an operation's ORBAT" }));
        const select = screen.getByTestId('diagram-operation') as HTMLSelectElement;
        expect(Array.from(select.options).map((o) => o.textContent)).toEqual(['Pick an operation', 'RUSTED CROWN']);
        fireEvent.change(select, { target: { value: OP } });
        expect((screen.getByTestId('diagram-name') as HTMLInputElement).value).toBe('RUSTED CROWN');
        await create();
        expect(h.rpc).toHaveBeenCalledWith('fleet:create_diagram', { name: 'RUSTED CROWN', from: `operation:${OP}`, kind: 'formation' });
        expect(h.toast).toHaveBeenCalledWith('Created. 2 ships were left out: no model, or no size the catalogue knows.', null, '', { variant: 'success' });
    });

    it('From an operation\'s ORBAT: a read that brings nothing ends the wait in words, Try again waits and asks again; a withheld list is not offered', async () => {
        h.operations = [];
        h.opsLoaded = false;
        let end: (v?: unknown) => void = () => undefined;
        h.refreshOperations.mockImplementation(() => new Promise((res) => { end = res; }));
        await show();
        await open();
        const dialog = screen.getByTestId('new-diagram');
        fireEvent.click(within(dialog).getByRole('radio', { name: "From an operation's ORBAT" }));
        expect(within(dialog).getByRole('status', { name: 'Loading the operations' })).toBeInTheDocument();
        await act(async () => { end(); });
        expect(dialog).toHaveTextContent("Couldn't read the operations.");
        expect(screen.queryByTestId('diagram-no-ops')).toBeNull();
        fireEvent.click(within(dialog).getByRole('button', { name: 'Try again' }));
        expect(within(dialog).getByRole('status', { name: 'Loading the operations' })).toBeInTheDocument();
        expect(h.refreshOperations).toHaveBeenCalledTimes(2);
        await act(async () => { end(); });
        cleanup();
        h.perms = new Set(['fleet:view', 'fleet:manage', 'operations:manage']);
        await show();
        await open();
        expect(starts()).toEqual(['Blank', 'From a template']);
    });

    it('a refusal is said in the server\'s own words and opens nothing', async () => {
        h.rpc = vi.fn(async () => { throw new Error('The org has 200 diagrams, the most. Archive one first.'); });
        await show();
        await open();
        name('One too many');
        await create();
        expect(h.toast).toHaveBeenCalledWith('That did not go through', null, '', { variant: 'error', description: 'The org has 200 diagrams, the most. Archive one first.' });
        expect(h.openFleetDiagram).not.toHaveBeenCalled();
    });
});

describe('Rename, Save as template and Archive', () => {
    it('Rename sends the new name; Save as template says what it left out', async () => {
        h.rpc = vi.fn(async (action: string) => (action === 'fleet:save_template' ? { diagramId: T1, leftOut: 1 } : { diagramId: D1, name: 'x' }));
        await show();
        fireEvent.click(within(cardOf(D1)).getByRole('button', { name: 'Rename' }));
        fireEvent.change(screen.getByTestId('diagram-rename-name'), { target: { value: 'Crown escort' } });
        await act(async () => { fireEvent.click(screen.getByTestId('diagram-rename-save')); });
        await settle();
        expect(h.rpc).toHaveBeenCalledWith('fleet:rename_diagram', { diagramId: D1, name: 'Crown escort' });
        fireEvent.click(within(cardOf(D1)).getByRole('button', { name: 'Save as template' }));
        await act(async () => { fireEvent.click(screen.getByTestId('diagram-template-save')); });
        await settle();
        expect(h.rpc).toHaveBeenCalledWith('fleet:save_template', { diagramId: D1, name: 'RUSTED CROWN task force' });
        expect(h.toast).toHaveBeenCalledWith('Saved as a template. 1 hull kept private was left out.', null, '', { variant: 'success' });
    });

    it('Archive asks in its own words (for good; the operation loses its ORBAT), then archives', async () => {
        h.rpc = vi.fn(async () => ({ archived: true }));
        await show();
        await act(async () => { fireEvent.click(within(cardOf(D1)).getByRole('button', { name: 'Archive' })); });
        await settle();
        expect(h.confirm).toHaveBeenCalledWith({ title: 'Archive RUSTED CROWN task force?', message: 'It leaves the library for good, and RUSTED CROWN loses its ORBAT.', confirmText: 'Archive', variant: 'danger' });
        expect(h.rpc).toHaveBeenCalledWith('fleet:archive_diagram', { diagramId: D1 });
    });

    it('Archive answered No archives nothing', async () => {
        h.confirm = vi.fn(async () => false);
        await show();
        await act(async () => { fireEvent.click(within(cardOf(D2)).getByRole('button', { name: 'Archive' })); });
        await settle();
        expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ message: 'It leaves the library for good.' }));
        expect(h.rpc).not.toHaveBeenCalled();
    });
});

describe('Unavailable in words, never 0; empty only on a success', () => {
    it('a read that failed says so, with Try again; no count, no empty library', async () => {
        h.library = () => 500;
        await show();
        expect(screen.getByText("Couldn't read the diagrams.")).toBeInTheDocument();
        expect(screen.queryByTestId('diagrams-empty')).toBeNull();
        expect(screen.queryByRole('navigation', { name: 'Diagram pages' })).toBeNull();
        expect(meta()).toBeNull();
        expect(document.body.textContent).not.toMatch(/\b0 saved|0 diagrams/);
    });

    it('a block the server could not read is the same Unavailable', async () => {
        h.library = () => ({ diagrams: { status: 'unavailable' } });
        await show();
        expect(screen.getByText("Couldn't read the diagrams.")).toBeInTheDocument();
        expect(screen.queryByTestId('diagrams-empty')).toBeNull();
    });

    it('a card whose count is not a number refuses the page whole, never a zero', async () => {
        h.library = () => page([card(D1, { withheld: null })]);
        await show();
        expect(screen.getByText("Couldn't read the diagrams.")).toBeInTheDocument();
        expect(screen.queryByTestId(`diagram-card-${D1}`)).toBeNull();
    });

    it('"No diagrams yet" only when the read came back empty with nothing further', async () => {
        h.library = () => page([]);
        await show();
        expect(screen.getByTestId('diagrams-empty')).toHaveTextContent('No diagrams yet.');
        expect(meta()).toBe('0 saved');
        cleanup();
        // A first page the server thinned to nothing (each card on an operation this reader does not read) still has more.
        h.library = (cursor) => (cursor === null ? page([], `2026-10-30T12:00:00.000Z|${D1}`) : page([card(D2)], null));
        await show();
        expect(screen.queryByTestId('diagrams-empty')).toBeNull();
        expect(meta()).toBeNull();
    });
});

describe('paging: the server\'s keyset, walked by the Pager', () => {
    it('Older reads the page after the cursor; Newer steps back without a read; no total is claimed while more follow', async () => {
        const rowsA = Array.from({ length: 25 }, (_, i) => card(`${String(i).padStart(8, '0')}-1111-4111-8111-111111111111`));
        h.library = (cursor) => (cursor === null ? page(rowsA, `2026-10-30T12:00:00.000Z|${D1}`) : page([card(D2, { name: 'The last one' })], null));
        await show();
        const pager = screen.getByRole('navigation', { name: 'Diagram pages' });
        expect(pager.textContent).toMatch(/Page 1/);
        expect(pager.textContent).not.toMatch(/diagrams ·/);
        expect(meta()).toBeNull();
        // New diagram rides page 1 only.
        expect(screen.getByTestId('diagram-new')).toBeInTheDocument();
        await act(async () => { fireEvent.click(within(pager).getByRole('button', { name: /Older/ })); });
        await settle();
        expect(h.reads.at(-1)).toBe(`fleet_diagrams&cursor=${encodeURIComponent(`2026-10-30T12:00:00.000Z|${D1}`)}`);
        expect(screen.getByTestId(`diagram-card-${D2}`)).toBeInTheDocument();
        expect(screen.queryByTestId('diagram-new')).toBeNull();
        const reads = h.reads.length;
        await act(async () => { fireEvent.click(within(screen.getByRole('navigation', { name: 'Diagram pages' })).getByRole('button', { name: /Newer/ })); });
        await settle();
        expect(h.reads.length).toBe(reads);
        expect(screen.getAllByTestId(/^diagram-card-/)).toHaveLength(25);
    });
});

describe('a diagram’s record: the crumbs, Saved, and the staff’s Rename, Save as template and Archive', () => {
    const record = (extra: Record<string, unknown> = {}) => ({
        id: D1, name: 'RUSTED CROWN task force', kind: 'formation', isTemplate: false, fromTemplate: null, updatedAt: new Date(Date.now() - 4 * 60_000).toISOString(),
        layout: { status: 'ok', withheld: 1, elements: [{ id: 'e1', name: 'ALPHA', purpose: 'Search', col: 0, row: 0, cols: 8, rows: 4, sortOrder: 0, group: null, hollow: null }],
            nodes: [
                { id: 'n1', elementId: 'e1', col: 0, row: 0, sortOrder: 0, tile: { kind: 'empty', wantSize: 'small', wantCapability: 'escort' } },
                { id: 'n2', elementId: 'e1', col: 2, row: 0, sortOrder: 1, tile: { kind: 'withheld' } },
            ] },
        operation: { id: OP, name: 'RUSTED CROWN', status: 'Scheduled', scheduledStart: null, scheduledEnd: null },
        ...extra,
    });
    const acts = () => ['diagram-rename', 'diagram-save-template', 'diagram-archive'].filter((id) => screen.queryByTestId(id));

    it('reads its own record; Fleet › Diagrams › its name; Saved 4 min ago; its groups on the canvas, kept private named by nothing', async () => {
        h.diagram = D1;
        h.record = record();
        await show();
        expect(h.reads).toContain(`fleet_diagram&id=${D1}`);
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('RUSTED CROWN task force');
        expect(within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getAllByRole('button').map((b) => b.textContent).filter(Boolean)).toEqual(['Fleet', 'Diagrams']);
        expect(screen.getByText('Saved 4 min ago')).toBeInTheDocument();
        expect(screen.getByText('Attached to RUSTED CROWN')).toBeInTheDocument();
        // At a glance first (w6-fleet): the structure tree; then Edit layout, the canvas.
        expect(screen.getByRole('tree')).toBeInTheDocument();
        await editLayout();
        // The canvas (builder 2): the group's head says its count; the ship kept private is one tile that names nothing.
        expect(document.querySelector('[data-diagram-group="e1"] h3')).toHaveTextContent('ALPHA · Search · 1 of 2 hulls');
        expect(document.querySelector('[data-diagram-tile="n2"]')?.textContent).toBe('Kept private');
    });

    it('fleet staff get Rename, Save as template and Archive; a fleet reader gets none; a template has no Save as template', async () => {
        h.diagram = D1;
        h.record = record();
        await show();
        // At a glance is read-only (w6-fleet): Rename and Save as template are fleet staff's Edit layout.
        expect(acts()).toEqual(['diagram-archive']);
        expect(screen.queryByRole('textbox', { name: /Name/ })).toBeNull();
        await editLayout();
        expect(acts()).toEqual(['diagram-rename', 'diagram-save-template', 'diagram-archive']);
        cleanup();
        h.perms = new Set(['fleet:view']);
        await show();
        expect(acts()).toEqual([]);
        cleanup();
        h.perms = new Set(['fleet:view', 'fleet:manage']);
        h.record = record({ isTemplate: true });
        await show();
        await editLayout();
        expect(acts()).toEqual(['diagram-rename', 'diagram-archive']);
    });

    it('Its name is edited in place and saves on leaving the field; a blank one is said on the line and never sent', async () => {
        h.diagram = D1;
        h.record = record();
        h.rpc = vi.fn(async () => ({ diagramId: D1, name: 'Crown escort' }));
        const renames = () => h.rpc.mock.calls.filter((c: unknown[]) => c[0] === 'fleet:rename_diagram').length;
        await show();
        await editLayout();
        expect(screen.queryByRole('button', { name: 'Rename' })).toBeNull();
        const name = within(screen.getByTestId('diagram-rename')).getByRole('textbox', { name: /Name/ });
        fireEvent.change(name, { target: { value: '   ' } });
        await act(async () => { fireEvent.blur(name); });
        await settle();
        expect(renames()).toBe(0);
        expect(within(screen.getByTestId('diagram-rename')).getByRole('alert')).toHaveTextContent('Name it in 1 to 60 characters.');
        fireEvent.change(name, { target: { value: 'Crown escort' } });
        await act(async () => { fireEvent.blur(name); });
        await settle();
        expect(renames()).toBe(1);
        expect(h.rpc).toHaveBeenCalledWith('fleet:rename_diagram', { diagramId: D1, name: 'Crown escort' });
        expect(h.toast.mock.calls).toEqual([]);
    });

    it('w6-fleet: the switch keeps its place and the tree its layout: Edit layout and back returns to what was open', async () => {
        h.diagram = D1;
        h.record = record();
        await show();
        const radio = (label: string) => Array.from(document.querySelectorAll('[role="radio"]')).find((b) => b.textContent === label) as HTMLElement;
        const body = document.querySelector('[data-diagram-body]') as HTMLElement;
        const head = () => radio('At a glance').closest('[data-diagram-head]') as HTMLElement;
        // One row in both modes, the body's first, with the switch first in it: nothing is drawn above it either way.
        const switchFirst = () => {
            expect(body.firstElementChild).toBe(head());
            expect(head().firstElementChild?.contains(radio('At a glance'))).toBe(true);
        };
        switchFirst();
        const alpha = () => document.querySelector('[data-glance-key="e:e1"]') as HTMLElement;
        expect(alpha().getAttribute('aria-expanded')).toBe('true');
        fireEvent.click(screen.getByText('ALPHA'));
        expect(alpha().getAttribute('aria-expanded')).toBe('false');
        await editLayout();
        switchFirst();
        expect(within(head()).getByTestId('diagram-rename')).toBeInTheDocument();
        expect(screen.queryByRole('tree')).toBeNull();
        fireEvent.click(radio('At a glance'));
        await settle();
        switchFirst();
        expect(alpha().getAttribute('aria-expanded')).toBe('false');
    });

    it('archived, it goes back to the library; the read’s ONE 404 is one line', async () => {
        h.diagram = D1;
        h.record = record();
        h.rpc = vi.fn(async () => ({ archived: true }));
        await show();
        await act(async () => { fireEvent.click(screen.getByTestId('diagram-archive')); });
        await settle();
        expect(h.rpc).toHaveBeenCalledWith('fleet:archive_diagram', { diagramId: D1 });
        expect(h.openFleet).toHaveBeenCalledWith('diagrams', null);
        cleanup();
        h.record = 404;
        await show();
        expect(screen.getByTestId('diagram-missing')).toHaveTextContent('Diagram not found.');
        expect(acts()).toEqual([]);
    });
});
