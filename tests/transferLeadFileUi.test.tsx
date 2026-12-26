import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';

// =============================================================================
// The case file over `people_case`'s `lead` answer (TransferLeadFile): the transfer's three steps as a checklist (Losing unit,
// Joining unit, People Ops) saying where it stands, the member through MemberChip, their reason and (for the joining lead) the
// losing unit's comments marked classified, and on the viewer's own open step only: Endorse transfer (Comments required at the
// losing stage) and Decline (a reason required), each sending hr:answer_transfer_stage with the stage shown, then the case
// read again after an endorsement (a Decline decides it: the file stays, "You declined it."); a refusal said in the step; a
// stage in its unit's voice. No history, owner, tier, access list or Override. Crumbs People Ops › Needs you › the reference.
// And the full file's own acts for a lead who reads the case in full.
// =============================================================================

vi.mock('../contexts/NotificationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NotificationContext')>()), useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));
vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn(), getStateSubset: vi.fn() } }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [], allUsers: [] }) }));

import CaseFileView, { type CaseFileProps } from '../components/views/peopleOps/caseFile/CaseFileView';
import { caseRef, landPeopleCase, type CaseRead } from '../components/views/peopleOps/caseFile/caseFileModel';
import { INBOX_REFRESH_EVENT } from '../lib/inboxRefresh';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-11T12:00:00Z');
const CASE_ID = '0181aaaa-0000-4000-8000-0000000000c1';
const WHY = 'I fly with Gamma now.';
const COMMENTS = 'Good pilot, sorry to lose them.';

const leadRaw = (o: Record<string, unknown> = {}, stages: Record<string, unknown> = {}) => ({
    peopleCase: {
        view: 'lead',
        lead: {
            caseId: CASE_ID, member: { userId: 20, name: 'Ria Vance', handle: 'riav' }, fromUnit: 'Squad', toUnit: 'Gamma', why: WHY,
            stages: { losing: 'waiting', gaining: 'waiting', peopleOps: 'not_yet', ...stages },
            dueAt: new Date(NOW + 3 * DAY).toISOString(), losingComments: null, answers: 'losing', ...o,
        },
    },
});
/** The joining lead's read, the losing stage endorsed: their stage is open, the comments are theirs. */
const joiningRaw = (o: Record<string, unknown> = {}) => leadRaw({ answers: 'gaining', losingComments: COMMENTS, ...o }, { losing: 'endorsed' });

function show(read: CaseRead | CaseRead[], over: Partial<CaseFileProps> = {}) {
    const reads = Array.isArray(read) ? [...read] : [read];
    const load = vi.fn(async () => (reads.length > 1 ? reads.shift() as CaseRead : reads[0]));
    const act = vi.fn(async (..._a: unknown[]) => ({}));
    const onNeedsYou = vi.fn();
    const onCasework = vi.fn();
    const props: CaseFileProps = {
        caseId: CASE_ID, now: NOW, selfId: 30, can: () => false, load, act, onPeopleOps: vi.fn(), onCasework, onNeedsYou,
        members: [], clearances: [], ranks: [], units: [], finances: false, government: false, ...over,
    };
    render(<CaseFileView {...props} />);
    return { load, act, onNeedsYou, onCasework };
}
const ready = () => waitFor(() => expect(screen.getByTestId('case-lead-view')).toBeInTheDocument());
const step = (key: string) => document.querySelector(`[data-step="${key}"]`) as HTMLElement;
const actsIn = (el: HTMLElement) => Array.from(el.querySelectorAll('[data-decision]')).map((b) => b.getAttribute('data-decision'));

afterEach(cleanup);

describe('the landing: the lead view\'s own keys, each checked', () => {
    it('lands what it carries and nothing else', () => {
        const raw = leadRaw({ ownerId: 10, entries: [{ id: 'e1' }], sensitivity: 'sealed', origin: 'judgment', declineReason: 'secret why' });
        const read = landPeopleCase(raw);
        expect(read.view).toBe('lead');
        const text = JSON.stringify(read);
        for (const never of ['ownerId', 'entries', 'sealed', 'judgment', 'secret why']) expect(text, never).not.toContain(never);
        if (read.view !== 'lead') return;
        expect(Object.keys(read.lead).sort()).toEqual(['answers', 'caseId', 'dueAt', 'fromUnit', 'losingComments', 'member', 'stages', 'toUnit', 'why']);
    });

    it('a state, a stage or a member it does not know is no lead view: unreadable, never drawn half', () => {
        expect(() => landPeopleCase(leadRaw({}, { losing: 'maybe' }))).toThrow();
        expect(() => landPeopleCase(leadRaw({}, { peopleOps: 'posted' }))).toThrow();
        expect(() => landPeopleCase(leadRaw({ member: { userId: 'x', name: 'Ria' } }))).toThrow();
        expect(() => landPeopleCase(leadRaw({ caseId: 7 }))).toThrow();
        const stray = landPeopleCase(leadRaw({ answers: 'post' }));
        expect(stray.view === 'lead' && stray.lead.answers).toBeNull();
    });
});

