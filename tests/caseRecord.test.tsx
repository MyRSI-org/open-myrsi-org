import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, act, cleanup } from '@testing-library/react';

// =============================================================================
// The case record over its own strict read (`gov_case?id=`), rendered. The composer is drawn only for the turn's holder
// (the read's `may.speak`); the member's rights are printed by mode (a Tribunal names no Advocate); the hearing's switch
// is the accused's alone, everyone else reads the sentence; a re-read that fails keeps the record and says so (`stale`);
// the ONE 404 leaves for the list, or is said in place in the case-only frame; a `structure` relay never re-reads a case
// (it shows no office), a relay naming its own id does.
// =============================================================================

const CASE = '6a7b8c9d-0e1f-4a2b-9c3d-4e5f60718293';
const h = vi.hoisted(() => ({
    me: 5,
    reads: [] as string[],
    answer: (_q: string): unknown => null,
    rpc: vi.fn(async (_action: string, _payload: Record<string, unknown>): Promise<unknown> => null),
}));
// The discard question (useDiscardQuestion) asks through useNotification's confirm.
vi.mock('../contexts/NotificationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NotificationContext')>()), useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));
vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign((iso?: string | null) => iso ?? '', { date: (iso?: string | null) => (iso ? iso.slice(0, 10) : ''), time: () => '', prefs: {} });
    return { useAuth: () => ({ currentUser: { id: h.me, name: 'Viewer' }, hasPermission: () => true }), useFormatDate: () => fmt };
});
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [{ id: 40, name: 'A. Kraus' }], usersMeta: { cap: 500, returned: 1, saturated: false } }) }));
vi.mock('../services/apiService', () => ({
    default: { getStateSubset: vi.fn(async (q: string) => { h.reads.push(q); return h.answer(q); }) },
}));

import CaseRecordPage, { CASE_FALLBACK_REREAD_MS } from '../components/views/government/justice/CaseRecordPage';
import { GOVERNMENT_UPDATE_EVENT } from '../lib/governmentRealtime';

const person = (id: number, name: string) => ({ id, name, avatarUrl: null });
const MAY = { speak: false, proceed: false, callMember: false, nameAdvocate: false, answerAdvocacy: false, setHearingClosed: false, withdraw: false, enterJudgment: false };
const record = (over: { case?: Record<string, unknown>; may?: Partial<typeof MAY>; [k: string]: unknown } = {}) => {
    const { case: c = {}, may = {}, ...rest } = over;
    return {
        case: {
            id: CASE, ref: '2026-04', kind: 'contested_conduct', mode: 'court', state: 'hearing', stage: 'hearing', basis: 'hr',
            allegation: 'That on 2 September the member took a salvage contract without a second hull.', links: [],
            accused: person(5, 'T. Vance'), otherParty: null, referredBy: person(7, 'CPO Okonkwo'), putter: person(7, 'CPO Okonkwo'),
            advocate: null, called: null, closed: false, openedAt: '2026-09-10T10:00:00Z', lapseDueAt: '2026-10-10T10:00:00Z', paused: false,
            endedAt: null, endReason: null, appealOfJudgmentId: null, ...c,
        },
        bench: [{ person: person(9, 'Lt Raghunathan'), office: { id: 3, name: 'Judge' }, termEndsAt: null, seatedAt: '2026-09-10T10:00:00Z' }],
        benchChecks: ['Holds a seat that can judge cases'],
        draws: [{ drawNo: 1, reason: 'opening', eligibleCount: 5, drawn: [person(9, 'Lt Raghunathan')], drawnAt: '2026-09-10T10:00:00Z' }],
        statements: [{ id: 's1', role: 'case', turn: 1, author: person(7, 'CPO Okonkwo'), body: 'The order is unambiguous.', createdAt: '2026-09-12T10:00:00Z', editedAt: null }],
        plan: [{ turn: 1, holder: 'putter' }, { turn: 2, holder: 'accused' }, { turn: 3, holder: 'putter' }, { turn: 4, holder: 'bench' }],
        turn: { at: 2, dueAt: '2026-09-15T10:00:00Z', awaiting: "the member's answer" },
        judgmentId: null, involved: true, may: { ...MAY, ...may },
        ...rest,
    };
};
const crumbs = [{ label: 'Government' }, { label: 'Cases' }];
const mount = (onGone?: () => void) => render(<CaseRecordPage id={CASE} icon="fa-landmark" crumbs={crumbs} bodyClassName="" onGone={onGone} />);
const recordReads = () => h.reads.filter((r) => r.startsWith(`gov_case&id=${CASE}`)).length;
const relay = async (detail: Record<string, unknown>) => { await act(async () => { window.dispatchEvent(new CustomEvent(GOVERNMENT_UPDATE_EVENT, { detail })); }); };

