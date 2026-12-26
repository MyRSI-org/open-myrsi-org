import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within, act as rtlAct } from '@testing-library/react';

// The discard question (useDiscardQuestion) asks through useNotification's confirm.
vi.mock('../contexts/NotificationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NotificationContext')>()), useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));

// =============================================================================
// The case file, rendered over a landed `people_case` answer. Verbs the viewer may not use are hidden (never greyed);
// each Decision says its consequence before the click; an entry past its 15 minutes offers no Edit; a case the court has
// says so in its header and offers no finding; a re-read that fails keeps the record and says "Couldn't refresh"; the
// ONE 404 is said in its words. Decisions go through their writers: a vetting grant (written or owed, said first), a ban
// appeal (declined needs the reason the wall shows).
// =============================================================================

vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn(), getStateSubset: vi.fn() } }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [], allUsers: [] }) }));

import CaseFileView, { ROW_UNOWNED_WORDS, type CaseFileProps } from '../components/views/peopleOps/caseFile/CaseFileView';
import { CASE_GIVEN_WORDS } from '../components/views/peopleOps/caseFile/GiveCase';
import { ENTRY_MESSAGE_MAX, landPeopleCase, type CaseRead } from '../components/views/peopleOps/caseFile/caseFileModel';
import { ENTRY_MESSAGE_MAX as WRITER_MAX } from '../lib/db/hrCases';
import { PEOPLE_OPS_UPDATE_EVENT } from '../lib/peopleOpsRealtime';
import { PEOPLE_CASE_GONE } from '../lib/peopleOpsReads';
import { caseRefOf } from '../lib/sanctions';

const MIN = 60_000;
const NOW = Date.parse('2026-10-18T12:00:00Z');
const CASE_ID = '0181aaaa-0000-4000-8000-000000000001';
/** A withheld read's handle (the shape only: the server seals and opens it). */
const HANDLE = `h1_${'Zx9_-'.repeat(20)}`;
const ago = (ms: number) => new Date(NOW - ms).toISOString();

const entry = (id: string, o: Record<string, unknown> = {}) => ({
    id, kind: 'note', internal: true, message: `Entry ${id}`, authorId: 10, statementBy: null, named: null, link: null,
    action: 'entry', createdAt: ago(2 * 24 * 60 * MIN), editedAt: null, ...o,
});
function fullRaw(file: Record<string, unknown> = {}, over: Record<string, unknown> = {}) {
    return {
        peopleCase: {
            view: 'full', canWrite: true,
            caseFile: {
                id: CASE_ID, kind: 'conduct', sensitivity: 'sealed', subjectName: 'Ilya Brandt', subjectHandle: 'ibrandt', subjectUserId: 20,
                applicantUserId: null, complainantUserId: 21, complainantWithheld: true, ownerId: 10, ladderStage: 'statement_taken',
                courtFromStage: null, outcome: null, outcomeReason: null, outcomeShown: null, decidedAt: null,
                allegation: 'Pressured a probationary member to fly an unsafe salvage run.', createdAt: ago(10 * 24 * 60 * MIN), stageDueAt: null,
                vetting_data: { secret: 'never landed' }, ...file,
            },
            entries: [entry('e1')], entriesNext: null,
            accessList: [{ userId: 10, canWrite: true, addedBy: 10, addedAt: ago(MIN), addedReason: null }],
            recused: [{ userId: 30, reasons: ['commands_subject'], overridden: false }], recusedComplete: true, courtRef: null, appealId: null,
            ...over,
        },
    };
}
const land = (raw: unknown) => landPeopleCase(raw);

function show(read: CaseRead | (() => Promise<CaseRead>), held: string[], over: Partial<CaseFileProps> = {}) {
    const can = (p: string) => held.includes(p);
    const load = vi.fn(typeof read === 'function' ? read : async () => read);
    const act = vi.fn(async () => ({}));
    const props: CaseFileProps = {
        caseId: CASE_ID, now: NOW, selfId: 10, can, load, act, onPeopleOps: vi.fn(), onCasework: vi.fn(),
        members: [{ id: 30, name: 'Tomas Grell' }], clearances: [{ id: 3, name: 'Secret', level: 3 }], ranks: [{ id: 5, name: 'Ensign' }],
        units: [{ id: 7, name: 'Wing' }], finances: true, government: true, ...over,
    };
    render(<CaseFileView {...props} />);
    return { load, act };
}
// The procedure draws each act on the step it moves (no one Decisions rail), so the acts are read wherever they sit, in page order.
const decisionEls = () => Array.from(document.querySelectorAll('[data-decision]'));
const decisions = () => decisionEls().map((b) => b.getAttribute('data-decision'));

afterEach(cleanup);

describe('the landing allowlist', () => {
    it("never lands a field the server did not mean to send, and the composer's bound is the writer's", () => {
        const read = land(fullRaw());
        expect(JSON.stringify(read)).not.toContain('never landed');
        expect(ENTRY_MESSAGE_MAX).toBe(WRITER_MAX);
        expect(() => land({ peopleCase: { view: 'full' } })).toThrow();
    });
});

