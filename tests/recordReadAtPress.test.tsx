import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import { recordFor } from './fixtures/memberRecordPayload';
import { preloadable } from '../lib/preloadable';
import type { ViewGateContext } from '../lib/viewGates';

// =============================================================================
// The record's one read (`personnel_record`) is sent at the PRESS that opens the record, beside the record's code, and the
// record's first read takes it (hooks/personnelRecordPrime.ts). Before, the read waited for the code to come and the record to
// mount: on a cold open it was the second serial step, never the first.
//
// Measured here with the real NavigationProvider, the real record views and the real hook, the code held back until the test
// lets it come and every request seen at the fetch:
//   - a cold open sends `personnel_record` BEFORE the code resolves (steps before the read: 0, was 1, the code);
//   - exactly one `personnel_record` per open (another member's, and your own);
//   - a retry and a realtime re-read never take the handed-over answer; another member's press replaces it; one older than
//     10 s is dropped; a change heard before the take drops it;
//   - a viewer who may not open the place, a Client, or a record already on screen starts nothing.
// =============================================================================

const SELF = 5;
const ANN = 11;
const BEN = 12;

const h = vi.hoisted(() => ({
    permissions: new Set<string>(),
    isClient: false,
    /** Government and Finances switched on. */
    modules: false,
    allUsers: [{ id: 11, name: 'Ann Able' }, { id: 12, name: 'Ben Bold' }, { id: 5, name: 'Pilot Five' }],
    /** Every record hook's realtime ear for Ann, as DataCore holds them (an id-ful `user_update` naming her calls each). */
    annEars: new Set<() => void>(),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({
        currentUser: { id: 5, name: 'Pilot Five', avatarUrl: '/a.png', role: 'Member', roleId: 2, rank: { name: 'Ensign' }, permissions: [...h.permissions], officePermissions: [] },
        hasPermission: (p: string) => h.permissions.has(p),
        logout: vi.fn(), idleTime: 0, clearDuty: vi.fn(), syncCurrentUserRoles: vi.fn(),
    }),
    useFormatDate: () => ({ prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
vi.mock('../contexts/DataCoreContext', async (orig) => ({
    ...(await orig<object>()),
    // As DataCore's watch: registered by the committed record, removed when it leaves.
    useMemberUpdates: (id: number | null, onUpdate: () => void) => {
        React.useEffect(() => {
            if (id !== 11) return undefined;
            h.annEars.add(onUpdate);
            return () => { h.annEars.delete(onUpdate); };
        }, [id, onUpdate]);
    },
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: { clientRoleId: 1, features: {} }, fetchUserDetail: vi.fn(async () => null), rpcAction: vi.fn(), refreshHR: vi.fn(), governmentsFeatureConfig: { enabled: false } }),
}));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: 'Org' }, radioConfig: { configured: false }, serviceTypes: [] }) }));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        allUsers: h.allUsers, dutyMode: 'off', onDutyCount: 0, myShift: null, shifts: [], shiftFor: () => null, specializationTags: [],
        units: [], ranks: [], roles: [], securityClearances: [], limitingMarkers: [],
        updateUserRecord: vi.fn(), updateUserClearance: vi.fn(), refreshRoster: vi.fn(),
    }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => false) }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({
    useModalRegistry: () => ({ setIsManageSpecializationsModalOpen: vi.fn(), openAwardSingleCertModal: vi.fn(), openAwardSingleCommendModal: vi.fn(), openAddConductEntryModal: vi.fn(), openTransferModal: vi.fn(), openRequestClearanceModal: vi.fn() }),
}));
vi.mock('../contexts/RadioContext', () => ({ useRadio: () => ({ isConnected: false, isTransmitting: false, activeSpeakers: [] }) }));
vi.mock('../contexts/HRContext', () => ({
    useHR: () => ({ hrTransfers: [], hrPositions: [], hrApplicants: [], hrRead: { answered: true, applicants: true, interviews: true, transfers: true, failed: false }, refreshHR: vi.fn() }),
}));
vi.mock('../contexts/SessionContext', () => ({ useSession: () => ({ syncCurrentUserRoles: vi.fn(async () => ({ success: true })) }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ MemberAvatar: () => <span data-avatar="" />, default: ({ person }: { person?: { name: string } | null }) => <span>{person?.name ?? ''}</span> }));
vi.mock('../components/views/personnel/profile/ProfileTab', () => ({ default: () => <div data-testid="profile-tab" /> }));
vi.mock('../components/views/personnel/SettingsTab', () => ({ default: () => <div data-testid="settings-tab" /> }));
vi.mock('../components/views/academy/transcript/MeLearning', () => ({ default: () => <div data-testid="learning-tab" /> }));
vi.mock('../components/views/academy/transcript/AwardsTrainingRecord', () => ({ default: () => null }));

const { NavigationProvider, useNavigation } = await import('../contexts/NavigationContext');
const prime = await import('../hooks/personnelRecordPrime');
const pagePrime = await import('../hooks/pagePrime');
const { default: RecordPrimeHost } = await import('../components/layout/RecordPrimeHost');
const { HANDOVER_MS } = await import('../lib/handover');
const { registerViewCode } = await import('../lib/screenPreload');
// Transformed once, before any test holds the code back (vitest's transform is not the browser's network).
await import('../components/views/personnel/record/MemberRecordView');
await import('../components/views/personnel/record/MeView');

const RECORDS: Record<number, ReturnType<typeof recordFor>> = {
    [ANN]: recordFor(ANN, 'Ann Able'),
    [BEN]: recordFor(BEN, 'Ben Bold'),
    [SELF]: recordFor(SELF, 'Pilot Five', { isSelf: true }),
};

/** What happened, in order: each request as it is sent (`subset id`), and `code` when the record's code resolved. */
let events: string[] = [];
/** The record reads' answers waiting to be let through, in the order they were sent. */
let held: Array<{ id: number; release: (status?: number) => void }> = [];
let failNext = false;

function stubFetch() {
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        const q = new URL(url, 'http://x.test').searchParams;
        const subset = q.get('subset') ?? '';
        const id = Number(q.get('id'));
        events.push(`${subset}${q.get('id') ? ` ${id}` : ''}`);
        if (subset !== 'personnel_record') return Promise.resolve(new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
        const failing = failNext;
        failNext = false;
        return new Promise<Response>((resolve) => {
            held.push({
                id,
                release: (status = failing ? 500 : 200) => resolve(new Response(status === 200 ? JSON.stringify(RECORDS[id] ?? null) : '{}', { status, headers: { 'Content-Type': 'application/json' } })),
            });
        });
    }));
}
const recordReads = () => events.filter((e) => e.startsWith('personnel_record'));
const releaseAll = async () => { await act(async () => { for (const r of held.splice(0)) r.release(); }); };

