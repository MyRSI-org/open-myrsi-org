import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, act, cleanup } from '@testing-library/react';
import { OperationStatus, OperationType, type HydratedOperation } from '../types';

// =============================================================================
// The Operations Centre's List view
// =============================================================================
// With nothing stored the Centre opens on the List; a stored Lanes or calendar choice still wins. One row per
// operation the lanes read (Org Dashboard 1c: a status rail and the lane's word, the flags inline, the row expanding
// underneath), the lanes as the counted quick row, a row opening its operation as a lane row does, and a PIN operation
// off the viewer's roster saying when it runs and nothing else, opening on the code.

const MODE_KEY = 'myrsi.operations.centre.mode';

const h = vi.hoisted(() => {
    const state = {
        perms: new Set<string>(['operations:view']),
        ops: [] as unknown[],
        refreshOperations: vi.fn(),
        joinOperation: vi.fn(),
        setActiveView: vi.fn(),
        viewOperationDetails: vi.fn(),
        rpc: vi.fn(),
    };
    return Object.assign(state, {
        fmt: Object.assign(() => '', { date: () => '', time: () => '', prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
    });
});

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5, name: 'Kael', organizationId: 'org-1' }, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ refreshOperations: h.refreshOperations, isFetching: {}, rpcAction: h.rpc, orgMeta: { features: {} } }),
}));
vi.mock('../contexts/OperationsContext', () => ({
    useOperations: () => ({
        operations: h.ops, operationsUnavailable: false, operationsLoaded: true, operationTemplates: [],
        joinOperation: h.joinOperation, acceptOperationInvite: vi.fn(), declineOperationInvite: vi.fn(),
    }),
}));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ setActiveView: h.setActiveView, viewOperationDetails: h.viewOperationDetails }),
}));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ openOperationTemplatesModal: vi.fn() }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: async () => true }) }));

const { default: OperationsCentre } = await import('../components/views/operations/centre/OperationsCentre');

const NOW = Date.parse('2026-09-15T17:50:00Z');
const iso = (s: string) => new Date(s).toISOString();
let n = 0;
const op = (p: Partial<HydratedOperation> & { name: string }): HydratedOperation => ({
    id: `0000${(++n).toString(16).padStart(4, '0')}-0000-4000-8000-000000000000`, ownerId: 7, owner: { id: 7, name: 'Rhea Voss' } as HydratedOperation['owner'],
    organizationId: 'org-1', status: OperationStatus.Scheduled, type: OperationType.PvE, description: 'Sweep the belt.', tracksUec: false, totalUec: 0, totalCosts: 0,
    payoutMode: 'equal', createdAt: iso('2026-09-10T10:00:00Z'), updatedAt: iso('2026-09-10T10:00:00Z'), isSpecial: false, clearanceLevel: 0,
    isTraining: false, limitingMarkers: [], participants: [], log: [], isJoint: false, commsPlan: [{ label: 'MED-NET' }],
    viewer: { staff: false, deputy: false, onRoster: false },
    ...p,
} as HydratedOperation);
const stub = () => ({
    ...op({ name: 'OP NIGHTSHADE the secret one', scheduledStart: iso('2026-09-15T22:00:00Z') }),
    withheld: 'code' as const, isSpecial: true, participants: [], seatSummary: undefined,
});
const at = (day: number, hour: number) => iso(`2026-09-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:00:00Z`);

