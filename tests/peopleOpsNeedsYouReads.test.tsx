import React from 'react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';

// =============================================================================
// People Ops > Action required: what the page sends, and when its header says Syncing. The shell, the page and the People Ops
// client are real; the API and the contexts are fakes, and every request the page makes is counted here.
//  - Syncing on Action required is its own read's alone: it clears when `people_needs_you` lands, the hr bundle still out (the page
//    draws nothing from that bundle; the other pages keep saying Syncing while it is out).
//  - The officer count (`hr:get_eligible_officers`, a roster-wide scan) decides only whether Unclaimed folds to one line, so it
//    is asked once the read holds an unclaimed row, never for a read with none.
//  - A boot straight onto People Ops runs the reader once, not twice: the bell's boot ask and the page's first read are
//    one read (People Ops' own, with its Open marks), whichever asks first. The bell counts it by its own rules (no figure
//    before an answer, a failure said as one); it is handed once, never after the member left the page, and never to a
//    later read of the page (Try again, leaving a case). An in-app open reads as it did: the page its own, the bell
//    untouched.
// =============================================================================

const h = vi.hoisted(() => ({
    perms: ['hr:view', 'hr:recruiter'] as string[],
    page: 'needs-you' as string,
    tab: null as string | null,
    view: 'people-ops',
    peopleOpsCase: null as string | null,
    reads: [] as string[],
    rpcs: [] as string[],
    needs: [] as Array<{ subset: string; resolve: (v: unknown) => void; reject: (e: unknown) => void }>,
    officers: 1,
    fmt: Object.assign((s: string) => s, { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 3, name: 'Pilot Three', role: 'Member', roleId: 2 }, hasPermission: (p: string) => h.perms.includes(p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: { features: { hr: { enabled: true } }, clientRoleId: 1 }, refreshHR: async () => undefined, hydratedServiceRequests: [], rpcAction: async () => [] }),
}));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false }, governmentElections: [] }) }));
vi.mock('../contexts/IntelContext', () => ({ useIntel: () => ({ activeBulletins: [] }) }));
vi.mock('../contexts/PersistentNotificationsContext', () => ({
    usePersistentNotifications: () => ({
        notifications: [], unreadCount: 0, openActionCount: 0, loaded: true, failed: false, refresh: async () => undefined,
        markRead: async () => {}, markAllRead: async () => {}, deleteNotification: async () => {},
    }),
}));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => vi.fn() }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => false) }) }));
vi.mock('../contexts/HRContext', () => ({ useHR: () => ({ hrApplicants: [], hrJobs: [], hrTemplates: [], hrInterviews: [], hrTransfers: [] }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [], allUsers: [] }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ openAddProspectModal: vi.fn(), openCreateJobModal: vi.fn() }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({
        activeView: h.view, peopleOpsPage: h.page, peopleOpsTab: h.tab, peopleOpsAct: null, peopleOpsCase: h.peopleOpsCase,
        openPeopleOps: vi.fn(), replacePeopleOps: vi.fn(), clearPeopleOpsAct: vi.fn(), openConsole: vi.fn(),
        setSelectedCaseFile: vi.fn(), setActiveView: vi.fn(), viewRequestDetails: vi.fn(), setSelectedBulletin: vi.fn(), openMe: vi.fn(),
    }),
}));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: (subset: string) => {
            h.reads.push(subset);
            if (subset.startsWith('people_needs_you')) return new Promise((resolve, reject) => { h.needs.push({ subset, resolve, reject }); });
            return new Promise(() => undefined);
        },
        rpc: async (action: string) => {
            h.rpcs.push(action);
            return { success: true, data: Array.from({ length: h.officers }, (_, i) => ({ id: 30 + i, name: `Officer ${i}` })) };
        },
    },
}));

// The case page reads itself (tests/caseFileUi and the rest); here it only marks where it is drawn.
vi.mock('../components/views/peopleOps/caseFile/CaseFilePage', () => ({
    default: ({ caseId }: { caseId: string }) => <div data-testid="case-page-stub">{caseId}</div>,
}));

import PeopleOpsView from '../components/views/peopleOps/shell/PeopleOpsView';
import { FetchingContext, createFetchingStore, type FetchingStore } from '../contexts/useIsFetching';
import { ActionRequiredProvider } from '../contexts/ActionRequiredProvider';
import { useActionRequired } from '../hooks/useActionRequired';
import { PEOPLE_NEEDS_SHARED_MS, usePeopleNeedsOnOpening } from '../hooks/usePeopleNeeds';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const band = (rows: unknown[]) => ({ rows, meta: null, more: false });
const caseRow = (n: number) => ({
    id: uuid(n), withheld: false, level: 'full', canWrite: true, kind: 'conduct', tier: 'routine', subject: { userId: 40 + n, name: `Case subject ${n}`, handle: null },
    ladderStage: 'reported', stageId: null, ownerId: null, outcome: null, createdAt: '2026-10-10T00:00:00.000Z', stageDueAt: null, overdue: false,
});
const answer = (unclaimed: number) => ({ peopleNeedsYou: {
    owed: band([]), interviews: band([]), owned: band([caseRow(5)]), unclaimed: band(Array.from({ length: unclaimed }, (_, i) => caseRow(10 + i))), month: null,
} });
const count = (subset: string) => h.reads.filter((r) => r === subset).length;
const officerScans = () => h.rpcs.filter((a) => a === 'hr:get_eligible_officers').length;
const meta = () => document.querySelector('[data-meta-facts]')?.textContent ?? '';
const flush = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
const land = async (unclaimed: number) => {
    await act(async () => { h.needs.shift()?.resolve(answer(unclaimed)); });
    await flush();
};

