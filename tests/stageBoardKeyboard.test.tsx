import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, cleanup, waitFor, fireEvent, within, screen } from '@testing-library/react';
import RecruitmentPage, { type RecruitmentPageProps } from '../components/views/peopleOps/recruitment/RecruitmentPage';
import type { RecruitmentRead, RecruitmentRowView } from '../components/views/peopleOps/peopleOpsClient';

// The discard question (useDiscardQuestion) asks through useNotification's confirm.
vi.mock('../contexts/NotificationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NotificationContext')>()), useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));

// =============================================================================
// Recruitment's board on the real page and the real kit StageBoard. Moving a card is ONE `hr:move_stage` with the stage the
// decider saw as its base, by the card's own "Move to next stage" or the kit's "Move to" menu; an internal card passes over
// screening; a stale base is said in the server's words with Reload and the card goes back; the final stage offers Accept;
// every verb and the twin are hidden without hr:recruiter or the row's write access (hidden, never greyed).
// =============================================================================

const S = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const C = (n: number) => `00000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`;
const STAGES = [
    { id: S(1), name: 'Applied', stageType: 'review', position: 0, dueDays: 7 },
    { id: S(2), name: 'Screening', stageType: 'screening', position: 1, dueDays: null },
    { id: S(3), name: 'Interviewing', stageType: 'conversation', position: 2, dueDays: null },
    { id: S(4), name: 'Decision', stageType: 'decision', position: 3, dueDays: null },
];
const DAY = 86_400_000;
const NOW = Date.parse('2026-10-18T12:00:00Z');
const row = (n: number, stage: number, over: Partial<RecruitmentRowView> & { source?: string } = {}): RecruitmentRowView => ({
    id: C(n), withheld: false, level: 'full', canWrite: true, kind: 'application', tier: 'routine',
    subject: { userId: null, name: `Applicant ${n}`, handle: `applicant_${n}` }, ladderStage: null, stageId: S(stage), ownerId: null,
    outcome: null, createdAt: new Date(NOW - 3 * DAY).toISOString(), stageDueAt: null, overdue: false,
    card: { source: (over.source ?? 'discord') as never, vacancyId: null, matchMet: 3, matchTotal: 4, sponsorship: 'none', stageEnteredAt: new Date(NOW - 9 * DAY).toISOString(), priorBan: null },
    ...over,
});

let read: RecruitmentRead;
const load = vi.fn(async () => read);
const act = vi.fn(async (..._args: unknown[]): Promise<unknown> => ({}));

function page(over: Partial<RecruitmentPageProps> = {}) {
    const props: RecruitmentPageProps = {
        load, act, now: NOW, timeZone: 'UTC', can: (p) => p === 'hr:recruiter', openings: [], positionsOf: () => [],
        memberCount: 10, memberLimit: 20, cooldownDays: 14, onOpen: vi.fn(), onToast: vi.fn(), ...over,
    };
    return render(<RecruitmentPage {...props} />);
}
const card = (c: HTMLElement, n: number) => c.querySelector(`[data-stage-card="${C(n)}"]`) as HTMLElement;
const columnOf = (c: HTMLElement, n: number) => card(c, n)?.closest('[data-stage]')?.getAttribute('data-stage');

beforeEach(() => {
    cleanup();
    load.mockClear();
    act.mockReset();
    act.mockImplementation(async () => ({}));
    read = { rows: [row(1, 1), row(2, 1, { source: 'member' }), row(3, 4), row(4, 2, { canWrite: false, level: 'row', card: null })], next: null, stages: STAGES };
});

