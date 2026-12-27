import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import type { OrgPlace, PlaceUsage } from '../types';

/**
 * The shared places panel (components/views/places/PlacesPanel.tsx), mounted in
 * Quartermaster › Settings and Warehouse › Places. Pins, by rendering it.
 *   - the list shows ACTIVE places, the pinned catalogue path above the label only when pinned;
 *   - a free row's Archive asks first ("Archive {name}?" / "You can restore it later.") and then
 *     sends `org:places:archive { placeId }`; a declined confirm writes nothing;
 *   - a row in use says what holds it and offers NO Archive, plus this module's way out; what the
 *     OTHER store module holds is named, with the way out when that module is switched off;
 *   - the counts come from the panel's own read (`withUsage`); a row without them offers no
 *     Archive, and counts that failed to load say so;
 *   - the server's refusal message is the toast description, and the list reloads either way;
 *   - every control is on org:places:manage and is hidden, never disabled, without it;
 *   - archived places sit in a collapsed "Archived (N)" list with Restore;
 *   - loading, empty and error states; the mount read asks for archived places only for a manager;
 *   - create and edit go through `org:places:create` / `org:places:update` (only what changed).
 */

const EMPTY: PlaceUsage = { stockRows: 0, qmItems: 0, openIssuances: 0, openRequests: 0, openKitAsks: 0, openStockAsks: 0 };

const place = (id: number, name: string, extra: Partial<OrgPlace> = {}): OrgPlace => ({
    id,
    organizationId: 'org-1',
    name,
    type: 'hangar',
    parentId: null,
    description: null,
    sortOrder: 0,
    createdAt: '2026-09-01T00:00:00Z',
    updatedAt: '2026-09-01T00:00:00Z',
    platformLocationId: null,
    platformPath: null,
    archivedAt: null,
    usage: { ...EMPTY },
    ...extra,
});

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    places: [] as unknown[],
    status: 'ready' as 'idle' | 'ready' | 'error',
    archivedCount: 0,
    refreshPlaces: vi.fn(async (_opts?: { includeArchived?: boolean; withUsage?: boolean }) => {}),
    orgMeta: null as null | { features?: Record<string, unknown> },
    rpcAction: vi.fn(async (_action: string, _payload?: unknown): Promise<unknown> => ({})),
    confirmAnswer: true,
    confirm: vi.fn(async (_opts: { title: string; message: string; confirmText?: string }) => h.confirmAnswer),
    addToast: vi.fn(),
}));

vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpcAction, orgMeta: h.orgMeta }) }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ hasPermission: (p: string) => h.perms.has(p) }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: h.confirm }) }));
vi.mock('../contexts/QuartermasterContext', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../contexts/QuartermasterContext')>()),
    useQuartermaster: () => ({ places: h.places, placesStatus: h.status, placesArchivedCount: h.archivedCount, refreshPlaces: h.refreshPlaces }),
}));

const PlacesPanel = (await import('../components/views/places/PlacesPanel')).default;
const { SubsetWatchContext } = await import('../contexts/useWatchSubset');

const MANAGE = ['org:places:view', 'org:places:manage'];
const BOTH_ON = { features: { quartermaster: { enabled: true }, warehouse: { enabled: true } } };
const READ = { includeArchived: true, withUsage: true };

beforeEach(() => {
    h.perms = new Set(MANAGE);
    h.status = 'ready';
    h.places = [];
    h.archivedCount = 0;
    h.orgMeta = BOTH_ON;
    h.confirmAnswer = true;
    h.refreshPlaces.mockClear();
    h.rpcAction.mockReset();
    h.rpcAction.mockImplementation(async () => ({}));
    h.confirm.mockClear();
    h.addToast.mockClear();
});

const row = (id: number) => screen.getByTestId(`place-${id}`);

