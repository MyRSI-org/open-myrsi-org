import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/react';
import type { User } from '../types';

// =============================================================================
// The screen half: a client's record offers Lift the request lock only while the client is locked (at the floor or below)
// and only to a viewer holding admin:user:update (hidden, never greyed). The reason is required on the screen and sent
// trimmed; a refusal is said in the dialog in the server's words. (The writer: tests/clientRequestLock.test.ts.)
// =============================================================================

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    rpc: vi.fn(async (_a: string, _p?: unknown): Promise<unknown> => ({ lifted: true, reputation: 11 })),
    refresh: vi.fn(async () => undefined),
    addToast: vi.fn(),
    fmt: Object.assign((s?: string | null) => String(s ?? ''), { date: (s?: string | null) => String(s ?? ''), time: (s?: string | null) => String(s ?? '') }),
}));

vi.mock('../contexts/DataCoreContext', () => ({ useMemberUpdates: () => undefined }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5, name: 'Officer', role: 'Member', roleId: 2, permissions: [...h.perms] }, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: { clientRoleId: 1, features: {} }, rpcAction: h.rpc, refreshMainState: h.refresh, hydratedServiceRequests: [] }),
}));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/RequestsContext', () => ({ useRequests: () => ({ requestsMeta: null }) }));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({ allUsers: [], clientRoleId: 1, updateUserRecord: vi.fn(), promoteUserToMember: vi.fn() }),
}));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ openReputationHistoryModal: vi.fn() }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: vi.fn(async () => true) }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ viewRequestDetails: vi.fn(), openWiki: vi.fn() }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({
    MemberAvatar: () => <span data-avatar="" />,
    default: ({ person }: { person?: { name: string } | null }) => <span data-chip="">{person?.name ?? ''}</span>,
}));

const ClientRecord = (await import('../components/views/admin/console/people/ClientRecord')).default;

const client = (over: Partial<User> = {}): User => ({
    id: 201, name: 'Vex Marlow', roleId: 1, role: 'Client', reputation: 5, createdAt: '2026-01-04T00:00:00Z', discordId: '', ...over,
}) as unknown as User;
const submit = () => { const form = screen.getByTestId('client-lift-lock-dialog').closest('form'); if (!form) throw new Error('no form'); fireEvent.submit(form); };

beforeEach(() => {
    h.perms = new Set(['admin:user:update']);
    h.rpc.mockReset();
    h.rpc.mockImplementation(async () => ({ lifted: true, reputation: 11 }));
    h.refresh.mockClear();
    h.addToast.mockClear();
});
afterEach(cleanup);

describe("a locked client's record", () => {
    it('offers the lift to admin:user:update at the floor and below; never above it, never without the permission', () => {
        const a = render(<ClientRecord client={client({ reputation: 10 })} />);
        expect(screen.getByTestId('client-lift-lock')).toHaveTextContent('Lift the request lock');
        a.unmount();
        const b = render(<ClientRecord client={client({ reputation: 11 })} />);
        expect(screen.getByTestId('client-standing')).toBeInTheDocument();
        expect(screen.queryByTestId('client-lift-lock')).toBeNull();
        b.unmount();
        h.perms = new Set(['admin:user:view_history']);
        render(<ClientRecord client={client()} />);
        expect(screen.getByTestId('client-standing')).toBeInTheDocument();
        expect(screen.queryByTestId('client-lift-lock')).toBeNull();
    });

    it('needs a reason on the screen; with one it is sent trimmed, the state refreshed and the officer told', async () => {
        render(<ClientRecord client={client()} />);
        fireEvent.click(screen.getByTestId('client-lift-lock'));
        const dialog = await screen.findByTestId('client-lift-lock-dialog');
        submit();
        expect(await within(dialog).findByText(/Give a reason./)).toBeInTheDocument();
        expect(h.rpc).not.toHaveBeenCalled();
        fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: '  Settled the dispute.  ' } });
        submit();
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('admin:lift_request_lock', { targetUserId: 201, reason: 'Settled the dispute.' }));
        await waitFor(() => expect(h.refresh).toHaveBeenCalled());
        expect(h.addToast).toHaveBeenCalledWith('Request lock lifted', null, '', expect.objectContaining({ variant: 'success' }));
        await waitFor(() => expect(screen.queryByTestId('client-lift-lock-dialog')).toBeNull());
    });

    it("a refusal is said in the dialog in the server's words, and the dialog stays open", async () => {
        // apiService keeps the dispatcher's JSON body on the error it throws; its message is the refusal's own words.
        h.rpc.mockImplementation(async () => { throw Object.assign(new Error('Refused (ref: r1)'), { status: 409, body: { message: 'This client is not locked: they can already send a request.' } }); });
        render(<ClientRecord client={client()} />);
        fireEvent.click(screen.getByTestId('client-lift-lock'));
        const dialog = await screen.findByTestId('client-lift-lock-dialog');
        fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Settled.' } });
        submit();
        expect(await within(dialog).findByText('This client is not locked: they can already send a request.')).toBeInTheDocument();
        expect(h.refresh).not.toHaveBeenCalled();
    });
});
