import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';

// =============================================================================
// The Alerts card's emergency line reads ROLE grants
// =============================================================================
// Who receives an emergency message is decided by roles (the server's recipient set: lib/db/eam.ts, rolesHoldingPermission),
// so the Alerts card says "emergency messages reach this device" only for a member whose ROLE makes them a recipient. A
// staff view permission that only an office gives never draws it.

const h = vi.hoisted(() => ({
    currentUser: null as null | Record<string, unknown>,
}));

vi.mock('../contexts/SessionContext', () => ({ useSession: () => ({ currentUser: h.currentUser }) }));
vi.mock('../contexts/PushNotificationContext', () => ({
    usePushNotification: () => ({ isPushActive: true, subscribeToPush: async () => undefined, checkPushSubscription: async () => true }),
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: async () => ({}), orgMeta: { clientRoleId: 1 } }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: () => undefined }) }));

const { default: AlertsCard } = await import('../components/views/personnel/settings/AlertsCard');

const member = (over: Record<string, unknown>) => ({ id: 5, name: 'Kael', role: 'Member', roleId: 2, ...over });

beforeEach(() => { h.currentUser = null; });
afterEach(() => { cleanup(); });

describe('the Alerts card', () => {
    it('a staff view permission only an office gives draws no emergency line', () => {
        h.currentUser = member({ permissions: ['intel:view'], officePermissions: ['intel:view'] });
        render(<AlertsCard />);
        expect(screen.getByTestId('settings-alerts')).toBeInTheDocument();
        expect(screen.queryByTestId('alerts-emergency')).toBeNull();
    });

    it('the same permission on the role draws it', () => {
        h.currentUser = member({ permissions: ['intel:view'], officePermissions: [] });
        render(<AlertsCard />);
        expect(screen.getByTestId('alerts-emergency')).toBeInTheDocument();
    });
});
