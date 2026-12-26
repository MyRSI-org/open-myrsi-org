import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';
import React from 'react';
import { ServiceRequestStatus, UrgencyLevel, ThreatLevel } from '../types';
import type { HydratedServiceRequest } from '../types';
import { STATUS_WORDS } from '../lib/statusVocabulary';

// =============================================================================
// My requests
// =============================================================================
// The client's own rows on the kit table. Pinned against a rendered tree with the contexts
// mocked; no header row of its own (the shell names the place); the open count is the mono
// line over the table; open rows first (newest first), then closed (newest first); the rating
// cell is stars or a dash; a row opens the thread; nothing at all reads "Nothing yet. Send
// one from Home."; a row that is not theirs is never listed; and no plan / seat / rank /
// roster / duty-state word is on the page.

const NOW = Date.parse('2026-09-20T12:00:00.000Z');
const MIN = 60_000;
const HOUR = 60 * MIN;
const at = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

function req(over: Partial<HydratedServiceRequest> = {}): HydratedServiceRequest {
    return {
        id: 'SR-AAAAAA',
        clientId: 7,
        serviceType: 'Medical evac',
        location: 'Daymar',
        description: 'Suit oxygen is critical.',
        status: ServiceRequestStatus.Submitted,
        urgency: UrgencyLevel.Medium,
        threatLevel: ThreatLevel.None,
        createdAt: at(-10 * MIN),
        updatedAt: at(-10 * MIN),
        rated: false,
        assignedMembers: [],
        assignedMemberIds: [],
        queuedReason: null,
        statusHistory: [],
        ...over,
    } as HydratedServiceRequest;
}

/** Arrival order is deliberately scrambled: the view sorts, the slice does not. */
const fixture = (): HydratedServiceRequest[] => [
    req({ id: 'SR-CLOSE1', serviceType: 'Fuel or repair', location: 'Lorville', status: ServiceRequestStatus.Success, createdAt: at(-2 * 24 * HOUR), closedAt: at(-2 * 24 * HOUR + 31 * MIN), rated: true, clientRating: 5 }),
    req({ id: 'SR-OPEN01', serviceType: 'Medical evac', location: 'Daymar', status: ServiceRequestStatus.InProgress, createdAt: at(-41 * MIN), acceptedAt: at(-19 * MIN) }),
    req({ id: 'SR-CLOSE3', serviceType: 'Escort', location: 'Crusader lane', status: ServiceRequestStatus.Cancelled, stoodDownReason: 'No longer needed', createdAt: at(-5 * 24 * HOUR), closedAt: at(-5 * 24 * HOUR + 10 * MIN) }),
    req({ id: 'SR-OPEN02', serviceType: 'Escort', location: 'Yela', status: ServiceRequestStatus.Submitted, queuedReason: 'no_units', createdAt: at(-3 * HOUR) }),
    req({ id: 'SR-CLOSE2', serviceType: 'Ship recovery', location: 'Yela', status: ServiceRequestStatus.Success, createdAt: at(-3 * 24 * HOUR), closedAt: at(-3 * 24 * HOUR + 2 * HOUR), rated: true, clientRating: 4 }),
    req({ id: 'SR-OPEN03', serviceType: 'Ship recovery', location: 'Aberdeen', status: ServiceRequestStatus.Triaged, createdAt: at(-8 * MIN), triagedAt: at(-2 * MIN) }),
];

const h = vi.hoisted(() => ({
    currentUser: { id: 7, name: 'Tala Renn', role: 'Client', avatarUrl: '', reputation: 92, permissions: [] as string[] } as Record<string, unknown>,
    rows: [] as unknown[],
    requestsMeta: null as Record<string, unknown> | null,
    viewRequestDetails: vi.fn(),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.currentUser, hasPermission: () => false }),
}));
vi.mock('../contexts/RequestsContext', () => ({
    useRequests: () => ({ hydratedServiceRequests: h.rows, requestsMeta: h.requestsMeta }),
}));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ viewRequestDetails: h.viewRequestDetails }),
}));

const ClientRequestsView = (await import('../components/views/client/ClientRequestsView')).default;

