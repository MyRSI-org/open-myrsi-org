import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/react';
import { OperationStatus, type HydratedOperation, type OperationCommandNode } from '../types';
import { abilitiesOf } from '../components/views/operations/shell/shellModel';
import { commandRightsOf, commandTreeLayout } from '../components/views/operations/plan/commandModel';
import { closed, lantern, thresher } from './fixtures/opShellFixtures';

// =============================================================================
// C · Command & Signal: the command list and its tree (#37 returns), command reassigned while live (#65 returns,
// each change a log line on the server), the signal side, the board under it.
// =============================================================================

const h = vi.hoisted(() => ({
    perms: new Set<string>(['operations:view']),
    features: {} as Record<string, unknown>,
    starComms: null as null | { configured: boolean },
    rpc: vi.fn(async () => null as unknown),
}));

// The discard question (useDiscardQuestion) asks through useNotification's confirm.
vi.mock('../contexts/NotificationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NotificationContext')>()), useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 1, organizationId: 'org-1' }, hasPermission: (p: string) => h.perms.has(p) }),
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc, orgMeta: { features: h.features } }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ starCommsConfig: h.starComms, radioConfig: null, discordConfig: null }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({ updateOperationDetails: vi.fn(async () => undefined) }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ units: [{ id: 5, name: 'SAR Wing' }, { id: 6, name: 'Escort Wing' }], members: [] }) }));
vi.mock('../components/views/operations/OpRadioPanel', () => ({ default: () => <div data-testid="op-radio-mock" /> }));
vi.mock('../components/views/operations/board/TacticalBoard', () => ({ default: ({ canManage }: { canManage: boolean }) => <div data-testid="tactical-board" data-manage={canManage ? 'yes' : 'no'} /> }));
vi.mock('../components/views/tools/StarCommsNetsPanel', () => ({ default: () => <div data-testid="starcomms-panel" /> }));

const { CommandSection } = await import('../components/views/operations/plan/CommandSection');

const node = (id: number, label: string, nodeType: OperationCommandNode['nodeType'], parentId: number | null, extra: Partial<OperationCommandNode> = {}): OperationCommandNode => ({
    id, operationId: 'op', label, nodeType, parentId: parentId ?? undefined, posX: 0, posY: 0, sortOrder: id, createdAt: '2026-09-14T12:00:00.000Z', ...extra,
}) as OperationCommandNode;
const NODES: OperationCommandNode[] = [
    node(1, 'Op command', 'command', null, { assignedUserId: 1, assignedUser: { id: 1, name: 'Rhea Voss' } as never }),
    node(2, 'SAR element', 'unit', 1),
    node(3, 'Sweep 1', 'position', 2, { assignedUserId: 3, assignedUser: { id: 3, name: 'Mira Sovik' } as never }),
    node(4, 'Medic', 'position', 2),
    node(5, 'Escort element', 'unit', 1),
    node(6, 'Lead', 'position', 5, { assignedUserId: 2, assignedUser: { id: 2, name: 'Kael Drexler' } as never }),
];

const MEMBER = { staff: false, deputy: false, onRoster: true };
const STAFF = { staff: true, deputy: false, onRoster: true };
const DEPUTY = { staff: false, deputy: true, onRoster: true };

beforeEach(() => {
    h.perms = new Set(['operations:view']);
    h.features = {};
    h.starComms = null;
    h.rpc.mockReset();
    h.rpc.mockImplementation(async () => null);
    try { window.localStorage.clear(); } catch { /* none */ }
});
afterEach(() => { cleanup(); });

function show(op: HydratedOperation, me: { id: number; organizationId: string } = { id: 1, organizationId: 'org-1' }, onManageDeputies?: () => void) {
    render(<CommandSection operation={op} abilities={abilitiesOf(op, me)} orders={[]} timeZone="UTC" onManageDeputies={onManageDeputies} />);
}