describe('the file: where it stands, as a checklist', () => {
    it('the member through MemberChip with the move, the three steps in order, the Now box and the due date on the open step', async () => {
        show(landPeopleCase(leadRaw()));
        await ready();
        const member = screen.getByTestId('case-lead-member');
        expect(member.querySelector('[data-member-chip="row"]')).not.toBeNull();
        expect(member).toHaveTextContent('Ria Vance');
        expect(member).toHaveTextContent('Squad → Gamma');
        expect(Array.from(document.querySelectorAll('[data-step]')).map((e) => e.getAttribute('data-step'))).toEqual(['losing', 'gaining', 'post']);
        expect(within(step('losing')).getByRole('heading', { name: 'Losing unit' })).toBeInTheDocument();
        expect(within(step('gaining')).getByRole('heading', { name: 'Joining unit' })).toBeInTheDocument();
        expect(within(step('post')).getByRole('heading', { name: 'People Ops' })).toBeInTheDocument();
        expect(step('losing')).toHaveAttribute('data-step-state', 'now');
        expect(step('losing')).toHaveAttribute('aria-current', 'step');
        expect(step('gaining')).toHaveAttribute('data-step-state', 'ahead');
        expect(step('post')).toHaveAttribute('data-step-state', 'ahead');
        expect(within(step('losing')).getByTestId('case-lead-due')).toHaveTextContent(/Answer due/);
        expect(within(step('gaining')).queryByTestId('case-lead-due')).toBeNull();
        expect(screen.getByTestId('case-now-move')).toHaveTextContent('Your move: endorse or decline');
    });

    it('crumbs People Ops › Needs you › the reference, and Needs you goes back to it; no Casework crumb', async () => {
        const { onNeedsYou, onCasework } = show(landPeopleCase(leadRaw()));
        await ready();
        const nav = screen.getByRole('navigation');
        expect(within(nav).getByText(caseRef(CASE_ID))).toBeInTheDocument();
        expect(within(nav).queryByText('Casework')).toBeNull();
        fireEvent.click(within(nav).getByRole('button', { name: 'Needs you' }));
        expect(onNeedsYou).toHaveBeenCalledTimes(1);
        expect(onCasework).not.toHaveBeenCalled();
    });

    it('the member\'s reason, marked classified; the losing comments are not drawn where the read carries none', async () => {
        show(landPeopleCase(leadRaw()));
        await ready();
        expect(screen.getByTestId('case-lead-why')).toHaveTextContent(WHY);
        expect(screen.getByTestId('case-lead-why')).toHaveAttribute('data-capture', 'classified');
        expect(screen.getByTestId('case-lead-member')).toHaveAttribute('data-capture', 'classified');
        expect(screen.queryByTestId('case-lead-comments')).toBeNull();
    });

    it('the joining lead reads the losing unit\'s comments, marked classified; the losing step says it was endorsed', async () => {
        show(landPeopleCase(joiningRaw()));
        await ready();
        expect(screen.getByTestId('case-lead-comments')).toHaveTextContent(COMMENTS);
        expect(screen.getByTestId('case-lead-comments')).toHaveAttribute('data-capture', 'classified');
        expect(step('losing')).toHaveAttribute('data-step-state', 'done');
        expect(step('losing')).toHaveTextContent('Squad endorsed it.');
        expect(step('losing')).not.toHaveTextContent('lead of Squad');
        expect(step('gaining')).toHaveAttribute('data-step-state', 'now');
    });

    it('never a history, an owner, a tier, an access list or Override; no em dash and no "HR" on screen', async () => {
        show(landPeopleCase(joiningRaw()));
        await ready();
        const page = screen.getByTestId('case-file');
        for (const word of ['Override', 'History', 'Owner', 'Routine', 'Restricted', 'Sealed', 'Who can see', 'Add a note', 'Recused']) {
            expect(page.textContent, word).not.toContain(word);
        }
        expect(page.querySelector('[data-testid="case-log"], [data-testid="case-access"], [data-testid="case-composer"], [data-tier]')).toBeNull();
        expect(page.textContent).not.toContain('—');
        expect(page.textContent).not.toMatch(/\bHR\b/);
    });

    it('a member with no unit: the losing step says so; a declined transfer says who and leaves the rest unreached', async () => {
        show(landPeopleCase(leadRaw({ fromUnit: null, answers: 'gaining' }, { losing: 'none' })));
        await ready();
        expect(step('losing')).toHaveAttribute('data-step-state', 'skipped');
        expect(step('losing')).toHaveTextContent('No unit');
        expect(step('gaining')).toHaveAttribute('data-step-state', 'now');
        cleanup();
        show(landPeopleCase(leadRaw({ answers: null, dueAt: null }, { losing: 'declined' })));
        await ready();
        expect(step('losing')).toHaveAttribute('data-step-state', 'declined');
        expect(step('gaining')).toHaveTextContent('Not reached');
        expect(step('post')).toHaveTextContent('Not reached');
        expect(screen.getByTestId('case-now-move')).toHaveTextContent('Squad declined it.');
        expect(document.querySelectorAll('[data-decision]')).toHaveLength(0);
    });
});