const list = () => screen.getByTestId('ops-list');
const rows = () => within(list()).getAllByRole('row').filter((r) => r.getAttribute('tabindex') === '0');
const rowOf = (name: string) => screen.getByText(name).closest('[role="row"]') as HTMLElement;

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    h.perms = new Set(['operations:view']);
    h.ops = [];
    for (const f of [h.refreshOperations, h.joinOperation, h.setActiveView, h.viewOperationDetails, h.rpc]) f.mockReset();
    h.rpc.mockResolvedValue(null);
    h.refreshOperations.mockResolvedValue(undefined);
    try { window.localStorage.removeItem(MODE_KEY); } catch { /* none */ }
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('List is the view with nothing stored; a stored choice still wins', () => {
    it('no stored mode: the List, the switch reading List · Lanes · Calendar; choosing Lanes is remembered', () => {
        h.ops = [op({ name: 'OP LANTERN', scheduledStart: at(15, 20) })];
        render(<OperationsCentre />);
        expect(list()).toBeInTheDocument();
        expect(screen.queryByTestId('lane-tonight')).toBeNull();
        const radios = within(screen.getByRole('radiogroup', { name: 'Operations view' })).getAllByRole('radio');
        expect(radios.map((r) => r.textContent?.trim())).toEqual(['List', 'Lanes', 'Calendar']);
        expect(screen.getByRole('radio', { name: /List/ })).toBeChecked();
        fireEvent.click(screen.getByRole('radio', { name: /Lanes/ }));
        expect(screen.getByTestId('lane-tonight')).toBeInTheDocument();
        expect(window.localStorage.getItem(MODE_KEY)).toBe('lanes');
        fireEvent.click(screen.getByRole('radio', { name: /List/ }));
        expect(window.localStorage.getItem(MODE_KEY)).toBe('list');
    });

    it('a stored Lanes opens the lanes, a stored calendar scale the calendar, a stored List the list', () => {
        h.ops = [op({ name: 'OP LANTERN', scheduledStart: at(15, 20) })];
        window.localStorage.setItem(MODE_KEY, 'lanes');
        render(<OperationsCentre />);
        expect(screen.getByTestId('lane-tonight')).toBeInTheDocument();
        expect(screen.queryByTestId('ops-list')).toBeNull();
        cleanup();
        window.localStorage.setItem(MODE_KEY, 'week');
        render(<OperationsCentre />);
        expect(screen.getByRole('radio', { name: /Calendar/ })).toBeChecked();
        expect(screen.queryByTestId('ops-list')).toBeNull();
        cleanup();
        window.localStorage.setItem(MODE_KEY, 'list');
        render(<OperationsCentre />);
        expect(list()).toBeInTheDocument();
    });
});