/** The record's code, held until the test lets it come (DashboardApp's `view(() => import(...))`). */
function heldCode() {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => { release = r; });
    const loaded = () => gate.then(() => { events.push('code'); });
    return {
        MemberRecordView: preloadable(() => loaded().then(() => import('../components/views/personnel/record/MemberRecordView'))),
        MeView: preloadable(() => loaded().then(() => import('../components/views/personnel/record/MeView'))),
        release: async () => { await act(async () => { release(); await gate; }); },
    };
}

const gateOf = (): ViewGateContext => ({
    hasPermission: (p: string) => h.permissions.has(p), isClient: h.isClient, features: h.modules ? { finances: { enabled: true } } : undefined, governmentsEnabled: h.modules,
} as ViewGateContext);

function Shell({ code }: { code: ReturnType<typeof heldCode> }) {
    const { activeView, viewMemberProfile, openMe, setActiveView, openGovernment, openFinances } = useNavigation();
    const { MemberRecordView, MeView } = code;
    return (
        <>
            <RecordPrimeHost selfId={SELF} gate={gateOf()} />
            <button type="button" onClick={() => viewMemberProfile({ id: ANN, name: 'Ann Able' } as never)}>open Ann</button>
            <button type="button" onClick={() => viewMemberProfile(BEN)}>open Ben</button>
            <button type="button" onClick={() => viewMemberProfile(SELF)}>open my chip</button>
            <button type="button" onClick={() => openMe()}>open me</button>
            <button type="button" onClick={() => openMe('settings')}>my settings</button>
            <button type="button" onClick={() => setActiveView('roster')}>go roster</button>
            <button type="button" onClick={() => setActiveView('government')}>go government</button>
            <button type="button" onClick={() => openGovernment('elections')}>go elections</button>
            <button type="button" onClick={() => openFinances('ledger')}>go ledger</button>
            {/* As DashboardApp: each view keyed by its key. */}
            <main key={activeView}>
                {activeView === 'member-record' && <MemberRecordView />}
                {activeView === 'me' && <MeView />}
            </main>
        </>
    );
}

