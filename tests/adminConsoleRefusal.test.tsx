import React, { useEffect } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup } from '@testing-library/react';
import type { ConsolePageId } from '../lib/adminConsole/pages';

// =============================================================================
// A console page the viewer cannot open is never DRAWN, not even for the one render between the address naming it
// and the console going Home (AdminPanelView draws Home in its place while the address is corrected). Member
// capacity stands in for every page: a spy counts its mounts. Its code is loaded first, as an owner opening it
// would, so a refusal that let it render would render it at once rather than wait on the import.
// =============================================================================

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    mounts: 0,
    formatDate: Object.assign((s?: string | null) => String(s ?? ''), { prefs: { timezone: 'UTC' } }),
}));

vi.mock('../components/views/admin/console/platform/CapacityPage', () => ({
    default: function CapacitySpy() {
        useEffect(() => { h.mounts += 1; }, []);
        return <p data-testid="capacity-spy">capacity</p>;
    },
}));
vi.mock('../services/apiService', () => ({
    default: { getStateSubset: async () => (await import('./fixtures/consoleCanvasOrg')).canvasHome() },
}));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({
        currentUser: { id: 7, name: 'Jim Halloran', roleId: 4, permissions: [...h.perms], timezone: 'UTC' },
        hasPermission: (p: string) => h.perms.has(p),
    }),
    useFormatDate: () => h.formatDate,
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({
        orgMeta: { features: {}, memberCount: 412, memberLimit: 500, clientRoleId: 1 },
        governmentsFeatureConfig: { enabled: false },
        rpcAction: vi.fn(async () => ({})),
        refreshMainState: vi.fn(async () => undefined),
    }),
}));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ roles: [{ id: 4, name: 'Admin' }], allUsers: [], members: [], onDutyCount: 0, dutyMode: 'availability' }) }));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({ brandingConfig: { name: 'Jim’s Rescue', iconUrl: '' }, discordConfig: {}, radioConfig: {}, aiConfig: {}, publicPageConfig: {}, themeConfig: {} }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ openIssueEamModal: vi.fn() }) }));

const { NavigationProvider, useNavigation } = await import('../contexts/NavigationContext');
const AdminPanelView = (await import('../components/views/admin/AdminPanelView')).default;

function Open({ page }: { page: ConsolePageId }) {
    const { openConsole } = useNavigation();
    useEffect(() => { openConsole(page, null); }, []); // eslint-disable-line react-hooks/exhaustive-deps -- open once
    return null;
}
function Probe() {
    const { consolePage, activeView } = useNavigation();
    return <span data-testid="where">{`${activeView}:${consolePage}`}</span>;
}
const Console = ({ page }: { page: ConsolePageId }) => (
    <NavigationProvider>
        <Open page={page} />
        <AdminPanelView />
        <Probe />
    </NavigationProvider>
);

beforeEach(() => { h.mounts = 0; });
afterEach(cleanup);

describe('a refused console page', () => {
    it('is never drawn, not even for the render before the console goes Home', async () => {
        // A roster reader opens Member capacity: the page draws (and its code is now loaded).
        h.perms = new Set(['admin:view:roster']);
        render(<Console page="platform.capacity" />);
        expect(await screen.findByTestId('capacity-spy')).toBeInTheDocument();
        // The mount effect runs after the paint findBy saw: wait for it (read at once, this raced under load).
        await waitFor(() => expect(h.mounts).toBe(1));
        cleanup();

        // A comms officer named at the same address: Home, and the page never mounted at all.
        h.mounts = 0;
        h.perms = new Set(['admin:config:discord']);
        render(<Console page="platform.capacity" />);
        await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('admin:home'));
        await screen.findByRole('heading', { level: 1 });
        expect(screen.queryByTestId('capacity-spy')).toBeNull();
        expect(h.mounts).toBe(0);
    });
});