describe('one row per operation the lanes read', () => {
    it('every lane in the lanes\' order, each row its rail and the lane\'s word, the flags inline', () => {
        h.ops = [
            op({ name: 'OP LATER', scheduledStart: at(28, 19) }),
            op({ name: 'OP TONIGHT', scheduledStart: at(15, 20), isJoint: true, alliedOrgs: [], isTraining: true }),
            op({ name: 'OP LIVE', status: OperationStatus.Active, scheduledStart: at(15, 17), activeStartTime: at(15, 17) }),
            op({ name: 'OP DRAFT', status: OperationStatus.Planning, viewer: { staff: true, deputy: false, onRoster: true } }),
        ];
        render(<OperationsCentre />);
        expect(rows().map((r) => within(r).getByTestId('ops-list-status').getAttribute('data-lane'))).toEqual(['live', 'tonight', 'later', 'planning']);
        const tonight = rowOf('OP TONIGHT');
        expect(within(tonight).getByTestId('ops-list-status')).toHaveTextContent('Tonight');
        expect(tonight).toHaveTextContent('Joint · 1 org');
        expect(tonight).toHaveTextContent('Training');
        expect(rowOf('OP DRAFT')).toHaveTextContent(/Draft · \d+%/);
    });

    // The Operations sweep: a Still-planning row's progress showed only in the opened row on a phone (the inline flags are
    // hidden there), and from 640 to 767px the Operation column cut names.
    it("a draft's progress rides the phone line, unopened; the name wraps below md and is cut only from md", () => {
        h.ops = [op({ name: 'OP DRAFT WITH A LONG NAME', status: OperationStatus.Planning, viewer: { staff: true, deputy: false, onRoster: true } })];
        render(<OperationsCentre />);
        const row = within(list()).getByText('OP DRAFT WITH A LONG NAME').closest('[role="row"]') as HTMLElement;
        const draft = within(within(row).getByTestId('ops-list-phone-line')).getByTestId('ops-list-phone-draft');
        expect(draft).toHaveTextContent(/^Draft · \d+%$/);
        expect(draft).toHaveClass('sm:hidden');
        expect(screen.queryByTestId('ops-list-expanded')).toBeNull();
        const name = within(row).getByTestId('ops-list-name');
        expect(name).toHaveClass('md:truncate', 'break-words');
        expect(name).not.toHaveClass('truncate');
    });

    it('An overlap that names a classified operation carries its mark, on the phone line and the flag; an open one\'s does not', () => {
        h.ops = [
            op({ name: 'OP ANVIL', scheduledStart: at(17, 19), scheduledEnd: at(17, 22) }),
            op({ name: 'OP BRAZIER', scheduledStart: at(17, 20), scheduledEnd: at(17, 23), clearanceLevel: 2 }),
        ];
        render(<OperationsCentre />);
        const inList = (name: string) => within(list()).getAllByText(name).map((n) => n.closest('[role="row"]')).find(Boolean) as HTMLElement;
        for (const n of within(inList('OP ANVIL')).getAllByText('BRAZIER')) expect(n).toHaveAttribute('data-capture', 'classified');
        expect(within(inList('OP ANVIL')).getAllByText('BRAZIER').length).toBeGreaterThan(1);
        for (const n of within(list()).getAllByText('ANVIL')) expect(n).not.toHaveAttribute('data-capture');
    });

    it('a row\'s phone line says its seats and an overlap under the name, as a lane row\'s does, unopened; a withheld row\'s says neither', () => {
        h.ops = [
            op({ name: 'OP ANVIL', scheduledStart: at(17, 19), scheduledEnd: at(17, 22), seatSummary: { claimed: 9, total: 12, mine: null } }),
            op({ name: 'OP BRAZIER', scheduledStart: at(17, 20), scheduledEnd: at(17, 23) }),
            stub(),
        ];
        render(<OperationsCentre />);
        // The List's own row for a name (the seats panel names an operation too).
        const inList = (name: string) => within(list()).getByText(name).closest('[role="row"]') as HTMLElement;
        const anvil = within(inList('OP ANVIL')).getByTestId('ops-list-phone-line');
        expect(anvil).toHaveTextContent('9 of 12 seats');
        expect(anvil).toHaveTextContent('Overlaps BRAZIER');
        expect(within(inList('OP BRAZIER')).getByTestId('ops-list-phone-line')).toHaveTextContent(/^Overlaps ANVIL$/);
        expect(screen.queryByTestId('ops-list-expanded')).toBeNull();
        expect(within(inList('Classified · code required')).queryByTestId('ops-list-phone-line')).toBeNull();
    });

    it('the lanes are the counted quick row: a lane narrows the rows, Clear all brings them back', () => {
        h.ops = [
            ...[20, 21, 22].map((hr, i) => op({ name: `OP TONIGHT ${i}`, scheduledStart: at(15, hr) })),
            ...[16, 17, 18].map((d, i) => op({ name: `OP WEEK ${i}`, scheduledStart: at(d, 19) })),
            op({ name: 'OP LATER 0', scheduledStart: at(28, 19) }),
        ];
        render(<OperationsCentre />);
        const bar = within(screen.getByRole('search', { name: 'Filter operations' }));
        expect(rows()).toHaveLength(7);
        fireEvent.click(bar.getByRole('button', { name: 'This week 3' }));
        expect(rows().map((r) => r.textContent)).toEqual([expect.stringContaining('OP WEEK 0'), expect.stringContaining('OP WEEK 1'), expect.stringContaining('OP WEEK 2')]);
        fireEvent.click(bar.getAllByRole('button', { name: 'Clear all' })[0]);
        expect(rows()).toHaveLength(7);
    });
});

