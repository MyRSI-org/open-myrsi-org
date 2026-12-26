import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, createEvent, act, within, cleanup } from '@testing-library/react';

// =============================================================================
// Groups as labelled areas, slots as tiles by their size; every gesture has a click and a keyboard path making the SAME
// call; a ship kept private is one tile that names nothing; a move is a compare-and-set on the cell seen and STALE shows
// the latest; fleet staff's controls are hidden from a fleet reader; presence is the heartbeat's editorIds alone; Book
// all's answer ship by ship; Make this the op's ORBAT only where the server would take it; a `{ diagramId }` signal reads
// only the open diagram again.
// =============================================================================

const OP = '6f1d2c3b-aaaa-4bbb-8ccc-ddddeeeeffff';
const D1 = '11111111-1111-4111-8111-111111111111';
const D2 = '22222222-2222-4222-8222-222222222222';
const STALE = 'Someone changed this a moment ago. Here is the latest.';

const h = vi.hoisted(() => ({
    perms: new Set<string>(['fleet:view', 'fleet:manage', 'operations:manage', 'operations:view']),
    record: null as unknown,
    reads: [] as string[],
    rpc: vi.fn(async (_action: string, _payload?: unknown) => ({}) as unknown),
    toast: vi.fn(),
    confirm: vi.fn(async (_o: unknown) => true),
    operations: [] as Array<Record<string, unknown>>,
    register: null as unknown,
    fmt: Object.assign((s?: string | null) => String(s ?? ''), { date: (s?: string | null) => String(s ?? ''), time: (s?: string | null) => String(s ?? ''), prefs: { timezone: 'UTC' } }),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 1, name: 'Jo Vance', organizationId: 'org-1', roleId: 3 }, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ rpcAction: h.rpc, orgMeta: { memberCount: 40, clientRoleId: 9, features: { fleet: { enabled: true } } }, refreshOperations: async () => undefined }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: 'Org' } }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ fleetPage: null, fleetHull: null, fleetQuery: {}, fleetDiagram: D1, openFleet: vi.fn(), openFleetDiagram: vi.fn(), replaceFleet: vi.fn(), viewOperationDetails: vi.fn() }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: h.confirm, addToast: h.toast }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({ operations: h.operations, operationsLoaded: true, operationsUnavailable: false }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: [], members: [], usersMeta: null }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (q: string) => {
            h.reads.push(q);
            if (q.startsWith('fleet_diagram&')) return h.record;
            if (q === 'fleet_groups') return { groups: { status: 'ok', rows: [{ id: 41, name: 'Wing 2', type: 'wing', parentId: null, commanderId: null, description: null, icon: null, sortOrder: 0, hulls: [] }] }, unplaced: { status: 'ok', count: 0 } };
            if (q === 'fleet_register' && h.register) return h.register;
            throw Object.assign(new Error('no'), { status: 500 });
        },
        getOperation: async () => null,
    },
}));

const { default: FleetManagerView } = await import('../components/views/fleet/FleetManagerView');

const ship = (name: string, manufacturer: string, size: string, crewMax: number | null) => ({ id: 10, name, manufacturer, role: null, career: null, size, crewMin: 1, crewMax, cargoCapacity: null, imageUrl: null });
const hull = (id: number, extra: Record<string, unknown> = {}) => ({
    id, ownerId: 2, owner: null, orgOwned: false, mine: false, ship: ship('Carrack', 'RSI', 'large', 4), name: 'ALBATROSS', claimLevel: 'pledged',
    condition: 'flyable', berthId: null, coverUntil: null, coverLti: false, lentOut: false, inStorage: false, isPrimary: false, capability: 'medical',
    size: 'large', archived: null, createdAt: null, ...extra,
});
const hullTile = (id: number, extra: Record<string, unknown> = {}, crew?: { memberIds: number[]; guests: number }) => ({ kind: 'hull', hull: hull(id, extra), reasons: [], ...(crew ? { crew } : {}) });
// The read sends a withheld ship as `{ kind: 'withheld' }`; the fixture smuggles a hull's facts in beside it, so a canvas
// that ever read through it would draw them.
const SMUGGLED = { kind: 'withheld', hull: { name: 'SECRET HULL', ship: { name: 'Idris', manufacturer: 'Aegis' }, size: 'capital', owner: { name: 'Owner Name' } }, wantSize: 'capital', wantCapability: 'escort' };

