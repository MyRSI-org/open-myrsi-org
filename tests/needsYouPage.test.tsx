import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, cleanup, waitFor, act } from '@testing-library/react';

// WHY THIS TEST EXISTS
// --------------------
// Needs you at scale: the page grows with kinds, not items, on the ONE feed the bell and Home read and nothing else. Owed work
// above the notices, each grouped by kind, each group its three most urgent and See all N, which opens it paged on the kit
// Pager. A group's number only where the rows held are the whole. Filters over owed work (Kind, Age); rows chosen then Mark
// read; Clear read on the notices alone; owed work never removed; a quiet All caught up. The states are the bell's; a Client
// may open it; the bell's doors open it.

const { spine, nav, client, fmt } = vi.hoisted(() => ({
    spine: {
        markAllRead: vi.fn(async () => undefined),
        markRead: vi.fn(async (_ids: number[]) => undefined),
        clearRead: vi.fn(async (): Promise<number | null> => 3),
        clearableCount: 0,
        notifications: [] as unknown[],
    },
    nav: { setActiveView: vi.fn(), openMe: vi.fn() },
    client: { is: false },
    fmt: Object.assign((iso?: string | null) => String(iso ?? ''), { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));

vi.mock('../contexts/PersistentNotificationsContext', () => ({ usePersistentNotifications: () => spine }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => nav }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: { id: 1 }, hasPermission: () => false }), useFormatDate: () => fmt }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: {} } }) }));
vi.mock('../contexts/useDataField', () => ({ useDataField: () => ({ features: {} }) }));
vi.mock('../hooks/useIsClient', () => ({ useIsClient: () => client.is }));
vi.mock('../lib/clientTier', () => ({ isClientTier: () => client.is }));

import NeedsYouPage from '../components/views/needsYou/NeedsYouPage';
import HeaderNotificationsBell from '../components/layout/HeaderNotificationsBell';
import { INBOX_PAGE_ROWS, kindOf, needsYouGroups } from '../components/views/needsYou/needsYouGroups';
import { ActionRequiredContext, type OwedItem, type UseActionRequiredResult } from '../hooks/useActionRequired';
import { NOTIFICATION_POINTER_LINE, type NotificationCategory } from '../lib/notificationSpine';
import { canOpenView } from '../lib/viewGates';
import { parseAddress } from '../lib/addressable';
import type { ViewGateContext } from '../lib/navManifest';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

let nextId = 1;
const item = (over: Partial<OwedItem> & { key: string }): OwedItem => ({
    kind: 'action', title: over.key, at: ago(HOUR), unread: false, origin: 'spine', notificationIds: [nextId++], open: vi.fn(), ...over,
});

/** Every kind of owed work the small page holds: a computed critical row, an urgent request, routine work by module. */
const owedRows = (): OwedItem[] => [
    item({ key: 'deposit', title: 'Deposit pending review', category: 'work', source: 'finance', others: 3, at: ago(2 * DAY) }),
    item({ key: 'report', title: 'A member report to answer', category: 'work', source: 'support_thread', others: 0, at: ago(DAY), unread: true }),
    item({ key: 'crew', title: 'You were asked to crew a request', category: 'ops_duty', source: 'request', others: 5, at: ago(3 * HOUR) }),
    item({ key: 'people', title: '3 waiting on you in People Ops', category: 'work', source: 'hr', origin: 'computed', critical: true, at: ago(10 * HOUR), notificationIds: [] }),
    item({ key: 'count', title: 'A count is ready to certify', category: 'org_business', source: 'warehouse', others: 2, at: ago(5 * DAY) }),
    item({ key: 'withdrawal', title: 'Withdrawal request', category: 'work', source: 'finance', others: 2, at: ago(4 * DAY) }),
    item({ key: 'vote', title: 'Cast your vote', category: 'org_business', source: 'government', origin: 'computed', at: '', notificationIds: [] }),
];
const happenedRows = (): OwedItem[] => [
    item({ key: 'sop', kind: 'fyi', title: 'Medical SOP v3 is in the wiki', source: 'wiki_page', category: 'org_business', at: ago(HOUR), remove: vi.fn() }),
    item({ key: 'hangar', kind: 'fyi', title: 'Hangar maintenance Saturday', source: 'operation', category: 'ops_duty', at: ago(30 * HOUR), unread: true, remove: vi.fn() }),
    item({ key: 'sponsor', kind: 'resolved', title: 'Assign a sponsor', resolvedBy: { name: 'Moss' }, at: ago(2 * HOUR), remove: vi.fn() }),
];

const feedOf = (over: Partial<UseActionRequiredResult> = {}): UseActionRequiredResult => {
    const needsYou = over.needsYou ?? owedRows();
    return {
        needsYou,
        happened: happenedRows(),
        openActionCount: needsYou.length,
        unreadCount: 2,
        criticalCount: 1,
        loaded: true,
        readFailed: false,
        peopleNeedsState: 'read',
        readAgain: vi.fn(),
        ...over,
    };
};

const renderPage = (feed: UseActionRequiredResult) => render(
    <ActionRequiredContext value={feed}><NeedsYouPage /></ActionRequiredContext>,
);
const section = (name: 'owed' | 'notices') => document.querySelector(`section[data-section="${name}"]`) as HTMLElement | null;
const groupKeys = (name?: 'owed' | 'notices') =>
    [...(name ? section(name) ?? document.createElement('div') : document).querySelectorAll('section[data-group]')].map((s) => s.getAttribute('data-group'));
const group = (key: string) => document.querySelector(`section[data-group="${key}"]`) as HTMLElement;
const titlesIn = (key: string) => within(group(key)).getAllByRole('listitem').map((li) => li.getAttribute('data-row'));
const rowOf = (title: string) => screen.getByText(title).closest('[role="listitem"]') as HTMLElement;

beforeEach(() => {
    client.is = false;
    nav.setActiveView.mockReset();
    nav.openMe.mockReset();
    spine.markAllRead.mockClear();
    spine.markRead.mockReset();
    spine.markRead.mockImplementation(async () => undefined);
    spine.clearRead.mockReset();
    spine.clearRead.mockImplementation(async () => 3);
    spine.clearableCount = 0;
    spine.notifications = [];
    try { window.localStorage.clear(); } catch { /* no storage */ }
});
afterEach(cleanup);