describe('Places panel — the list', () => {
    it('shows active places only, with the catalogue path above the label when pinned', () => {
        h.places = [
            place(1, 'Grim HEX · Bay 3', { platformLocationId: 9, platformPath: 'Stanton > Crusader > Yela > Grim HEX' }),
            place(2, 'Main Hangar'),
            place(3, 'Old Depot', { archivedAt: '2026-09-10T00:00:00Z' }),
        ];
        render(<PlacesPanel module="warehouse" accent="cyan" />);
        const list = screen.getByRole('list', { name: 'Places' });
        expect(within(list).getAllByRole('listitem')).toHaveLength(2);
        expect(within(list).queryByText('Old Depot')).not.toBeInTheDocument();

        const pinned = within(row(1));
        const path = pinned.getByTestId('place-path');
        expect(path).toHaveTextContent('Stanton > Crusader > Yela > Grim HEX');
        // Path first, label below it.
        const label = pinned.getByRole('heading', { name: 'Grim HEX · Bay 3' });
        expect(path.compareDocumentPosition(label) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

        expect(within(row(2)).queryByTestId('place-path')).not.toBeInTheDocument();
        expect(within(row(2)).getByText('Hangar')).toBeInTheDocument();
    });

    it('reads the list on mount, asking for archived places and usage only for a manager', () => {
        render(<PlacesPanel module="warehouse" accent="cyan" />);
        expect(h.refreshPlaces).toHaveBeenCalledWith({ includeArchived: true, withUsage: true });

        h.refreshPlaces.mockClear();
        h.perms = new Set(['org:places:view']);
        render(<PlacesPanel module="quartermaster" accent="orange" />);
        expect(h.refreshPlaces).toHaveBeenCalledWith({ includeArchived: false, withUsage: false });
    });

    it('loading, empty and error states', () => {
        h.status = 'idle';
        const { unmount } = render(<PlacesPanel module="warehouse" accent="cyan" />);
        expect(document.querySelector('[aria-busy="true"]')).not.toBeNull();
        unmount();

        h.status = 'ready';
        h.places = [];
        const empty = render(<PlacesPanel module="warehouse" accent="cyan" />);
        expect(screen.getByText('No places')).toBeInTheDocument();
        expect(screen.getByText('Add a place to store stock.')).toBeInTheDocument();
        empty.unmount();

        // Every place archived: not "no places yet", for a manager (rows present) or a viewer (count only).
        h.places = [place(3, 'Old Depot', { archivedAt: '2026-09-10T00:00:00Z' })];
        const allArchived = render(<PlacesPanel module="warehouse" accent="cyan" />);
        expect(screen.getByText('All places are archived')).toBeInTheDocument();
        expect(screen.queryByText('No places')).not.toBeInTheDocument();
        allArchived.unmount();
        h.perms = new Set(['org:places:view']);
        h.places = [];
        h.archivedCount = 2;
        const viewer = render(<PlacesPanel module="warehouse" accent="cyan" />);
        expect(screen.getByText('All places are archived')).toBeInTheDocument();
        viewer.unmount();
        h.perms = new Set(MANAGE);
        h.archivedCount = 0;

        h.status = 'error';
        h.places = [];
        render(<PlacesPanel module="warehouse" accent="cyan" />);
        expect(screen.getByRole('alert')).toHaveTextContent("Couldn't load places");
        h.refreshPlaces.mockClear();
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        expect(h.refreshPlaces).toHaveBeenCalledWith(READ);
    });
});

describe('Places panel — archive', () => {
    it('a free row asks first, then archives by placeId and reloads', async () => {
        h.places = [place(3, 'Hangar 3')];
        render(<PlacesPanel module="warehouse" accent="cyan" />);
        h.refreshPlaces.mockClear();

        fireEvent.click(within(row(3)).getByRole('button', { name: 'Archive Hangar 3' }));
        await waitFor(() => expect(h.rpcAction).toHaveBeenCalledTimes(1));
        expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({
            title: 'Archive Hangar 3?',
            message: 'You can restore it later.',
            confirmText: 'Archive',
        }));
        expect(h.rpcAction).toHaveBeenCalledWith('org:places:archive', { placeId: 3 });
        await waitFor(() => expect(h.refreshPlaces).toHaveBeenCalledWith(READ));
        expect(h.addToast.mock.calls[0][0]).toBe('Archived Hangar 3');
    });

    it('a declined confirm writes nothing', async () => {
        h.confirmAnswer = false;
        h.places = [place(3, 'Hangar 3')];
        render(<PlacesPanel module="warehouse" accent="cyan" />);
        fireEvent.click(within(row(3)).getByRole('button', { name: 'Archive Hangar 3' }));
        await waitFor(() => expect(h.confirm).toHaveBeenCalledTimes(1));
        expect(h.rpcAction).not.toHaveBeenCalled();
    });

    it('a row in use says what holds it and offers no Archive', () => {
        h.places = [place(4, 'Busy Bay', { usage: { ...EMPTY, stockRows: 3, openRequests: 1 } })];
        render(<PlacesPanel module="warehouse" accent="cyan" />);
        expect(row(4)).toHaveTextContent('In use: 3 stock lines · 1 open request');
        expect(within(row(4)).queryByRole('button', { name: /Archive/ })).not.toBeInTheDocument();
        // Edit stays: an in-use place can still be renamed.
        expect(within(row(4)).getByRole('button', { name: 'Edit Busy Bay' })).toBeInTheDocument();
    });

    it('each usage kind alone blocks the archive', () => {
        const kinds: (keyof PlaceUsage)[] = ['stockRows', 'qmItems', 'openIssuances', 'openRequests', 'openKitAsks', 'openStockAsks'];
        h.places = kinds.map((k, i) => place(10 + i, `P${i}`, { usage: { ...EMPTY, [k]: 1 } }));
        render(<PlacesPanel module="quartermaster" accent="orange" />);
        for (let i = 0; i < kinds.length; i++) {
            expect(within(row(10 + i)).queryByRole('button', { name: `Archive P${i}` })).not.toBeInTheDocument();
            expect(row(10 + i)).toHaveTextContent(/In use( in Warehouse)?:/);
        }
    });

    it('offers this module’s way out, and only when this module holds the place', () => {
        const onShow = vi.fn();
        h.places = [
            place(5, 'Stocked', { usage: { ...EMPTY, stockRows: 2 } }),
            place(6, 'Kit only', { usage: { ...EMPTY, qmItems: 4 } }),
        ];
        const { unmount } = render(<PlacesPanel module="warehouse" accent="cyan" onShowUsage={onShow} />);
        fireEvent.click(within(row(5)).getByRole('button', { name: 'Show stock at Stocked' }));
        expect(onShow).toHaveBeenCalledWith(expect.objectContaining({ id: 5 }));
        expect(within(row(6)).queryByRole('button', { name: /Show/ })).not.toBeInTheDocument();
        // The QM counts still explain the missing Archive on a Warehouse screen, named as QM's.
        expect(row(6)).toHaveTextContent('In use in Quartermaster: 4 armoury items');
        unmount();

        render(<PlacesPanel module="quartermaster" accent="orange" onShowUsage={onShow} />);
        expect(within(row(6)).getByRole('button', { name: 'Show items at Kit only' })).toBeInTheDocument();
        expect(within(row(5)).queryByRole('button', { name: /Show/ })).not.toBeInTheDocument();
    });

    it('the server refusal lands as the toast description, and the list reloads', async () => {
        const refusal = 'It still holds 1 stock line.';
        h.rpcAction.mockImplementation(async () => { throw Object.assign(new Error(refusal), { code: 'PLACE_IN_USE' }); });
        h.places = [place(3, 'Hangar 3')];
        render(<PlacesPanel module="warehouse" accent="cyan" />);
        h.refreshPlaces.mockClear();

        fireEvent.click(within(row(3)).getByRole('button', { name: 'Archive Hangar 3' }));
        await waitFor(() => expect(h.addToast).toHaveBeenCalledTimes(1));
        const [title, , , opts] = h.addToast.mock.calls[0];
        expect(title).toBe("Can't archive Hangar 3");
        expect(opts).toEqual({ description: refusal });
        await waitFor(() => expect(h.refreshPlaces).toHaveBeenCalledWith(READ));
    });
});

