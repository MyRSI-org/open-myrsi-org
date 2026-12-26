import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { MyReportRow } from '../lib/support/myReports';

// =============================================================================
// My reports. Both kinds, one list, by last movement; every row says where it is, and "Nobody has opened it yet" is a state
// worth showing. A failed read says Couldn't load with Try again and never draws an empty list, and a page holding a row the
// browser cannot read fails the same way. The rail is four segments, the live one pulsing, all four still on a closed report.
// A Client reads their own on their My account.
// =============================================================================

const h = vi.hoisted(() => ({
    getMyReports: vi.fn(),
    currentUser: null as Record<string, unknown> | null,
}));
vi.mock('../services/apiService', () => ({ default: { getMyReports: h.getMyReports, rpc: vi.fn(async () => null) } }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: h.currentUser, hasPermission: () => false }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ hydratedServiceRequests: [], rpcAction: vi.fn(async () => null), orgMeta: { clientRoleId: 9, features: { hr: { enabled: false } } } }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: "Jim's Rescue" } }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: vi.fn() }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));

const MyReports = (await import('../components/views/account/MyReports')).default;
const StateRail = (await import('../components/shared/ui/surface/StateRail')).default;
const ClientAccountView = (await import('../components/views/client/ClientAccountView')).default;

const AT = '2026-11-01T10:00:00.000Z';
const row = (over: Partial<MyReportRow>): MyReportRow => ({
    id: 'r-1', kind: 'bug', words: 'Ops calendar shows last week twice', screen: 'operations', build: '16.0.0', state: 'with_org',
    stateWords: null, blocking: false, creditOk: false, merged: false, untouched: false, valveOpen: false, lastMovedAt: AT, createdAt: AT, closedAt: null, closedBy: null, fixedIn: null, alreadyIn: false, namedOn: null, canAnswer: false, answered: false, hasFrame: false,
    ...over,
});
const page = (rows: MyReportRow[], next: string | null = null) => ({
    supportMine: rows, supportMineMeta: { cap: 50, returned: rows.length, saturated: false, oldestIncludedAt: null }, supportMineNext: next,
});
const rowOf = (id: string) => document.querySelector(`[data-my-report="${id}"]`) as HTMLElement;

beforeEach(() => {
    h.getMyReports.mockReset();
    h.currentUser = null;
});
afterEach(cleanup);

