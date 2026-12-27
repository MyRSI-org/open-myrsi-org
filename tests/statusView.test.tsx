import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup, within } from '@testing-library/react';
import { capabilityStatusOf, type CapabilityFacts, type CapabilityStatus } from '../lib/capabilityStatus';
import type { PlatformNotice as Notice } from '../types';
import { KIND_SPEC, type PlatformNoticeKind } from '../lib/platformNotices';
import { expectPageScrolls } from './helpers/pageScroll';

// =============================================================================
// What's working, and the platform band's way to it. The page draws the five rows the server projected, the state word and the
// sentence in the reader's zone; a failed re-read says so and keeps the last answer with its time; it re-reads every minute
// while the tab is visible and not while hidden. The incident and degraded bands point here, never a Client's; a viewer the
// Admin console's What's working opens for is pointed there instead.
// =============================================================================

const h = vi.hoisted(() => ({
    notices: [] as unknown[], user: { id: 7, roleId: 2 } as { id: number; roleId: number; permissions?: string[] }, go: [] as string[],
    fmt: Object.assign((iso?: string | null) => String(iso ?? ''), { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
vi.mock('../contexts/AuthContext', () => ({
    useFormatDate: () => h.fmt,
    useAuth: () => ({ currentUser: h.user }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ platformNotices: h.notices, releaseBriefing: null, platformIncidents: [], refreshPlatformNotices: async () => undefined }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { clientRoleId: 1 } }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ setActiveView: (v: string) => { h.go.push(v); }, openConsole: (p: string) => { h.go.push(`admin:${p}`); } }),
}));

const { default: StatusView } = await import('../components/views/status/StatusView');
const { default: PlatformNoticeSlot } = await import('../components/ui/PlatformNoticeSlot');

const CHECKED = '2026-11-21T09:00:00.000Z';
const NOW = Date.parse(CHECKED) + 40_000;
const facts = (over: Partial<CapabilityFacts> = {}): CapabilityFacts => ({
    checkedAt: CHECKED,
    livekit: { state: 'unavailable', lastLiveAt: '2026-11-21T08:48:00.000Z' },
    discord: { state: 'read', on: false, seen: false, heartbeatAt: null, nets: 0 },
    starComms: { state: 'read', nets: 0 },
    eam: { pushConfigured: true, route: 'not_set', audience: 'read', unreachable: 3 },
    database: { down: false, since: null },
    notices: [],
    ...over,
});
const answer = (viewer = { sender: false, admin: false }, over: Partial<CapabilityFacts> = {}): CapabilityStatus => capabilityStatusOf(facts(over), viewer);
const flush = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve(); }); };
const rowEl = (key: string) => document.querySelector<HTMLElement>(`[data-capability="${key}"]`)!;