describe('Places panel — permissions', () => {
    it('without org:places:manage every control is hidden, not disabled', () => {
        h.perms = new Set(['org:places:view']);
        h.places = [
            place(1, 'Free'),
            place(2, 'Busy', { usage: { ...EMPTY, stockRows: 1 } }),
            place(3, 'Gone', { archivedAt: '2026-09-10T00:00:00Z' }),
        ];
        render(<PlacesPanel module="warehouse" accent="cyan" />);
        expect(screen.queryByRole('button', { name: /New place/ })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /^Edit / })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /^Archive/ })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Restore/ })).not.toBeInTheDocument();
        expect(screen.queryByText(/Archived \(/)).not.toBeInTheDocument();
        // No disabled stand-ins either.
        for (const b of screen.queryAllByRole('button')) expect(b).not.toBeDisabled();
        // The fact of use is still shown.
        expect(row(2)).toHaveTextContent('In use: 1 stock line');
    });
});

describe('Places panel — no read permission', () => {
    it('renders nothing and reads nothing for a viewer who cannot read places', () => {
        h.perms = new Set();
        h.places = [place(1, 'Main Hangar')];
        const { container } = render(<PlacesPanel module="warehouse" accent="cyan" />);
        expect(container).toBeEmptyDOMElement();
        expect(h.refreshPlaces).not.toHaveBeenCalled();
    });
});