let fetching: FetchingStore;
const view = () => (
    <FetchingContext value={fetching}>
        <PeopleOpsView />
    </FetchingContext>
);

beforeEach(() => {
    h.perms = ['hr:view', 'hr:recruiter'];
    h.page = 'needs-you';
    h.tab = null;
    h.view = 'people-ops';
    h.peopleOpsCase = null;
    h.reads = [];
    h.rpcs = [];
    h.needs = [];
    h.officers = 1;
    fetching = createFetchingStore();
});
afterEach(cleanup);

describe('Action required: Syncing is its own read\'s', () => {
    it('clears when the Action required rows land, the hr bundle still out', async () => {
        fetching.set('hr', true);
        render(view());
        await flush();
        expect(meta()).toContain('Syncing');
        await land(0);
        expect(document.querySelector('[data-needs-you-band="yours"]')).not.toBeNull();
        expect(meta()).not.toContain('Syncing');
        expect(meta()).toBe('1 yours');
        // The bundle landing changes nothing on Action required.
        act(() => { fetching.set('hr', false); });
        expect(meta()).toBe('1 yours');
    });

    it('says Syncing while the Action required read is out, the hr bundle already in', async () => {
        render(view());
        await flush();
        expect(meta()).toContain('Syncing');
        await land(0);
        expect(meta()).not.toContain('Syncing');
    });

    it('another page still says Syncing while the hr bundle is out, and not once it is in', async () => {
        h.page = 'onboarding';
        h.tab = 'probation';
        h.perms = ['hr:view', 'hr:recruiter', 'hr:onboarding'];
        fetching.set('hr', true);
        render(view());
        await flush();
        await land(0);
        expect(document.querySelector('[data-people-ops-page]')?.getAttribute('data-people-ops-page')).toBe('onboarding');
        expect(meta()).toContain('Syncing');
        act(() => { fetching.set('hr', false); });
        expect(meta()).not.toContain('Syncing');
    });
});

describe('Action required: the officer count is asked only for an unclaimed band', () => {
    it('a caseworker whose read holds no unclaimed row: no officer scan, before or after the read lands', async () => {
        render(view());
        await flush();
        expect(officerScans()).toBe(0);
        await land(0);
        expect(officerScans()).toBe(0);
        expect(document.querySelector('[data-needs-you-empty="unclaimed"]')).not.toBeNull();
        expect(count('people_needs_you')).toBe(1);
    });

    it('a caseworker whose read holds unclaimed rows: one officer scan, and one officer folds the band to its line', async () => {
        render(view());
        await flush();
        expect(officerScans()).toBe(0);
        await land(2);
        expect(officerScans()).toBe(1);
        const line = document.querySelector('[data-unclaimed-collapsed]') as HTMLElement;
        expect(line.textContent).toContain('Unclaimed · 2');
    });

    it('several officers: the band is drawn in full once the count lands', async () => {
        h.officers = 3;
        render(view());
        await land(2);
        expect(officerScans()).toBe(1);
        expect(document.querySelector('[data-unclaimed-collapsed]')).toBeNull();
        expect(document.querySelectorAll('[data-needs-you-band="unclaimed"] [data-needs-you-row]')).toHaveLength(2);
    });

    it('a member who may not claim never asks, unclaimed rows or not', async () => {
        h.perms = ['hr:view'];
        render(view());
        await land(2);
        expect(officerScans()).toBe(0);
    });
});

// ── A boot straight onto People Ops: the bell and the page, one read. ──
const PAGE = 'people_needs_you';
const HOME = 'people_needs_you&view=home';
/** What the bell's feed says of People Ops: its state and its item. */
function Bell() {
    const feed = useActionRequired();
    return <div data-bell-state={feed.peopleNeedsState}>{feed.needsYou.filter((i) => i.source === 'hr' || i.key.includes('people-ops')).map((i) => <p key={i.key} data-bell-item="">{i.title}</p>)}</div>;
}
const bellState = () => document.querySelector('[data-bell-state]')?.getAttribute('data-bell-state');
const bellItem = () => document.querySelector('[data-bell-item]')?.textContent ?? null;
/** Home's opening, as its rail asks (hooks/usePeopleNeeds.ts). */
function HomeOpening() {
    usePeopleNeedsOnOpening();
    return null;
}
const app = (page: boolean, home = false) => (
    <FetchingContext value={fetching}>
        <ActionRequiredProvider>
            <Bell />
            {page && <PeopleOpsView />}
            {home && <HomeOpening />}
        </ActionRequiredProvider>
    </FetchingContext>
);
const rowsDrawn = () => document.querySelectorAll('[data-needs-you-band="yours"] [data-needs-you-row]').length;

