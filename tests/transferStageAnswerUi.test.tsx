import React from 'react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';

// =============================================================================
// The lead answers on their own People Ops › Action required row: the member (MemberChip), from unit to unit, the stage, the
// member's reason, the due date.: Endorse transfer asks the losing lead for comments (required, who reads them said) and is
// one press for the gaining lead, whose row shows those comments; Decline needs a reason and says who reads it. Both send
// hr:answer_transfer_stage with the stage the row showed. A stage row with no facts whose link opens Action required carries
// no verb (the self-loop gone). In the shell a lead who is no HR reader gets the page while their read holds work or the
// address names it, and still lands on Openings.
// =============================================================================

const h = vi.hoisted(() => ({
    needs: null as unknown,
    reads: 0,
    perms: ['hr:view'] as string[],
    page: 'needs-you' as string | null,
    act: null as unknown as ReturnType<typeof vi.fn<(...a: unknown[]) => Promise<unknown>>>,
    replace: null as unknown as ReturnType<typeof vi.fn<(...a: unknown[]) => void>>,
    fmt: Object.assign((s: string) => s, { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 30, name: 'Lead Thirty', role: 'Member', roleId: 2 }, hasPermission: (p: string) => h.perms.includes(p) }),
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
        peopleOpsPage: h.page, peopleOpsTab: null, peopleOpsAct: null,
        openPeopleOps: vi.fn(), replacePeopleOps: h.replace, clearPeopleOpsAct: vi.fn(), openConsole: vi.fn(),
        setSelectedCaseFile: vi.fn(), setActiveView: vi.fn(),
    }),
}));
vi.mock('../components/views/peopleOps/peopleOpsClient', async (orig) => ({
    ...(await orig<typeof import('../components/views/peopleOps/peopleOpsClient')>()),
    readNeedsYou: async () => { h.reads += 1; return h.needs; },
    readOfficerCount: async () => 3,
    peopleOpsAct: (...a: unknown[]) => h.act(...a),
}));

import NeedsYouPage, { type NeedsYouPageProps } from '../components/views/peopleOps/needsYou/NeedsYouPage';
import PeopleOpsView from '../components/views/peopleOps/shell/PeopleOpsView';
import { landNeedsYou, landTransferFacts, type NeedsYouRead } from '../components/views/peopleOps/peopleOpsClient';
import { TRANSFER_COMMENTS_HINT, TRANSFER_DECLINE_HINT } from '../components/views/peopleOps/needsYou/needsYouModel';
import { TRANSFER_REASON_MAX } from '../lib/peopleOps';
import {
    TRANSFER_DECLINE_CONSEQUENCE, TRANSFER_DECLINE_CONSEQUENCE_JUDGMENT, landPeopleCase, transferDeclineConsequence, type CaseFileView,
} from '../components/views/peopleOps/caseFile/caseFileModel';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-10T12:00:00Z');
const CASE = '00000000-0000-4000-8000-000000000501';
const NEEDS_YOU_LINK = '?view=people-ops&page=needs-you';
const band = (rows: unknown[]) => ({ rows, meta: null, more: false });
const facts = (o: Record<string, unknown> = {}) => ({
    stage: 'losing', member: { userId: 20, name: 'Ria Vance', handle: 'riav' }, fromUnit: 'Squad', toUnit: 'Gamma',
    why: 'I fly with Gamma now.', losingComments: null, dueAt: new Date(NOW + 4 * DAY).toISOString(), ...o,
});
const COMMENTS = 'Reliable wingman, ready for Gamma.';
const gainingRow = (o: Record<string, unknown> = {}) => stageRow({ transfer: facts({ stage: 'gaining', ...o }) });
const stageRow = (o: Record<string, unknown> = {}) => ({
    id: 1, type: 'hr_transfer_stage', source: 'hr_transfer_stage', sourceId: CASE, title: 'A transfer needs your answer',
    link: NEEDS_YOU_LINK, createdAt: new Date(NOW - 2 * DAY).toISOString(), transfer: facts(), ...o,
});
const readOf = (...owed: unknown[]): NeedsYouRead => landNeedsYou({ peopleNeedsYou: { owed: band(owed), interviews: band([]), owned: null, unclaimed: null, month: null } });

