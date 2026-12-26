import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';

// =============================================================================
// v16 Events EB, patch day: the card on the Events tab and the Logistics Overview. For an admin:data:era holder alone, with
// Logistics on, never a Client (by the Client ROLE ID): anyone else gets no card and no read. Today's figures from the era
// read; Start the era opens the EXISTING typed confirm (Logistics › New era) and never starts an era itself; Not this patch is
// logistics:patch_decline; a failed read says so.
// =============================================================================

const OFFER = { eventId: 'cccccccc-0000-4000-8000-000000000003', patchLabel: 'Alpha 4.2', offeredAt: '2026-11-17T03:00:00.000Z' };
const FIGURES = { era: 3, kit_lines: 9, kit_units: 312, stock_lines: 4, stock_units: 40, scu: 11480, issuances: 3, withdrawals: 2, listings: 7 };

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    me: { id: 5, roleId: 2 } as { id: number; roleId: number },
    orgMeta: { clientRoleId: 9, features: { logistics: { enabled: true }, quartermaster: { enabled: true } } } as Record<string, unknown>,
    reads: [] as string[],
    offer: (): Promise<unknown> => Promise.resolve(null),
    era: (): Promise<unknown> => Promise.resolve(null),
    rpc: vi.fn(),
    setActiveView: vi.fn(),
    addToast: vi.fn(),
    fmt: Object.assign(() => '', { date: () => '', time: () => '', prefs: { timezone: 'UTC' } }),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.me, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc, orgMeta: h.orgMeta }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: h.setActiveView }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: vi.fn() }) }));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: (q: string) => {
            h.reads.push(q);
            if (q === 'patch_offer') return h.offer();
            if (q === 'logistics_era') return h.era();
            return Promise.reject(new Error(`unexpected read ${q}`));
        },
    },
}));

const { default: PatchDayCard } = await import('../components/views/events/PatchDayCard');
const { patchFigureRows } = await import('../components/views/events/patchDay');
const { canOpenView } = await import('../lib/viewGates');

const eraRead = (figures: unknown = { state: 'ok', data: { figures: FIGURES, phrase: 'START ERA 3' } }) => ({
    current: { number: 2, name: 'Alpha 4.1', startedAt: '2026-06-01T00:00:00.000Z' }, eras: [], figures,
});

beforeEach(() => {
    h.perms = new Set(['admin:data:era', 'qm:view']);
    h.me = { id: 5, roleId: 2 };
    h.orgMeta = { clientRoleId: 9, features: { logistics: { enabled: true }, quartermaster: { enabled: true } } };
    h.reads = [];
    h.offer = () => Promise.resolve({ offer: OFFER });
    h.era = () => Promise.resolve(eraRead());
    h.rpc.mockReset();
    h.rpc.mockResolvedValue({ ok: true });
    h.setActiveView.mockReset();
    h.addToast.mockReset();
});
afterEach(() => cleanup());

const settle = async () => { await waitFor(() => expect(h.reads.length).toBeGreaterThan(0)); await Promise.resolve(); await Promise.resolve(); };

describe('admin:data:era alone: hidden, never greyed, and nothing read', () => {
    it('a holder sees the offer: the label, the question, today\'s figures', async () => {
        render(<PatchDayCard />);
        const card = await screen.findByTestId('patch-day-card');
        expect(card).toHaveTextContent('Alpha 4.2 · Patch day');
        expect(card).toHaveTextContent('Alpha 4.2 is out. Start a new era?');
        const figures = await screen.findByTestId('patch-day-figures');
        await waitFor(() => expect(figures).toHaveTextContent('312 items'));
        expect(figures).toHaveTextContent('11,480 SCU');
        expect(figures).toHaveTextContent('Open issuances, closed as wiped3');
        expect(figures).toHaveTextContent('Open withdrawals, denied2');
        expect(figures).toHaveTextContent('Stock-linked listings, paused7');
    });

    it('without admin:data:era: no card, no read (an office or a tier never stands in for it)', async () => {
        h.perms = new Set(['admin:access', 'logistics:manage', 'operations:manage']);
        const { container } = render(<PatchDayCard />);
        await Promise.resolve();
        expect(container).toBeEmptyDOMElement();
        expect(h.reads).toEqual([]);
    });

    it('a Client, by the Client ROLE ID, whatever its role holds: no card, no read', async () => {
        h.me = { id: 5, roleId: 9 };
        const { container } = render(<PatchDayCard />);
        await Promise.resolve();
        expect(container).toBeEmptyDOMElement();
        expect(h.reads).toEqual([]);
    });

    it('An era holder without the read of a store that is on; no card, no read', async () => {
        const worlds: Array<[string[], Record<string, { enabled: boolean }>]> = [
            [['admin:data:era'], { logistics: { enabled: true }, quartermaster: { enabled: true }, warehouse: { enabled: true } }],
            [['admin:data:era', 'warehouse:view'], { logistics: { enabled: true }, quartermaster: { enabled: true } }],
            [['admin:data:era', 'qm:view'], { logistics: { enabled: true }, warehouse: { enabled: true } }],
            [['admin:data:era', 'qm:view', 'warehouse:view', 'blueprint:view'], { logistics: { enabled: true }, blueprints: { enabled: true } }],
            [['admin:data:era', 'qm:view', 'warehouse:view'], { logistics: { enabled: true } }],
        ];
        for (const [perms, features] of worlds) {
            h.perms = new Set(perms);
            h.orgMeta = { clientRoleId: 9, features };
            const { container } = render(<PatchDayCard />);
            await Promise.resolve();
            expect(container, JSON.stringify([perms, features])).toBeEmptyDOMElement();
            cleanup();
        }
        expect(h.reads).toEqual([]);
        h.perms = new Set(['admin:data:era', 'warehouse:view']);
        h.orgMeta = { clientRoleId: 9, features: { logistics: { enabled: true }, warehouse: { enabled: true } } };
        render(<PatchDayCard />);
        expect(await screen.findByTestId('patch-day-card')).toHaveTextContent('Alpha 4.2');
    });

    it('Logistics off: no card, no read', async () => {
        h.orgMeta = { clientRoleId: 9, features: { logistics: { enabled: false } } };
        const { container } = render(<PatchDayCard />);
        await Promise.resolve();
        expect(container).toBeEmptyDOMElement();
        expect(h.reads).toEqual([]);
    });

    it('no open offer: nothing drawn, and the era is not read', async () => {
        h.offer = () => Promise.resolve({ offer: null });
        const { container } = render(<PatchDayCard />);
        await settle();
        expect(container).toBeEmptyDOMElement();
        expect(h.reads).toEqual(['patch_offer']);
    });
});

