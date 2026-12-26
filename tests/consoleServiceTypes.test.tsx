import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

// =============================================================================
// Admin Console › Server › Service types, a console page off LegacyMount (the v15 tab and its WindowFrame dialog gone).
//   - the page opens on admin:config:servicetypes, the permission its three writes sit on, and is mapped to its own page;
//   - its rows: glyph, name, description, the Discord channel or the default one, Offered / Hidden; search and Status filter;
//   - New service type and Edit open the kit dialog, which refuses a nameless or iconless type and a bad channel id in words
//     before any write, and sends exactly the six named fields (and the id on an edit), never anything else of the row;
//   - Delete confirms first; a refusal is said in the server's words.
// =============================================================================

const h = vi.hoisted(() => ({
    add: vi.fn(),
    update: vi.fn(),
    del: vi.fn(),
    confirm: vi.fn(),
    types: [] as unknown[],
}));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({ serviceTypes: h.types, addServiceType: h.add, updateServiceType: h.update, deleteServiceType: h.del }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: h.confirm, addToast: vi.fn() }) }));
vi.mock('../components/views/admin/console/shell/ConsolePage', () => ({
    default: ({ actions, meta, children }: { actions?: React.ReactNode; meta?: React.ReactNode; children?: React.ReactNode }) => (
        <div data-console-page-stub=""><div data-testid="stub-actions">{actions}</div><div data-testid="stub-meta">{meta}</div>{children}</div>
    ),
}));

const { default: ServiceTypesPage } = await import('../components/views/admin/console/platform/ServiceTypesPage');
// The area's registry file, loaded here rather than through the lazy map (CONSOLE_REGISTRY names it by the same export).
const area = await import('../components/views/admin/console/registry/platform');
const { canOpenPage } = await import('../lib/adminConsole/pages');
const { drawnColour, fitColourForGround, MARK_FLOOR } = await import('../lib/orgTheme');

const RESCUE = { id: 3, name: 'Rescue', icon: 'fa-solid fa-kit-medical', color: '#ff0000', description: 'Medical pick-up.', isActive: true, discordChannelId: '123456789012345678', organizationId: 'org-1', createdAt: 'x' };
const MINING = { id: 5, name: 'Mining', icon: 'fa-solid fa-gem', color: '#00ff00', description: '', isActive: false };
const mount = () => render(<ServiceTypesPage page="platform.servicetypes" item={null} />);
const dialog = () => screen.getByTestId('service-type-dialog');

beforeEach(() => {
    h.types = [RESCUE, MINING];
    h.add.mockReset().mockResolvedValue(undefined);
    h.update.mockReset().mockResolvedValue(undefined);
    h.del.mockReset().mockResolvedValue(undefined);
    h.confirm.mockReset().mockResolvedValue(true);
});
afterEach(cleanup);

describe('the page', () => {
    it('opens on admin:config:servicetypes and is its own page, not a legacy mount', () => {
        expect(canOpenPage(['admin:config:servicetypes'], 'platform.servicetypes', () => true)).toBe(true);
        expect(canOpenPage(['admin:access'], 'platform.servicetypes', () => true)).toBe(false);
        render(<area.ServiceTypesPage page="platform.servicetypes" item={null} />);
        expect(screen.getByTestId('service-types-page')).toBeInTheDocument();
        expect(document.querySelector('[data-console-legacy-body]')).toBeNull();
    });

    it('draws each type A to Z with its channel or the default, and Offered or Hidden', () => {
        mount();
        const names = [...document.querySelectorAll('[data-service-type-name]')].map((n) => n.textContent);
        expect(names).toEqual(['Mining', 'Rescue']);
        expect(screen.getByText('Medical pick-up.')).toBeInTheDocument();
        expect(screen.getByText('…5678')).toBeInTheDocument();
        expect(screen.getByText('Default channel')).toBeInTheDocument();
        expect(document.querySelector('[data-service-type-status="3"]')).toHaveTextContent('Offered');
        expect(document.querySelector('[data-service-type-status="5"]')).toHaveTextContent('Hidden');
        expect(screen.getByTestId('stub-meta')).toHaveTextContent('2 types · 1 hidden');
    });

    it('search narrows the rows, and says so when nothing matches', () => {
        mount();
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search service types' }), { target: { value: 'medical' } });
        expect([...document.querySelectorAll('[data-service-type-name]')].map((n) => n.textContent)).toEqual(['Rescue']);
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search service types' }), { target: { value: 'zzz' } });
        expect(screen.getByText('No service type matches these filters.')).toBeInTheDocument();
    });

    it('with none yet, says so and still offers New service type', () => {
        h.types = [];
        mount();
        expect(screen.getByText('No service types yet.')).toBeInTheDocument();
        expect(within(screen.getByTestId('stub-actions')).getByRole('button', { name: /New service type/ })).toBeInTheDocument();
    });
});

