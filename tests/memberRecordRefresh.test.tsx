import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, act, fireEvent, waitFor } from '@testing-library/react';
import { _resetRealtimeHealth } from '../lib/realtimeHealth';
import { recordFor } from './fixtures/memberRecordPayload';
import { HERD_SPREAD_MS } from '../lib/realtimeCooldown';

// =============================================================================
// Writes and bulk changes reach the OPEN record
// =============================================================================
//         your own specialisations): the card kept the old list until the viewer left. The tab that
//         wrote tells the member's open record itself (DataCore `touchMember`); nothing is
//         broadcast (a conduct-timed signal on the base channel, which Clients join, would be a
//         side channel). Bulk rank / unit / role) never refreshed an open record. It now re-reads
//         once the refetched roster shows its member's row moved (rank, unit, role, positions,
//         callsign), in either order, and never for a bulk that left the row alone. Pinned end to
//         end through the REAL DataCoreProvider (a fake realtime client, the harness
//         tests/memberRecordRealtime.test.tsx uses), the REAL MembersProvider (the roster lands
//         through its slice setter, as a `main` refetch does), the real record hook, and; the real
//         modals and the real Session provider. The one thing counted is the `personnel_record`
//         read.

interface FakeChannel {
    name: string;
    handlers: Map<string, (payload: unknown) => void>;
    on(kind: string, filter: { event?: string }, cb: (payload: unknown) => void): FakeChannel;
    subscribe(cb?: (status: string) => void): FakeChannel;
}

const SUBJECT = 11;
const OTHER = 12;
const SELF = 5;

const h = vi.hoisted(() => ({
    channels: [] as unknown[],
    reads: [] as number[],
    rpc: [] as string[],
    currentUser: null as null | Record<string, unknown>,
    // Stable, as the providers keep them.
    ui: {
        setIsTogglingDuty: () => undefined, addToast: () => undefined, playSound: () => undefined,
        setOperationAlert: () => undefined,
    },
    data: {
        setStateFromData: () => undefined, discordConfig: { clientId: 'client-id' }, brandingConfig: {}, allUsers: [] as unknown[],
        fetchUserDetail: async () => null,
    },
    requests: { registerRefreshUser: () => () => undefined },
    notification: { addToast: () => undefined, confirm: async () => true },
}));

vi.mock('../lib/liveClient', async (orig) => (await import('./helpers/fakeLiveClient')).fakeLiveModule(await orig(), h));
vi.mock('../services/apiService', () => ({
    default: {
        rpc: async (action: string) => { h.rpc.push(action); return { data: null }; },
        getStateSubset: async () => ({}),
        getInitialState: async () => (h.currentUser ? { currentUser: h.currentUser } : {}),
        getPersonnelRecord: async (id: number) => {
            h.reads.push(id);
            return recordFor(id, id === SELF ? 'Pilot Five' : 'Ann Able', { isSelf: id === SELF });
        },
    },
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => h.data }));
vi.mock('../contexts/UIContext', () => ({ useUI: () => h.ui }));
vi.mock('../contexts/RequestsContext', () => ({ useRequests: () => h.requests }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => h.notification }));
// The specialisations modal reads useAuth(); here that is the REAL session's value.
vi.mock('../contexts/AuthContext', async () => {
    const session = await import('../contexts/SessionContext');
    return { useAuth: () => session.useSession() };
});

const { DataCoreProvider, useDataCore, STAFF_JOIN_PERMS } = await import('../contexts/DataCoreContext');
const { MembersProvider } = await import('../contexts/MembersContext');
const { SessionProvider } = await import('../contexts/SessionContext');
const { usePersonnelRecord } = await import('../hooks/usePersonnelRecord');
const AddConductEntryModal = (await import('../components/modals/AddConductEntryModal')).default;
const ManageSpecializationsModal = (await import('../components/modals/ManageSpecializationsModal')).default;

let core: ReturnType<typeof useDataCore>;
const CoreProbe: React.FC = () => {
    const value = useDataCore();
    React.useEffect(() => { core = value; }, [value]);
    return null;
};
/** The open record: the real hook, rendered as a status line. */
const RecordProbe: React.FC<{ id: number }> = ({ id }) => {
    const { status, record } = usePersonnelRecord(id);
    return <span data-testid="record">{`${status}:${record?.subject.name ?? ''}`}</span>;
};