beforeEach(() => {
    h.notices = [];
    h.user = { id: 7, roleId: 2 };
    h.go = [];
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe("What's working", () => {
    it('scrolls the width of the page, its column centred inside on the one module cap and the house gutter', async () => {
        const { container } = render(<StatusView read={async () => answer()} now={NOW} />);
        await flush();
        const scroll = expectPageScrolls(container, rowEl('presence'));
        expect(scroll.firstElementChild).toHaveAttribute('data-page-body', 'default');
        expect(scroll.firstElementChild).toHaveClass('mx-auto', 'max-w-[1480px]', 'px-4', 'md:px-8');
    });

    it('draws the five rows, each its state and what it means tonight, under a header in the accent', async () => {
        render(<StatusView read={async () => answer()} now={NOW} />);
        await flush();
        expect(document.querySelectorAll('[data-capability]')).toHaveLength(5);
        expect(within(rowEl('presence')).getByText("Seeing who's on a net")).toBeTruthy();
        expect(rowEl('presence').querySelector('[data-state]')!.textContent).toBe('FROZEN');
        expect(rowEl('presence').textContent).toContain('Numbers are from 08:48 and will not move.');
        expect(rowEl('voice').querySelector('[data-state]')!.textContent).toBe('COULD NOT CHECK');
        const heading = screen.getByRole('heading', { name: "What's working right now" });
        expect(heading.className).toContain('text-accent');
        expect(document.querySelector('[data-checked]')!.textContent).toBe('Checked 40 seconds ago');
        expect(document.body.textContent).not.toMatch(/—/);
    });

    it('the time a row speaks of and the composer sentence read in ink (canvas 28h)', async () => {
        render(<StatusView read={async () => answer({ sender: true, admin: false })} now={NOW} />);
        await flush();
        expect(Array.from(rowEl('presence').querySelectorAll('b'), (b) => b.textContent)).toEqual(['08:48']);
        const eam = Array.from(document.querySelectorAll('[data-capability] b'), (b) => b.textContent);
        expect(eam).toContain('The composer will say so.');
    });

    it("a frozen time from an earlier day says its date, against the page's own now", async () => {
        render(<StatusView read={async () => answer()} now={NOW + 3 * 86_400_000} />);
        await flush();
        expect(rowEl('presence').textContent).toContain('Numbers are from 08:48 on 21 Nov and will not move.');
    });

    it('part names and the count only when the server sent them', async () => {
        render(<StatusView read={async () => answer()} now={NOW} />);
        await flush();
        expect(document.querySelector('[data-parts]')).toBeNull();
        expect(document.body.textContent).not.toMatch(/LiveKit|no push device/);
        cleanup();
        render(<StatusView read={async () => answer({ sender: true, admin: true })} now={NOW} />);
        await flush();
        expect(rowEl('voice').querySelector('[data-parts]')!.textContent).toBe('LiveKit');
        expect(rowEl('eam').textContent).toContain('3 people have no push device and are not on a net.');
    });

    it("the member's page draws no remedy: what to do is the Admin console's", async () => {
        render(<StatusView read={async () => answer({ sender: true, admin: true })} now={NOW} />);
        await flush();
        expect(rowEl('voice').querySelector('[data-state]')!.textContent).toBe('COULD NOT CHECK');
        expect(document.querySelector('[data-remedy]')).toBeNull();
        expect(document.body.textContent).not.toContain('Instruction');
        expect(document.body.textContent).toContain('What that means for tonight');
    });

    it('a first read that fails says so and draws no row; Try again reads again', async () => {
        let fail = true;
        const read = vi.fn(async () => { if (fail) throw new Error('503'); return answer(); });
        render(<StatusView read={read} now={NOW} />);
        await flush();
        expect(screen.getByRole('alert').textContent).toContain("Couldn't check what's working.");
        expect(document.querySelector('[data-capability]')).toBeNull();
        fail = false;
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        await flush();
        expect(document.querySelectorAll('[data-capability]')).toHaveLength(5);
        expect(screen.queryByRole('alert')).toBeNull();
    });

    it('re-reads every minute while visible, keeps the last answer with its time when a re-read fails, and stops while hidden', async () => {
        vi.useFakeTimers();
        let n = 0;
        const read = vi.fn(async () => { n++; if (n === 2) throw new Error('503'); return answer(); });
        render(<StatusView read={read} now={NOW} />);
        await flush();
        expect(read).toHaveBeenCalledTimes(1);
        await act(async () => { vi.advanceTimersByTime(60_000); });
        await flush();
        expect(read).toHaveBeenCalledTimes(2);
        expect(screen.getByRole('alert').textContent).toContain("Couldn't check again just now. This is what we saw before. Checked 40 seconds ago.");
        expect(document.querySelectorAll('[data-capability]')).toHaveLength(5);
        const vis = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
        await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
        await act(async () => { vi.advanceTimersByTime(180_000); });
        expect(read).toHaveBeenCalledTimes(2);
        vis.mockReturnValue('visible');
        await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
        await flush();
        expect(read).toHaveBeenCalledTimes(3);
        vis.mockRestore();
    });
});

const notice = (kind: PlatformNoticeKind): Notice => ({
    id: `n-${kind}`, kind, title: `The ${kind} title`, content: '', type: KIND_SPEC[kind].legacyType, audience: 'members',
    createdAt: '2026-11-21T08:00:00Z', expiresAt: null, component: kind === 'release' ? 'platform' : 'voice', stillWorks: 'Discord nets still work.',
    startsAt: '2026-11-21T08:40:00Z', endsAt: null, policyPath: null, updatedAt: '2026-11-21T08:00:00Z',
});

describe("the platform band's way to What's working", () => {
    it('an incident and a degraded band offer it and open the page; a release band never', () => {
        h.notices = [notice('incident'), notice('degraded'), notice('release')];
        render(<PlatformNoticeSlot now={Date.parse('2026-11-21T09:00:00Z')} />);
        const links = document.querySelectorAll<HTMLButtonElement>('[data-status-link]');
        expect(links).toHaveLength(2);
        expect(links[0].textContent).toContain("What's working");
        fireEvent.click(links[0]);
        expect(h.go).toEqual(['status']);
        fireEvent.click(screen.getByTestId('platform-notice-more'));
        expect(document.querySelector('[data-platform-notice="release"] [data-status-link]')).toBeNull();
    });

    it("a viewer the console's What's working opens for (admin:access) is taken there; every other member to the member's page", () => {
        h.user = { id: 7, roleId: 2, permissions: ['admin:access'] };
        h.notices = [notice('incident')];
        render(<PlatformNoticeSlot now={Date.parse('2026-11-21T09:00:00Z')} />);
        fireEvent.click(document.querySelector<HTMLButtonElement>('[data-status-link]')!);
        expect(h.go).toEqual(['admin:connections.status']);
        cleanup();
        h.go = [];
        h.user = { id: 7, roleId: 2, permissions: ['admin:config:tools', 'operations:view'] };
        render(<PlatformNoticeSlot now={Date.parse('2026-11-21T09:00:00Z')} />);
        fireEvent.click(document.querySelector<HTMLButtonElement>('[data-status-link]')!);
        expect(h.go).toEqual(['status']);
    });

    it('a Client holding admin:access is still offered neither page (the role id decides)', () => {
        h.user = { id: 7, roleId: 1, permissions: ['admin:access'] };
        h.notices = [notice('incident'), notice('degraded')];
        render(<PlatformNoticeSlot now={Date.parse('2026-11-21T09:00:00Z')} />);
        expect(document.querySelector('[data-platform-notice="incident"]')).not.toBeNull();
        expect(document.querySelector('[data-status-link]')).toBeNull();
    });

    it('a Client, by the role id, is never offered it', () => {
        h.user = { id: 7, roleId: 1 };
        h.notices = [notice('incident')];
        render(<PlatformNoticeSlot now={Date.parse('2026-11-21T09:00:00Z')} />);
        expect(document.querySelector('[data-platform-notice="incident"]')).not.toBeNull();
        expect(document.querySelector('[data-status-link]')).toBeNull();
    });
});
