import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, cleanup, waitFor } from '@testing-library/react';
import { PEOPLE_CLIENTS, PEOPLE_MEMBERS, PEOPLE_RANKS, PEOPLE_UNITS, SET } from './fixtures/consolePeopleCanvas';
import type { User } from '../types';

// =============================================================================
// People Ops › Manage › People: THE roster under the people tabs, the kit TabStrip, each tab counted, Clients by the system
// Client ROLE ID, never a role's name; an onboarding count that cannot be read draws no number and no list; a person opens
// as the member or the client record. The redirects of the old Casework addresses: peopleOpsAddress.test.tsx.
// =============================================================================

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    members: {} as Record<string, unknown>,
    firstClient: null as unknown,
    fmt: Object.assign((s?: string | null) => String(s ?? '').slice(0, 10), { date: (s?: string | null) => String(s ?? '').slice(0, 10), prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 999, name: 'Officer', roleId: SET.admin }, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { clientRoleId: h.members.clientRoleId, memberCount: undefined } }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => h.members }));
// The register is the console's (its own suite), mounted as it stands under the Clients tab.
vi.mock('../components/views/admin/console/people/ClientsRegister', () => ({
    // Its first client opens from here (the register's own rows are its suite's).
    default: ({ onOpen }: { onOpen: (u: User) => void }) => <div data-testid="clients-register"><button type="button" onClick={() => onOpen(h.firstClient as User)}>open-first-client</button></div>,
}));
vi.mock('../components/views/personnel/record/MemberRecord', () => ({ default: ({ userId }: { userId: number }) => <div data-testid="member-record">{userId}</div> }));
vi.mock('../components/views/personnel/record/ManagePanel', () => ({ default: () => null }));
vi.mock('../components/views/admin/console/people/ClientRecord', () => ({
    default: ({ client, requestOrigin }: { client: User; requestOrigin?: { label: string } }) => <div data-testid="client-record" data-request-origin={requestOrigin?.label ?? ''}>{client.id}</div>,
}));

const ManagePeoplePage = (await import('../components/views/peopleOps/manage/ManagePeoplePage')).default;
const { DEPARTED_RETURN_LINE } = await import('../lib/departureWords');
const { membersWord } = await import('../components/views/admin/console/shell/consoleNav');

const FILTERS = ['members', 'clients', 'onboarding', 'no-unit'] as const;
const live = PEOPLE_MEMBERS.filter((u) => !u.departedAt);
const ONBOARDING = [live[0].id, live[1].id, 99_999];

function people(users: User[], clientRoleId: number = SET.client) {
    h.members = {
        allUsers: users, units: PEOPLE_UNITS, ranks: PEOPLE_RANKS, roles: [], clientRoleId, rosterState: 'loaded', usersMeta: null,
        dutyMode: 'off', dutyUnknown: false, shiftsWithheld: false, shiftFor: () => null, refreshRoster: vi.fn(),
    };
}
const loadOk = vi.fn(async () => ({ tracks: ONBOARDING.map((userId) => ({ userId })), next: null }));
const tabRow = () => within(screen.getByRole('tablist', { name: 'People' }));
const tabNames = () => tabRow().getAllByRole('tab').map((t) => t.textContent?.replace(/\d[\d,]*/g, '').trim());
const countOf = (label: string) => {
    const tab = tabRow().getByRole('tab', { name: new RegExp(`^${label}`) });
    return tab.querySelector('[data-tab-count]')?.textContent ?? '';
};

beforeEach(() => {
    h.perms = new Set(['hr:recruiter']);
    people([...PEOPLE_MEMBERS, ...PEOPLE_CLIENTS]);
    h.firstClient = PEOPLE_CLIENTS[0];
    loadOk.mockClear();
});
afterEach(cleanup);