describe('owed work above the notices, grouped by kind', () => {
    it('owed kinds lead with the most pressing (critical, urgent, then the oldest wait); each group most urgent first', () => {
        renderPage(feedOf());
        const owed = section('owed') as HTMLElement;
        const notices = section('notices') as HTMLElement;
        // Owed work is drawn above the notices.
        expect(owed.compareDocumentPosition(notices) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(groupKeys('owed')).toEqual(['owed:people', 'owed:requests', 'owed:logistics', 'owed:finances', 'owed:reports', 'owed:government']);
        expect(within(group('owed:finances')).getByRole('heading', { level: 3 })).toHaveTextContent('Finances');
        // Oldest first inside a kind with nothing urgent in it.
        expect(titlesIn('owed:finances')).toEqual(['withdrawal', 'deposit']);
        // Notices: the kinds holding something unread first; Done recently last, the latest only, naming who acted.
        expect(groupKeys('notices')).toEqual(['notice:operations', 'notice:wiki', 'done']);
        expect(within(group('done')).getByText('Moss cleared it')).toBeInTheDocument();
        expect(within(group('done')).getByText('Latest only')).toBeInTheDocument();
    });

    it('a kind is the module the subject lives in; a source no kind names falls back to its category, never a guess', () => {
        expect(kindOf({ source: 'hr_case', category: 'work' })).toEqual({ key: 'people', label: 'People Ops' });
        expect(kindOf({ source: 'academy_enrolment', category: 'work' })).toEqual({ key: 'academy', label: 'Academy' });
        expect(kindOf({ source: 'requestish', category: 'trade' })).toEqual({ key: 'category-trade', label: 'Trade' });
        expect(kindOf({ source: undefined, category: undefined })).toEqual({ key: 'other', label: 'Other' });
        // Inside a group: critical, then urgent, then the rest, each part oldest first.
        const g = needsYouGroups([
            item({ key: 'old-plain', source: 'request', category: 'work', at: ago(9 * DAY) }),
            item({ key: 'new-urgent', source: 'request', category: 'ops_duty', at: ago(HOUR) }),
            item({ key: 'old-urgent', source: 'request', category: 'emergency', at: ago(2 * DAY) }),
            item({ key: 'critical', source: 'request', category: 'work', critical: true, at: ago(HOUR) }),
        ], [], { filter: 'all', search: '' });
        expect(g.owed[0].items.map((i) => i.key)).toEqual(['critical', 'old-urgent', 'new-urgent', 'old-plain']);
    });

    it('owed rows carry their CTA (hot when critical) and opening one is the feed\'s own open', () => {
        const feed = feedOf();
        renderPage(feed);
        expect(within(rowOf('3 waiting on you in People Ops')).getByText('REVIEW')).toHaveAttribute('data-cta', 'hot');
        expect(within(rowOf('You were asked to crew a request')).getByText('OPEN')).toHaveAttribute('data-cta', 'plain');
        fireEvent.click(within(rowOf('Withdrawal request')).getByRole('button', { name: /Withdrawal request/ }));
        expect(feed.needsYou.find((i) => i.key === 'withdrawal')?.open).toHaveBeenCalledTimes(1);
    });

    it('the header says the count, what is unread and the oldest wait; the pointer line is under the list', () => {
        renderPage(feedOf());
        expect(screen.getByRole('heading', { level: 1, name: 'Needs you' })).toBeInTheDocument();
        expect(screen.getByTestId('needs-page-count')).toHaveTextContent('7');
        expect(screen.getByText('7 waiting · 2 unread · Oldest waiting 5 days')).toBeInTheDocument();
        expect(screen.getByText(NOTIFICATION_POINTER_LINE)).toBeInTheDocument();
    });
});

/**
 * 1,200 items in the existing reads' shape: the server counts the owed rows and the unread, the subset carries every open
 * action (up to 100) and the newest 50 rows of any kind, so the notices held are a page, never the whole.
 */
const OWED_KINDS: readonly [source: string, category: NotificationCategory, n: number][] = [
    ['request', 'ops_duty', 30], ['duty', 'work', 7], ['wiki_page', 'work', 6], ['qm_unit_ask', 'work', 8], ['operation', 'work', 5],
    ['academy', 'work', 2], ['access_ask', 'work', 2], ['government', 'org_business', 2], ['finance', 'work', 1],
];
const NOTICE_KINDS: readonly [source: string, n: number][] = [['request', 20], ['operation', 12], ['event', 8], ['government', 6]];

function scaleFeed(opts: { owedServer: number; owedHeld?: number }): { feed: UseActionRequiredResult; held: number } {
    const needsYou: OwedItem[] = [];
    for (const [source, category, n] of OWED_KINDS) {
        for (let i = 0; i < n; i++) {
            needsYou.push(item({ key: `${source}-${i}`, title: `${source} owed ${i}`, source, category, others: i % 3, at: ago((i + 1) * 5 * HOUR), unread: i % 4 === 0 }));
        }
    }
    needsYou.push(item({ key: 'people', title: '4 waiting on you in People Ops', source: 'hr', category: 'work', origin: 'computed', critical: true, at: ago(2 * DAY), notificationIds: [] }));
    const owedHeld = opts.owedHeld ?? needsYou.length;
    while (needsYou.length < owedHeld) {
        const i = needsYou.length;
        needsYou.push(item({ key: `more-${i}`, title: `more owed ${i}`, source: 'request', category: 'work', others: 2, at: ago(30 * DAY + i * HOUR) }));
    }
    const happened: OwedItem[] = [];
    NOTICE_KINDS.forEach(([source, n], k) => {
        for (let i = 0; i < n; i++) happened.push(item({ key: `n-${source}-${i}`, kind: 'fyi', title: `${source} notice ${i}`, source, category: 'org_business', at: ago(i * HOUR + (k + 1) * 60_000), unread: i < 3, remove: vi.fn() }));
    });
    const held = needsYou.length + happened.length;
    return { feed: feedOf({ needsYou, happened, openActionCount: opts.owedServer, unreadCount: 289 }), held };
}

describe('at scale: 1,200 items, counts only where the rows held are the whole', () => {
    it('64 owed held whole and 1,136 notices of which a page is held: owed kinds counted, notice kinds not', () => {
        const { feed, held } = scaleFeed({ owedServer: 64 });
        expect(feed.needsYou).toHaveLength(64);
        spine.notifications = Array.from({ length: held });
        renderPage(feed);
        const counts = Object.fromEntries(groupKeys('owed').map((k) => [k, within(group(k as string)).getByTestId('needs-group-count').textContent]));
        expect(counts).toEqual({
            'owed:people': '1', 'owed:requests': '30', 'owed:logistics': '8', 'owed:duty': '7', 'owed:wiki': '6', 'owed:operations': '5',
            'owed:academy': '2', 'owed:access': '2', 'owed:government': '2', 'owed:finances': '1',
        });
        expect(Object.values(counts).reduce<number>((n, c) => n + Number(c), 0)).toBe(64);
        // Three rows a group, See all N on a group past three.
        expect(within(group('owed:requests')).getAllByRole('listitem')).toHaveLength(3);
        expect(within(group('owed:requests')).getByTestId('needs-group-all')).toHaveTextContent('See all 30');
        // The notices held are a page: no number on any notice kind, and its way on says no number either.
        expect(groupKeys('notices')).toEqual(['notice:requests', 'notice:operations', 'notice:events', 'notice:government']);
        expect(within(section('notices') as HTMLElement).queryAllByTestId('needs-group-count')).toHaveLength(0);
        expect(within(group('notice:requests')).getByTestId('needs-group-all')).toHaveTextContent('See the rest');
        expect(within(section('notices') as HTMLElement).queryByText(/unread$/)).toBeNull();
        // The week is a quiet strip, its days said in words for a screen reader.
        expect(screen.getByRole('img', { name: /^Owed work raised this week, by day: / })).toBeInTheDocument();
    });

    it('a small inbox the page did not fill is whole: its notice kinds are counted', () => {
        spine.notifications = Array.from({ length: 10 });
        renderPage(feedOf());
        expect(within(group('notice:operations')).getByTestId('needs-group-count')).toHaveTextContent('1');
        expect(within(group('notice:operations')).getByText('1 unread')).toBeInTheDocument();
        // Done recently is the latest only: never a number.
        expect(within(group('done')).queryByTestId('needs-group-count')).toBeNull();
    });

    it('1,200 owed with 100 held: no kind is counted, the page says it shows the oldest, and no week is drawn', () => {
        const { feed, held } = scaleFeed({ owedServer: 1_200, owedHeld: 100 });
        spine.notifications = Array.from({ length: held });
        renderPage(feed);
        expect(screen.getByTestId('needs-page-cut')).toHaveTextContent('Showing the oldest 100 of 1,200.');
        expect(screen.queryAllByTestId('needs-group-count')).toHaveLength(0);
        expect(within(group('owed:requests')).getByTestId('needs-group-all')).toHaveTextContent('See the rest');
        expect(screen.queryByTestId('needs-page-week')).toBeNull();
        expect(screen.getByTestId('needs-page-count')).toHaveTextContent('1200');
        // See the rest walks the 66 held on the kit Pager, which makes no total and no page count, and its last page cannot tell
        // whether more follow.
        fireEvent.click(within(group('owed:requests')).getByTestId('needs-group-all'));
        const pager = () => screen.getByRole('navigation', { name: 'Service requests pages' });
        expect(pager()).toHaveTextContent('Page 1');
        expect(pager()).not.toHaveTextContent(/ of \d/);
        expect(pager()).not.toHaveTextContent(/\d items?\b/);
        expect(pager()).not.toHaveTextContent('Could not tell');
        fireEvent.click(within(pager()).getByRole('button', { name: 'Next' }));
        fireEvent.click(within(pager()).getByRole('button', { name: 'Next' }));
        expect(titlesIn('owed:requests')).toHaveLength(16);
        expect(pager()).toHaveTextContent('Page 3');
        expect(pager()).not.toHaveTextContent(/ of \d/);
        expect(pager()).not.toHaveTextContent(/\d items?\b/);
        expect(pager()).toHaveTextContent('Could not tell if there are more');
    });
});

describe('See all: one group, paged on the kit Pager, nothing skipped or repeated', () => {
    it('walks every row of the group once, then Show fewer returns to its three', () => {
        const { feed, held } = scaleFeed({ owedServer: 64 });
        spine.notifications = Array.from({ length: held });
        renderPage(feed);
        const expected = feed.needsYou.filter((i) => i.source === 'request').map((i) => i.key).sort();
        fireEvent.click(within(group('owed:requests')).getByTestId('needs-group-all'));
        const pager = screen.getByRole('navigation', { name: 'Service requests pages' });
        expect(pager).toHaveTextContent('Page 1 of 2');
        expect(pager).toHaveTextContent('30 items');
        const seen: string[] = [...titlesIn('owed:requests') as string[]];
        expect(seen).toHaveLength(25);
        fireEvent.click(within(pager).getByRole('button', { name: 'Next' }));
        const second = titlesIn('owed:requests') as string[];
        expect(second).toHaveLength(5);
        seen.push(...second);
        expect(new Set(seen).size).toBe(seen.length);
        expect([...seen].sort()).toEqual(expected);
        // Every other group still draws its three.
        expect(within(group('owed:logistics')).getAllByRole('listitem')).toHaveLength(3);
        fireEvent.click(within(group('owed:requests')).getByRole('button', { name: 'Show fewer' }));
        expect(within(group('owed:requests')).getAllByRole('listitem')).toHaveLength(3);
        expect(screen.queryByRole('navigation', { name: 'Service requests pages' })).toBeNull();
        // See all again opens on the first page, never the page it was left on.
        fireEvent.click(within(group('owed:requests')).getByTestId('needs-group-all'));
        expect(screen.getByRole('navigation', { name: 'Service requests pages' })).toHaveTextContent('Page 1 of 2');
        expect(titlesIn('owed:requests')).toEqual(seen.slice(0, 25));
    });

    it('a search typed while a later page is open starts the kind again at its first match', () => {
        const { feed, held } = scaleFeed({ owedServer: 1_200, owedHeld: 100 });
        spine.notifications = Array.from({ length: held });
        renderPage(feed);
        fireEvent.click(within(group('owed:requests')).getByTestId('needs-group-all'));
        const pager = () => screen.getByRole('navigation', { name: 'Service requests pages' });
        fireEvent.click(within(pager()).getByRole('button', { name: 'Next' }));
        fireEvent.click(within(pager()).getByRole('button', { name: 'Next' }));
        expect(pager()).toHaveTextContent('Page 3');
        fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'more owed' } });
        // 36 rows match: the first 25 of them are drawn, page 1.
        const matches = needsYouGroups(feed.needsYou, feed.happened, { filter: 'all', search: 'more owed', kind: null, age: 'any', now: Date.now() })
            .owed.find((g) => g.key === 'owed:requests')?.items.map((i) => i.key) ?? [];
        expect(matches).toHaveLength(36);
        expect(pager()).toHaveTextContent('Page 1');
        expect(titlesIn('owed:requests')).toEqual(matches.slice(0, 25));
    });
});

