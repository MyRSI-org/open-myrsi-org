import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, fireEvent, within, waitFor } from '@testing-library/react';

// =============================================================================
// Catalogue lines only (an armoury item, the org's or the platform's, or a platform commodity in SCU), each once, 1 to
// 1,000,000, at most 30; checked by the writer's own rule before it is sent (`blueprint:set_materials`), the server's refusal
// in its words; the stored bill read for the editor (`blueprint:get_materials`); a line found only through a catalogue the
// viewer may search.
// =============================================================================

const h = vi.hoisted(() => ({ perms: new Set<string>(), features: {} as Record<string, unknown>, rpc: vi.fn(), addToast: vi.fn() }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ hasPermission: (p: string) => h.perms.has(p) }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc, orgMeta: { features: h.features } }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast }) }));

import BillOfMaterialsDialog from '../components/views/blueprints/BillOfMaterialsDialog';
import { BILL_RACE_WORDS, BILL_WORDS, type BillLineView } from '../lib/blueprintMaterials';
import type { Blueprint } from '../types';

const BP = { id: 61, itemName: 'Quantum drive' } as Blueprint;
const STORED: BillLineView[] = [
    { lineId: 81, qmCatalogId: null, platformCommodityId: 300, name: 'Titanium', unit: 'SCU', quantity: 20, sortOrder: 0 },
    { lineId: 82, qmCatalogId: 400, platformCommodityId: null, name: 'Power Cell', unit: null, quantity: 1, sortOrder: 1 },
];
let saved: unknown;
let refuse: string | null;
beforeEach(() => {
    h.perms = new Set(['blueprint:register', 'qm:view', 'warehouse:view']);
    h.features = { logistics: { enabled: true }, quartermaster: { enabled: true }, warehouse: { enabled: true } };
    h.rpc.mockReset();
    h.addToast.mockReset();
    saved = undefined;
    refuse = null;
    h.rpc.mockImplementation(async (action: string, p: Record<string, unknown>) => {
        if (action === 'blueprint:get_materials') return { blueprintId: 61, lines: STORED };
        if (action === 'qm:search_catalog') return [{ id: 401, name: 'Quantum Coupling', source: 'platform' }, { id: 400, name: 'Power Cell', source: 'custom' }];
        if (action === 'warehouse:search_catalog') return [{ id: 77, name: 'Quartz (our catalogue)', source: 'custom' }, { id: 305, name: 'Quartz', source: 'platform' }];
        if (action === 'blueprint:set_materials') {
            if (refuse) throw new Error(refuse);
            saved = p;
            return { blueprintId: 61, lines: [] };
        }
        throw new Error(`unexpected ${action}`);
    });
});
const mount = () => render(<BillOfMaterialsDialog blueprint={BP} onClose={() => {}} />);
const save = () => screen.getByRole('button', { name: 'Save the bill' });
const qtyOf = (name: string) => within(screen.getAllByTestId('bill-line').find((l) => l.textContent?.includes(name)) as HTMLElement).getByRole('textbox');