const REGISTERED = new Set(Object.values(STATUS_WORDS).flat());

const renderList = () => render(<ClientRequestsView />);
const bodyRows = (): HTMLElement[] => {
    const groups = screen.getAllByRole('rowgroup');
    return within(groups[groups.length - 1]).getAllByRole('row');
};
const cellsOf = (row: HTMLElement) => within(row).getAllByRole('cell').map((c) => c.textContent ?? '');
const chipWords = () => Array.from(document.querySelectorAll('[data-status]')).map((el) => el.getAttribute('data-status') ?? '');

beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(NOW);
    vi.clearAllMocks();
    h.currentUser = { id: 7, name: 'Tala Renn', role: 'Client', avatarUrl: '', reputation: 92, permissions: [] };
    h.rows = fixture();
    h.requestsMeta = null;
    try { window.localStorage.clear(); } catch { /* none */ }
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('the reading and the order', () => {
    it('counts the open requests on the line over the table, under the page\'s one header', () => {
        renderList();
        expect(screen.getByTestId('open-count')).toHaveTextContent('3 open');
        // The top bar names no view: the page's own header is its one h1, My requests, with no sections.
        expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual(['My requests']);
        expect(document.querySelectorAll('header[data-module-header]')).toHaveLength(1);
        expect(document.querySelector('[data-module-nav]')).toBeNull();
    });

    it('lists open rows first, newest first, then closed rows, newest first', () => {
        renderList();
        const firstCells = bodyRows().map((r) => cellsOf(r)[0]);
        expect(firstCells).toEqual([
            'Ship recovery',   // open, 8 min ago
            'Medical evac',    // open, 41 min ago
            'Escort',          // open, 3 h ago (queued)
            'Fuel or repair',  // closed, 2 days ago
            'Ship recovery',   // closed, 3 days ago
            'Escort',          // closed, 5 days ago
        ]);
        expect(chipWords()).toEqual(['Triaged', 'En route', 'Queued', 'Completed', 'Completed', 'Stood down']);
    });

    it('has the five columns, with WHAT first and STATUS last', () => {
        renderList();
        const headers = screen.getAllByRole('columnheader').map((c) => c.textContent);
        expect(headers).toEqual(['What', 'Where', 'Sent', 'Rating', 'Status']);
        expect(screen.getByRole('table', { name: 'My requests' })).toBeInTheDocument();
    });
});

describe('the cells', () => {
    it('WHERE is the location, SENT is relative, STATUS is the registry word, RATING is stars or a dash', () => {
        renderList();
        const rows = bodyRows();
        // The open, en-route row (the status cell is the dot chip; its word is the data attribute).
        expect(cellsOf(rows[1]).slice(0, 4)).toEqual(['Medical evac', 'Daymar', '41m ago', '·']);
        expect(within(rows[1]).getAllByRole('cell')[4].querySelector('[data-status]')).toHaveAttribute('data-status', 'En route');
        // A closed, rated row carries its stars.
        expect(within(rows[3]).getByLabelText('5 of 5')).toBeInTheDocument();
        expect(within(rows[4]).getByLabelText('4 of 5')).toBeInTheDocument();
        expect(cellsOf(rows[3])[2]).toBe('2d ago');
        // Stood down, unrated: a dash.
        expect(within(rows[5]).getByLabelText('Not rated')).toHaveTextContent('·');
    });

    // The stars and the dash are each one picture with one name — a role, so the name is read
    // (an aria-label on a bare span is dropped by most screen readers).
    it('the RATING cell is read: the stars are role="img" named "N of 5", the dash is role="img" named "Not rated"', () => {
        renderList();
        const rows = bodyRows();
        const stars = within(rows[3]).getByRole('img', { name: '5 of 5' });
        expect(stars.querySelectorAll('i')).toHaveLength(5);
        expect(within(rows[5]).getByRole('img', { name: 'Not rated' })).toHaveTextContent('·');
        // The open, unrated row reads the same dash.
        expect(within(rows[1]).getByRole('img', { name: 'Not rated' })).toBeInTheDocument();
    });

    it('every chip wears a registered 9 word — never the raw enum', () => {
        renderList();
        for (const w of chipWords()) expect(REGISTERED.has(w)).toBe(true);
        expect(screen.queryByText('Submitted')).toBeNull();
        expect(screen.queryByText('In-Progress')).toBeNull();
        expect(screen.queryByText('Success')).toBeNull();
        expect(screen.queryByText('Cancelled')).toBeNull();
    });
});

