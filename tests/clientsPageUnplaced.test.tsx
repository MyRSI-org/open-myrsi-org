import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';

// People › Clients opens `item=<id>` as a client record only when the system Client ROLE ID places that person on it. With
// the role unplaced the page used to draw ANY member's id as a client record; it now says it could not tell and draws no
// record, whoever the id names. The real page over stubbed hooks and shell.

const h = vi.hoisted(() => ({
    members: { allUsers: [] as Array<Record<string, unknown>>, clientRoleId: 3 as number | null, rosterState: 'loaded' as string },
    open: vi.fn(),
    setItem: vi.fn(),
}));

vi.mock('../contexts/MembersContext', () => ({ useMembers: () => h.members }));
vi.mock('../lib/navManifest', () => ({ canOpenConsolePage: () => true }));
vi.mock('../hooks/useJumpTo', () => ({ useViewGateContext: () => ({}) }));
vi.mock('../components/views/admin/console/shell/ConsolePage', () => ({ default: ({ children }: { children?: React.ReactNode }) => <div>{children}</div> }));
vi.mock('../components/views/admin/console/shell/ConsoleRecord', () => ({ default: ({ children }: { children?: React.ReactNode }) => <section>{children}</section> }));
vi.mock('../components/views/admin/console/shell/useListKept', () => ({ useListKept: () => undefined }));
vi.mock('../components/views/admin/console/shell/useConsoleAddress', () => ({ useConsoleAddress: () => ({ open: h.open, setItem: h.setItem }) }));
vi.mock('../components/views/admin/console/people/ClientRecord', () => ({ default: ({ client }: { client: { name: string } }) => <div data-testid="client-record">{client.name}</div> }));
vi.mock('../components/views/admin/console/people/ClientsRegister', () => ({ default: () => <div data-testid="register" /> }));
vi.mock('../components/views/admin/console/people/clientFacts', () => ({ useClientsState: () => ({}) }));

import ClientsPage from '../components/views/admin/console/people/ClientsPage';

const CLIENT = { id: 7, name: 'Client Seven', roleId: 3 };
const MEMBER = { id: 8, name: 'Member Eight', roleId: 2 };
const show = (item: string) => render(<ClientsPage page={'people.clients' as never} item={item} />);

beforeEach(() => {
    h.members = { allUsers: [CLIENT, MEMBER], clientRoleId: 3, rosterState: 'loaded' };
    h.open.mockReset();
    h.setItem.mockReset();
});

describe('People › Clients: the record follows the Client ROLE ID, and fails closed without it', () => {
    it('placed: a client opens as a client record; a member goes to the member record', () => {
        show('7');
        expect(screen.getByTestId('client-record').textContent).toBe('Client Seven');
        show('8');
        expect(h.open).toHaveBeenCalledWith('people.members', '8');
    });

    // Mutant: draw the record whenever the id is not a placed member (the old `!isMember`) and this opens Member Eight.
    it('unplaced: no record for anyone, the could-not-tell line instead, and no redirect', () => {
        h.members.clientRoleId = null;
        show('8');
        expect(screen.queryByTestId('client-record')).toBeNull();
        expect(screen.getByTestId('client-untold').textContent).toMatch(/could not be read/);
        expect(h.open).not.toHaveBeenCalled();
    });

    it('unplaced while the roster still reads: the list shows, no record and no line yet', () => {
        h.members = { allUsers: [CLIENT, MEMBER], clientRoleId: null, rosterState: 'loading' };
        show('7');
        expect(screen.queryByTestId('client-record')).toBeNull();
        expect(screen.queryByTestId('client-untold')).toBeNull();
        expect(screen.getByTestId('register')).toBeTruthy();
    });
});