describe('the bill of materials editor: catalogue lines only', () => {
    it('reads the stored bill in its order; Save waits for a change', async () => {
        mount();
        const lines = await screen.findAllByTestId('bill-line');
        expect(lines.map((l) => l.textContent)).toEqual([expect.stringContaining('Titanium'), expect.stringContaining('Power Cell')]);
        expect(qtyOf('Titanium')).toHaveValue('20');
        expect(save()).toBeDisabled();
        expect(h.rpc).toHaveBeenCalledWith('blueprint:get_materials', { blueprintId: 61 });
    });

    it('adds an armoury item and a platform commodity from the catalogue, never the org\'s own commodity row, and saves the bill', async () => {
        mount();
        await screen.findAllByTestId('bill-line');
        fireEvent.change(screen.getByTestId('bill-search'), { target: { value: 'qu' } });
        const hits = await screen.findByTestId('bill-hits', {}, { timeout: 2000 });
        expect(within(hits).queryByText('Quartz (our catalogue)')).toBeNull();
        // Power Cell is on the bill already: named, not offered.
        expect(within(hits).queryByRole('button', { name: /Power Cell/ })).toBeNull();
        fireEvent.click(within(hits).getByRole('button', { name: /Quantum Coupling/ }));
        fireEvent.change(screen.getByTestId('bill-search'), { target: { value: 'qua' } });
        fireEvent.click(within(await screen.findByTestId('bill-hits', {}, { timeout: 2000 })).getByRole('button', { name: /^Quartz/ }));
        fireEvent.change(qtyOf('Quartz'), { target: { value: '1,500' } });
        await act(async () => { fireEvent.click(save()); });
        expect(saved).toEqual({
            blueprintId: 61,
            lines: [
                { qmCatalogId: null, platformCommodityId: 300, quantity: 20 },
                { qmCatalogId: 400, platformCommodityId: null, quantity: 1 },
                { qmCatalogId: 401, platformCommodityId: null, quantity: 1 },
                { qmCatalogId: null, platformCommodityId: 305, quantity: 1500 },
            ],
        });
    });

    it('checks the draft by the writer\'s rule first: a quantity out of range is said and nothing is sent', async () => {
        mount();
        await screen.findAllByTestId('bill-line');
        fireEvent.change(qtyOf('Titanium'), { target: { value: '0' } });
        expect(screen.getAllByText(BILL_WORDS.QUANTITY).length).toBeGreaterThan(0);
        await act(async () => { fireEvent.click(save()); });
        expect(screen.getByTestId('bill-problem')).toHaveTextContent(BILL_WORDS.QUANTITY);
        expect(h.rpc).not.toHaveBeenCalledWith('blueprint:set_materials', expect.anything());
    });

    it('says the server\'s refusal in its words', async () => {
        refuse = 'That catalogue item is not available to this organization.';
        mount();
        await screen.findAllByTestId('bill-line');
        fireEvent.click(screen.getByRole('button', { name: 'Remove Power Cell' }));
        await act(async () => { fireEvent.click(save()); });
        expect(await screen.findByRole('alert')).toHaveTextContent('That catalogue item is not available to this organization.');
    });

    it('a frozen bill says so in the server\'s words, stays open with the draft, and is not said saved', async () => {
        refuse = BILL_RACE_WORDS.FROZEN;
        mount();
        await screen.findAllByTestId('bill-line');
        fireEvent.click(screen.getByRole('button', { name: 'Remove Power Cell' }));
        await act(async () => { fireEvent.click(save()); });
        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent('Not saved');
        expect(alert).toHaveTextContent('This bill is frozen while a craft has materials asked for. It can change once that craft is finished.');
        expect(h.addToast).not.toHaveBeenCalled();
        expect(screen.getAllByTestId('bill-line')).toHaveLength(STORED.length - 1);
    });

    it('a viewer who reads neither catalogue edits the bill as it stands and cannot add a line; nothing is searched', async () => {
        h.perms = new Set(['blueprint:register']);
        mount();
        await screen.findAllByTestId('bill-line');
        expect(screen.queryByTestId('bill-search')).toBeNull();
        expect(screen.getByTestId('bill-no-catalogue')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Remove Titanium' }));
        await act(async () => { fireEvent.click(save()); });
        expect(saved).toEqual({ blueprintId: 61, lines: [{ qmCatalogId: 400, platformCommodityId: null, quantity: 1 }] });
        expect(h.rpc.mock.calls.map((c) => c[0])).not.toContain('qm:search_catalog');
    });

    it('a bill that could not be read is Unavailable with Try again, never an empty bill', async () => {
        let fail = true;
        h.rpc.mockImplementation(async (action: string) => {
            if (action === 'blueprint:get_materials') { if (fail) throw new Error('down'); return { blueprintId: 61, lines: STORED }; }
            throw new Error(`unexpected ${action}`);
        });
        mount();
        expect(await screen.findByTestId('bill-unavailable')).toBeInTheDocument();
        expect(screen.queryByTestId('bill-empty')).toBeNull();
        fail = false;
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
        await waitFor(() => expect(screen.getAllByTestId('bill-line')).toHaveLength(2));
    });
});