describe('the counted tabs', () => {
    it('Members, Clients, Onboarding, No unit, each counted over the roster; no Inactive 90d', async () => {
        const onFilter = vi.fn();
        render(<ManagePeoplePage filter="members" filters={FILTERS} onFilter={onFilter} loadOnboarding={loadOk} />);
        await waitFor(() => expect(countOf('Onboarding')).toBe('2'));
        expect(tabNames()).toEqual(['Members', 'Clients', 'Onboarding', 'No unit']);
        expect(tabRow().getByRole('tab', { name: /^Members/ })).toHaveAttribute('aria-selected', 'true');
        // Tabs, not filter pills: no quick row over the people.
        expect(screen.queryByRole('group', { name: 'Filter people' })).toBeNull();
        expect(countOf('Members')).toBe(String(live.length));
        expect(countOf('Clients')).toBe(String(PEOPLE_CLIENTS.length));
        expect(countOf('No unit')).toBe(String(live.filter((u) => !u.unit).length));
        expect(document.body.textContent).not.toMatch(/Inactive/i);
        // A tab pressed asks the shell for a step; one reached by an arrow key asks it to swap the entry.
        const onKeyFilter = vi.fn();
        cleanup();
        render(<ManagePeoplePage filter="members" filters={FILTERS} onFilter={onFilter} onKeyFilter={onKeyFilter} loadOnboarding={loadOk} />);
        fireEvent.click(tabRow().getByRole('tab', { name: /^Clients/ }));
        expect(onFilter).toHaveBeenCalledWith('clients');
        fireEvent.keyDown(tabRow().getByRole('tab', { name: /^Members/ }), { key: 'ArrowRight' });
        expect(onKeyFilter).toHaveBeenCalledWith('clients');
        expect(onFilter).toHaveBeenCalledTimes(1);
    });

    it('Clients are the system Client ROLE ID, never a role\'s name: a member whose role is called Client stays a member', async () => {
        const named = { ...live[2], role: 'Client', roleName: 'Client' } as unknown as User;
        const users = [...PEOPLE_MEMBERS.map((u) => (u.id === named.id ? named : u)), ...PEOPLE_CLIENTS];
        people(users);
        const first = render(<ManagePeoplePage filter="clients" filters={FILTERS} onFilter={() => undefined} loadOnboarding={loadOk} />);
        expect(screen.getByTestId('clients-register')).toBeInTheDocument();
        const clientsCount = () => Number(countOf('Clients'));
        expect(clientsCount()).toBe(PEOPLE_CLIENTS.length);
        first.unmount();
        // The same people with the Client role placed on another id: the count follows the id, not any word.
        people(users, SET.member);
        render(<ManagePeoplePage filter="clients" filters={FILTERS} onFilter={() => undefined} loadOnboarding={loadOk} />);
        await waitFor(() => expect(clientsCount()).toBe(users.filter((u) => u.roleId === SET.member && !u.departedAt).length));
    });

    it('only the tabs the viewer may open are drawn (hidden, never greyed)', () => {
        render(<ManagePeoplePage filter="members" filters={['members', 'no-unit']} onFilter={() => undefined} loadOnboarding={loadOk} />);
        expect(tabNames()).toEqual(['Members', 'No unit']);
        expect(tabRow().queryByRole('tab', { name: /^Clients/ })).toBeNull();
        expect(loadOk).not.toHaveBeenCalled();
    });
});

