import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, waitFor, fireEvent, within } from '@testing-library/react';
import { GOVERNMENT_UPDATE_EVENT } from '../lib/governmentRealtime';

// =============================================================================
// Standing orders on their server list (`gov_orders?scope=`), inside the Government shell.
//   - the page tab is the scope: In force, All orders, My drafts (in SQL; a draft is its author's alone);
//   - a read that FAILED is said ("Couldn't read the orders"), never an empty list; Try again reads again.
//   - "Applies to" is the order's explicit scope: Everyone, or its units by their snapshot labels.
//   - a revoked order stays, struck through, with its reason.
//   - another officer's change reaches the open list through the relay (an order's kind, or the coalesced call that names
//     nothing), never on another kind's;
//   - inside the shell the body has no title row and no verb of its own; it says its gate (a LIVE issuing seat) to the
//     shell, and the shell's verb opens its editor only for an issuer.
// =============================================================================

const h = vi.hoisted(() => ({
    asked: [] as string[],
    answer: null as unknown,
    positions: [] as unknown[],
    holders: [] as unknown[],
    units: [{ id: 4, name: 'Medical det.' }] as Array<{ id: number; name: string; parentUnitId?: number | null }>,
    rpc: vi.fn(async (_action: string, _payload: Record<string, unknown>): Promise<unknown> => ({ id: '2b6c2d4e-1f3a-4b5c-8d7e-9f0a1b2c3d4e' })),
}));

vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign((iso?: string | null) => (iso ? `T(${iso})` : ''), { date: (iso?: string | null) => (iso ? `D(${iso})` : ''), prefs: {} });
    return { useAuth: () => ({ currentUser: { id: 5 }, hasPermission: () => true }), useFormatDate: () => fmt };
});
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc, units: h.units }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentPositions: h.positions, governmentPositionHolders: h.holders }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: async () => true }) }));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (subset: string) => {
            h.asked.push(subset);
            if (subset.startsWith('gov_statutes')) return { govStatutes: [], govStatutesMeta: { cap: 100, returned: 0, saturated: false, oldestIncludedAt: null }, govStatutesNext: null };
            const a = h.answer;
            if (a instanceof Error) throw a;
            return JSON.parse(JSON.stringify(a));
        },
    },
}));

import OrdersTab from '../components/views/government/OrdersTab';

const ORDER = '0b6c2d4e-1f3a-4b5c-8d7e-9f0a1b2c3d4e';
const row = (over: Record<string, unknown> = {}) => ({
    id: ORDER, number: 'EO-1', title: 'Curfew on Lorville', status: 'active', effectiveAt: '2026-10-01T00:00:00Z', expiresAt: null,
    issuedAt: '2026-10-01T00:00:00Z', revokedAt: null, createdAt: '2026-10-01T00:00:00Z', issuer: { id: 9, name: 'CPO Okonkwo', avatarUrl: null },
    issuerOffice: { id: 2, name: 'Quartermaster-General', abolished: false }, appliesToAll: true, appliesTo: [], preamble: 'Minimum two hulls, one armed.', revokedReason: null, ...over,
});
const page = (rows: unknown[]) => ({ govOrders: rows, govOrdersMeta: { cap: 25, returned: rows.length, saturated: false, oldestIncludedAt: null }, govOrdersNext: null });
const lists = () => h.asked.filter((s) => s.startsWith('gov_orders')).length;

beforeEach(() => {
    h.asked = [];
    h.answer = page([row()]);
    h.positions = [];
    h.holders = [];
    h.units = [{ id: 4, name: 'Medical det.' }];
    h.rpc.mockClear();
});

describe('the page tab is the scope, in SQL', () => {
    it.each([['active', 'in_force'], ['all', 'all'], ['drafts', 'mine']] as const)('%s reads scope=%s', async (filter, scope) => {
        render(<OrdersTab filter={filter} embedded />);
        await screen.findByText('Curfew on Lorville');
        expect(h.asked[0]).toContain(`scope=${scope}`);
    });
});