describe('the tree, laid out (pure)', () => {
    it('hangs every node from its parent: elements side by side under command, their positions stacked under each', () => {
        const t = commandTreeLayout(NODES);
        expect(t.placed).toBe('auto');
        expect(t.boxes.map((b) => b.node.id)).toEqual([1, 2, 3, 4, 5, 6]);
        expect(t.edges.map((e) => [e.childId, e.kind])).toEqual([[2, 'down'], [3, 'side'], [4, 'side'], [5, 'down'], [6, 'side']]);
        const at = (id: number) => t.boxes.find((b) => b.node.id === id)!;
        const centre = (id: number) => at(id).x + at(id).w / 2;
        // Command over its two elements; the elements side by side and never overlapping.
        expect(at(2).y).toBeGreaterThan(at(1).y);
        expect(at(2).y).toBe(at(5).y);
        expect(at(2).x + at(2).w).toBeLessThanOrEqual(at(5).x);
        expect(centre(1)).toBeGreaterThan(centre(2));
        expect(centre(1)).toBeLessThan(centre(5));
        // The positions in a column under their element, indented, in order.
        expect(at(3).x).toBe(at(4).x);
        expect(at(3).x).toBeGreaterThan(at(2).x);
        expect(at(3).y).toBeGreaterThan(at(2).y + at(2).h - 1);
        expect(at(4).y).toBeGreaterThan(at(3).y + at(3).h - 1);
        expect(t.width).toBeGreaterThan(at(6).x + at(6).w - 1);
        // Far narrower than every position side by side.
        expect(t.width).toBeLessThan(700);
    });

    it('a loop or a missing parent never hangs it: the node becomes a root', () => {
        const loop = [node(1, 'A', 'unit', 2), node(2, 'B', 'unit', 1), node(3, 'Orphan', 'position', 99)];
        const t = commandTreeLayout(loop);
        expect(t.boxes).toHaveLength(3);
        expect(t.boxes.filter((b) => b.parent === null).map((b) => b.node.label).sort()).toEqual(['A', 'Orphan']);
    });

    it('a tree whose every node has a saved place is drawn where it was put', () => {
        const placed = [node(1, 'A', 'unit', null, { posX: 400, posY: 100 }), node(2, 'B', 'position', 1, { posX: 520, posY: 300 })];
        const t = commandTreeLayout(placed);
        expect(t.placed).toBe('saved');
        const b = t.boxes.find((x) => x.node.id === 2)!;
        const a = t.boxes.find((x) => x.node.id === 1)!;
        expect(b.x - a.x).toBe(120);
        expect(b.y - a.y).toBe(200);
    });
});

describe('List · Tree', () => {
    it('everyone who sees the op can turn to the tree; it names who holds each role, and the choice is remembered', () => {
        show(thresher({ viewer: MEMBER, commandNodes: NODES }), { id: 3, organizationId: 'org-1' });
        expect(screen.getAllByTestId('command-group').length).toBeGreaterThan(0);
        fireEvent.click(screen.getByRole('radio', { name: 'Tree' }));
        const tree = screen.getByTestId('command-tree');
        expect(within(tree).getAllByTestId('tree-node')).toHaveLength(6);
        expect(tree).toHaveTextContent('Kael Drexler');
        expect(within(tree).getByText(', under Escort element')).toBeInTheDocument();
        // A member changes nothing from it.
        expect(within(tree).queryByRole('button')).toBeNull();
        // Nothing in a reader's tree takes focus, so the box itself does: a keyboard can scroll it (review).
        expect(screen.getByRole('region', { name: 'Command tree' })).toHaveAttribute('tabindex', '0');
        expect(window.localStorage.getItem('myrsi.op.commandView')).toBe('tree');
        cleanup();
        show(thresher({ viewer: MEMBER, commandNodes: NODES }), { id: 3, organizationId: 'org-1' });
        expect(screen.getByTestId('command-tree')).toBeInTheDocument();
    });

    it('no roles yet: no toggle, a plain line', () => {
        show(lantern({ viewer: MEMBER, commandNodes: [] }), { id: 3, organizationId: 'org-1' });
        expect(screen.queryByRole('radio', { name: 'Tree' })).toBeNull();
        expect(screen.getByTestId('command-list')).toHaveTextContent('No command roles yet.');
    });
});