describe('the acts: on the viewer\'s own open step only', () => {
    it('the losing lead: Endorse transfer and Decline on the losing step, nowhere else', async () => {
        show(landPeopleCase(leadRaw()));
        await ready();
        expect(actsIn(step('losing'))).toEqual(['transfer_lead_endorse', 'transfer_lead_decline']);
        expect(actsIn(step('gaining'))).toEqual([]);
        expect(actsIn(step('post'))).toEqual([]);
        expect(within(step('losing')).getByRole('button', { name: /Endorse transfer/ })).not.toBeDisabled();
    });

    it('a lead whose stage is not open (the joining lead while the losing unit answers) has no act at all', async () => {
        show(landPeopleCase(leadRaw({ answers: null })));
        await ready();
        expect(document.querySelectorAll('[data-decision]')).toHaveLength(0);
        // In the unit's voice: a unit with no live lead has its stage answered by People Ops, so no lead is named.
        expect(step('losing')).toHaveTextContent("Waiting on Squad's answer.");
        expect(screen.getByTestId('case-now-move')).toHaveTextContent("Waiting on Squad's answer");
    });

    it('at the losing stage Endorse transfer asks for Comments: nothing sends without them; then the stage shown, the words, a re-read', async () => {
        const after = landPeopleCase(joiningRaw({ answers: null, losingComments: null }));
        const { act, load } = show([landPeopleCase(leadRaw()), after]);
        await ready();
        const inbox = vi.fn();
        window.addEventListener(INBOX_REFRESH_EVENT, inbox);
        fireEvent.click(within(step('losing')).getByRole('button', { name: /Endorse transfer/ }));
        const form = step('losing').querySelector('[data-transfer-endorse]') as HTMLElement;
        expect(within(form).getByText('Comments')).toBeInTheDocument();
        const send = form.querySelector('[data-transfer-act="endorse-send"]') as HTMLButtonElement;
        expect(send).toBeDisabled();
        fireEvent.submit(form);
        expect(act).not.toHaveBeenCalled();
        fireEvent.change(within(form).getByRole('textbox'), { target: { value: `  ${COMMENTS}  ` } });
        expect(send).not.toBeDisabled();
        fireEvent.click(send);
        await waitFor(() => expect(act).toHaveBeenCalledTimes(1));
        expect(act).toHaveBeenCalledWith('hr:answer_transfer_stage', { caseId: CASE_ID, stage: 'losing', answer: 'approved', reason: COMMENTS });
        await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
        await waitFor(() => expect(step('losing')).toHaveAttribute('data-step-state', 'done'));
        expect(inbox).toHaveBeenCalled();
        window.removeEventListener(INBOX_REFRESH_EVENT, inbox);
    });

    it('at the joining stage Endorse transfer is one press: the gaining stage, no words', async () => {
        const { act } = show(landPeopleCase(joiningRaw()));
        await ready();
        fireEvent.click(within(step('gaining')).getByRole('button', { name: /Endorse transfer/ }));
        await waitFor(() => expect(act).toHaveBeenCalledTimes(1));
        expect(act).toHaveBeenCalledWith('hr:answer_transfer_stage', { caseId: CASE_ID, stage: 'gaining', answer: 'approved' });
    });

    it('Decline asks for a reason and sends it with the stage shown; the case is decided, so it is not read again: the step says so', async () => {
        const { act, load } = show(landPeopleCase(joiningRaw()));
        await ready();
        fireEvent.click(within(step('gaining')).getByRole('button', { name: /^Decline/ }));
        const form = step('gaining').querySelector('[data-transfer-decline]') as HTMLElement;
        expect(within(form).getByText('Reason')).toBeInTheDocument();
        const send = form.querySelector('[data-transfer-act="decline-send"]') as HTMLButtonElement;
        expect(send).toBeDisabled();
        fireEvent.change(within(form).getByRole('textbox'), { target: { value: 'Mid-deployment.' } });
        fireEvent.click(send);
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:answer_transfer_stage', { caseId: CASE_ID, stage: 'gaining', answer: 'declined', reason: 'Mid-deployment.' }));
        await waitFor(() => expect(step('gaining')).toHaveAttribute('data-step-state', 'declined'));
        expect(step('gaining')).toHaveTextContent('You declined it.');
        expect(step('post')).toHaveTextContent('Not reached');
        expect(document.querySelectorAll('[data-decision]')).toHaveLength(0);
        expect(load).toHaveBeenCalledTimes(1);
    });

    it('a refusal is said in the step in the server\'s words, the words kept in the box, and the case not read again', async () => {
        const { act, load } = show(landPeopleCase(leadRaw()));
        act.mockRejectedValueOnce(new Error('That stage has already been answered.'));
        await ready();
        fireEvent.click(within(step('losing')).getByRole('button', { name: /Endorse transfer/ }));
        const form = step('losing').querySelector('[data-transfer-endorse]') as HTMLElement;
        fireEvent.change(within(form).getByRole('textbox'), { target: { value: COMMENTS } });
        fireEvent.click(form.querySelector('[data-transfer-act="endorse-send"]') as HTMLElement);
        const refusal = await waitFor(() => within(step('losing')).getByTestId('case-lead-refusal'));
        expect(refusal).toHaveTextContent('That stage has already been answered.');
        expect(within(step('losing')).getByRole('textbox')).toHaveValue(COMMENTS);
        expect(load).toHaveBeenCalledTimes(1);
    });
});