const staff = () => new Set(['user:view:roster', 'admin:user:update']);
const heading = (name: string) => screen.findByRole('heading', { level: 2, name });

beforeEach(() => {
    events = [];
    held = [];
    failNext = false;
    h.permissions = staff();
    h.isClient = false;
    h.modules = false;
    h.annEars.clear();
    window.history.replaceState({}, '', '/?view=roster');
    stubFetch();
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    prime.setRecordPrimeEars(null);
});

async function mount(code = heldCode()) {
    render(<NavigationProvider><Shell code={code} /></NavigationProvider>);
    fireEvent.click(screen.getByRole('button', { name: 'go roster' }));
    events = [];
    return code;
}

describe('the record read starts at the press', () => {
    it('a cold open of another member: the read is sent before the code resolves, and only one is sent', async () => {
        const code = await mount();
        fireEvent.click(screen.getByRole('button', { name: 'open Ann' }));
        // Steps before the record's read: 0 (was 1: the code, then the read from the record's effect).
        expect(events).toEqual([`personnel_record ${ANN}`]);
        await code.release();
        await releaseAll();
        expect(await heading('Ann Able')).toBeInTheDocument();
        expect(events.indexOf(`personnel_record ${ANN}`)).toBeLessThan(events.indexOf('code'));
        expect(recordReads()).toEqual([`personnel_record ${ANN}`]);
    });

    it('your own record from the avatar (me) and from your own chip: one read each, sent before the code', async () => {
        const code = await mount();
        fireEvent.click(screen.getByRole('button', { name: 'open me' }));
        expect(events).toEqual([`personnel_record ${SELF}`]);
        await code.release();
        await releaseAll();
        expect(await heading('Pilot Five')).toBeInTheDocument();
        expect(recordReads()).toEqual([`personnel_record ${SELF}`]);

        // Your own chip opens `member-record`, a different page (a new mount): its own one read, at the press.
        events = [];
        fireEvent.click(screen.getByRole('button', { name: 'open my chip' }));
        expect(events).toEqual([`personnel_record ${SELF}`]);
        await releaseAll();
        expect(await heading('Pilot Five')).toBeInTheDocument();
        expect(recordReads()).toEqual([`personnel_record ${SELF}`]);
    });

    it("your own chip starts your own surface's code with the press (it is code of its own); another member's never does", async () => {
        const meCode = vi.fn(async () => undefined);
        const codeOf = (fn: () => Promise<void>) => ({ preload: fn, isLoaded: () => false });
        registerViewCode({ me: codeOf(meCode) }, {});
        try {
            await mount();
            fireEvent.click(screen.getByRole('button', { name: 'open Ann' }));
            expect(meCode).not.toHaveBeenCalled();
            fireEvent.click(screen.getByRole('button', { name: 'open my chip' }));
            expect(meCode).toHaveBeenCalledTimes(1);
            // Only code moves: the one request is the record's own read.
            expect(events.filter((e) => !e.startsWith('personnel_record'))).toEqual([]);
            cleanup();

            // A viewer who may not open the record page starts nothing of it.
            meCode.mockClear();
            h.permissions = new Set();
            h.isClient = true;
            await mount();
            fireEvent.click(screen.getByRole('button', { name: 'open my chip' }));
            expect(meCode).not.toHaveBeenCalled();
        } finally {
            registerViewCode({}, {});
            await releaseAll();
        }
    });

    it('a record already on screen starts nothing: the same member pressed again, or a Me tab moved to', async () => {
        const code = await mount();
        fireEvent.click(screen.getByRole('button', { name: 'open Ann' }));
        await code.release();
        await releaseAll();
        await heading('Ann Able');
        events = [];
        fireEvent.click(screen.getByRole('button', { name: 'open Ann' }));
        await act(async () => { await Promise.resolve(); });
        expect(recordReads()).toEqual([]);

        fireEvent.click(screen.getByRole('button', { name: 'open me' }));
        await releaseAll();
        await heading('Pilot Five');
        events = [];
        fireEvent.click(screen.getByRole('button', { name: 'my settings' }));
        await act(async () => { await Promise.resolve(); });
        expect(recordReads()).toEqual([]);
    });

    it('a press on Ann then Ben draws Ben, never Ann', async () => {
        const code = await mount();
        fireEvent.click(screen.getByRole('button', { name: 'open Ann' }));
        fireEvent.click(screen.getByRole('button', { name: 'open Ben' }));
        await code.release();
        await releaseAll();
        expect(await heading('Ben Bold')).toBeInTheDocument();
        expect(screen.queryByRole('heading', { level: 2, name: 'Ann Able' })).toBeNull();
        // Ben's record took Ben's read: nothing more was sent for it.
        expect(recordReads().filter((e) => e === `personnel_record ${BEN}`)).toHaveLength(1);
    });

    it('a retry and a realtime re-read never take a handed-over answer', async () => {
        const code = await mount();
        fireEvent.click(screen.getByRole('button', { name: 'open Ann' }));
        await code.release();
        await releaseAll();
        await heading('Ann Able');
        // A read for Ann handed over while her record is already open (nothing takes it but a FIRST read).
        prime.setRecordPrimeHost({ selfId: SELF, mayOpen: () => true });
        prime.primePersonnelRecord({ view: 'roster', memberId: null }, { view: 'member-record', memberId: ANN });
        expect(recordReads()).toHaveLength(2);
        // The realtime re-read (an id-ful user_update naming Ann) sends its own read.
        await act(async () => { for (const ear of [...h.annEars]) ear(); });
        expect(recordReads()).toHaveLength(3);
        await releaseAll();
        // The handed-over one is still there, untaken: the re-read did not use it.
        expect(prime.takePrimedPersonnelRecord(ANN)).not.toBeNull();
    });

    it('a failed read at the press lands as the record\'s failure, and its retry reads afresh', async () => {
        const code = await mount();
        failNext = true;
        fireEvent.click(screen.getByRole('button', { name: 'open Ann' }));
        await code.release();
        await releaseAll();
        const again = await screen.findByRole('button', { name: /try again/i });
        fireEvent.click(again);
        expect(recordReads()).toEqual([`personnel_record ${ANN}`, `personnel_record ${ANN}`]);
        await releaseAll();
        expect(await heading('Ann Able')).toBeInTheDocument();
    });

    it('a change to the member heard before the record takes the read drops it: the record reads for itself', async () => {
        const watched: Array<{ id: number; onUpdate: () => void; onBulk?: () => void }> = [];
        prime.setRecordPrimeEars((id, onUpdate, onBulk) => {
            const w = { id, onUpdate, onBulk };
            watched.push(w);
            return () => { watched.splice(watched.indexOf(w), 1); };
        });
        const code = await mount();
        fireEvent.click(screen.getByRole('button', { name: 'open Ann' }));
        expect(watched.map((w) => w.id)).toEqual([ANN]);
        watched[0].onUpdate();
        // Dropped, and its ears with it.
        expect(watched).toEqual([]);
        await code.release();
        expect(recordReads()).toEqual([`personnel_record ${ANN}`, `personnel_record ${ANN}`]);
        await releaseAll();
        expect(await heading('Ann Able')).toBeInTheDocument();

        // A bulk one drops it too, and a take ends the watch.
        prime.primePersonnelRecord({ view: 'roster', memberId: null }, { view: 'member-record', memberId: BEN });
        expect(watched.map((w) => w.id)).toEqual([BEN]);
        watched[0].onBulk?.();
        expect(watched).toEqual([]);
        expect(prime.takePrimedPersonnelRecord(BEN)).toBeNull();
        prime.primePersonnelRecord({ view: 'roster', memberId: null }, { view: 'member-record', memberId: BEN });
        expect(prime.takePrimedPersonnelRecord(BEN)).not.toBeNull();
        expect(watched).toEqual([]);
        await releaseAll();
    });

    it('a viewer who may not open the place, a Client, or no signed-in shell: nothing is sent before the record mounts', async () => {
        h.permissions = new Set();
        await mount();
        fireEvent.click(screen.getByRole('button', { name: 'open Ann' }));
        expect(events).toEqual([]);
        cleanup();

        h.permissions = staff();
        h.isClient = true;
        await mount();
        fireEvent.click(screen.getByRole('button', { name: 'open me' }));
        fireEvent.click(screen.getByRole('button', { name: 'go roster' }));
        fireEvent.click(screen.getByRole('button', { name: 'open Ann' }));
        expect(events).toEqual([]);
        cleanup();

        // Signed out: the host is gone, nothing starts.
        expect(() => prime.primePersonnelRecord({ view: 'roster', memberId: null }, { view: 'member-record', memberId: ANN })).not.toThrow();
        expect(events).toEqual([]);
    });
});

