import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

// =============================================================================
// ONE feed behind the bell, the member home and its rail (contexts/ActionRequiredProvider.tsx). Its two reads
// (`gov_citizen&part=changed`, `people_needs_you`) go once however many readers are on screen. Every opening of Home asks
// `people_needs_you` (the rail does, whether or not the People Ops widget is on the page) and all of them share that one read;
// the sign-in's is Home's only where the member landed there, and leaving a page spends what was read on it. A read that failed
// clears both lines (never an older count). While People Ops is out, or failed, an empty inbox is not "nothing waits". A Client
// and a signed-out viewer read neither. The feed, the bell, the rail and the widget are real; the contexts and the API are
// fakes.
// =============================================================================

const h = vi.hoisted(() => ({
    user: { id: 5, role: 'Member', roleId: 4 } as null | { id: number; role: string; roleId: number },
    perms: new Set<string>(),
    gov: true,
    view: 'dashboard',
    reads: [] as string[],
    needs: (async () => ({})) as () => Promise<unknown>,
    spine: {} as Record<string, unknown>,
    elections: [] as unknown[],
    opened: [] as Array<string | null>,
}));
const FMT = vi.hoisted(() => ({ fmt: Object.assign((iso?: string | null) => String(iso ?? ''), { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }) }));

vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ hydratedServiceRequests: [], orgMeta: { features: {}, clientRoleId: 1 }, rpcAction: async () => [] }),
}));
vi.mock('../contexts/IntelContext', () => ({ useIntel: () => ({ activeBulletins: [] }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentElections: h.elections, governmentsFeatureConfig: { enabled: h.gov } }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.user, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => FMT.fmt,
}));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ activeView: h.view, setActiveView: () => {}, viewRequestDetails: () => {}, setSelectedBulletin: () => {}, openPeopleOps: () => {}, openMe: () => {} }),
}));
vi.mock('../contexts/PersistentNotificationsContext', () => ({ usePersistentNotifications: () => h.spine }));
vi.mock('../hooks/useOpenNotificationLink', () => ({ useOpenNotificationLink: () => (link: string | null) => { h.opened.push(link); } }));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: (subset: string) => {
            h.reads.push(subset);
            if (subset === 'people_needs_you&view=home') return h.needs();
            if (subset === 'people_openings') return Promise.resolve({ peopleOpenings: [] });
            return Promise.resolve({ changedForMe: { state: 'ok', data: { rows: [] } }, notifiedOrders: { state: 'ok', data: [] } });
        },
    },
}));

import HeaderNotificationsBell from '../components/layout/HeaderNotificationsBell';
import NeedsYouRail from '../components/views/home/NeedsYouRail';
import PeopleOpsWidget from '../components/views/home/widgets/PeopleOpsWidget';
import { ActionRequiredProvider } from '../contexts/ActionRequiredProvider';
import { SubsetWatchContext } from '../contexts/useWatchSubset';
import { countingWatch } from './helpers/countingWatch';
import { useActionRequired } from '../hooks/useActionRequired';
import { PEOPLE_NEEDS_SHARED_MS } from '../hooks/usePeopleNeeds';
import { SKELETON_DELAY_MS } from '../components/shared/ui/surface/useShownAfter';

const T0 = Date.parse('2026-11-25T01:00:00.000Z');
const band = (rows: unknown[]) => ({ rows, meta: null, more: false });
const interview = (id: string) => ({ id, withheld: false, applicationId: `c-${id}`, candidateName: 'Cand', scheduledAt: new Date(T0 + 86_400_000).toISOString(), completedAt: null, status: 'Scheduled', templateId: null, interviewerId: 5, panelIds: [] });
const waiting = (n: number) => ({ peopleNeedsYou: { owed: band([]), interviews: band(Array.from({ length: n }, (_, i) => interview(`i${i}`))), owned: null, unclaimed: null, month: null } });
const count = (subset: string) => h.reads.filter((r) => r === subset).length;
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(20); });

