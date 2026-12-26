import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within, fireEvent, cleanup, act } from '@testing-library/react';
import type { PlatformNotice, ReleaseBriefing as Briefing, ReleaseNotice } from '../types';
import { KIND_SPEC } from '../lib/platformNotices';

const FMT = vi.hoisted(() => ({ fmt: Object.assign((iso?: string | null) => String(iso ?? ''), { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }) }));

// =============================================================================
// The two ways back to what changed for you, after the card or instead of it.
//   1. the changelog's "What changed for you in v16.0" section (components/views/help/WhatChangedForYou.tsx): inside
//      the release that opened its line (16.0.0), after its header and before its first kind of change; an h3 under
//      the release's h2; read through refreshReleaseBriefing() when the changelog opens; every row (no cap), the
//      first five drawn and "Show all N" opening the rest in place, every row drawn when the card's See all or fold
//      row or the band's link lands on it; the card's own row renderer and gated links; seen or not; absent when
//      there is nothing; "Couldn't load what changed for you." + Try again on a failed read with nothing to show;
//      nothing at all — not even the read — for a Client.
//   2. the release band's "See what changed for you" (components/ui/PlatformNoticeSlot.tsx): only
//      while this tab holds a briefing with rows (before the ack and after it), never for a Client;
//      it opens the changelog.
// Neither ever acknowledges the release.
// =============================================================================

const h = vi.hoisted(() => ({
    briefing: null as Briefing | null,
    roleId: 2,
    clientRoleId: 1 as number | null,
    perms: new Set<string>(),
    refresh: vi.fn<() => Promise<void>>(),
    ackRelease: vi.fn(async () => undefined),
    setActiveView: vi.fn(),
    platformNotices: [] as PlatformNotice[],
}));