describe('hidden verbs', () => {
    it('a caseworker on an open conduct case: finding, back to Reported, refer, close; no other kind\'s verbs; the composer', async () => {
        show(land(fullRaw()), ['hr:recruiter']);
        await screen.findByTestId('case-header');
        expect(decisions()).toEqual(['stage_back', 'finding', 'refer_command', 'close']);
        expect(screen.getByTestId('case-composer')).toBeInTheDocument();
    });

    it('a reader who may not act (canWrite false) is offered no Decision and no composer', async () => {
        show(land(fullRaw({}, { canWrite: false })), ['hr:recruiter']);
        await screen.findByTestId('case-header');
        expect(decisionEls()).toHaveLength(0);
        expect(screen.queryByTestId('case-composer')).toBeNull();
    });

    it('a ban appeal: a ban reader upholds or declines, an HR reviewer only refers, and Close is never offered', async () => {
        const appeal = fullRaw({ kind: 'ban_appeal', ladderStage: 'submitted', subjectUserId: null }, { appealId: 7 });
        show(land(appeal), ['admin:user:ban']);
        await screen.findByTestId('case-header');
        expect(decisions()).toEqual(['appeal_uphold', 'appeal_decline']);
        cleanup();
        show(land(appeal), ['hr:recruiter']);
        await screen.findByTestId('case-header');
        expect(decisions()).toEqual(['appeal_refer']);
        expect(screen.queryByText('Close')).toBeNull();
    });

    it('a decided case offers no Decision and says its outcome', async () => {
        show(land(fullRaw({ outcome: 'not_upheld' })), ['hr:recruiter', 'hr:manager']);
        await screen.findByTestId('case-header');
        expect(decisionEls()).toHaveLength(0);
        expect(screen.getByTestId('case-outcome')).toHaveTextContent('Not upheld');
    });
});

describe('consequences before the click', () => {
    it('every Decision carries its consequence, read as its description, before anything is clicked', async () => {
        show(land(fullRaw()), ['hr:recruiter']);
        await screen.findByTestId('case-header');
        expect(decisionEls().length).toBeGreaterThan(0);
        for (const b of decisionEls()) {
            const said = b.querySelector('[data-consequence]');
            expect(said?.textContent?.length ?? 0).toBeGreaterThan(10);
            expect(b.getAttribute('aria-describedby')).toBe(said?.id);
        }
        expect(screen.getByText('Needs a reason. Nothing is written to their record.')).toBeInTheDocument();
    });

    it('a vetting grant says, before the click, whether it writes the clearance or leaves it owed', async () => {
        const vetting = land(fullRaw({ kind: 'vetting', ladderStage: 'sign_off' }));
        show(vetting, ['hr:recruiter']);
        expect(await screen.findByText("You don't write clearances: the grant is recorded and the clearance is owed to those who do.")).toBeInTheDocument();
        cleanup();
        show(vetting, ['hr:recruiter', 'admin:user:manage_clearance']);
        expect(await screen.findByText('Their clearance is written now, at the level you choose.')).toBeInTheDocument();
    });
});

describe('the locked entry', () => {
    it('only its author edits an entry, and only inside its 15 minutes', async () => {
        const read = land(fullRaw({}, {
            entries: [
                entry('fresh', { createdAt: ago(2 * MIN) }),
                entry('old', { createdAt: ago(20 * MIN) }),
                entry('theirs', { createdAt: ago(2 * MIN), authorId: 11 }),
            ],
        }));
        show(read, ['hr:recruiter']);
        await screen.findByTestId('case-header');
        // Oldest first inside the step: read here newest first, as the read sends them.
        const items = screen.getAllByRole('listitem').filter((li) => li.hasAttribute('data-entry-kind')).reverse();
        expect(items).toHaveLength(3);
        expect(within(items[0]).getByTestId('case-entry-edit')).toBeInTheDocument();
        expect(items[1]).toHaveAttribute('data-entry-locked');
        expect(within(items[1]).queryByTestId('case-entry-edit')).toBeNull();
        expect(within(items[2]).queryByTestId('case-entry-edit')).toBeNull();
    });

    it('the log filters to what the subject is shown and to internal entries', async () => {
        show(land(fullRaw({}, { entries: [entry('a'), entry('b', { internal: false, kind: 'statement', statementBy: 21 })] })), ['hr:recruiter']);
        await screen.findByTestId('case-header');
        fireEvent.click(screen.getByRole('radio', { name: 'Shown to the subject' }));
        expect(screen.getByText('Entry b')).toBeInTheDocument();
        expect(screen.queryByText('Entry a')).toBeNull();
        expect(screen.getByText('Name withheld from the subject')).toBeInTheDocument();
    });
});

describe('the with_court state', () => {
    it('says "With the court · case 2026-04" in its header and offers no finding', async () => {
        show(land(fullRaw({ ladderStage: 'with_court', courtFromStage: 'statement_taken' }, { courtRef: '2026-04' })), ['hr:recruiter', 'hr:manager']);
        await screen.findByTestId('case-header');
        expect(screen.getByTestId('case-header-facts')).toHaveTextContent('With the court · case 2026-04');
        expect(decisionEls()).toHaveLength(0);
        expect(screen.queryByRole('button', { name: /Record a finding/ })).toBeNull();
        expect(screen.getByTestId('case-with-court')).toBeInTheDocument();
    });
});