function App({ home, widget = true }: { home: boolean; widget?: boolean }) {
    return (
        <ActionRequiredProvider>
            <HeaderNotificationsBell />
            {home && <NeedsYouRail />}
            {home && widget && <PeopleOpsWidget size="S" now={T0} />}
        </ActionRequiredProvider>
    );
}
/** The member goes to another page (Home comes off), or back to Home. */
const goTo = (rerender: (ui: React.ReactElement) => void, view: string, widget = true) => {
    h.view = view;
    rerender(<App home={view === 'dashboard'} widget={widget} />);
};
const rail = () => screen.getByRole('region', { name: 'Needs you' });

beforeEach(() => {
    vi.useFakeTimers({ now: T0 });
    h.user = { id: 5, role: 'Member', roleId: 4 };
    h.perms = new Set(['hr:view', 'gov:view']);
    h.gov = true;
    h.view = 'dashboard';
    h.reads = [];
    h.needs = async () => waiting(2);
    h.elections = [];
    h.opened = [];
    h.spine = {
        notifications: [], unreadCount: 0, openActionCount: 0, loaded: true, failed: false, refresh: vi.fn(async () => undefined),
        markRead: async () => {}, markAllRead: async () => {}, deleteNotification: async () => {},
    };
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('one feed, read once', () => {
    it('the bell, the rail and the People Ops widget together: each of the two reads goes once, and all three say the same', async () => {
        render(<App home />);
        await settle();
        expect(count('gov_citizen&part=changed')).toBe(1);
        expect(count('people_needs_you&view=home')).toBe(1);
        expect(screen.getByTestId('bell-badge')).toHaveTextContent('1');
        expect(screen.getByText('2 waiting on you in People Ops')).toBeInTheDocument();
        expect(screen.getByText('2 waiting on you')).toBeInTheDocument();
    });

    it('a seat recusal now refuses is never counted as waiting: the rail and the widget count only the work', async () => {
        const seat = { handle: `h1_${'a'.repeat(48)}`, withheld: true, scheduledAt: new Date(T0 + 86_400_000).toISOString(), seatRecused: true };
        h.needs = async () => ({ peopleNeedsYou: { ...waiting(0).peopleNeedsYou, interviews: band([interview('i0'), interview('i1'), seat]) } });
        render(<App home />);
        await settle();
        expect(screen.getByText('2 waiting on you in People Ops')).toBeInTheDocument();
        expect(screen.getByText('2 waiting on you')).toBeInTheDocument();
    });

    it('Home opened after the sign-in read: its widget takes that read while it is out, and a read that started as it opened', async () => {
        let answer!: (v: unknown) => void;
        h.needs = () => new Promise((r) => { answer = r; });
        const { rerender } = render(<App home={false} />);
        await settle();
        rerender(<App home />);
        await settle();
        expect(count('people_needs_you&view=home')).toBe(1);
        // The wait is the kit's skeleton, drawn after its delay.
        await act(async () => { await vi.advanceTimersByTimeAsync(SKELETON_DELAY_MS); });
        expect(screen.getByRole('status', { name: 'Fetching People Ops' })).toBeInTheDocument();
        await act(async () => { answer(waiting(3)); await vi.advanceTimersByTimeAsync(5); });
        expect(screen.getByText('3 waiting on you')).toBeInTheDocument();
        expect(count('people_needs_you&view=home')).toBe(1);
    });

    it('an answer older than the page\'s own need is read again, and the bell follows that read', async () => {
        const { rerender } = render(<App home={false} />);
        await settle();
        h.needs = async () => waiting(1);
        await act(async () => { await vi.advanceTimersByTimeAsync(PEOPLE_NEEDS_SHARED_MS + 1000); });
        rerender(<App home />);
        await settle();
        expect(count('people_needs_you&view=home')).toBe(2);
        expect(screen.getByText('1 waiting on you')).toBeInTheDocument();
        expect(screen.getByText('1 waiting on you in People Ops')).toBeInTheDocument();
    });

    it('a read that failed clears the bell\'s item and the widget\'s line, is handed to nobody, and Try again reads for both', async () => {
        const { rerender } = render(<App home={false} />);
        await settle();
        expect(screen.getByTestId('bell-badge')).toHaveTextContent('1');
        h.needs = async () => { throw new Error('down'); };
        await act(async () => { await vi.advanceTimersByTimeAsync(PEOPLE_NEEDS_SHARED_MS + 1000); });
        rerender(<App home />);
        await settle();
        expect(screen.queryByTestId('bell-badge')).toBeNull();
        expect(screen.queryByText(/[0-9] waiting on you/)).toBeNull();
        expect(screen.getByText("Couldn't read People Ops. Try again.")).toBeInTheDocument();
        h.needs = async () => waiting(4);
        fireEvent.click(screen.getByText("Couldn't read People Ops. Try again."));
        await settle();
        expect(count('people_needs_you&view=home')).toBe(3);
        expect(screen.getByText('4 waiting on you')).toBeInTheDocument();
        expect(screen.getByText('4 waiting on you in People Ops')).toBeInTheDocument();
    });

    it('a sign-in read that failed is not handed to Home opening a moment later: it reads for itself, and the bell follows', async () => {
        h.needs = async () => { throw new Error('down'); };
        const { rerender } = render(<App home={false} />);
        await settle();
        h.needs = async () => waiting(2);
        rerender(<App home />);
        await settle();
        expect(count('people_needs_you&view=home')).toBe(2);
        expect(screen.getByText('2 waiting on you')).toBeInTheDocument();
        expect(screen.getByText('2 waiting on you in People Ops')).toBeInTheDocument();
    });

    it('a sign-in read still out is Home\'s answer however slow it is: nothing is asked twice while it is coming', async () => {
        let answer!: (v: unknown) => void;
        h.needs = () => new Promise((r) => { answer = r; });
        const { rerender } = render(<App home={false} />);
        await act(async () => { await vi.advanceTimersByTimeAsync(PEOPLE_NEEDS_SHARED_MS * 2); });
        rerender(<App home />);
        await settle();
        expect(count('people_needs_you&view=home')).toBe(1);
        await act(async () => { answer(waiting(3)); await vi.advanceTimersByTimeAsync(5); });
        expect(screen.getByText('3 waiting on you in People Ops')).toBeInTheDocument();
        expect(screen.getByText('3 waiting on you')).toBeInTheDocument();
    });

    it('a widget added while Home is open takes the opening\'s answer while it is new, and later reads for the rail too', async () => {
        const { rerender } = render(<App home widget={false} />);
        await settle();
        rerender(<App home />);
        await settle();
        expect(count('people_needs_you&view=home')).toBe(1);
        expect(screen.getByText('2 waiting on you')).toBeInTheDocument();
        rerender(<App home widget={false} />);
        h.needs = async () => waiting(5);
        await act(async () => { await vi.advanceTimersByTimeAsync(PEOPLE_NEEDS_SHARED_MS + 1000); });
        rerender(<App home />);
        await settle();
        expect(count('people_needs_you&view=home')).toBe(2);
        expect(screen.getByText('5 waiting on you')).toBeInTheDocument();
        expect(screen.getByText('5 waiting on you in People Ops')).toBeInTheDocument();
    });

    it('a Client\'s bell reads neither, whatever their role holds, and a signed-out viewer reads neither', async () => {
        h.user = { id: 9, role: 'Client', roleId: 1 };
        const first = render(<App home={false} />);
        await settle();
        expect(h.reads).toEqual([]);
        // The rail asks for a reader only: nobody else's Home sends it.
        goTo(first.rerender, 'dashboard', false);
        await settle();
        expect(h.reads).toEqual([]);
        first.unmount();
        h.user = null;
        render(<App home widget={false} />);
        await settle();
        expect(h.reads).toEqual([]);
    });

    it('a member who may not open People Ops: their Home asks nothing of it', async () => {
        h.perms = new Set(['gov:view']);
        render(<App home widget={false} />);
        await settle();
        expect(count('people_needs_you&view=home')).toBe(0);
        expect(rail()).toHaveTextContent('Nothing is waiting on you.');
    });

    it('another member signing in is never shown the last one\'s count', async () => {
        const { rerender } = render(<App home={false} />);
        await settle();
        expect(screen.getByTestId('bell-badge')).toHaveTextContent('1');
        h.user = { id: 6, role: 'Member', roleId: 4 };
        let answer!: (v: unknown) => void;
        h.needs = () => new Promise((r) => { answer = r; });
        rerender(<App home={false} />);
        await settle();
        expect(screen.queryByTestId('bell-badge')).toBeNull();
        expect(count('people_needs_you&view=home')).toBe(2);
        await act(async () => { answer(waiting(1)); await vi.advanceTimersByTimeAsync(5); });
        expect(screen.getByTestId('bell-badge')).toHaveTextContent('1');
    });

    it('another member on the same Home: one read for them, whoever asks first', async () => {
        const { rerender } = render(<App home widget={false} />);
        await settle();
        h.user = { id: 6, role: 'Member', roleId: 4 };
        h.needs = async () => waiting(4);
        rerender(<App home widget={false} />);
        await settle();
        expect(count('people_needs_you&view=home')).toBe(2);
        expect(rail()).toHaveTextContent('4 waiting on you in People Ops');
    });

    it('the inbox\'s own state rides the feed: not read, then a first read that failed, with its Try again', async () => {
        let feed!: ReturnType<typeof useActionRequired>;
        const Probe = () => { const f = useActionRequired(); React.useEffect(() => { feed = f; }, [f]); return null; };
        h.spine = { ...h.spine, loaded: false };
        const { rerender } = render(<ActionRequiredProvider><Probe /></ActionRequiredProvider>);
        await settle();
        expect([feed.loaded, feed.readFailed]).toEqual([false, false]);
        h.spine = { ...h.spine, failed: true };
        rerender(<ActionRequiredProvider><Probe /></ActionRequiredProvider>);
        expect([feed.loaded, feed.readFailed]).toEqual([false, true]);
        feed.readAgain();
        expect(h.spine.refresh).toHaveBeenCalledTimes(1);
        // A later read that failed over an inbox already read: the last list stands, and nothing is called unread.
        h.spine = { ...h.spine, loaded: true, failed: true };
        rerender(<ActionRequiredProvider><Probe /></ActionRequiredProvider>);
        expect([feed.loaded, feed.readFailed]).toEqual([true, false]);
    });

    it('outside the provider the hook says so, rather than reading for itself', () => {
        const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        expect(() => render(<NeedsYouRail />)).toThrow('useActionRequired must be used within an ActionRequiredProvider');
        quiet.mockRestore();
    });
});

// Owed work recusal now keeps a holder from is never a case page that answers "That case wasn't found.", and never counted as
// waiting on them when nothing of theirs moves it. Home's read judges each owed row (judgeOwedCases); the bell opens a row it
// judged recused, or one routed to nobody, on People Ops' Needs you (the row there says why, and offers the Override where it
// lifts it), where that page is theirs; otherwise never the case.
describe('owed work recusal keeps them from: the bell never opens a dead case, and Home never counts it', () => {
    const CASE_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const CASE_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const CASE_C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const CASE_D = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const NEEDS_YOU = '?view=people-ops&page=needs-you';
    const caseLink = (id: string) => `?view=people-ops&case=${id}`;
    const at = new Date(T0 - 86_400_000).toISOString();
    const spineRow = (id: number, source: string, sourceId: string, metadata: Record<string, unknown> = {}) => ({
        id, type: source, title: `Owed ${id}`, body: '', link: caseLink(sourceId), metadata, readAt: null, createdAt: at,
        kind: 'action', resolvedAt: null, resolvedBy: null, recipients: 1, category: 'work', source, sourceId, voice: null,
    });
    const owedRow = (id: number, source: string, sourceId: string, recused?: { override: string | null }) => ({
        id, type: source, source, sourceId, title: `Owed ${id}`, link: caseLink(sourceId), createdAt: at, ...(recused ? { recused } : {}),
    });
    // 71: a referral recused since (no Override); 72: a transfer stage routed to nobody (marked); 73: a referral they act on now;
    // 74: a referral recused since that their Override would lift.
    const seed = () => {
        h.spine = {
            ...h.spine, openActionCount: 4,
            notifications: [
                spineRow(71, 'hr_case_referral', CASE_A), spineRow(72, 'hr_transfer_stage', CASE_B, { owedTier: 'nobody' }),
                spineRow(73, 'hr_case_referral', CASE_C), spineRow(74, 'hr_case_referral', CASE_D),
            ],
        };
        h.needs = async () => ({ peopleNeedsYou: { ...waiting(0).peopleNeedsYou, owed: band([
            owedRow(71, 'hr_case_referral', CASE_A, { override: null }), owedRow(72, 'hr_transfer_stage', CASE_B, { override: null }),
            owedRow(73, 'hr_case_referral', CASE_C), owedRow(74, 'hr_case_referral', CASE_D, { override: `h1_${'d'.repeat(48)}` }),
        ]) } });
    };
    function Opener() {
        const feed = useActionRequired();
        return <>{feed.needsYou.map((i) => <button key={i.key} type="button" onClick={i.open}>{`open ${i.key}`}</button>)}</>;
    }
    const openEach = () => {
        for (const id of [71, 72, 73, 74]) fireEvent.click(screen.getByRole('button', { name: `open n-${id}` }));
        return h.opened;
    };

    it('a People Ops reader: a row judged recused, or routed to nobody, opens Needs you; one they act on opens its case', async () => {
        seed();
        render(<ActionRequiredProvider><Opener /><PeopleOpsWidget size="S" now={T0} /></ActionRequiredProvider>);
        await settle();
        expect(openEach()).toEqual([NEEDS_YOU, NEEDS_YOU, caseLink(CASE_C), NEEDS_YOU]);
        // Home counts what waits on them: the row they act on and the one their Override lifts, never the two they cannot move.
        expect(screen.getByText('2 waiting on you')).toBeInTheDocument();
    });

    it('a member who cannot open People Ops: a row routed to nobody opens nothing rather than a case that is not found', async () => {
        seed();
        h.perms = new Set(['gov:view']);
        render(<ActionRequiredProvider><Opener /></ActionRequiredProvider>);
        await settle();
        expect(count('people_needs_you&view=home')).toBe(0);
        // Nothing judged for them (no read): a referral keeps its link; the row routed to nobody never opens its case.
        expect(openEach()).toEqual([caseLink(CASE_A), null, caseLink(CASE_C), caseLink(CASE_D)]);
    });
});

// Two reads stand behind "nothing waits on you". The inbox has answered, empty, in every case but one; People Ops has not.
describe('an empty inbox is not "nothing waits" until People Ops has answered', () => {
    const NOTHING = 'Nothing is waiting on you.';
    const COULD_NOT = "Couldn't read what needs you.";
    const open = async () => {
        const { rerender } = render(<App home widget={false} />);
        await settle();
        return rerender;
    };
    const tryAgain = () => fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    it('out: the rail waits with no figure, however long, and says nothing waits only once the answer says so', async () => {
        let answer!: (v: unknown) => void;
        h.needs = () => new Promise((r) => { answer = r; });
        await open();
        await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
        expect(screen.getAllByTestId('needs-you-waiting')).toHaveLength(3);
        expect(screen.queryByTestId('needs-you-count')).toBeNull();
        expect(rail()).not.toHaveTextContent(NOTHING);
        await act(async () => { answer(waiting(0)); await vi.advanceTimersByTimeAsync(5); });
        expect(rail()).toHaveTextContent(NOTHING);
        expect(screen.getByTestId('needs-you-count')).toHaveTextContent('0');
    });

    it('failed: the rail says so, and Try again asks People Ops alone, waiting meanwhile', async () => {
        h.needs = async () => { throw new Error('503'); };
        await open();
        expect(rail()).toHaveTextContent(COULD_NOT);
        expect(rail()).not.toHaveTextContent(NOTHING);
        expect(screen.queryByTestId('needs-you-count')).toBeNull();
        let answer!: (v: unknown) => void;
        h.needs = () => new Promise((r) => { answer = r; });
        tryAgain();
        await settle();
        expect(count('people_needs_you&view=home')).toBe(2);
        expect(h.spine.refresh).not.toHaveBeenCalled();
        expect(screen.getAllByTestId('needs-you-waiting')).toHaveLength(3);
        expect(screen.queryByText(COULD_NOT)).toBeNull();
        await act(async () => { answer(waiting(2)); await vi.advanceTimersByTimeAsync(5); });
        expect(rail()).toHaveTextContent('2 waiting on you in People Ops');
    });

    it('an answer that is not one is a failure too, and failing again says it again', async () => {
        h.needs = async () => ({ peopleNeedsYou: null });
        await open();
        expect(rail()).toHaveTextContent(COULD_NOT);
        tryAgain();
        await settle();
        expect(count('people_needs_you&view=home')).toBe(2);
        expect(rail()).toHaveTextContent(COULD_NOT);
        expect(rail()).not.toHaveTextContent(NOTHING);
    });

    it('both reads failed: Try again asks both, and the inbox answering empty leaves the rail to People Ops', async () => {
        const refresh = vi.fn(async () => undefined);
        h.spine = { ...h.spine, loaded: false, failed: true, refresh };
        h.needs = async () => { throw new Error('503'); };
        const rerender = await open();
        expect(rail()).toHaveTextContent(COULD_NOT);
        tryAgain();
        await settle();
        expect(refresh).toHaveBeenCalledTimes(1);
        expect(count('people_needs_you&view=home')).toBe(2);
        h.spine = { ...h.spine, loaded: true, failed: false };
        rerender(<App home widget={false} />);
        expect(rail()).toHaveTextContent(COULD_NOT);
        expect(rail()).not.toHaveTextContent(NOTHING);
    });

    it.each([['a member who may not open People Ops', 0], ['a reader whose People Ops has answered', 1]])('the inbox alone failed, %s: Try again asks the inbox alone', async (_name, asked) => {
        const refresh = vi.fn(async () => undefined);
        h.spine = { ...h.spine, loaded: false, failed: true, refresh };
        if (asked === 0) h.perms = new Set(['gov:view']);
        await open();
        tryAgain();
        await settle();
        expect(refresh).toHaveBeenCalledTimes(1);
        expect(count('people_needs_you&view=home')).toBe(asked);
    });

    it.each([
        ['out', () => new Promise(() => undefined)],
        ['failed', async () => { throw new Error('503'); }],
    ] as Array<[string, () => Promise<unknown>]>)('a row the inbox brought is drawn and counted while People Ops is %s', async (_name, needs) => {
        h.needs = needs;
        h.spine = {
            ...h.spine, openActionCount: 1,
            notifications: [{ id: 1, type: 'x', title: 'A report waits', body: '', link: 'operations', metadata: {}, readAt: null, createdAt: new Date(T0).toISOString(), kind: 'action', resolvedAt: null, resolvedBy: null, recipients: 1, category: 'work', source: 's', sourceId: null, voice: null }],
        };
        await open();
        expect(rail()).toHaveTextContent('A report waits');
        expect(screen.getByTestId('needs-you-count')).toHaveTextContent('1');
        expect(screen.queryByTestId('needs-you-waiting')).toBeNull();
        expect(screen.queryByText(COULD_NOT)).toBeNull();
    });

    it('Home opened again: the answer held stands while the new read is out, and a new read that fails says so', async () => {
        h.needs = async () => waiting(0);
        const rerender = await open();
        expect(rail()).toHaveTextContent(NOTHING);
        goTo(rerender, 'hr', false);
        let fail!: (e: Error) => void;
        h.needs = () => new Promise((_, reject) => { fail = reject; });
        goTo(rerender, 'dashboard', false);
        await settle();
        expect(count('people_needs_you&view=home')).toBe(2);
        expect(rail()).toHaveTextContent(NOTHING);
        expect(screen.queryByTestId('needs-you-waiting')).toBeNull();
        await act(async () => { fail(new Error('503')); await vi.advanceTimersByTimeAsync(5); });
        expect(rail()).toHaveTextContent(COULD_NOT);
        expect(rail()).not.toHaveTextContent(NOTHING);
    });

    it('a sign-in read that failed is not the next opening\'s failure: Home waits for its own', async () => {
        h.view = 'fleet';
        h.needs = async () => { throw new Error('503'); };
        const { rerender } = render(<App home={false} widget={false} />);
        await settle();
        let answer!: (v: unknown) => void;
        h.needs = () => new Promise((r) => { answer = r; });
        goTo(rerender, 'dashboard', false);
        await settle();
        expect(screen.getAllByTestId('needs-you-waiting')).toHaveLength(3);
        expect(screen.queryByText(COULD_NOT)).toBeNull();
        await act(async () => { answer(waiting(0)); await vi.advanceTimersByTimeAsync(5); });
        expect(rail()).toHaveTextContent(NOTHING);
    });

    it.each([
        ['"nothing"', NOTHING, async () => waiting(0)],
        ['failure', COULD_NOT, async () => { throw new Error('503'); }],
    ] as Array<[string, string, () => Promise<unknown>]>)('another member on the same Home: the last one\'s %s is not theirs', async (_name, said, needs) => {
        h.needs = needs;
        const rerender = await open();
        expect(rail()).toHaveTextContent(said);
        h.needs = () => new Promise(() => undefined);
        h.user = { id: 6, role: 'Member', roleId: 4 };
        rerender(<App home widget={false} />);
        await settle();
        expect(screen.getAllByTestId('needs-you-waiting')).toHaveLength(3);
        expect(rail()).not.toHaveTextContent(said);
    });
});

// The rail and the strip say what Home knew when it was opened, so every opening asks, with the People Ops widget on the page or
// off it: the member's own act on another page is what changed, and nothing tells the feed of it.
describe('every opening of Home asks People Ops', () => {
    const openHome = async (widget: boolean) => {
        const { rerender } = render(<App home widget={widget} />);
        await settle();
        expect(count('people_needs_you&view=home')).toBe(1);
        return rerender;
    };

    it('the work is done in People Ops and Home opened again, the widget off it: the row is gone', async () => {
        const rerender = await openHome(false);
        expect(rail()).toHaveTextContent('2 waiting on you in People Ops');
        goTo(rerender, 'hr', false);
        h.needs = async () => waiting(0);
        await act(async () => { await vi.advanceTimersByTimeAsync(5 * 60_000); });
        goTo(rerender, 'dashboard', false);
        await settle();
        expect(count('people_needs_you&view=home')).toBe(2);
        expect(rail()).toHaveTextContent('Nothing is waiting on you.');
        expect(screen.queryByTestId('bell-badge')).toBeNull();
    });

    it('owed work arrived meanwhile, in the same focused tab, the widget off it: Home does not say nothing waits', async () => {
        h.needs = async () => waiting(0);
        const rerender = await openHome(false);
        expect(rail()).toHaveTextContent('Nothing is waiting on you.');
        goTo(rerender, 'fleet', false);
        h.needs = async () => waiting(2);
        await act(async () => { await vi.advanceTimersByTimeAsync(60 * 60_000); });
        goTo(rerender, 'dashboard', false);
        await settle();
        expect(rail()).toHaveTextContent('2 waiting on you in People Ops');
        expect(screen.queryByText('Nothing is waiting on you.')).toBeNull();
        expect(screen.getByTestId('bell-badge')).toHaveTextContent('1');
    });

    it('a sign-in read that failed, Home opened a minute later, the widget off it: it asks, and the count is there', async () => {
        h.view = 'fleet';
        h.needs = async () => { throw new Error('503'); };
        const { rerender } = render(<App home={false} widget={false} />);
        await settle();
        h.needs = async () => waiting(2);
        await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
        goTo(rerender, 'dashboard', false);
        await settle();
        expect(count('people_needs_you&view=home')).toBe(2);
        expect(rail()).toHaveTextContent('2 waiting on you in People Ops');
    });

    it.each([['the widget on it', true], ['the widget off it', false]])('back within seconds of opening it, %s: nobody is handed the answer from before the act', async (_name, widget) => {
        const rerender = await openHome(widget);
        goTo(rerender, 'hr', widget);
        h.needs = async () => waiting(0);
        await act(async () => { await vi.advanceTimersByTimeAsync(7_000); });
        goTo(rerender, 'dashboard', widget);
        await settle();
        expect(count('people_needs_you&view=home')).toBe(2);
        expect(rail()).toHaveTextContent('Nothing is waiting on you.');
        expect(screen.queryByText(/[0-9] waiting on you/)).toBeNull();
    });

    it('Home comes off with no change of page (a hold): its answer is spent all the same', async () => {
        const rerender = await openHome(true);
        rerender(<App home={false} />);
        h.needs = async () => waiting(1);
        await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
        rerender(<App home />);
        await settle();
        expect(count('people_needs_you&view=home')).toBe(2);
        expect(screen.getByText('1 waiting on you')).toBeInTheDocument();
        expect(rail()).toHaveTextContent('1 waiting on you in People Ops');
    });

    it('left while the read was still out: the next opening asks, and the first answer landing late changes nothing', async () => {
        const answers: Array<(v: unknown) => void> = [];
        h.needs = () => new Promise((r) => { answers.push(r); });
        const rerender = await openHome(true);
        goTo(rerender, 'hr');
        await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
        goTo(rerender, 'dashboard');
        await settle();
        expect(answers).toHaveLength(2);
        await act(async () => { answers[1](waiting(1)); await vi.advanceTimersByTimeAsync(5); });
        await act(async () => { answers[0](waiting(9)); await vi.advanceTimersByTimeAsync(5); });
        expect(screen.getByText('1 waiting on you')).toBeInTheDocument();
        expect(rail()).toHaveTextContent('1 waiting on you in People Ops');
        expect(screen.queryByText(/^9 waiting/)).toBeNull();
    });

    it('signed in on another page, then Home within seconds: the sign-in read is not the answer Home opens with', async () => {
        h.view = 'hr';
        const { rerender } = render(<App home={false} />);
        await settle();
        h.needs = async () => waiting(0);
        await act(async () => { await vi.advanceTimersByTimeAsync(4_000); });
        goTo(rerender, 'dashboard');
        await settle();
        expect(count('people_needs_you&view=home')).toBe(2);
        expect(rail()).toHaveTextContent('Nothing is waiting on you.');
        expect(screen.queryByText(/[0-9] waiting on you/)).toBeNull();
    });

    it('a read that never came back is not waited on for ever: coming back to the tab asks again', async () => {
        h.needs = () => new Promise(() => undefined);
        await openHome(false);
        h.needs = async () => waiting(3);
        await act(async () => { await vi.advanceTimersByTimeAsync(3 * 60_000); });
        await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await vi.advanceTimersByTimeAsync(5); });
        expect(count('people_needs_you&view=home')).toBe(2);
        expect(rail()).toHaveTextContent('3 waiting on you in People Ops');
    });

    it('a refocus on another page, then Home within seconds: that read is not the answer either', async () => {
        const rerender = await openHome(false);
        goTo(rerender, 'hr', false);
        await act(async () => { await vi.advanceTimersByTimeAsync(3 * 60_000); });
        await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await vi.advanceTimersByTimeAsync(5); });
        expect(count('people_needs_you&view=home')).toBe(2);
        h.needs = async () => waiting(0);
        await act(async () => { await vi.advanceTimersByTimeAsync(4_000); });
        goTo(rerender, 'dashboard', false);
        await settle();
        expect(count('people_needs_you&view=home')).toBe(3);
        expect(rail()).toHaveTextContent('Nothing is waiting on you.');
    });
});