describe('the dialog', () => {
    it('refuses a type with no name or icon, and a channel id that is not one, before any write', async () => {
        mount();
        fireEvent.click(screen.getByTestId('service-type-new'));
        // The browser's own check refuses an empty required field; blanks pass it, and the page's words catch them.
        fireEvent.change(screen.getByTestId('service-type-name'), { target: { value: '   ' } });
        fireEvent.change(screen.getByTestId('service-type-icon'), { target: { value: '  ' } });
        fireEvent.change(screen.getByTestId('service-type-channel'), { target: { value: '12ab' } });
        fireEvent.click(screen.getByTestId('service-type-save'));
        expect(await within(dialog()).findByText('Give the type a name.')).toBeInTheDocument();
        expect(within(dialog()).getByText('Give it an icon, such as fa-solid fa-truck.')).toBeInTheDocument();
        expect(within(dialog()).getByText('A Discord channel ID is 17 to 19 digits.')).toBeInTheDocument();
        expect(h.add).not.toHaveBeenCalled();
    });

    it('a new type sends exactly the six fields, trimmed', async () => {
        mount();
        fireEvent.click(screen.getByTestId('service-type-new'));
        fireEvent.change(screen.getByTestId('service-type-name'), { target: { value: '  Transport ' } });
        fireEvent.change(screen.getByTestId('service-type-icon'), { target: { value: 'fa-solid fa-truck' } });
        fireEvent.change(screen.getByTestId('service-type-description'), { target: { value: 'Cargo runs.' } });
        fireEvent.click(screen.getByTestId('service-type-active'));
        fireEvent.click(screen.getByTestId('service-type-save'));
        await waitFor(() => expect(h.add).toHaveBeenCalledTimes(1));
        expect(h.add).toHaveBeenCalledWith({ name: 'Transport', description: 'Cargo runs.', icon: 'fa-solid fa-truck', color: '#38bdf8', isActive: false, discordChannelId: '' });
        await waitFor(() => expect(screen.queryByTestId('service-type-dialog')).toBeNull());
    });

    // Sweep (recorded item): a stored null icon crashed the dialog (the page's ErrorBoundary took the page down), and an
    // untouched Edit wrote an empty colour as the default. Mutants: `icon: type.icon` crashes here; `type.color || DEFAULT`
    // sends #38bdf8.
    it('an Edit on a type stored with no icon and no colour opens, and saves the colour as stored', async () => {
        h.types = [{ id: 9, name: 'Escort', icon: null, color: '', description: null, isActive: true, discordChannelId: null }];
        mount();
        fireEvent.click(screen.getByRole('button', { name: 'Edit Escort' }));
        expect((screen.getByTestId('service-type-icon') as HTMLInputElement).value).toBe('');
        fireEvent.change(screen.getByTestId('service-type-icon'), { target: { value: 'fa-solid fa-shield' } });
        fireEvent.click(screen.getByTestId('service-type-save'));
        await waitFor(() => expect(h.update).toHaveBeenCalledTimes(1));
        expect(h.update).toHaveBeenCalledWith({ id: 9, name: 'Escort', description: '', icon: 'fa-solid fa-shield', color: '', isActive: true, discordChannelId: '' });
    });

    it('an edit opens on the type and sends its id with the six fields, never the rest of the row', async () => {
        mount();
        fireEvent.click(screen.getByRole('button', { name: 'Edit Rescue' }));
        expect((screen.getByTestId('service-type-name') as HTMLInputElement).value).toBe('Rescue');
        expect((screen.getByTestId('service-type-channel') as HTMLInputElement).value).toBe('123456789012345678');
        fireEvent.change(screen.getByTestId('service-type-channel'), { target: { value: '' } });
        fireEvent.click(screen.getByTestId('service-type-save'));
        await waitFor(() => expect(h.update).toHaveBeenCalledTimes(1));
        expect(h.update).toHaveBeenCalledWith({ id: 3, name: 'Rescue', description: 'Medical pick-up.', icon: 'fa-solid fa-kit-medical', color: '#ff0000', isActive: true, discordChannelId: '' });
        expect(h.add).not.toHaveBeenCalled();
    });

    it('a refused save stays open and says the server\'s words', async () => {
        h.update.mockRejectedValue(new Error('A Discord channel ID must be 17 to 19 digits. (ref: abc)'));
        mount();
        fireEvent.click(screen.getByRole('button', { name: 'Edit Rescue' }));
        fireEvent.click(screen.getByTestId('service-type-save'));
        expect(await screen.findByTestId('service-type-refusal')).toHaveTextContent('A Discord channel ID must be 17 to 19 digits.');
        expect(screen.getByTestId('service-type-refusal')).not.toHaveTextContent('ref:');
        expect(screen.getByTestId('service-type-dialog')).toBeInTheDocument();
    });
});