beforeEach(() => {
    h.me = 5;
    h.reads = [];
    h.answer = () => record();
    h.rpc.mockReset();
    h.rpc.mockImplementation(async () => null);
});
afterEach(cleanup);

describe('the composer', () => {
    it('is drawn only on the viewer\'s turn, with its window; a statement is sent for the case and the record reads again', async () => {
        h.answer = () => record({ may: { speak: true } });
        mount();
        const composer = await screen.findByTestId('case-composer');
        expect(composer).toHaveTextContent("Your turn: the member's answer");
        expect(within(composer).getByTestId('case-composer-due')).toHaveTextContent('2026-09-15T10:00:00Z');
        fireEvent.change(screen.getByTestId('case-statement'), { target: { value: 'I was already there.' } });
        fireEvent.click(screen.getByTestId('case-statement-send'));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('gov:add_statement', { caseId: CASE, body: 'I was already there.' }));
        await waitFor(() => expect(recordReads()).toBe(2));
    });

    it('is not drawn for anyone else, though the awaiting row says whose turn it is', async () => {
        mount();
        await screen.findByTestId('case-record');
        expect(screen.queryByTestId('case-composer')).toBeNull();
        expect(screen.getByText("Awaiting: the member's answer")).toBeInTheDocument();
    });

    it('a statement refused is said in the server\'s words, the text kept', async () => {
        h.answer = () => record({ may: { speak: true } });
        h.rpc.mockImplementation(async () => { throw new Error("It isn't your turn. Waiting on: the bench."); });
        mount();
        await screen.findByTestId('case-composer');
        fireEvent.change(screen.getByTestId('case-statement'), { target: { value: 'Out of turn.' } });
        fireEvent.click(screen.getByTestId('case-statement-send'));
        expect(await screen.findByTestId('case-composer-error')).toHaveTextContent('Waiting on: the bench.');
        expect(screen.getByTestId('case-statement')).toHaveValue('Out of turn.');
    });

    // The statement and the turn's move show at once; the next read takes over from the paint.
    it('a statement shows at once in its turn and the turn moves on, before the server answers; the next read takes over', async () => {
        h.answer = () => record({ may: { speak: true } });
        let answer: (v: unknown) => void = () => undefined;
        h.rpc.mockImplementation(() => new Promise((res) => { answer = res; }));
        mount();
        await screen.findByTestId('case-composer');
        fireEvent.change(screen.getByTestId('case-statement'), { target: { value: 'I was already there.' } });
        fireEvent.click(screen.getByTestId('case-statement-send'));
        const rows = screen.getByTestId('case-statements');
        expect(within(rows).getByText('I was already there.')).toBeInTheDocument();
        expect(within(rows).getByText('The member')).toBeInTheDocument();
        expect(screen.getByText('Awaiting: the one putting the case')).toBeInTheDocument();
        expect(screen.queryByTestId('case-composer')).toBeNull();
        expect(recordReads()).toBe(1);
        h.answer = () => record({
            statements: [
                ...record().statements,
                { id: 's2', role: 'member', turn: 2, author: person(5, 'T. Vance'), body: 'I was already there.', createdAt: '2026-09-13T10:00:00Z', editedAt: null },
            ],
            turn: { at: 3, dueAt: '2026-09-16T10:00:00Z', awaiting: 'the one putting the case' },
        });
        await waitFor(() => expect(h.rpc).toHaveBeenCalledTimes(1));
        await act(async () => { answer(null); });
        await waitFor(() => expect(recordReads()).toBe(2));
        await waitFor(() => expect(within(screen.getByTestId('case-statements')).getAllByText('I was already there.')).toHaveLength(1));
        expect(screen.getByText('Awaiting: the one putting the case')).toBeInTheDocument();
    });

    it('a refusal takes the painted statement back: the turn stands where it was and the composer returns', async () => {
        h.answer = () => record({ may: { speak: true } });
        h.rpc.mockImplementation(async () => { throw new Error("It isn't your turn. Waiting on: the bench."); });
        mount();
        await screen.findByTestId('case-composer');
        fireEvent.change(screen.getByTestId('case-statement'), { target: { value: 'Out of turn.' } });
        fireEvent.click(screen.getByTestId('case-statement-send'));
        expect(await screen.findByTestId('case-composer-error')).toHaveTextContent('Waiting on: the bench.');
        expect(within(screen.getByTestId('case-statements')).queryByText('Out of turn.')).toBeNull();
        expect(screen.getByText("Awaiting: the member's answer")).toBeInTheDocument();
    });

    // Lane 4 review: the accused (no gov:view, so no relay re-reads this page) answers after the bench proceeded past the
    // turn. The refusal's re-read takes the composer away; the server's words and the unsent text stay on screen.
    it("a refusal whose re-read takes the composer away still says the server's words and shows the text not sent", async () => {
        h.answer = () => record({ may: { speak: true } });
        h.rpc.mockImplementation(async () => { throw new Error("It isn't your turn. Waiting on: the one putting the case."); });
        mount();
        await screen.findByTestId('case-composer');
        h.answer = () => record({
            statements: [
                ...record().statements,
                { id: 's2', role: 'proceed', turn: 2, author: person(9, 'Lt Raghunathan'), body: 'No answer in time.', createdAt: '2026-09-16T10:00:00Z', editedAt: null },
            ],
            turn: { at: 3, dueAt: '2026-09-19T10:00:00Z', awaiting: 'the one putting the case' },
        });
        fireEvent.change(screen.getByTestId('case-statement'), { target: { value: 'A long answer typed for an hour.' } });
        fireEvent.click(screen.getByTestId('case-statement-send'));
        const unsent = await screen.findByTestId('case-unsent');
        await waitFor(() => expect(recordReads()).toBe(2));
        expect(screen.queryByTestId('case-composer')).toBeNull();
        expect(unsent).toHaveTextContent("It isn't your turn. Waiting on: the one putting the case.");
        const text = within(unsent).getByTestId('case-unsent-text');
        expect(text).toHaveValue('A long answer typed for an hour.');
        expect(text).toHaveAttribute('readonly');
        fireEvent.click(within(unsent).getByTestId('case-unsent-dismiss'));
        expect(screen.queryByTestId('case-unsent')).toBeNull();
        expect(screen.queryByDisplayValue('A long answer typed for an hour.')).toBeNull();
    });

    it('a refusal the composer survives is said in the composer alone', async () => {
        h.answer = () => record({ may: { speak: true } });
        h.rpc.mockImplementation(async () => { throw new Error("It isn't your turn. Waiting on: the bench."); });
        mount();
        await screen.findByTestId('case-composer');
        fireEvent.change(screen.getByTestId('case-statement'), { target: { value: 'Out of turn.' } });
        fireEvent.click(screen.getByTestId('case-statement-send'));
        await screen.findByTestId('case-composer-error');
        await waitFor(() => expect(recordReads()).toBe(2));
        expect(screen.queryByTestId('case-unsent')).toBeNull();
    });

    // Lane 4 review: a Court's bench turn offers both a question (speak) and Enter judgment; the form page takes the
    // body's place, and the question typed before it is there on the way back.
    it("opening Enter judgment and coming back keeps the bench's statement in the composer", async () => {
        h.me = 9;
        h.answer = () => record({ turn: { at: 4, dueAt: '2026-09-20T10:00:00Z', awaiting: 'the bench' }, may: { speak: true, enterJudgment: true } });
        mount();
        await screen.findByTestId('case-composer');
        fireEvent.change(screen.getByTestId('case-statement'), { target: { value: 'Why was a second hull not sent?' } });
        fireEvent.click(screen.getByTestId('case-enter-judgment'));
        expect(await screen.findByTestId('enter-judgment')).toBeInTheDocument();
        expect(screen.queryByTestId('case-composer')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: /^Case / }));
        await screen.findByTestId('case-composer');
        expect(screen.getByTestId('case-statement')).toHaveValue('Why was a second hull not sent?');
    });
});