describe("Couldn't refresh, and the ONE 404", () => {
    it('a re-read that fails keeps the record on screen and says so', async () => {
        let calls = 0;
        const read = land(fullRaw());
        show(() => (++calls === 1 ? Promise.resolve(read) : Promise.reject(new Error('boom'))), ['hr:recruiter']);
        await screen.findByTestId('case-header');
        rtlAct(() => { window.dispatchEvent(new CustomEvent(PEOPLE_OPS_UPDATE_EVENT, { detail: { kind: 'case' } })); });
        expect(await screen.findByText("Couldn't refresh. This is what was read last.")).toBeInTheDocument();
        expect(screen.getByTestId('case-allegation')).toHaveTextContent('Pressured a probationary member');
    });

    it('a case the viewer may not see is the one 404, in its words, with nothing to retry', async () => {
        show(() => Promise.reject(Object.assign(new Error('Failed'), { status: 404 })), ['hr:recruiter']);
        expect(await screen.findByTestId('case-gone')).toHaveTextContent(PEOPLE_CASE_GONE);
        expect(screen.queryByText('Try again')).toBeNull();
    });
});

describe('decisions through the file', () => {
    it('a vetting grant goes to hr:decide_vetting (the level asked, unless one is chosen); a refusal needs its reason', async () => {
        const { act, load } = show(land(fullRaw({ kind: 'vetting', ladderStage: 'sign_off' })), ['hr:recruiter']);
        fireEvent.click(await screen.findByRole('button', { name: /Grant the clearance/ }));
        fireEvent.click(screen.getByTestId('case-vetting-submit'));
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:decide_vetting', { caseId: CASE_ID, decision: 'granted' }));
        await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
        fireEvent.click(screen.getByRole('button', { name: /^Refuse/ }));
        expect(screen.getByTestId('case-vetting-submit')).toBeDisabled();
        fireEvent.change(screen.getByTestId('case-vetting-reason'), { target: { value: 'References did not check out.' } });
        fireEvent.click(screen.getByTestId('case-vetting-submit'));
        await waitFor(() => expect(act).toHaveBeenLastCalledWith('hr:decide_vetting', { caseId: CASE_ID, decision: 'refused', reason: 'References did not check out.' }));
    });

    it("a ban appeal's decline needs the reason the wall shows, and goes to ban:decide_appeal by the appeal's id", async () => {
        const { act } = show(land(fullRaw({ kind: 'ban_appeal', ladderStage: 'in_review', subjectUserId: null }, { appealId: 7 })), ['admin:user:ban']);
        fireEvent.click(await screen.findByRole('button', { name: /^Decline/ }));
        expect(screen.getByText('The ban stands. Their ban notice shows the reason you give here.')).toBeInTheDocument();
        expect(screen.getByTestId('case-appeal-submit')).toBeDisabled();
        fireEvent.change(screen.getByTestId('case-appeal-reason'), { target: { value: 'The record shows it happened.' } });
        fireEvent.click(screen.getByTestId('case-appeal-submit'));
        await waitFor(() => expect(act).toHaveBeenCalledWith('ban:decide_appeal', { appealId: 7, decision: 'declined', reason: 'The record shows it happened.' }));
    });

    it('A vetting case moves on or back a stage on hr:move_case_stage, the stage it was seen at with it', async () => {
        const { act, load } = show(land(fullRaw({ kind: 'vetting', ladderStage: 'references_out', sensitivity: 'restricted' })), ['hr:recruiter']);
        await screen.findByTestId('case-header');
        // The moves on the step it is at, the move on first and filled; Grant only at Sign-off; Refuse and Close under
        // "Other ways it ends".
        expect(decisions()).toEqual(['stage_next', 'stage_back', 'vetting_refuse', 'close']);
        fireEvent.click(screen.getByRole('button', { name: /^Move to Panel/ }));
        fireEvent.change(screen.getByTestId('case-reason-stage_next-reason'), { target: { value: '  Two referees back.  ' } });
        fireEvent.click(screen.getByTestId('case-reason-stage_next-submit'));
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:move_case_stage', { caseId: CASE_ID, from: 'references_out', to: 'panel', note: 'Two referees back.' }));
        await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
        fireEvent.click(screen.getByRole('button', { name: /^Back to Requested/ }));
        fireEvent.click(screen.getByTestId('case-reason-stage_back-submit'));
        await waitFor(() => expect(act).toHaveBeenLastCalledWith('hr:move_case_stage', { caseId: CASE_ID, from: 'references_out', to: 'requested' }));
    });

    it('A move dialog sends the move pressed, though a colleague moves the case under it; it stays open at the last stage', async () => {
        let stage = 'requested';
        const { act, load } = show(async () => land(fullRaw({ kind: 'vetting', ladderStage: stage, sensitivity: 'restricted' })), ['hr:recruiter']);
        await screen.findByTestId('case-header');
        fireEvent.click(screen.getByRole('button', { name: /^Move to References out/ }));
        fireEvent.change(screen.getByTestId('case-reason-stage_next-reason'), { target: { value: 'Referees asked.' } });
        // A colleague moves it on twice (to Sign-off, the last stage): the id-only relay re-reads the file under the open dialog.
        stage = 'sign_off';
        rtlAct(() => { window.dispatchEvent(new CustomEvent(PEOPLE_OPS_UPDATE_EVENT, { detail: { kind: 'case', id: CASE_ID } })); });
        await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
        await waitFor(() => expect(screen.queryByRole('button', { name: /^Move to / })).toBeNull());
        expect(screen.getByTestId('case-reason-stage_next-reason')).toHaveValue('Referees asked.');
        fireEvent.click(screen.getByTestId('case-reason-stage_next-submit'));
        // What was pressed, never a step on from where the case now stands: the writer refuses it as changed (409).
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:move_case_stage', { caseId: CASE_ID, from: 'requested', to: 'references_out', note: 'Referees asked.' }));
    });

    it('A conduct case moves only between Reported and Statement taken; none while command has it or for a non-caseworker', async () => {
        show(land(fullRaw({ ladderStage: 'reported' })), ['hr:recruiter']);
        await screen.findByTestId('case-header');
        expect(decisions()).toEqual(['stage_next', 'finding', 'refer_command', 'close']);
        expect(screen.getByRole('button', { name: /^Move to Statement taken/ })).toBeInTheDocument();
        cleanup();
        show(land(fullRaw({ outcome: 'referred_command' })), ['hr:recruiter']);
        await screen.findByTestId('case-header');
        expect(decisions()).toEqual(['finding', 'close']);
        cleanup();
        show(land(fullRaw({ ladderStage: 'reported', outcome: 'referred_command' })), ['hr:case:break_glass']);
        await screen.findByTestId('case-header');
        expect(decisions()).toEqual(['close']);
    });

    it('A finding sends the stage the decider saw as they pressed Record a finding, though a colleague moves the case under it', async () => {
        let stage = 'reported';
        const { act, load } = show(async () => land(fullRaw({ ladderStage: stage, sensitivity: 'restricted', complainantUserId: null, complainantWithheld: false })), ['hr:recruiter']);
        await screen.findByTestId('case-header');
        fireEvent.click(screen.getByRole('button', { name: /^Record a finding/ }));
        fireEvent.change(screen.getByTestId('case-finding-reason'), { target: { value: 'Seen at Reported.' } });
        // A colleague moves it on to Statement taken; the id-only relay re-reads the file under the open dialog.
        stage = 'statement_taken';
        rtlAct(() => { window.dispatchEvent(new CustomEvent(PEOPLE_OPS_UPDATE_EVENT, { detail: { kind: 'case', id: CASE_ID } })); });
        await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
        await waitFor(() => expect(screen.getByRole('button', { name: /^Back to Reported/ })).toBeInTheDocument());
        fireEvent.click(screen.getByTestId('case-finding-submit'));
        // The writer's compare-and-set (hr_record_finding's p_base_stage) then refuses a finding over a move it never saw.
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:record_finding', expect.objectContaining({ caseId: CASE_ID, baseStage: 'reported' })));
    });

    it('the composer links a record by its address, internal chosen while writing', async () => {
        const { act } = show(land(fullRaw()), ['hr:recruiter']);
        await screen.findByTestId('case-composer');
        fireEvent.click(screen.getByRole('radio', { name: 'Link' }));
        fireEvent.change(screen.getByTestId('case-composer-message'), { target: { value: 'The debrief' } });
        const op = '11111111-1111-4111-8111-111111111111';
        fireEvent.change(screen.getByTestId('case-composer-link'), { target: { value: `https://org.example/?view=operation-detail&operation=${op}` } });
        fireEvent.click(screen.getByTestId('case-composer-submit'));
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:add_entry', { caseId: CASE_ID, kind: 'link', message: 'The debrief', internal: true, link: { source: 'operation', id: op } }));
    });

    it('a link to a case this reader may not open comes with no id: drawn in words, nothing to open', async () => {
        const other = '22222222-2222-4222-8222-222222222222';
        const onOpenLink = vi.fn();
        const read = land(fullRaw({}, { entries: [
            entry('e1', { kind: 'link', message: 'Related, sealed', link: { source: 'hr_case', id: null } }),
            entry('e2', { kind: 'link', message: 'Related, open', link: { source: 'hr_case', id: other } }),
        ] }));
        expect((read as { entries: Array<{ link: unknown }> }).entries.map((e) => e.link)).toEqual([{ source: 'hr_case', id: null }, { source: 'hr_case', id: other }]);
        show(read, ['hr:recruiter'], { onOpenLink });
        expect(await screen.findByText('Related, sealed')).toBeInTheDocument();
        expect(screen.getAllByText('Linked evidence · Case')).toHaveLength(2);
        const opens = screen.getAllByRole('button', { name: 'Open the record' });
        expect(opens).toHaveLength(1);
        fireEvent.click(opens[0]);
        expect(onOpenLink).toHaveBeenCalledWith({ source: 'hr_case', id: other });
    });
});

