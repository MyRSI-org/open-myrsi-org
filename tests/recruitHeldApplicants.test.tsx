import React from 'react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';

vi.mock('../contexts/NotificationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NotificationContext')>()), useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));
vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn(), getStateSubset: vi.fn() } }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [], allUsers: [] }) }));

import CaseFileView, { type CaseFileProps } from '../components/views/peopleOps/caseFile/CaseFileView';
import { landPeopleCase, type CaseRead } from '../components/views/peopleOps/caseFile/caseFileModel';
import RecruitmentPage, { type RecruitmentPageProps } from '../components/views/peopleOps/recruitment/RecruitmentPage';
import type { RecruitmentFilter, RecruitmentRead, RecruitmentRowView } from '../components/views/peopleOps/peopleOpsClient';
import { TileCard } from '../components/views/admin/console/analytics/AnalyticsPage';
import { applicationsTile, recruitmentOpenFor } from '../components/views/admin/console/analytics/analyticsModel';
import type { ViewGateContext } from '../lib/navManifest';

// A held application (outcome on_hold) is undecided: its file keeps its rail and composer for a caseworker who may write, and
// Resume is the Recruitment row's own act (hr:resume). The board says so when every applicant is held. Analytics' pending
// applications tile opens Recruitment for who may open it. The board and list first reads draw a skeleton under one status.

const NOW = Date.parse('2026-10-18T12:00:00Z');
const CASE_ID = '0181aaaa-0000-4000-8000-000000000001';
const ago = (ms: number) => new Date(NOW - ms).toISOString();

function appRaw(outcome: string | null, canWrite = true) {
    return {
        peopleCase: {
            view: 'full', canWrite,
            caseFile: {
                id: CASE_ID, kind: 'application', sensitivity: 'routine', subjectName: 'Nova Reyes', subjectHandle: 'novareyes', subjectUserId: null,
                applicantUserId: null, complainantUserId: null, complainantWithheld: false, ownerId: 10, ladderStage: null,
                courtFromStage: null, outcome, outcomeReason: null, outcomeShown: null, decidedAt: null,
                allegation: 'Wants to join.', createdAt: ago(86_400_000), stageDueAt: null,
            },
            entries: [], entriesNext: null,
            accessList: [{ userId: 10, canWrite: true, addedBy: 10, addedAt: ago(1000), addedReason: null }],
            recused: [], recusedComplete: true, courtRef: null, appealId: null,
        },
    };
}
function show(read: CaseRead, held: string[], over: Partial<CaseFileProps> = {}) {
    const act = vi.fn(async () => ({}));
    const load = vi.fn(async () => read);
    render(<CaseFileView {...({
        caseId: CASE_ID, now: NOW, selfId: 10, can: (p: string) => held.includes(p), load, act, onPeopleOps: vi.fn(), onCasework: vi.fn(),
        members: [], clearances: [], ranks: [], units: [], finances: false, government: false, ...over,
    } as CaseFileProps)} />);
    return { act, load };
}
const decisionEls = () => Array.from(document.querySelectorAll('[data-decision]'));
const decisionKeys = () => decisionEls().map((b) => b.getAttribute('data-decision'));

afterEach(cleanup);

describe('a held application is undecided: its file offers Resume and the composer', () => {
    it("a caseworker who may write: Resume on the file itself, and the composer; Decline waits for the card's stage (it sends it); Resume is hr:resume", async () => {
        const { act, load } = show(landPeopleCase(appRaw('on_hold')), ['hr:recruiter']);
        await screen.findByTestId('case-header');
        expect(decisionKeys()).toEqual(['application_resume']);
        expect(screen.getByTestId('case-composer')).toBeInTheDocument();
        expect(screen.getByTestId('case-outcome')).toHaveTextContent('On hold');
        fireEvent.click(screen.getByRole('button', { name: /Resume/ }));
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:resume', { caseId: CASE_ID }));
        await waitFor(() => expect(load.mock.calls.length).toBeGreaterThan(1));
    });

    it('one who may not write is offered nothing', async () => {
        show(landPeopleCase(appRaw('on_hold', false)), ['hr:recruiter']);
        await screen.findByTestId('case-header');
        expect(decisionEls()).toHaveLength(0);
        expect(screen.queryByTestId('case-composer')).toBeNull();
    });

    it('one who writes but is no recruiter gets no Resume', async () => {
        show(landPeopleCase(appRaw('on_hold')), []);
        await screen.findByTestId('case-header');
        expect(decisionEls()).toHaveLength(0);
    });

    it('a decided application still offers nothing', async () => {
        show(landPeopleCase(appRaw('declined')), ['hr:recruiter']);
        await screen.findByTestId('case-header');
        expect(decisionEls()).toHaveLength(0);
        expect(screen.queryByTestId('case-composer')).toBeNull();
    });
});