// The author changes a statement's text in its 15 minutes (gov:edit_statement).
describe('a statement changed in its window', () => {
    const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    const withMine = (over: Record<string, unknown> = {}, mine: Record<string, unknown> = {}) => record({
        statements: [
            { id: 's1', role: 'case', turn: 1, author: person(7, 'CPO Okonkwo'), body: 'The order is unambiguous.', createdAt: ago(10), editedAt: null },
            { id: 's2', role: 'member', turn: 2, author: person(5, 'T. Vance'), body: 'I was already there.', createdAt: ago(5), editedAt: null, ...mine },
        ],
        turn: { at: 3, dueAt: null, awaiting: 'the reply' },
        ...over,
    });

    it('the composer says a statement can be changed for 15 minutes', async () => {
        h.answer = () => record({ may: { speak: true } });
        mount();
        expect(await screen.findByTestId('case-composer')).toHaveTextContent('It ends your turn. You can change it for 15 minutes.');
    });

    it('Edit only on the viewer own statement; it opens the text pre-filled, Save sends it for the statement and the record reads again', async () => {
        h.answer = () => withMine();
        mount();
        await screen.findByTestId('case-statements');
        expect(screen.getAllByTestId('case-statement-edit')).toHaveLength(1);
        fireEvent.click(screen.getByTestId('case-statement-edit'));
        const text = screen.getByTestId('case-statement-edit-text') as HTMLTextAreaElement;
        expect(text.value).toBe('I was already there.');
        expect(text.maxLength).toBe(8000);
        expect(screen.getByTestId('case-statement-editor')).toHaveTextContent('Your statement');
        fireEvent.change(text, { target: { value: 'I was already at the marker.' } });
        fireEvent.click(screen.getByTestId('case-statement-edit-save'));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('gov:edit_statement', { caseId: CASE, statementId: 's2', body: 'I was already at the marker.' }));
        await waitFor(() => expect(recordReads()).toBe(2));
        expect(screen.queryByTestId('case-statement-editor')).toBeNull();
    });

    it('from the keyboard: Edit puts focus in the text; Cancel and a saved change put it back on that statement’s Edit', async () => {
        h.answer = () => withMine();
        mount();
        const edit = await screen.findByTestId('case-statement-edit');
        edit.focus();
        fireEvent.click(edit);
        const text = screen.getByTestId('case-statement-edit-text') as HTMLTextAreaElement;
        expect(document.activeElement).toBe(text);
        expect(text.selectionStart).toBe(text.value.length);
        const cancel = screen.getByTestId('case-statement-edit-cancel');
        cancel.focus();
        fireEvent.click(cancel);
        expect(screen.queryByTestId('case-statement-editor')).toBeNull();
        expect(document.activeElement).toBe(screen.getByTestId('case-statement-edit'));
        fireEvent.click(screen.getByTestId('case-statement-edit'));
        fireEvent.change(screen.getByTestId('case-statement-edit-text'), { target: { value: 'I was already at the marker.' } });
        screen.getByTestId('case-statement-edit-save').focus();
        fireEvent.click(screen.getByTestId('case-statement-edit-save'));
        await waitFor(() => expect(screen.queryByTestId('case-statement-editor')).toBeNull());
        // The page moves focus in an effect after the commit that closed the editor, and React may run that effect a task
        // later than the commit itself: wait for the focus, not only for the editor to go.
        await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('case-statement-edit')));
        expect(document.activeElement?.getAttribute('data-statement-edit')).toBe('s2');
    });

    it('a saved change whose Edit has gone (the hearing paused meanwhile) puts focus on its row, never the page', async () => {
        h.answer = () => withMine();
        h.rpc.mockImplementation(async () => { h.answer = () => withMine({ case: { paused: true } }); return null; });
        mount();
        fireEvent.click(await screen.findByTestId('case-statement-edit'));
        fireEvent.change(screen.getByTestId('case-statement-edit-text'), { target: { value: 'I was already at the marker.' } });
        fireEvent.click(screen.getByTestId('case-statement-edit-save'));
        await waitFor(() => expect(screen.queryByTestId('case-statement-editor')).toBeNull());
        expect(screen.queryByTestId('case-statement-edit')).toBeNull();
        // As above: the focus move is the effect after the editor's commit, which can land a task after it. It must land on
        // the row (a focus left on the page fails here when the wait runs out).
        const row = () => screen.getByTestId('case-statements').querySelectorAll('[data-statement]')[1];
        await waitFor(() => expect(document.activeElement).toBe(row()));
        expect(row()).toHaveTextContent('I was already there.');
    });

    it('a proceed reason keeps its own cap', async () => {
        h.me = 9;
        h.answer = () => withMine({}, { role: 'proceed', author: person(9, 'Lt Raghunathan'), body: 'Three days passed with no answer.' });
        mount();
        fireEvent.click(await screen.findByTestId('case-statement-edit'));
        expect((screen.getByTestId('case-statement-edit-text') as HTMLTextAreaElement).maxLength).toBe(500);
        expect(screen.getByTestId('case-statement-editor')).toHaveTextContent('Your reason');
    });

    it('a refusal is said in place in the server words, the text kept', async () => {
        h.answer = () => withMine();
        h.rpc.mockImplementation(async () => { throw new Error('A statement can be changed for 15 minutes. Add a new one instead.'); });
        mount();
        fireEvent.click(await screen.findByTestId('case-statement-edit'));
        fireEvent.change(screen.getByTestId('case-statement-edit-text'), { target: { value: 'Late words.' } });
        fireEvent.click(screen.getByTestId('case-statement-edit-save'));
        expect(await screen.findByTestId('case-statement-edit-error')).toHaveTextContent('A statement can be changed for 15 minutes. Add a new one instead.');
        expect((screen.getByTestId('case-statement-edit-text') as HTMLTextAreaElement).value).toBe('Late words.');
    });

    it.each([
        ['past its 15 minutes', {}, { createdAt: ago(16) }],
        ['the case paused', { case: { paused: true } }, {}],
        ['the case decided', { case: { stage: 'decided', state: 'decided' } }, {}],
    ] as const)('no Edit: %s', async (_w, over, mine) => {
        h.answer = () => withMine(over as Record<string, unknown>, mine);
        mount();
        await screen.findByTestId('case-statements');
        expect(screen.queryByTestId('case-statement-edit')).toBeNull();
    });

    it('Edit goes when the window closes', async () => {
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
        try {
            h.answer = () => withMine({}, { createdAt: new Date(Date.now() - 15 * 60_000 + 10_000).toISOString() });
            mount();
            await screen.findByTestId('case-statement-edit');
            // The page's clock joins in an effect after the commit that drew Edit, and React may run that effect a task after
            // the commit: wait (in real time) for its interval before moving the clock on, or the move finds no clock to tick.
            for (let i = 0; i < 100 && vi.getTimerCount() === 0; i += 1) await new Promise((r) => setTimeout(r, 10));
            await act(async () => { vi.advanceTimersByTime(30_000); });
            expect(screen.queryByTestId('case-statement-edit')).toBeNull();
        } finally {
            vi.useRealTimers();
        }
    });
});

