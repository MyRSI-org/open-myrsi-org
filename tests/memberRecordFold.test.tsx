import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react';
import { recordFor, recordFetch } from './fixtures/memberRecordPayload';
import type { PersonnelRecord, RecordEvent } from '../types';

// =============================================================================
// The record's layout, words and one-callsign rendering
// =============================================================================
// Renders of the real MemberRecord, one finding per block
//          viewport, which the sidebar and HR's / Admin's navs had already narrowed; the staff tools are a tab
//          at every width, never a column beside the record; the strip has no Service cell); the changes are the
//          history's Changes filter; no head, strip cell or history row names its owning module.

const ID = 11;

const h = vi.hoisted(() => ({ width: 0 }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5, name: 'Pilot Five', role: 'Member', roleId: 2, permissions: [] }, hasPermission: () => false }),
    useFormatDate: () => ({ prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: [], dutyMode: 'off', shiftFor: () => null }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ setIsManageSpecializationsModalOpen: vi.fn() }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ MemberAvatar: () => <span data-avatar="" />, default: ({ person }: { person?: { name: string } | null }) => <span data-chip="">{person?.name ?? ''}</span> }));

const MemberRecord = (await import('../components/views/personnel/record/MemberRecord')).default;
const { StubManage } = await import('./fixtures/stubManage');
const { Chip } = await import('../components/shared/ui');

/** A ResizeObserver that reports the record's width as `h.width` (jsdom lays nothing out). */
class FakeResizeObserver {
    private readonly cb: ResizeObserverCallback;
    constructor(cb: ResizeObserverCallback) { this.cb = cb; }
    observe() { this.cb([{ contentRect: { width: h.width } } as ResizeObserverEntry], this as unknown as ResizeObserver); }
    unobserve() { /* nothing */ }
    disconnect() { /* nothing */ }
}

const show = async (rec: PersonnelRecord, manage?: React.ReactNode, tab?: string) => {
    vi.stubGlobal('fetch', vi.fn(recordFetch({ [ID]: rec })));
    render(<MemberRecord userId={ID} manage={manage} tab={tab} />);
    await screen.findByRole('heading', { level: 2, name: rec.subject.name });
};
const section = (id: string) => document.querySelector(`[data-record-section="${id}"]`) as HTMLElement;
/** w6: a fold of the Private card (conduct, clearance history, own notes). */
const foldOf = (id: string) => document.querySelector(`[data-private-fold="${id}"]`) as HTMLElement;
const VIEWPORT_GRID = /(^|\s)(sm|md|lg|xl|2xl):grid-cols-/;
const event = (i: number): RecordEvent => ({ id: `e${i}`, kind: 'rank', fromLabel: 'Ensign', toLabel: 'Lieutenant', by: null, at: `2026-0${(i % 8) + 1}-01T00:00:00Z` });

beforeEach(() => { h.width = 0; });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('The record lays out by its own width', () => {
    it('the band, the cards and the header switch on container queries, never a viewport breakpoint', async () => {
        await show(recordFor(ID, 'Ann Able', { counts: { requests: { state: 'ok', data: 4 }, operations: { state: 'ok', data: 2 }, certifications: 1, commendations: 1 } }));
        const root = document.querySelector('[data-member-record]') as HTMLElement;
        const file = document.querySelector('[data-record-file]') as HTMLElement;
        const band = document.querySelector('[data-record-band]') as HTMLElement;
        const stacks = document.querySelector('[data-overview-grid]') as HTMLElement;
        expect(root.className).toContain('@container/file');
        expect(file.className).toContain('@container/record');
        // w6: one ruled strip of at most three figures, one column until the file is wide enough.
        expect(band.className).toContain('grid-cols-1');
        expect(band.className).toContain('@xl/record:grid-cols-2');
        expect(band.className).not.toMatch(VIEWPORT_GRID);
        // Two independent stacks (no card beside a hole), side by side by the file's width.
        expect(stacks.className).toContain('@3xl/record:grid-cols-[minmax(0,1fr)_300px]');
        expect(stacks.className).not.toMatch(VIEWPORT_GRID);
        expect(stacks.querySelectorAll(':scope > [data-overview-stack]')).toHaveLength(2);
        const header = document.querySelector('[data-record-header] > div') as HTMLElement;
        expect(header.className).toContain('@3xl/file:flex-row');
        expect(header.className).not.toMatch(/(^|\s)lg:flex-row/);
    });

    it('w6: the strip is Operations and Requests (and your reputation on your own), each a label over its figure; no owner word', async () => {
        await show(recordFor(ID, 'Ann Able', { counts: { requests: { state: 'ok', data: 4 }, operations: { state: 'ok', data: 2 }, certifications: 1, commendations: 1 } }));
        const keys = Array.from(document.querySelectorAll('[data-band-cell]')).map((c) => c.getAttribute('data-band-cell'));
        expect(keys).toEqual(['operations', 'requests']);
        const cell = document.querySelector('[data-band-cell="requests"]') as HTMLElement;
        expect((cell.querySelector('dt') as HTMLElement).textContent).toBe('Requests');
        expect((cell.querySelector('dd') as HTMLElement).textContent).toBe('4');
        expect(document.querySelector('[data-owner]')).toBeNull();
    });

    // The staff tools are the Manage tab at every width; there is no column beside the record to fold.
    it('at any width the staff tools are a tab: never a column beside the record, never an Actions sheet', async () => {
        for (const width of [500, 900, 1400]) {
            vi.stubGlobal('ResizeObserver', FakeResizeObserver);
            h.width = width;
            await show(recordFor(ID, 'Ann Able'), <StubManage />);
            expect(screen.queryByRole('complementary')).toBeNull();
            expect(screen.queryByRole('button', { name: 'Actions' })).toBeNull();
            expect(screen.queryByTestId('manage')).toBeNull();
            fireEvent.click(await screen.findByRole('tab', { name: 'Manage' }));
            expect(within(screen.getByRole('tabpanel', { name: 'Manage' })).getByTestId('manage')).toBeInTheDocument();
            cleanup();
            vi.unstubAllGlobals();
        }
    });
});