describe('a boot straight onto People Ops: the reader runs once', () => {
    it('the bell and the page mounted together: one people_needs_you read, drawn by the page and counted by the bell', async () => {
        render(app(true));
        await flush();
        expect(count(PAGE)).toBe(1);
        expect(count(HOME)).toBe(0);
        // While it is out the bell has no figure.
        expect(bellState()).toBe('reading');
        expect(bellItem()).toBeNull();
        await land(0);
        expect(rowsDrawn()).toBe(1);
        expect(bellState()).toBe('read');
        expect(bellItem()).toBe('1 pending in People Ops');
        expect(count(PAGE) + count(HOME)).toBe(1);
    });

    it('the page drawn after the bell asked (its code still on its way): it takes that read, still one', async () => {
        const { rerender } = render(app(false));
        await flush();
        expect(count(PAGE)).toBe(1);
        rerender(app(true));
        await flush();
        expect(count(PAGE)).toBe(1);
        await land(0);
        expect(rowsDrawn()).toBe(1);
        expect(bellItem()).toBe('1 pending in People Ops');
        expect(count(PAGE) + count(HOME)).toBe(1);
    });

    it('the page drawn just after that read landed takes it; one drawn later than the shared window reads for itself', async () => {
        const { rerender, unmount } = render(app(false));
        await flush();
        await land(0);
        rerender(app(true));
        await flush();
        expect(rowsDrawn()).toBe(1);
        expect(count(PAGE)).toBe(1);
        unmount();

        h.reads = [];
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            const late = render(app(false));
            await flush();
            await land(0);
            vi.setSystemTime(Date.now() + PEOPLE_NEEDS_SHARED_MS + 1);
            late.rerender(app(true));
            await flush();
            expect(count(PAGE)).toBe(2);
            await land(0);
            expect(rowsDrawn()).toBe(1);
        } finally {
            vi.useRealTimers();
        }
    });

    it('the page\'s later reads are its own: Try again after a failed boot read reads again, the bell keeps its failure', async () => {
        render(app(true));
        await flush();
        expect(count(PAGE)).toBe(1);
        await act(async () => { h.needs.shift()?.reject(new Error('down')); });
        await flush();
        expect(bellState()).toBe('failed');
        expect(bellItem()).toBeNull();
        const retry = document.querySelector('[data-needs-you-retry], button[data-testid="needs-you-retry"]') as HTMLElement | null
            ?? Array.from(document.querySelectorAll('button')).find((b) => /Try again/.test(b.textContent ?? '')) as HTMLElement;
        await act(async () => { retry.click(); });
        await flush();
        expect(count(PAGE)).toBe(2);
        await land(0);
        expect(rowsDrawn()).toBe(1);
        // The page's own read is not the bell's: it says what its own read said.
        expect(bellState()).toBe('failed');
    });

    it('a boot onto a case, then Action required: the boot read is not handed to the page, which reads for itself', async () => {
        h.peopleOpsCase = uuid(5);
        h.page = null as unknown as string;
        const { rerender } = render(app(true));
        await flush();
        expect(count(PAGE)).toBe(1);
        await land(0);
        h.peopleOpsCase = null;
        h.page = 'needs-you';
        rerender(app(true));
        await flush();
        expect(count(PAGE)).toBe(2);
    });

    it('left for Home: the boot read is spent, Home asks its own (never the page\'s Open marks)', async () => {
        const { rerender } = render(app(true));
        await flush();
        await land(0);
        h.view = 'dashboard';
        rerender(app(false, true));
        await flush();
        expect(count(PAGE)).toBe(1);
        // Home's opening asks through the share: its own read, never the one People Ops drew (within the window or not).
        expect(count(HOME)).toBe(1);
        await land(2);
        expect(bellItem()).toBe('3 pending in People Ops');
    });
});

describe('an in-app open of People Ops reads as it did', () => {
    it('signed in on Home: the bell reads Home\'s, the page then reads its own once, and the bell keeps its answer', async () => {
        h.view = 'dashboard';
        const { rerender } = render(app(false));
        await flush();
        expect(count(HOME)).toBe(1);
        await land(0);
        expect(bellItem()).toBe('1 pending in People Ops');
        h.view = 'people-ops';
        rerender(app(true));
        await flush();
        expect(count(PAGE)).toBe(1);
        expect(count(HOME)).toBe(1);
        await land(2);
        expect(rowsDrawn()).toBe(1);
        // The page's read is its own: the bell still says what its own read said.
        expect(bellItem()).toBe('1 pending in People Ops');
    });
});