describe('the table', () => {
    it('Applies to is the order\'s explicit scope: Everyone, or its units by their snapshot labels', async () => {
        h.answer = page([
            row(),
            row({ id: '1b6c2d4e-1f3a-4b5c-8d7e-9f0a1b2c3d4e', title: 'Kit returns', appliesToAll: false, appliesTo: [{ unitId: 4, label: 'Medical det.' }] }),
        ]);
        render(<OrdersTab filter="active" embedded />);
        const a = (await screen.findByText('Curfew on Lorville')).closest('[role="row"]') as HTMLElement;
        expect(within(a).getByTestId('order-applies')).toHaveTextContent('Everyone');
        const b = screen.getByText('Kit returns').closest('[role="row"]') as HTMLElement;
        expect(within(b).getByTestId('order-applies')).toHaveTextContent('Medical det.');
        // The issuing office and its signer (the office twice: its column from md, and the phone line under the title).
        expect(within(a).getAllByText('Quartermaster-General')).toHaveLength(2);
        expect(within(a).getByText('CPO Okonkwo')).toBeInTheDocument();
        // One noun (F verify round): the table is named "Orders", as the section is, never "Standing orders".
        expect(screen.getByRole('region', { name: 'Orders' })).toBeInTheDocument();
        expect(screen.queryByRole('region', { name: /standing/i })).toBeNull();
    });

    it('under md the row says who it binds, who signed it and since when in one line, and the head row is drawn from md only', async () => {
        h.answer = page([
            row(),
            row({ id: '1b6c2d4e-1f3a-4b5c-8d7e-9f0a1b2c3d4e', title: 'Kit returns', status: 'revoked', revokedAt: '2026-10-05T00:00:00Z', revokedReason: 'Quiet.' }),
        ]);
        render(<OrdersTab filter="all" embedded />);
        const a = (await screen.findByText('Curfew on Lorville')).closest('[role="row"]') as HTMLElement;
        const line = within(a).getByTestId('order-phone-line');
        expect(line).toHaveTextContent(/^Everyone·Quartermaster-General·since /);
        expect(line.className.split(/\s+/)).toContain('md:hidden');
        const b = screen.getByText('Kit returns').closest('[role="row"]') as HTMLElement;
        expect(within(b).getByTestId('order-phone-line')).toHaveTextContent(/revoked /);
        // The three columns the line stands for are hidden under md, and never repeated in an expanded region.
        const head = document.querySelector('[data-head-from="md"]') as HTMLElement;
        expect(head.className.split(/\s+/)).toContain('max-md:hidden');
        expect(within(head).getAllByRole('columnheader').map((c) => c.textContent)).toEqual(['Order', 'Issued by', 'In force', 'Applies to']);
    });

    it('My drafts heads its columns for drafts: Office and Drafted, never Issued by or In force', async () => {
        h.answer = page([row({ status: 'draft', issuedAt: null, effectiveAt: null })]);
        render(<OrdersTab filter="drafts" embedded />);
        await screen.findByText('Curfew on Lorville');
        const head = document.querySelector('[data-head-from="md"]') as HTMLElement;
        expect(within(head).getAllByRole('columnheader').map((c) => c.textContent)).toEqual(['Order', 'Office', 'Drafted', 'Applies to']);
        expect(screen.getByTestId('order-phone-line')).toHaveTextContent(/^Quartermaster-General·drafted /);
    });

    it('on All orders the author\'s own draft wears its Draft chip and "Drafted", never a bare date under In force (F review)', async () => {
        h.answer = page([row({ status: 'draft', issuedAt: null, effectiveAt: null, createdAt: '2026-08-04T00:00:00Z' })]);
        render(<OrdersTab filter="all" embedded />);
        const r = (await screen.findByText('Curfew on Lorville')).closest('[role="row"]') as HTMLElement;
        const inForce = within(r).getByTestId('order-in-force');
        expect(within(inForce).getByText('Draft')).toBeInTheDocument();
        expect(inForce).toHaveTextContent(/Drafted /);
        // Who it would bind is said quietly: a draft binds nobody yet.
        expect(within(r).getByTestId('order-applies').className).toMatch(/text-mute/);
        expect(within(r).getByTestId('order-applies').className).not.toMatch(/text-ink\b/);
    });

    it('a revoked order stays, struck through, with its reason', async () => {
        h.answer = page([row({ status: 'revoked', revokedAt: '2026-10-05T00:00:00Z', revokedReason: 'The lane has been quiet for two months.' })]);
        render(<OrdersTab filter="all" embedded />);
        const title = await screen.findByTestId('order-title');
        expect(title.className).toMatch(/line-through/);
        expect(screen.getByTestId('order-revoked-reason')).toHaveTextContent('Revoked: “The lane has been quiet for two months.”');
    });

    it('a row opens the order\'s record', async () => {
        const onOpenOrder = vi.fn();
        render(<OrdersTab filter="active" embedded onOpenOrder={onOpenOrder} />);
        fireEvent.click((await screen.findByText('Curfew on Lorville')).closest('[role="row"]') as HTMLElement);
        expect(onOpenOrder).toHaveBeenCalledWith(ORDER);
    });
});

