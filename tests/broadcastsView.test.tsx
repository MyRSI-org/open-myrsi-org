import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within, act, fireEvent, cleanup } from '@testing-library/react';
import { watchDialogCode } from './helpers/watchDialogCode';
import { FakeEamServer, person, thread, uuid } from './fixtures/eamFakeServer';
import { AnnouncementType, type Announcement } from '../types';

// =============================================================================
// OPERATE › Broadcasts, the org's one voice. The real view, panels and kit pager over the real api service, against
// a fake of the server's `eam_log` / `eam_delivery` reads. What this pins.
//   - the gate matrix: a sender sees the emergency half, a notices holder the notices half, both see both, a member
//     holding neither and a Client holding both see nothing; each half READS only for its own permission;
//   - the header: "Broadcasts" (the nav's word), New notice for a notices holder, Issue EAM for a sender;
//   - Now, quiet: the newest message as it ended, Reached / Acknowledged / Not acknowledged (the last two left out when
//     the server could not count), "Who didn't get it", and the empty log's sentence;
//   - the log on the kit Pager (Older reads the next keyset page with the cursor as written, Newer goes back without a
//     read; no "Show more"), realtime in place on page 1 and a "changed" line on a later page;
//   - the open message is the navigation's `viewingEamId` (a link, `?eam=`, Back): it opens in the Now slot; with none
//     named a live one opens by itself; a pick goes out through `viewEam` and moves focus; Close goes back to Now;
//   - notices: up now with Edit and Take down (expiry to now through admin:update_announcement, with an Undo), past
//     notices with Post again and Delete (asked first), refusals said; Undo keeps an edit made meanwhile; two writes
//     never clear each other's busy state; a Delete already out is never sent twice.
//   - the review's fixes: the Now row stretches to one band; a stale page 1 never says "Nothing live"; realtime while an
//     Older is out takes the later-page path; the open live message wears a header with Live and shows 8 rows before
//     Show all; the open message's row wears the accent; an empty log is one line; Issue EAM is the filled alarm.
// =============================================================================

const h = vi.hoisted(() => ({
    perms: new Set<string>(['admin:broadcast:eam']),
    client: false,
    announcements: [] as Announcement[],
    upMeta: null as null | { cap: number; returned: number; saturated: boolean; oldestIncludedAt: string | null },
    pastMeta: null as null | { cap: number; returned: number; saturated: boolean; oldestIncludedAt: string | null },
    update: vi.fn(async (_n: unknown) => undefined),
    remove: vi.fn(async (_id: string) => undefined),
    setAnnouncements: vi.fn(),
    openNoticeModal: vi.fn(),
    openIssueEamModal: vi.fn(),
    addToast: vi.fn(),
    confirm: vi.fn(async () => true),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ hasPermission: (p: string) => h.perms.has(p), currentUser: { id: 7, name: 'Kael Drexler' } }),
    useFormatDate: () => ({ prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
vi.mock('../hooks/useJumpTo', () => ({
    useViewGateContext: () => ({ hasPermission: (p: string) => h.perms.has(p), isClient: h.client, features: {}, governmentsEnabled: false }),
}));
vi.mock('../contexts/AnnouncementsContext', () => ({
    useAnnouncements: () => ({ announcements: h.announcements, noticesUpMeta: h.upMeta, noticesPastMeta: h.pastMeta, updateAnnouncement: h.update, deleteAnnouncement: h.remove, setAnnouncements: h.setAnnouncements }),
}));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ openNoticeModal: h.openNoticeModal, openIssueEamModal: h.openIssueEamModal }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: h.confirm }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: "Jim's Rescue" } }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({
    MemberAvatar: () => null,
    default: ({ person: p }: { person?: { name: string } | null }) => <span data-chip="">{p?.name ?? ''}</span>,
}));

const { default: BroadcastsView } = await import('../components/views/broadcasts/BroadcastsView');
const { default: EamLogTable, EAM_LOG_MIN_WIDTH_REM } = await import('../components/views/broadcasts/EamLogTable');
const { NavigationProvider, useNavigation } = await import('../contexts/NavigationContext');

const EAM = 'admin:broadcast:eam';
const NOTICES = 'admin:config:notices';

/** The real navigation, with a handle on it: a link or Back is `viewEam`, as AddressableRecords calls it. */
const nav: { current: ReturnType<typeof useNavigation> | null } = { current: null };
function NavHandle() {
    const value = useNavigation();
    React.useEffect(() => { nav.current = value; });
    return null;
}

let server: FakeEamServer;

const flush = async (rounds = 8) => {
    for (let i = 0; i < rounds; i += 1) await act(async () => { await Promise.resolve(); });
};
const advance = async (ms: number) => {
    await act(async () => { vi.advanceTimersByTime(ms); });
    await flush();
};
const show = async (eamId?: string) => {
    render(<NavigationProvider><NavHandle /><BroadcastsView /></NavigationProvider>);
    if (eamId !== undefined) act(() => { nav.current?.viewEam(eamId); });
    await flush();
};

const logTable = () => screen.getByRole('table', { name: 'Emergency messages, newest first' });
const logRows = () => within(logTable()).queryAllByRole('row').slice(1);
const headlines = () => logRows().map((r) => r.querySelector('[title]')?.getAttribute('title') ?? '');
const deliveryHeading = () => within(screen.getByTestId('eam-delivery')).getByRole('heading', { level: 2 });
const logReads = () => server.calls.filter((c) => c.includes('subset=eam_log'));