vi.mock('../lib/changelog/releases', async (importOriginal) => ({ ...(await importOriginal<object>()), ...(await import('./fixtures/releaseHistory')) }));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({
        releaseBriefing: h.briefing, refreshReleaseBriefing: h.refresh, ackRelease: h.ackRelease,
        platformIncidents: [], refreshPlatformNotices: vi.fn(async () => undefined), platformNotices: h.platformNotices,
    }),
}));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 7, roleId: h.roleId }, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => FMT.fmt,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { clientRoleId: h.clientRoleId, features: {} } }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ setActiveView: h.setActiveView, openMe: vi.fn(), viewMemberProfile: vi.fn(), viewRequestDetails: vi.fn() }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn() }) }));
vi.mock('../contexts/PersistentNotificationsContext', () => ({ usePersistentNotifications: () => ({ notifications: [] }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => vi.fn() }));

const { default: ChangeLogView } = await import('../components/views/help/ChangeLogView');
const { default: PlatformNoticeSlot } = await import('../components/ui/PlatformNoticeSlot');
const { landWhatChangedWhole, takeWhatChangedWhole } = await import('../lib/help/landing');

const notice = (id: string, over: Partial<ReleaseNotice> = {}): ReleaseNotice => ({
    id, module: 'duty', title: `Title ${id}`, body: `Body ${id}`, link: null, linkLabel: null, owed: false, subject: null,
    writtenAt: '2026-10-01T00:00:00Z', ...over,
});
const SEVEN = Array.from({ length: 7 }, (_, i) => notice(`n${i}`));
const section = () => screen.queryByTestId('changelog-what-changed');
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

beforeEach(() => {
    h.briefing = { version: '16.0', seen: false, notices: SEVEN };
    h.roleId = 2;
    h.clientRoleId = 1;
    h.perms = new Set(['user:toggle_duty']);
    h.refresh.mockReset();
    h.refresh.mockResolvedValue(undefined);
    h.ackRelease.mockClear();
    h.setActiveView.mockClear();
    h.platformNotices = [];
    localStorage.clear();
    takeWhatChangedWhole();
});
afterEach(cleanup);

describe('the changelog\'s "What changed for you"', () => {
    it('in 16.0.0, read once when it opens, every row (no cap) — and reading acknowledges nothing', async () => {
        render(<ChangeLogView />);
        await flush();
        expect(h.refresh).toHaveBeenCalledTimes(1);
        const list = section() as HTMLElement;
        expect(within(list).getByRole('heading', { level: 3, name: 'What changed for you in v16.0' })).toBeInTheDocument();
        fireEvent.click(within(list).getByRole('button', { name: 'Show all 7' }));
        expect(within(list).getAllByRole('listitem')).toHaveLength(7);
        // In the release that opened its line, after its header and before its first kind of change.
        const release = document.querySelector('[data-release="16.0.0"]') as HTMLElement;
        expect(list.parentElement).toBe(release);
        const firstKind = release.querySelector(':scope > [data-change-group]') as HTMLElement;
        expect(list.compareDocumentPosition(firstKind) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(release.querySelector(':scope > header')?.compareDocumentPosition(list)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
        expect(h.ackRelease).not.toHaveBeenCalled();
    });

    it('a long list draws its first five, and "Show all N" opens the rest in place', async () => {
        render(<ChangeLogView />);
        await flush();
        const list = section() as HTMLElement;
        const rows = () => within(list).getAllByRole('listitem').map((li) => li.textContent ?? '');
        expect(rows()).toHaveLength(5);
        expect(rows().join(' ')).toContain('Title n4');
        expect(rows().join(' ')).not.toContain('Title n5');
        const more = within(list).getByRole('button', { name: 'Show all 7' });
        expect(more).toHaveAttribute('aria-expanded', 'false');
        fireEvent.click(more);
        expect(rows()).toHaveLength(7);
        expect(rows().join(' ')).toContain('Title n6');
        // The same button, so the focus stays where the reader is; it folds them again.
        expect(more).toHaveAttribute('aria-expanded', 'true');
        expect(more).toHaveTextContent('Show fewer');
        fireEvent.click(more);
        expect(rows()).toHaveLength(5);
    });

    it('landed on from the home card\'s See all or its fold row: every row drawn, once; the next visit draws five', async () => {
        landWhatChangedWhole();
        render(<ChangeLogView />);
        await flush();
        const list = section() as HTMLElement;
        expect(within(list).getAllByRole('listitem')).toHaveLength(7);
        expect(within(list).getAllByRole('listitem').map((li) => li.textContent ?? '').join(' ')).toContain('Title n6');
        const fewer = within(list).getByRole('button', { name: 'Show fewer' });
        expect(fewer).toHaveAttribute('aria-expanded', 'true');
        fireEvent.click(fewer);
        expect(within(list).getAllByRole('listitem')).toHaveLength(5);
        cleanup();
        // Taken as the page opened: the Changelog tab later is the five.
        render(<ChangeLogView />);
        await flush();
        expect(within(section() as HTMLElement).getAllByRole('listitem')).toHaveLength(5);
        expect(h.ackRelease).not.toHaveBeenCalled();
    });

    it('five or fewer: every row, and no "Show all"', async () => {
        h.briefing = { version: '16.0', seen: false, notices: SEVEN.slice(0, 5) };
        render(<ChangeLogView />);
        await flush();
        expect(within(section() as HTMLElement).getAllByRole('listitem')).toHaveLength(5);
        expect(within(section() as HTMLElement).queryByRole('button', { name: /^Show / })).toBeNull();
    });

    it('after the ack the rows are still there to read', async () => {
        h.briefing = { version: '16.0', seen: true, notices: [notice('a'), notice('b')] };
        render(<ChangeLogView />);
        await flush();
        expect(within(section() as HTMLElement).getAllByRole('listitem')).toHaveLength(2);
    });

    it('a row\'s link only where the viewer can open it; following it acknowledges nothing', async () => {
        h.briefing = { version: '16.0', seen: false, notices: [notice('d', { module: 'dispatch', link: 'dispatch', linkLabel: 'Have a look →' }), notice('a', { link: 'admin', linkLabel: 'Have a look →' })] };
        h.perms = new Set(['request:dispatch']);
        render(<ChangeLogView />);
        await flush();
        const [dispatch, admin] = within(section() as HTMLElement).getAllByRole('listitem');
        expect(within(admin).queryByRole('button')).toBeNull();
        fireEvent.click(within(dispatch).getByRole('button', { name: 'Have a look →' }));
        expect(h.setActiveView).toHaveBeenCalledWith('dispatch');
        expect(h.ackRelease).not.toHaveBeenCalled();
    });

    it('absent when there is nothing for this viewer', async () => {
        h.briefing = { version: '16.0', seen: false, notices: [] };
        render(<ChangeLogView />);
        await flush();
        expect(section()).toBeNull();
    });

    it('a failed read with nothing to show says so, and Try again reads again', async () => {
        h.briefing = null;
        h.refresh.mockRejectedValueOnce(new Error('offline'));
        render(<ChangeLogView />);
        await flush();
        // The kit's failed read (role status), its words and Try again as before.
        const alert = within(section() as HTMLElement).getByRole('status');
        expect(alert).toHaveTextContent("Couldn't load what changed for you.");
        expect(within(section() as HTMLElement).getByRole('heading', { level: 3 })).toHaveTextContent(/^What changed for you in v\d+\.\d+$/);
        fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
        await flush();
        expect(h.refresh).toHaveBeenCalledTimes(2);
        expect(section()).toBeNull();
    });

    it('a failed re-read over rows already held keeps the rows', async () => {
        h.refresh.mockRejectedValueOnce(new Error('offline'));
        render(<ChangeLogView />);
        await flush();
        expect(within(section() as HTMLElement).getAllByRole('listitem')).toHaveLength(5);
        expect(within(section() as HTMLElement).getByRole('button', { name: 'Show all 7' })).toBeInTheDocument();
        expect(within(section() as HTMLElement).queryByRole('status')).toBeNull();
    });

    it('nothing at all for a Client — no section, and not even the read', async () => {
        h.roleId = 1;
        render(<ChangeLogView />);
        await flush();
        expect(section()).toBeNull();
        expect(h.refresh).not.toHaveBeenCalled();
    });
});

describe('the release band\'s way in', () => {
    const release = (): PlatformNotice => ({
        id: 'rel', kind: 'release', title: 'v16.0 is live', content: '', type: KIND_SPEC.release.legacyType, audience: 'members',
        createdAt: '2026-10-04T10:00:00Z', expiresAt: null, component: 'platform', stillWorks: 'Everything.',
        startsAt: null, endsAt: null, policyPath: null, updatedAt: '2026-10-04T10:00:00Z',
    });
    const NOW = Date.parse('2026-10-04T12:00:00Z');
    const opener = () => screen.queryByRole('button', { name: /See what changed for you/ });

    it('with a briefing to read: "See what changed for you" opens the changelog, and acknowledges nothing', () => {
        h.platformNotices = [release()];
        render(<PlatformNoticeSlot now={NOW} />);
        fireEvent.click(opener() as HTMLElement);
        expect(h.setActiveView).toHaveBeenCalledWith('changelog');
        expect(h.ackRelease).not.toHaveBeenCalled();
    });

    it('it opens the changelog\'s list with every row drawn', async () => {
        h.platformNotices = [release()];
        render(<PlatformNoticeSlot now={NOW} />);
        fireEvent.click(opener() as HTMLElement);
        cleanup();
        render(<ChangeLogView />);
        await flush();
        expect(within(section() as HTMLElement).getAllByRole('listitem')).toHaveLength(7);
    });

    it('on the changelog already (the band shows there too): the list opens whole where it stands, and nothing is left held', async () => {
        h.platformNotices = [release()];
        render(<><PlatformNoticeSlot now={NOW} /><ChangeLogView /></>);
        await flush();
        expect(within(section() as HTMLElement).getAllByRole('listitem')).toHaveLength(5);
        fireEvent.click(opener() as HTMLElement);
        expect(within(section() as HTMLElement).getAllByRole('listitem')).toHaveLength(7);
        expect(h.setActiveView).toHaveBeenCalledWith('changelog');
        cleanup();
        render(<ChangeLogView />);
        await flush();
        expect(within(section() as HTMLElement).getAllByRole('listitem')).toHaveLength(5);
    });

    it('after the ack it still leads there (the rows are still the viewer\'s to read)', () => {
        h.platformNotices = [release()];
        h.briefing = { version: '16.0', seen: true, notices: [notice('a')] };
        render(<PlatformNoticeSlot now={NOW} />);
        expect(opener()).toBeInTheDocument();
    });

    it.each([
        ['no briefing loaded', () => { h.briefing = null; }],
        ['an empty briefing', () => { h.briefing = { version: '16.0', seen: false, notices: [] }; }],
        ['a Client, whatever the slice holds', () => { h.roleId = 1; }],
        ['a Client role that cannot be placed', () => { h.clientRoleId = null; }],
    ])('%s: no way in — the band offers Dismiss alone', (_label, arrange) => {
        arrange();
        h.platformNotices = [release()];
        render(<PlatformNoticeSlot now={NOW} />);
        expect(opener()).toBeNull();
        expect(screen.getByRole('button', { name: 'Dismiss' })).toBeInTheDocument();
    });
});