describe('one h1', () => {
    it('the full file keeps its own title as the one h1 at the record title size; the bar names none', async () => {
        show(land(fullRaw()), ['hr:caseworker']);
        const title = await screen.findByRole('heading', { level: 1, name: 'Ilya Brandt' });
        expect(document.querySelectorAll('h1')).toHaveLength(1);
        expect(title.closest('[data-page-bar]')).toBeNull();
        expect(title.className).toMatch(/\btext-\[24px\]/);
        expect(title.className).toMatch(/\bsm:text-\[26px\]/);
        expect(title.className).toMatch(/\bfont-bold\b/);
    });

    it('a withheld file draws no title of its own, so the bar keeps the one h1', async () => {
        show(land({ peopleCase: { view: 'withheld', caseRow: { handle: HANDLE, withheld: true, sensitivity: 'sealed', createdAt: ago(9 * 24 * 60 * MIN), kind: 'conduct' } } }), ['hr:recruiter']);
        await screen.findByText('A case exists · sealed · day 9');
        expect(document.querySelectorAll('h1')).toHaveLength(1);
        expect(screen.getByRole('heading', { level: 1 }).closest('[data-page-bar]')).not.toBeNull();
    });
});

describe('read as a row, withheld, or as the subject', () => {
    it('withheld: its place and age only; break glass only for a holder, its reason counted to 20', async () => {
        const withheld = land({ peopleCase: { view: 'withheld', caseRow: { handle: HANDLE, withheld: true, sensitivity: 'sealed', createdAt: ago(9 * 24 * 60 * MIN), kind: 'conduct' } } });
        show(withheld, ['hr:recruiter']);
        expect(await screen.findByText('A case exists · sealed · day 9')).toBeInTheDocument();
        expect(screen.queryByTestId('case-break-glass')).toBeNull();
        cleanup();
        const { act } = show(withheld, ['hr:case:break_glass']);
        fireEvent.click(await screen.findByTestId('case-break-glass'));
        const submit = screen.getByTestId('case-glass-submit');
        fireEvent.change(screen.getByTestId('case-glass-reason'), { target: { value: 'Owner away 14 days' } });
        expect(submit).toBeDisabled();
        expect(screen.getByText('2 more characters needed')).toBeInTheDocument();
        fireEvent.change(screen.getByTestId('case-glass-reason'), { target: { value: 'Owner away 14 days now' } });
        fireEvent.click(submit);
        // Break glass names the case by the handle the read carried (the server opens it), never an id.
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:break_glass', { caseId: HANDLE, reason: 'Owner away 14 days now' }));
    });

    it('the override answered with no id (a Sealed case they are not on): read again by the handle, still the withheld file, nothing opened', async () => {
        const withheld = land({ peopleCase: { view: 'withheld', caseRow: { handle: HANDLE, withheld: true, sensitivity: 'sealed', createdAt: ago(9 * 24 * 60 * MIN) } } });
        const onOpenLink = vi.fn();
        const onPeopleOps = vi.fn();
        const onCasework = vi.fn();
        const { act, load } = show(withheld, ['hr:recruiter', 'hr:case:override_recusal'], { caseId: HANDLE, onOpenLink, onPeopleOps, onCasework });
        act.mockResolvedValue({ caseId: null } as never);
        fireEvent.click(await screen.findByTestId('case-override'));
        fireEvent.change(screen.getByTestId('case-override-dialog-reason'), { target: { value: 'Needed for the review' } });
        fireEvent.click(screen.getByTestId('case-override-dialog-submit'));
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:override_recusal', { caseId: HANDLE, reason: 'Needed for the review' }));
        await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
        expect(load.mock.calls.every((c: unknown[]) => c[0] === HANDLE)).toBe(true);
        expect(await screen.findByTestId('case-withheld-view')).toBeInTheDocument();
        expect(onOpenLink).not.toHaveBeenCalled();
        expect(onPeopleOps).not.toHaveBeenCalled();
        expect(onCasework).not.toHaveBeenCalled();
    });

    it('who hidden, why shown: the covered override holder reads the kind, the stage and why above Override, never who; everyone else as before', async () => {
        const raw = (recusal?: unknown) => ({ peopleCase: { view: 'withheld', caseRow: {
            handle: HANDLE, withheld: true, sensitivity: 'restricted', createdAt: ago(9 * 24 * 60 * MIN),
            ...(recusal === undefined ? {} : { recusal }),
            // As a careless server might send it: never landed, never drawn.
            subject: { name: 'Hidden Name' }, unitName: 'Hidden Wing',
        } } });
        // A retired direction key lands as nothing, as any unknown key does.
        const covered = land(raw({ kind: 'conduct', ladderStage: 'statement_taken', referred: false, why: ['chain', 'named', 'nonsense', 'leads_their_unit'] }));
        expect(covered.view === 'withheld' && covered.recusal).toEqual({ kind: 'conduct', ladderStage: 'statement_taken', referred: false, why: ['chain', 'named'] });
        const { act } = show(covered, ['hr:recruiter', 'hr:case:override_recusal'], { caseId: HANDLE });
        const block = await screen.findByTestId('case-withheld-recusal');
        expect(block).toHaveAttribute('data-capture', 'classified');
        expect(within(block).getByText('Conduct')).toBeInTheDocument();
        expect(within(block).getByTestId('case-withheld-facts')).toHaveTextContent('Statement taken · Restricted · day 9');
        expect(within(screen.getByTestId('case-withheld-why')).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
            "You're recused: you're in their chain of command", "You're recused: you're named in it",
        ]);
        // Above Override, in the page's order.
        const override = screen.getByTestId('case-override');
        expect(block.compareDocumentPosition(override) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(document.body.textContent).not.toMatch(/Hidden Name|Hidden Wing|A case exists/);
        fireEvent.click(override);
        fireEvent.change(screen.getByTestId('case-override-dialog-reason'), { target: { value: 'Nobody else can' } });
        fireEvent.click(screen.getByTestId('case-override-dialog-submit'));
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:override_recusal', { caseId: HANDLE, reason: 'Nobody else can' }));
        cleanup();

        // A referred case says so as a readable row would.
        show(land(raw({ kind: 'vetting', ladderStage: 'panel', referred: true, why: ['gave_statement'] })), ['hr:case:override_recusal'], { caseId: HANDLE });
        expect(await screen.findByTestId('case-withheld-facts')).toHaveTextContent('Referred to command · Restricted · day 9');
        expect(screen.getByText("You're recused: you gave a statement on it")).toBeInTheDocument();
        cleanup();

        // Without `recusal` (or a malformed one) the file is exactly today's: a case exists, its tier and its day, nothing more.
        for (const r of [undefined, { kind: 'conduct', why: [] }, { kind: 'nope', why: ['named'] }, 'named']) {
            const read = land(raw(r));
            expect(read.view === 'withheld' && 'recusal' in read).toBe(false);
            show(read, ['hr:recruiter', 'hr:case:override_recusal'], { caseId: HANDLE });
            expect(await screen.findByText('A case exists · restricted · day 9')).toBeInTheDocument();
            expect(screen.queryByTestId('case-withheld-recusal')).toBeNull();
            expect(document.body.textContent).not.toMatch(/recused:|Conduct|Hidden Name/);
            cleanup();
        }
    });

    it('the register opens a withheld file only for a viewer that file offers an act (withheldFileOffersAct is what it draws)', async () => {
        const { withheldFileOffersAct } = await import('../components/views/peopleOps/caseFile/caseFileModel');
        const withheld = land({ peopleCase: { view: 'withheld', caseRow: { handle: HANDLE, withheld: true, sensitivity: 'sealed', createdAt: ago(MIN) } } });
        for (const held of [['hr:recruiter'], ['hr:case:break_glass'], ['hr:case:override_recusal'], ['hr:recruiter', 'hr:case:break_glass', 'hr:case:override_recusal']]) {
            show(withheld, held);
            await screen.findByTestId('case-withheld-view');
            expect(screen.queryByTestId('case-glass-controls') !== null).toBe(withheldFileOffersAct((p) => held.includes(p)));
            cleanup();
        }
        expect(withheldFileOffersAct(() => false)).toBe(false);
    });

    it('a withheld answer without a handle is not one (it throws to "Couldn\'t read"); a stray id on it is never landed', () => {
        expect(() => land({ peopleCase: { view: 'withheld', caseRow: { id: CASE_ID, withheld: true, sensitivity: 'sealed', createdAt: ago(MIN) } } })).toThrow();
        const landed = land({ peopleCase: { view: 'withheld', caseRow: { handle: HANDLE, id: CASE_ID, withheld: true, sensitivity: 'sealed', createdAt: ago(MIN) } } });
        expect(JSON.stringify(landed)).not.toContain(CASE_ID);
    });

    it("the subject's own view: what they are shown and their one response; never the access list or a decision", async () => {
        const subject = land({ peopleCase: { view: 'subject', caseFile: { id: CASE_ID, kind: 'conduct', ladderStage: 'statement_taken', outcome: null, outcomeShown: null, complainantUserId: null, complainantWithheld: true, allegation: 'What it says', createdAt: ago(MIN), stageDueAt: null, decidedAt: null }, responseState: 'asked', entries: [], entriesNext: null } });
        const { act } = show(subject, []);
        expect(await screen.findByText('A case about you')).toBeInTheDocument();
        expect(screen.queryByTestId('case-manage-access')).toBeNull();
        expect(decisionEls()).toHaveLength(0);
        fireEvent.change(within(screen.getByTestId('case-respond')).getByRole('textbox'), { target: { value: 'My side' } });
        fireEvent.click(screen.getByRole('button', { name: 'Send your response' }));
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:respond_to_case', { caseId: CASE_ID, message: 'My side' }));
    });
});