describe('who changes the command list', () => {
    it('commandRightsOf: build until the close (staff, a host deputy), delete before go-live (staff), reassign while live', () => {
        const r = (op: HydratedOperation, org = 'org-1') => commandRightsOf(abilitiesOf(op, { id: 9, organizationId: org }));
        expect(r(lantern({ viewer: STAFF }))).toEqual({ build: true, remove: true, reassignLive: false });
        expect(r(lantern({ viewer: DEPUTY }))).toEqual({ build: true, remove: false, reassignLive: false });
        expect(r(thresher({ viewer: STAFF }))).toEqual({ build: true, remove: false, reassignLive: true });
        expect(r(thresher({ viewer: DEPUTY }))).toEqual({ build: true, remove: false, reassignLive: true });
        // An ally's deputy: the command writes are the host's (hostOnly), so nothing is drawn for them.
        expect(r(thresher({ viewer: DEPUTY }), 'org-2')).toEqual({ build: false, remove: false, reassignLive: false });
        expect(r(thresher({ viewer: MEMBER }))).toEqual({ build: false, remove: false, reassignLive: false });
        expect(r(closed({ viewer: STAFF }))).toEqual({ build: false, remove: false, reassignLive: false });
    });

    it('a member: no pen, no add, no reassign', () => {
        show(thresher({ viewer: MEMBER, commandNodes: NODES }), { id: 3, organizationId: 'org-1' });
        expect(screen.queryByRole('button', { name: /^(Edit|Reassign) / })).toBeNull();
        expect(screen.queryByRole('button', { name: /Add element or position/ })).toBeNull();
        expect(document.querySelector('[data-op-home="command-reassign"]')).toBeNull();
    });

    it('live (#65 returns): a deputy reassigns a role to someone else and a unit; only who and the unit are sent', async () => {
        const op = thresher({ viewer: DEPUTY, commandNodes: NODES });
        show(op, { id: 10, organizationId: 'org-1' });
        expect(document.querySelector('[data-op-home="command-reassign"]')).not.toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Reassign Lead' }));
        const dialog = await screen.findByRole('dialog', { name: 'Reassign Lead' });
        expect(dialog).toHaveTextContent('The change goes in the ops log.');
        expect(within(dialog).queryByLabelText(/^Name/)).toBeNull();
        expect(within(dialog).queryByRole('button', { name: 'Delete' })).toBeNull();
        fireEvent.change(within(dialog).getByLabelText('Held by'), { target: { value: '9' } });
        fireEvent.change(within(dialog).getByLabelText('Unit'), { target: { value: '6' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Reassign' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('operation:update_command_node', { operationId: op.id, nodeId: 6, data: { assignedUserId: 9, assignedUnitId: 6 } }));
    });

    it('live, from the tree too: an editor opens the same reassignment from a node', async () => {
        window.localStorage.setItem('myrsi.op.commandView', 'tree');
        show(thresher({ viewer: STAFF, commandNodes: NODES }));
        fireEvent.click(within(screen.getByTestId('command-tree')).getByRole('button', { name: 'Change Medic' }));
        expect(await screen.findByRole('dialog', { name: 'Reassign Medic' })).toBeInTheDocument();
    });

    it('a refused reassignment is said in the dialog, which stays open', async () => {
        h.rpc.mockImplementation(async () => { throw new Error('That member cannot hold a role on this operation.'); });
        show(thresher({ viewer: STAFF, commandNodes: NODES }));
        fireEvent.click(screen.getByRole('button', { name: 'Reassign Lead' }));
        const dialog = await screen.findByRole('dialog', { name: 'Reassign Lead' });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Reassign' }));
        expect(await within(dialog).findByText('That member cannot hold a role on this operation.')).toBeInTheDocument();
    });

    it('before go-live a refused save is said under the field in the server\'s words, in place', async () => {
        h.rpc.mockImplementation(async () => { throw new Error('That member cannot hold a role on this operation.'); });
        show(lantern({ viewer: STAFF, commandNodes: NODES }));
        fireEvent.click(screen.getByRole('button', { name: 'Edit Lead' }));
        expect(screen.queryByRole('dialog')).toBeNull();
        const open = screen.getByTestId('command-open');
        fireEvent.change(within(open).getByRole('combobox', { name: 'Held by' }), { target: { value: '3' } });
        expect(await within(open).findByRole('alert')).toHaveTextContent('Not saved. That member cannot hold a role on this operation.');
        // An empty name sends nothing the server would take, and says so on the Name field's line.
        const name = within(open).getByRole('textbox', { name: /^Name/ });
        fireEvent.change(name, { target: { value: ' ' } });
        fireEvent.blur(name);
        await waitFor(() => expect(within(open).getAllByRole('alert').map((a) => a.textContent)).toContain('Not saved. Name it.Try again'));
    });

    it('before go-live the staff edit everything in place and may delete; a deputy edits but never deletes', async () => {
        show(lantern({ viewer: STAFF, commandNodes: NODES }));
        fireEvent.click(screen.getByRole('button', { name: 'Edit Lead' }));
        let open = screen.getByTestId('command-open');
        expect(within(open).getByRole('button', { name: 'Delete' })).toBeInTheDocument();
        expect(open).not.toHaveTextContent('The change goes in the ops log.');
        cleanup();
        show(lantern({ viewer: DEPUTY, commandNodes: NODES }), { id: 10, organizationId: 'org-1' });
        fireEvent.click(screen.getByRole('button', { name: 'Edit Lead' }));
        open = screen.getByTestId('command-open');
        expect(within(open).queryByRole('button', { name: 'Delete' })).toBeNull();
    });

    it('closed: nothing changes, the list reads', () => {
        show(closed({ viewer: STAFF, commandNodes: NODES }));
        expect(screen.queryByRole('button', { name: /^(Edit|Reassign) / })).toBeNull();
        expect(screen.queryByRole('button', { name: /Add element or position/ })).toBeNull();
    });

    it('the staff reach the deputies from Op command; nobody else is shown it', () => {
        const manage = vi.fn();
        show(lantern({ viewer: STAFF }), undefined, manage);
        fireEvent.click(within(screen.getByTestId('op-command')).getByRole('button', { name: 'Deputies' }));
        expect(manage).toHaveBeenCalled();
        cleanup();
        show(lantern({ viewer: DEPUTY }), { id: 10, organizationId: 'org-1' }, manage);
        expect(within(screen.getByTestId('op-command')).queryByRole('button', { name: 'Deputies' })).toBeNull();
    });
});

describe('the signal side', () => {
    it('the op net while live; the Star Comms monitor for a radio manager on an org that uses it', () => {
        h.perms.add('comms:manage');
        h.features = { starcomms: { enabled: true, provider: 'starcomms' } };
        h.starComms = { configured: true };
        show(thresher({ viewer: STAFF }));
        const signal = screen.getByTestId('command-signal');
        expect(within(signal).getByTestId('op-radio-mock')).toBeInTheDocument();
        expect(within(signal).getByTestId('op-starcomms')).toBeInTheDocument();
        cleanup();
        h.perms.delete('comms:manage');
        show(thresher({ viewer: STAFF }));
        expect(screen.queryByTestId('op-starcomms')).toBeNull();
        cleanup();
        h.perms.add('comms:manage');
        show(lantern({ viewer: STAFF }));
        expect(screen.queryByTestId('op-radio-mock')).toBeNull();
        expect(screen.queryByTestId('op-starcomms')).toBeNull();
    });
});

describe('the board under it, at full width, in every status', () => {
    it('drawn open on Planning, Scheduled, Active and Concluded; drawing follows the server\'s rule', async () => {
        const cases: Array<[HydratedOperation, string]> = [
            [lantern({ status: OperationStatus.Planning, viewer: STAFF }), 'yes'],
            [lantern({ viewer: STAFF }), 'yes'],
            [lantern({ viewer: DEPUTY }), 'yes'],
            [thresher({ viewer: DEPUTY }), 'yes'],
            [thresher({ viewer: MEMBER }), 'no'],
            [closed({ viewer: STAFF }), 'no'],
        ];
        for (const [op, manage] of cases) {
            show(op, { id: op.viewer?.deputy ? 10 : 1, organizationId: 'org-1' });
            const host = screen.getByTestId('board-host-command');
            expect(host).toHaveAttribute('data-op-home', 'board-command');
            expect(await within(host).findByTestId('tactical-board')).toHaveAttribute('data-manage', manage);
            cleanup();
        }
    });
});