const NOW = Date.parse('2026-10-02T20:05:00Z');
const notice = (o: Partial<Announcement>): Announcement => ({
    id: 'x', title: 'A notice', body: 'Words.', author: 'Kael Drexler', type: AnnouncementType.Information, audience: ['Member'],
    publishDate: '2026-09-30T00:00:00Z', ...o,
});
const storm = notice({ id: 'up1', title: 'Storm season', type: AnnouncementType.Warning, audience: ['Member', 'Client'], expiryDate: '2026-10-04T18:00:00.000Z', publishDate: '2026-10-01T00:00:00Z' });
const kits = notice({ id: 'up2', title: 'New kits', publishDate: '2026-09-30T00:00:00Z' });
const drive = notice({ id: 'past1', title: 'Recruitment drive', author: 'Jim Halloran', expiryDate: '2026-09-29T18:00:00.000Z' });
const rota = notice({ id: 'past2', title: 'Dispatch rota', expiryDate: '2026-09-27T18:00:00.000Z' });

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    vi.setSystemTime(new Date(NOW));
    h.perms = new Set([EAM]);
    h.client = false;
    h.announcements = [kits, drive, storm, rota];
    h.upMeta = null;
    h.pastMeta = null;
    for (const f of [h.update, h.remove, h.setAnnouncements, h.openNoticeModal, h.openIssueEamModal, h.addToast]) f.mockReset();
    h.update.mockResolvedValue(undefined);
    h.remove.mockResolvedValue(undefined);
    h.confirm.mockReset().mockResolvedValue(true);
    server = new FakeEamServer();
    vi.stubGlobal('fetch', vi.fn(server.fetch));
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    nav.current = null;
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