describe('the member\'s rights, by mode', () => {
    it('a Court prints four, the third with the Advocate; a Tribunal\'s third is the call alone', async () => {
        const a = mount();
        const court = await screen.findByTestId('case-rights');
        expect(within(court).getAllByRole('listitem')).toHaveLength(4);
        expect(court).toHaveTextContent('To call one member to speak, and to ask a member to speak for them as their Advocate');
        a.unmount();
        h.answer = () => record({ case: { mode: 'tribunal' } });
        mount();
        const tribunal = await screen.findByTestId('case-rights');
        expect(within(tribunal).getAllByRole('listitem')).toHaveLength(4);
        expect(tribunal).toHaveTextContent('To call one member to speak');
        expect(tribunal).not.toHaveTextContent('Advocate');
    });

    it('a challenge with no accused prints no member\'s rights', async () => {
        h.answer = () => record({ case: { kind: 'order_or_election', basis: 'seat', accused: null } });
        mount();
        await screen.findByTestId('case-record');
        expect(screen.queryByTestId('case-rights')).toBeNull();
    });
});

describe('who can watch', () => {
    it('the accused holds the switch: closing sends closed=true for the case', async () => {
        h.answer = () => record({ may: { setHearingClosed: true } });
        mount();
        await screen.findByTestId('case-watch');
        const sw = screen.getByRole('switch', { name: /Open to the org/ });
        expect(sw).toHaveAttribute('aria-checked', 'true');
        fireEvent.click(sw);
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('gov:set_hearing_closed', { caseId: CASE, closed: true }));
    });

    it('anyone else reads the sentence, with no switch', async () => {
        h.me = 9;
        h.answer = () => record({ case: { closed: true } });
        mount();
        await screen.findByTestId('case-watch');
        expect(screen.queryByRole('switch')).toBeNull();
        expect(screen.getByTestId('case-watch-words')).toHaveTextContent("Closed at the member's request: only those in the case can read it.");
    });

    // Only the accused may close a hearing (the read's may.setHearingClosed), so a challenge, which accuses no member,
    // and a case no longer heard never tell a reader that the member can.
    it.each([
        ['an order challenge (no accused)', { kind: 'order_or_election', basis: 'seat', accused: null }],
        ['a case no longer heard', { stage: 'decided', state: 'decided' }],
    ])('%s: nobody is told the member can close it', async (_what, c) => {
        h.me = 99;
        h.answer = () => record({ case: c, involved: false, turn: null });
        mount();
        await screen.findByTestId('case-watch');
        expect(screen.queryByTestId('case-watch-switch')).toBeNull();
        expect(screen.getByTestId('case-watch-words')).toHaveTextContent(/^Open to anyone who can open Government\.$/);
    });

    it('an open hearing with a member accused says only the member can close it', async () => {
        h.me = 99;
        h.answer = () => record({ involved: false });
        mount();
        expect(await screen.findByTestId('case-watch-words')).toHaveTextContent('Open to anyone who can open Government. Only the member can close it.');
    });
});

