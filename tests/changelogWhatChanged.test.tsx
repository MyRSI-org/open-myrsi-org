import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { RELEASE_KEY } from '../lib/version';
import type { ReleaseBriefing as Briefing, ReleaseNotice } from '../types';

const FMT = vi.hoisted(() => ({ fmt: Object.assign((iso?: string | null) => String(iso ?? ''), { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }) }));

// =============================================================================
// The changelog redesign: What changed for you moves out of the top of the page into the release that opened its line (16.0's in
// 16.0.0), and the timeline's For you row goes to it. It is never filtered. The page owns its landings (lib/help/landing.ts): the
// home card's See all and fold row and the release band's link draw every row, and once they (or the failure) are drawn the block
// comes to the top and its heading takes the focus; it waits five seconds at most and gives way to a reader who moves first. As
// the page opens: a notice's line, then a whole landing, then a version's anchor. A Client sees none and still takes the flag, so
// nothing stays held.
// =============================================================================

const h = vi.hoisted(() => ({
    briefing: null as Briefing | null,
    roleId: 2,
    refresh: vi.fn<() => Promise<void>>(),
    setActiveView: vi.fn(),
}));

vi.mock('../lib/changelog/releases', async (importOriginal) => ({ ...(await importOriginal<object>()), ...(await import('./fixtures/releaseHistory')) }));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({
        releaseBriefing: h.briefing, refreshReleaseBriefing: h.refresh, ackRelease: vi.fn(),
        platformIncidents: [], refreshPlatformNotices: vi.fn(async () => undefined), platformNotices: [],
    }),
}));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 7, roleId: h.roleId }, hasPermission: () => false }),
    useFormatDate: () => FMT.fmt,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { clientRoleId: 1, features: {} } }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ setActiveView: h.setActiveView, openMe: vi.fn(), viewMemberProfile: vi.fn(), viewRequestDetails: vi.fn(), openConsole: vi.fn(), openOperations: vi.fn() }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn() }) }));
vi.mock('../contexts/PersistentNotificationsContext', () => ({ usePersistentNotifications: () => ({ notifications: [] }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => vi.fn() }));
vi.mock('../services/apiService', () => ({ default: { getStateSubset: vi.fn(async () => ({ changelogCredits: [] })) } }));

const { default: ChangeLogView } = await import('../components/views/help/ChangeLogView');
const { landHelp, landWhatChangedWhole, takeWhatChangedWhole, takeHelpLanding } = await import('../lib/help/landing');

const notice = (id: string): ReleaseNotice => ({
    id, module: 'duty', title: `Title ${id}`, body: `Body ${id}`, link: null, linkLabel: null, owed: false, subject: null, writtenAt: '2026-10-01T00:00:00Z',
});
const SEVEN = Array.from({ length: 7 }, (_, i) => notice(`n${i}`));
const block = () => screen.queryByTestId('changelog-what-changed');
const heading = () => within(block() as HTMLElement).getByRole('heading', { level: 3 });
const rows = () => within(block() as HTMLElement).getAllByRole('listitem');
const forYouRow = () => document.querySelector('nav[data-release-rail="rail"] [data-timeline-kind="for-you"]') as HTMLElement | null;
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
const deferred = () => {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => { resolve = r; });
    return { promise, resolve };
};

const realScroll = Element.prototype.scrollIntoView;
let scrolled: ReturnType<typeof vi.fn>;
const scrolledTo = (el: Element) => scrolled.mock.contexts.includes(el);

beforeEach(() => {
    h.briefing = { version: '16.0', seen: false, notices: SEVEN };
    h.roleId = 2;
    h.refresh.mockReset();
    h.refresh.mockResolvedValue(undefined);
    h.setActiveView.mockClear();
    localStorage.clear();
    takeWhatChangedWhole();
    takeHelpLanding('changelog');
    window.history.replaceState(null, '', '/?view=changelog');
    scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled as unknown as typeof Element.prototype.scrollIntoView;
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
    Element.prototype.scrollIntoView = realScroll;
    window.history.replaceState(null, '', '/');
});