const RecordProbeOf: React.FC<{ id: number }> = ({ id }) => <>{usePersonnelRecord(id).status}</>;

type Row = { id: number; name: string; roleId: number; rank?: { id: number; name: string; iconUrl?: string }; unit?: { id: number; name: string }; callsign?: string | null };
const row = (id: number, over: Partial<Row> = {}): Row => ({ id, name: `M${id}`, roleId: 2, rank: { id: 21, name: 'Lieutenant' }, unit: { id: 3, name: '2nd Flight' }, callsign: null, ...over });
/** What the `main` refetch hands back: NEW objects every time, as the server's JSON does. */
let roster: Row[] = [];
const serveRoster = () => roster.map((r) => ({ ...r, rank: r.rank && { ...r.rank }, unit: r.unit && { ...r.unit } }));

const reads = (id = SUBJECT) => h.reads.filter((r) => r === id).length;
const baseChannel = () => (h.channels as FakeChannel[]).filter((c) => c.name === 'live').at(-1) as FakeChannel;
async function fire(payload: Record<string, unknown>, event = 'user_update') {
    const handler = baseChannel().handlers.get(event);
    expect(handler, `no ${event} handler`).toBeTypeOf('function');
    await act(async () => { await handler?.({ payload }); });
}
/** The roster lands through the real slice setter, as a `main` refetch does. */
async function landRoster() {
    await act(async () => { core.applyStateData({ users: serveRoster(), ranks: [] }); });
}
/** Past the org-wide herd's spread too: a bulk user_update's `main` waits up to HERD_SPREAD_MS. */
async function settle() {
    await act(async () => { await vi.advanceTimersByTimeAsync(HERD_SPREAD_MS); });
}

async function boot(children: React.ReactNode) {
    render(<DataCoreProvider><CoreProbe /><MembersProvider>{children}</MembersProvider></DataCoreProvider>);
    await act(async () => {
        // The `main` refetch a bulk user_update asks for: serve the current roster through the slice setters.
        core.registerFetchDataSubset(async (subset: string) => {
            if (subset === 'main') core.applyStateData({ users: serveRoster(), ranks: [] });
        });
        core.registerViewPermissions([...STAFF_JOIN_PERMS], true, 1);
        core.registerFeatureFlags({ warehouseEnabled: false, governmentsEnabled: false, financesEnabled: false, quartermasterEnabled: false });
        await core.notifyDbConnected('org-1');
    });
    await landRoster();
    await waitFor(() => expect(screen.getByTestId('record').textContent).toMatch(/^ready:/));
}

beforeEach(() => {
    h.channels = [];
    h.reads = [];
    h.rpc = [];
    h.currentUser = null;
    roster = [row(SUBJECT), row(OTHER), row(SELF)];
    _resetRealtimeHealth();
    vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => { vi.useRealTimers(); cleanup(); });

describe('A write made on the record page refreshes the open record', () => {
    it('adding a conduct entry (the real modal, the real Members provider) reads the record again', async () => {
        await boot(<>
            <RecordProbe id={SUBJECT} />
            <AddConductEntryModal isOpen onClose={() => undefined} user={{ id: SUBJECT, name: 'Ann Able' } as never} />
        </>);
        expect(reads()).toBe(1);
        fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: 'Late to the muster twice.' } });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add entry' })); });
        await waitFor(() => expect(reads()).toBe(2));
        expect(h.rpc).toContain('admin:add_conduct_entry');
        // Only that member's record: nobody else's was asked for.
        expect(h.reads.filter((r) => r !== SUBJECT)).toEqual([]);
    });

    it('a conduct entry for ANOTHER member leaves this open record alone', async () => {
        await boot(<>
            <RecordProbe id={SUBJECT} />
            <AddConductEntryModal isOpen onClose={() => undefined} user={{ id: OTHER, name: 'Bo Other' } as never} />
        </>);
        fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: 'Noted.' } });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add entry' })); });
        await waitFor(() => expect(h.rpc).toContain('admin:add_conduct_entry'));
        await settle();
        expect(reads()).toBe(1);
    });

    it('saving your own specialisations (the real modal, the real Session provider) reads your record again', async () => {
        h.currentUser = { id: SELF, name: 'Pilot Five', avatarUrl: '', permissions: [], timezone: 'UTC', specializations: [] };
        await boot(<SessionProvider>
            <RecordProbe id={SELF} />
            <ManageSpecializationsModal isOpen onClose={() => undefined} />
        </SessionProvider>);
        // The session has its user before the save is offered.
        await settle();
        const before = reads(SELF);
        expect(before).toBeGreaterThanOrEqual(1);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
        await waitFor(() => expect(reads(SELF)).toBe(before + 1));
        expect(h.rpc).toContain('user:update_specializations');
    });
});

