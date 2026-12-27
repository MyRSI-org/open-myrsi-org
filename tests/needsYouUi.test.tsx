import React from 'react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';

// =============================================================================
// Action required, rendered over what `people_needs_you` answers. A lead or a sponsor sees their own rows and nothing else (no
// unclaimed band, no Claim, no org month); a caseworker's unclaimed cases carry Claim, red past the SLA; Claim is hidden
// without the permission; one HR officer collapses Unclaimed to a line; Yours is oldest first with ONE verb a row and pages at
// 25. In the shell: the section's count is the viewer's own work, red only when some of it is overdue and never pulsing, and
// the header's facts are facts only.
// =============================================================================

const h = vi.hoisted(() => ({
    needs: null as unknown,
    perms: ['hr:view', 'hr:recruiter'] as string[],
    fmt: Object.assign((s: string) => s, { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 3, name: 'Pilot Three', role: 'Member', roleId: 2 }, hasPermission: (p: string) => h.perms.includes(p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: { hr: { enabled: true } }, clientRoleId: 1 }, isFetching: {}, refreshHR: async () => undefined }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => vi.fn() }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn() }) }));
vi.mock('../contexts/HRContext', () => ({ useHR: () => ({ hrApplicants: [], hrJobs: [], hrInterviews: [], hrTransfers: [] }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [] }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ openAddProspectModal: vi.fn(), openCreateJobModal: vi.fn() }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({
        peopleOpsPage: 'needs-you', peopleOpsTab: null, peopleOpsAct: null,
        openPeopleOps: vi.fn(), replacePeopleOps: vi.fn(), clearPeopleOpsAct: vi.fn(), openConsole: vi.fn(),
        setSelectedCaseFile: vi.fn(), setActiveView: vi.fn(),
    }),
}));
vi.mock('../components/views/peopleOps/peopleOpsClient', async (orig) => ({
    ...(await orig<typeof import('../components/views/peopleOps/peopleOpsClient')>()),
    readNeedsYou: async () => h.needs,
    readOfficerCount: async () => 3,
}));

import NeedsYouPage, { type NeedsYouPageProps } from '../components/views/peopleOps/needsYou/NeedsYouPage';
import PeopleOpsView from '../components/views/peopleOps/shell/PeopleOpsView';
import { landNeedsYou, type NeedsYouRead } from '../components/views/peopleOps/peopleOpsClient';
import { caseRefOf } from '../lib/sanctions';

const DAY = 86_400_000;
const NOW = Date.parse('2026-10-18T12:00:00Z');
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const band = (rows: unknown[], o: Record<string, unknown> = {}) => ({ rows, meta: null, more: false, ...o });
const owed = (id: number, source: string, days: number) => ({ id, type: 'x', source, sourceId: 'y', title: `Owed ${id}`, link: `people-ops`, createdAt: ago(days) });
const interview = (n: number, inDays: number) => ({ id: uuid(100 + n), withheld: false, applicationId: uuid(200 + n), candidateName: `Candidate ${n}`, scheduledAt: new Date(NOW + inDays * DAY).toISOString(), completedAt: null, status: 'Scheduled', templateId: null, interviewerId: 3, panelIds: [] });
const caseRow = (n: number, days: number, overdue = false) => ({
    id: uuid(n), withheld: false, level: 'full', canWrite: true, kind: 'conduct', tier: 'routine', subject: { userId: 40 + n, name: `Case subject ${n}`, handle: null },
    ladderStage: 'reported', stageId: null, ownerId: null, outcome: null, createdAt: ago(days), stageDueAt: overdue ? ago(1) : null, overdue,
});

/** A lead's or a sponsor's read: owed rows and interviews, no case bands, no month (the server sends none). */
const LEAD: NeedsYouRead = landNeedsYou({ peopleNeedsYou: {
    owed: band([owed(1, 'hr_transfer_stage', 2), owed(2, 'hr_sponsor', 6)]), interviews: band([interview(1, 1)]), owned: null, unclaimed: null, month: null,
} });
/** A caseworker's read: one owned case, two unclaimed (one past the SLA), the month's counts. */
const CASEWORKER: NeedsYouRead = landNeedsYou({ peopleNeedsYou: {
    owed: band([owed(1, 'clearance_review', 3)]), interviews: band([]),
    owned: band([caseRow(5, 10)]), unclaimed: band([caseRow(6, 2), caseRow(7, 9, true)]), month: { opened: 4, decided: null },
} });