describe('the address, and where the v15 vetting and transfer files went', () => {
    it('?view=people-ops&case=<uuid> is the case (a notice link, Back and Forward), written back as itself', async () => {
        const { parseAddress, formatAddress, linkTargetView } = await import('../lib/addressable');
        const a = parseAddress(`?view=people-ops&case=${CASE_ID.toUpperCase()}`);
        expect(a.entity).toEqual({ kind: 'case', id: CASE_ID });
        expect(a.view).toBe('people-ops');
        expect(formatAddress('/', { view: 'people-ops', entity: { kind: 'case', id: CASE_ID } })).toBe(`/?view=people-ops&case=${CASE_ID}`);
        expect(linkTargetView(`?view=people-ops&case=${CASE_ID}`, 1)).toBe('people-ops');
        expect(parseAddress('?view=people-ops&case=not-a-case').entity).toBeUndefined();
        // A withheld row's handle is a case address too, kept exactly as written (it is case-sensitive); a near miss is not.
        expect(parseAddress(`?view=people-ops&case=${HANDLE}`).entity).toEqual({ kind: 'case', id: HANDLE });
        expect(parseAddress(`?view=people-ops&case=H${HANDLE.slice(1)}`).entity).toBeUndefined();
        expect(parseAddress('?view=people-ops&case=h1_short').entity).toBeUndefined();
    });

    it("v15's security-vetting and internal-transfer views open the case file in place", async () => {
        const replacePeopleOps = vi.fn();
        // The context's hook, stood in by name for this one render.
        // eslint-disable-next-line @eslint-react/no-unnecessary-use-prefix
        vi.doMock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ replacePeopleOps }) }));
        const { default: LegacyCaseRedirect } = await import('../components/views/peopleOps/caseFile/LegacyCaseRedirect');
        render(<LegacyCaseRedirect caseId={CASE_ID} />);
        expect(replacePeopleOps).toHaveBeenLastCalledWith(null, { caseId: CASE_ID });
        cleanup();
        localStorage.setItem('selected_transfer_id', CASE_ID);
        render(<LegacyCaseRedirect storedKey="selected_transfer_id" />);
        expect(replacePeopleOps).toHaveBeenLastCalledWith(null, { caseId: CASE_ID });
        vi.doUnmock('../contexts/NavigationContext');
    });
});