describe('a row opens its operation; its chevron opens the brief under it', () => {
    it('a click on the row opens the operation; the answer on it is its own button', async () => {
        const lantern = op({ name: 'OP LANTERN', scheduledStart: at(15, 20), myIntent: null } as Partial<HydratedOperation> & { name: string });
        h.ops = [lantern];
        render(<OperationsCentre />);
        fireEvent.click(rowOf('OP LANTERN'));
        expect(h.viewOperationDetails).toHaveBeenCalledWith(lantern);
        h.viewOperationDetails.mockReset();
        await act(async () => { fireEvent.click(within(rowOf('OP LANTERN')).getAllByRole('button', { name: "I'm in" })[0]); });
        expect(h.rpc).toHaveBeenCalledWith('operation:set_intent', { operationId: lantern.id, intent: 'in' });
        expect(h.viewOperationDetails).not.toHaveBeenCalled();
    });

    it('Enter on a focused row opens it too; the chevron shows the briefing and the commander, with the way in', () => {
        const lantern = op({ name: 'OP LANTERN', scheduledStart: at(15, 20) });
        h.ops = [lantern];
        render(<OperationsCentre />);
        fireEvent.keyDown(rowOf('OP LANTERN'), { key: 'Enter' });
        expect(h.viewOperationDetails).toHaveBeenCalledWith(lantern);
        h.viewOperationDetails.mockReset();
        fireEvent.click(within(rowOf('OP LANTERN')).getByRole('button', { name: 'Expand row' }));
        const under = screen.getByTestId('ops-list-expanded');
        expect(under).toHaveTextContent('Sweep the belt.');
        expect(under).toHaveTextContent('Rhea Voss');
        expect(h.viewOperationDetails).not.toHaveBeenCalled();
        fireEvent.click(within(under).getByRole('button', { name: /Open the operation/ }));
        expect(h.viewOperationDetails).toHaveBeenCalledWith(lantern);
    });
});

describe('a PIN operation off the roster, as the lanes have it (isWithheld)', () => {
    it('when it runs and nothing else: never its name; the row and its button open the code, never the operation', async () => {
        h.ops = [stub()];
        render(<OperationsCentre />);
        const row = rowOf('Classified · code required');
        expect(row).toHaveTextContent('22:00');
        expect(row).toHaveTextContent('Details withheld until you enter the code');
        expect(screen.queryByText(/NIGHTSHADE/)).toBeNull();
        fireEvent.click(row);
        expect(await screen.findByRole('dialog')).toBeInTheDocument();
        expect(h.viewOperationDetails).not.toHaveBeenCalled();
        fireEvent.click(within(row).getByRole('button', { name: 'Expand row' }));
        expect(screen.getByTestId('ops-list-expanded')).toHaveTextContent('Details withheld until you enter the code.');
        expect(screen.getByTestId('ops-list-expanded')).not.toHaveTextContent(/NIGHTSHADE|Sweep the belt/);
    });
});

// Every card's header is the org's accent; grey only with a reason.
describe('the Centre\'s card headers are the accent', () => {
    it('each lane\'s head (Live now in the ok tone, the state it names) and the rail\'s', () => {
        window.localStorage.setItem(MODE_KEY, 'lanes');
        h.ops = [
            op({ name: 'OP LIVE', status: OperationStatus.Active, scheduledStart: at(15, 17), activeStartTime: at(15, 17) }),
            op({ name: 'OP TONIGHT', scheduledStart: at(15, 20) }),
            op({ name: 'OP WEEK', scheduledStart: at(17, 19) }),
            op({ name: 'OP LATER', scheduledStart: at(28, 19) }),
            op({ name: 'OP DRAFT', status: OperationStatus.Planning, viewer: { staff: true, deputy: false, onRoster: true } }),
        ];
        render(<OperationsCentre />);
        expect(screen.getByRole('heading', { name: 'Live now' }).className).toMatch(/\btext-ok\b/);
        for (const lane of ['Tonight', 'This week', 'Later', 'Still planning']) {
            expect(screen.getByRole('heading', { name: lane }).className, lane).toMatch(/\btext-accent\b/);
        }
        expect(screen.getByRole('heading', { name: 'Seats still to fill' }).className).toMatch(/\btext-accent\b/);
    });
});