describe('filters over owed work: kind and age', () => {
    it('a kind narrows owed work to that kind and leaves the notices out; an age keeps only work waiting at least that long', () => {
        const now = Date.now();
        const byKind = needsYouGroups(owedRows(), happenedRows(), { filter: 'all', search: '', kind: 'finances', now });
        expect(byKind.owed.map((g) => g.key)).toEqual(['owed:finances']);
        expect(byKind.notices).toEqual([]);
        // The Kind filter's choices are the kinds held, each with its held count.
        expect(byKind.owedKinds.find((k) => k.key === 'finances')?.held).toBe(2);
        const byAge = needsYouGroups(owedRows(), happenedRows(), { filter: 'all', search: '', age: 'three', now });
        expect(byAge.owed.flatMap((g) => g.items.map((i) => i.key)).sort()).toEqual(['count', 'withdrawal']);
        expect(byAge.notices).toEqual([]);
        // A stamp that does not parse is never "older than".
        expect(byAge.owed.flatMap((g) => g.items.map((i) => i.key))).not.toContain('vote');
    });

    it('the bar draws Kind and Age facets over owed work, and the tabs and search as before', () => {
        renderPage(feedOf());
        expect(screen.getByRole('button', { name: /^Kind/ })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /^Age/ })).toBeInTheDocument();
        fireEvent.click(within(screen.getByRole('group', { name: 'Show' })).getByRole('button', { name: /^Needs you/ }));
        expect(section('notices')).toBeNull();
        expect(groupKeys('owed')).toHaveLength(6);
        fireEvent.click(screen.getByRole('button', { name: /^All/ }));
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search titles' }), { target: { value: 'withdrawal' } });
        expect(screen.getAllByRole('listitem')).toHaveLength(1);
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search titles' }), { target: { value: 'nothing like this' } });
        expect(screen.getByTestId('needs-page-nothing-owed')).toHaveTextContent('No owed work matches these filters.');
    });
});

