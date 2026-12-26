import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { User } from '../types';

// =============================================================================
// The sweep's slips: a picker over a roster that has not landed says so, and never "nobody"; a duty board that could not be
// read is never "0 on duty"
// =============================================================================
// Each screen draws the one MemberPickEmpty (loading, or "Couldn't read the members." with Try again) while no member is held
// and no roster read landed; a roster that landed empty, and one held over a failed refresh, answer as they always did.

const h = vi.hoisted(() => ({
    rosterState: 'missing' as 'pending' | 'loaded' | 'missing',
    users: [] as unknown[],
    units: [] as unknown[],
    shifts: [] as Array<Record<string, unknown>>,
    dutyUnknown: false,
    refreshRoster: vi.fn(async () => undefined),
    refreshDuty: vi.fn(async () => undefined),
    rpc: vi.fn(async (): Promise<unknown> => []),
    fmt: Object.assign((s: string) => s, { prefs: { timezone: 'UTC' }, date: (s: string) => s, time: (s: string) => s }),
}));

vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        allUsers: h.users, members: h.users, memberById: new Map(), rosterState: h.rosterState, refreshRoster: h.refreshRoster, usersMeta: null,
        units: h.units, unitsLanded: true, ranksLanded: true, ranks: [], securityClearances: [], limitingMarkers: [], clientRoleId: 1,
        dutyUnknown: h.dutyUnknown, refreshDuty: h.refreshDuty,
        shiftFor: (id: number) => h.shifts.find((s) => s.userId === id) ?? null,
    }),
}));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 1, name: 'Me' }, hasPermission: () => true }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc, refreshMainState: async () => undefined, orgMeta: { clientRoleId: 1, features: {} } }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: async () => true }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ viewUnitDetail: vi.fn(), setActiveView: vi.fn() }) }));
vi.mock('../services/apiService', () => ({ default: { rpc: async () => ({}), getStateSubset: async () => ({}) } }));

const { default: MemberPicker } = await import('../components/shared/MemberPicker');
const { default: BulkDemoteModal } = await import('../components/ui/BulkDemoteModal');
const { default: BanPanel } = await import('../components/views/admin/console/people/BanPanel');
const { default: MoveMembersDialog } = await import('../components/views/admin/console/structure/MoveMembersDialog');
const { default: IssueKitModal } = await import('../components/views/quartermaster/IssueKitModal');
const { default: OrganisationView } = await import('../components/views/organisation/OrganisationView');

const UNREAD = "Couldn't read the members.";
const member = (id: number, name: string, extra: Record<string, unknown> = {}): User => ({
    id, name, avatarUrl: '', rsiHandle: name.toLowerCase(), role: 'Member', roleId: 3, isDuty: false, permissions: [], createdAt: '2026-01-01T00:00:00Z',
    rank: { id: 1, name: 'Captain', sortOrder: 1 }, specializations: [], ...extra,
} as unknown as User);

interface Screen { name: string; open: () => React.ReactElement; empty: RegExp; at: string }
const SCREENS: Screen[] = [
    { name: 'Demote to Client', open: () => <BulkDemoteModal memberCount={60} memberLimit={50} onClose={() => undefined} />, empty: /No demotable users match this filter\./, at: 'bulk-demote-unread' },
    { name: 'Move members here', open: () => <MoveMembersDialog unitId={4} unitName="Wing" members={h.users as User[]} onClose={() => undefined} onMove={async () => ({ updated: 0, skipped: 0 })} />, empty: /Everyone on the roster is already here|Nobody by that name/, at: 'move-unread' },
    { name: 'Issue kit', open: () => <IssueKitModal members={h.users as User[]} onClose={() => undefined} onSubmitted={() => undefined} />, empty: /No matches\./, at: 'issue-unread' },
    { name: 'The member picker', open: () => <MemberPicker assignedIds={new Set()} onToggle={async () => undefined} />, empty: /0 on duty|No members are currently on duty|No on-duty members match/, at: 'member-picker-unread' },
];

beforeEach(() => {
    h.rosterState = 'missing';
    h.users = [];
    h.units = [];
    h.shifts = [];
    h.dutyUnknown = false;
    for (const f of [h.refreshRoster, h.refreshDuty]) f.mockClear();
});
afterEach(cleanup);

