import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const FMT = vi.hoisted(() => ({ fmt: Object.assign((iso?: string | null) => String(iso ?? ''), { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }) }));
import { render, screen, within, fireEvent, act, cleanup } from '@testing-library/react';
import { KIND_SPEC, NOTICE_STORAGE_KEY, noticeAckKey, noticeDismissKey, type PlatformNoticeKind } from '../lib/platformNotices';
import type { PlatformNotice as Notice } from '../types';

// =============================================================================
// The tenant's one top slot. The slot draws the projection the server already filtered; what is its own, and pinned
// here on the REAL kit band.
//   - the order (SLOT_ORDER: incident, degraded, policy, maintenance, resolved, release) and billing never in it;
//   - two bands, then "{n} more notices from MyRSI" (a disclosure that hands focus to the first band it reveals);
//   - the region's name, "Notices from MyRSI";
//   - what this browser remembers, of ONE version (`id:updatedAt`): an edited notice shows again, an edited policy
//     asks again; incident and degraded are never hidden by anything stored; storage that throws costs the memory,
//     never the band; a dismissal in another tab holds here.
//   - this tab's own clock retires what has ended (a closed maintenance window, an expiry) — it never shows more;
//   - the release band offers Dismiss alone while this viewer has no briefing to read (the link itself is pinned in
//     tests/releaseBriefingReread.test.tsx); a policy's terms link is the APEX url (the legal pages are served there
//     only).
// =============================================================================

const h = vi.hoisted(() => ({ notices: [] as unknown[] }));

vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ platformNotices: h.notices, releaseBriefing: null }) }));
vi.mock('../contexts/AuthContext', () => ({
    useFormatDate: () => FMT.fmt,
    useAuth: () => ({ currentUser: { id: 7, roleId: 2 } }),
}));
// The release band's way into the viewer's briefing asks who the viewer is and where to go.
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { clientRoleId: 1 } }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: vi.fn() }) }));

const { default: PlatformNoticeSlot, NOTICE_BANDS_SHOWN } = await import('../components/ui/PlatformNoticeSlot');

const NOW = Date.parse('2026-10-04T12:00:00Z');
const at = (iso: string) => iso;

const notice = (kind: PlatformNoticeKind, over: Partial<Notice> = {}): Notice => ({
    id: `n-${kind}`, kind, title: `The ${kind} title`, content: '', type: KIND_SPEC[kind].legacyType, audience: 'members',
    createdAt: '2026-10-04T10:00:00Z', expiresAt: null, component: 'voice', stillWorks: `What still works on the ${kind}.`,
    startsAt: null, endsAt: null, policyPath: null, updatedAt: '2026-10-04T10:00:00Z', ...over,
});
const N = {
    incident: () => notice('incident', { startsAt: at('2026-10-04T10:40:00Z') }),
    degraded: () => notice('degraded', { component: 'catalogue' }),
    policy: () => notice('policy', { component: 'platform', startsAt: at('2026-10-14T00:00:00Z'), policyPath: '/privacy', content: 'Ninety days becomes thirty.' }),
    maintenance: () => notice('maintenance', { component: 'database', startsAt: at('2026-10-04T18:00:00Z'), endsAt: at('2026-10-04T18:40:00Z'), expiresAt: at('2026-10-04T18:40:00Z') }),
    resolved: () => notice('resolved', { startsAt: at('2026-10-04T08:00:00Z'), endsAt: at('2026-10-04T10:14:00Z'), expiresAt: at('2026-10-05T10:14:00Z') }),
    release: () => notice('release', { component: 'platform' }),
    billing: () => notice('billing', { component: null, audience: 'portal' }),
};

const slot = () => screen.queryByRole('region', { name: 'Notices from MyRSI' });
const kinds = () => Array.from(document.querySelectorAll('[data-platform-notice]')).map((el) => el.getAttribute('data-platform-notice'));
const band = (kind: PlatformNoticeKind) => document.querySelector<HTMLElement>(`[data-platform-notice="${kind}"]`);
const stored = (): string[] => JSON.parse(localStorage.getItem(NOTICE_STORAGE_KEY) ?? '[]') as string[];
const mount = () => render(<PlatformNoticeSlot now={NOW} />);

beforeEach(() => {
    h.notices = [];
    localStorage.clear();
});
afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    localStorage.clear();
});