describe('review fixes', () => {
    const subjectRaw = (file: Record<string, unknown>, responseState: string) => ({ peopleCase: {
        view: 'subject', responseState, entries: [], entriesNext: null,
        caseFile: { id: CASE_ID, kind: 'conduct', ladderStage: 'statement_taken', outcome: null, outcomeShown: null, complainantUserId: null, complainantWithheld: true, allegation: 'What it says', createdAt: ago(MIN), stageDueAt: null, decidedAt: null, ...file },
    } });

    it("a case referred to command offers its command holder Close, with its consequence; the finding stays the caseworkers'", async () => {
        const referred = land(fullRaw({ outcome: 'referred_command' }));
        const { act } = show(referred, ['hr:case:break_glass']);
        await screen.findByTestId('case-header');
        expect(decisions()).toEqual(['close']);
        expect(screen.getByText("Command's decision on the referral. Needs a reason. Nothing is written to their record.")).toBeInTheDocument();
        fireEvent.click(decisionEls()[0]);
        const dialog = await screen.findByTestId('case-reason-close');
        fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Command closes it' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Close the case' }));
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:close_case', { caseId: CASE_ID, reason: 'Command closes it' }));
        cleanup();
        show(referred, ['hr:recruiter']);
        await screen.findByTestId('case-header');
        expect(decisions()).toEqual(['finding', 'close']);
        cleanup();
        show(land(fullRaw()), ['hr:case:break_glass']);
        await screen.findByTestId('case-header');
        expect(decisionEls()).toHaveLength(0);
    });

    it('the subject is offered the form only while their response is asked, with the date it is due; otherwise it says why in words', async () => {
        show(land(subjectRaw({ stageDueAt: '2026-10-21T12:00:00Z' }, 'asked')), []);
        expect(await screen.findByTestId('case-respond-by')).toHaveTextContent('Respond by 21 Oct');
        cleanup();
        show(land(subjectRaw({ stageDueAt: '2026-10-14T12:00:00Z' }, 'asked')), []);
        expect(await screen.findByTestId('case-respond-by')).toHaveTextContent('Your response is 4 days overdue');
        cleanup();
        show(land(subjectRaw({}, 'proceeded')), []);
        expect(await screen.findByTestId('case-subject-proceeded')).toHaveTextContent('The case went ahead without your response.');
        expect(screen.queryByTestId('case-respond')).toBeNull();
        cleanup();
        show(land(subjectRaw({ ladderStage: 'with_court' }, 'asked')), []);
        expect(await screen.findByTestId('case-subject-court')).toHaveTextContent('The court has this case.');
        expect(screen.queryByTestId('case-respond')).toBeNull();
    });

    it("a withheld case's reference is never drawn, not even in the crumb", async () => {
        const withheld = land({ peopleCase: { view: 'withheld', caseRow: { handle: HANDLE, withheld: true, sensitivity: 'sealed', createdAt: ago(9 * 24 * 60 * MIN) } } });
        show(withheld, ['hr:recruiter', 'hr:case:break_glass']);
        await screen.findByTestId('case-withheld-view');
        expect(document.body.innerHTML).not.toContain(caseRefOf(CASE_ID));
        expect(document.body.innerHTML).not.toContain(CASE_ID);
        expect(document.body.innerHTML).not.toContain(HANDLE);
        cleanup();
        show(land(fullRaw()), ['hr:recruiter']);
        await screen.findByTestId('case-header');
        expect(screen.getAllByText(caseRefOf(CASE_ID), { exact: false }).length).toBeGreaterThan(0);
        cleanup();
        // Opened by a handle (`&case=h1_…`): the reference comes from the id the full read carries, never the address.
        const { load } = show(land(fullRaw()), ['hr:recruiter'], { caseId: HANDLE });
        await screen.findByTestId('case-header');
        expect(load).toHaveBeenCalledWith(HANDLE, null);
        expect(screen.getAllByText(caseRefOf(CASE_ID), { exact: false }).length).toBeGreaterThan(0);
    });

    it("the Restricted row view names the owner (or Unclaimed) and the case's age", async () => {
        const row = (ownerId: number | null) => land({ peopleCase: { view: 'row', caseRow: { id: CASE_ID, kind: 'conduct', tier: 'restricted', subject: { name: 'Ilya Brandt' }, ladderStage: 'reported', ownerId, outcome: null, createdAt: '2026-10-08T12:00:00Z' } } });
        show(row(10), ['hr:recruiter']);
        expect(await screen.findByTestId('case-row-facts')).toHaveTextContent('Opened 08 Oct · Day 11');
        expect(screen.getByTestId('case-row-owner')).toHaveTextContent(/^Owner/);
        cleanup();
        show(row(null), ['hr:recruiter']);
        expect(await screen.findByTestId('case-row-owner')).toHaveTextContent('Unclaimed');
    });

    it('a Restricted case read as its row offers no Claim, even to a manager, and says who takes it on (owner, 2026-11-22)', async () => {
        show(land({ peopleCase: { view: 'row', caseRow: { id: CASE_ID, kind: 'conduct', tier: 'restricted', subject: { name: 'Ilya Brandt' }, ladderStage: 'reported', ownerId: null, outcome: null, createdAt: '2026-10-08T12:00:00Z' } } }), ['hr:recruiter', 'hr:manager']);
        const view = await screen.findByTestId('case-row-view');
        expect(within(view).getByText(ROW_UNOWNED_WORDS)).toBeInTheDocument();
        expect(within(view).getByText('This case is restricted to the people on it.')).toBeInTheDocument();
        expect(within(view).queryByTestId('case-claim')).toBeNull();
        expect(within(view).queryByRole('button', { name: 'Claim' })).toBeNull();
    });

    // Nobody short of full access can take an unowned Restricted case, and nobody can be added to its list without full
    // access, so a manager gives it (hr:reassign_case) or it is stranded.
    it('an unowned Restricted case: a manager gives it to a caseworker, never themselves; their refusal said; no Give otherwise', async () => {
        const row = (ownerId: number | null) => land({ peopleCase: { view: 'row', caseRow: { id: CASE_ID, kind: 'vetting', tier: 'restricted', subject: { name: 'Ilya Brandt' }, ladderStage: 'requested', ownerId, outcome: null, createdAt: '2026-10-08T12:00:00Z' } } });
        const readOfficers = vi.fn(async () => [{ id: 10, name: 'Myself' }, { id: 31, name: 'Ana Ruiz' }, { id: 32, name: 'Bo Kade' }]);
        const onToast = vi.fn();
        const { act, load } = show(row(null), ['hr:recruiter', 'hr:manager'], { readOfficers, onToast });
        fireEvent.click(await screen.findByTestId('case-give-open'));
        const to = await screen.findByTestId('case-give-to') as HTMLSelectElement;
        expect(Array.from(to.options).map((o) => o.value)).toEqual(['', '31', '32']);
        fireEvent.change(to, { target: { value: '31' } });
        fireEvent.click(screen.getByTestId('case-give-save'));
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:reassign_case', { caseId: CASE_ID, toUserId: 31 }));
        await waitFor(() => expect(onToast).toHaveBeenCalledWith(CASE_GIVEN_WORDS, 'success'));
        await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
        cleanup();

        const refused = vi.fn(async () => { throw new Error('They are recused from this case.'); });
        show(row(null), ['hr:manager'], { readOfficers, act: refused });
        fireEvent.click(await screen.findByTestId('case-give-open'));
        fireEvent.change(await screen.findByTestId('case-give-to'), { target: { value: '32' } });
        fireEvent.click(screen.getByTestId('case-give-save'));
        expect(await screen.findByTestId('case-give-refusal')).toHaveTextContent('They are recused from this case.');
        cleanup();

        // A caseworker who is not a manager, or a case that has an owner: no Give (hidden, never greyed).
        show(row(null), ['hr:recruiter'], { readOfficers });
        await screen.findByTestId('case-row-view');
        expect(screen.queryByTestId('case-give-open')).toBeNull();
        cleanup();
        show(row(31), ['hr:manager'], { readOfficers });
        await screen.findByTestId('case-row-view');
        expect(screen.queryByTestId('case-give-open')).toBeNull();
        expect(readOfficers).toHaveBeenCalledTimes(2);
    });

    it("the subject's card sits beside the allegation (1i), never a whole record under it; an appeal draws none", async () => {
        const subject = vi.fn(() => <section data-testid="stub-subject-card">Subject card</section>);
        show(land(fullRaw()), ['hr:recruiter'], { subject });
        await screen.findByTestId('case-header');
        const row = screen.getByTestId('case-allegation-row');
        expect(within(row).getByTestId('case-allegation')).toBeInTheDocument();
        expect(within(row).getByTestId('stub-subject-card')).toBeInTheDocument();
        cleanup();
        show(land(fullRaw({ kind: 'ban_appeal', ladderStage: 'submitted', subjectUserId: null }, { appealId: 7 })), ['admin:user:ban'], { subject });
        await screen.findByTestId('case-header');
        expect(screen.queryByTestId('stub-subject-card')).toBeNull();
    });

    it('Who can open this case always states the three tiers and marks this one, with the recusal rules; only a caseworker raises it', async () => {
        show(land(fullRaw()), ['hr:case:break_glass']);
        fireEvent.click(await screen.findByTestId('case-manage-access'));
        const tiers = within(screen.getByTestId('case-access-tiers')).getAllByRole('listitem');
        expect(tiers.map((t) => t.getAttribute('data-tier'))).toEqual(['routine', 'restricted', 'sealed']);
        expect(tiers.filter((t) => t.hasAttribute('data-current')).map((t) => t.getAttribute('data-tier'))).toEqual(['sealed']);
        expect(screen.getByTestId('case-access-rules')).toHaveTextContent('You are the subject.');
        expect(screen.queryByTestId('case-access-raise-tier')).toBeNull();
        cleanup();
        show(land(fullRaw({ sensitivity: 'routine' })), ['hr:recruiter']);
        fireEvent.click(await screen.findByTestId('case-manage-access'));
        expect(screen.getByTestId('case-access-raise-tier')).toBeInTheDocument();
        expect(within(screen.getByTestId('case-access-tiers')).getAllByRole('listitem').find((t) => t.hasAttribute('data-current'))?.getAttribute('data-tier')).toBe('routine');
    });
});