describe('the handover is one answer, 10 s at most', () => {
    it('a read older than 10 s is dropped: the record reads for itself', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        prime.setRecordPrimeHost({ selfId: SELF, mayOpen: () => true });
        prime.primePersonnelRecord({ view: 'roster', memberId: null }, { view: 'member-record', memberId: ANN });
        expect(recordReads()).toEqual([`personnel_record ${ANN}`]);
        vi.advanceTimersByTime(HANDOVER_MS - 1);
        prime.primePersonnelRecord({ view: 'roster', memberId: null }, { view: 'member-record', memberId: BEN });
        vi.advanceTimersByTime(HANDOVER_MS + 1);
        expect(prime.takePrimedPersonnelRecord(BEN)).toBeNull();
        expect(prime.takePrimedPersonnelRecord(ANN)).toBeNull();
        prime.setRecordPrimeHost(null);
    });

    it('within 10 s the first read takes it, once', () => {
        prime.setRecordPrimeHost({ selfId: SELF, mayOpen: () => true });
        prime.primePersonnelRecord({ view: 'roster', memberId: null }, { view: 'member-record', memberId: ANN });
        expect(prime.takePrimedPersonnelRecord(BEN)).toBeNull();
        expect(prime.takePrimedPersonnelRecord(ANN)).not.toBeNull();
        expect(prime.takePrimedPersonnelRecord(ANN)).toBeNull();
        prime.setRecordPrimeHost(null);
    });

    it('a read started for one viewer is never taken by another, nor with nobody signed in', () => {
        prime.setRecordPrimeHost({ selfId: SELF, mayOpen: () => true });
        prime.primePersonnelRecord({ view: 'roster', memberId: null }, { view: 'member-record', memberId: ANN });
        // The shell leaves and another viewer's arrives within the 10 s.
        prime.setRecordPrimeHost(null);
        prime.setRecordPrimeHost({ selfId: 99, mayOpen: () => true });
        expect(prime.takePrimedPersonnelRecord(ANN)).toBeNull();

        prime.primePersonnelRecord({ view: 'roster', memberId: null }, { view: 'member-record', memberId: ANN });
        prime.setRecordPrimeHost(null);
        expect(prime.takePrimedPersonnelRecord(ANN)).toBeNull();

        // The same viewer's shell drawn again (its gate moved) keeps it.
        prime.setRecordPrimeHost({ selfId: SELF, mayOpen: () => true });
        prime.primePersonnelRecord({ view: 'roster', memberId: null }, { view: 'member-record', memberId: ANN });
        prime.setRecordPrimeHost(null);
        prime.setRecordPrimeHost({ selfId: SELF, mayOpen: () => true });
        expect(prime.takePrimedPersonnelRecord(ANN)).not.toBeNull();
        prime.setRecordPrimeHost(null);
    });
});