describe('who may open it, and which half each sees', () => {
    it('a member holding neither permission: nothing on screen, and nothing is read', async () => {
        h.perms = new Set(['radio:manage', 'user:receive:eam', 'admin:access']);
        server.threads = [thread(1)];
        await show();
        expect(document.body.textContent).toBe('');
        expect(server.calls).toEqual([]);
    });

    it('a Client holding both permissions: nothing on screen, and nothing is read', async () => {
        h.perms = new Set([EAM, NOTICES]);
        h.client = true;
        server.threads = [thread(1)];
        await show();
        expect(document.body.textContent).toBe('');
        expect(server.calls).toEqual([]);
    });

    it("Issue EAM starts the composer's code when it is about to be pressed", async () => {
        const started = watchDialogCode();
        await show();
        fireEvent.pointerDown(screen.getByRole('button', { name: 'Issue EAM' }));
        expect(started).toEqual(['eam']);
    });

    it("New notice starts the notice form's code when it is about to be pressed", async () => {
        h.perms = new Set([NOTICES]);
        const started = watchDialogCode();
        await show();
        fireEvent.pointerDown(screen.getByRole('button', { name: 'New notice' }));
        expect(started).toEqual(['notice']);
    });

    it('a sender only: the header says Broadcasts with Issue EAM; the emergency half; no notice anywhere', async () => {
        server.threads = [thread(1)];
        await show();
        expect(screen.getByRole('heading', { level: 1, name: 'Broadcasts' })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Issue EAM' }));
        expect(h.openIssueEamModal).toHaveBeenCalledTimes(1);
        // The loud thing looks loud: filled risk.
        expect(screen.getByRole('button', { name: 'Issue EAM' }).className).toContain('bg-risk');
        expect(screen.queryByRole('button', { name: 'New notice' })).toBeNull();
        expect(screen.getByTestId('eam-now')).toBeInTheDocument();
        expect(screen.getByTestId('eam-log')).toBeInTheDocument();
        expect(screen.queryByTestId('notices-now')).toBeNull();
        expect(screen.queryByTestId('past-notices')).toBeNull();
        expect(document.body.textContent).not.toContain('Storm season');
    });

    it('a notices holder only: New notice and the notices half; the emergency message is never drawn nor read', async () => {
        h.perms = new Set([NOTICES]);
        server.threads = [thread(1, { live: true })];
        await show();
        expect(screen.getByRole('heading', { level: 1, name: 'Broadcasts' })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'New notice' }));
        expect(h.openNoticeModal).toHaveBeenCalledWith();
        expect(screen.queryByRole('button', { name: 'Issue EAM' })).toBeNull();
        expect(screen.getByTestId('notices-now')).toBeInTheDocument();
        expect(screen.getByTestId('past-notices')).toBeInTheDocument();
        expect(screen.queryByTestId('eam-now')).toBeNull();
        expect(screen.queryByTestId('eam-log')).toBeNull();
        expect(server.calls).toEqual([]);
    });

    it('a deep link to a message, for a notices holder only, opens nothing and reads nothing', async () => {
        h.perms = new Set([NOTICES]);
        server.threads = [thread(1)];
        await show(uuid(1));
        expect(screen.queryByTestId('eam-delivery')).toBeNull();
        expect(server.calls).toEqual([]);
    });

    it('both: both buttons, and one kit tab per half: the emergency messages first, Notices a history step', async () => {
        h.perms = new Set([EAM, NOTICES]);
        server.threads = [thread(1)];
        await show();
        expect(screen.getByRole('button', { name: 'New notice' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Issue EAM' })).toBeInTheDocument();
        const tabs = screen.getByRole('tablist', { name: 'Broadcasts' });
        expect(within(tabs).getAllByRole('tab').map((t) => t.textContent)).toEqual(['Emergency messages', 'Notices']);
        expect(within(tabs).getByRole('tab', { name: 'Emergency messages' })).toHaveAttribute('aria-selected', 'true');
        const panel = screen.getByRole('tabpanel');
        expect(panel).toHaveAccessibleName('Emergency messages');
        expect(within(panel).getByTestId('eam-now')).toBeInTheDocument();
        expect(within(panel).getByTestId('eam-log')).toBeInTheDocument();
        expect(screen.queryByTestId('notices-now')).toBeNull();
        expect(screen.queryByTestId('past-notices')).toBeNull();
        // The divider header is gone.
        expect(screen.queryByText("What we've said")).toBeNull();

        const reads = server.calls.length;
        fireEvent.click(within(tabs).getByRole('tab', { name: 'Notices' }));
        await flush();
        expect(nav.current?.broadcastsTab).toBe('notices');
        expect(screen.getByRole('tabpanel')).toHaveAccessibleName('Notices');
        expect(screen.getByTestId('notices-now')).toBeInTheDocument();
        expect(screen.getByTestId('past-notices')).toBeInTheDocument();
        // The emergency half is not drawn, nor read, off its tab.
        expect(screen.queryByTestId('eam-now')).toBeNull();
        expect(screen.queryByTestId('eam-log')).toBeNull();
        expect(server.calls.length).toBe(reads);

        fireEvent.click(within(screen.getByRole('tablist', { name: 'Broadcasts' })).getByRole('tab', { name: 'Emergency messages' }));
        await flush();
        expect(nav.current?.broadcastsTab).toBeNull();
        expect(screen.getByTestId('eam-now')).toBeInTheDocument();
    });

    it('one half has no tabs; an address naming Notices to a sender only is put right', async () => {
        server.threads = [thread(1)];
        await show();
        expect(screen.queryByRole('tablist')).toBeNull();
        act(() => { nav.current?.openBroadcasts('notices'); });
        await flush();
        expect(nav.current?.broadcastsTab).toBeNull();
        expect(screen.getByTestId('eam-now')).toBeInTheDocument();
        cleanup();
        h.perms = new Set([NOTICES]);
        await show();
        expect(screen.queryByRole('tablist')).toBeNull();
        expect(screen.getByTestId('notices-now')).toBeInTheDocument();
    });
});

describe('Now: the emergency message on a quiet day', () => {
    it('the newest message as it ended, how far it got, and Who didn\'t get it', async () => {
        const reached = [...Array.from({ length: 38 }, (_, i) => person(i + 1, 'acknowledged')), person(50, 'seen'), person(51, 'delivered'), person(52, 'not_reached')];
        server.threads = [
            thread(72, { headline: 'Break off and RTB.', stoodDown: { at: '2026-09-29T21:00:00.000Z', by: { id: 7, name: 'Kael Drexler' }, rev: 2 } }, reached),
            thread(80, { headline: 'Older one.' }),
        ];
        await show();
        const panel = screen.getByTestId('eam-now');
        expect(panel).toHaveTextContent('Nothing live');
        expect(panel).toHaveTextContent('The last one went out 3 days ago.');
        expect(within(panel).getByTestId('eam-now-last')).toHaveTextContent('Break off and RTB.');
        expect(within(panel).getByTestId('eam-now-last')).toHaveTextContent('Sent by Kael Drexler');
        expect(within(panel).getByTestId('eam-now-last').querySelector('[data-status]')?.getAttribute('data-status')).toBe('Stood down');
        const counts = within(panel).getByTestId('eam-now-counts');
        // Value over label, one row of three at every width (the figures line up whatever the labels wrap to).
        expect(counts).toHaveAttribute('data-stat-columns', '3');
        expect(counts).toHaveTextContent('41Reached');
        expect(counts).toHaveTextContent('38Acknowledged');
        expect(counts).toHaveTextContent('3Not acknowledged');
        fireEvent.click(within(panel).getByRole('button', { name: /Who didn.t get it/ }));
        await flush();
        expect(nav.current?.viewingEamId).toBe(uuid(72));
        expect(deliveryHeading()).toHaveTextContent('Break off and RTB.');
        expect(document.activeElement).toBe(deliveryHeading());
    });

    it('a count the server could not take is left out, never a 0: Reached alone', async () => {
        server.threads = [thread(1, { acknowledged: null }, [person(1, 'not_reached'), person(2, 'not_reached')])];
        await show();
        const counts = screen.getByTestId('eam-now-counts');
        expect(counts).toHaveTextContent('2Reached');
        expect(counts).not.toHaveTextContent('Acknowledged');
        expect(counts).not.toHaveTextContent('Not acknowledged');
        // The log row keeps the same rule: its reach, never "0 acknowledged".
        expect(logRows()[0]).toHaveTextContent('2 reached');
        expect(logRows()[0]).not.toHaveTextContent('acknowledged');
    });

    it('an empty log says since when nothing was sent, or its 90 days', async () => {
        server.logSince = '2026-09-29T18:00:00.000Z';
        await show();
        expect(screen.getByTestId('eam-now-empty')).toHaveTextContent('No emergency message has been sent since 2026-09-29.');
        // Said once: the log is one short line, no empty table and no second sentence.
        expect(screen.getByTestId('eam-log-empty')).toHaveTextContent('None sent yet.');
        expect(screen.queryByRole('table', { name: 'Emergency messages, newest first' })).toBeNull();
        expect(document.body.textContent).not.toContain('No emergency messages since');
        cleanup();
        server.logSince = null;
        await show();
        expect(screen.getByTestId('eam-now-empty')).toHaveTextContent('No emergency message has been sent in the last 90 days.');
        expect(screen.getByTestId('eam-log-window')).toHaveTextContent(/^Last 90 days$/);
    });

    it('a failed read is said, never an empty log; Try again reads again', async () => {
        server.threads = [thread(1)];
        server.logFailures = [500];
        await show();
        expect(screen.getAllByRole('alert').map((a) => a.textContent)).toEqual(expect.arrayContaining(["Couldn't load the last message.Try again", "Couldn't load the log.Try again"]));
        expect(screen.queryByTestId('eam-now-empty')).toBeNull();
        fireEvent.click(within(screen.getByTestId('eam-log')).getByRole('button', { name: 'Try again' }));
        await flush();
        expect(headlines()).toEqual(['Message 1.']);
        expect(screen.getByTestId('eam-now-last')).toHaveTextContent('Message 1.');
    });

    it('an unreadable answer is a failure too', async () => {
        server.threads = [thread(1)];
        server.logFailures = ['unreadable'];
        await show();
        expect(screen.getAllByRole('alert').map((a) => a.textContent)).toEqual(expect.arrayContaining(["Couldn't load the log.Try again"]));
        expect(screen.queryByTestId('eam-log-empty')).toBeNull();
        expect(screen.queryByTestId('eam-now-empty')).toBeNull();
    });

    it('a re-read that fails after one landed never says "Nothing live": it keeps the last message and says it could not check', async () => {
        server.threads = [thread(2)];
        await show();
        expect(screen.getByTestId('eam-now-state')).toHaveTextContent('Nothing live');
        server.logFailures = [500];
        act(() => { window.dispatchEvent(new CustomEvent('app:realtime:eam-update', { detail: { eamId: uuid(1), rev: 1 } })); });
        await advance(1_000);
        const panel = screen.getByTestId('eam-now');
        expect(panel).toHaveAttribute('data-stale', 'true');
        expect(panel).not.toHaveTextContent('Nothing live');
        expect(screen.getByTestId('eam-now-state')).toHaveTextContent('Not checked');
        expect(screen.getByTestId('eam-now-last')).toHaveTextContent('Message 2.');
        server.threads = [thread(1, { headline: 'Hostile contact at the pad.', live: true }), thread(2)];
        fireEvent.click(within(screen.getByTestId('eam-now-stale')).getByRole('button', { name: 'Try again' }));
        await flush();
        expect(deliveryHeading()).toHaveTextContent('Hostile contact at the pad.');
    });

    it('the quiet panel: Who didn\'t get it at its foot; each notice up now shows two lines on its tab', async () => {
        h.perms = new Set([EAM, NOTICES]);
        server.threads = [thread(1, {}, [person(1, 'acknowledged')])];
        await show();
        expect(screen.getByTestId('eam-now').className.split(/\s+/)).toEqual(expect.arrayContaining(['h-full', 'flex-col', '*:flex-1']));
        expect(within(screen.getByTestId('eam-now')).getByRole('button', { name: /Who didn.t get it/ }).parentElement?.className).toContain('mt-auto');
        fireEvent.click(screen.getByRole('tab', { name: 'Notices' }));
        await flush();
        // Each notice shows two lines, Read all for the rest.
        expect(screen.getByTestId('notices-now').querySelector('[data-notice-body]')).toHaveClass('line-clamp-2');
    });
});

describe('the log', () => {
    it('one row per message, newest first, in the \'s words', async () => {
        server.threads = [
            thread(3, { headline: 'Medical, all hands.' }, [person(1, 'acknowledged'), person(2, 'not_reached')]),
            thread(1, { headline: 'Break off and RTB.', live: true }, [person(1, 'acknowledged'), person(2, 'seen'), person(3, 'not_reached')]),
            thread(2, { headline: 'Abort the operation.', live: true, stoodDown: { at: '2026-10-02T18:30:00.000Z', by: { id: 9, name: 'Ines Park' }, rev: 2 } }),
        ];
        await show();
        expect(headlines()).toEqual(['Break off and RTB.', 'Abort the operation.', 'Medical, all hands.']);
        const [first, second, third] = logRows();
        expect(first).toHaveTextContent('Kael Drexler');
        expect(first).toHaveTextContent('3 reached · 1 acknowledged');
        expect(first.querySelector('[data-status]')?.getAttribute('data-status')).toBe('Live');
        expect(second.querySelector('[data-status]')?.getAttribute('data-status')).toBe('Stood down');
        expect(third.querySelector('[data-status]')?.getAttribute('data-status')).toBe('Closed');
        // Full width now (the open message sits in the Now slot): the table never needs more than its own floor.
        expect(screen.getByTestId('eam-log').contains(screen.queryByTestId('eam-delivery'))).toBe(false);
    });

    it('the Sent column holds the longest date preset on one line (us_12h; 12 px JetBrains Mono is 0.6em a glyph)', () => {
        const entry = { ...thread(1).entry, sentAt: '2026-09-30T22:59:00.000Z' };
        render(<EamLogTable entries={[entry]} selectedId={null} onSelect={() => undefined} prefs={{ timezone: 'UTC', dateFormat: 'us_12h' }} />);
        const table = logTable();
        const sent = within(table).getAllByRole('row')[1].querySelector('.font-mono')?.textContent ?? '';
        expect(sent).toMatch(/^Sep 30, 2026,? 10:59\sPM$/);
        const tracks = /--rt-cols-md:\s*([\d.]+)rem/.exec(table.getAttribute('style') ?? '');
        expect(Number(tracks?.[1])).toBeGreaterThanOrEqual(([...sent].length * 0.6 * 12) / 16);
        expect(EAM_LOG_MIN_WIDTH_REM).toBe(26);
    });

    it('pages on the kit Pager: Older reads the next keyset page with the cursor as written, Newer goes back without a read; no Show more', async () => {
        server.threads = Array.from({ length: 120 }, (_, i) => thread(i + 1));
        await show();
        expect(logRows()).toHaveLength(50);
        expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
        const pager = screen.getByRole('navigation', { name: 'Emergency message pages' });
        expect(pager).toHaveTextContent('Page 1');
        fireEvent.click(within(pager).getByRole('button', { name: /Older/ }));
        await flush();
        const before = new URL(logReads()[logReads().length - 1], 'http://x').searchParams.get('before');
        const fiftieth = server.threads[49].entry;
        expect(before).toBe(`${fiftieth.sentAt}|${fiftieth.id}`);
        expect(headlines()[0]).toBe('Message 51.');
        expect(pager).toHaveTextContent('Page 2');
        fireEvent.click(within(pager).getByRole('button', { name: /Older/ }));
        await flush();
        expect(logRows()).toHaveLength(20);
        expect(headlines()[19]).toBe('Message 120.');
        const reads = logReads().length;
        fireEvent.click(within(pager).getByRole('button', { name: /Newer/ }));
        await flush();
        expect(headlines()[0]).toBe('Message 51.');
        expect(logReads()).toHaveLength(reads);
    });

    it('realtime on page 1: "an emergency message changed" re-reads the log and the Now panel in place', async () => {
        server.threads = [thread(2)];
        await show();
        expect(headlines()).toEqual(['Message 2.']);
        server.threads = [thread(1, { headline: 'Hostile contact at the pad.' }), thread(2)];
        act(() => { window.dispatchEvent(new CustomEvent('app:realtime:eam-update', { detail: { eamId: uuid(1), rev: 1 } })); });
        await advance(1_000);
        expect(headlines()).toEqual(['Hostile contact at the pad.', 'Message 2.']);
        expect(screen.getByTestId('eam-now-last')).toHaveTextContent('Hostile contact at the pad.');
    });

    it('realtime on a later page: the page holds still, the Now panel is read again, and a line offers the newest', async () => {
        server.threads = Array.from({ length: 60 }, (_, i) => thread(i + 2));
        await show();
        fireEvent.click(within(screen.getByRole('navigation', { name: 'Emergency message pages' })).getByRole('button', { name: /Older/ }));
        await flush();
        expect(headlines()[0]).toBe('Message 52.');
        server.threads = [thread(1, { headline: 'Hostile contact at the pad.' }), ...server.threads];
        act(() => { window.dispatchEvent(new CustomEvent('app:realtime:eam-update', { detail: { eamId: uuid(1), rev: 1 } })); });
        await advance(1_000);
        expect(headlines()[0]).toBe('Message 52.');
        expect(screen.getByTestId('eam-now-last')).toHaveTextContent('Hostile contact at the pad.');
        fireEvent.click(within(screen.getByTestId('eam-log-changed')).getByRole('button', { name: 'Show the newest' }));
        await flush();
        expect(headlines()[0]).toBe('Hostile contact at the pad.');
        expect(screen.queryByTestId('eam-log-changed')).toBeNull();
    });
});

describe('realtime while an Older read is out', () => {
    it('takes the later-page path: the Now panel is read again (a live one opens) and the page Older lands on offers the newest', async () => {
        server.threads = Array.from({ length: 60 }, (_, i) => thread(i + 2));
        const held: Array<() => void> = [];
        vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
            const url = String(input);
            if (url.includes('before=')) return new Promise((resolve) => { held.push(() => { void server.fetch(input).then(resolve); }); });
            return server.fetch(input);
        }));
        await show();
        fireEvent.click(within(screen.getByRole('navigation', { name: 'Emergency message pages' })).getByRole('button', { name: /Older/ }));
        await flush();
        expect(held).toHaveLength(1);
        server.threads = [thread(1, { headline: 'Hostile contact at the pad.', live: true }), ...server.threads];
        act(() => { window.dispatchEvent(new CustomEvent('app:realtime:eam-update', { detail: { eamId: uuid(1), rev: 1 } })); });
        await advance(1_000);
        // The live one opened while the Older was still out.
        expect(deliveryHeading()).toHaveTextContent('Hostile contact at the pad.');
        act(() => { held.shift()?.(); });
        await flush();
        expect(screen.getByRole('navigation', { name: 'Emergency message pages' })).toHaveTextContent('Page 2');
        expect(screen.getByTestId('eam-log-changed')).toBeInTheDocument();
    });
});

