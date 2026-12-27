import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, act, fireEvent } from '@testing-library/react';
import React from 'react';

// =============================================================================
//   - "Issue EAM" sits on `admin:broadcast:eam` on the server; a comms manager without it never sees it (hidden,
//     never disabled), one with it does, and it opens the composer through the modal registry's name;
//   - "Broadcast Alert" is gone for everyone. The action stays on the server for a stale 16.0 tab and nothing on
//     the page sends it.
//   - Signal Operator stays gone: the page has no participant rows at all now (the console moved to the
//     Dispatch board), so nothing on it pages the org.
// =============================================================================

const h = vi.hoisted(() => ({
    perms: new Set<string>(['comms:manage']),
    rpcAction: vi.fn(async (): Promise<unknown> => ({})),
    openIssueEamModal: vi.fn(),
}));

vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpcAction }) }));
vi.mock('../contexts/AuthContext', async () => {
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    return { useAuth: () => ({ currentUser: { id: 99, name: 'Dispatcher' }, hasPermission: (p: string) => permissionSatisfied([...h.perms], p) }) };
});
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => false) }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ openIssueEamModal: h.openIssueEamModal }) }));
vi.mock('../components/views/tools/CommsNetsEditor', () => ({ default: () => null }));

const RadioControlView = (await import('../components/views/tools/RadioControlView')).default;

const settle = async () => { await act(async () => { vi.advanceTimersByTime(1); }); };

beforeEach(() => {
    vi.useFakeTimers();
    h.rpcAction.mockReset();
    h.rpcAction.mockResolvedValue({});
    h.openIssueEamModal.mockReset();
    localStorage.clear();
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('Issue EAM is the sender permission\'s; Broadcast Alert is gone', () => {
    it('a comms manager who may not send emergency messages never sees Issue EAM — hidden, not disabled', async () => {
        h.perms = new Set(['comms:manage']);
        render(<RadioControlView />);
        await settle();
        // vacuity: the hero's actions rendered (the manager's own button is there).
        expect(screen.getByRole('button', { name: /Disconnect all/ })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Issue EAM/ })).toBeNull();
        expect(document.body.textContent).not.toMatch(/Issue EAM|Broadcast Alert/);
    });

    it('with the permission, Issue EAM shows and opens the composer; Broadcast Alert does not show for anyone', async () => {
        h.perms = new Set(['comms:manage', 'admin:broadcast:eam']);
        render(<RadioControlView />);
        await settle();
        expect(screen.queryByRole('button', { name: /Broadcast Alert/ })).toBeNull();
        expect(document.body.textContent).not.toMatch(/Broadcast Alert|all active terminals|all connected users/);
        fireEvent.click(screen.getByRole('button', { name: /Issue EAM/ }));
        expect(h.openIssueEamModal).toHaveBeenCalledTimes(1);
    });

    it('a sender who is not a comms manager gets Issue EAM alone', async () => {
        h.perms = new Set(['admin:broadcast:eam']);
        render(<RadioControlView />);
        await settle();
        expect(screen.getByRole('button', { name: /Issue EAM/ })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Disconnect all/ })).toBeNull();
    });
});

describe('Signal Operator is gone, and nothing on the page pages the org', () => {
    it('no participant rows, no bell, and broadcast:alert is never sent', async () => {
        h.perms = new Set(['comms:manage', 'admin:broadcast:eam']);
        render(<RadioControlView />);
        await settle();
        expect(screen.queryByRole('button', { name: /to a net/ })).toBeNull();
        expect(screen.queryByTitle('Signal Operator')).toBeNull();
        expect(document.querySelector('.fa-bell')).toBeNull();
        expect(h.rpcAction.mock.calls.map((c) => (c as unknown[])[0])).not.toContain('broadcast:alert');
    });
});

describe('the Comms page frame', () => {
    it('the nets sit on the 1480 cap inside the page scroller', async () => {
        render(<RadioControlView />);
        await settle();
        const body = document.querySelector('[data-page-scroll] > [data-page-body]') as HTMLElement;
        expect(body).toHaveAttribute('data-page-body', 'default');
        expect(body.className.split(/\s+/)).toEqual(expect.arrayContaining(['max-w-[1480px]', 'px-4', 'md:px-8']));
        // The scroller spans the page and carries no side padding of its own.
        expect((body.parentElement as HTMLElement).className).not.toMatch(/(?:^|\s)(?:md:)?px-/);
    });
});
