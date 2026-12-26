import React from 'react';
import { it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import { OperationStatus } from '../types';

// =============================================================================
// A Settle address the viewer may not use (the operation already settled, no finance:manage, Finances off) goes to the
// operation's debrief as a CORRECTION; the entry is replaced, so Back passes the Settle address. As a navigation it pushed
// the debrief, Back landed on the Settle entry, which pushed the debrief again. The real NavigationProvider,
// AddressableRecords and SettleRoute.
// =============================================================================

const { addToast, getOperation, gate } = vi.hoisted(() => ({
    addToast: vi.fn(),
    getOperation: vi.fn(),
    gate: { perms: new Set<string>(), features: {} as Record<string, unknown> },
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast }) }));
vi.mock('../services/apiService', () => ({ default: { getOperation: (...a: unknown[]) => getOperation(...a), getServiceRequest: vi.fn() } }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: { id: 5, role: 'Member', organizationId: 'org-host' }, hasPermission: (p: string) => gate.perms.has(p) }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: gate.features }, refreshOperations: vi.fn(async () => undefined), rpcAction: vi.fn(async () => null) }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => async () => 'none' }));

import { NavigationProvider, useNavigation } from '../contexts/NavigationContext';
import AddressableRecords from '../components/layout/AddressableRecords';
import SettleRoute from '../components/views/finances/settle/SettleRoute';

const OP1 = '4b71c9aa-1111-4c9a-8e00-000000000001';
const here = () => window.location.pathname + window.location.search;
const DEBRIEF = `/?view=operation-detail&operation=${OP1}&tab=debrief`;

function Screen() {
    const nav = useNavigation();
    return (
        <div>
            <span data-testid="view">{nav.activeView}</span>
            {nav.activeView === 'operation-settle' && <SettleRoute />}
        </div>
    );
}

beforeEach(() => {
    sessionStorage.clear();
    getOperation.mockReset();
    gate.perms = new Set(['operations:view', 'finance:manage']);
    gate.features = {};
});

async function back() {
    await act(async () => {
        await new Promise<void>((res) => {
            const on = () => { window.removeEventListener('popstate', on); res(); };
            window.addEventListener('popstate', on);
            window.history.back();
        });
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
}

const concluded = (over: Record<string, unknown>) => ({
    id: OP1, name: 'Halo Sweep', organizationId: 'org-host', status: OperationStatus.Concluded, tracksUec: true, totalUec: 1000, totalCosts: 0,
    settleReadyAt: '2026-09-20T19:00:00Z', settledAt: null, viewer: { staff: true }, participants: [], ...over,
});

it('a Settle address for an operation already settled is corrected to the debrief, and Back leaves it', async () => {
    getOperation.mockResolvedValue(concluded({ settledAt: '2026-09-21T10:00:00Z' }));
    window.history.replaceState({}, '', '/?view=operations');
    window.history.pushState({}, '', `/?view=operation-settle&operation=${OP1}`);
    render(<NavigationProvider><AddressableRecords /><Screen /></NavigationProvider>);
    await waitFor(() => expect(screen.getByTestId('view').textContent).toBe('operation-detail'));
    await waitFor(() => expect(here()).toBe(DEBRIEF));
    await back();
    expect(here()).toBe('/?view=operations');
});

it('without finance:manage a Settle address is corrected to the debrief the same way', async () => {
    gate.perms = new Set(['operations:view']);
    getOperation.mockResolvedValue(concluded({}));
    window.history.replaceState({}, '', '/?view=operations');
    window.history.pushState({}, '', `/?view=operation-settle&operation=${OP1}`);
    render(<NavigationProvider><AddressableRecords /><Screen /></NavigationProvider>);
    await waitFor(() => expect(screen.getByTestId('view').textContent).toBe('operation-detail'));
    await waitFor(() => expect(here()).toBe(DEBRIEF));
    await back();
    expect(here()).toBe('/?view=operations');
});