describe('Places panel — archived list', () => {
    it('is collapsed as "Archived (N)" and restores by placeId', async () => {
        h.places = [place(1, 'Live'), place(7, 'Old Depot', { archivedAt: '2026-09-10T00:00:00Z' })];
        render(<PlacesPanel module="warehouse" accent="cyan" />);
        const toggle = screen.getByRole('button', { name: 'Archived (1)' });
        expect(toggle).toHaveAttribute('aria-expanded', 'false');
        expect(screen.queryByTestId('archived-place-7')).not.toBeInTheDocument();

        fireEvent.click(toggle);
        expect(toggle).toHaveAttribute('aria-expanded', 'true');
        h.refreshPlaces.mockClear();
        fireEvent.click(screen.getByRole('button', { name: 'Restore Old Depot' }));
        await waitFor(() => expect(h.rpcAction).toHaveBeenCalledWith('org:places:restore', { placeId: 7 }));
        await waitFor(() => expect(h.refreshPlaces).toHaveBeenCalledWith(READ));
        expect(h.addToast.mock.calls[0][0]).toBe('Restored Old Depot');
    });
});

describe('Places panel — create and edit', () => {
    it('creates with a trimmed name, and offers only active places as a parent', async () => {
        h.places = [place(1, 'Stanton Depot'), place(2, 'Old Depot', { archivedAt: '2026-09-10T00:00:00Z' })];
        render(<PlacesPanel module="quartermaster" accent="orange" />);
        fireEvent.click(screen.getByRole('button', { name: /New place/ }));

        const form = screen.getByRole('form', { name: 'New place' });
        const parent = within(form).getByRole('combobox', { name: 'Parent' });
        const offered = within(parent).getAllByRole('option').map(o => o.textContent);
        expect(offered).toEqual(['None', 'Stanton Depot']);

        fireEvent.change(within(form).getByRole('textbox', { name: 'Name' }), { target: { value: '  Bay 9  ' } });
        fireEvent.change(within(form).getByRole('combobox', { name: 'Type' }), { target: { value: 'station' } });
        fireEvent.change(parent, { target: { value: '1' } });
        h.refreshPlaces.mockClear();
        fireEvent.click(screen.getByRole('button', { name: 'Add place' }));

        await waitFor(() => expect(h.rpcAction).toHaveBeenCalledWith('org:places:create', { name: 'Bay 9', type: 'station', parentId: 1 }));
        await waitFor(() => expect(h.refreshPlaces).toHaveBeenCalled());
        expect(screen.queryByRole('form', { name: 'New place' })).not.toBeInTheDocument();
    });

    it('a blank name cannot be submitted', () => {
        render(<PlacesPanel module="quartermaster" accent="orange" />);
        fireEvent.click(screen.getByRole('button', { name: /New place/ }));
        const form = screen.getByRole('form', { name: 'New place' });
        fireEvent.change(within(form).getByRole('textbox', { name: 'Name' }), { target: { value: '   ' } });
        fireEvent.submit(form);
        expect(h.rpcAction).not.toHaveBeenCalled();
    });

    it('an edit sends only what changed, and never offers the place or its children as its parent', async () => {
        h.places = [
            place(1, 'Station A'),
            place(3, 'Hangar 3', { parentId: 1, description: 'North wing' }),
            place(4, 'Bay 3A', { parentId: 3 }),
            place(5, 'Bay 3A-1', { parentId: 4 }),
        ];
        render(<PlacesPanel module="warehouse" accent="cyan" />);
        fireEvent.click(within(row(3)).getByRole('button', { name: 'Edit Hangar 3' }));
        const form = screen.getByRole('form', { name: 'Edit place' });
        const offered = within(within(form).getByRole('combobox', { name: 'Parent' })).getAllByRole('option').map(o => o.textContent);
        expect(offered).toEqual(['None', 'Station A']);

        fireEvent.change(within(form).getByRole('textbox', { name: 'Name' }), { target: { value: 'Hangar Three' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(h.rpcAction).toHaveBeenCalledWith('org:places:update', { placeId: 3, name: 'Hangar Three' }));
    });

    it('clearing a description or a parent sends null', async () => {
        h.places = [place(1, 'Station A'), place(3, 'Hangar 3', { parentId: 1, description: 'North wing' })];
        render(<PlacesPanel module="warehouse" accent="cyan" />);
        fireEvent.click(within(row(3)).getByRole('button', { name: 'Edit Hangar 3' }));
        const form = screen.getByRole('form', { name: 'Edit place' });
        fireEvent.change(within(form).getByRole('combobox', { name: 'Parent' }), { target: { value: '' } });
        fireEvent.change(within(form).getByRole('textbox', { name: 'Description' }), { target: { value: '' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(h.rpcAction).toHaveBeenCalledWith('org:places:update', { placeId: 3, parentId: null, description: null }));
    });

    it('an unchanged edit writes nothing and closes', async () => {
        h.places = [place(3, 'Hangar 3')];
        render(<PlacesPanel module="warehouse" accent="cyan" />);
        fireEvent.click(within(row(3)).getByRole('button', { name: 'Edit Hangar 3' }));
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(screen.queryByRole('form', { name: 'Edit place' })).not.toBeInTheDocument());
        expect(h.rpcAction).not.toHaveBeenCalled();
    });

    it('a failed save keeps the form open and shows the server message', async () => {
        h.rpcAction.mockImplementation(async () => { throw new Error('Select a parent place from the list.'); });
        h.places = [place(3, 'Hangar 3')];
        render(<PlacesPanel module="warehouse" accent="cyan" />);
        fireEvent.click(within(row(3)).getByRole('button', { name: 'Edit Hangar 3' }));
        const form = screen.getByRole('form', { name: 'Edit place' });
        fireEvent.change(within(form).getByRole('textbox', { name: 'Name' }), { target: { value: 'Renamed' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(h.addToast).toHaveBeenCalledTimes(1));
        expect(h.addToast.mock.calls[0][0]).toBe("Couldn't save the place");
        expect(h.addToast.mock.calls[0][3]).toEqual({ description: 'Select a parent place from the list.' });
        expect(screen.getByRole('form', { name: 'Edit place' })).toBeInTheDocument();
    });
});

// A place is shared, so what the OTHER store module holds is named, and when that module is
// switched off the row says how the place can be cleared.
describe('Places panel — what the other module holds', () => {
    const kit = { ...EMPTY, qmItems: 2, openIssuances: 1 };
    const stock = { ...EMPTY, stockRows: 3 };

    it('names the other module, on both screens', () => {
        h.places = [place(1, 'Hangar 2', { usage: stock })];
        const { unmount } = render(<PlacesPanel module="quartermaster" accent="orange" />);
        expect(within(row(1)).getByTestId('place-usage')).toHaveTextContent(/^In use in Warehouse: 3 stock lines$/);
        unmount();

        h.places = [place(1, 'Hangar 2', { usage: kit })];
        render(<PlacesPanel module="warehouse" accent="cyan" />);
        expect(within(row(1)).getByTestId('place-usage')).toHaveTextContent(/^In use in Quartermaster: 2 armoury items · 1 open issuance$/);
    });

    it('a supply ask is named by its store, and holds the place like anything else', () => {
        h.places = [place(1, 'Hangar 2', { usage: { ...EMPTY, openKitAsks: 2, openStockAsks: 1 } })];
        const { unmount } = render(<PlacesPanel module="warehouse" accent="cyan" />);
        const lines = () => within(within(row(1)).getByTestId('place-usage')).getAllByRole('paragraph').map(p => p.textContent);
        expect(lines()).toEqual(['In use: 1 supply request', 'In use in Quartermaster: 2 supply requests']);
        expect(within(row(1)).queryByRole('button', { name: 'Archive Hangar 2' })).not.toBeInTheDocument();
        unmount();
        render(<PlacesPanel module="quartermaster" accent="orange" />);
        expect(lines()).toEqual(['In use: 2 supply requests', 'In use in Warehouse: 1 supply request']);
    });

    it('a place both modules hold lists this module first, then the other, named', () => {
        h.places = [place(1, 'Hangar 2', { usage: { ...EMPTY, stockRows: 3, openRequests: 1, qmItems: 2, openIssuances: 1 } })];
        render(<PlacesPanel module="warehouse" accent="cyan" />);
        const lines = within(within(row(1)).getByTestId('place-usage')).getAllByRole('paragraph').map(p => p.textContent);
        expect(lines).toEqual([
            'In use: 3 stock lines · 1 open request',
            'In use in Quartermaster: 2 armoury items · 1 open issuance',
        ]);
    });

    it('when the other module is off, says how to clear the place: turn it on (a viewer who can)', () => {
        h.perms = new Set([...MANAGE, 'admin:config:features']);
        h.orgMeta = { features: { quartermaster: { enabled: true }, warehouse: { enabled: false } } };
        h.places = [place(1, 'Hangar 2', { usage: stock })];
        render(<PlacesPanel module="quartermaster" accent="orange" />);
        expect(row(1)).toHaveTextContent('In use in Warehouse: 3 stock lines');
        expect(within(row(1)).getByText('Turn Warehouse on to clear it.')).toBeInTheDocument();
    });

    it('…or ask an admin (a viewer who cannot switch modules); a module missing from the list is off', () => {
        h.orgMeta = { features: { warehouse: { enabled: true } } };
        h.places = [place(1, 'Hangar 2', { usage: kit })];
        render(<PlacesPanel module="warehouse" accent="cyan" />);
        expect(within(row(1)).getByText('Ask an admin to turn Quartermaster on.')).toBeInTheDocument();
        expect(screen.queryByText(/Turn Quartermaster on/)).not.toBeInTheDocument();
    });

    it('says nothing about a switch while the other module is on, or while the org is not loaded', () => {
        h.places = [place(1, 'Hangar 2', { usage: stock })];
        const { unmount } = render(<PlacesPanel module="quartermaster" accent="orange" />);
        expect(screen.queryByText(/turn Warehouse on|Warehouse on to clear/i)).not.toBeInTheDocument();
        unmount();
        h.orgMeta = null;
        render(<PlacesPanel module="quartermaster" accent="orange" />);
        expect(screen.queryByText(/turn Warehouse on|Warehouse on to clear/i)).not.toBeInTheDocument();
    });

    it('a place only this module holds names no module and needs no switch', () => {
        h.orgMeta = { features: { quartermaster: { enabled: true }, warehouse: { enabled: false } } };
        h.places = [place(1, 'Armory', { usage: kit })];
        render(<PlacesPanel module="quartermaster" accent="orange" />);
        expect(within(row(1)).getByTestId('place-usage')).toHaveTextContent(/^In use: 2 armoury items · 1 open issuance$/);
    });
});

// Usage comes only from the panel's own read. Until it lands a row's counts are unknown, and
// unknown is not free.
describe('Places panel — counts not loaded', () => {
    it('a row without counts offers no Archive', () => {
        h.places = [place(1, 'Hangar 3', { usage: undefined })];
        render(<PlacesPanel module="warehouse" accent="cyan" />);
        expect(within(row(1)).queryByRole('button', { name: /Archive/ })).not.toBeInTheDocument();
        expect(within(row(1)).getByRole('button', { name: 'Edit Hangar 3' })).toBeInTheDocument();
    });

    it('counts still missing once the panel\'s read has settled: says so, and Try again asks for them', async () => {
        h.places = [place(1, 'Hangar 3', { usage: undefined })];
        render(<PlacesPanel module="warehouse" accent="cyan" />);
        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent("Couldn't load place contents");
        h.refreshPlaces.mockClear();
        fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
        expect(h.refreshPlaces).toHaveBeenCalledWith(READ);
    });

    it('never while the panel\'s read is still on its way', () => {
        h.refreshPlaces.mockImplementationOnce(() => new Promise<void>(() => {}));
        h.places = [place(1, 'Hangar 3', { usage: undefined })];
        render(<PlacesPanel module="warehouse" accent="cyan" />);
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('never for a viewer, who is never sent counts', async () => {
        h.perms = new Set(['org:places:view']);
        h.places = [place(1, 'Hangar 3', { usage: undefined })];
        render(<PlacesPanel module="warehouse" accent="cyan" />);
        await waitFor(() => expect(h.refreshPlaces).toHaveBeenCalled());
        await Promise.resolve();
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
});

describe('Places panel — the form owns Escape', () => {
    it('Escape mid-save neither closes the form nor reaches anything behind it', async () => {
        let finish: () => void = () => {};
        h.rpcAction.mockImplementation(() => new Promise(resolve => { finish = () => resolve({}); }));
        const behind = vi.fn();
        const onDocument = vi.fn();
        document.addEventListener('keydown', onDocument);
        try {
            render(<div onKeyDown={behind}><PlacesPanel module="warehouse" accent="cyan" /></div>);
            fireEvent.click(screen.getByRole('button', { name: /New place/ }));
            const form = screen.getByRole('form', { name: 'New place' });
            const name = within(form).getByRole('textbox', { name: 'Name' });
            fireEvent.change(name, { target: { value: 'Bay 9' } });
            fireEvent.click(screen.getByRole('button', { name: 'Add place' }));
            await waitFor(() => expect(h.rpcAction).toHaveBeenCalledTimes(1));

            const notCancelled = fireEvent.keyDown(name, { key: 'Escape' });
            expect(notCancelled).toBe(false);
            expect(screen.getByRole('form', { name: 'New place' })).toBeInTheDocument();
            expect(behind).not.toHaveBeenCalled();
            expect(onDocument).not.toHaveBeenCalled();

            finish();
            await waitFor(() => expect(screen.queryByRole('form', { name: 'New place' })).not.toBeInTheDocument());
        } finally {
            document.removeEventListener('keydown', onDocument);
        }
    });

    it('Escape at rest closes the form, and still reaches nothing behind it', () => {
        const behind = vi.fn();
        render(<div onKeyDown={behind}><PlacesPanel module="warehouse" accent="cyan" /></div>);
        fireEvent.click(screen.getByRole('button', { name: /New place/ }));
        fireEvent.keyDown(within(screen.getByRole('form', { name: 'New place' })).getByRole('textbox', { name: 'Name' }), { key: 'Escape' });
        expect(screen.queryByRole('form', { name: 'New place' })).not.toBeInTheDocument();
        expect(behind).not.toHaveBeenCalled();
    });
});

// The panel holds a watch on the places while it is open (a signal re-reads them only then), for a viewer who may read them.
describe('PlacesPanel watches the places while open', () => {
    it('holds the watch while mounted, lets it go when it leaves, and holds none for a viewer who may not read them', () => {
        const held = new Map<string, number>();
        const watch = vi.fn((subset: string) => {
            held.set(subset, (held.get(subset) ?? 0) + 1);
            return () => { held.set(subset, (held.get(subset) ?? 0) - 1); };
        });
        const heldNow = () => [...held].filter(([, n]) => n > 0).map(([k]) => k).sort();
        const view = render(<SubsetWatchContext value={watch}><PlacesPanel module="warehouse" accent="cyan" /></SubsetWatchContext>);
        expect(heldNow()).toEqual(['places']);
        view.unmount();
        expect(heldNow()).toEqual([]);
        h.perms = new Set();
        render(<SubsetWatchContext value={watch}><PlacesPanel module="warehouse" accent="cyan" /></SubsetWatchContext>);
        expect(heldNow()).toEqual([]);
    });
});