describe('choosing rows: Mark read; Clear read on the notices alone; owed work never removed', () => {
    it('chosen rows are marked read together (their unread notices), and the choice clears', async () => {
        renderPage(feedOf());
        fireEvent.click(screen.getByRole('checkbox', { name: 'Choose A member report to answer' }));
        fireEvent.click(screen.getByRole('checkbox', { name: 'Choose Hangar maintenance Saturday' }));
        fireEvent.click(screen.getByRole('checkbox', { name: 'Choose Medical SOP v3 is in the wiki' }));
        const bar = screen.getByRole('region', { name: 'Chosen rows' });
        expect(bar).toHaveTextContent('3 chosen');
        // The bar offers Mark read and Cancel, never Remove or Clear read.
        expect(within(bar).queryByRole('button', { name: /Remove|Clear read/ })).toBeNull();
        fireEvent.click(within(bar).getByRole('button', { name: 'Mark read' }));
        await waitFor(() => expect(spine.markRead).toHaveBeenCalledTimes(1));
        // Only the unread rows' notices: the read SOP notice is not sent again.
        expect(spine.markRead.mock.calls[0][0]).toHaveLength(2);
        await waitFor(() => expect(screen.queryByRole('region', { name: 'Chosen rows' })).toBeNull());
    });

    it('A chosen row a search then hides is not marked, and a notice the inbox holds as read is not sent again', async () => {
        const report = item({ key: 'report2', title: 'A second report', category: 'work', source: 'support_thread', unread: true, notificationIds: [901, 902] });
        spine.notifications = [{ id: 902, readAt: '2026-12-07T08:00:00.000Z' }];
        renderPage(feedOf({ needsYou: [...owedRows(), report] }));
        fireEvent.click(screen.getByRole('checkbox', { name: 'Choose A second report' }));
        fireEvent.click(screen.getByRole('checkbox', { name: 'Choose Hangar maintenance Saturday' }));
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search titles' }), { target: { value: 'second report' } });
        const bar = screen.getByRole('region', { name: 'Chosen rows' });
        expect(bar).toHaveTextContent('1 chosen');
        fireEvent.click(within(bar).getByRole('button', { name: 'Mark read' }));
        await waitFor(() => expect(spine.markRead).toHaveBeenCalledTimes(1));
        expect(spine.markRead.mock.calls[0][0]).toEqual([901]);
        spine.notifications = [];
    });

    it('a computed row has no notice behind it, so it cannot be chosen; read rows alone offer no Mark read', () => {
        renderPage(feedOf());
        expect(within(rowOf('3 waiting on you in People Ops')).queryByRole('checkbox')).toBeNull();
        expect(within(rowOf('Cast your vote')).queryByRole('checkbox')).toBeNull();
        fireEvent.click(screen.getByRole('checkbox', { name: 'Choose Withdrawal request' }));
        const bar = screen.getByRole('region', { name: 'Chosen rows' });
        expect(within(bar).queryByRole('button', { name: 'Mark read' })).toBeNull();
        fireEvent.click(within(bar).getByRole('button', { name: 'Cancel' }));
        expect(screen.queryByRole('region', { name: 'Chosen rows' })).toBeNull();
    });

    it('a refusal is said in the bar in the server\'s words, and the choice stands', async () => {
        spine.markRead.mockImplementation(async () => { throw new Error('You cannot do that right now.'); });
        renderPage(feedOf());
        fireEvent.click(screen.getByRole('checkbox', { name: 'Choose A member report to answer' }));
        fireEvent.click(screen.getByRole('button', { name: 'Mark read' }));
        const bar = screen.getByRole('region', { name: 'Chosen rows' });
        expect(await within(bar).findByRole('alert')).toHaveTextContent('You cannot do that right now.');
    });

    it('Clear read is offered on the notices alone, while a read notice is held, and says what it did', async () => {
        spine.clearableCount = 2;
        renderPage(feedOf());
        expect(within(section('owed') as HTMLElement).queryByRole('button', { name: 'Clear read' })).toBeNull();
        const clear = within(section('notices') as HTMLElement).getByRole('button', { name: 'Clear read' });
        fireEvent.click(clear);
        await waitFor(() => expect(spine.clearRead).toHaveBeenCalledTimes(1));
        expect(await within(section('notices') as HTMLElement).findByRole('status')).toHaveTextContent('Cleared 3 read alerts.');
        cleanup();
        // Owed work alone on screen: no Clear read anywhere.
        renderPage(feedOf());
        fireEvent.click(within(screen.getByRole('group', { name: 'Show' })).getByRole('button', { name: /^Needs you/ }));
        expect(screen.queryByRole('button', { name: 'Clear read' })).toBeNull();
        cleanup();
        spine.clearableCount = 0;
        renderPage(feedOf());
        expect(screen.queryByRole('button', { name: 'Clear read' })).toBeNull();
    });

    it('Remove is offered on a notice or done row and never on owed work; Mark all read while something is unread', () => {
        const feed = feedOf();
        renderPage(feed);
        for (const title of ['Withdrawal request', 'A member report to answer', '3 waiting on you in People Ops', 'Cast your vote']) {
            expect(within(rowOf(title)).queryByRole('button', { name: 'Remove' })).toBeNull();
        }
        fireEvent.click(within(rowOf('Hangar maintenance Saturday')).getByRole('button', { name: 'Remove' }));
        expect(feed.happened.find((i) => i.key === 'hangar')?.remove).toHaveBeenCalledTimes(1);
        fireEvent.click(screen.getByRole('button', { name: 'Mark all read' }));
        expect(spine.markAllRead).toHaveBeenCalledTimes(1);
        expect(screen.queryByRole('button', { name: /snooze|dismiss|accept|decline|^vote$|approve/i })).toBeNull();
    });
});