describe('Start the era is the existing typed confirm, never a start of its own', () => {
    it('opens Logistics › New era (EraPage\'s EraConfirm) and sends nothing', async () => {
        render(<PatchDayCard />);
        fireEvent.click(await screen.findByTestId('patch-day-start'));
        expect(h.setActiveView).toHaveBeenCalledWith('logistics-era');
        expect(h.rpc).not.toHaveBeenCalled();
    });

    it('store by store: the card where a store the week after counts is on, and Start the era wherever it draws (New era opens)', async () => {
        h.perms = new Set(['admin:data:era', 'qm:view', 'warehouse:view']);
        const worlds: Array<Record<string, { enabled: boolean }>> = [
            { logistics: { enabled: true } },
            { logistics: { enabled: true }, quartermaster: { enabled: true } },
            { logistics: { enabled: true }, warehouse: { enabled: true } },
            { logistics: { enabled: true }, blueprints: { enabled: true } },
            { logistics: { enabled: true }, warehouse: { enabled: false } },
        ];
        for (const features of worlds) {
            h.orgMeta = { clientRoleId: 9, features };
            const { container } = render(<PatchDayCard />);
            const counts = features.quartermaster?.enabled === true || features.warehouse?.enabled === true;
            if (!counts) {
                await Promise.resolve();
                expect(container, JSON.stringify(features)).toBeEmptyDOMElement();
                cleanup();
                continue;
            }
            await screen.findByTestId('patch-day-card');
            const opens = canOpenView('logistics-era', { hasPermission: (p) => h.perms.has(p), isClient: false, features, governmentsEnabled: false });
            expect(opens).toBe(true);
            expect(screen.queryByTestId('patch-day-start')).not.toBeNull();
            cleanup();
        }
    });
});

describe('Not this patch', () => {
    it('sends logistics:patch_decline with the offer\'s id, says it is remembered, and reads the offer again', async () => {
        render(<PatchDayCard />);
        const decline = await screen.findByTestId('patch-day-decline');
        h.offer = () => Promise.resolve({ offer: null });
        fireEvent.click(decline);
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('logistics:patch_decline', { eventId: OFFER.eventId }));
        expect(h.rpc).toHaveBeenCalledTimes(1);
        await waitFor(() => expect(screen.queryByTestId('patch-day-card')).toBeNull());
        expect(h.addToast.mock.calls[0][0]).toBe("Not this patch. You won't be asked again for Alpha 4.2.");
        expect(h.reads.filter((q) => q === 'patch_offer')).toHaveLength(2);
    });

    it('a refusal is said in its words and the card stays', async () => {
        h.rpc.mockRejectedValue(new Error('This offer is no longer open.'));
        render(<PatchDayCard />);
        fireEvent.click(await screen.findByTestId('patch-day-decline'));
        expect(await screen.findByTestId('patch-day-refusal')).toHaveTextContent('This offer is no longer open.');
        expect(screen.getByTestId('patch-day-card')).toBeInTheDocument();
    });
});

describe('A failed read is said, never "no offer" or a zero', () => {
    it('the offer read failing says so with Try again', async () => {
        h.offer = () => Promise.reject(new Error('500'));
        render(<PatchDayCard />);
        expect(await screen.findByTestId('patch-day-failed')).toHaveTextContent("Couldn't check for a patch offer.");
        h.offer = () => Promise.resolve({ offer: OFFER });
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        expect(await screen.findByTestId('patch-day-card')).toBeInTheDocument();
    });

    it('an answer that is not the read is a failed read', async () => {
        h.offer = () => Promise.resolve({ offers: [] });
        render(<PatchDayCard />);
        expect(await screen.findByTestId('patch-day-failed')).toBeInTheDocument();
    });

    it('figures the era read could not take are Unavailable, never zeros; the decision is still offered', async () => {
        h.era = () => Promise.resolve(eraRead({ state: 'unavailable' }));
        render(<PatchDayCard />);
        expect(await screen.findByTestId('patch-day-figures-failed')).toHaveTextContent("Couldn't read today's figures.");
        expect(screen.getByTestId('patch-day-figures')).not.toHaveTextContent('0');
        expect(screen.getByTestId('patch-day-start')).toBeInTheDocument();
        expect(screen.getByTestId('patch-day-decline')).toBeInTheDocument();
    });

    it('patchFigureRows: units of stock when nothing is held by SCU', () => {
        expect(patchFigureRows({ ...FIGURES, scu: 0, stock_units: 1 })[1]).toEqual({ what: 'Stock in the stores', figure: '1 unit' });
    });
});