describe('a read that failed', () => {
    it('says so, never the empty list\'s words', async () => {
        h.answer = Object.assign(new Error('boom'), { status: 500 });
        render(<OrdersTab filter="active" embedded />);
        expect(await screen.findByTestId('orders-unreadable')).toHaveTextContent("Couldn't read the orders.");
        expect(screen.queryByTestId('orders-empty')).toBeNull();
    });

    it('Try again reads again, and a list that comes back is the list', async () => {
        h.answer = Object.assign(new Error('boom'), { status: 500 });
        render(<OrdersTab filter="active" embedded />);
        await screen.findByTestId('orders-unreadable');
        h.answer = page([row()]);
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        expect(await screen.findByText('Curfew on Lorville')).toBeInTheDocument();
        expect(screen.queryByTestId('orders-unreadable')).toBeNull();
    });

    it('an empty scope that WAS read says so in its own words', async () => {
        h.answer = page([]);
        render(<OrdersTab filter="active" embedded />);
        expect(await screen.findByTestId('orders-empty')).toHaveTextContent('No order is in force.');
    });
});

describe('the relay', () => {
    it('an order\'s change, or the coalesced call that names nothing, reads the list again; another kind does not', async () => {
        render(<OrdersTab filter="active" embedded />);
        await screen.findByText('Curfew on Lorville');
        expect(lists()).toBe(1);
        h.answer = page([row({ title: 'Curfew lifted' })]);
        await act(async () => { window.dispatchEvent(new CustomEvent(GOVERNMENT_UPDATE_EVENT, { detail: { kind: 'election', id: 3 } })); });
        expect(lists()).toBe(1);
        await act(async () => { window.dispatchEvent(new CustomEvent(GOVERNMENT_UPDATE_EVENT, { detail: { kind: 'order', id: ORDER } })); });
        expect(await screen.findByText('Curfew lifted')).toBeInTheDocument();
        expect(lists()).toBe(2);
        await act(async () => { window.dispatchEvent(new CustomEvent(GOVERNMENT_UPDATE_EVENT, { detail: {} })); });
        await waitFor(() => expect(lists()).toBe(3));
    });
});

describe('inside the shell', () => {
    const issuer = () => {
        h.positions = [{ id: 3, name: 'Director', canIssueOrders: true }];
        h.holders = [{ id: 1, userId: 5, positionId: 3, startedAt: '2026-01-01T00:00:00Z', endedAt: null, termEndsAt: null }];
    };

    it('no title row or verb of its own; it says its gate, and the shell\'s verb opens its editor', async () => {
        issuer();
        const onCanCreate = vi.fn();
        const { rerender } = render(<OrdersTab filter="active" embedded onCanCreate={onCanCreate} />);
        await waitFor(() => expect(onCanCreate).toHaveBeenLastCalledWith(true));
        expect(screen.queryByRole('heading', { name: 'Orders' })).toBeNull();
        expect(screen.queryByRole('heading', { name: /standing/i })).toBeNull();
        expect(screen.queryByRole('button', { name: /Issue/ })).toBeNull();
        rerender(<OrdersTab filter="active" embedded onCanCreate={onCanCreate} createOpen />);
        expect(await screen.findByTestId('order-editor')).toBeInTheDocument();
    });

    it('a viewer with no live issuing seat is told so through the gate, and the verb never opens an editor for them', async () => {
        h.positions = [{ id: 3, name: 'Director', canIssueOrders: true }];
        h.holders = [{ id: 1, userId: 5, positionId: 3, startedAt: '2026-01-01T00:00:00Z', endedAt: '2026-02-01T00:00:00Z', termEndsAt: null }];
        const onCanCreate = vi.fn();
        render(<OrdersTab filter="active" embedded onCanCreate={onCanCreate} createOpen />);
        await waitFor(() => expect(onCanCreate).toHaveBeenLastCalledWith(false));
        expect(screen.queryByTestId('order-editor')).toBeNull();
    });
});