describe('My reports', () => {
    it('says "Nobody has opened it yet" on a report still with the org and never moved, and not on one the org has moved', async () => {
        h.getMyReports.mockResolvedValue(page([
            row({ id: 'r-1', untouched: true }),
            row({ id: 'r-2', words: 'Refuse is greyed out', lastMovedAt: '2026-11-02T10:00:00.000Z' }),
        ]));
        render(<MyReports isClient={false} />);
        await waitFor(() => expect(rowOf('r-1')).toBeTruthy());
        expect(within(rowOf('r-1')).getByText("With your org's admins")).toBeInTheDocument();
        expect(within(rowOf('r-1')).getByText('Nobody has opened it yet')).toBeInTheDocument();
        expect(within(rowOf('r-2')).getByText("With your org's admins")).toBeInTheDocument();
        expect(within(rowOf('r-2')).queryByText('Nobody has opened it yet')).toBeNull();
        expect(h.getMyReports).toHaveBeenCalledWith(null);
    });

    // 16.0.7 platform-5: the reporter can read the whole of what they wrote.
    describe('Read it all', () => {
        let width: { scroll: number; client: number };
        beforeEach(() => {
            width = { scroll: 100, client: 100 };
            vi.stubGlobal('ResizeObserver', class {
                constructor(private readonly tell: () => void) {}
                observe() { this.tell(); }
                unobserve() { /* unused */ }
                disconnect() { /* unused */ }
            });
            vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(() => width.scroll);
            vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width.client);
        });
        afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
        const words = (id: string) => rowOf(id).querySelector('.font-semibold.text-ink') as HTMLElement;

        it('a line cut short opens in place, wrapped, and folds again', async () => {
            width = { scroll: 900, client: 200 };
            const long = `The calendar shows last week twice ${'and again '.repeat(40)}`.trim();
            h.getMyReports.mockResolvedValue(page([row({ id: 'r-1', words: long })]));
            render(<MyReports isClient={false} />);
            const open = await screen.findByRole('button', { name: 'Read it all' });
            expect(open).toHaveAttribute('aria-expanded', 'false');
            expect(words('r-1')).toHaveClass('truncate');
            fireEvent.click(open);
            const fold = screen.getByRole('button', { name: 'Show less' });
            expect(fold).toHaveAttribute('aria-expanded', 'true');
            expect(words('r-1')).toHaveTextContent(long);
            expect(words('r-1')).toHaveClass('whitespace-pre-wrap', 'wrap-break-word');
            expect(words('r-1')).not.toHaveClass('truncate');
            fireEvent.click(fold);
            expect(words('r-1')).toHaveClass('truncate');
        });

        it('is offered for words with a line break, and never for a line that fits', async () => {
            h.getMyReports.mockResolvedValue(page([row({ id: 'r-1', words: 'It broke\nTwice' }), row({ id: 'r-2', words: 'It broke' })]));
            render(<MyReports isClient={false} />);
            await waitFor(() => expect(rowOf('r-2')).toBeTruthy());
            expect(within(rowOf('r-1')).getByRole('button', { name: 'Read it all' })).toBeInTheDocument();
            expect(within(rowOf('r-2')).queryByRole('button', { name: 'Read it all' })).toBeNull();
        });
    });

    it('draws both kinds, the screen in words, the build and the words the org gave', async () => {
        h.getMyReports.mockResolvedValue(page([
            row({ id: 'r-1', kind: 'ask', words: 'Minimum stock per item', screen: 'quartermaster', build: null, state: 'on_roadmap' }),
            row({ id: 'r-2', state: 'answered', stateWords: 'Known, fixed in the next build', closedAt: AT }),
        ]));
        render(<MyReports isClient={false} />);
        await waitFor(() => expect(rowOf('r-2')).toBeTruthy());
        expect(rowOf('r-1')).toHaveAttribute('data-kind', 'ask');
        expect(within(rowOf('r-1')).getByText('Planned')).toBeInTheDocument();
        expect(within(rowOf('r-2')).getByText('Answered')).toBeInTheDocument();
        expect(within(rowOf('r-2')).getByText('“Known, fixed in the next build”')).toBeInTheDocument();
        expect(within(rowOf('r-2')).getByText(/16\.0\.0 · Reported/)).toBeInTheDocument();
    });

    it("a failed read says Couldn't load with Try again, never an empty list; Try again reads again", async () => {
        h.getMyReports.mockRejectedValueOnce(Object.assign(new Error('Failed'), { status: 500 }));
        h.getMyReports.mockResolvedValueOnce(page([row({ id: 'r-9', untouched: true })]));
        render(<MyReports isClient={false} />);
        expect(await screen.findByText("Couldn't read your reports.")).toBeInTheDocument();
        expect(screen.queryByText("You haven't reported anything yet.")).toBeNull();
        expect(screen.queryByRole('list', { name: "Things I've reported" })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        await waitFor(() => expect(rowOf('r-9')).toBeTruthy());
        expect(h.getMyReports).toHaveBeenCalledTimes(2);
    });

    it("a page holding a row the browser cannot read is a failed read, never a shorter list", async () => {
        h.getMyReports.mockResolvedValue({ ...page([row({ id: 'r-1' })]), supportMine: [row({ id: 'r-1' }), { id: 'r-2', kind: 'billing', words: 'x' }] });
        render(<MyReports isClient={false} />);
        expect(await screen.findByText("Couldn't read your reports.")).toBeInTheDocument();
        expect(rowOf('r-1')).toBeNull();
    });

    it('an empty read says so in words', async () => {
        h.getMyReports.mockResolvedValue(page([]));
        render(<MyReports isClient={false} />);
        expect(await screen.findByText("You haven't reported anything yet.")).toBeInTheDocument();
    });

    it("pages by the server's cursor: Older reads the page after it", async () => {
        h.getMyReports.mockResolvedValueOnce(page([row({ id: 'r-1' })], 'cursor-1'));
        h.getMyReports.mockResolvedValueOnce(page([row({ id: 'r-2' })]));
        render(<MyReports isClient={false} />);
        await waitFor(() => expect(rowOf('r-1')).toBeTruthy());
        fireEvent.click(screen.getByRole('button', { name: /Older/ }));
        await waitFor(() => expect(rowOf('r-2')).toBeTruthy());
        expect(h.getMyReports).toHaveBeenLastCalledWith('cursor-1');
    });

    it('a Client reads their own on their My account', async () => {
        h.currentUser = { id: 7, name: 'Tala Renn', rsiHandle: 'tala', avatarUrl: '', role: 'Client', roleId: 9, reputation: 58, permissions: [] };
        h.getMyReports.mockResolvedValue(page([row({ id: 'c-1', screen: 'requests', untouched: true, words: 'My request page is blank' })]));
        render(<ClientAccountView />);
        const card = await screen.findByRole('region', { name: "Things I've reported" });
        await waitFor(() => expect(rowOf('c-1')).toBeTruthy());
        expect(within(card).getByText('My request page is blank')).toBeInTheDocument();
        expect(within(rowOf('c-1')).getByText(/My requests/)).toBeInTheDocument();
        expect(h.getMyReports).toHaveBeenCalledWith(null);
    });
});

describe('StateRail', () => {
    const segments = () => Array.from(document.querySelectorAll('[data-state-rail] [data-segment]')).map((s) => s.getAttribute('data-segment'));
    it('is four segments: full up to the live one, which pulses, then empty', () => {
        render(<StateRail reached={2} label="Passed on" />);
        expect(screen.getByRole('img', { name: 'Passed on' })).toBeInTheDocument();
        expect(segments()).toEqual(['full', 'live', 'empty', 'empty']);
        expect(document.querySelector('[data-segment="live"]')).toHaveClass('animate-pulse-rail');
    });
    it('a closed report fills all four and nothing pulses', () => {
        render(<StateRail reached={4} settled label="Fixed" />);
        expect(segments()).toEqual(['full', 'full', 'full', 'full']);
        expect(document.querySelector('.animate-pulse-rail')).toBeNull();
    });
});