const props = (read: NeedsYouRead, o: Partial<NeedsYouPageProps> = {}): NeedsYouPageProps => ({
    status: 'ready', read, now: NOW, canClaim: true, officers: 3, onOpenLink: vi.fn(), onOpenCase: vi.fn(), onOpenInterviews: vi.fn(),
    onClaim: vi.fn(async () => undefined), onRetry: vi.fn(), ...o,
});
const rowsOf = (band: string) => Array.from(document.querySelectorAll(`[data-needs-you-band="${band}"] [data-needs-you-row]`)) as HTMLElement[];

afterEach(cleanup);
beforeEach(() => { h.perms = ['hr:view', 'hr:recruiter']; });

describe('Action required: a lead or a sponsor sees their own rows only', () => {
    it('draws their owed rows and interviews, and no unclaimed band, Claim or org month', () => {
        render(<NeedsYouPage {...props(LEAD, { canClaim: false })} />);
        expect(rowsOf('yours').map((r) => r.getAttribute('data-needs-you-row'))).toEqual(['owed:2', 'owed:1', `interview:${uuid(101)}`]);
        expect(document.querySelector('[data-needs-you-band="unclaimed"]')).toBeNull();
        expect(document.querySelector('[data-unclaimed-collapsed]')).toBeNull();
        expect(screen.queryByRole('button', { name: /^Claim/ })).toBeNull();
        expect(document.querySelector('[data-needs-you-month]')).toBeNull();
    });

    it('each row says its kind, subject, stage or what it blocks, its age, and ONE verb', () => {
        const onOpenLink = vi.fn();
        const onOpenInterviews = vi.fn();
        render(<NeedsYouPage {...props(LEAD, { onOpenLink, onOpenInterviews, canClaim: false })} />);
        const [sponsor, transfer, iv] = rowsOf('yours');
        expect(sponsor.textContent).toContain('Sponsor');
        expect(sponsor.textContent).toContain('Their application');
        expect(sponsor.querySelector('[data-age]')?.textContent).toBe('6d');
        expect(within(transfer).getAllByRole('button')).toHaveLength(1);
        fireEvent.click(within(transfer).getByRole('button', { name: /^Answer/ }));
        expect(onOpenLink).toHaveBeenCalledWith('people-ops');
        fireEvent.click(within(iv).getByRole('button', { name: /^Conduct/ }));
        expect(onOpenInterviews).toHaveBeenCalled();
    });
});