const record = (extra: Record<string, unknown> = {}) => ({
    id: D1, name: 'RUSTED CROWN task force', kind: 'formation', isTemplate: false, fromTemplate: null, updatedAt: new Date(Date.now() - 4 * 60_000).toISOString(),
    layout: {
        status: 'ok', withheld: 1,
        elements: [
            { id: 'e1', name: 'ALPHA', purpose: 'Search', col: 0, row: 0, cols: 8, rows: 4, sortOrder: 0, group: null, hollow: false },
            { id: 'e2', name: 'CHARLIE', purpose: 'Escort', col: 0, row: 5, cols: 6, rows: 2, sortOrder: 1, group: null, hollow: null },
        ],
        nodes: [
            { id: 'n2', elementId: 'e1', col: 3, row: 0, sortOrder: 1, tile: hullTile(2, { name: 'LONG WATCH', ship: ship('Terrapin', 'Anvil', 'small', 1), size: 'small', condition: 'needs_work' }, { memberIds: [4], guests: 0 }) },
            { id: 'n1', elementId: 'e1', col: 0, row: 0, sortOrder: 0, tile: hullTile(1, {}, { memberIds: [3], guests: 1 }) },
            { id: 'n4', elementId: 'e2', col: 0, row: 5, sortOrder: 0, tile: { kind: 'empty', wantSize: 'small', wantCapability: 'escort' } },
            { id: 'n5', elementId: 'e2', col: 2, row: 5, sortOrder: 1, tile: { kind: 'empty', wantSize: 'small', wantCapability: 'escort' } },
            { id: 'n3', elementId: 'e2', col: 4, row: 5, sortOrder: 2, tile: SMUGGLED },
            { id: 'n6', elementId: null, col: 10, row: 0, sortOrder: 0, tile: hullTile(6, { name: 'PISCES', ship: ship('C8R Pisces', 'Anvil', 'snub', null), size: 'snub', lentOut: true }) },
        ],
    },
    operation: { id: OP, name: 'RUSTED CROWN', status: 'Scheduled', scheduledStart: null, scheduledEnd: null },
    editors: { status: 'ok', ids: [99] },
    ...extra,
});

const settle = async () => { for (let i = 0; i < 10; i++) await act(async () => { await Promise.resolve(); }); };
/** The record opens At a glance; the canvas is fleet staff's Edit layout (w6-fleet), so staff switch to it first. */
const editLayout = () => Array.from(document.querySelectorAll('[role="radio"]')).find((b) => b.textContent === 'Edit layout') as HTMLElement | undefined;
async function show() {
    const r = render(<FleetManagerView />);
    await settle();
    const edit = editLayout();
    if (edit) { fireEvent.click(edit); await settle(); }
    return r;
}
const tileOf = (id: string) => document.querySelector(`[data-diagram-tile="${id}"]`) as HTMLElement;
const headOf = (id: string) => document.querySelector(`[data-diagram-group="${id}"] h3`) as HTMLElement;
const headButton = (id: string) => within(headOf(id)).getByRole('button');
const calls = (action: string) => h.rpc.mock.calls.filter(([a]) => a === action).map(([, p]) => p);
const inspector = () => document.querySelector('[data-inspector]') as HTMLElement | null;
const key = async (el: HTMLElement, k: string) => { await act(async () => { fireEvent.keyDown(el, { key: k }); }); await settle(); };
const click = async (el: HTMLElement) => { await act(async () => { fireEvent.click(el); }); await settle(); };
// jsdom has no DragEvent: the pointer's place is set on the event by hand.
const dragAt = (kind: 'dragStart' | 'dragOver' | 'drop', el: HTMLElement, x: number, y: number, dataTransfer: unknown) => {
    const ev = createEvent[kind](el, { dataTransfer });
    Object.defineProperty(ev, 'clientX', { value: x });
    Object.defineProperty(ev, 'clientY', { value: y });
    fireEvent(el, ev);
};
const close = async () => { await act(async () => { fireEvent.mouseDown(document.body); }); await settle(); };