describe('a phone', () => {
    it('one column; every choose box a 44px target; the chosen bar stays in reach at the foot', () => {
        renderPage(feedOf());
        const tokens = (el: Element | null) => (el?.getAttribute('class') ?? '').split(/\s+/);
        // No side index: the page is one column at every width.
        expect(screen.queryByRole('navigation', { name: 'Kinds' })).toBeNull();
        for (const box of document.querySelectorAll('[data-choose]')) expect(tokens(box)).toContain('w-11');
        fireEvent.click(screen.getByRole('checkbox', { name: 'Choose A member report to answer' }));
        const bar = screen.getByRole('region', { name: 'Chosen rows' });
        expect(tokens(bar)).toEqual(expect.arrayContaining(['sticky', 'bottom-[max(0.75rem,var(--bar-inset-bottom))]']));
    });
});

describe('honest states', () => {
    it('reading: waiting rows, no figure, no "nothing"', () => {
        renderPage(feedOf({ needsYou: [], loaded: false, openActionCount: 0 }));
        expect(screen.getAllByTestId('needs-page-waiting').length).toBeGreaterThan(0);
        expect(screen.queryByTestId('needs-page-count')).toBeNull();
        expect(screen.queryByTestId('needs-page-caught-up')).toBeNull();
        expect(document.body.textContent).not.toMatch(/Nothing is waiting|[0-9]+ waiting|All caught up/);
    });

    it('a first read that failed says so with Try again, which reads again', () => {
        const feed = feedOf({ needsYou: [], loaded: false, readFailed: true, openActionCount: 0 });
        renderPage(feed);
        expect(screen.getByRole('alert')).toHaveTextContent("Couldn't read what needs you.");
        fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Try again' }));
        expect(feed.readAgain).toHaveBeenCalledTimes(1);
        expect(screen.getByText('Not counted')).toBeInTheDocument();
    });

    it('All caught up, quietly, once People Ops has answered too; while it is out, no "nothing"', () => {
        renderPage(feedOf({ needsYou: [], happened: [], openActionCount: 0, unreadCount: 0 }));
        const quiet = screen.getByTestId('needs-page-caught-up');
        expect(quiet).toHaveTextContent('All caught up');
        expect(quiet).toHaveTextContent('Nothing is waiting on you.');
        cleanup();
        renderPage(feedOf({ needsYou: [], happened: [], openActionCount: 0, unreadCount: 0, peopleNeedsState: 'reading' }));
        expect(screen.queryByTestId('needs-page-caught-up')).toBeNull();
    });

    it('People Ops could not be read while rows are held: its work is not listed, no kind is counted, the count a floor', () => {
        renderPage(feedOf({ peopleNeedsState: 'failed' }));
        expect(screen.getByText("People Ops didn't answer, so its work isn't listed.")).toBeInTheDocument();
        expect(screen.getByTestId('needs-page-count')).toHaveTextContent('7+');
        expect(within(section('owed') as HTMLElement).queryAllByTestId('needs-group-count')).toHaveLength(0);
    });
});

describe('12-07: one source for unread', () => {
    it('under Unread with no unread row held, the server\'s unread count is said, never "Nothing unread."', () => {
        const allRead = (rows: OwedItem[]) => rows.map((i) => ({ ...i, unread: false }));
        renderPage(feedOf({ needsYou: allRead(owedRows()), happened: allRead(happenedRows()), unreadCount: 3 }));
        fireEvent.click(screen.getByRole('button', { name: /^Unread/ }));
        expect(screen.getByTestId('needs-page-empty')).toHaveTextContent('3 unread past what this page holds.');
        expect(screen.queryByText('Nothing unread.')).toBeNull();
    });
});