describe('Tenure and the join date said once', () => {
    it('no Changes card (the changes are the history’s Changes filter); no Service cell; the service line says tenure and the join date once', async () => {
        await show(recordFor(ID, 'Ann Able'));
        expect(section('record-service')).toBeNull();
        expect(document.querySelector('[data-band-cell="service"]')).toBeNull();
        const header = document.querySelector('[data-record-header]') as HTMLElement;
        expect(header.textContent).not.toMatch(/Member since/);
        expect(within(header.querySelector('[data-service-line]') as HTMLElement).getByText('Since 14 Mar 2024')).toBeInTheDocument();
        expect(document.body.textContent?.match(/14 Mar 2024/g)).toHaveLength(1);
    });
});

describe('Overview’s "Full history" moves focus to the history', () => {
    it('the Service tab opens on every kind, and focus lands on the history heading', async () => {
        const events = Array.from({ length: 8 }, (_, i) => event(i));
        await show(recordFor(ID, 'Ann Able', { events: { state: 'ok', data: events }, eventsMeta: { cap: 200, returned: 8, saturated: false, oldestIncludedAt: null } }));
        const link = within(section('record-latest')).getByRole('button', { name: /^Full history/ });
        link.focus();
        fireEvent.click(link);
        await waitFor(() => expect(document.activeElement).toBe(document.getElementById('record-history-title')));
        expect(screen.getByRole('tab', { name: /^Service/ })).toHaveAttribute('aria-selected', 'true');
        expect(within(section('record-history')).getByRole('button', { name: /^All/, pressed: true })).toBeInTheDocument();
    });

    it('from the case file (the embedded record) the link opens the full record, and focus still lands on its history', async () => {
        const events = Array.from({ length: 8 }, (_, i) => event(i));
        const rec = recordFor(ID, 'Ann Able', { events: { state: 'ok', data: events }, eventsMeta: { cap: 200, returned: 8, saturated: false, oldestIncludedAt: null } });
        vi.stubGlobal('fetch', vi.fn(recordFetch({ [ID]: rec })));
        // The mount navigates: the embedded record unmounts and the member's full record mounts on Service.
        function CaseThenRecord() {
            const [opened, setOpened] = React.useState<string | null>(null);
            return opened === null
                ? <MemberRecord userId={ID} variant="embedded" tab="record" onTab={(k) => setOpened(k)} />
                : <MemberRecord userId={ID} tab={opened} onTab={(k) => setOpened(k)} />;
        }
        render(<CaseThenRecord />);
        await screen.findByRole('heading', { level: 2, name: 'Ann Able' });
        fireEvent.click(within(section('record-latest')).getByRole('button', { name: /^Full history/ }));
        await waitFor(() => expect(document.activeElement).toBe(document.getElementById('record-history-title')));
        expect(screen.getByRole('tab', { name: /^Service/ })).toHaveAttribute('aria-selected', 'true');
    });
});

describe('The Private card says who reads it; no part names its owning module', () => {
    it('your own Private card says "You and People Ops only"; another member\'s names the member', async () => {
        await show(recordFor(ID, 'Ann Able', { isSelf: true, conduct: [], clearance: { level: 2, name: 'Confidential' } }));
        expect(within(section('record-private')).getByText('You and People Ops only')).toBeInTheDocument();
        cleanup();
        await show(recordFor(ID, 'Ann Able', { conduct: [] }));
        expect(within(section('record-private')).getByText('The member and People Ops only')).toBeInTheDocument();
    });

    it('w6: no card head and no Latest service row names its module', async () => {
        await show(recordFor(ID, 'Ann Able', { events: { state: 'ok', data: [event(1)] } }));
        expect(within(section('record-posts').querySelector('header') as HTMLElement).queryByText('People')).toBeNull();
        expect(within(section('record-awards-glance').querySelector('header') as HTMLElement).queryByText('Personnel')).toBeNull();
        const latest = section('record-latest');
        expect(latest.querySelectorAll('[data-history-kind]').length).toBeGreaterThan(0);
        expect(within(latest).queryByText('Personnel')).toBeNull();
    });
});