// ── A lead who reads the case in full ────────────────────────────────────────────────────────────────
// The precedence keeps a reader in full on the full file; the read then carries `leadStage` when they are the live lead of
// the open stage, and the file offers them their OWN Endorse transfer and Decline (hr:answer_transfer_stage, the stage shown),
// never People Ops' answer over a lead (hr:answer_transfer_for_lead). Close stays a writer's.

const fullRaw = (leadStage: string | undefined, o: Record<string, unknown> = {}, file: Record<string, unknown> = {}) => ({
    peopleCase: {
        view: 'full', canWrite: true,
        caseFile: {
            id: CASE_ID, kind: 'transfer', sensitivity: 'routine', subjectName: 'Ria Vance', subjectHandle: 'riav', subjectUserId: 20,
            applicantUserId: null, complainantUserId: null, complainantWithheld: false, ownerId: null, ladderStage: 'losing_unit',
            courtFromStage: null, outcome: null, outcomeReason: null, outcomeShown: null, decidedAt: null, allegation: null,
            createdAt: new Date(NOW - DAY).toISOString(), stageDueAt: new Date(NOW + 3 * DAY).toISOString(), ...file,
        },
        entries: [], entriesNext: null, accessList: [], recused: [], recusedComplete: true, courtRef: null, appealId: null,
        ...(leadStage !== undefined ? { leadStage } : {}), ...o,
    },
});
const header = () => waitFor(() => expect(screen.getByTestId('case-header')).toBeInTheDocument());
const allActs = () => Array.from(document.querySelectorAll('[data-decision]')).map((b) => b.getAttribute('data-decision'));