beforeEach(() => {
    cleanup();
    h.perms = new Set(['fleet:view', 'fleet:manage', 'operations:manage', 'operations:view']);
    h.reads = [];
    h.record = record();
    h.rpc = vi.fn(async (a: string) => (a === 'fleet:diagram_heartbeat' ? { editorIds: [] } : {}));
    h.toast = vi.fn();
    h.confirm = vi.fn(async () => true);
    h.operations = [];
    h.register = null;
});
afterEach(() => { cleanup(); });

describe('1m: groups as labelled areas, slots as tiles by their size', () => {
    it('each group says its name, purpose and count; each ship its name, model and size, rung, state and crew', async () => {
        await show();
        expect(headOf('e1')).toHaveTextContent('ALPHA · Search · 3 of 5 crew');
        expect(headOf('e2')).toHaveTextContent('CHARLIE · Escort · 1 of 3 hulls');
        const albatross = tileOf('n1');
        expect(albatross).toHaveTextContent('ALBATROSS');
        expect(albatross).toHaveTextContent('RSI Carrack · Large');
        expect(albatross).toHaveTextContent('Pledge');
        expect(albatross).toHaveTextContent('Ready');
        expect(within(albatross).getByRole('img', { name: '2 of 4 crew' })).toBeInTheDocument();
        expect(albatross.style.getPropertyValue('--w')).toBe('3');
        expect(albatross.style.getPropertyValue('--h')).toBe('2');
        expect(tileOf('n2')).toHaveTextContent('Needs work');
        expect(tileOf('n6')).toHaveTextContent('On loan');
        expect(tileOf('n4')).toHaveTextContent('Escort · Small');
        // The hint says what its popover does (Put a ship in it), never a drop or an ask the canvas has no control for.
        expect(tileOf('n4')).toHaveTextContent('Put a ship in it');
        expect(tileOf('n4')).not.toHaveTextContent('Drop a ship or ask for one');
    });

    it('Tab walks the groups and their slots in sort order, the loose ones last', async () => {
        await show();
        const order = Array.from(document.querySelectorAll('[data-diagram-tile], [data-element-frame] h3 button'))
            .map((el) => el.getAttribute('data-diagram-tile') ?? el.closest('[data-diagram-group]')?.getAttribute('data-diagram-group'));
        expect(order).toEqual(['e1', 'n1', 'n2', 'e2', 'n4', 'n5', 'n3', 'n6']);
        expect(tileOf('n1').tagName).toBe('BUTTON');
    });
});

describe('a ship kept private is one tile that names nothing', () => {
    it('one cell, "Kept private", and no hull, model, size or owner anywhere on the canvas or in its inspector', async () => {
        await show();
        const kept = tileOf('n3');
        expect(kept.textContent).toBe('Kept private');
        expect(kept.style.getPropertyValue('--w')).toBe('1');
        expect(kept.style.getPropertyValue('--h')).toBe('1');
        await click(kept);
        expect(inspector()).toHaveAttribute('data-inspector', 'withheld');
        expect(within(inspector() as HTMLElement).queryByTestId('inspector-group')).toBeNull();
        for (const word of ['SECRET HULL', 'Idris', 'Aegis', 'Capital', 'Owner Name']) expect(document.body.textContent).not.toContain(word);
    });
});