describe('which message is open', () => {
    beforeEach(() => {
        server.threads = [
            thread(1, { headline: 'Break off and RTB.' }, [person(5, 'not_reached')]),
            thread(2, { headline: 'Regroup on me at the pad.' }, [person(6, 'seen')]),
            thread(3, { headline: 'Medical, all hands.' }, [person(8, 'delivered')]),
        ];
    });

    it('a message named by the navigation (a link, `?eam=`) opens in the Now slot, and its row is the current one', async () => {
        await show(uuid(2));
        expect(deliveryHeading()).toHaveTextContent('Regroup on me at the pad.');
        expect(screen.getByTestId('eam-now-open').contains(screen.getByTestId('eam-delivery'))).toBe(true);
        expect(screen.queryByTestId('eam-now')).toBeNull();
        expect(logRows()[1]).toHaveAttribute('aria-current', 'true');
        // Seen as open: the accent wash and rule, not only aria-current.
        expect(logRows()[1].className).toContain('bg-accent-soft');
        expect(logRows()[1].className).toContain('shadow-[inset_3px_0_0_var(--color-accent)]');
        expect(logRows()[0].className).not.toContain('bg-accent-soft');
        expect(new URL(server.calls.find((c) => c.includes('eam_delivery')) ?? '', 'http://x').searchParams.get('id')).toBe(uuid(2));
    });

    it('with notices too, a message opens on the emergency messages; Notices lets it go, and the tab is left for a new message', async () => {
        h.perms = new Set([EAM, NOTICES]);
        await show();
        fireEvent.click(screen.getByRole('tab', { name: 'Notices' }));
        await flush();
        expect(screen.getByTestId('notices-now')).toBeInTheDocument();
        // A link to a message (the bell, a push) lands on its tab, the message open.
        act(() => { nav.current?.viewEam(uuid(2)); });
        await flush();
        expect(screen.getByRole('tab', { name: 'Emergency messages' })).toHaveAttribute('aria-selected', 'true');
        expect(nav.current?.broadcastsTab).toBeNull();
        expect(deliveryHeading()).toHaveTextContent('Regroup on me at the pad.');
        expect(screen.queryByTestId('notices-now')).toBeNull();
        fireEvent.click(screen.getByRole('tab', { name: 'Notices' }));
        await flush();
        expect(nav.current?.viewingEamId).toBeNull();
        expect(screen.getByTestId('notices-now')).toBeInTheDocument();
    });

    it('a message older than the loaded log still opens by its id', async () => {
        server.threads.push(thread(77, { headline: 'An old one.' }, [person(9, 'not_reached')]));
        server.logPageSize = 2;
        await show(uuid(77));
        expect(deliveryHeading()).toHaveTextContent('An old one.');
    });

    it('an id that is not a message id is ignored: no panel, and it never becomes a request', async () => {
        await show('../../etc');
        expect(screen.queryByTestId('eam-delivery')).toBeNull();
        expect(server.calls.some((c) => c.includes('etc'))).toBe(false);
    });

    it('none named: a live message opens by itself (nothing is written for it), on the live skin, with no Close; none live, the quiet panel', async () => {
        await show();
        expect(screen.queryByTestId('eam-delivery')).toBeNull();
        expect(screen.getByTestId('eam-now')).toBeInTheDocument();
        cleanup();
        server.threads[1].entry = { ...server.threads[1].entry, live: true };
        await show();
        expect(deliveryHeading()).toHaveTextContent('Regroup on me at the pad.');
        expect(screen.getByTestId('eam-now-open')).toHaveAttribute('data-live', 'true');
        expect(screen.queryByRole('button', { name: 'Close this message' })).toBeNull();
        expect(nav.current?.viewingEamId).toBeNull();
        // Louder than quiet: one header bar, Live in risk with its dot, no second eyebrow.
        expect(screen.getByTestId('eam-now-live')).toHaveTextContent('Live');
        expect(screen.getByTestId('eam-now-open').className).toContain('before:bg-risk');
        expect(screen.getByTestId('eam-now-open')).not.toHaveTextContent("Who didn't get it");
    });

    it('the open live message shows 8 rows in the Now slot, then Show all', async () => {
        server.threads = [thread(1, { headline: 'Hostile contact at the pad.', live: true }, Array.from({ length: 12 }, (_, i) => person(i + 1, 'not_reached')))];
        await show();
        const panel = screen.getByTestId('eam-delivery');
        const table = within(panel).getByRole('table', { name: 'Still out there' });
        expect(within(table).getAllByRole('row').slice(1)).toHaveLength(8);
        expect(panel).toHaveTextContent('8 of 12 shown.');
        fireEvent.click(within(panel).getByRole('button', { name: 'Show all 12' }));
        await flush();
        expect(within(table).getAllByRole('row').slice(1)).toHaveLength(12);
    });

    it('a Close that lands on a live message is spent: a later Back to no message leaves focus where it is', async () => {
        server.threads[0].entry = { ...server.threads[0].entry, live: true };
        await show(uuid(2));
        fireEvent.click(screen.getByRole('button', { name: 'Close this message' }));
        await flush();
        // The live one is open in its place, so focus did not go to a quiet heading.
        expect(deliveryHeading()).toHaveTextContent('Break off and RTB.');
        act(() => { nav.current?.viewEam(uuid(3)); });
        await flush();
        const row = logRows()[0];
        row.focus();
        act(() => { nav.current?.setActiveView('broadcasts'); });
        await flush();
        expect(document.activeElement).toBe(row);
    });

    it('a pick goes out through the navigation, opens its panel and takes focus there; Enter on a row too', async () => {
        await show();
        fireEvent.click(logRows()[2]);
        await flush();
        expect(nav.current?.viewingEamId).toBe(uuid(3));
        expect(nav.current?.activeView).toBe('broadcasts');
        expect(deliveryHeading()).toHaveTextContent('Medical, all hands.');
        expect(document.activeElement).toBe(deliveryHeading());
        fireEvent.keyDown(logRows()[0], { key: 'Enter' });
        await flush();
        expect(nav.current?.viewingEamId).toBe(uuid(1));
        expect(deliveryHeading()).toHaveTextContent('Break off and RTB.');
    });

    it('Close goes back to the quiet panel (a navigation, so Back reopens it) and lands focus on its heading', async () => {
        await show();
        fireEvent.click(logRows()[1]);
        await flush();
        fireEvent.click(screen.getByRole('button', { name: 'Close this message' }));
        await flush();
        expect(nav.current?.viewingEamId).toBeNull();
        expect(screen.queryByTestId('eam-delivery')).toBeNull();
        const quiet = within(screen.getByTestId('eam-now')).getByRole('heading', { level: 2, name: 'Emergency message' });
        expect(document.activeElement).toBe(quiet);
    });

    it('a message opened from outside (a link, Back) follows on screen and leaves the reader\'s focus where it is', async () => {
        await show();
        const row = logRows()[1];
        row.focus();
        act(() => { nav.current?.viewEam(uuid(3)); });
        await flush();
        expect(deliveryHeading()).toHaveTextContent('Medical, all hands.');
        expect(document.activeElement).toBe(row);
    });

    it('focus that was in the panel that went lands on the new one, never on the page', async () => {
        await show();
        fireEvent.click(logRows()[0]);
        await flush();
        expect(document.activeElement).toBe(deliveryHeading());
        act(() => { nav.current?.viewEam(uuid(3)); });
        await flush();
        expect(deliveryHeading()).toHaveTextContent('Medical, all hands.');
        expect(document.activeElement).toBe(deliveryHeading());
    });

    it('opening on a named message does not move focus on arrival', async () => {
        const outside = document.createElement('button');
        document.body.appendChild(outside);
        outside.focus();
        try {
            await show(uuid(2));
            expect(document.activeElement).toBe(outside);
        } finally {
            outside.remove();
        }
    });

    it('picking the message already open takes the reader to it, and pins a live one that opened by itself', async () => {
        server.threads[0].entry = { ...server.threads[0].entry, live: true };
        await show();
        expect(nav.current?.viewingEamId).toBeNull();
        fireEvent.click(logRows()[0]);
        await flush();
        expect(document.activeElement).toBe(deliveryHeading());
        expect(nav.current?.viewingEamId).toBe(uuid(1));
    });

    it('a picked row opens its whole thread in the panel: every line in order, who wrote each and when', async () => {
        server.threads[1].lines = [
            { id: 'l1', kind: 'send', rev: 1, body: 'Regroup on me at the pad. Bring medpens.', templateKey: null, sender: { id: 7, name: 'Kael Drexler' }, at: '2026-10-02T18:00:00.000Z' },
            { id: 'l2', kind: 'update', rev: 2, body: 'Pad 3, not pad 2.', templateKey: null, sender: { id: 9, name: 'Ada Voss' }, at: '2026-10-02T18:03:00.000Z' },
            { id: 'l3', kind: 'stand_down', rev: 3, body: 'Stood down.', templateKey: null, sender: { id: 9, name: 'Ada Voss' }, at: '2026-10-02T18:20:00.000Z' },
        ];
        await show();
        // The quiet panel reads no thread: only an open message does.
        expect(server.threadReads()).toBe(0);
        fireEvent.click(logRows()[1]);
        await flush();
        const panel = screen.getByTestId('eam-thread');
        expect(screen.getByTestId('eam-now-open').contains(panel)).toBe(true);
        const lines = within(panel).getAllByTestId('eam-thread-line');
        expect(lines.map((l) => l.dataset.kind)).toEqual(['send', 'update', 'stand_down']);
        expect(lines[0]).toHaveTextContent('Regroup on me at the pad. Bring medpens.');
        expect(lines[1]).toHaveTextContent('Pad 3, not pad 2.');
        expect(lines.map((l) => l.querySelector('[data-chip]')?.textContent)).toEqual(['Kael Drexler', 'Ada Voss', 'Ada Voss']);
        expect(lines[1].querySelector('time')).toHaveAttribute('dateTime', '2026-10-02T18:03:00.000Z');
        expect(lines[1].querySelector('time')).toHaveTextContent('18:03');
        expect(new URL(server.calls.find((c) => c.includes('eam_thread')) ?? '', 'http://x').searchParams.get('id')).toBe(uuid(2));
    });
});

