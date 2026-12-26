import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

// =============================================================================
// The member home's Start here line (Wiki Redesign 1j "Where it appears"). One line in a member's first 14 days, while
// the Wiki is open to them and its home names a Start here page they may read; gone once they mark the path complete or
// the days pass. The path's own read is made only inside those days, and only when a Start here is named.
// =============================================================================

const DAY = 86_400_000;
const NOW = Date.parse('2026-10-25T12:00:00Z');
const START = '6b000000-0000-4000-8000-000000000001';
const h = vi.hoisted(() => ({
    joined: '' as string,
    tenure: null as string | null,
    perms: new Set<string>(['wiki:view']),
    wikiOn: true,
    homeConfig: {} as Record<string, unknown>,
    reads: [] as string[],
    body: null as unknown,
    openWiki: (() => undefined) as (...a: unknown[]) => void,
}));
const openWiki = vi.fn();
h.openWiki = openWiki;

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 7, roleId: 2, createdAt: h.joined, tenureStartDate: h.tenure }, hasPermission: (p: string) => h.perms.has(p) }),
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: { wiki: { enabled: h.wikiOn } }, clientRoleId: 1 } }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ wikiHomeConfig: h.homeConfig }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openWiki: h.openWiki }) }));
vi.mock('../services/apiService', () => ({
    default: { getWikiPage: async (id: string) => { h.reads.push(id); return h.body ? { wikiPage: h.body } : null; } },
}));

import StartHereLine from '../components/views/home/StartHereLine';
import { inFirstDays } from '../components/views/home/startHereModel';

const pathPage = (complete: boolean) => ({
    id: START, title: 'Your first week', template: 'onboarding',
    path: { steps: [{ id: 'a', title: 'Who we are', template: 'plain', minutes: 2, done: true }, { id: 'b', title: 'Kit', template: 'plain', minutes: 4, done: false }], complete },
});
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
    openWiki.mockReset();
    h.joined = ago(3);
    h.tenure = null;
    h.perms = new Set(['wiki:view']);
    h.wikiOn = true;
    h.homeConfig = { startHerePageId: START };
    h.reads = [];
    h.body = pathPage(false);
});

describe('the first 14 days', () => {
    it('day 3: one line naming the path, its steps and minutes; Start here opens it', async () => {
        render(<StartHereLine now={NOW} />);
        const line = await screen.findByTestId('home-start-here');
        expect(line).toHaveTextContent('New here? Start with Your first week: 2 steps, 6 minutes.');
        fireEvent.click(screen.getByRole('button', { name: 'Start here' }));
        expect(openWiki).toHaveBeenCalledWith('home', { page: START });
    });

    it('day 15: gone, and the path is never read', async () => {
        h.joined = ago(15);
        render(<StartHereLine now={NOW} />);
        await flush();
        expect(screen.queryByTestId('home-start-here')).toBeNull();
        expect(h.reads).toEqual([]);
        expect(inFirstDays(ago(13.9), NOW)).toBe(true);
        expect(inFirstDays(ago(14), NOW)).toBe(false);
        expect(inFirstDays('not a date', NOW)).toBe(false);
    });

    it('the days run from the tenure start an admin set, else from when the member row was made', async () => {
        h.joined = ago(2);
        h.tenure = ago(400);
        render(<StartHereLine now={NOW} />);
        await flush();
        expect(screen.queryByTestId('home-start-here')).toBeNull();
        expect(h.reads).toEqual([]);
    });

    it('the clock passing day 14 while the home is open takes the line away', async () => {
        h.joined = ago(13.99);
        const { rerender } = render(<StartHereLine now={NOW} />);
        await screen.findByTestId('home-start-here');
        rerender(<StartHereLine now={NOW + DAY} />);
        expect(screen.queryByTestId('home-start-here')).toBeNull();
    });
});

describe('gone otherwise', () => {
    it('once the member marked the path complete', async () => {
        h.body = pathPage(true);
        render(<StartHereLine now={NOW} />);
        await waitFor(() => expect(h.reads).toEqual([START]));
        await flush();
        expect(screen.queryByTestId('home-start-here')).toBeNull();
    });

    it('with no Start here named (or one they may not read, which the config leaves out): nothing is read', async () => {
        h.homeConfig = {};
        render(<StartHereLine now={NOW} />);
        await flush();
        expect(screen.queryByTestId('home-start-here')).toBeNull();
        expect(h.reads).toEqual([]);
    });

    it('without wiki:view, or with the Wiki off: nothing is read', async () => {
        h.perms = new Set();
        const first = render(<StartHereLine now={NOW} />);
        await flush();
        first.unmount();
        h.perms = new Set(['wiki:view']);
        h.wikiOn = false;
        render(<StartHereLine now={NOW} />);
        await flush();
        expect(screen.queryByTestId('home-start-here')).toBeNull();
        expect(h.reads).toEqual([]);
    });

    it('a read that fails, or a page that is not a path, draws nothing', async () => {
        h.body = null;
        const first = render(<StartHereLine now={NOW} />);
        await waitFor(() => expect(h.reads).toEqual([START]));
        await flush();
        expect(screen.queryByTestId('home-start-here')).toBeNull();
        first.unmount();
        h.body = { ...pathPage(false), template: 'plain' };
        render(<StartHereLine now={NOW} />);
        await waitFor(() => expect(h.reads).toHaveLength(2));
        await flush();
        expect(screen.queryByTestId('home-start-here')).toBeNull();
    });
});
