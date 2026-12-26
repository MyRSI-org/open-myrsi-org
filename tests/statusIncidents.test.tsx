import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const FMT = vi.hoisted(() => ({ fmt: Object.assign((iso?: string | null) => String(iso ?? ''), { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }) }));
import { render, screen, within, fireEvent, cleanup, act } from '@testing-library/react';
import type { PlatformIncidentLine } from '../types';

// =============================================================================
// The list is read when the page opens (the `platform_notices` subset) and is the kit RowTable: "{19 Sep} · {title} ·
// lasted {2h 14m}", what happened and what it affected one tap away. "Not read yet" and "couldn't read" are never "no
// incidents", a duration that cannot be computed is a dash (never "under a minute"), and a list the server cut at its cap
// says so.
// =============================================================================

const h = vi.hoisted(() => ({
    incidents: null as PlatformIncidentLine[] | null,
    refresh: vi.fn<() => Promise<void>>(),
}));

vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({ platformIncidents: h.incidents, refreshPlatformNotices: h.refresh }),
}));
vi.mock('../contexts/AuthContext', () => ({
    useFormatDate: () => FMT.fmt,
    // The changelog's "What changed for you" asks who the viewer is; with no viewer it draws nothing
    // (tests/releaseBriefingReread.test.tsx pins it).
    useAuth: () => ({ currentUser: null, hasPermission: () => false }),
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: null }) }));
// The changelog reads the view gate (Affects me, the links) and the navigation (the links).
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: true } }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: vi.fn() }) }));

const { default: ChangeLogView } = await import('../components/views/help/ChangeLogView');
const { default: StatusView } = await import('../components/views/status/StatusView');

const thisYear = new Date().getUTCFullYear();
const line = (over: Partial<PlatformIncidentLine> = {}): PlatformIncidentLine => ({
    id: 'r1', title: 'Occupancy is updating again', stillWorks: 'Discord stopped answering us. Boards said Unavailable until it came back.',
    startsAt: `${thisYear}-09-19T17:26:00.000Z`, endsAt: `${thisYear}-09-19T19:40:00.000Z`, component: 'voice', ...over,
});

const section = () => screen.getByTestId('status-incidents');
// The capability read never answers here: the incidents are drawn on their own read.
const mount = () => render(<StatusView read={() => new Promise(() => undefined)} />);

beforeEach(() => {
    h.incidents = null;
    h.refresh.mockReset();
    h.refresh.mockResolvedValue(undefined);
});
afterEach(cleanup);

describe('the changelog is releases only', () => {
    it('the changelog draws no incidents and reads none', async () => {
        h.incidents = [line()];
        render(<ChangeLogView />);
        await act(async () => { await Promise.resolve(); });
        expect(screen.getByText('Version 15.8.0')).toBeInTheDocument();
        expect(screen.queryByTestId('status-incidents')).toBeNull();
        expect(screen.queryByRole('heading', { name: 'Incidents' })).toBeNull();
        expect(screen.queryByText('Occupancy is updating again')).toBeNull();
        expect(h.refresh).not.toHaveBeenCalled();
    });
});

