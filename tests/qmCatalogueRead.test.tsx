import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

// Quartermaster's catalogue is the org's own only once its bundle has landed. Until then the list waits, a read that failed
// says so with Try again, and the new-stock form opens on the search rather than on a name typed by hand.

const h = vi.hoisted(() => ({
    status: 'loading' as 'loading' | 'ready' | 'error',
    catalog: [] as unknown[],
    refresh: vi.fn(async () => undefined),
    create: vi.fn(),
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: { id: 1 }, hasPermission: () => true }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: async () => null, orgMeta: { features: { quartermaster: { enabled: true } } } }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: [], rosterState: 'loaded' }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: async () => true }) }));
vi.mock('../contexts/QuartermasterContext', async (orig) => ({
    ...(await orig<typeof import('../contexts/QuartermasterContext')>()),
    useQuartermaster: () => ({
        qmOverview: null, qmCatalog: h.catalog, qmCatalogStatus: h.status, refreshQuartermaster: h.refresh, places: [], placesStatus: 'ready', refreshPlaces: async () => undefined,
    }),
}));
vi.mock('../hooks/useJumpTo', () => ({ useViewGateContext: () => ({ hasPermission: () => true, isClient: false, features: {} }) }));
vi.mock('../lib/viewGates', () => ({ canOpenView: () => true }));
vi.mock('../hooks/useStoreCounts', () => ({ usePublishStoreCount: () => undefined, viewerKey: () => 'v' }));
vi.mock('../components/views/logistics/logisticsReads', async (orig) => ({
    ...(await orig<typeof import('../components/views/logistics/logisticsReads')>()),
    fetchMine: async () => ({ counts: { state: 'unavailable' } }), fetchQmFigures: async () => ({ pendingRequests: 0 }),
}));
vi.mock('../components/views/logistics/LogisticsHeader', () => ({ default: () => null, StorePageTabs: () => null }));
vi.mock('../components/views/quartermaster/armoury/ArmouryPage', () => ({
    default: ({ actions }: { actions: { createStock: () => void } }) => <button type="button" onClick={actions.createStock}>new stock</button>,
}));
vi.mock('../components/views/quartermaster/CreateInventoryModal', () => ({
    default: ({ hasOrgCatalogItems }: { hasOrgCatalogItems: boolean }) => <output data-testid="create">{String(hasOrgCatalogItems)}</output>,
}));

const { default: QuartermasterView } = await import('../components/views/quartermaster/QuartermasterView');
const NONE = /No items of the org.s own yet\.|None of the org.s items match\./;

beforeEach(() => { h.status = 'loading'; h.catalog = []; h.refresh.mockClear(); });
afterEach(cleanup);

describe("the org's catalogue", () => {
    it('waits, then says it failed with Try again, then says none', () => {
        const { rerender } = render(<QuartermasterView page="catalogue" />);
        expect(screen.getByLabelText("Reading the org's items")).toBeInTheDocument();
        expect(document.body.textContent).not.toMatch(NONE);
        fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'rifle' } });
        expect(document.body.textContent).not.toMatch(NONE);
        h.status = 'error';
        rerender(<QuartermasterView page="catalogue" />);
        expect(document.body).toHaveTextContent("Couldn't read the org's items.");
        expect(document.body.textContent).not.toMatch(NONE);
        h.refresh.mockClear();
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        expect(h.refresh).toHaveBeenCalledTimes(1);
        cleanup();
        h.status = 'ready';
        render(<QuartermasterView page="catalogue" />);
        expect(document.body.textContent).toMatch(NONE);
    });

    it('new stock opens on the search while the list is not read, and by hand only for an org that has none', () => {
        for (const [status, said] of [['loading', 'true'], ['error', 'true'], ['ready', 'false']] as const) {
            h.status = status;
            render(<QuartermasterView page="armoury" />);
            fireEvent.click(screen.getByRole('button', { name: 'new stock' }));
            expect(screen.getByTestId('create')).toHaveTextContent(said);
            cleanup();
        }
    });
});