describe('a Client\'s page, the address and the doors', () => {
    const gate = (isClient: boolean): ViewGateContext => ({ hasPermission: () => false, isClient, features: {}, governmentsEnabled: false } as unknown as ViewGateContext);

    it('a Client may open it (and a member holding nothing); nothing beside it widens for a Client', () => {
        expect(canOpenView('needs-you', gate(true))).toBe(true);
        expect(canOpenView('needs-you', gate(false))).toBe(true);
        for (const v of ['week', 'status', 'roster', 'people-ops', 'government']) expect(canOpenView(v, gate(true))).toBe(false);
    });

    it('a Client\'s rows and What reaches me go to their own settings page', () => {
        client.is = true;
        renderPage(feedOf({
            needsYou: [item({ key: 'rate', title: 'Rate completed request', category: 'about_me', source: 'request', origin: 'computed', at: '', notificationIds: [] })],
            happened: [],
        }));
        expect(screen.getByText('Rate completed request')).toBeInTheDocument();
        const link = screen.getByRole('link', { name: 'What reaches me' });
        expect(link).toHaveAttribute('href', '?view=profile');
        fireEvent.click(link);
        expect(nav.setActiveView).toHaveBeenCalledWith('profile');
    });

    it('the address is the bare view (that the shell mounts the page there: tests/leaderboardRemoved.test.tsx)', () => {
        expect(parseAddress('?view=needs-you').view).toBe('needs-you');
    });
});

describe("the bell's panel (the AlertsDropdown board): three owed, three newest, the rest on Needs you", () => {
    const openBell = (feed: UseActionRequiredResult) => {
        render(<ActionRequiredContext value={feed}><HeaderNotificationsBell /></ActionRequiredContext>);
        fireEvent.click(screen.getByRole('button', { name: /^Notifications/ }));
    };
    const panelSection = (name: string) => screen.getByRole('region', { name });

    it('draws the three most urgent owed rows and says how many more wait on Needs you, which opens the page', () => {
        const { feed } = scaleFeed({ owedServer: 64 });
        openBell(feed);
        const owed = within(panelSection('Needs you')).getAllByRole('listitem');
        expect(owed).toHaveLength(3);
        // Most urgent first, as Home's tiles: the critical People Ops row leads.
        expect(owed[0]).toHaveTextContent('4 waiting on you in People Ops');
        const more = screen.getByTestId('bell-needs-more');
        expect(more).toHaveTextContent('61 more on Needs you');
        expect(more).toHaveAttribute('href', '?view=needs-you');
        fireEvent.click(more);
        expect(nav.setActiveView).toHaveBeenCalledWith('needs-you');
    });

    it('draws the three newest notices and the foot as merged (Open Needs you, Clear read while a read notice is held)', () => {
        spine.clearableCount = 1;
        const { feed } = scaleFeed({ owedServer: 64 });
        openBell(feed);
        const notices = within(panelSection('Happened')).getAllByRole('listitem');
        expect(notices).toHaveLength(3);
        expect(notices[0]).toHaveTextContent('request notice 0');
        expect(screen.getByText('HAPPENED · NEWEST FIRST')).toBeInTheDocument();
        expect(screen.getByTestId('bell-needs-you')).toHaveTextContent('Open Needs you');
        expect(screen.getByRole('button', { name: 'Clear read' })).toBeInTheDocument();
    });

    it('the more line counts what the server counts, past the rows the inbox page carried', () => {
        openBell(feedOf({ openActionCount: 140 }));
        expect(screen.getByTestId('bell-needs-more')).toHaveTextContent('137 more on Needs you');
    });

    it("the header carries the more line's figure (3 drawn + N more), a floor marked as the more line marks it", () => {
        openBell(feedOf({ openActionCount: 1_200 }));
        expect(within(panelSection('Needs you')).getByRole('heading', { level: 3 })).toHaveTextContent('NEEDS YOU · 1,200 · OLDEST WAITING 5 DAYS');
        expect(screen.getByTestId('bell-needs-more')).toHaveTextContent('1,197 more on Needs you');
        cleanup();
        openBell(feedOf({ peopleNeedsState: 'failed' }));
        expect(within(panelSection('Needs you')).getByRole('heading', { level: 3 })).toHaveTextContent('NEEDS YOU · 7+ · OLDEST WAITING 5 DAYS');
        expect(screen.getByTestId('bell-needs-more')).toHaveTextContent('4+ more on Needs you');
    });

    it('no more line when three or fewer wait, and a floor while People Ops did not answer', () => {
        openBell(feedOf({ needsYou: owedRows().slice(0, 3), openActionCount: 3 }));
        expect(screen.queryByTestId('bell-needs-more')).toBeNull();
        cleanup();
        openBell(feedOf({ peopleNeedsState: 'failed' }));
        expect(screen.getByTestId('bell-needs-more')).toHaveTextContent('4+ more on Needs you');
    });

    it("the Needs you tab carries the header's figure; All a number only while every row behind it is held", () => {
        const tabText = (name: RegExp) => screen.getByRole('tab', { name }).textContent;
        // 1,200 owed, the oldest 100 held: the tab, the header and the more line say the server's figure; All says none.
        const cut = scaleFeed({ owedServer: 1_200, owedHeld: 100 });
        spine.notifications = Array.from({ length: cut.held });
        openBell(cut.feed);
        expect(tabText(/^Needs you/)).toBe('Needs you1,200');
        expect(within(panelSection('Needs you')).getByRole('heading', { level: 3 })).toHaveTextContent(/^NEEDS YOU · 1,200 · /);
        expect(screen.getByTestId('bell-needs-more')).toHaveTextContent('1,197 more on Needs you');
        expect(tabText(/^All/)).toBe('All');
        cleanup();
        // People Ops did not answer: a floor on the tab as on the header.
        openBell(feedOf({ peopleNeedsState: 'failed' }));
        expect(tabText(/^Needs you/)).toBe('Needs you7+');
        expect(tabText(/^All/)).toBe('All');
        cleanup();
        // Owed work whole but the inbox page filled: the notices held are a page, so All says none.
        const page = scaleFeed({ owedServer: 64 });
        spine.notifications = Array.from({ length: INBOX_PAGE_ROWS });
        openBell(page.feed);
        expect(tabText(/^Needs you/)).toBe('Needs you64');
        expect(tabText(/^All/)).toBe('All');
        cleanup();
        // Everything held: All counts it.
        spine.notifications = Array.from({ length: 10 });
        openBell(feedOf());
        expect(tabText(/^Needs you/)).toBe('Needs you7');
        expect(tabText(/^All/)).toBe('All10');
    });

    it('under Unread the unread owed rows held are a figure only while every owed row is held; past the page, no number', () => {
        const header = () => within(panelSection('Needs you')).getByRole('heading', { level: 3 }).textContent;
        // Whole: 20 of the 64 owed are unread.
        const whole = scaleFeed({ owedServer: 64 });
        openBell(whole.feed);
        fireEvent.click(screen.getByRole('tab', { name: /^Unread/ }));
        expect(header()).toMatch(/^NEEDS YOU · 20 · OLDEST WAITING /);
        expect(screen.getByTestId('bell-needs-more')).toHaveTextContent(/^17 more on Needs you$/);
        cleanup();
        // The oldest 100 of 1,200 held: the newer, likeliest unread, are not, so no figure and a more line with no number.
        const cut = scaleFeed({ owedServer: 1_200, owedHeld: 100 });
        spine.notifications = Array.from({ length: cut.held });
        openBell(cut.feed);
        fireEvent.click(screen.getByRole('tab', { name: /^Unread/ }));
        expect(within(panelSection('Needs you')).getAllByRole('listitem')).toHaveLength(3);
        expect(header()).toMatch(/^NEEDS YOU · OLDEST WAITING \d+ DAYS$/);
        const more = screen.getByTestId('bell-needs-more');
        expect(more).toHaveTextContent(/^More on Needs you$/);
        expect(more).toHaveAttribute('href', '?view=needs-you');
    });

    it("the bell's Open Needs you opens the page in place (the panel closed first); a modified click keeps the browser's", () => {
        openBell(feedOf());
        const door = screen.getByTestId('bell-needs-you');
        expect(door).toHaveAttribute('href', '?view=needs-you');
        fireEvent.click(door, { metaKey: true });
        expect(nav.setActiveView).not.toHaveBeenCalled();
        fireEvent.click(door);
        expect(nav.setActiveView).toHaveBeenCalledWith('needs-you');
        expect(screen.queryByTestId('bell-needs-you')).toBeNull();
    });
});