describe('notices', () => {
    beforeEach(() => { h.perms = new Set([NOTICES]); });

    it('up now (newest posted first) with who sees it; the ones that came down under Past notices, the latest first', async () => {
        await show();
        const now = screen.getByTestId('notices-now');
        expect(within(now).getByRole('heading', { level: 2, name: 'Notices up now' })).toBeInTheDocument();
        expect(within(now).getAllByRole('heading', { level: 3 }).map((x) => x.textContent)).toEqual(['Storm season', 'New kits']);
        expect(within(now).getAllByRole('list', { name: 'Who sees it' })[0]).toHaveTextContent('MembersClients');
        // The heading names the list, so the count beside it is the bare number; a notice with no end says so.
        expect(now.textContent).not.toContain('2 up now');
        expect(now).toHaveTextContent(/^Notices up now2/);
        expect(within(now).getAllByRole('article')[1].querySelector('[data-notice-until]')).toHaveTextContent('No end');
        const past = screen.getByTestId('past-notices');
        const rows = within(past).getAllByRole('row').slice(1);
        expect(rows.map((r) => r.querySelector('[title]')?.getAttribute('title'))).toEqual(['Recruitment drive', 'Dispatch rota']);
        expect(rows[0]).toHaveTextContent('Jim Halloran');
        expect(rows[0]).toHaveTextContent('2026-09-29');
        expect(within(past).getByRole('navigation', { name: 'Past notice pages' })).toHaveTextContent('2 notices');
        // Below md: when it came down and who posted it, one line under the title; opened, nothing twice.
        expect(within(rows[0]).getByTestId('past-notice-phone-line')).toHaveTextContent('Came down 2026-09-29 · Jim Halloran');
        // The same ghost buttons as the notices up now.
        expect(within(rows[0]).getByRole('button', { name: 'Post again: Recruitment drive' }).className).toContain('bg-ghost');
        expect(within(rows[0]).getByRole('button', { name: 'Delete Recruitment drive' }).className).toContain('bg-ghost');
        fireEvent.click(within(rows[0]).getByRole('button', { name: 'Expand row' }));
        await flush();
        expect(within(past).getByTestId('past-notice-card')).toBeInTheDocument();
        expect(past.querySelector('dl')).toBeNull();
    });

    it('a cut read says so, once per window: the newest N up now, the last N to come down; a whole read says nothing', async () => {
        await show();
        expect(screen.queryByTestId('notices-up-cut')).toBeNull();
        expect(screen.queryByTestId('past-notices-cut')).toBeNull();
        cleanup();
        h.upMeta = { cap: 200, returned: 200, saturated: true, oldestIncludedAt: null };
        h.pastMeta = { cap: 100, returned: 100, saturated: true, oldestIncludedAt: null };
        await show();
        // Inside the card: the head's count says there are more ("2+"), its foot how many it shows.
        const now = screen.getByTestId('notices-now');
        expect(within(now).getByTestId('notices-up-cut')).toHaveTextContent(/^200 newest shown$/);
        expect(now).toHaveTextContent(/^Notices up now2\+/);
        expect(within(screen.getByTestId('past-notices')).getByTestId('past-notices-cut')).toHaveTextContent('The last 100 to come down');
    });

    it('a notice up a long time says how long on the desk, in the warn tone once it is stale; never on a home', async () => {
        h.announcements = [notice({ id: 'old1', title: 'Charter', publishDate: '2026-03-10T00:00:00Z' }), storm];
        await show();
        const rows = within(screen.getByTestId('notices-now')).getAllByRole('article');
        const old = rows.find((r) => r.textContent?.includes('Charter'));
        expect(old?.querySelector('[data-notice-age]')).toHaveTextContent(/^Up \d+ months$/);
        expect(old?.querySelector('[data-notice-age]')?.className).toContain('text-warn');
        // A notice posted this week carries no age.
        const fresh = rows.find((r) => r.textContent?.includes('Storm season'));
        expect(fresh?.querySelector('[data-notice-age]')).toBeNull();
    });

    it('nothing up says so', async () => {
        h.announcements = [drive];
        await show();
        expect(screen.getByTestId('notices-now-empty')).toHaveTextContent('No notice is up now.');
    });

    it('Edit opens the composer on that notice', async () => {
        await show();
        fireEvent.click(screen.getByRole('button', { name: 'Edit Storm season' }));
        expect(h.openNoticeModal).toHaveBeenCalledWith(storm);
    });

    it('Take down sends the whole notice with its expiry set to now through admin:update_announcement, and the toast\'s Undo puts the old expiry back', async () => {
        await show();
        fireEvent.click(screen.getByRole('button', { name: 'Take down New kits' }));
        await flush();
        expect(h.update).toHaveBeenCalledWith({ ...kits, expiryDate: new Date(NOW).toISOString() });
        expect(h.addToast).toHaveBeenCalledTimes(1);
        const [title, , , options] = h.addToast.mock.calls[0] as [string, unknown, string, { action: { label: string; onClick: () => void }; description: string }];
        expect(title).toBe('Notice taken down');
        expect(options.description).toContain('New kits');
        expect(options.action.label).toBe('Undo');
        act(() => { options.action.onClick(); });
        await flush();
        // Never came down before: Undo sends null (Never), never the moment it was taken down.
        expect(h.update).toHaveBeenLastCalledWith({ ...kits, expiryDate: null });
    });

    it('Undo puts back only the expiry, on the notice as it is now: an edit made meanwhile is kept; a deleted one is said, not written', async () => {
        await show();
        fireEvent.click(screen.getByRole('button', { name: 'Take down Storm season' }));
        await flush();
        const undo = (h.addToast.mock.calls[0] as [string, unknown, string, { action: { onClick: () => void } }])[3].action;
        const edited = { ...storm, title: 'Storm season (updated)', body: 'New words.', expiryDate: new Date(NOW).toISOString() };
        h.announcements = [kits, drive, edited, rota];
        await advance(15_000);
        act(() => { undo.onClick(); });
        await flush();
        expect(h.update).toHaveBeenLastCalledWith({ ...edited, expiryDate: storm.expiryDate });
        h.announcements = [kits, drive, rota];
        await advance(15_000);
        const writes = h.update.mock.calls.length;
        act(() => { undo.onClick(); });
        await flush();
        expect(h.update).toHaveBeenCalledTimes(writes);
        expect(screen.getByTestId('notice-refusal')).toHaveTextContent('“Storm season” was deleted, so it cannot be put back up.');
    });

    it('two writes never clear each other\'s busy state, and a Delete already out is not asked or sent again', async () => {
        let finishTake: () => void = () => undefined;
        h.update.mockImplementationOnce(() => new Promise<undefined>((resolve) => { finishTake = () => resolve(undefined); }));
        let finishDelete: () => void = () => undefined;
        h.remove.mockImplementationOnce(() => new Promise<undefined>((resolve) => { finishDelete = () => resolve(undefined); }));
        await show();
        fireEvent.click(screen.getByRole('button', { name: 'Take down Storm season' }));
        fireEvent.click(screen.getByRole('button', { name: 'Delete Dispatch rota' }));
        await flush();
        const del = screen.getByRole('button', { name: 'Delete Dispatch rota' });
        expect(del).toBeDisabled();
        fireEvent.click(del);
        await flush();
        expect(h.confirm).toHaveBeenCalledTimes(1);
        act(() => { finishTake(); });
        await flush();
        // The take-down finishing leaves the Delete still busy.
        expect(screen.getByRole('button', { name: 'Delete Dispatch rota' })).toBeDisabled();
        act(() => { finishDelete(); });
        await flush();
        expect(h.remove).toHaveBeenCalledTimes(1);
    });

    it('a refused take-down is said in the server\'s words, and no Undo is offered', async () => {
        h.update.mockRejectedValueOnce(new Error('Forbidden: Insufficient permissions. (ref: 9c)'));
        await show();
        fireEvent.click(screen.getByRole('button', { name: 'Take down Storm season' }));
        await flush();
        expect(screen.getByTestId('notice-refusal')).toHaveTextContent('“Storm season” is still up. Forbidden: Insufficient permissions.');
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('Post again opens the composer for a new notice from that one', async () => {
        await show();
        fireEvent.click(screen.getByRole('button', { name: 'Post again: Recruitment drive' }));
        expect(h.openNoticeModal).toHaveBeenCalledWith(drive, 'again');
    });

    it('Delete asks first and only a yes deletes; a refusal is said and the notice put back', async () => {
        h.confirm.mockResolvedValueOnce(false);
        await show();
        fireEvent.click(screen.getByRole('button', { name: 'Delete Dispatch rota' }));
        await flush();
        expect(h.confirm).toHaveBeenCalledTimes(1);
        expect(h.remove).not.toHaveBeenCalled();
        h.remove.mockRejectedValueOnce(new Error('Forbidden: Insufficient permissions. (ref: 9c)'));
        fireEvent.click(screen.getByRole('button', { name: 'Delete Dispatch rota' }));
        await flush();
        expect(h.remove).toHaveBeenCalledWith('past2');
        expect(h.setAnnouncements).toHaveBeenCalledTimes(1);
        expect(screen.getByTestId('notice-refusal')).toHaveTextContent('“Dispatch rota” was not deleted.');
    });

    it('Past notices page with the kit Pager, 25 a page by default', async () => {
        h.announcements = Array.from({ length: 30 }, (_, i) => notice({ id: `p${i}`, title: `Gone ${i}`, expiryDate: new Date(NOW - (i + 1) * 3_600_000).toISOString() }));
        await show();
        const past = screen.getByTestId('past-notices');
        expect(within(past).getAllByRole('row').slice(1)).toHaveLength(25);
        const pager = within(past).getByRole('navigation', { name: 'Past notice pages' });
        expect(pager).toHaveTextContent('Page 1 of 2');
        fireEvent.click(within(pager).getByRole('button', { name: /Older/ }));
        await flush();
        expect(within(past).getAllByRole('row').slice(1).map((r) => r.querySelector('[title]')?.getAttribute('title'))).toEqual(['Gone 25', 'Gone 26', 'Gone 27', 'Gone 28', 'Gone 29']);
    });
});