// rel-screen (release list, Screen): a late operation (Tonight, its start passed, not live) reads as the lanes say it: the word
// LATE on its countdown and the risk tone, never the warn tone alone (the Amber preset's own hue).
describe('a late operation in the List', () => {
    it('says LATE on its countdown in the risk tone; one still ahead says only its countdown', () => {
        h.ops = [
            op({ name: 'OP OVERDUE', scheduledStart: at(15, 17) }),
            op({ name: 'OP TONIGHT', scheduledStart: at(15, 20) }),
        ];
        render(<OperationsCentre />);
        // The row draws its when words at each width (the wide cell and the narrow line): every one says it.
        const lateWhens = within(rowOf('OP OVERDUE')).getAllByText(/LATE · T\+50M/).map((el) => el.parentElement as HTMLElement);
        expect(lateWhens.length).toBeGreaterThan(0);
        for (const w of lateWhens) {
            expect(w.className).toMatch(/\btext-risk\b/);
            expect(w.className).not.toMatch(/\btext-warn\b/);
        }
        for (const w of within(rowOf('OP TONIGHT')).getAllByText(/T-2H 10M/).map((el) => el.parentElement as HTMLElement)) {
            expect(w.className).toMatch(/\btext-dim\b/);
        }
        expect(within(rowOf('OP TONIGHT')).queryByText(/LATE/)).toBeNull();
    });

    it('The countdown that holds the LATE word is itself in the risk tone, never the faint grey', () => {
        h.ops = [op({ name: 'OP OVERDUE', scheduledStart: at(15, 17) }), op({ name: 'OP TONIGHT', scheduledStart: at(15, 20) })];
        render(<OperationsCentre />);
        const lates = within(rowOf('OP OVERDUE')).getAllByText(/LATE · T\+50M/);
        expect(lates.length).toBeGreaterThan(0);
        for (const el of lates) {
            expect(el.className).toMatch(/\btext-risk\b/);
            expect(el.className).not.toMatch(/\btext-faint\b/);
        }
        for (const el of within(rowOf('OP TONIGHT')).getAllByText(/T-2H 10M/)) expect(el.className).toMatch(/\btext-faint\b/);
    });

    // verify (rel-screen): "LATE · " made the When words wider than their 136px track, and RowTable cuts a cell, so a row an
    // hour or more late lost its countdown to an ellipsis. font-mono is JetBrains Mono: every glyph advances 600/1000 em.
    it('the When track holds every late form whole, from an hour late to 999 days, at every width the cell shows', () => {
        const ADVANCE_PX = 0.6 * 11;
        const minsAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();
        h.ops = [
            op({ name: 'OP HOUR LATE', scheduledStart: minsAgo(65) }),
            op({ name: 'OP DAY LATE', scheduledStart: minsAgo(2 * 1440 + 3 * 60) }),
            op({ name: 'OP SAME DAY', scheduledStart: at(15, 0) }),
            op({ name: 'OP FORGOTTEN', scheduledStart: minsAgo(999 * 1440 + 23 * 60 + 30) }),
        ];
        render(<OperationsCentre />);
        const table = within(list()).getByRole('table');
        const whenIdx = within(table).getAllByRole('columnheader').findIndex((c) => c.textContent?.trim() === 'When');
        expect(whenIdx).toBeGreaterThan(0);
        const whens = ['OP HOUR LATE', 'OP DAY LATE', 'OP SAME DAY', 'OP FORGOTTEN'].map((name) => within(rowOf(name)).getAllByRole('cell')[whenIdx].textContent ?? '');
        expect(whens).toEqual(['16:45 · LATE · T+1H 05M', '14:50 · LATE · T+2D 3H', '00:00 · LATE · T+17H 50M', expect.stringMatching(/^\d\d:\d\d · LATE · T\+999D 23H$/)]);
        for (const band of ['sm', 'md', 'lg', 'xl']) {
            // The status, operation and when columns show from sm, so the When track sits at the header's index in every band's template.
            const tracks = table.style.getPropertyValue(`--rt-cols-${band}`).match(/minmax\([^)]*\)|\S+/g) ?? [];
            const px = /^(\d+(?:\.\d+)?)px$/.exec(tracks[whenIdx] ?? '');
            expect(px, `${band}: ${tracks.join(' ')}`).not.toBeNull();
            for (const words of whens) expect(words.length * ADVANCE_PX, `${band}: ${words}`).toBeLessThanOrEqual(Number(px![1]));
        }
    });
});