describe('Recruitment board: the keyboard twin moves one stage, one write', () => {
    it('"Move to next stage" writes once, with the stage seen as its base, and the card moves at once', async () => {
        let answer: (v: unknown) => void = () => undefined;
        act.mockImplementation(() => new Promise((r) => { answer = r; }));
        const { container } = page();
        await waitFor(() => expect(card(container, 1)).not.toBeNull());
        fireEvent.click(within(card(container, 1)).getByRole('button', { name: /Move Applicant 1 to next stage, Screening/ }));
        expect(act).toHaveBeenCalledTimes(1);
        expect(act).toHaveBeenCalledWith('hr:move_stage', { caseId: C(1), toStageId: S(2), baseStageId: S(1) });
        expect(columnOf(container, 1)).toBe(S(2));
        answer({});
        await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
        expect(act).toHaveBeenCalledTimes(1);
    });

    it('an internal card passes over screening', async () => {
        const { container } = page();
        await waitFor(() => expect(card(container, 2)).not.toBeNull());
        fireEvent.click(within(card(container, 2)).getByRole('button', { name: /to next stage, Interviewing/ }));
        expect(act).toHaveBeenCalledWith('hr:move_stage', { caseId: C(2), toStageId: S(3), baseStageId: S(1) });
    });

    it('the kit\'s "Move to" menu is one write too', async () => {
        const { container } = page();
        await waitFor(() => expect(card(container, 1)).not.toBeNull());
        fireEvent.click(card(container, 1).querySelector('[data-stage-move]') as HTMLElement);
        fireEvent.click(document.querySelector(`[data-stage-target="${S(3)}"]`) as HTMLElement);
        expect(act).toHaveBeenCalledTimes(1);
        expect(act).toHaveBeenCalledWith('hr:move_stage', { caseId: C(1), toStageId: S(3), baseStageId: S(1) });
    });

    it('a stale base is said in the server\'s words with Reload, and the card goes back', async () => {
        act.mockImplementation(async () => { throw Object.assign(new Error('The case changed while you were on it. Reload to see it.'), { code: 'CASE_CHANGED' }); });
        const { container, getByRole } = page();
        await waitFor(() => expect(card(container, 1)).not.toBeNull());
        fireEvent.click(within(card(container, 1)).getByRole('button', { name: /to next stage/ }));
        await waitFor(() => expect(container.querySelector('[data-recruitment-notice="stale"]')).not.toBeNull());
        expect(getByRole('alert')).toHaveTextContent('The case changed while you were on it. Reload to see it.');
        expect(columnOf(container, 1)).toBe(S(1));
        fireEvent.click(within(getByRole('alert')).getByRole('button', { name: 'Reload' }));
        await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    });

    it('the decision stage offers Accept, not a move; the column says what waits too long; the card its match and source', async () => {
        const { container } = page();
        await waitFor(() => expect(card(container, 3)).not.toBeNull());
        expect(within(card(container, 3)).queryByRole('button', { name: /next stage/ })).toBeNull();
        expect(within(card(container, 3)).getByRole('button', { name: 'Accept' })).toBeInTheDocument();
        expect(container.querySelector(`[data-stage="${S(1)}"] [data-stage-alert]`)).toHaveTextContent('2 over 7d');
        expect(card(container, 1).querySelector('[data-card-match]')).toHaveTextContent('3/4');
        expect(card(container, 1).querySelector('[data-card-source]')).toHaveTextContent('Discord');
    });

    it('on hold is an outcome in the footer, never a card on a column', async () => {
        read = { ...read, rows: [...read.rows, row(5, 2, { outcome: 'on_hold' })] };
        const { container } = page();
        await waitFor(() => expect(card(container, 1)).not.toBeNull());
        expect(card(container, 5)).toBeNull();
        expect(container.querySelector('[data-stage-outcomes]')).toHaveTextContent('On hold 1');
    });
});

// 1f's cards carry no row of text verbs; the twin stays, Decline and Hold move to the card's menu.
describe('Recruitment board: one verb on a card, the rest in its menu', () => {
    it('a card shows the twin only; Decline and Hold are in "More", and each still does its one thing', async () => {
        const { container } = page();
        await waitFor(() => expect(card(container, 1)).not.toBeNull());
        const c1 = card(container, 1);
        expect(within(c1).getByRole('button', { name: /to next stage/ })).toBeInTheDocument();
        expect(within(c1).queryByRole('button', { name: 'Decline' })).toBeNull();
        expect(within(c1).queryByRole('button', { name: 'Hold' })).toBeNull();
        fireEvent.click(within(c1).getByRole('button', { name: 'More for Applicant 1' }));
        fireEvent.click(await screen.findByRole('menuitem', { name: 'Hold' }));
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:hold', { caseId: C(1) }));
        fireEvent.click(within(card(container, 3)).getByRole('button', { name: 'More for Applicant 3' }));
        fireEvent.click(await screen.findByRole('menuitem', { name: 'Decline' }));
        expect(await screen.findByTestId('decline-dialog')).toBeInTheDocument();
        expect(within(card(container, 3)).getByRole('button', { name: 'Accept' })).toBeInTheDocument();
    });

    it('the List keeps the verbs as words, and on a phone its sub-line says the stage before the handle', async () => {
        const { container } = page();
        await waitFor(() => expect(card(container, 1)).not.toBeNull());
        fireEvent.click(screen.getByRole('radio', { name: 'List' }));
        await waitFor(() => expect(container.querySelectorAll('[data-applicant-sub]').length).toBeGreaterThan(0));
        const subs = Array.from(container.querySelectorAll('[data-applicant-sub]')).map((n) => n.textContent);
        expect(subs).toContain('Applied · @applicant_1');
        expect(subs).toContain('Decision · @applicant_3');
        expect(screen.getAllByRole('button', { name: 'Decline' }).length).toBeGreaterThan(0);
    });
});

describe('Recruitment board: every verb hidden without its permission', () => {
    it('without hr:recruiter: no move, no twin, no drag, no Decline or Accept', async () => {
        const { container } = page({ can: () => false });
        await waitFor(() => expect(card(container, 1)).not.toBeNull());
        expect(container.querySelector('[data-card-verbs]')).toBeNull();
        expect(container.querySelector('[data-stage-move]')).toBeNull();
        expect(container.querySelector('[draggable="true"]')).toBeNull();
        expect(container.querySelector('[data-testid="decline-dialog"]')).toBeNull();
    });

    it('a row the viewer cannot write (Restricted, read as its row) offers nothing, while the rest still move', async () => {
        const { container } = page();
        await waitFor(() => expect(card(container, 4)).not.toBeNull());
        expect(card(container, 4).querySelector('[data-card-verbs]')).toBeNull();
        expect(card(container, 4).querySelector('[data-stage-move]')).toBeNull();
        expect(card(container, 4).getAttribute('draggable')).toBeNull();
        expect(card(container, 1).querySelector('[data-stage-move]')).not.toBeNull();
    });
});