// A challenge or a removal says WHAT it is about, beside where it came from (24s.
describe('what the case is about', () => {
    it.each([
        ['an order', { kind: 'order', id: '3c3c3c3c-3c3c-4c3c-8c3c-3c3c3c3c3c3c', number: 'SO-4', title: 'Two hulls on salvage' }, 'The order', 'SO-4 · Two hulls on salvage'],
        ['an election', { kind: 'election', id: 77, title: 'Spring council' }, 'The election', 'Spring council'],
        ['an office', { kind: 'office', office: { id: 4, name: 'Quartermaster', abolished: false } }, 'The office', 'Quartermaster'],
    ])('%s is named by the provenance', async (_what, subject, label, words) => {
        h.answer = () => record({ case: { kind: subject.kind === 'office' ? 'office_removal' : 'order_or_election', basis: 'seat', subject } });
        mount();
        const named = await screen.findByTestId('case-subject');
        expect(named).toHaveTextContent(label);
        expect(named).toHaveTextContent(words);
        expect(screen.getByTestId('case-provenance')).toContainElement(named);
    });

    // A link to that record only where the viewer may open Government (the shell passes the opener then); else text.
    it.each([
        ['an order', { kind: 'order', id: '3c3c3c3c-3c3c-4c3c-8c3c-3c3c3c3c3c3c', number: 'SO-4', title: 'Two hulls on salvage' }, { page: 'all-orders', record: { kind: 'order', id: '3c3c3c3c-3c3c-4c3c-8c3c-3c3c3c3c3c3c' } }],
        ['an election', { kind: 'election', id: 77, title: 'Spring council' }, { page: 'elections', record: { kind: 'election', id: '77' } }],
        ['an office', { kind: 'office', office: { id: 4, name: 'Quartermaster', abolished: false } }, { page: 'overview', record: { kind: 'office', id: '4' } }],
    ])('%s opens its record for a viewer who may open Government, and is text for one who may not', async (_what, subject, target) => {
        h.answer = () => record({ case: { kind: subject.kind === 'office' ? 'office_removal' : 'order_or_election', basis: 'seat', subject } });
        const onOpenSubject = vi.fn();
        render(<CaseRecordPage id={CASE} icon="fa-landmark" crumbs={crumbs} bodyClassName="" onOpenSubject={onOpenSubject} />);
        fireEvent.click(await screen.findByTestId('case-subject-link'));
        expect(onOpenSubject).toHaveBeenCalledWith(target);
        cleanup();
        mount();
        await screen.findByTestId('case-subject');
        expect(screen.queryByTestId('case-subject-link')).toBeNull();
    });

    it('a case about no order, election or office names none', async () => {
        mount();
        await screen.findByTestId('case-provenance');
        expect(screen.queryByTestId('case-subject')).toBeNull();
    });

    it('a subject of the wrong shape is a record that could not be read, never a guess', async () => {
        h.answer = () => record({ case: { kind: 'order_or_election', subject: { kind: 'order', id: 'not-a-case-uuid', title: 3 } } });
        mount();
        expect(await screen.findByTestId('case-unavailable')).toBeInTheDocument();
    });
});