describe('each filter keeps its people, from the roster itself', () => {
    it('Onboarding lists the members on an open track (an id outside the roster is no one); No unit those with none', async () => {
        render(<ManagePeoplePage filter="onboarding" filters={FILTERS} onFilter={() => undefined} loadOnboarding={loadOk} />);
        const roster = await screen.findByTestId('members-roster');
        expect(within(roster).getByText(live[0].name)).toBeInTheDocument();
        expect(within(roster).getByText(live[1].name)).toBeInTheDocument();
        expect(within(roster).queryByText(live[2].name)).toBeNull();
        // Only the Members scope carries the strip and the departed list.
        expect(screen.queryByTestId('roster-no-unit')).toBeNull();
        expect(screen.queryByTestId('roster-departed')).toBeNull();
        cleanup();
        render(<ManagePeoplePage filter="no-unit" filters={FILTERS} onFilter={() => undefined} loadOnboarding={loadOk} />);
        const unitless = live.filter((u) => !u.unit);
        const withUnit = live.find((u) => !!u.unit) as User;
        expect(unitless.length).toBeGreaterThan(0);
        expect(within(screen.getByTestId('members-roster')).getByText(unitless[0].name)).toBeInTheDocument();
        expect(within(screen.getByTestId('members-roster')).queryByText(withUnit.name)).toBeNull();
    });

    it('an onboarding read that failed draws no number and no list, says so, and tries again', async () => {
        const failing = vi.fn(async () => { throw new Error('down'); });
        render(<ManagePeoplePage filter="onboarding" filters={FILTERS} onFilter={() => undefined} loadOnboarding={failing} />);
        await waitFor(() => expect(screen.getByText("Couldn't read who is onboarding.")).toBeInTheDocument());
        expect(screen.queryByTestId('members-roster')).toBeNull();
        expect(countOf('Onboarding')).toBe('');
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        await waitFor(() => expect(failing).toHaveBeenCalledTimes(2));
    });

    it('a roster not read whole (failed, or still coming) draws no number on the row, on the Onboarding page too', async () => {
        const pills = () => tabRow().getAllByRole('tab').map((b) => b.textContent ?? '');
        for (const [rosterState, loader] of [
            ['missing', vi.fn(async () => { throw new Error('down'); })],
            ['pending', vi.fn(() => new Promise<never>(() => undefined))],
        ] as const) {
            people([]);
            h.members.rosterState = rosterState;
            render(<ManagePeoplePage filter="onboarding" filters={FILTERS} onFilter={() => undefined} loadOnboarding={loader} />);
            await waitFor(() => expect(loader).toHaveBeenCalled());
            expect(pills(), rosterState).toEqual(['Members', 'Clients', 'Onboarding', 'No unit']);
            cleanup();
        }
    });

    it('under a people filter a unit head counts the whole unit, not the few the filter keeps', async () => {
        const byUnit = new Map<number, User[]>();
        for (const u of live) if (u.unit) byUnit.set(u.unit.id, [...(byUnit.get(u.unit.id) ?? []), u]);
        const [unitId, crew] = [...byUnit.entries()].sort((a, b) => b[1].length - a[1].length)[0];
        expect(crew.length).toBeGreaterThan(2);
        const picked = crew.slice(0, 2).map((u) => u.id);
        const load = vi.fn(async () => ({ tracks: picked.map((userId) => ({ userId })), next: null }));
        render(<ManagePeoplePage filter="onboarding" filters={FILTERS} onFilter={() => undefined} loadOnboarding={load} />);
        await screen.findByTestId('members-roster');
        const unitName = PEOPLE_UNITS.find((x) => x.id === unitId)?.name;
        expect(unitName).toBeTruthy();
        const head = screen.getAllByTestId('roster-unit-header').find((el) => !!unitName && !!el.textContent?.includes(unitName));
        expect(head).toHaveTextContent(`2 of ${membersWord(crew.length)}`);
    });

    it('a read that does not come back whole is not a count either', async () => {
        const endless = vi.fn(async () => ({ tracks: [{ userId: live[0].id }], next: 'more' }));
        render(<ManagePeoplePage filter="members" filters={FILTERS} onFilter={() => undefined} loadOnboarding={endless} />);
        await waitFor(() => expect(endless).toHaveBeenCalledTimes(10));
        expect(countOf('Onboarding')).toBe('');
    });
});

describe('a person opens as their record; a departed member\'s return is said in words', () => {
    it('a member opens the member record; the departed are listed under Members with what a return is', async () => {
        const gone = { ...live[3], departedAt: '2026-09-01T00:00:00.000Z', roleId: SET.client } as User;
        people([...PEOPLE_MEMBERS.map((u) => (u.id === gone.id ? gone : u)), ...PEOPLE_CLIENTS]);
        render(<ManagePeoplePage filter="members" filters={FILTERS} onFilter={() => undefined} loadOnboarding={loadOk} />);
        expect(screen.getByTestId('roster-departed-return')).toHaveTextContent(DEPARTED_RETURN_LINE);
        expect(DEPARTED_RETURN_LINE).toMatch(/come back as a client/);
        fireEvent.click(within(screen.getByTestId('members-roster')).getByText(live[0].name));
        expect(screen.getByTestId('member-record')).toHaveTextContent(String(live[0].id));
    });
});

// dispatch-3 (review): Manage's address holds the tab, never the open client, so a request opened from a client's record
// names the tab its history step lands on; the console's address holds the client (consolePeopleClients.test.tsx).
describe('a request opened from a client here goes back to the Clients tab, and says so', () => {
    it("the client record is handed the tab's words as the way back, never the client's name", () => {
        render(<ManagePeoplePage filter="clients" filters={FILTERS} onFilter={() => undefined} loadOnboarding={loadOk} />);
        fireEvent.click(screen.getByRole('button', { name: 'open-first-client' }));
        const record = screen.getByTestId('client-record');
        expect(record).toHaveTextContent(String(PEOPLE_CLIENTS[0].id));
        expect(record).toHaveAttribute('data-request-origin', 'Clients');
    });
});