describe('a lead who reads the case in full answers their own stage as its lead', () => {
    it('lands `leadStage` only on a transfer, only as one of the two lead stages', () => {
        const read = landPeopleCase(fullRaw('losing'));
        expect(read.view === 'full' && read.leadStage).toBe('losing');
        const stray = landPeopleCase(fullRaw('post'));
        expect(stray.view === 'full' && 'leadStage' in stray).toBe(false);
        const conduct = landPeopleCase(fullRaw('losing', {}, { kind: 'conduct', ladderStage: 'reported' }));
        expect(conduct.view === 'full' && 'leadStage' in conduct).toBe(false);
    });

    it('the losing lead (hr:manager): their two acts and Close, never People Ops\' Endorse or Decline the move; the Now box says it is their move', async () => {
        show(landPeopleCase(fullRaw('losing')), { can: (p: string) => ['hr:recruiter', 'hr:manager'].includes(p) });
        await header();
        expect(allActs()).toEqual(['transfer_lead_endorse', 'transfer_lead_decline', 'close']);
        expect(screen.getByTestId('case-now-move')).toHaveTextContent('Your move: endorse or decline');
    });

    it('at the losing stage Endorse transfer asks for Comments (nothing sends without them), then sends hr:answer_transfer_stage as the lead', async () => {
        const { act } = show(landPeopleCase(fullRaw('losing')), { can: (p: string) => p === 'hr:recruiter' });
        await header();
        const inbox = vi.fn();
        window.addEventListener(INBOX_REFRESH_EVENT, inbox);
        fireEvent.click(document.querySelector('[data-decision="transfer_lead_endorse"]') as HTMLElement);
        const dialog = await screen.findByTestId('case-reason-transfer_lead_endorse');
        expect(within(dialog).getByText('Comments')).toBeInTheDocument();
        const submit = screen.getByTestId('case-reason-transfer_lead_endorse-submit');
        expect(submit).toBeDisabled();
        fireEvent.change(screen.getByTestId('case-reason-transfer_lead_endorse-reason'), { target: { value: `  ${COMMENTS}  ` } });
        fireEvent.click(submit);
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:answer_transfer_stage', { caseId: CASE_ID, stage: 'losing', answer: 'approved', reason: COMMENTS }));
        expect(act).not.toHaveBeenCalledWith('hr:answer_transfer_for_lead', expect.anything());
        await waitFor(() => expect(inbox).toHaveBeenCalled());
        window.removeEventListener(INBOX_REFRESH_EVENT, inbox);
    });

    it('at the joining stage Endorse transfer is one press (no words), and Decline asks for a reason; both as the lead', async () => {
        const { act } = show(landPeopleCase(fullRaw('gaining', {}, { ladderStage: 'gaining_unit' })), { can: (p: string) => p === 'hr:recruiter' });
        await header();
        fireEvent.click(document.querySelector('[data-decision="transfer_lead_endorse"]') as HTMLElement);
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:answer_transfer_stage', { caseId: CASE_ID, stage: 'gaining', answer: 'approved' }));
        fireEvent.click(document.querySelector('[data-decision="transfer_lead_decline"]') as HTMLElement);
        await screen.findByTestId('case-reason-transfer_lead_decline');
        const submit = screen.getByTestId('case-reason-transfer_lead_decline-submit');
        expect(submit).toBeDisabled();
        fireEvent.change(screen.getByTestId('case-reason-transfer_lead_decline-reason'), { target: { value: 'Mid-deployment.' } });
        fireEvent.click(submit);
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:answer_transfer_stage', { caseId: CASE_ID, stage: 'gaining', answer: 'declined', reason: 'Mid-deployment.' }));
    });

    it('a lead in full who may not write the case still answers their stage, with no Close', async () => {
        show(landPeopleCase(fullRaw('losing', { canWrite: false })), { can: (p: string) => p === 'hr:recruiter' });
        await header();
        expect(allActs()).toEqual(['transfer_lead_endorse', 'transfer_lead_decline']);
    });

    it('with no `leadStage` the file is People Ops\' as before: a manager\'s Endorse transfer is hr:answer_transfer_for_lead', async () => {
        show(landPeopleCase(fullRaw(undefined)), { can: (p: string) => ['hr:recruiter', 'hr:manager'].includes(p) });
        await header();
        expect(allActs()).toEqual(['transfer_approve', 'transfer_decline', 'close']);
        expect(screen.getByTestId('case-now-move')).not.toHaveTextContent('Your move');
    });
});