describe('Action required: the unclaimed band', () => {
    it('Claim on each unclaimed case, oldest first; past the SLA the age is red', async () => {
        const onClaim = vi.fn(async () => undefined);
        render(<NeedsYouPage {...props(CASEWORKER, { onClaim })} />);
        const [late, fresh] = rowsOf('unclaimed');
        expect(within(fresh).getByRole('button', { name: /^Claim/ })).toBeInTheDocument();
        expect(late.getAttribute('data-needs-you-row')).toBe(`case:${uuid(7)}`);
        const lateAge = late.querySelector('[data-age]') as HTMLElement;
        expect(lateAge).toHaveAttribute('data-overdue');
        expect(lateAge.className).toMatch(/text-risk/);
        expect(lateAge.textContent).toBe('+1d');
        expect(fresh.querySelector('[data-age]')).not.toHaveAttribute('data-overdue');
        expect(fresh.querySelector('[data-age]')?.className).not.toMatch(/text-risk/);
        fireEvent.click(within(late).getByRole('button', { name: /^Claim/ }));
        await waitFor(() => expect(onClaim).toHaveBeenCalledWith(uuid(7)));
        // The org this month: facts, and a count it could not read says so (never a 0).
        const month = document.querySelector('[data-needs-you-month]') as HTMLElement;
        expect(month.textContent).toContain('Cases opened');
        expect(month.querySelector('[data-tally-item="decided"] [data-tally-unavailable]')).not.toBeNull();
    });

    // An unowned Restricted case read as its row cannot be claimed (taking needs full access), so a manager's verb on it is
    // Give (hr:reassign_case, the officers less the viewer); anyone else's is Open.
    it('an unowned Restricted case read as its row: Give for a manager, to a caseworker never themselves; Open otherwise', async () => {
        const restricted = { ...caseRow(8, 4), level: 'row', tier: 'restricted', kind: 'vetting' };
        const read = landNeedsYou({ peopleNeedsYou: { owed: band([]), interviews: band([]), owned: band([]), unclaimed: band([restricted, caseRow(6, 2)]), month: null } });
        const onGive = vi.fn(async () => undefined);
        const readOfficers = vi.fn(async () => [{ id: 3, name: 'Myself' }, { id: 31, name: 'Ana Ruiz' }]);
        render(<NeedsYouPage {...props(read, { give: { selfId: 3, readOfficers, onGive } })} />);
        const [row, full] = rowsOf('unclaimed');
        expect(row.getAttribute('data-needs-you-row')).toBe(`case:${uuid(8)}`);
        expect(within(full).getByRole('button', { name: /^Claim/ })).toBeInTheDocument();
        expect(within(row).queryByRole('button', { name: /^Claim/ })).toBeNull();
        fireEvent.click(within(row).getByRole('button', { name: /^Give/ }));
        const to = await screen.findByTestId('needs-you-give-to') as HTMLSelectElement;
        expect(Array.from(to.options).map((o) => o.value)).toEqual(['', '31']);
        fireEvent.change(to, { target: { value: '31' } });
        fireEvent.click(screen.getByTestId('needs-you-give-save'));
        await waitFor(() => expect(onGive).toHaveBeenCalledWith(uuid(8), 31));
        await waitFor(() => expect(screen.queryByTestId('needs-you-give')).toBeNull());
        cleanup();
        render(<NeedsYouPage {...props(read)} />);
        const [plain] = rowsOf('unclaimed');
        expect(within(plain).getByRole('button', { name: /^Open/ })).toBeInTheDocument();
        expect(within(plain).queryByRole('button', { name: /^Give/ })).toBeNull();
    });

    it('Claim is hidden, never greyed, without the permission to claim', () => {
        render(<NeedsYouPage {...props(CASEWORKER, { canClaim: false })} />);
        expect(rowsOf('unclaimed')).toHaveLength(2);
        expect(screen.queryByRole('button', { name: /^Claim/ })).toBeNull();
    });

    it('collapses to one line while one person holds an HR permission, and opens on request', () => {
        render(<NeedsYouPage {...props(CASEWORKER, { officers: 1 })} />);
        expect(document.querySelector('[data-needs-you-band="unclaimed"]')).toBeNull();
        const line = document.querySelector('[data-unclaimed-collapsed]') as HTMLElement;
        expect(line.textContent).toContain('Unclaimed · 2');
        fireEvent.click(within(line).getByRole('button', { name: 'Show them' }));
        expect(rowsOf('unclaimed')).toHaveLength(2);
    });

    it('an owned case whose file the app cannot open keeps its row and loses its Open', () => {
        render(<NeedsYouPage {...props(CASEWORKER, { canOpenCase: () => false })} />);
        const owned = rowsOf('yours').find((r) => r.getAttribute('data-needs-you-row') === `case:${uuid(5)}`) as HTMLElement;
        expect(owned).toBeDefined();
        expect(within(owned).queryByRole('button')).toBeNull();
    });
});

describe('Action required: order and paging', () => {
    it('Yours reads oldest first and pages at 25', () => {
        const many = landNeedsYou({ peopleNeedsYou: { owed: band(Array.from({ length: 30 }, (_, i) => owed(i + 1, 'hr_sponsor', i))), interviews: band([]), owned: null, unclaimed: null, month: null } });
        render(<NeedsYouPage {...props(many)} />);
        const first = rowsOf('yours');
        expect(first).toHaveLength(25);
        expect(first[0].getAttribute('data-needs-you-row')).toBe('owed:30');
        fireEvent.click(screen.getByRole('button', { name: /^Next/ }));
        expect(rowsOf('yours')).toHaveLength(5);
        expect(rowsOf('yours')[4].getAttribute('data-needs-you-row')).toBe('owed:1');
    });
});