describe('A bulk user_update refreshes an open record whose member moved', () => {
    it('a bulk rank change: the refetched roster moves the member, and the open record reads again', async () => {
        await boot(<RecordProbe id={SUBJECT} />);
        expect(reads()).toBe(1);
        roster = roster.map((r) => (r.id === SUBJECT ? { ...r, rank: { id: 22, name: 'Commander' } } : r));
        // The bulk event asks for `main`; the refetch lands through the slice setter.
        await fire({ bulk: true, count: 40 });
        await settle();
        expect(reads()).toBe(2);
        // A later refetch that changes nothing reads nothing more.
        await landRoster();
        await settle();
        expect(reads()).toBe(2);
    });

    it('a bulk that left the member alone reads nothing: new objects, same values; another member moved', async () => {
        await boot(<RecordProbe id={SUBJECT} />);
        roster = roster.map((r) => (r.id === OTHER ? { ...r, unit: { id: 4, name: '3rd Flight' } } : r));
        await fire({ bulk: true, count: 2 });
        await landRoster();
        await settle();
        expect(reads()).toBe(1);
    });

    it('the refetch that landed BEFORE the event (the tab that made the change) still reads again', async () => {
        await boot(<RecordProbe id={SUBJECT} />);
        roster = roster.map((r) => (r.id === SUBJECT ? { ...r, callsign: 'Ghost' } : r));
        // The acting tab's own refresh lands first. A roster refresh alone reads nothing.
        await landRoster();
        await settle();
        expect(reads()).toBe(1);
        await fire({ bulk: true, count: 5 });
        await settle();
        expect(reads()).toBe(2);
    });

    it('a bulk award that names the member reads again with the roster row unchanged; one naming another member does not', async () => {
        await boot(<RecordProbe id={SUBJECT} />);
        await fire({ bulk: true, count: 1, userIds: [OTHER] });
        await landRoster();
        await settle();
        expect(reads()).toBe(1);
        await fire({ bulk: true, count: 2, userIds: [OTHER, SUBJECT] });
        await landRoster();
        await settle();
        expect(reads()).toBe(2);
    });

    it('an id-less update is a bulk too; a role change through it reads again', async () => {
        await boot(<RecordProbe id={SUBJECT} />);
        await fire({});
        roster = roster.map((r) => (r.id === SUBJECT ? { ...r, roleId: 3 } : r));
        await landRoster();
        await settle();
        expect(reads()).toBe(2);
    });

    it('a rank given a new insignia or a new name names nobody: the open record of a member who holds it reads again, no other', async () => {
        const give = (over: Record<string, unknown>) => { roster = roster.map((r) => (r.id === SUBJECT ? { ...r, rank: { ...(r.rank as { id: number; name: string }), ...over } } : r)); };
        await boot(<><RecordProbe id={SUBJECT} /><span hidden><RecordProbeOf id={OTHER} /></span></>);
        give({ iconUrl: 'https://cdn.example.org/new.webp' });
        await fire({}, 'reference_update');
        await settle();
        expect(reads()).toBe(2);
        // The refetch of the tab that renamed it, with no signal of its own.
        give({ name: 'First Lieutenant' });
        await landRoster();
        await settle();
        expect(reads()).toBe(3);
        await landRoster();
        await settle();
        expect(reads()).toBe(3);
        expect(reads(OTHER)).toBe(1);
    });

    it('an id-ful update reads once, even when its row lands after the read began (no second read)', async () => {
        await boot(<RecordProbe id={SUBJECT} />);
        await fire({ userId: SUBJECT });
        await settle();
        expect(reads()).toBe(2);
        roster = roster.map((r) => (r.id === SUBJECT ? { ...r, rank: { id: 22, name: 'Commander' } } : r));
        await landRoster();
        await settle();
        expect(reads()).toBe(2);
    });
});