describe('opening a row', () => {
    it('a click opens the thread for that row', () => {
        renderList();
        fireEvent.click(bodyRows()[1]);
        expect(h.viewRequestDetails).toHaveBeenCalledTimes(1);
        expect(h.viewRequestDetails).toHaveBeenCalledWith(expect.objectContaining({ id: 'SR-OPEN01' }));
    });

    it('Enter on a focused row opens it too', () => {
        renderList();
        const row = bodyRows()[3];
        row.focus();
        fireEvent.keyDown(row, { key: 'Enter' });
        expect(h.viewRequestDetails).toHaveBeenCalledWith(expect.objectContaining({ id: 'SR-CLOSE1' }));
    });
});

describe('nothing yet', () => {
    it('shows the empty state and no table when the client has no rows', () => {
        h.rows = [];
        renderList();
        expect(screen.getByTestId('open-count')).toHaveTextContent('0 open');
        expect(screen.getByText('Nothing yet.')).toBeInTheDocument();
        expect(screen.getByText('Send one from Home.')).toBeInTheDocument();
        expect(screen.queryByRole('table')).toBeNull();
    });

    it('a row that is not theirs is never listed — the slice is theirs, and this is the same test', () => {
        h.rows = [req({ id: 'SR-THEIRS', clientId: 9, serviceType: 'Escort' }), req({ id: 'SR-MINE00', serviceType: 'Medical evac' })];
        renderList();
        expect(bodyRows()).toHaveLength(1);
        expect(cellsOf(bodyRows()[0])[0]).toBe('Medical evac');
        expect(screen.getByTestId('open-count')).toHaveTextContent('1 open');
    });
});

describe('the page footer', () => {
    /** `n` closed requests a day apart, newest first. */
    const history = (n: number) => Array.from({ length: n }, (_, i) => req({
        id: `SR-H${String(i).padStart(5, '0')}`, status: ServiceRequestStatus.Success,
        createdAt: at(-(i + 1) * 24 * HOUR), closedAt: at(-(i + 1) * 24 * HOUR + HOUR),
    }));
    const pager = () => screen.getByRole('navigation', { name: 'Request pages' });

    it('a long history pages 25 at a time and says its size; a short one says it is one page', () => {
        h.rows = history(30);
        renderList();
        expect(bodyRows()).toHaveLength(25);
        expect(pager().querySelector('p')).toHaveTextContent('Page 1 of 2 · 30 requests');
        fireEvent.click(within(pager()).getByRole('button', { name: /Next/ }));
        expect(bodyRows()).toHaveLength(5);
        expect(pager().querySelector('p')).toHaveTextContent('Page 2 of 2');
        cleanup();
        h.rows = fixture();
        renderList();
        expect(pager().querySelector('p')).toHaveTextContent('6 requests · One page');
    });

    it('a slice the server cut states no total and claims no end', () => {
        h.rows = history(30);
        h.requestsMeta = { cap: 30, returned: 30, saturated: true, oldestIncludedAt: null, oldestIncludedId: null };
        renderList();
        expect(pager().querySelector('p')?.textContent).toBe('Page 1');
        cleanup();
        h.rows = fixture();
        renderList();
        expect(screen.queryByRole('navigation', { name: 'Request pages' })).toBeNull();
    });
});

describe('never on a client surface', () => {
    it('carries no plan, seat, upgrade, billing, rank, roster, module, office, duty-state, ETA or standing word', () => {
        renderList();
        const text = document.body.textContent ?? '';
        expect(text).not.toMatch(/\bplan\b|\bplans\b|\bseat|upgrade|billing|\brank\b|roster|\bmodule\b|\boffice\b|on duty|typically|median|\beta\b|standing|pickup|urgency|@\w+/i);
    });
});