describe('where it lives', () => {
    it('in 16.0.0, after its header and before its first kind; the timeline\'s For you row goes to it', async () => {
        render(<ChangeLogView />);
        await flush();
        const release = document.querySelector('[data-release="16.0.0"]') as HTMLElement;
        expect(block()?.parentElement).toBe(release);
        expect(heading()).toHaveTextContent('What changed for you in v16.0');
        expect(rows()).toHaveLength(5);
        // Not at the top of the page any more: the newest release comes first.
        const newest = document.querySelector('[data-release]') as HTMLElement;
        expect(newest).not.toBe(release);
        expect(newest.compareDocumentPosition(block() as HTMLElement) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

        expect(forYouRow()).toHaveTextContent('For you7');
        expect(forYouRow()?.closest('li')?.parentElement?.closest('li')?.querySelector('a')?.getAttribute('data-timeline-node')).toBe('16.0.0');
        fireEvent.click(forYouRow() as HTMLElement);
        expect(document.activeElement).toBe(heading());
        expect(scrolledTo(heading())).toBe(true);
    });

    it('never filtered: a search, Module or Affects me leaves it whole, in its release\'s stub too', async () => {
        render(<ChangeLogView />);
        await flush();
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search the changelog' }), { target: { value: 'zzzzqqq' } });
        expect(rows()).toHaveLength(5);
        expect(document.querySelector('[data-release="16.0.0"] ul[data-change-type]')).toBeNull();
        expect(block()?.parentElement).toBe(document.querySelector('[data-release="16.0.0"]'));
        fireEvent.click(screen.getAllByRole('button', { name: /Affects me/ })[0]);
        expect(rows()).toHaveLength(5);
    });

    it('a failed read with nothing to show says so; the For you row stays, with no count', async () => {
        h.briefing = null;
        h.refresh.mockRejectedValueOnce(new Error('offline'));
        render(<ChangeLogView />);
        await flush();
        expect(within(block() as HTMLElement).getByRole('status')).toHaveTextContent("Couldn't load what changed for you");
        expect(forYouRow()?.textContent).toBe('For you');
    });

    it('a Client sees none (no read, no row) and still takes the flag', async () => {
        h.roleId = 1;
        landWhatChangedWhole();
        render(<ChangeLogView />);
        await flush();
        expect(block()).toBeNull();
        expect(forYouRow()).toBeNull();
        expect(h.refresh).not.toHaveBeenCalled();
        expect(takeWhatChangedWhole()).toBe(false);
    });
});

describe('the landings', () => {
    it('See all, its fold row or the band: every row, the block to the top, its heading focused; the Changelog tab later is five', async () => {
        landWhatChangedWhole();
        render(<ChangeLogView />);
        await flush();
        expect(rows()).toHaveLength(7);
        expect(document.activeElement).toBe(heading());
        expect(scrolledTo(heading())).toBe(true);
        expect(scrolled.mock.calls.find((_, i) => scrolled.mock.contexts[i] === heading())?.[0]).toEqual({ block: 'start' });
        cleanup();
        scrolled.mockClear();
        render(<ChangeLogView />);
        await flush();
        expect(rows()).toHaveLength(5);
        expect(scrolledTo(heading())).toBe(false);
    });

    it('the band pressed while the changelog is up: every row, then the same scroll and focus', async () => {
        render(<ChangeLogView />);
        await flush();
        expect(rows()).toHaveLength(5);
        expect(scrolled).not.toHaveBeenCalled();
        act(() => landWhatChangedWhole());
        expect(rows()).toHaveLength(7);
        expect(document.activeElement).toBe(heading());
        expect(scrolledTo(heading())).toBe(true);
        expect(takeWhatChangedWhole()).toBe(false);
    });

    it('it waits for the rows: a skeleton stands in the block, and the scroll comes once they are drawn', async () => {
        h.briefing = null;
        const read = deferred();
        h.refresh.mockReturnValueOnce(read.promise);
        landWhatChangedWhole();
        render(<ChangeLogView />);
        await flush();
        expect(within(block() as HTMLElement).getByRole('status', { name: 'What changed for you' })).toHaveAttribute('aria-busy', 'true');
        expect(scrolled).not.toHaveBeenCalled();
        h.briefing = { version: '16.0', seen: false, notices: SEVEN };
        read.resolve();
        await flush();
        expect(rows()).toHaveLength(7);
        expect(document.activeElement).toBe(heading());
        expect(scrolledTo(heading())).toBe(true);
    });

    it('it gives up after five seconds, and never yanks a reader who has moved on', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        h.briefing = null;
        const late = deferred();
        h.refresh.mockReturnValueOnce(late.promise);
        landWhatChangedWhole();
        render(<ChangeLogView />);
        await flush();
        act(() => { vi.advanceTimersByTime(5000); });
        expect(block()).toBeNull();
        h.briefing = { version: RELEASE_KEY, seen: false, notices: SEVEN };
        late.resolve();
        await flush();
        expect(rows()).toHaveLength(7);
        expect(scrolledTo(heading())).toBe(false);
        expect(document.activeElement).not.toBe(heading());
        cleanup();
        vi.useRealTimers();

        // The reader scrolls first.
        h.briefing = null;
        const slow = deferred();
        h.refresh.mockReturnValueOnce(slow.promise);
        landWhatChangedWhole();
        render(<ChangeLogView />);
        await flush();
        fireEvent.wheel(window);
        h.briefing = { version: RELEASE_KEY, seen: false, notices: SEVEN };
        slow.resolve();
        await flush();
        expect(rows()).toHaveLength(7);
        expect(scrolledTo(heading())).toBe(false);
    });
});

describe('precedence as the page opens: a notice\'s line, then the whole landing, then an anchor', () => {
    it('a line a notice named wins over the whole landing (the rows still all drawn)', async () => {
        landHelp('?view=changelog&line=help');
        landWhatChangedWhole();
        render(<ChangeLogView />);
        await flush();
        const line = document.querySelector('[data-release-line="help"]') as HTMLElement;
        expect(document.activeElement).toBe(line);
        expect(rows()).toHaveLength(7);
        expect(scrolledTo(heading())).toBe(false);
    });

    it('the whole landing wins over a version\'s anchor; an anchor alone is followed', async () => {
        window.history.replaceState(null, '', '/?view=changelog#v15.0.0');
        landWhatChangedWhole();
        render(<ChangeLogView />);
        await flush();
        expect(document.activeElement).toBe(heading());
        expect(scrolledTo(document.getElementById('v15.0.0') as HTMLElement)).toBe(false);
        cleanup();

        render(<ChangeLogView />);
        await flush();
        expect(document.activeElement).toBe(document.getElementById('v15.0.0'));
    });
});