describe('the read', () => {
    it('a re-read that fails keeps the record and says it may be out of date', async () => {
        mount();
        await screen.findByTestId('case-record');
        h.answer = () => { throw Object.assign(new Error('down'), { status: 503 }); };
        await relay({ kind: 'case', id: CASE });
        expect(await screen.findByTestId('case-stale')).toHaveTextContent("Couldn't refresh this case.");
        expect(screen.getByTestId('case-record')).toBeInTheDocument();
        expect(screen.getByText('The order is unambiguous.')).toBeInTheDocument();
    });

    it('the ONE 404 leaves for the list when there is one, and is said in place when there is not', async () => {
        h.answer = () => { throw Object.assign(new Error('That case is no longer available.'), { status: 404 }); };
        const onGone = vi.fn();
        const a = mount(onGone);
        await waitFor(() => expect(onGone).toHaveBeenCalledTimes(1));
        expect(screen.queryByTestId('case-record')).toBeNull();
        a.unmount();
        mount();
        expect(await screen.findByTestId('case-gone')).toHaveTextContent('That case could not be opened.');
    });

    // A party without gov:view never hears government_update (a staff signal); the open case re-reads on their own
    // notice and on the slow clock while the tab shows. A viewer who hears it never polls.
    it('a viewer who never hears the Government signal re-reads the open case on their own notice and on the slow clock', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        // The page listens for the notice from an effect that runs after the record is drawn. findBy returns once the record
        // is in the DOM, which can come before React runs that effect (a slow first render under coverage yields first), so
        // the notice is sent only once the page is listening for it.
        const listens = vi.spyOn(window, 'addEventListener');
        try {
            render(<CaseRecordPage id={CASE} icon="fa-landmark" crumbs={crumbs} bodyClassName="" hearsGovernment={false} />);
            await screen.findByTestId('case-record');
            expect(recordReads()).toBe(1);
            await waitFor(() => expect(listens).toHaveBeenCalledWith('app:realtime:notification-update', expect.any(Function)));
            await act(async () => { window.dispatchEvent(new CustomEvent('app:realtime:notification-update', { detail: { targetUserIds: [5] } })); });
            await waitFor(() => expect(recordReads()).toBe(2));
            await act(async () => { vi.advanceTimersByTime(CASE_FALLBACK_REREAD_MS); });
            await waitFor(() => expect(recordReads()).toBe(3));
        } finally {
            listens.mockRestore();
            vi.useRealTimers();
        }
    });

    it('a viewer who hears the Government signal never re-reads on a notice or a clock; nor does an ended case', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
            mount();
            await screen.findByTestId('case-record');
            await act(async () => { window.dispatchEvent(new CustomEvent('app:realtime:notification-update', { detail: { targetUserIds: [5] } })); });
            await act(async () => { vi.advanceTimersByTime(CASE_FALLBACK_REREAD_MS * 2); });
            expect(recordReads()).toBe(1);
            cleanup();
            h.reads = [];
            h.answer = () => record({ case: { state: 'ended', stage: 'ended', endedAt: '2026-09-20T10:00:00Z', endReason: 'withdrawn' } });
            render(<CaseRecordPage id={CASE} icon="fa-landmark" crumbs={crumbs} bodyClassName="" hearsGovernment={false} />);
            await screen.findByTestId('case-record');
            await act(async () => { vi.advanceTimersByTime(CASE_FALLBACK_REREAD_MS * 2); });
            expect(recordReads()).toBe(1);
        } finally {
            vi.useRealTimers();
        }
    });

    it('a `structure` relay never re-reads a case; one naming its own id does', async () => {
        mount();
        await screen.findByTestId('case-record');
        expect(recordReads()).toBe(1);
        await relay({ kind: 'structure' });
        await relay({ kind: 'case', id: '00000000-0000-4000-8000-000000000000' });
        expect(recordReads()).toBe(1);
        await relay({ kind: 'case', id: CASE });
        await waitFor(() => expect(recordReads()).toBe(2));
    });

    // Closing a hearing relays { kind; 'case' } with NO id (relay.ts), so an open record re-reads on it; a gov:view reader
    // outside the case reads the ONE 404 and the hearing leaves their screen, rather than staying there now that it is
    // closed to them. A record found once is never sent away (the frame judges its 404 once), so it is said in place; one
    // still in the case simply sees the change.
    it('a case relay with no id re-reads the open record; for a reader the closing shut out, the hearing leaves the screen', async () => {
        h.me = 99;
        h.answer = () => record({ involved: false });
        const onGone = vi.fn();
        mount(onGone);
        await screen.findByTestId('case-allegation');
        expect(recordReads()).toBe(1);
        h.answer = () => { throw Object.assign(new Error('That case is no longer available.'), { status: 404 }); };
        await relay({ kind: 'case' });
        await waitFor(() => expect(recordReads()).toBe(2));
        expect(await screen.findByTestId('case-gone')).toHaveTextContent('That case could not be opened.');
        expect(screen.queryByTestId('case-allegation')).toBeNull();
        expect(screen.queryByText('The order is unambiguous.')).toBeNull();
        expect(onGone).not.toHaveBeenCalled();
    });

    it('a case relay with no id shows a reader still in the case what changed', async () => {
        mount();
        await screen.findByTestId('case-record');
        h.answer = () => record({ case: { closed: true } });
        await relay({ kind: 'case' });
        await waitFor(() => expect(recordReads()).toBe(2));
        expect(await screen.findByTestId('case-watch-words')).toHaveTextContent("Closed at the member's request");
    });

    it('a judgment relay with no id does not re-read a case record', async () => {
        mount();
        await screen.findByTestId('case-record');
        await relay({ kind: 'judgment' });
        await new Promise((r) => setTimeout(r, 20));
        expect(recordReads()).toBe(1);
    });
});