describe('the read', () => {
    it("opening What's working reads the projection once, and the list sits under what is working now", async () => {
        h.incidents = [];
        mount();
        await act(async () => { await Promise.resolve(); });
        expect(h.refresh).toHaveBeenCalledTimes(1);
        const checking = await screen.findByRole('status', { name: "Checking what's working" });
        expect(checking.compareDocumentPosition(section()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(within(section()).getByRole('heading', { name: 'Incidents' })).toBeInTheDocument();
        expect(within(section()).getByText('Last 90 days')).toBeInTheDocument();
    });

    it('not read yet: "Loading incidents", never "no incidents"', async () => {
        h.refresh.mockReturnValue(new Promise(() => undefined));
        mount();
        expect(await within(section()).findByRole('status', { name: 'Loading incidents' })).toBeInTheDocument();
        expect(within(section()).queryByText(/No (resolved )?incidents/)).toBeNull();
    });

    it('the read failed and nothing is known: says so, with Try again — which reads again', async () => {
        h.refresh.mockRejectedValueOnce(new Error('offline'));
        mount();
        const alert = await within(section()).findByRole('alert');
        expect(alert).toHaveTextContent('Couldn’t read incidents.');
        expect(within(section()).queryByText(/No (resolved )?incidents/)).toBeNull();
        h.refresh.mockReturnValueOnce(new Promise(() => undefined));
        fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
        expect(h.refresh).toHaveBeenCalledTimes(2);
        expect(await within(section()).findByRole('status', { name: 'Loading incidents' })).toBeInTheDocument();
    });

    it('a failed re-read over a list already held keeps the list (what happened has not changed)', async () => {
        h.incidents = [line()];
        h.refresh.mockRejectedValueOnce(new Error('offline'));
        mount();
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        expect(within(section()).getByText('Occupancy is updating again')).toBeInTheDocument();
        expect(within(section()).queryByRole('alert')).toBeNull();
    });
});

describe('the list', () => {
    it('read and empty: "No resolved incidents in the last 90 days." — the list is of RESOLVED lines, so it never says no incident at all', () => {
        // A live incident is the top slot's; under the heading "Incidents" an empty list must not read as "none happened".
        h.incidents = [];
        mount();
        expect(within(section()).getByText('No resolved incidents in the last 90 days.')).toBeInTheDocument();
        expect(within(section()).queryByText('No incidents in the last 90 days.')).toBeNull();
    });

    it('one line per incident: the day, what is working again, how long it lasted', () => {
        h.incidents = [line()];
        mount();
        const table = within(section()).getByRole('table', { name: /Resolved incidents, last 90 days/ });
        const headers = within(table).getAllByRole('columnheader').map((c) => c.textContent);
        expect(headers).toEqual(expect.arrayContaining(['Date', 'Incident', 'Lasted']));
        const [, body] = within(table).getAllByRole('rowgroup');
        const cells = within(body).getAllByRole('cell').map((c) => c.textContent);
        expect(cells).toEqual(expect.arrayContaining(['19 Sep', 'Occupancy is updating again', '2h 14m']));
    });

    it('a year that is not this one is named', () => {
        h.incidents = [line({ startsAt: `${thisYear - 1}-12-30T10:00:00.000Z`, endsAt: `${thisYear - 1}-12-30T10:40:00.000Z` })];
        mount();
        expect(within(section()).getByText(`30 Dec ${thisYear - 1}`)).toBeInTheDocument();
        expect(within(section()).getByText('40m')).toBeInTheDocument();
    });

    it('expanding a line shows what happened and what it affected, in member words', () => {
        h.incidents = [line()];
        mount();
        fireEvent.click(within(section()).getByRole('button', { name: 'Expand row' }));
        expect(within(section()).getByText('What happened')).toBeInTheDocument();
        expect(within(section()).getByText('Discord stopped answering us. Boards said Unavailable until it came back.')).toBeInTheDocument();
        expect(within(section()).getByText('Affected')).toBeInTheDocument();
        expect(within(section()).getByText('Talking on voice')).toBeInTheDocument();
    });

    it('a line with no component names no capability', () => {
        h.incidents = [line({ component: null })];
        mount();
        fireEvent.click(within(section()).getByRole('button', { name: 'Expand row' }));
        expect(within(section()).queryByText('Affected')).toBeNull();
    });

    it('an end it cannot read is a dash, never "under a minute"', () => {
        h.incidents = [line({ endsAt: 'not a date' })];
        mount();
        expect(within(section()).getByText('·')).toBeInTheDocument();
        expect(within(section()).queryByText('under a minute')).toBeNull();
    });

    it('a list the server cut at its cap says so; one under the cap does not', () => {
        h.incidents = Array.from({ length: 20 }, (_, i) => line({ id: `r${i}` }));
        const view = mount();
        expect(within(section()).getByText('Showing the latest 20.')).toBeInTheDocument();
        view.unmount();
        h.incidents = Array.from({ length: 19 }, (_, i) => line({ id: `r${i}` }));
        mount();
        expect(within(section()).queryByText(/Showing the latest/)).toBeNull();
    });

    it('its own labels never wear the faint token (4.0:1 on the console ground; dim reads 5.3:1)', () => {
        h.incidents = [line()];
        mount();
        fireEvent.click(within(section()).getByRole('button', { name: 'Expand row' }));
        for (const label of ['Last 90 days', 'What happened', 'Affected']) {
            const el = within(section()).getByText(label);
            expect(el.className, label).not.toMatch(/(?:^|\s)text-faint(?:\s|$)/);
            expect(el.className, label).toMatch(/(?:^|\s)text-dim(?:\s|$)/);
        }
    });
});