describe('Every gesture has a click and a keyboard path, and both make the same call', () => {
    it('a move: the arrow key, the inspector\'s Move button, each on the cell seen (the next one that way it fits in)', async () => {
        await show();
        await key(tileOf('n1'), 'ArrowRight');
        await click(tileOf('n1'));
        await click(within(inspector() as HTMLElement).getByRole('button', { name: 'Move right' }));
        const moves = calls('fleet:move_node');
        expect(moves).toHaveLength(2);
        // ALBATROSS (3 by 2) at (0,0): columns 1 to 3 would cover LONG WATCH at column 3, so it goes to column 4.
        expect(moves[0]).toEqual({ nodeId: 'n1', col: 4, row: 0, expectedAt: { col: 0, row: 0 } });
        expect(moves[1]).toEqual(moves[0]);
    });

    it('in a one-row group a slot gets past its neighbours by key or by button, never only by a drag', async () => {
        const r = record();
        const l = r.layout as { elements: Array<{ id: string; rows: number }>; nodes: Array<{ id: string; col: number }> };
        (l.elements.find((e) => e.id === 'e2') as { rows: number }).rows = 1;
        (l.nodes.find((n) => n.id === 'n5') as { col: number }).col = 1;
        (l.nodes.find((n) => n.id === 'n3') as { col: number }).col = 2;
        h.record = r;
        await show();
        await key(tileOf('n4'), 'ArrowRight');
        await click(tileOf('n4'));
        await click(within(inspector() as HTMLElement).getByRole('button', { name: 'Move right' }));
        const moves = calls('fleet:move_node');
        expect(moves[0]).toEqual({ nodeId: 'n4', col: 3, row: 5, expectedAt: { col: 0, row: 5 } });
        expect(moves[1]).toEqual(moves[0]);
    });

    it('inspect: Enter and a click open the same inspector', async () => {
        await show();
        await key(tileOf('n1'), 'Enter');
        expect(inspector()).toHaveAttribute('data-inspector', 'hull');
        await close();
        expect(inspector()).toBeNull();
        await click(tileOf('n1'));
        expect(inspector()).toHaveAttribute('data-inspector', 'hull');
    });

    it('clear: Delete, or the inspector\'s Take the ship off / Remove the slot', async () => {
        await show();
        await key(tileOf('n1'), 'Delete');
        await click(tileOf('n1'));
        await click(screen.getByTestId('inspector-take-off'));
        await key(tileOf('n4'), 'Delete');
        await click(tileOf('n4'));
        await click(screen.getByTestId('inspector-remove'));
        expect(calls('fleet:clear_node')).toEqual([{ nodeId: 'n1' }, { nodeId: 'n1' }, { nodeId: 'n4', remove: true }, { nodeId: 'n4', remove: true }]);
    });

    it('a group: the arrow keys on its head, or its inspector\'s Move buttons; its command group in the inspector', async () => {
        await show();
        await key(headButton('e1'), 'ArrowDown');
        await click(headButton('e1'));
        await click(within(inspector() as HTMLElement).getByRole('button', { name: 'Move down' }));
        expect(calls('fleet:update_element')).toEqual([{ elementId: 'e1', col: 0, row: 1 }, { elementId: 'e1', col: 0, row: 1 }]);
        expect(h.reads).toContain('fleet_groups');
        await act(async () => { fireEvent.change(screen.getByTestId('inspector-command-group'), { target: { value: '41' } }); });
        await settle();
        expect(calls('fleet:update_element')).toHaveLength(2);
        await click(screen.getByTestId('inspector-command-group-set'));
        expect(calls('fleet:update_element')[2]).toEqual({ elementId: 'e1', fleetGroupId: 41 });
    });

    it('into another group: a drag, or the inspector\'s Group, each a move_node naming the group', async () => {
        await show();
        const wall = document.querySelector('.sf-dgrid-wall') as HTMLElement;
        // Cells drawn at 100 px (the wall's --dg-cw/--dg-rh); the wall fills its card, so its box (1500) is wider than its
        // 12 cells: the cell under the pointer is its offset over the cell size, never the box over the cells.
        wall.style.setProperty('--dg-cw', '100px');
        wall.style.setProperty('--dg-rh', '100px');
        wall.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1500, height: 800, right: 1500, bottom: 800, x: 0, y: 0, toJSON: () => ({}) });
        const dataTransfer = { setData: vi.fn(), effectAllowed: '' };
        await act(async () => { dragAt('dragStart', tileOf('n2'), 350, 50, dataTransfer); });
        await act(async () => { dragAt('dragOver', wall, 450, 650, dataTransfer); dragAt('drop', wall, 450, 650, dataTransfer); });
        await settle();
        await click(tileOf('n2'));
        await act(async () => { fireEvent.change(screen.getByTestId('inspector-group'), { target: { value: 'e2' } }); });
        await settle();
        expect(calls('fleet:move_node')).toHaveLength(1);
        await click(screen.getByTestId('inspector-group-move'));
        const moves = calls('fleet:move_node');
        expect(moves[0]).toEqual({ nodeId: 'n2', col: 4, row: 6, elementId: 'e2', expectedAt: { col: 3, row: 0 } });
        expect(moves[1]).toEqual({ nodeId: 'n2', col: 1, row: 5, elementId: 'e2', expectedAt: { col: 3, row: 0 } });
    });

    it('the inspector\'s pickers only choose (browsing one with the keys writes nothing); a button commits', async () => {
        h.register = { hulls: { status: 'ok', rows: [hull(22, { name: 'SMALL ONE', size: 'small', ship: ship('Aurora', 'RSI', 'small', 1) })] }, funnel: { status: 'unavailable' }, privateByCapability: { status: 'unavailable' } };
        await show();
        await click(tileOf('n5'));
        const pick = async (id: string, value: string) => { await act(async () => { fireEvent.change(screen.getByTestId(id), { target: { value } }); }); await settle(); };
        await pick('inspector-want-size', 'medium');
        await pick('inspector-want-role', 'medical');
        await pick('inspector-place', '22');
        expect(calls('fleet:set_node_want')).toEqual([]);
        expect(calls('fleet:place_node')).toEqual([]);
        expect(inspector()).toHaveAttribute('data-inspector', 'empty');
        await click(screen.getByTestId('inspector-want-set'));
        expect(calls('fleet:set_node_want')).toEqual([{ nodeId: 'n5', wantSize: 'medium', wantCapability: 'medical' }]);
        await click(screen.getByTestId('inspector-place-go'));
        expect(calls('fleet:place_node')).toEqual([{ nodeId: 'n5', userShipId: 22 }]);
    });

    it('Put a ship in it lists only the ships whose footprint fits at the slot\'s cell, inside its group, over no other slot', async () => {
        h.register = {
            hulls: { status: 'ok', rows: [
                hull(20, { name: 'BIG ONE', size: 'large' }),
                hull(21, { name: 'MID ONE', size: 'medium', ship: ship('Cutlass Red', 'Drake', 'medium', 2) }),
                hull(22, { name: 'SMALL ONE', size: 'small', ship: ship('Aurora', 'RSI', 'small', 1) }),
            ] },
            funnel: { status: 'unavailable' }, privateByCapability: { status: 'unavailable' },
        };
        await show();
        // The slot at (2,5) in CHARLIE (6 by 2): a large hull there covers (4,5), where a ship kept private sits.
        await click(tileOf('n5'));
        const options = [...(screen.getByTestId('inspector-place') as HTMLSelectElement).options].map((o) => o.textContent);
        expect(options).toEqual(['Put a ship in it', 'SMALL ONE · Small', 'MID ONE · Medium']);
    });
});