describe('One callsign rendering', () => {
    it('the header draws the callsign with the kit Chip, the same element the profile draws', async () => {
        await show(recordFor(ID, 'Ann Able', { subject: { ...recordFor(ID, 'Ann Able').subject, callsign: 'Ghost' } }));
        const inHeader = screen.getByTestId('record-callsign');
        const { container } = render(<Chip tone="accent" size="sm" data-testid="record-callsign">Ghost</Chip>);
        expect(inHeader.outerHTML).toBe((container.firstElementChild as HTMLElement).outerHTML);
    });
});

describe('No current level: the markers and the clearance history still show', () => {
    it('"No clearance", then the markers and the change list the server sent', async () => {
        await show(recordFor(ID, 'Ann Able', {
            isSelf: true,
            clearance: {
                level: null, name: null,
                markers: [{ id: 1, code: 'NOFORN', name: 'No foreign' }],
                history: [{ id: 9, userId: ID, adminId: 40, adminName: 'Cdr Vale', changesDescription: 'Clearance revoked', createdAt: '2026-03-12T00:00:00Z' }],
            },
        }));
        const line = document.querySelector('[data-record-clearance]') as HTMLElement;
        expect(line).toHaveAttribute('data-record-clearance', 'none');
        expect(within(line).getByText('No clearance')).toBeInTheDocument();
        expect(within(line).queryByText(/^L\d/)).toBeNull();
        expect(within(line).getByText('NOFORN')).toBeInTheDocument();
        const fold = foldOf('record-clearance');
        expect(within(fold).getByText('1 change')).toBeInTheDocument();
        expect(within(fold).getByText(/Clearance revoked/)).toBeVisible();
    });
});

// Fold 2: a clearance history the server could not read comes as `historyUnavailable: true` with no
// `history`. The slot says so, with Try again, never a vanished list that reads as "never changed".
describe('A clearance history that could not be read says so', () => {
    const calls: string[] = [];
    const showCounted = async (rec: PersonnelRecord) => {
        calls.length = 0;
        vi.stubGlobal('fetch', vi.fn(recordFetch({ [ID]: rec }, calls)));
        render(<MemberRecord userId={ID} />);
        await screen.findByRole('heading', { level: 2, name: rec.subject.name });
    };

    it('with a level: the level, then "Couldn\'t read this section." and Try again, which reads the record again', async () => {
        await showCounted(recordFor(ID, 'Ann Able', { isSelf: true, clearance: { level: 2, name: 'Confidential', historyUnavailable: true } }));
        expect(within(document.querySelector('[data-record-clearance]') as HTMLElement).getByText('L2')).toBeInTheDocument();
        const card = foldOf('record-clearance');
        expect(within(card).getByText("Couldn't read this section.")).toBeVisible();
        expect(within(card).queryByText(/changes?$/)).toBeNull();
        const before = calls.length;
        fireEvent.click(within(card).getByRole('button', { name: 'Try again' }));
        await waitFor(() => expect(calls.length).toBe(before + 1));
    });

    it('no level and no markers: the card still stands, "No clearance" over the unavailable history', async () => {
        await showCounted(recordFor(ID, 'Ann Able', { isSelf: true, clearance: { level: null, name: null, historyUnavailable: true } }));
        const card = foldOf('record-clearance');
        expect(card).not.toBeNull();
        expect(within(document.querySelector('[data-record-clearance]') as HTMLElement).getByText('No clearance')).toBeInTheDocument();
        expect(within(card).getByText("Couldn't read this section.")).toBeVisible();
        expect(within(card).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    });

    it('a history that was read never shows the unavailable line', async () => {
        await showCounted(recordFor(ID, 'Ann Able', { isSelf: true, clearance: { level: 2, name: 'Confidential', history: [] } }));
        const card = foldOf('record-clearance');
        expect(within(card).getByText('0 changes')).toBeInTheDocument();
        expect(within(card).getByText('No changes on record.')).toBeInTheDocument();
        expect(within(card).queryByText("Couldn't read this section.")).toBeNull();
    });
});

// The request-withheld reason reads as product words.
describe('The history\'s withheld request reason', () => {
    it('a peer who sees the count and no rows is told who does', async () => {
        await show(recordFor(ID, 'Ann Able'), undefined, 'service');
        await waitFor(() => expect(section('record-history').textContent).toContain('Only the member and dispatch see these.'));
    });
});