describe('the groups as the header sections: a jump to each card', () => {
    it('one section per group drawn, owed kinds first with their number, a hairline before the notices; a choice focuses its card', async () => {
        renderPage(feedOf());
        const navEl = screen.getByRole('navigation', { name: 'Needs you' });
        const tabs = within(navEl).getAllByRole('button').filter((b) => !b.hasAttribute('data-module-section-button'));
        const names = tabs.map((b) => b.textContent?.replace(/\s+/g, ' ').trim());
        // The owed kinds as the page orders them, then the notices and Done recently.
        expect(names).toEqual([
            'People Ops 1 waiting', 'Service requests 1 waiting', 'Logistics 1 waiting', 'Finances 2 waiting', 'Reports 1 waiting', 'Government 1 waiting',
            'Operations', 'Wiki', 'Done recently',
        ]);
        expect(navEl.querySelectorAll('li[aria-hidden="true"]')).toHaveLength(1);
        fireEvent.click(tabs.find((b) => b.textContent?.startsWith('Wiki')) as HTMLElement);
        await waitFor(() => expect(document.activeElement).toBe(within(group('notice:wiki')).getByRole('heading', { level: 3 })));
    });

    it('no number on a kind while owed work is not whole; no sections before the feed has answered', () => {
        renderPage(feedOf({ openActionCount: 120 }));
        expect(screen.getByRole('navigation', { name: 'Needs you' }).querySelector('[data-section-count]')).toBeNull();
        cleanup();
        renderPage(feedOf({ loaded: false }));
        expect(screen.queryByRole('navigation', { name: 'Needs you' })).toBeNull();
    });
});

describe('a grouped notice expands on Needs you too', () => {
    it('Expand lists the rows folded under it, each opening its own record; the head opens the head', () => {
        const other = vi.fn();
        const head = item({
            key: 'fold', kind: 'fyi', title: 'Bill vetoed', source: 'government', category: 'org_business', grouped: 2, remove: vi.fn(),
            notificationIds: [70, 71], folded: [{ key: 'n-71', title: 'Election result certified', at: ago(HOUR), unread: true, open: other }],
        });
        const feed = feedOf({ happened: [head] });
        renderPage(feed);
        const row = rowOf('Bill vetoed');
        expect(within(row).queryByText('Election result certified')).toBeNull();
        fireEvent.click(within(row).getByRole('button', { name: 'Expand the 2 grouped notices' }));
        fireEvent.click(within(row).getByRole('button', { name: /Election result certified/ }));
        expect(other).toHaveBeenCalledTimes(1);
        expect(head.open).not.toHaveBeenCalled();
        fireEvent.click(within(row).getByRole('button', { name: /Bill vetoed/ }));
        expect(head.open).toHaveBeenCalledTimes(1);
        expect(other).toHaveBeenCalledTimes(1);
    });
});