describe('a move is a compare-and-set on the cell seen: STALE in the server\'s words, then the latest', () => {
    it('the refusal is said as the server said it and the canvas reads and draws where the slot is now', async () => {
        h.rpc = vi.fn(async (a: string) => {
            if (a === 'fleet:move_node') {
                // Someone else moved it meanwhile.
                const latest = record();
                ((latest.layout as { nodes: Array<{ id: string; col: number }> }).nodes.find((n) => n.id === 'n1') as { col: number }).col = 5;
                h.record = latest;
                throw new Error(STALE);
            }
            return a === 'fleet:diagram_heartbeat' ? { editorIds: [] } : {};
        });
        await show();
        const before = h.reads.filter((q) => q.startsWith('fleet_diagram&')).length;
        await key(tileOf('n1'), 'ArrowRight');
        expect(h.toast).toHaveBeenCalledWith('That did not go through', null, '', expect.objectContaining({ variant: 'error', description: STALE }));
        expect(h.reads.filter((q) => q.startsWith('fleet_diagram&')).length).toBeGreaterThan(before);
        expect(tileOf('n1').style.getPropertyValue('--c')).toBe('5');
    });
});

describe('fleet staff only: a fleet reader sees the structure tree and no control (hidden, never greyed)', () => {
    it('no Edit layout, no canvas, no acts, no hint to drop a ship, no heartbeat: the tree alone', async () => {
        h.perms = new Set(['fleet:view']);
        await show();
        expect(editLayout()).toBeUndefined();
        expect(document.querySelector('[data-diagram-canvas]')).toBeNull();
        expect(document.querySelector('[role="tree"]')).not.toBeNull();
        expect(document.querySelector('[data-diagram-acts]')).toBeNull();
        expect(document.body.textContent).not.toContain('Put a ship in it');
        expect(h.rpc).not.toHaveBeenCalled();
    });
});