describe('the slot — order, overflow and its name', () => {
    it('nothing delivered: no region at all (never an empty landmark)', () => {
        mount();
        expect(slot()).toBeNull();
    });

    it('draws in SLOT_ORDER whatever order the server sent, two bands, then "{n} more notices from MyRSI"; billing never', () => {
        h.notices = [N.release(), N.billing(), N.maintenance(), N.incident(), N.resolved(), N.policy(), N.degraded()];
        mount();
        expect(slot()).not.toBeNull();
        expect(NOTICE_BANDS_SHOWN).toBe(2);
        expect(kinds()).toEqual(['incident', 'degraded']);
        const more = screen.getByRole('button', { name: '4 more notices from MyRSI' });
        expect(more).toHaveAttribute('aria-expanded', 'false');
        fireEvent.click(more);
        expect(kinds()).toEqual(['incident', 'degraded', 'policy', 'maintenance', 'resolved', 'release']);
        expect(screen.queryByRole('button', { name: /more notices? from MyRSI/ })).toBeNull();
        // The disclosure hands focus to the first band it revealed, never to <body>.
        expect(document.activeElement).toBe(band('policy'));
    });

    it('one behind the fold says so in the singular', () => {
        h.notices = [N.incident(), N.degraded(), N.release()];
        mount();
        expect(screen.getByRole('button', { name: '1 more notice from MyRSI' })).toBeInTheDocument();
    });

    it('the "more" row sits in the bands\' own measure, so on a wide screen it starts where their words do', () => {
        // The classes that place a row's words across the page: a max width and the auto margins that centre it (the
        // tests/topStackMeasure.test.tsx idiom). The tint runs the full width; the disclosure does not.
        const measureOf = (el: Element | null): string[] =>
            [...(el?.classList ?? [])].filter((c) => /^(?:[a-z0-9[\]-]+:)*(?:max-w-\S+|mx-auto|ml-auto|mr-auto)$/.test(c)).sort();
        h.notices = [N.incident(), N.degraded(), N.release()];
        mount();
        const bandRow = document.querySelector('[data-platform-notice] > div:not([data-tape])');
        const more = screen.getByRole('button', { name: '1 more notice from MyRSI' });
        const moreRow = more.parentElement;
        expect(measureOf(bandRow)).toContain('mx-auto');
        expect(measureOf(moreRow)).toEqual(measureOf(bandRow));
        // The tint is the full-width row around it, never inside the measure.
        expect(moreRow?.parentElement).toHaveClass('bg-platform-soft');
        expect(measureOf(moreRow?.parentElement ?? null)).toEqual([]);
    });

    it('newest first within a kind', () => {
        h.notices = [
            notice('incident', { id: 'old', updatedAt: '2026-10-04T09:00:00Z', title: 'Older' }),
            notice('incident', { id: 'new', updatedAt: '2026-10-04T11:00:00Z', title: 'Newer' }),
        ];
        mount();
        const titles = Array.from(document.querySelectorAll('[data-platform-notice] [id]')).map((el) => el.textContent);
        expect(titles).toEqual(['Newer', 'Older']);
    });

    it('every band is the strip variant of the kit band, with the MYRSI mark', () => {
        h.notices = [N.incident(), N.maintenance()];
        mount();
        for (const el of document.querySelectorAll('[data-platform-notice]')) {
            expect(el.className).toContain('border-b');
            expect(el.className).not.toContain('rounded');
            expect(el.querySelector('[data-voice="platform"]')).not.toBeNull();
        }
    });
});

