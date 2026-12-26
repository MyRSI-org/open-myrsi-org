import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { ErrorBoundary } from '../components/utility/ErrorBoundary';
import { drawsOrgCap } from '../components/ui/orgCap';
import type { OrgMeta, User } from '../types';

// =============================================================================
// The over-cap response (components/ui/OrgCapEnforcement.tsx) is code of its own that nobody presses for.
//   - asked for only where it draws something for the viewer: never by a member or a Client while the grace window is open;
//   - code that does not load takes no reload and is nobody's whole page: the tab, its voice and what is typed in it stay;
//   - what is asked before the code is exactly what the overlay itself draws, for every org and viewer.
// =============================================================================

const h = vi.hoisted(() => ({
    viewer: null as unknown,
    orgMeta: null as unknown,
    /** The overlay's code: here, missing (vite's answer to a failed import), or refused. */
    code: 'here' as 'here' | 'missing',
    tries: 0,
    reloads: 0,
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: h.viewer }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: h.orgMeta }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: () => undefined }) }));
vi.mock('../components/ui/BulkDemoteModal', () => ({ default: () => null }));
vi.mock('../components/ui/ClientServicesUnavailableOverlay', () => ({ default: () => <div data-testid="client-unavailable" /> }));
vi.mock('../lib/chunkRecovery', () => ({ recoverFromChunkFailure: async () => { h.reloads += 1; } }));
vi.mock('../lib/preloadable', async (orig) => {
    const real = await orig<typeof import('../lib/preloadable')>();
    return {
        ...real,
        preloadable: ((load: () => Promise<unknown>, options: never) => real.preloadable(
            (async () => { h.tries += 1; return h.code === 'here' ? load() : undefined; }) as never, options)) as typeof real.preloadable,
    };
});

const viewer = (over: Partial<User> = {}): User => ({ id: 7, name: 'Ann', role: 'Member', permissions: [], ...over } as unknown as User);
const GRACE = '2099-01-01T00:00:00Z';
const org = (over: Partial<OrgMeta> = {}): OrgMeta => ({
    memberCount: 51, memberLimit: 50, pricingTier: 'standard', subscriptionStatus: 'active', suspended: false, isLocked: false, lockedSince: null,
    gracePeriodEndsAt: GRACE, ...over,
});
const PLAIN = viewer();
const CLIENT = viewer({ role: 'Client' } as Partial<User>);
// The way out is for whoever may change a role (admin:user:update_role); the derived tier 'Admin' alone is not.
const ADMIN = viewer({ role: 'Admin', permissions: ['admin:access', 'admin:user:update_role'] } as Partial<User>);
const TIER_ONLY = viewer({ role: 'Admin', permissions: ['admin:access'] } as Partial<User>);
const ROLES_EDITOR = viewer({ permissions: ['admin:user:update_role'] });

async function shell() {
    vi.resetModules();
    const { default: OrgCapEnforcement } = await import('../components/ui/OrgCapEnforcement');
    const app = () => <ErrorBoundary><div data-testid="page" /><OrgCapEnforcement /></ErrorBoundary>;
    const view = render(app());
    return { again: () => view.rerender(app()) };
}
/** Both tries and the 1.5 s between them. */
const settled = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(2500); await vi.dynamicImportSettled(); await vi.advanceTimersByTimeAsync(2500); }); };

