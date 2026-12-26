import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { QmCatalogItem } from '../types';

// An org's own kit item is edited in its row on Quartermaster › Catalogue (the Warehouse catalogue's pattern). Edit is a
// qm:admin holder's, on the org's rows only, never a platform row's; each change writes only its own column through
// qm:update_catalog_item and reads the list again; a name is required and refused before the call; a refusal is said on
// that field's SaveLine, never a toast.

const h = vi.hoisted(() => ({
    rpc: vi.fn(async (_a: string, _p?: Record<string, unknown>): Promise<unknown> => null),
    refresh: vi.fn(),
    addToast: vi.fn(),
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: async () => true }) }));

const { default: QmCatalogTab } = await import('../components/views/quartermaster/QmCatalogTab');

const item = (id: number, name: string, x: Partial<QmCatalogItem> = {}): QmCatalogItem => ({
    id, organizationId: 'o', slug: name.toLowerCase(), name, category: 'weapon', subcategory: 'Rifle', attributes: {}, source: 'custom',
    thumbnailUrl: null, wikiUrl: null, sizeLabel: null, companyName: null, isVehicleItem: false, quality: null, ...x,
} as QmCatalogItem);

const tab = (canAdmin = true, catalog = [item(500, 'P4-AR', { thumbnailUrl: 'https://cdn.example.com/p4.png' })]) =>
    <QmCatalogTab catalog={catalog} status="ready" canAdmin={canAdmin} onRefresh={h.refresh} onRetry={vi.fn()} adding={false} onAdding={vi.fn()} />;

beforeEach(() => {
    h.rpc.mockReset();
    h.rpc.mockImplementation(async (a: string) => (a === 'qm:search_catalog' ? [item(600, 'Platform rifle', { organizationId: null, source: 'platform' })] : {}));
    h.refresh.mockClear();
    h.addToast.mockClear();
});
afterEach(cleanup);

const openEditor = () => {
    fireEvent.click(screen.getByRole('button', { name: 'Edit P4-AR' }));
    return screen.getByTestId('kit-item-editor');
};

describe('Quartermaster › Catalogue: Edit in the row', () => {
    it("Edit is on the org's rows for qm:admin, never on a platform row, and hidden without qm:admin", async () => {
        const { rerender } = render(tab());
        expect(screen.getByRole('button', { name: 'Edit P4-AR' })).toBeInTheDocument();
        fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Platform' } });
        fireEvent.click(await screen.findByRole('button', { name: 'Search the game catalogue too' }));
        const platform = await screen.findByTestId('qm-catalogue-platform');
        expect(await within(platform).findByText('Platform rifle')).toBeInTheDocument();
        expect(within(platform).queryByRole('button', { name: /^Edit/ })).toBeNull();
        rerender(tab(false));
        fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } });
        await screen.findByText('P4-AR');
        expect(screen.queryByRole('button', { name: 'Edit P4-AR' })).toBeNull();
    });

    it('Open the wiki where the item carries a safe link, on an org row for any reader and on a platform row; none otherwise', async () => {
        const wikiUrl = 'https://starcitizen.tools/P4-AR';
        h.rpc.mockImplementation(async () => [item(600, 'Platform rifle', { organizationId: null, source: 'platform', wikiUrl: 'https://starcitizen.tools/Rifle' })]);
        render(tab(false, [item(500, 'P4-AR', { wikiUrl }), item(501, 'Bare'), item(502, 'Unsafe', { wikiUrl: 'javascript:alert(1)' })]));
        const links = screen.getAllByRole('link');
        expect(links).toHaveLength(1);
        expect(links[0]).toHaveAccessibleName('Open the wiki for P4-AR');
        expect(links[0]).toHaveTextContent('Open the wiki');
        expect(links[0]).toHaveAttribute('href', wikiUrl);
        expect(links[0]).toHaveAttribute('target', '_blank');
        expect(links[0].getAttribute('rel')).toContain('noopener');
        fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Platform' } });
        fireEvent.click(await screen.findByRole('button', { name: 'Search the game catalogue too' }));
        expect(await screen.findByRole('link', { name: 'Open the wiki for Platform rifle' })).toHaveAttribute('href', 'https://starcitizen.tools/Rifle');
    });

    it('each change writes only its own column, then reads the list again', async () => {
        render(tab());
        const editor = openEditor();
        await act(async () => { fireEvent.change(within(editor).getByRole('combobox'), { target: { value: 'armor' } }); });
        expect(h.rpc).toHaveBeenCalledWith('qm:update_catalog_item', { catalogId: 500, category: 'armor' });
        await waitFor(() => expect(h.refresh).toHaveBeenCalled());

        const name = within(editor).getByDisplayValue('P4-AR');
        fireEvent.change(name, { target: { value: 'P4-AR Mk2' } });
        await act(async () => { fireEvent.blur(name); });
        expect(h.rpc).toHaveBeenCalledWith('qm:update_catalog_item', { catalogId: 500, name: 'P4-AR Mk2' });

        const type = within(editor).getByDisplayValue('Rifle');
        fireEvent.change(type, { target: { value: '' } });
        await act(async () => { fireEvent.blur(type); });
        expect(h.rpc).toHaveBeenCalledWith('qm:update_catalog_item', { catalogId: 500, subcategory: null });

        await act(async () => { fireEvent.click(within(editor).getByRole('button', { name: 'Remove' })); });
        expect(h.rpc).toHaveBeenCalledWith('qm:update_catalog_item', { catalogId: 500, thumbnailUrl: null });
        for (const [, payload] of h.rpc.mock.calls.filter(([a]) => a === 'qm:update_catalog_item')) {
            expect(Object.keys(payload ?? {})).toHaveLength(2);
        }
    });

    it('an empty name is refused before the call; a refusal is said on the field, never a toast', async () => {
        render(tab());
        const editor = openEditor();
        const name = within(editor).getByDisplayValue('P4-AR');
        fireEvent.change(name, { target: { value: '   ' } });
        await act(async () => { fireEvent.blur(name); });
        expect(within(editor).getByText('Name the item.')).toBeInTheDocument();
        expect(h.rpc).not.toHaveBeenCalledWith('qm:update_catalog_item', expect.anything());

        h.rpc.mockImplementation(async () => { throw new Error('That is no longer available.'); });
        await act(async () => { fireEvent.change(within(editor).getByRole('combobox'), { target: { value: 'misc' } }); });
        expect(await within(editor).findByText(/Not saved\. That is no longer available\./)).toBeInTheDocument();
        expect(h.addToast).not.toHaveBeenCalled();
    });
});