describe('a roster that did not come is never an empty one', () => {
    for (const s of SCREENS) {
        it(`${s.name}: it couldn't be read, with Try again; being read waits; read and empty says so`, async () => {
            await act(async () => { render(s.open()); });
            expect(screen.getByTestId(s.at)).toHaveTextContent(UNREAD);
            expect(document.body.textContent).not.toMatch(s.empty);
            await act(async () => { fireEvent.click(within(screen.getByTestId(s.at)).getByRole('button', { name: 'Try again' })); });
            expect(h.refreshRoster).toHaveBeenCalledTimes(1);
            cleanup();
            h.rosterState = 'pending';
            await act(async () => { render(s.open()); });
            expect(screen.getByRole('status', { name: 'Reading the members' })).toBeInTheDocument();
            expect(document.body.textContent).not.toMatch(s.empty);
            cleanup();
            h.rosterState = 'loaded';
            await act(async () => { render(s.open()); });
            expect(document.body.textContent).toMatch(s.empty);
            expect(document.body).not.toHaveTextContent(UNREAD);
        });
    }

    // Sync from Discord reads no roster since the run moved to the server: its counts are the server's, and a status it could not
    // read is never drawn as idle (tests/memberSyncDialog.test.tsx).

    it('Ban: a search over no roster is not "nobody by that name"', async () => {
        await act(async () => { render(<BanPanel target={null} onDone={() => undefined} onCancel={() => undefined} />); });
        fireEvent.change(screen.getByPlaceholderText('Name or RSI handle'), { target: { value: 'Ann' } });
        expect(screen.getByTestId('ban-unread')).toHaveTextContent(UNREAD);
        expect(document.body).not.toHaveTextContent('Nobody by that name who can be banned.');
        cleanup();
        h.rosterState = 'loaded';
        await act(async () => { render(<BanPanel target={null} onDone={() => undefined} onCancel={() => undefined} />); });
        fireEvent.change(screen.getByPlaceholderText('Name or RSI handle'), { target: { value: 'Ann' } });
        expect(document.body).toHaveTextContent('Nobody by that name who can be banned.');
    });

    it('a roster held over a failed refresh answers as it did', async () => {
        h.users = [member(2, 'Ann')];
        await act(async () => { render(<BulkDemoteModal memberCount={60} memberLimit={50} onClose={() => undefined} />); });
        expect(document.body).toHaveTextContent('Ann');
        expect(document.body).not.toHaveTextContent(UNREAD);
    });

    it('the Org Chart draws no unit tally over a roster not read, and draws it over one that was', async () => {
        h.units = [{ id: 4, name: 'Wing', sortOrder: 1 }];
        await act(async () => { render(<OrganisationView />); });
        const row = () => document.querySelector('[data-unit-row="4"]') as HTMLElement;
        expect(row()).toHaveTextContent('Wing');
        expect(row().textContent).not.toMatch(/\d/);
        expect(row().querySelector('.fa-users')).toBeNull();
        cleanup();
        h.rosterState = 'loaded';
        await act(async () => { render(<OrganisationView />); });
        expect(row().querySelector('.fa-users')).not.toBeNull();
        expect(row()).toHaveTextContent('0');
    });
});

describe('a duty board that could not be read splits nobody', () => {
    it('the picker says so with Try again, calls nobody on or off duty, and still finds a member to ask', async () => {
        h.rosterState = 'loaded';
        h.users = [member(2, 'Ann'), member(3, 'Bo')];
        h.dutyUnknown = true;
        render(<MemberPicker assignedIds={new Set()} onToggle={async () => undefined} offDutyMode="ask" onAsk={async () => undefined} />);
        expect(document.body).toHaveTextContent("Duty couldn't be read");
        expect(document.body.textContent).not.toMatch(/0 on duty|No members are currently on duty|off.duty/i);
        fireEvent.click(within(screen.getByTestId('member-picker-duty-unread')).getByRole('button', { name: 'Try again' }));
        expect(h.refreshDuty).toHaveBeenCalledTimes(1);
        fireEvent.change(screen.getByPlaceholderText(/Search by name/), { target: { value: 'Ann' } });
        await act(async () => { await new Promise((r) => { setTimeout(r, 250); }); });
        const row = screen.getByTestId('ask-row');
        expect(row).toHaveTextContent('Ann');
        expect(row).not.toHaveTextContent('Off duty');
        expect(within(row).getByRole('button', { name: 'Ask Ann' })).toBeInTheDocument();
    });

    it('read, the split is as it was', () => {
        h.rosterState = 'loaded';
        h.users = [member(2, 'Ann')];
        render(<MemberPicker assignedIds={new Set()} onToggle={async () => undefined} />);
        expect(document.body).toHaveTextContent('0 on duty');
        expect(document.body).toHaveTextContent('No members are currently on duty.');
    });
});
