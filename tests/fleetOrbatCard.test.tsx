import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, within, cleanup } from '@testing-library/react';

// =============================================================================
// The attached diagram drawn read-only as its Formation, only where the server's `fleet_op_orbat` answers (the reader's
// projection admits the operation in FULL and they hold fleet:view, Fleet on); its 404 (nothing attached, or an operation
// not read in full) is no card at all; a viewer who could not hold it (no fleet:view, a Client by role id, Fleet off)
// never asks; Open in Fleet opens the diagram's record, for fleet:view.
// =============================================================================

const OP = '6f1d2c3b-aaaa-4bbb-8ccc-ddddeeeeffff';
const D1 = '11111111-1111-4111-8111-111111111111';

const h = vi.hoisted(() => ({
    perms: new Set<string>(['fleet:view', 'operations:view']),
    roleId: 3,
    fleetOn: true,
    answer: null as unknown,
    reads: [] as string[],
    openFleetDiagram: vi.fn(),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 1, name: 'Jo Vance', organizationId: 'org-1', roleId: h.roleId }, hasPermission: (p: string) => h.perms.has(p) }),
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ rpcAction: vi.fn(async () => ({})), orgMeta: { clientRoleId: 9, features: { fleet: { enabled: h.fleetOn } } } }),
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openFleetDiagram: h.openFleetDiagram }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: vi.fn(async () => true), addToast: vi.fn() }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({ operations: [], operationsLoaded: true }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: [], members: [], usersMeta: null }) }));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (q: string) => {
            h.reads.push(q);
            if (h.answer === 404) throw Object.assign(new Error('No ORBAT'), { status: 404 });
            return h.answer;
        },
    },
}));

const { OrbatCard } = await import('../components/views/operations/plan/OrbatCard');

const diagram = {
    id: D1, name: 'RUSTED CROWN task force', kind: 'formation', isTemplate: false, fromTemplate: null, updatedAt: null,
    layout: { status: 'ok', withheld: 1, elements: [{ id: 'e1', name: 'ALPHA', purpose: 'Search', col: 0, row: 0, cols: 8, rows: 4, sortOrder: 0, group: null, hollow: null }],
        nodes: [
            { id: 'n1', elementId: 'e1', col: 0, row: 0, sortOrder: 0, tile: { kind: 'empty', wantSize: 'small', wantCapability: 'escort' } },
            { id: 'n2', elementId: 'e1', col: 2, row: 0, sortOrder: 1, tile: { kind: 'withheld' } },
        ] },
    operation: { id: OP, name: 'RUSTED CROWN', status: 'Scheduled', scheduledStart: null, scheduledEnd: null },
};
const operation = { id: OP, name: 'RUSTED CROWN' } as unknown as Parameters<typeof OrbatCard>[0]['operation'];

const settle = async () => { for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve(); }); };
async function show() { render(<OrbatCard operation={operation} />); await settle(); }

beforeEach(() => {
    cleanup();
    h.perms = new Set(['fleet:view', 'operations:view']);
    h.roleId = 3;
    h.fleetOn = true;
    h.answer = diagram;
    h.reads = [];
    h.openFleetDiagram = vi.fn();
});

describe('the ORBAT card on the operation', () => {
    it('a fleet reader the server admits sees the attached diagram, read-only, and Open in Fleet opens its record', async () => {
        await show();
        expect(h.reads).toEqual([`fleet_op_orbat&op=${OP}`]);
        const card = screen.getByTestId('op-orbat');
        expect(within(card).getByRole('heading', { name: 'ORBAT' })).toBeInTheDocument();
        expect(within(card).getByText('RUSTED CROWN task force')).toBeInTheDocument();
        expect(card.querySelector('[data-diagram-group="e1"] h3')).toHaveTextContent('ALPHA · Search · 1 of 2 hulls');
        expect(card.querySelector('[data-diagram-tile="n2"]')?.textContent).toBe('Kept private');
        // Read-only: no tile is a control, no act row, no group head button.
        expect(card.querySelectorAll('button[data-diagram-tile]')).toHaveLength(0);
        expect(card.querySelector('[data-diagram-acts]')).toBeNull();
        expect(card.querySelector('[data-element-frame] button')).toBeNull();
        fireEvent.click(within(card).getByTestId('op-orbat-open'));
        expect(h.openFleetDiagram).toHaveBeenCalledWith(D1);
    });

    it('nothing attached, or an operation the reader does not read in full (the same 404), is no card', async () => {
        h.answer = 404;
        await show();
        expect(h.reads).toEqual([`fleet_op_orbat&op=${OP}`]);
        expect(screen.queryByTestId('op-orbat')).toBeNull();
        expect(screen.queryByTestId('op-orbat-open')).toBeNull();
    });

    it('a body that is not a diagram is no card (never patched into an empty drawing)', async () => {
        h.answer = { id: D1, name: 'x' };
        await show();
        expect(screen.queryByTestId('op-orbat')).toBeNull();
    });

    it('a viewer without fleet:view, a Client by role id, or Fleet off never asks and sees no card and no Open in Fleet', async () => {
        for (const set of [
            () => { h.perms = new Set(['operations:view', 'fleet:manage_own']); },
            () => { h.roleId = 9; },
            () => { h.fleetOn = false; },
        ]) {
            cleanup();
            h.perms = new Set(['fleet:view', 'operations:view']);
            h.roleId = 3;
            h.fleetOn = true;
            h.reads = [];
            set();
            await show();
            expect(h.reads).toEqual([]);
            expect(screen.queryByTestId('op-orbat')).toBeNull();
            expect(screen.queryByTestId('op-orbat-open')).toBeNull();
        }
    });
});
