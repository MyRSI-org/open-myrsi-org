import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render as rtlRender, screen, cleanup } from '@testing-library/react';
import React from 'react';
import type { DutyShiftWire, User } from '../types';
import { answer, callFor, group, hit, land, typeTerm, uuid, type RpcCall } from './fixtures/searchPageWorld';

// =============================================================================
// Ported to the Search page from the Search Centre's people test. The Centre filtered the browser's roster and operations
// itself; the page draws the server's answer, so each old rule now holds as.
//   - operations: the page draws exactly the operations answered (the server's kind reads the operations the org hosts),
//     never one from the browser's own list, so a joint-op invite still waiting is never a result;
//   - on duty: the row's duty mark is the shift board's, through the member chip, never the roster's isDuty flag; the "only
//     on duty" filter lives on the roster's own list (Personnel, "Filter by duty");
//   - staff and clients: the server's member kind leaves the Client ROLE ID out, and the row never prints a tier word;
//   - the row is the member chip with no link inside it.
// =============================================================================

const h = vi.hoisted(() => ({ calls: [] as RpcCall[] }));
vi.mock('../services/apiService', async () => {
    const { makeRpc } = await import('./fixtures/searchPageWorld');
    return { default: { rpc: makeRpc(h.calls) } };
});
vi.mock('../hooks/useOpenNotificationLink', () => ({ useOpenNotificationLink: () => vi.fn() }));
vi.mock('../hooks/useJumpTo', () => ({ useViewGateContext: () => ({ hasPermission: () => true, isClient: false, features: {}, governmentsEnabled: false }) }));
vi.mock('../lib/viewGates', () => ({ canOpenView: () => true }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ viewMemberProfile: vi.fn() }) }));
vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign(() => '', { date: () => '', time: () => '', prefs: {} });
    return { useAuth: () => ({ currentUser: { id: 99 }, hasPermission: () => true }), useFormatDate: () => fmt };
});
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => { throw new Error('the page reads no operations of its own'); } }));

const CLIENT_ROLE = 9;
const u = (id: number, name: string, over: Partial<User> = {}): User =>
    ({ id, name, avatarUrl: '', rsiHandle: `h${id}`, role: 'Member', roleId: 3, permissions: [], createdAt: '2025-01-01T00:00:00Z', isDuty: false, ...over } as User);
const ann = u(1, 'Pilot Ann', { role: 'Admin' as User['role'], rank: { id: 1, name: 'Captain', sortOrder: 1 } } as Partial<User>);
const bob = u(2, 'Pilot Bob', { isDuty: true });
const users = [ann, bob];

vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ memberById: new Map(users.map((x) => [x.id, x] as const)) }) }));

const { SearchProvider } = await import('../contexts/SearchContext');
const SearchPage = (await import('../components/views/search/SearchPage')).default;
const MemberRow = (await import('../components/views/search/rows/MemberRow')).default;
const { MemberChipRosterContext } = await import('../components/shared/ui/surface/memberChipRoster');

const live = (userId: number): DutyShiftWire => ({
    id: `s${userId}`, userId, capability: 'Escort',
    startedAt: new Date(Date.now() - 3600_000).toISOString(), endsAt: new Date(Date.now() + 3600_000).toISOString(),
    toppedUpAt: null, endedAt: null, endedReason: null, clearedBy: null, state: 'available',
});
const roster = () => ({
    byId: new Map(users.map((x) => [x.id, x] as const)),
    shiftFor: (id: number) => (id === 1 ? live(1) : null),
    shiftsVisible: true,
    clientRoleId: CLIENT_ROLE,
    prefs: { timezone: 'UTC', dateFormat: 'iso_24h' },
});

beforeEach(() => { h.calls.length = 0; });
afterEach(() => { cleanup(); vi.useRealTimers(); });

const { ChipLinksProvider } = await import('../components/layout/ChipLinksProvider');
/**
 * Every chip here draws under the shell's chip links (ChipLinksProvider), as in the app, so a chip drawn without a link is
 * the call site's or the gate's doing, never the shell's absence.
 */
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) =>
    rtlRender(ui, { wrapper: ChipLinksProvider, ...options })) as typeof rtlRender;

describe('Operations come from the answer alone', () => {
    it('the operations answered are the rows, and the page reads no operations list of its own (an invite never slips in)', async () => {
        vi.useFakeTimers();
        render(<SearchProvider><SearchPage /></SearchProvider>);
        await typeTerm('pilot');
        await land(callFor(h.calls, 'member'), answer());
        await land(callFor(h.calls, 'operation'), answer(group('operation', 'server', [hit('operation', uuid(1), 'Pilot op own', { status: 'Scheduled' })])));
        expect([...document.querySelectorAll('[data-search-row="operation"]')].map((r) => r.textContent ?? '')).toEqual([expect.stringContaining('Pilot op own')]);
    });
});

describe('the person row', () => {
    const renderRow = (id: number, name: string) => render(
        <MemberChipRosterContext value={roster()}>
            <MemberRow hit={hit('member', String(id), name, { mono: `h${id}` })} selected={false} onOpen={() => undefined} />
        </MemberChipRosterContext>,
    );

    it('is the member chip with the duty mark from the board, no link inside it, and no tier word', () => {
        renderRow(1, 'Pilot Ann');
        expect(screen.getByText('Pilot Ann')).toBeInTheDocument();
        expect(document.querySelector('[data-member-chip="row"]')).not.toBeNull();
        expect(document.querySelector('[data-pip="Available"]')).not.toBeNull();
        expect(screen.queryByRole('link')).toBeNull();
        expect(document.body.textContent).not.toMatch(/\bAdmin\b|On Duty|Client/);
    });

    it('a bare isDuty flag draws no duty mark', () => {
        renderRow(2, 'Pilot Bob');
        expect(document.querySelector('[data-status]')).toBeNull();
        expect(document.querySelector('[data-pip]')).toBeNull();
    });
});