describe('the states and the acts', () => {
    it('a lapse is said once, with its judgment to read; the passage rail shows where it stands', async () => {
        const onOpen = vi.fn();
        h.answer = () => record({ case: { stage: 'lapsed', state: 'lapsed' }, turn: null, judgmentId: '1d2e3f40-5a6b-4c7d-8e9f-a0b1c2d3e4f5' });
        render(<CaseRecordPage id={CASE} icon="fa-landmark" crumbs={crumbs} bodyClassName="" onOpenJudgment={onOpen} />);
        expect(await screen.findByTestId('case-ended')).toHaveTextContent('Lapsed after 30 days with no judgment.');
        expect(screen.getByTestId('government-record-status')).toHaveTextContent('Lapsed');
        fireEvent.click(screen.getByTestId('case-judgment-link'));
        expect(onOpen).toHaveBeenCalledWith('1d2e3f40-5a6b-4c7d-8e9f-a0b1c2d3e4f5');
    });

    it('a short bench says it could not draw a new judge', async () => {
        h.answer = () => record({ case: { mode: 'tribunal' } });
        mount();
        expect(await screen.findByTestId('case-bench-short')).toHaveTextContent("Couldn't draw a new judge.");
    });

    it('the draw\'s eligible names only when the read carries the audit (a gov:admin outside the case)', async () => {
        const a = mount();
        await screen.findByTestId('case-record');
        expect(screen.queryByTestId('case-draw-audit')).toBeNull();
        a.unmount();
        h.answer = () => record({ drawAudit: [{ drawNo: 1, eligible: [person(9, 'Lt Raghunathan'), person(12, 'Cdr Ilsley')], recusedCount: 2 }] });
        mount();
        const audit = await screen.findByTestId('case-draw-audit');
        expect(audit).toHaveTextContent('Draw 1 · 2 could sit · 2 set aside');
        expect(audit).toHaveTextContent('Cdr Ilsley');
    });

    it('Proceed past this turn only for the bench the read names, with a reason', async () => {
        const a = mount();
        await screen.findByTestId('case-record');
        expect(screen.queryByTestId('case-proceed')).toBeNull();
        a.unmount();
        h.answer = () => record({ may: { proceed: true } });
        mount();
        fireEvent.click(await screen.findByTestId('case-proceed'));
        fireEvent.change(screen.getByTestId('case-reason'), { target: { value: 'Three days passed with no answer.' } });
        fireEvent.click(screen.getByTestId('case-reason-send'));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('gov:proceed_past_turn', { caseId: CASE, reason: 'Three days passed with no answer.' }));
    });

    it('the turn passed shows at once; the dialog closes on the server\'s answer, never waiting on the re-read', async () => {
        h.answer = () => record({ may: { proceed: true } });
        let answer: (v: unknown) => void = () => undefined;
        h.rpc.mockImplementation(() => new Promise((res) => { answer = res; }));
        mount();
        fireEvent.click(await screen.findByTestId('case-proceed'));
        fireEvent.change(screen.getByTestId('case-reason'), { target: { value: 'Three days passed with no answer.' } });
        fireEvent.click(screen.getByTestId('case-reason-send'));
        const rows = screen.getByTestId('case-statements');
        expect(within(rows).getByText('The bench proceeded')).toBeInTheDocument();
        expect(within(rows).getByText('Three days passed with no answer.')).toBeInTheDocument();
        expect(screen.getByText('Awaiting: the one putting the case')).toBeInTheDocument();
        expect(screen.queryByTestId('case-proceed')).toBeNull();
        // The re-read never lands: the dialog still closes on the write's answer, the paint held.
        h.answer = () => new Promise(() => undefined);
        await waitFor(() => expect(h.rpc).toHaveBeenCalledTimes(1));
        await act(async () => { answer(null); });
        await waitFor(() => expect(screen.queryByTestId('case-reason-dialog')).toBeNull());
        expect(within(screen.getByTestId('case-statements')).getByText('The bench proceeded')).toBeInTheDocument();
    });

    it('a turn passed and refused keeps the dialog, the reason and the server\'s words; the paint goes', async () => {
        h.answer = () => record({ may: { proceed: true } });
        h.rpc.mockImplementation(async () => { throw new Error("This turn's time has not passed yet."); });
        mount();
        fireEvent.click(await screen.findByTestId('case-proceed'));
        fireEvent.change(screen.getByTestId('case-reason'), { target: { value: 'Too soon.' } });
        fireEvent.click(screen.getByTestId('case-reason-send'));
        expect(await screen.findByTestId('case-reason-error')).toHaveTextContent("This turn's time has not passed yet.");
        expect(screen.getByTestId('case-reason')).toHaveValue('Too soon.');
        expect(within(screen.getByTestId('case-statements')).queryByText('The bench proceeded')).toBeNull();
        expect(screen.getByTestId('case-proceed')).toBeInTheDocument();
    });

    it('the accused calls a member through the picker, never naming the bench or the parties', async () => {
        h.answer = () => record({ may: { speak: true, callMember: true } });
        mount();
        fireEvent.click(await screen.findByTestId('case-call'));
        const pick = screen.getByTestId('case-person-pick');
        expect(within(pick).queryByText('Lt Raghunathan')).toBeNull();
        fireEvent.click(within(pick).getByRole('radio', { name: /A\. Kraus/ }));
        fireEvent.click(screen.getByTestId('case-person-send'));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('gov:call_member', { caseId: CASE, memberId: 40 }));
    });
});