describe('presence: the heartbeat\'s editorIds and nothing else', () => {
    it('chips for the members the beat answered, not the read\'s list; end_edit on leaving', async () => {
        h.rpc = vi.fn(async (a: string) => (a === 'fleet:diagram_heartbeat' ? { editorIds: [7, 8] } : {}));
        const { unmount } = await show();
        expect(calls('fleet:diagram_heartbeat')).toEqual([{ diagramId: D1 }]);
        const row = document.querySelector('[data-diagram-presence="editors"]') as HTMLElement;
        expect(row.querySelectorAll('[data-member-chip]')).toHaveLength(2);
        unmount();
        await settle();
        expect(calls('fleet:diagram_end_edit')).toEqual([{ diagramId: D1 }]);
    });

    it('nothing while the tab is hidden; a failed beat is said, never an empty room', async () => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
        await show();
        expect(calls('fleet:diagram_heartbeat')).toHaveLength(0);
        expect(document.querySelector('[data-diagram-presence]')).toBeNull();
        delete (document as unknown as { visibilityState?: unknown }).visibilityState;
        cleanup();
        h.rpc = vi.fn(async (a: string) => { if (a === 'fleet:diagram_heartbeat') throw new Error('no'); return {}; });
        await show();
        expect(document.querySelector('[data-diagram-presence="failed"]')).toHaveTextContent("Couldn't check who else is editing.");
    });
});