describe('review fixes: notices counted as notices, the keyboard kept, the notices-whole boundary', () => {
    /** A fold of five request notices (its head and three under it unread), and three single request notices (one unread). */
    const foldFeed = () => {
        const fold = item({
            key: 'fold', kind: 'fyi', title: 'Request update 0', source: 'request', category: 'ops_duty', at: ago(5 * 60_000), unread: true,
            grouped: 5, groupedUnread: 4, notificationIds: [801, 802, 803, 804, 805], remove: vi.fn(),
        });
        const singles = [1, 2, 3].map((n) => item({
            key: `single-${n}`, kind: 'fyi', title: `Request single ${n}`, source: 'request', category: 'ops_duty', at: ago(n * DAY), unread: n === 1, remove: vi.fn(),
        }));
        return feedOf({ happened: [fold, ...singles], unreadCount: 5 });
    };

    it('a notice kind counts every notice in a fold, and its unread rows: the number, the note, See all and the Pager agree', () => {
        spine.notifications = Array.from({ length: 12 });
        const grouping = needsYouGroups([], foldFeed().happened, { filter: 'all', search: '' });
        expect(grouping.notices[0]).toMatchObject({ key: 'notice:requests', count: 8, unread: 5 });
        renderPage(foldFeed());
        const card = group('notice:requests');
        expect(within(card).getByTestId('needs-group-count')).toHaveTextContent('8');
        expect(within(card).getByText('5 unread')).toBeInTheDocument();
        const all = within(card).getByTestId('needs-group-all');
        expect(all).toHaveTextContent('See all 8');
        fireEvent.click(all);
        expect(screen.getByRole('navigation', { name: 'Service requests pages' })).toHaveTextContent('8 notices');
    });

    it('at exactly a page of rows held the notices may be the newest only: no notice number and no unread note', () => {
        spine.notifications = Array.from({ length: INBOX_PAGE_ROWS });
        renderPage(feedOf());
        expect(within(section('notices') as HTMLElement).queryAllByTestId('needs-group-count')).toHaveLength(0);
        expect(within(section('notices') as HTMLElement).queryByText(/unread$/)).toBeNull();
        cleanup();
        // One fewer: the page ran out before it filled, so every notice is held and counted.
        spine.notifications = Array.from({ length: INBOX_PAGE_ROWS - 1 });
        renderPage(feedOf());
        expect(within(group('notice:operations')).getByTestId('needs-group-count')).toHaveTextContent('1');
        expect(within(group('notice:operations')).getByText('1 unread')).toBeInTheDocument();
    });

    it('See all hands the keyboard to Show fewer, and Show fewer hands it back to See all', () => {
        const { feed, held } = scaleFeed({ owedServer: 64 });
        spine.notifications = Array.from({ length: held });
        renderPage(feed);
        const all = within(group('owed:requests')).getByTestId('needs-group-all');
        all.focus();
        fireEvent.click(all);
        const fewer = within(group('owed:requests')).getByRole('button', { name: 'Show fewer' });
        expect(document.activeElement).toBe(fewer);
        fireEvent.click(fewer);
        expect(document.activeElement).toBe(within(group('owed:requests')).getByTestId('needs-group-all'));
    });

    it('Mark read and Cancel take the chosen bar away: the keyboard goes to the card the first chosen row was in', async () => {
        renderPage(feedOf());
        fireEvent.click(screen.getByRole('checkbox', { name: 'Choose Hangar maintenance Saturday' }));
        const mark = within(screen.getByRole('region', { name: 'Chosen rows' })).getByRole('button', { name: 'Mark read' });
        mark.focus();
        fireEvent.click(mark);
        await waitFor(() => expect(screen.queryByRole('region', { name: 'Chosen rows' })).toBeNull());
        // The bar goes in the render the settled Mark read starts outside act; the keyboard moves in that render's effect, which
        // React may run in a later task once the render has used its frame (a slow or busy CPU): wait for the keyboard's landing
        // itself, never only for the bar going. It still has to land on this card's heading and nowhere else.
        await waitFor(() => expect(document.activeElement).toBe(within(group('notice:operations')).getByRole('heading', { level: 3 })));
        // Cancel: the first chosen row in the page's order (owed work above the notices) names the card.
        fireEvent.click(screen.getByRole('checkbox', { name: 'Choose Medical SOP v3 is in the wiki' }));
        fireEvent.click(screen.getByRole('checkbox', { name: 'Choose Withdrawal request' }));
        const cancel = within(screen.getByRole('region', { name: 'Chosen rows' })).getByRole('button', { name: 'Cancel' });
        cancel.focus();
        fireEvent.click(cancel);
        expect(screen.queryByRole('region', { name: 'Chosen rows' })).toBeNull();
        expect(document.activeElement).toBe(within(group('owed:finances')).getByRole('heading', { level: 3 }));
    });

    it('a refused Mark read whose button went (the inbox flipped the rows read) puts the keyboard on the refusal', async () => {
        let refuse!: (e: Error) => void;
        spine.markRead.mockImplementation(() => new Promise<undefined>((_, reject) => { refuse = reject; }));
        const feed = feedOf();
        const { rerender } = renderPage(feed);
        fireEvent.click(screen.getByRole('checkbox', { name: 'Choose Hangar maintenance Saturday' }));
        const mark = screen.getByRole('button', { name: 'Mark read' });
        mark.focus();
        fireEvent.click(mark);
        // The context flips the rows read before the server answers: Mark read goes with them.
        const flipped = { ...feed, happened: feed.happened.map((i) => (i.key === 'hangar' ? { ...i, unread: false } : i)) };
        rerender(<ActionRequiredContext value={flipped}><NeedsYouPage /></ActionRequiredContext>);
        expect(screen.queryByRole('button', { name: 'Mark read' })).toBeNull();
        await act(async () => { refuse(new Error('You cannot do that right now.')); });
        const said = within(screen.getByRole('region', { name: 'Chosen rows' })).getByRole('alert');
        expect(said).toHaveTextContent('You cannot do that right now.');
        expect(document.activeElement).toBe(said);
    });

    it('a Clear read that takes the last notices keeps the heading, says what it did, and the line takes the keyboard', async () => {
        const readOnly = (i: OwedItem): OwedItem => ({ ...i, unread: false });
        const feed = feedOf({ happened: happenedRows().map(readOnly), unreadCount: 0 });
        spine.clearableCount = 3;
        let answer!: (n: number) => void;
        spine.clearRead.mockImplementation(() => new Promise<number>((r) => { answer = r; }));
        const { rerender } = renderPage(feed);
        const clear = screen.getByTestId('needs-clear-read');
        clear.focus();
        fireEvent.click(clear);
        // The context reads the inbox again before it answers: the notices are gone, and Clear read with them.
        spine.clearableCount = 0;
        rerender(<ActionRequiredContext value={{ ...feed, happened: [] }}><NeedsYouPage /></ActionRequiredContext>);
        await act(async () => { answer(3); });
        const said = screen.getByText('Cleared 3 read alerts.');
        expect(said).toHaveAttribute('role', 'status');
        expect(document.activeElement).toBe(said);
        expect(within(section('notices') as HTMLElement).getByRole('heading', { level: 2 })).toHaveTextContent('Notices');
        expect(screen.queryByRole('button', { name: 'Clear read' })).toBeNull();
        // Needs you leaves the notices out, the line with them.
        fireEvent.click(within(screen.getByRole('group', { name: 'Show' })).getByRole('button', { name: /^Needs you/ }));
        expect(section('notices')).toBeNull();
    });
});