describe('what this browser remembers — one version at a time', () => {
    it('Dismiss hides a one-tap notice and stores `id:updatedAt`; the same notice EDITED shows again', () => {
        h.notices = [N.maintenance()];
        const view = mount();
        fireEvent.click(within(band('maintenance') as HTMLElement).getByRole('button', { name: 'Dismiss' }));
        expect(band('maintenance')).toBeNull();
        expect(slot()).toBeNull();
        expect(stored()).toEqual([noticeDismissKey(N.maintenance())]);
        expect(stored()).toEqual(['n-maintenance:2026-10-04T10:00:00Z']);
        // The operator edits it: a new version, so it shows again.
        h.notices = [N.maintenance()].map((n) => ({ ...n, updatedAt: '2026-10-04T11:30:00Z' }));
        view.rerender(<PlatformNoticeSlot now={NOW} />);
        expect(band('maintenance')).not.toBeNull();
    });

    it('a stored dismissal of this version is honoured at mount', () => {
        localStorage.setItem(NOTICE_STORAGE_KEY, JSON.stringify([noticeDismissKey(N.release())]));
        h.notices = [N.release(), N.resolved()];
        mount();
        expect(kinds()).toEqual(['resolved']);
    });

    it('incident and degraded are NEVER hidden by anything stored, and offer no Dismiss', () => {
        const keys = [N.incident(), N.degraded()].flatMap((n) => [noticeDismissKey(n), noticeAckKey(n), n.id]);
        localStorage.setItem(NOTICE_STORAGE_KEY, JSON.stringify(keys));
        h.notices = [N.incident(), N.degraded()];
        mount();
        expect(kinds()).toEqual(['incident', 'degraded']);
        for (const kind of ['incident', 'degraded'] as const) {
            const b = band(kind) as HTMLElement;
            expect(within(b).queryByRole('button', { name: 'Dismiss' })).toBeNull();
            expect(within(b).getByText('Until resolved')).toBeInTheDocument();
        }
    });

    it('a policy stays until Acknowledge, stores `ack:id:updatedAt`, and an edited policy asks again', () => {
        h.notices = [N.policy()];
        const view = mount();
        const b = band('policy') as HTMLElement;
        expect(within(b).queryByRole('button', { name: 'Dismiss' })).toBeNull();
        fireEvent.click(within(b).getByRole('button', { name: 'Acknowledge' }));
        expect(band('policy')).toBeNull();
        expect(stored()).toEqual([noticeAckKey(N.policy())]);
        // A dismissal key of a policy hides nothing: only its acknowledgement does.
        localStorage.setItem(NOTICE_STORAGE_KEY, JSON.stringify([noticeDismissKey(N.policy())]));
        view.unmount();
        mount();
        expect(band('policy')).not.toBeNull();
        cleanup();
        localStorage.setItem(NOTICE_STORAGE_KEY, JSON.stringify([noticeAckKey(N.policy())]));
        h.notices = [{ ...N.policy(), updatedAt: '2026-10-04T11:45:00Z' }];
        mount();
        expect(band('policy')).not.toBeNull();
    });

    it('the stored set is pruned to the versions delivered now (it cannot grow without bound)', () => {
        localStorage.setItem(NOTICE_STORAGE_KEY, JSON.stringify(['gone:2026-01-01T00:00:00Z', 'legacy-plain-id', noticeDismissKey(N.resolved())]));
        h.notices = [N.resolved(), N.release()];
        mount();
        fireEvent.click(within(band('release') as HTMLElement).getByRole('button', { name: 'Dismiss' }));
        expect(stored().sort()).toEqual([noticeDismissKey(N.release()), noticeDismissKey(N.resolved())].sort());
    });

    it('storage that throws costs the memory, never the band: it renders, and Dismiss still holds in this tab', () => {
        vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
        h.notices = [N.incident(), N.release()];
        mount();
        expect(kinds()).toEqual(['incident', 'release']);
        fireEvent.click(within(band('release') as HTMLElement).getByRole('button', { name: 'Dismiss' }));
        expect(kinds()).toEqual(['incident']);
    });

    it('a dismissal made in another tab of this browser holds here too', () => {
        h.notices = [N.release(), N.resolved()];
        mount();
        expect(kinds()).toEqual(['resolved', 'release']);
        localStorage.setItem(NOTICE_STORAGE_KEY, JSON.stringify([noticeDismissKey(N.release())]));
        act(() => { window.dispatchEvent(new StorageEvent('storage', { key: NOTICE_STORAGE_KEY })); });
        expect(kinds()).toEqual(['resolved']);
    });

    it('dismissing a band hands focus to the band that takes its place', () => {
        h.notices = [N.maintenance(), N.resolved(), N.release()];
        mount();
        fireEvent.click(within(band('maintenance') as HTMLElement).getByRole('button', { name: 'Dismiss' }));
        expect(document.activeElement).toBe(band('resolved'));
    });

    it.each([
        ['Dismiss', 'maintenance'],
        ['Acknowledge', 'policy'],
    ] as const)('%s on the LAST band hands focus to the page\'s main content, made focusable for that hand-over only', (control, kind) => {
        h.notices = [N[kind]()];
        render(<><PlatformNoticeSlot now={NOW} /><main data-testid="main"><button type="button">A control in the page</button></main></>);
        const main = screen.getByTestId('main');
        const button = within(band(kind) as HTMLElement).getByRole('button', { name: control });
        button.focus();
        fireEvent.click(button);
        expect(slot()).toBeNull();
        // Never dropped to <body>: the member carries on from the page, not from the top of it.
        expect(document.activeElement).toBe(main);
        expect(main).toHaveAttribute('tabindex', '-1');
        // …and only for that hand-over: once focus moves on, <main> is no tab stop and no click target for focus.
        act(() => { screen.getByRole('button', { name: 'A control in the page' }).focus(); });
        expect(main).not.toHaveAttribute('tabindex');
    });

    it('a member whose focus is elsewhere keeps it: only a focus that fell to <body> is handed on', () => {
        // A pointer on Dismiss need not move focus (Safari does not focus a clicked button): the member stays where they are.
        h.notices = [N.maintenance()];
        render(<><PlatformNoticeSlot now={NOW} /><main data-testid="main"><input aria-label="Search" /></main></>);
        const search = screen.getByRole('textbox', { name: 'Search' });
        search.focus();
        fireEvent.click(within(band('maintenance') as HTMLElement).getByRole('button', { name: 'Dismiss' }));
        expect(slot()).toBeNull();
        expect(document.activeElement).toBe(search);
        expect(screen.getByTestId('main')).not.toHaveAttribute('tabindex');
    });

    it('a <main> that already owns a tabindex keeps it', () => {
        h.notices = [N.release()];
        render(<><PlatformNoticeSlot now={NOW} /><main data-testid="main" tabIndex={0}><button type="button">Elsewhere</button></main></>);
        const button = within(band('release') as HTMLElement).getByRole('button', { name: 'Dismiss' });
        button.focus();
        fireEvent.click(button);
        const main = screen.getByTestId('main');
        expect(document.activeElement).toBe(main);
        act(() => { screen.getByRole('button', { name: 'Elsewhere' }).focus(); });
        expect(main).toHaveAttribute('tabindex', '0');
    });

    it('a write under another key (the old banner kept its own) changes nothing here: a dismissal here holds', () => {
        const OTHER_KEY = 'platform_notices_dismissed';
        expect(NOTICE_STORAGE_KEY).not.toBe(OTHER_KEY);
        h.notices = [N.maintenance(), N.resolved()];
        mount();
        fireEvent.click(within(band('maintenance') as HTMLElement).getByRole('button', { name: 'Dismiss' }));
        expect(kinds()).toEqual(['resolved']);
        // The old banner pruned its own key to bare delivered ids on any dismiss in its tab.
        localStorage.setItem(OTHER_KEY, JSON.stringify(['some-old-notice']));
        act(() => { window.dispatchEvent(new StorageEvent('storage', { key: OTHER_KEY })); });
        expect(kinds()).toEqual(['resolved']);
        expect(stored()).toEqual([noticeDismissKey(N.maintenance())]);
    });
});

