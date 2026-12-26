import React from 'react';
import { it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';

// The bulk demote reads `main` alone. It carries the roster's new roles AND the orgMeta the grace banner is drawn from
// (lib/db.ts getMainState); the actor is never among those demoted, so the boot bundle had nothing more to say.

const h = vi.hoisted(() => ({
    rpc: vi.fn(async () => ({ data: { updated: 1, skipped: 0 } })),
    refreshMainState: vi.fn(async () => undefined),
    refreshUser: vi.fn(async () => undefined),
    addToast: vi.fn(),
}));
vi.mock('../services/apiService', () => ({ default: { rpc: h.rpc } }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: { id: 1 }, refreshUser: h.refreshUser }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ refreshMainState: h.refreshMainState }) }));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({ allUsers: [{ id: 2, name: 'Kestrel', role: 'Member', roleId: 4, avatarUrl: '', createdAt: '2026-01-01T00:00:00Z' }] }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: async () => true }) }));

const { default: BulkDemoteModal } = await import('../components/ui/BulkDemoteModal');

afterEach(() => cleanup());

it('a bulk demote reads main once and never the boot, and closes', async () => {
    const onClose = vi.fn();
    render(<BulkDemoteModal memberCount={11} memberLimit={10} onClose={onClose} />);
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Review and demote' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Demote 1 to Client' })); });
    expect(h.rpc).toHaveBeenCalledWith('admin:bulk_demote_to_client', { targetUserIds: [2] });
    expect(h.refreshMainState).toHaveBeenCalledTimes(1);
    expect(h.refreshUser).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
});
