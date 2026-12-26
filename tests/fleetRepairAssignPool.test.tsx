import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';

// =============================================================================
// With the org's system Client ROLE ID placed, a member on it is left out; with it unread, nobody is offered and the
// dialog says it could not load who can do the job, never a list with Clients in it.
// =============================================================================

const h = vi.hoisted(() => ({ clientRoleId: 9 as number | undefined }));

// The discard question (useDiscardQuestion) asks through useNotification's confirm.
vi.mock('../contexts/NotificationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NotificationContext')>()), useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        members: [
            { id: 1, name: 'Mira Sovik', roleId: 2, departedAt: null },
            { id: 2, name: 'Cass Client', roleId: 9, departedAt: null },
            { id: 3, name: 'Gone Gary', roleId: 2, departedAt: '2026-01-01T00:00:00Z' },
        ],
        usersMeta: { saturated: false },
    }),
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { clientRoleId: h.clientRoleId } }) }));

const { AssignDialog } = await import('../components/views/fleet/maintenance/RepairDialogs');

const row = {
    id: 'r-1', hull: { id: 5, name: 'Mercy', ship: { name: 'Cutlass Red' } }, state: 'open', assigneeId: null, can: {},
} as never;
const show = () => render(<AssignDialog row={row} busy={false} onClose={vi.fn()} run={vi.fn() as never} />);

beforeEach(() => { h.clientRoleId = 9; });

describe('who Assign offers', () => {
    it('the Client role placed: a member on it is never offered, nor a departed member', () => {
        show();
        const pick = screen.getByTestId('repair-assignee');
        expect(within(pick).getByText('Mira Sovik')).toBeInTheDocument();
        expect(within(pick).queryByText('Cass Client')).toBeNull();
        expect(within(pick).queryByText('Gone Gary')).toBeNull();
    });

    it('the Client role unread: nobody is offered, and it says it could not load who can do the job', () => {
        h.clientRoleId = undefined;
        show();
        expect(screen.queryByTestId('repair-assignee')).toBeNull();
        expect(screen.queryByText('Cass Client')).toBeNull();
        expect(screen.getByText("Couldn't read who can do the job.")).toBeInTheDocument();
    });
});