// The first page carries the server's exact counts. The list card's head says the two totals over every order (each
// Unavailable in words when unread, never a 0), and the page tabs' counts go up to the shell.
describe('the counts', () => {
    const counts = (over: Record<string, unknown> = {}) => ({ scopes: { in_force: 7, all: 12, mine: 2 }, inForce: 7, revokedThisYear: 3, ...over });

    it('the head says "7 in force · 3 revoked this year" and hands the counts of the tabs to the shell', async () => {
        h.answer = { ...page([row()]), govOrdersCounts: counts() };
        const onCounts = vi.fn();
        render(<OrdersTab filter="active" embedded onCounts={onCounts} />);
        expect(await screen.findByTestId('orders-totals')).toHaveTextContent('7 in force · 3 revoked this year');
        expect(screen.getByTestId('orders-head')).toHaveTextContent('Orders · In force');
        await waitFor(() => expect(onCounts).toHaveBeenLastCalledWith(counts()));
    });

    it('a figure the server could not read says Unavailable in words; counts that never came draw none and hand the shell null', async () => {
        h.answer = { ...page([row()]), govOrdersCounts: counts({ revokedThisYear: null }) };
        const { unmount } = render(<OrdersTab filter="active" embedded />);
        expect(await screen.findByTestId('orders-totals')).toHaveTextContent('7 in force · revoked this year: unavailable');
        unmount();
        h.answer = page([row()]);
        const onCounts = vi.fn();
        render(<OrdersTab filter="all" embedded onCounts={onCounts} />);
        expect(await screen.findByTestId('orders-totals')).toHaveTextContent('In force: unavailable · revoked this year: unavailable');
        expect(screen.getByTestId('orders-totals')).not.toHaveTextContent(/[0-9]/);
        expect(onCounts).not.toHaveBeenCalledWith(expect.objectContaining({ inForce: expect.anything() }));
    });
});

// "And the units under it" on the order form, offered only while a chosen unit has one; it sends includeSubUnits (the
// server walks the tree and writes each), and the order as issued names every unit.
describe('and the units under it', () => {
    const issuer = () => {
        h.positions = [{ id: 3, name: 'Director', canIssueOrders: true }];
        h.holders = [{ id: 1, userId: 5, positionId: 3, startedAt: '2026-01-01T00:00:00Z', endedAt: null, termEndsAt: null }];
    };
    const fill = async () => {
        const editor = await screen.findByTestId('order-editor');
        fireEvent.change(within(editor).getAllByRole('textbox')[1], { target: { value: 'Kit returns' } });
        fireEvent.change(within(editor).getAllByRole('textbox')[3], { target: { value: 'Return every medical kit within 48 hours.' } });
        fireEvent.click(within(editor).getByRole('radio', { name: /Named units/ }));
        return editor;
    };

    it('is offered only once a chosen unit has units under it, names them, and sends includeSubUnits with the units', async () => {
        issuer();
        h.units = [{ id: 4, name: 'Medical det.' }, { id: 5, name: 'Field medics', parentUnitId: 4 }, { id: 6, name: 'Triage', parentUnitId: 5 }, { id: 7, name: 'Logistics' }];
        render(<OrdersTab filter="active" embedded createOpen />);
        const editor = await fill();
        fireEvent.click(within(editor).getByRole('checkbox', { name: /Logistics/ }));
        // Logistics has nothing under it: no choice drawn (hidden, never greyed).
        expect(within(editor).queryByTestId('order-editor-under')).toBeNull();
        fireEvent.click(within(editor).getByRole('checkbox', { name: /Logistics/ }));
        fireEvent.click(within(editor).getByRole('checkbox', { name: /Medical det./ }));
        expect(within(editor).getByTestId('order-editor-under')).toHaveTextContent('And the units under it');
        expect(within(editor).getByTestId('order-editor-under-names')).toHaveTextContent('It also binds Field medics and Triage, each named on the order as you save or issue it.');
        fireEvent.click(within(editor).getByTestId('order-editor-under-check'));
        fireEvent.click(screen.getByTestId('order-editor-issue'));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledTimes(1));
        const [action, payload] = h.rpc.mock.calls[0];
        expect(action).toBe('gov:create_order');
        expect((payload as { input: Record<string, unknown> }).input).toMatchObject({ appliesToAll: false, unitIds: [4], includeSubUnits: true, status: 'active' });
    });

    it('left unticked, the order names only the units chosen (no includeSubUnits)', async () => {
        issuer();
        h.units = [{ id: 4, name: 'Medical det.' }, { id: 5, name: 'Field medics', parentUnitId: 4 }];
        render(<OrdersTab filter="active" embedded createOpen />);
        const editor = await fill();
        fireEvent.click(within(editor).getByRole('checkbox', { name: /Medical det./ }));
        fireEvent.click(screen.getByTestId('order-editor-draft'));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledTimes(1));
        expect((h.rpc.mock.calls[0][1] as { input: Record<string, unknown> }).input).not.toHaveProperty('includeSubUnits');
    });
});