const props = (read: NeedsYouRead, o: Partial<NeedsYouPageProps> = {}): NeedsYouPageProps => ({
    status: 'ready', read, now: NOW, canClaim: false, officers: 3, onOpenLink: vi.fn(), onOpenCase: vi.fn(), onOpenInterviews: vi.fn(),
    onClaim: vi.fn(async () => undefined), onRetry: vi.fn(), ...o,
});
const row = () => document.querySelector('[data-transfer-answer]') as HTMLElement;
const btn = (act: string) => row().querySelector(`[data-transfer-act="${act}"]`) as HTMLButtonElement | null;

afterEach(cleanup);
beforeEach(() => {
    h.perms = ['hr:view'];
    h.page = 'needs-you';
    h.reads = 0;
    h.act = vi.fn(async (..._a: unknown[]) => ({}) as unknown);
    h.replace = vi.fn((..._a: unknown[]) => undefined);
});

describe('the lead\'s transfer row', () => {
    it('draws the member as a chip, the move, the stage and due date, and the member\'s reason', () => {
        render(<NeedsYouPage {...props(readOf(stageRow()), { answerTransfer: vi.fn(async () => undefined) })} />);
        expect(row()).toHaveAttribute('data-transfer-answer', 'losing');
        expect(within(row()).getByText('Ria Vance')).toBeInTheDocument();
        expect(row().textContent).toContain('Squad → Gamma');
        expect(row().querySelector('[data-transfer-stage]')?.textContent).toContain('Leaving your unit · Due 14 Dec');
        expect(row().querySelector('[data-transfer-why]')?.textContent).toBe('Their reason: I fly with Gamma now.');
        expect(row().querySelector('[data-transfer-why]')).toHaveAttribute('data-capture', 'classified');
        expect(within(row()).getByRole('button', { name: 'Endorse transfer: Ria Vance' })).toHaveTextContent('Endorse transfer');
        expect(btn('decline')).not.toBeNull();
        expect(row().textContent).not.toMatch(/Approve/);
        expect(row().querySelector('[data-transfer-losing-comments]')).toBeNull();
        expect(row().textContent).not.toContain('—');
    });

    it('the gaining stage reads as joining; no reason drawn when the member wrote none', () => {
        render(<NeedsYouPage {...props(readOf(stageRow({ transfer: facts({ stage: 'gaining', why: null, fromUnit: null }) })), { answerTransfer: vi.fn(async () => undefined) })} />);
        expect(row()).toHaveAttribute('data-transfer-answer', 'gaining');
        expect(row().querySelector('[data-transfer-stage]')?.textContent).toContain('Joining your unit');
        expect(row().textContent).toContain('No unit → Gamma');
        expect(row().querySelector('[data-transfer-why]')).toBeNull();
    });

    it('the gaining stage: Endorse transfer is one press, no comments sent; the row says Endorsed.', async () => {
        const answer = vi.fn(async () => undefined);
        render(<NeedsYouPage {...props(readOf(gainingRow()), { answerTransfer: answer })} />);
        fireEvent.click(btn('endorse')!);
        expect(row().querySelector('[data-transfer-endorse]')).toBeNull();
        await waitFor(() => expect(row().querySelector('[data-transfer-done]')?.textContent).toBe('Endorsed.'));
        expect(answer).toHaveBeenCalledTimes(1);
        expect(answer).toHaveBeenCalledWith(CASE, 'gaining', 'approved', undefined);
        expect(btn('endorse')).toBeNull();
    });

    it('the losing stage: Endorse transfer asks for comments (required, who reads them said), then sends them; Endorsed.', async () => {
        const answer = vi.fn(async () => undefined);
        render(<NeedsYouPage {...props(readOf(stageRow({ opensCase: true })), { answerTransfer: answer })} />);
        fireEvent.click(btn('endorse')!);
        expect(answer).not.toHaveBeenCalled();
        const form = row().querySelector('[data-transfer-endorse]') as HTMLElement;
        expect(form).not.toBeNull();
        // Open steps aside while the comments are written, as it does for a decline.
        expect(btn('open')).toBeNull();
        expect(btn('endorse')).toBeNull();
        expect(form.textContent).toContain('Comments');
        expect(form.textContent).toContain(TRANSFER_COMMENTS_HINT);
        expect(TRANSFER_COMMENTS_HINT).toBe("Visible to the joining unit's lead and People Ops, not to the member.");
        const box = within(form).getByRole('textbox');
        expect(box).toHaveAttribute('data-capture', 'classified');
        expect(box).toHaveAttribute('maxLength', String(TRANSFER_REASON_MAX));
        const send = btn('endorse-send')!;
        expect(send).toHaveTextContent('Endorse transfer');
        expect(send).toBeDisabled();
        fireEvent.submit(form);
        expect(answer).not.toHaveBeenCalled();
        fireEvent.change(box, { target: { value: '   ' } });
        expect(btn('endorse-send')).toBeDisabled();
        fireEvent.change(box, { target: { value: `  ${COMMENTS}  ` } });
        expect(btn('endorse-send')).not.toBeDisabled();
        fireEvent.click(btn('endorse-send')!);
        await waitFor(() => expect(row().querySelector('[data-transfer-done]')?.textContent).toBe('Endorsed.'));
        expect(answer).toHaveBeenCalledTimes(1);
        expect(answer).toHaveBeenCalledWith(CASE, 'losing', 'approved', COMMENTS);
        expect(row().querySelector('[data-transfer-endorse]')).toBeNull();
    });

    it('the losing stage\'s comments: Cancel and Esc leave them unsent, and Open comes back', () => {
        const answer = vi.fn(async () => undefined);
        render(<NeedsYouPage {...props(readOf(stageRow({ opensCase: true })), { answerTransfer: answer })} />);
        fireEvent.click(btn('endorse')!);
        fireEvent.change(within(row().querySelector('[data-transfer-endorse]') as HTMLElement).getByRole('textbox'), { target: { value: COMMENTS } });
        fireEvent.keyDown(row().querySelector('[data-transfer-endorse]')!, { key: 'Escape' });
        expect(row().querySelector('[data-transfer-endorse]')).toBeNull();
        expect(btn('open')).not.toBeNull();
        fireEvent.click(btn('endorse')!);
        fireEvent.click(within(row()).getByRole('button', { name: 'Cancel' }));
        expect(row().querySelector('[data-transfer-endorse]')).toBeNull();
        expect(btn('open')).not.toBeNull();
        expect(answer).not.toHaveBeenCalled();
    });

    it('the gaining row shows the losing unit\'s comments under the member\'s reason, marked classified', () => {
        render(<NeedsYouPage {...props(readOf(gainingRow({ losingComments: COMMENTS })), { answerTransfer: vi.fn(async () => undefined) })} />);
        const said = row().querySelector('[data-transfer-losing-comments]') as HTMLElement;
        expect(said.textContent).toBe(`Losing unit's comments: ${COMMENTS}`);
        expect(said).toHaveAttribute('data-capture', 'classified');
        // Under the member's own reason.
        expect(row().querySelector('[data-transfer-why]')?.compareDocumentPosition(said)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
        expect(row().textContent).not.toContain('—');
    });

    it('a losing row never draws comments, whatever the wire holds; a gaining row with none draws no line', () => {
        expect(landTransferFacts(facts({ losingComments: COMMENTS }))?.losingComments).toBeNull();
        expect(landTransferFacts(facts({ stage: 'gaining', losingComments: COMMENTS }))?.losingComments).toBe(COMMENTS);
        expect(landTransferFacts(facts({ stage: 'gaining', losingComments: 7 }))?.losingComments).toBeNull();
        const { unmount } = render(<NeedsYouPage {...props(readOf(stageRow({ transfer: facts({ losingComments: COMMENTS }) })), { answerTransfer: vi.fn(async () => undefined) })} />);
        expect(row().querySelector('[data-transfer-losing-comments]')).toBeNull();
        expect(row().textContent).not.toContain(COMMENTS);
        unmount();
        render(<NeedsYouPage {...props(readOf(gainingRow()), { answerTransfer: vi.fn(async () => undefined) })} />);
        expect(row().querySelector('[data-transfer-losing-comments]')).toBeNull();
    });

    it('Decline needs a reason and says who reads it; then sends it', async () => {
        const answer = vi.fn(async () => undefined);
        render(<NeedsYouPage {...props(readOf(stageRow()), { answerTransfer: answer })} />);
        fireEvent.click(btn('decline')!);
        const form = row().querySelector('[data-transfer-decline]') as HTMLElement;
        expect(form.textContent).toContain(TRANSFER_DECLINE_HINT);
        expect(TRANSFER_DECLINE_HINT).toBe("Visible to People Ops only. The member and the other lead see that it was declined, without the reason.");
        const send = btn('decline-send')!;
        expect(send).toBeDisabled();
        fireEvent.submit(form);
        expect(answer).not.toHaveBeenCalled();
        const box = within(form).getByRole('textbox');
        expect(box).toHaveAttribute('data-capture', 'classified');
        fireEvent.change(box, { target: { value: '   ' } });
        expect(btn('decline-send')).toBeDisabled();
        fireEvent.change(box, { target: { value: '  Mid-deployment.  ' } });
        expect(btn('decline-send')).not.toBeDisabled();
        fireEvent.click(btn('decline-send')!);
        await waitFor(() => expect(row().querySelector('[data-transfer-done]')?.textContent).toBe('Declined.'));
        expect(answer).toHaveBeenCalledWith(CASE, 'losing', 'declined', 'Mid-deployment.');
    });

    it('Cancel and Esc leave the decline unsent', () => {
        const answer = vi.fn(async () => undefined);
        render(<NeedsYouPage {...props(readOf(stageRow()), { answerTransfer: answer })} />);
        fireEvent.click(btn('decline')!);
        fireEvent.keyDown(row().querySelector('[data-transfer-decline]')!, { key: 'Escape' });
        expect(row().querySelector('[data-transfer-decline]')).toBeNull();
        fireEvent.click(btn('decline')!);
        fireEvent.click(within(row()).getByRole('button', { name: 'Cancel' }));
        expect(row().querySelector('[data-transfer-decline]')).toBeNull();
        expect(answer).not.toHaveBeenCalled();
    });

    it('a refusal shows in the row, in the server\'s words, and the answer can be given again', async () => {
        const answer = vi.fn(async () => { throw Object.assign(new Error('This transfer moved on. Refresh to see where it is.'), { status: 409 }); });
        render(<NeedsYouPage {...props(readOf(gainingRow()), { answerTransfer: answer })} />);
        fireEvent.click(btn('endorse')!);
        await waitFor(() => expect(row().querySelector('[data-transfer-refusal]')?.textContent).toBe('This transfer moved on. Refresh to see where it is.'));
        expect(row().querySelector('[data-transfer-done]')).toBeNull();
        expect(btn('endorse')).not.toBeNull();
    });

    it('the server\'s refusal of an endorsement with no comments shows in the row; the comments stay to send again', async () => {
        const words = 'Add your comments for the lead of the unit they are joining (up to 500 characters).';
        const answer = vi.fn(async () => { throw Object.assign(new Error(words), { status: 400, code: 'TRANSFER_COMMENTS' }); });
        render(<NeedsYouPage {...props(readOf(stageRow()), { answerTransfer: answer })} />);
        fireEvent.click(btn('endorse')!);
        fireEvent.change(within(row().querySelector('[data-transfer-endorse]') as HTMLElement).getByRole('textbox'), { target: { value: COMMENTS } });
        fireEvent.click(btn('endorse-send')!);
        await waitFor(() => expect(row().querySelector('[data-transfer-refusal]')?.textContent).toBe(words));
        expect(row().querySelector('[data-transfer-done]')).toBeNull();
        expect(within(row().querySelector('[data-transfer-endorse]') as HTMLElement).getByRole('textbox')).toHaveValue(COMMENTS);
    });

    it('a decline that lost its race says the server\'s words in the row, never "Declined."', async () => {
        const changed = 'The transfer changed while you were on it. Reload to see it.';
        const answer = vi.fn(async () => { throw Object.assign(new Error(changed), { status: 409, code: 'TRANSFER_CHANGED' }); });
        render(<NeedsYouPage {...props(readOf(stageRow()), { answerTransfer: answer })} />);
        fireEvent.click(btn('decline')!);
        fireEvent.change(within(row().querySelector('[data-transfer-decline]') as HTMLElement).getByRole('textbox'), { target: { value: 'Mid-deployment.' } });
        fireEvent.click(btn('decline-send')!);
        await waitFor(() => expect(row().querySelector('[data-transfer-refusal]')?.textContent).toBe(changed));
        expect(row().querySelector('[data-transfer-done]')).toBeNull();
        expect(row().textContent).not.toContain('Declined.');
    });

    it('a stage row with no facts whose link opens Action required has no verb: no self-loop', () => {
        const onOpenLink = vi.fn();
        render(<NeedsYouPage {...props(readOf(stageRow({ transfer: undefined })), { answerTransfer: vi.fn(async () => undefined), onOpenLink })} />);
        expect(row()).toBeNull();
        const yours = document.querySelector('[data-needs-you-band="yours"]') as HTMLElement;
        expect(within(yours).queryByRole('button')).toBeNull();
        expect(onOpenLink).not.toHaveBeenCalled();
    });

    it('case file\'s Decline move says what is sent (tests/transferStageAnswer.test.ts: generic words, never the reason)', () => {
        expect(TRANSFER_DECLINE_CONSEQUENCE).toBe('The member stays in their unit. They and both leads are told it was declined, without the reason.');
    });
});

describe('in the shell: a lead who is no HR reader', () => {
    it('reaches Action required from the notice\'s link and answers there: hr:answer_transfer_stage with the stage it showed and the comments', async () => {
        h.needs = readOf(stageRow());
        render(<PeopleOpsView />);
        await waitFor(() => expect(row()).not.toBeNull());
        expect(h.replace).not.toHaveBeenCalled();
        fireEvent.click(btn('endorse')!);
        fireEvent.change(within(row().querySelector('[data-transfer-endorse]') as HTMLElement).getByRole('textbox'), { target: { value: COMMENTS } });
        fireEvent.click(btn('endorse-send')!);
        await waitFor(() => expect(h.act).toHaveBeenCalledTimes(1));
        expect(h.act).toHaveBeenCalledWith('hr:answer_transfer_stage', { caseId: CASE, stage: 'losing', answer: 'approved', reason: COMMENTS });
    });

    it('the gaining lead endorses in one press: no comments on the wire', async () => {
        h.needs = readOf(gainingRow({ losingComments: COMMENTS }));
        render(<PeopleOpsView />);
        await waitFor(() => expect(row()).not.toBeNull());
        expect(row().querySelector('[data-transfer-losing-comments]')?.textContent).toContain(COMMENTS);
        fireEvent.click(btn('endorse')!);
        await waitFor(() => expect(h.act).toHaveBeenCalledTimes(1));
        expect(h.act).toHaveBeenCalledWith('hr:answer_transfer_stage', { caseId: CASE, stage: 'gaining', answer: 'approved' });
    });

    it('declines with the reason', async () => {
        h.needs = readOf(stageRow());
        render(<PeopleOpsView />);
        await waitFor(() => expect(row()).not.toBeNull());
        fireEvent.click(btn('decline')!);
        fireEvent.change(within(row().querySelector('[data-transfer-decline]') as HTMLElement).getByRole('textbox'), { target: { value: 'Mid-deployment.' } });
        fireEvent.click(btn('decline-send')!);
        await waitFor(() => expect(h.act).toHaveBeenCalledWith('hr:answer_transfer_stage', { caseId: CASE, stage: 'losing', answer: 'declined', reason: 'Mid-deployment.' }));
    });

    it('lands on Openings, with Action required drawn beside it while the read holds their work', async () => {
        h.page = null;
        h.needs = readOf(stageRow());
        render(<PeopleOpsView />);
        await waitFor(() => expect(document.querySelector('[data-module-sections]')?.textContent).toContain('Action required'));
        expect(h.replace).toHaveBeenCalledWith('openings', expect.anything());
        expect(h.replace).not.toHaveBeenCalledWith('needs-you', expect.anything());
    });

    it('with no work and no address naming it, Action required is not offered', async () => {
        h.page = null;
        h.needs = readOf();
        render(<PeopleOpsView />);
        await waitFor(() => expect(h.replace).toHaveBeenCalledWith('openings', expect.anything()));
        expect(document.querySelector('[data-module-sections]')).toBeNull();
        expect(screen.queryByText('Action required')).toBeNull();
    });
});

// =============================================================================
// A lead's row says nothing of where a transfer came from (a court's transfer from a closed hearing is named to nobody outside
// it): every lead row draws the same facts and the one Decline hint, which the server keeps true by refusing a sanction's row
// in generic words on a lead's decline. People Ops' case file, which reads the origin, says on a court's transfer that its own
// reason goes on the judgment's record. No verb that goes nowhere: an owed row whose link is Action required itself has none
// whatever its source, and an interview's Conduct only for a viewer who may open Recruitment › Interviews; a member who is no
// HR reader is brought Action required only by work they can do there.
// =============================================================================

const INTERVIEW = '00000000-0000-4000-8000-000000000701';
const interviewRow = () => ({
    id: INTERVIEW, withheld: false, applicationId: '00000000-0000-4000-8000-000000000702', candidateName: 'Cal Ortega',
    scheduledAt: new Date(NOW + DAY).toISOString(), completedAt: null, status: 'Scheduled', templateId: null, interviewerId: 30, panelIds: [],
});
const sponsorRow = () => ({
    id: 2, type: 'hr_sponsor', source: 'hr_sponsor', sourceId: '00000000-0000-4000-8000-000000000703', title: 'Sponsor an applicant',
    link: NEEDS_YOU_LINK, createdAt: new Date(NOW - DAY).toISOString(),
});
const readWith = (owed: unknown[], interviews: unknown[]): NeedsYouRead =>
    landNeedsYou({ peopleNeedsYou: { owed: band(owed), interviews: band(interviews), owned: null, unclaimed: null, month: null } });
// Wait on a row with toBeInTheDocument, never `?.querySelector(…)).not.toBeNull()`: with no band yet the chain is undefined,
// which is not null, so that wait passes before the read has drawn anything.
const yoursBand = () => document.querySelector('[data-needs-you-band="yours"]') as HTMLElement;

describe('the review: a lead\'s row never says where a transfer came from', () => {
    it('origin words an older server might send are dropped at landing; the row and its Decline are the same as any other', () => {
        // The landing is an allowlist: an origin flag or word never reaches the row, whatever the wire holds.
        const stray = facts({ byJudgment: true, origin: 'judgment', ordered: 'Ordered by a judgment', why: null });
        const landed = landTransferFacts(stray);
        expect(Object.keys(landed ?? {}).sort()).toEqual(['dueAt', 'fromUnit', 'losingComments', 'member', 'stage', 'toUnit', 'why']);
        render(<NeedsYouPage {...props(readOf(stageRow({ transfer: stray })), { answerTransfer: vi.fn(async () => undefined) })} />);
        expect(row().querySelector('[data-transfer-stage]')?.textContent).toContain('Leaving your unit · Due 14 Dec');
        expect(row().textContent).not.toMatch(/judg|court|sanction|order/i);
        fireEvent.click(btn('decline')!);
        const form = row().querySelector('[data-transfer-decline]') as HTMLElement;
        expect(form.textContent).toContain(TRANSFER_DECLINE_HINT);
        expect(form.textContent).not.toMatch(/judg|court|sanction/i);
        expect(row().textContent).not.toContain('—');
    });

    it('every lead row carries the one People Ops hint: asked for, proposed, or with no reason at all', () => {
        render(<NeedsYouPage {...props(readOf(stageRow(), stageRow({ id: 3, sourceId: '00000000-0000-4000-8000-000000000502', transfer: facts({ why: null, stage: 'gaining' }) })), { answerTransfer: vi.fn(async () => undefined) })} />);
        const rows = [...document.querySelectorAll('[data-transfer-answer]')] as HTMLElement[];
        expect(rows).toHaveLength(2);
        for (const r of rows) {
            fireEvent.click(within(r).getByRole('button', { name: /^Decline/ }));
            expect(r.querySelector('[data-transfer-decline]')?.textContent).toContain(TRANSFER_DECLINE_HINT);
        }
    });

    it('People Ops\' case file, which reads the origin, says on a court\'s transfer that its reason goes on the judgment\'s record', () => {
        const file = (origin: string, kind = 'transfer') => {
            const read = landPeopleCase({ peopleCase: { view: 'full', canWrite: true, caseFile: { id: CASE, kind, sensitivity: 'routine', createdAt: new Date(NOW).toISOString(), origin }, entries: [] } });
            if (read.view !== 'full') throw new Error('not a full read');
            return read.file;
        };
        expect(transferDeclineConsequence(file('judgment'))).toBe(TRANSFER_DECLINE_CONSEQUENCE_JUDGMENT);
        expect(TRANSFER_DECLINE_CONSEQUENCE_JUDGMENT).toBe("The member stays in their unit. They and both leads are told it was declined. Your name and reason are on the judgment's record for everyone who can read it.");
        for (const other of [file('self'), file('staff'), file('hr_case'), file('judgment', 'conduct')]) {
            expect(transferDeclineConsequence(other)).toBe(TRANSFER_DECLINE_CONSEQUENCE);
        }
        expect(transferDeclineConsequence({} as Pick<CaseFileView, 'byJudgment'>)).toBe(TRANSFER_DECLINE_CONSEQUENCE);
    });
});

describe('the review: no verb that goes nowhere', () => {
    it('a sponsor\'s ask whose link is Action required itself has no verb; the row stays', () => {
        const onOpenLink = vi.fn();
        render(<NeedsYouPage {...props(readWith([sponsorRow()], []), { onOpenLink })} />);
        const sponsor = yoursBand().querySelector('[data-needs-you-row="owed:2"]') as HTMLElement;
        expect(sponsor.textContent).toContain('Sponsor');
        expect(within(sponsor).queryByRole('button')).toBeNull();
        expect(onOpenLink).not.toHaveBeenCalled();
    });

    it('an interview\'s Conduct is drawn only for a viewer who may open Recruitment › Interviews', () => {
        const onOpenInterviews = vi.fn();
        const { unmount } = render(<NeedsYouPage {...props(readWith([], [interviewRow()]), { onOpenInterviews, canOpenInterviews: false })} />);
        const iv = yoursBand().querySelector(`[data-needs-you-row="interview:${INTERVIEW}"]`) as HTMLElement;
        expect(iv.textContent).toContain('Cal Ortega');
        expect(within(iv).queryByRole('button')).toBeNull();
        unmount();
        render(<NeedsYouPage {...props(readWith([], [interviewRow()]), { onOpenInterviews, canOpenInterviews: true })} />);
        fireEvent.click(within(yoursBand()).getByRole('button', { name: /^Conduct/ }));
        expect(onOpenInterviews).toHaveBeenCalledTimes(1);
    });

    it('in the shell, a member who is no HR reader: the interview and the sponsor rows are drawn with nothing to press', async () => {
        h.needs = readWith([sponsorRow()], [interviewRow()]);
        render(<PeopleOpsView />);
        await waitFor(() => expect(yoursBand()?.querySelector(`[data-needs-you-row="interview:${INTERVIEW}"]`)).toBeInTheDocument());
        expect(yoursBand().querySelector('[data-needs-you-row="owed:2"]')).not.toBeNull();
        expect(within(yoursBand()).queryByRole('button')).toBeNull();
    });

    it('in the shell, rows with nothing to press do not bring Action required to a member who is no HR reader', async () => {
        h.page = null;
        h.needs = readWith([sponsorRow()], [interviewRow()]);
        render(<PeopleOpsView />);
        await waitFor(() => expect(h.replace).toHaveBeenCalledWith('openings', expect.anything()));
        // Let the read land (its rows counted), then the sections settle: Openings alone.
        await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
        expect(h.reads).toBeGreaterThan(0);
        expect(document.querySelector('[data-people-ops-page]')?.getAttribute('data-people-ops-page')).toBe('openings');
        expect(document.querySelector('[data-module-sections]')).toBeNull();
        expect(screen.queryByText('Action required')).toBeNull();
    });

    it('in the shell, a recruiter keeps the interview\'s Conduct', async () => {
        h.perms = ['hr:view', 'hr:recruiter'];
        h.needs = readWith([], [interviewRow()]);
        render(<PeopleOpsView />);
        await waitFor(() => expect(yoursBand()?.querySelector(`[data-needs-you-row="interview:${INTERVIEW}"]`)).toBeInTheDocument());
        expect(within(yoursBand()).getByRole('button', { name: /^Conduct/ })).toBeInTheDocument();
    });
});