// ── The board ─────────────────────────────────────────────────────────────────
const S = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const C = (n: number) => `00000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`;
const STAGES = [
    { id: S(1), name: 'Applied', stageType: 'review', position: 0, dueDays: 7 },
    { id: S(2), name: 'Screening', stageType: 'screening', position: 1, dueDays: null },
];
const row = (n: number, over: Partial<RecruitmentRowView> = {}): RecruitmentRowView => ({
    id: C(n), withheld: false, level: 'full', canWrite: true, kind: 'application', tier: 'routine',
    subject: { userId: null, name: `Applicant ${n}`, handle: `applicant_${n}` }, ladderStage: null, stageId: S(1), ownerId: null,
    outcome: null, createdAt: new Date(NOW - 86_400_000).toISOString(), stageDueAt: null, overdue: false,
    card: { source: 'discord' as never, vacancyId: null, matchMet: null, matchTotal: null, sponsorship: 'none', stageEnteredAt: null, priorBan: null },
    ...over,
});
function page(load: RecruitmentPageProps['load']) {
    return render(<RecruitmentPage {...({
        load, act: vi.fn(async () => ({})), now: NOW, timeZone: 'UTC', can: (p: string) => p === 'hr:recruiter', openings: [], positionsOf: () => [],
        memberCount: 10, memberLimit: 20, cooldownDays: 14, onOpen: vi.fn(), onToast: vi.fn(),
    } as RecruitmentPageProps)} />);
}

describe('the board says so when everyone is held', () => {
    it('no card, one held: one line and a way to them (the List, held)', async () => {
        const load = vi.fn(async (f: RecruitmentFilter): Promise<RecruitmentRead> => ({ rows: [row(1, { outcome: 'on_hold' })], next: null, stages: STAGES }));
        const { container } = page(load);
        const line = await waitFor(() => {
            const el = container.querySelector('[data-board-all-held]');
            expect(el).not.toBeNull();
            return el as HTMLElement;
        });
        expect(line).toHaveTextContent('No one is in the pipeline. 1 on hold.');
        fireEvent.click(within(line).getByRole('button', { name: 'Show on hold' }));
        await waitFor(() => expect(load).toHaveBeenLastCalledWith(expect.objectContaining({ view: 'list', state: 'held' }), expect.any(Number), null));
    });

    it('a card on the board: no such line', async () => {
        const load = vi.fn(async (): Promise<RecruitmentRead> => ({ rows: [row(1), row(2, { outcome: 'on_hold' })], next: null, stages: STAGES }));
        const { container } = page(load);
        await waitFor(() => expect(container.querySelector('[data-stage-outcome="on_hold"]')).not.toBeNull());
        expect(container.querySelector('[data-board-all-held]')).toBeNull();
    });
});

describe('the first read draws a skeleton, announced once', () => {
    beforeEach(() => { vi.useRealTimers(); });
    it('the board: a status named Reading the board with bars while pending, gone when it lands', async () => {
        let land!: (r: RecruitmentRead) => void;
        const load = vi.fn(() => new Promise<RecruitmentRead>((res) => { land = res; }));
        const { container } = page(load);
        expect(screen.getByRole('status', { name: 'Reading the board' })).toBeInTheDocument();
        expect(container.querySelector('[data-board-skeleton]')).not.toBeNull();
        await waitFor(() => expect(container.querySelector('[data-board-skeleton] [data-skeleton]')).not.toBeNull());
        land({ rows: [row(1)], next: null, stages: STAGES });
        await waitFor(() => expect(container.querySelector('[data-board-skeleton]')).toBeNull());
        expect(screen.queryByRole('status', { name: 'Reading the board' })).toBeNull();
    });
});

// ── Analytics ─────────────────────────────────────────────────────────────────
const gate = (perms: string[]): ViewGateContext => ({ hasPermission: (p) => perms.includes(p), isClient: false, features: { hr: { enabled: true } }, governmentsEnabled: false });

describe("Analytics' pending applications tile", () => {
    it('opens Recruitment for a viewer who may open the page, and is a plain tile for one who may not', () => {
        expect(recruitmentOpenFor(gate(['hr:view', 'hr:recruiter']))).toBe(true);
        expect(recruitmentOpenFor(gate(['hr:view']))).toBe(false);
        const onOpen = vi.fn();
        const { container, rerender } = render(<TileCard tile={applicationsTile({ open: 1 })} onOpen={onOpen} />);
        fireEvent.click(container.querySelector('[data-tile-link]') as HTMLElement);
        expect(onOpen).toHaveBeenCalledTimes(1);
        rerender(<TileCard tile={applicationsTile({ open: 1 })} />);
        expect(container.querySelector('button')).toBeNull();
    });
});