describe('delete', () => {
    it('confirms first and deletes by id', async () => {
        mount();
        fireEvent.click(screen.getByRole('button', { name: 'Delete Mining' }));
        await waitFor(() => expect(h.del).toHaveBeenCalledWith(5));
        expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Delete Mining?', variant: 'danger' }));
    });

    it('a declined confirm writes nothing', async () => {
        h.confirm.mockResolvedValue(false);
        mount();
        fireEvent.click(screen.getByRole('button', { name: 'Delete Mining' }));
        await waitFor(() => expect(h.confirm).toHaveBeenCalled());
        expect(h.del).not.toHaveBeenCalled();
    });

    it('a refusal is said in the server\'s words', async () => {
        h.del.mockRejectedValue(new Error('Failed to delete service type'));
        mount();
        fireEvent.click(screen.getByRole('button', { name: 'Delete Mining' }));
        expect(await screen.findByTestId('service-type-delete-refusal')).toHaveTextContent('Mining was not deleted. Failed to delete service type');
    });
});

// Light mode, item 5: a service type's glyph is data drawn in code, so the list and the dialog's preview draw its stored
// colour through lib/orgTheme.ts pickedColour (fitted for a mark on the ground worn, as stored where it clears); the picker
// holds the stored value. Killed by drawing `t.color` (or the dialog's `d.color`) raw on light, by fitting on dark a colour
// that clears there, or by drawing raw on dark a navy picked on light (1.1:1 on dark, unseen by every member on Dark).
describe('light mode: the glyph drawn for the ground the page wears', () => {
    const rgbOf = (hex: string) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;
    const glyph = (cls: string, root: ParentNode = document) => root.querySelector(`i.${cls}`) as HTMLElement;
    afterEach(() => document.body.removeAttribute('data-ground'));

    it('on dark each glyph is its stored colour, value for value', () => {
        mount();
        expect(glyph('fa-gem').style.color).toBe('rgb(0, 255, 0)');
        expect(glyph('fa-kit-medical').style.color).toBe('rgb(255, 0, 0)');
    });

    it('on dark a navy picked on light is lifted in the list and the preview; the picker keeps it', () => {
        h.types = [RESCUE, MINING, { id: 7, name: 'Night', icon: 'fa-solid fa-moon', color: '#0f172a', description: '', isActive: true }];
        mount();
        const lifted = fitColourForGround('#0f172a', 'dark', MARK_FLOOR)!;
        expect(lifted.adjusted).toBe(true);
        expect(glyph('fa-moon').style.color).toBe(rgbOf(lifted.color));
        fireEvent.click(screen.getByRole('button', { name: 'Edit Night' }));
        expect(glyph('fa-moon', dialog()).style.color).toBe(rgbOf(lifted.color));
        expect((screen.getByTestId('service-type-colour') as HTMLInputElement).value).toBe('#0f172a');
    });

    it('on light a colour that fails 3:1 is fitted in the list and the preview; one that clears is as stored; the picker keeps it', () => {
        document.body.setAttribute('data-ground', 'light');
        mount();
        const fitted = drawnColour('#00ff00', 'light', MARK_FLOOR)!;
        expect(fitted).not.toBe('#00ff00');
        expect(glyph('fa-gem').style.color).toBe(rgbOf(fitted));
        expect(glyph('fa-kit-medical').style.color).toBe('rgb(255, 0, 0)');
        fireEvent.click(screen.getByRole('button', { name: 'Edit Mining' }));
        expect(glyph('fa-gem', dialog()).style.color).toBe(rgbOf(fitted));
        expect((screen.getByTestId('service-type-colour') as HTMLInputElement).value).toBe('#00ff00');
    });
});