beforeEach(() => {
    vi.useFakeTimers();
    h.viewer = PLAIN;
    h.orgMeta = org();
    h.code = 'here';
    h.tries = 0;
    h.reloads = 0;
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe('what is asked for', () => {
    it.each([
        ['a member, the grace window open', PLAIN, org()],
        ['a Client, the grace window open', CLIENT, org()],
        ['the Admin tier without admin:user:update_role, the grace window open', TIER_ONLY, org()],
        ['an admin of an org at its cap', ADMIN, org({ memberCount: 50 })],
        ['an admin of an org with no cap', ADMIN, org({ memberLimit: null })],
        ['an admin, before the org is known', ADMIN, null],
    ])('%s: nothing', async (_name, who, meta) => {
        h.viewer = who;
        h.orgMeta = meta;
        await shell();
        await settled();
        expect(h.tries).toBe(0);
        expect(screen.getByTestId('page')).toBeInTheDocument();
    });

    it("an admin's strip, and the lock for whoever is in it", async () => {
        h.viewer = ADMIN;
        await shell();
        await settled();
        expect(screen.getByTestId('over-cap-grace')).toBeInTheDocument();
        cleanup();
        h.viewer = CLIENT;
        h.orgMeta = org({ isLocked: true, gracePeriodEndsAt: null });
        await shell();
        await settled();
        expect(screen.getByTestId('client-unavailable')).toBeInTheDocument();
        cleanup();
        h.viewer = PLAIN;
        await shell();
        await settled();
        expect(screen.getByText('Organisation over member limit')).toBeInTheDocument();
    });
});

// A Client (the system Client ROLE ID) is sent no plan facts, so their lock screen is drawn from the server's lock alone.
describe('a Client is sent no plan facts', () => {
    const bare = (isLocked: boolean): OrgMeta => ({ memberCount: 51, suspended: false, isLocked, lockedSince: null, clientRoleId: 9 } as OrgMeta);
    const ON_CLIENT_ROLE = viewer({ roleId: 9, role: 'Member' } as Partial<User>);
    it('locked: the services-unavailable screen, by the role id; open: nothing', async () => {
        h.viewer = ON_CLIENT_ROLE;
        h.orgMeta = bare(true);
        expect(drawsOrgCap(bare(true), ON_CLIENT_ROLE)).toBe(true);
        await shell();
        await settled();
        expect(screen.getByTestId('client-unavailable')).toBeInTheDocument();
        cleanup();
        expect(drawsOrgCap(bare(false), ON_CLIENT_ROLE)).toBe(false);
        h.orgMeta = bare(false);
        await shell();
        await settled();
        expect(h.tries).toBe(1);
        expect(screen.queryByTestId('client-unavailable')).toBeNull();
    });

    it('a member on another role with the same bare meta: nothing to judge, nothing drawn', () => {
        expect(drawsOrgCap(bare(true), viewer({ roleId: 2, role: 'Member' } as Partial<User>))).toBe(false);
    });
});

describe('code that did not load', () => {
    it.each([
        ['an admin, the grace window open', ADMIN, org()],
        ['a member of a locked org', PLAIN, org({ isLocked: true })],
        ['a Client of a locked org', CLIENT, org({ isLocked: true })],
    ])('%s, the org over its cap on a re-read: no reload, and the page stays', async (_name, who, meta) => {
        h.viewer = who;
        h.orgMeta = org({ memberCount: 50 });
        h.code = 'missing';
        const { again } = await shell();
        await settled();
        expect(h.tries).toBe(0);
        h.orgMeta = meta;
        again();
        await settled();
        expect(h.tries).toBe(2);
        expect(h.reloads).toBe(0);
        expect(screen.getByTestId('page')).toBeInTheDocument();
        expect(document.body.textContent).toBe('');
    });
});

describe('what is asked before the code is what the overlay draws', () => {
    it('every org and every viewer', async () => {
        const { default: Overlay } = await import('../components/ui/OrgCapEnforcementOverlay');
        const seen = new Set<boolean>();
        for (const memberLimit of [null, 50]) for (const memberCount of [49, 50, 51]) for (const isLocked of [false, true]) {
            for (const gracePeriodEndsAt of [null, undefined, GRACE]) for (const who of [null, PLAIN, CLIENT, ADMIN, ROLES_EDITOR]) {
                const meta = org({ memberLimit, memberCount, isLocked, gracePeriodEndsAt });
                h.viewer = who;
                h.orgMeta = meta;
                const { container, unmount } = render(<Overlay />);
                const draws = container.childElementCount > 0;
                expect(drawsOrgCap(meta, who), JSON.stringify({ meta, who })).toBe(draws);
                seen.add(draws);
                unmount();
            }
        }
        expect(drawsOrgCap(null, ADMIN)).toBe(false);
        expect([...seen].sort()).toEqual([false, true]);
    });
});