// A vote's close is read against a minute ticker, so "Cast your vote" goes at the close without a read.
describe('Cast your vote', () => {
    it('an election closing a minute after the mount: the item is there, and gone once the clock passes the close', async () => {
        h.perms = new Set(['gov:view', 'gov:participate']);
        h.elections = [{ id: 'el-1', title: 'Fleet Admiral', status: 'Voting', hasVoted: false, votingStart: new Date(T0 - 3_600_000).toISOString(), votingEnd: new Date(T0 + 60_000).toISOString() }];
        let feed!: ReturnType<typeof useActionRequired>;
        const Probe = () => { const f = useActionRequired(); React.useEffect(() => { feed = f; }, [f]); return null; };
        render(<ActionRequiredProvider><Probe /></ActionRequiredProvider>);
        await settle();
        const titles = () => feed.needsYou.map((i) => (i as { title?: string }).title);
        expect(titles()).toContain('Cast your vote');
        const reads = h.reads.length;
        await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
        expect(titles()).not.toContain('Cast your vote');
        expect(h.reads.filter((r) => r.startsWith('gov')).length).toBe(h.reads.slice(0, reads).filter((r) => r.startsWith('gov')).length);
    });
});

describe('The bell follows the government bundle for a member who may vote', () => {
    it('holds one watch while mounted for a gov:participate holder with Government on, and none for a member who may not vote', async () => {
        const w = countingWatch();
        h.perms = new Set(['gov:view', 'gov:participate']);
        const voter = render(<SubsetWatchContext value={w.watch}><App home={false} /></SubsetWatchContext>);
        await settle();
        expect(w.held('government')).toBe(1);
        voter.unmount();
        expect(w.held('government')).toBe(0);
        h.perms = new Set(['gov:view']);
        const viewer = render(<SubsetWatchContext value={w.watch}><App home={false} /></SubsetWatchContext>);
        await settle();
        expect(w.held('government')).toBe(0);
        viewer.unmount();
    });
});