describe('this tab\'s clock only ever retires', () => {
    it('a maintenance window that has closed, and a notice past its expiry, are not drawn', () => {
        h.notices = [
            notice('maintenance', { id: 'closed', startsAt: '2026-10-04T09:00:00Z', endsAt: '2026-10-04T11:00:00Z', expiresAt: null }),
            notice('resolved', { id: 'expired', startsAt: '2026-10-03T08:00:00Z', endsAt: '2026-10-03T09:00:00Z', expiresAt: '2026-10-04T09:00:00Z' }),
            N.incident(),
        ];
        mount();
        expect(kinds()).toEqual(['incident']);
    });

    it('a date it cannot read leaves the server\'s answer standing', () => {
        h.notices = [notice('release', { expiresAt: 'not a date' })];
        mount();
        expect(kinds()).toEqual(['release']);
    });

    it('a row that is not a notice at all is skipped, never thrown on', () => {
        h.notices = [null, 'x', { title: 'no id' }, N.incident()];
        mount();
        expect(kinds()).toEqual(['incident']);
    });
});

describe('the release and the policy', () => {
    it('the release band offers Dismiss alone when the viewer has no briefing to read', () => {
        h.notices = [N.release()];
        mount();
        const b = band('release') as HTMLElement;
        expect(within(b).getByRole('button', { name: 'Dismiss' })).toBeInTheDocument();
        expect(within(b).queryByText(/See what changed for you/)).toBeNull();
    });
});