describe('waiting for the code', () => {
    it('the record draws as soon as both have come, whichever comes last', async () => {
        const code = await mount();
        fireEvent.click(screen.getByRole('button', { name: 'open Ann' }));
        await releaseAll();
        await code.release();
        await waitFor(() => expect(screen.getByRole('heading', { level: 2, name: 'Ann Able' })).toBeInTheDocument());
        expect(recordReads()).toEqual([`personnel_record ${ANN}`]);
    });
});

describe('a navigation into a module page sends its mount reads with the call', () => {
    const moduleReads = () => events.filter((e) => ['government', 'gov_overview', 'finances', 'finance_position'].includes(e));

    it('Government walked into: the bundle and the Overview; again while there: nothing; Finances: the bundle and the position', async () => {
        h.permissions = new Set(['gov:view', 'finance:view']);
        h.modules = true;
        render(<NavigationProvider><Shell code={heldCode()} /></NavigationProvider>);
        fireEvent.click(screen.getByText('go government'));
        expect(moduleReads()).toEqual(['government', 'gov_overview']);
        fireEvent.click(screen.getByText('go government'));
        fireEvent.click(screen.getByText('go ledger'));
        expect(moduleReads()).toEqual(['government', 'gov_overview', 'finances', 'finance_position']);
        expect(pagePrime.takePageReads('finances', SELF)).not.toBeNull();
        fireEvent.click(screen.getByText('go elections'));
        // A page other than the bare Overview reads the bundle alone as it mounts.
        expect(moduleReads().slice(4)).toEqual(['government']);
        expect([...(pagePrime.takePageReads('government', SELF)?.keys() ?? [])]).toEqual(['government']);
    });

    it('nothing for a viewer the page does not read for: no gov:view or finance:view, the modules off, or a Client', () => {
        h.permissions = new Set(['user:view:roster']);
        h.modules = true;
        const { unmount } = render(<NavigationProvider><Shell code={heldCode()} /></NavigationProvider>);
        fireEvent.click(screen.getByText('go government'));
        fireEvent.click(screen.getByText('go ledger'));
        unmount();
        h.permissions = new Set(['gov:view', 'finance:view']);
        h.modules = false;
        const second = render(<NavigationProvider><Shell code={heldCode()} /></NavigationProvider>);
        fireEvent.click(screen.getByText('go government'));
        fireEvent.click(screen.getByText('go ledger'));
        second.unmount();
        h.modules = true;
        h.isClient = true;
        render(<NavigationProvider><Shell code={heldCode()} /></NavigationProvider>);
        fireEvent.click(screen.getByText('go government'));
        expect(moduleReads()).toEqual([]);
    });
});