describe('Book all: through the server, ship by ship', () => {
    it('booked, asked and refused in the writer\'s words, the ones kept private counted and never named', async () => {
        h.rpc = vi.fn(async (a: string) => {
            if (a === 'fleet:book_diagram') {
                return {
                    results: [
                        { nodeId: 'n1', userShipId: 1, outcome: 'booked' },
                        { nodeId: 'n2', userShipId: 2, outcome: 'asked' },
                        { nodeId: 'n6', userShipId: 6, outcome: 'refused', words: 'That ship is booked then.' },
                    ],
                    withheld: 1,
                };
            }
            return a === 'fleet:diagram_heartbeat' ? { editorIds: [] } : {};
        });
        await show();
        await click(screen.getByTestId('diagram-book-all'));
        expect(screen.getByTestId('diagram-book-all')).toHaveTextContent('Book all 3 ships');
        expect(calls('fleet:book_diagram')).toEqual([{ diagramId: D1 }]);
        const lines = Array.from(document.querySelectorAll('[data-book-result]')).map((li) => `${li.getAttribute('data-book-result')}: ${li.textContent}`);
        expect(lines).toEqual(['booked: ALBATROSS · Booked', 'asked: LONG WATCH · Asked of its owner', 'refused: PISCES · That ship is booked then.']);
        expect(document.querySelector('[data-book-withheld]')).toHaveTextContent('1 kept private was not booked.');
    });

    it('offered only on an operation this reader sees in full, before it closes', async () => {
        h.record = record({ operation: undefined });
        await show();
        expect(screen.queryByTestId('diagram-book-all')).toBeNull();
        cleanup();
        h.record = record({ operation: { id: OP, name: 'RUSTED CROWN', status: 'Concluded', scheduledStart: null, scheduledEnd: null } });
        await show();
        expect(screen.queryByTestId('diagram-book-all')).toBeNull();
    });
});

describe('Make this the op\'s ORBAT: only where the server would take it', () => {
    const OWN = { id: OP, name: 'RUSTED CROWN', ownerId: 1, status: 'Scheduled', scheduledStart: null };
    it('loose: for operations:manage, or the owner of an open operation; never a template; attach names the operation', async () => {
        h.record = record({ operation: undefined });
        await show();
        await click(screen.getByTestId('diagram-attach'));
        h.operations = [OWN];
        cleanup();
        await show();
        await click(screen.getByTestId('diagram-attach'));
        await act(async () => { fireEvent.change(screen.getByTestId('diagram-attach-operation'), { target: { value: OP } }); });
        await act(async () => { fireEvent.click(screen.getByTestId('diagram-attach-save')); });
        await settle();
        expect(calls('fleet:attach_diagram')).toEqual([{ diagramId: D1, operationId: OP }]);
        cleanup();
        h.perms = new Set(['fleet:view', 'fleet:manage']);
        await show();
        expect(screen.getByTestId('diagram-attach')).toBeInTheDocument();
        cleanup();
        h.operations = [{ ...OWN, ownerId: 5 }];
        await show();
        expect(screen.queryByTestId('diagram-attach')).toBeNull();
        cleanup();
        h.perms = new Set(['fleet:view', 'fleet:manage', 'operations:manage', 'operations:view']);
        h.record = record({ operation: undefined, isTemplate: true });
        await show();
        expect(screen.queryByTestId('diagram-attach')).toBeNull();
    });

    it('attached: no attach; Take it off for that operation\'s staff before it closes', async () => {
        await show();
        expect(screen.queryByTestId('diagram-attach')).toBeNull();
        await click(screen.getByTestId('diagram-detach'));
        expect(calls('fleet:attach_diagram')).toEqual([{ diagramId: D1, operationId: null }]);
        cleanup();
        h.perms = new Set(['fleet:view', 'fleet:manage']);
        await show();
        expect(screen.queryByTestId('diagram-detach')).toBeNull();
    });
});

describe('realtime: a `{ diagramId }` signal reads only the open diagram again', () => {
    it('its own and an id-less hull signal read it again; another diagram\'s does not', async () => {
        await show();
        const n = () => h.reads.filter((q) => q.startsWith('fleet_diagram&')).length;
        const fire = async (detail: unknown) => { await act(async () => { window.dispatchEvent(new CustomEvent('app:realtime:fleet-update', { detail })); }); await settle(); };
        const start = n();
        await fire({ diagramId: D2 });
        expect(n()).toBe(start);
        await fire({ diagramId: D1 });
        expect(n()).toBe(start + 1);
        await fire({ userShipId: 6 });
        expect(n()).toBe(start + 2);
        // The relay's trailing call names nothing: a suppressed signal was perhaps this diagram's.
        await fire({});
        expect(n()).toBe(start + 3);
    });
});