describe('Action required in the shell: the count and the facts', () => {
    const shellRead = (overdue: boolean) => ({ peopleNeedsYou: {
        owed: band([owed(1, 'hr_case_response', 1)]), interviews: band([]),
        owned: band([caseRow(5, 3, overdue)]), unclaimed: band([caseRow(6, 2)]), month: null,
    } });

    it('the section count is the viewer\'s own work, quiet when nothing is overdue', async () => {
        h.needs = landNeedsYou(shellRead(false));
        render(<PeopleOpsView />);
        await waitFor(() => expect(document.querySelector('[data-section-count]')?.textContent).toContain('2'));
        const pill = document.querySelector('[data-section-count]') as HTMLElement;
        expect(pill).not.toHaveAttribute('data-tone');
        expect(document.querySelector('[data-meta-facts]')?.textContent).toBe('2 yours · 1 unclaimed');
    });

    it('a seat recusal now refuses is drawn in Yours but never counted in the section\'s count', async () => {
        const read = shellRead(false);
        const seat = { handle: `h1_${'a'.repeat(48)}`, withheld: true, scheduledAt: new Date(NOW + DAY).toISOString(), seatRecused: true };
        h.needs = landNeedsYou({ peopleNeedsYou: { ...read.peopleNeedsYou, interviews: band([seat]) } });
        render(<PeopleOpsView />);
        await waitFor(() => expect(rowsOf('yours')).toHaveLength(3));
        expect(document.querySelector('[data-section-count]')?.textContent).toContain('2');
        expect(document.querySelector('[data-section-count]')?.textContent).not.toContain('3');
    });

    it('red only when something of theirs is overdue, and never pulsing', async () => {
        h.needs = landNeedsYou(shellRead(true));
        render(<PeopleOpsView />);
        await waitFor(() => expect(document.querySelector('[data-section-count]')).toHaveAttribute('data-tone', 'risk'));
        const pill = document.querySelector('[data-section-count]') as HTMLElement;
        expect(pill.className).not.toMatch(/pulse/);
        expect(pill.closest('[class*="pulse"]')).toBeNull();
        expect(document.querySelector('[data-meta-facts]')?.textContent).toBe('2 yours · 1 unclaimed · 1 overdue');
        expect(document.querySelector('[data-fact-tone="risk"]')?.textContent).toBe('1 overdue');
    });
});

describe("Action required: a withheld case's id never reaches the page", () => {
    it('keys a withheld row by its place, so neither its id nor the reference a fine names it by is drawn', () => {
        const wid = (n: number) => `ab12cd${n}-0000-4000-8000-0000000000${n}`;
        // As a careless server might send it: a handle (what a withheld row carries) and a stray id, never landed or drawn.
        const withheld = (n: number, days: number) => ({ handle: `h1_${String(n).repeat(24)}`, id: wid(n), withheld: true, sensitivity: 'sealed', createdAt: ago(days) });
        const read = landNeedsYou({ peopleNeedsYou: {
            owed: band([]), interviews: band([]), owned: band([withheld(81, 4)]), unclaimed: band([withheld(82, 3), caseRow(6, 2)]), month: null,
        } });
        render(<NeedsYouPage {...props(read)} />);
        expect(rowsOf('yours').map((r) => r.getAttribute('data-needs-you-row'))).toEqual(['withheld:owned:0']);
        expect(rowsOf('unclaimed').map((r) => r.getAttribute('data-needs-you-row'))).toEqual(['withheld:unclaimed:0', `case:${uuid(6)}`]);
        const html = document.body.innerHTML.toLowerCase();
        for (const n of [81, 82]) {
            expect(html).not.toContain(wid(n));
            expect(html).not.toContain(caseRefOf(wid(n)).toLowerCase());
        }
    });
});
