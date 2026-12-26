import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within, act as rtlAct } from '@testing-library/react';

vi.mock('../contexts/NotificationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NotificationContext')>()), useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));
vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn(), getStateSubset: vi.fn() } }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [], allUsers: [] }) }));

import CaseFileView, { type CaseFileProps } from '../components/views/peopleOps/caseFile/CaseFileView';
import { pickMember, pickedMember } from './helpers/memberPick';
import { landPeopleCase, type CaseRead } from '../components/views/peopleOps/caseFile/caseFileModel';

// =============================================================================
// The case file paints first; who can open it is a card in the dossier over a wide dialog.
//   - a posted entry shows on the log at once, marked as sending, the box free for the next; the read after it still runs
//     and the paint goes when it lands; a refusal takes the entry off the log and puts the words back in the box with the
//     server's; no toast either way;
//   - an entry's edit shows its new words at once; a refusal opens it again with what was typed and the server's words;
//   - Who can open this case is a card in the file in full (the tier and the counts) and a wide dialog for the rest, opened
//     by Manage access or the card's Manage; someone added shows at once as being added through hr:add_to_access, and comes
//     back off the list with the pick, the reason and the words on a refusal; a closed dialog keeps what was typed; the row,
//     withheld and subject views draw no card.
// =============================================================================

const MIN = 60_000;
const NOW = Date.parse('2026-10-18T12:00:00Z');
const CASE_ID = '0181aaaa-0000-4000-8000-000000000001';
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const entry = (id: string, o: Record<string, unknown> = {}) => ({
    id, kind: 'note', internal: true, message: `Entry ${id}`, authorId: 10, statementBy: null, named: null, link: null,
    action: 'entry', createdAt: ago(2 * 24 * 60 * MIN), editedAt: null, ...o,
});
function full(over: Record<string, unknown> = {}, file: Record<string, unknown> = {}): CaseRead {
    return landPeopleCase({
        peopleCase: {
            view: 'full', canWrite: true,
            caseFile: {
                id: CASE_ID, kind: 'conduct', sensitivity: 'restricted', subjectName: 'Ilya Brandt', subjectHandle: 'ibrandt', subjectUserId: 20,
                applicantUserId: null, complainantUserId: 21, complainantWithheld: false, ownerId: 10, ladderStage: 'statement_taken',
                courtFromStage: null, outcome: null, outcomeReason: null, outcomeShown: null, decidedAt: null,
                allegation: 'Pressured a probationary member.', createdAt: ago(10 * 24 * 60 * MIN), stageDueAt: null, ...file,
            },
            entries: [entry('e1')], entriesNext: null,
            accessList: [{ userId: 10, canWrite: true, addedBy: 10, addedAt: ago(MIN), addedReason: null }],
            recused: [], recusedComplete: true, courtRef: null, appealId: null, ...over,
        },
    });
}

/** A write that waits for the test to settle it. */
function deferred() {
    let resolve!: (v: unknown) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}

function show(reads: CaseRead[], act: CaseFileProps['act'], held = ['hr:recruiter']) {
    let n = 0;
    const load = vi.fn(async () => reads[Math.min(n++, reads.length - 1)]);
    const onToast = vi.fn();
    const props: CaseFileProps = {
        caseId: CASE_ID, now: NOW, selfId: 10, can: (p) => held.includes(p), load, act, onPeopleOps: vi.fn(), onCasework: vi.fn(),
        members: [{ id: 30, name: 'Tomas Grell' }, { id: 31, name: 'Ada Kerr' }], clearances: [], ranks: [], units: [], finances: false, government: false, onToast,
    };
    render(<CaseFileView {...props} />);
    return { load, onToast };
}
// The procedure lists a step's entries oldest first; these checks read them newest first, as the old log did.
const logItems = () => within(screen.getByRole('list', { name: 'Case log' })).getAllByRole('listitem').reverse();

afterEach(cleanup);

describe('a posted entry is painted', () => {
    it('shows at once as sending with the box free; the read after it runs and its answer replaces the paint; no toast', async () => {
        const write = deferred();
        const act = vi.fn((action: string) => (action === 'hr:add_entry' ? write.promise : Promise.resolve({})));
        const after = full({ entries: [entry('e2', { message: 'Spoke to the wing lead.', createdAt: ago(MIN) }), entry('e1')] });
        const { load, onToast } = show([full(), after], act);
        await screen.findByTestId('case-composer');
        fireEvent.change(screen.getByTestId('case-composer-message'), { target: { value: '  Spoke to the wing lead. ' } });
        fireEvent.click(screen.getByTestId('case-composer-submit'));
        const first = logItems()[0];
        expect(first).toHaveAttribute('data-entry-sending');
        expect(first).toHaveTextContent('Spoke to the wing lead.');
        expect(within(first).getByText('Sending')).toBeInTheDocument();
        expect(screen.getByTestId('case-composer-message')).toHaveValue('');
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:add_entry', { caseId: CASE_ID, kind: 'note', message: 'Spoke to the wing lead.', internal: true }));
        expect(load).toHaveBeenCalledTimes(1);
        await rtlAct(async () => { write.resolve({}); });
        await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
        await waitFor(() => expect(screen.getAllByText('Spoke to the wing lead.')).toHaveLength(1));
        expect(logItems()[0]).not.toHaveAttribute('data-entry-sending');
        expect(logItems()).toHaveLength(2);
        expect(onToast).not.toHaveBeenCalled();
    });

    it('a refusal takes it off the log and puts it back in the box, as sent, with the server\'s words', async () => {
        const act = vi.fn(async (action: string) => { if (action === 'hr:add_entry') throw new Error('This case is decided.'); return {}; });
        const { onToast } = show([full()], act);
        await screen.findByTestId('case-composer');
        fireEvent.click(screen.getByRole('switch', { name: /Internal/ }));
        fireEvent.change(screen.getByTestId('case-composer-message'), { target: { value: 'Shown to them' } });
        fireEvent.click(screen.getByTestId('case-composer-submit'));
        expect(await screen.findByTestId('case-composer-refusal')).toHaveTextContent('This case is decided.');
        expect(screen.getByTestId('case-composer-message')).toHaveValue('Shown to them');
        expect(screen.getByRole('switch', { name: /Internal/ })).toHaveAttribute('aria-checked', 'false');
        expect(logItems().some((li) => li.hasAttribute('data-entry-sending'))).toBe(false);
        expect(screen.queryByText('Shown to them', { selector: 'p' })).toBeNull();
        expect(onToast).not.toHaveBeenCalled();
    });

    it('a refusal leaves a kind picked or a link pasted while the post was out (the box still empty), and still says its words', async () => {
        const write = deferred();
        const act = vi.fn((action: string) => (action === 'hr:add_entry' ? write.promise : Promise.resolve({})));
        show([full()], act as CaseFileProps['act']);
        await screen.findByTestId('case-composer');
        fireEvent.change(screen.getByTestId('case-composer-message'), { target: { value: 'First note.' } });
        fireEvent.click(screen.getByTestId('case-composer-submit'));
        await waitFor(() => expect(screen.getByTestId('case-composer-message')).toHaveValue(''));
        // While it is out: Link picked and an address pasted, nothing typed in the box yet.
        fireEvent.click(screen.getByRole('radio', { name: 'Link' }));
        fireEvent.change(screen.getByTestId('case-composer-link'), { target: { value: 'https://example.test/x' } });
        await rtlAct(async () => { write.reject(new Error('This case is decided.')); await Promise.resolve(); });
        expect(await screen.findByTestId('case-composer-refusal')).toHaveTextContent('This case is decided.');
        expect(screen.getByRole('radio', { name: 'Link' })).toBeChecked();
        expect(screen.getByTestId('case-composer-link')).toHaveValue('https://example.test/x');
        expect(screen.getByTestId('case-composer-message')).toHaveValue('');
    });
});

describe('an edited entry is painted; Save stays', () => {
    it('the new words show at once; a refusal opens it again with what was typed and the server\'s words', async () => {
        const write = deferred();
        const act = vi.fn((action: string) => (action === 'hr:edit_entry' ? write.promise : Promise.resolve({})));
        show([full({ entries: [entry('e1', { createdAt: ago(2 * MIN) })] })], act);
        fireEvent.click(await screen.findByTestId('case-entry-edit'));
        fireEvent.change(screen.getByRole('textbox', { name: 'The entry' }), { target: { value: 'Entry e1, corrected' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:edit_entry', { caseId: CASE_ID, entryId: 'e1', message: 'Entry e1, corrected' }));
        expect(logItems()[0]).toHaveTextContent('Entry e1, corrected');
        expect(logItems()[0]).toHaveAttribute('data-entry-sending');
        expect(screen.queryByRole('textbox', { name: 'The entry' })).toBeNull();
        await rtlAct(async () => { write.reject(new Error('An entry is fixed after 15 minutes.')); });
        expect(await screen.findByTestId('case-entry-refusal')).toHaveTextContent('An entry is fixed after 15 minutes.');
        expect(screen.getByRole('textbox', { name: 'The entry' })).toHaveValue('Entry e1, corrected');
    });
});

describe('who can open this case: a section of the file', () => {
    it('Manage access opens the dialog; someone added shows at once through hr:add_to_access', async () => {
        const write = deferred();
        const act = vi.fn((action: string) => (action === 'hr:add_to_access' ? write.promise : Promise.resolve({})));
        const after = full({ accessList: [{ userId: 10, canWrite: true, addedBy: 10, addedAt: ago(MIN), addedReason: null }, { userId: 30, canWrite: true, addedBy: 10, addedAt: ago(0), addedReason: 'Second reader' }] });
        const { load, onToast } = show([full(), after], act);
        const section = await screen.findByTestId('case-access');
        expect(within(section).getByRole('heading', { name: 'Who can open this case · 1' })).toBeInTheDocument();
        expect(within(section).getByTestId('case-access-summary')).toHaveTextContent(/Restricted\s*1 on the list/);
        expect(screen.queryByRole('dialog')).toBeNull();
        fireEvent.click(screen.getByTestId('case-manage-access'));
        const dialog = screen.getByRole('dialog', { name: 'Who can open this case' });
        expect(within(dialog).getByTestId('case-access-tiers')).toBeInTheDocument();
        pickMember('case-access-add-member', 30, dialog);
        fireEvent.click(within(dialog).getByRole('switch', { name: 'May write' }));
        fireEvent.change(within(dialog).getByRole('textbox', { name: 'Why they need it' }), { target: { value: ' Second reader ' } });
        fireEvent.click(within(dialog).getByTestId('case-access-add-submit'));
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:add_to_access', { caseId: CASE_ID, memberId: 30, canWrite: true, reason: 'Second reader' }));
        const rows = within(dialog).getByTestId('case-access-rows');
        expect(within(rows).getByText('Adding')).toBeInTheDocument();
        expect(within(section).getByRole('heading', { name: 'Who can open this case · 2' })).toBeInTheDocument();
        expect(within(dialog).getByRole('textbox', { name: 'Why they need it' })).toHaveValue('');
        await rtlAct(async () => { write.resolve({}); });
        await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
        await waitFor(() => expect(within(rows).queryByText('Adding')).toBeNull());
        expect(within(section).getByRole('heading', { name: 'Who can open this case · 2' })).toBeInTheDocument();
        expect(onToast).not.toHaveBeenCalled();
    });

    it('the card\'s own Manage opens the same dialog; Done closes it and what was typed stays', async () => {
        show([full()], vi.fn(() => Promise.resolve({})));
        const section = await screen.findByTestId('case-access');
        fireEvent.click(within(section).getByTestId('case-access-manage'));
        const dialog = screen.getByRole('dialog', { name: 'Who can open this case' });
        fireEvent.change(within(dialog).getByRole('textbox', { name: 'Why they need it' }), { target: { value: 'Half typed' } });
        fireEvent.click(within(dialog).getByTestId('case-access-done'));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        fireEvent.click(within(section).getByTestId('case-access-manage'));
        expect(within(screen.getByRole('dialog', { name: 'Who can open this case' })).getByRole('textbox', { name: 'Why they need it' })).toHaveValue('Half typed');
    });

    it('a refused add leaves the list, with the pick, the reason and the server\'s words back', async () => {
        const act = vi.fn(async (action: string) => { if (action === 'hr:add_to_access') throw new Error('They are recused from this case.'); return {}; });
        show([full()], act);
        fireEvent.click(await screen.findByTestId('case-manage-access'));
        const section = screen.getByTestId('case-access');
        pickMember('case-access-add-member', 31, section);
        fireEvent.change(within(section).getByRole('textbox', { name: 'Why they need it' }), { target: { value: 'Witness' } });
        fireEvent.click(within(section).getByTestId('case-access-add-submit'));
        expect(await within(section).findByTestId('case-dialog-refusal')).toHaveTextContent('They are recused from this case.');
        expect(within(section).queryByText('Adding')).toBeNull();
        expect(pickedMember('case-access-add-member', section)).toBe('31');
        expect(within(section).getByRole('textbox', { name: 'Why they need it' })).toHaveValue('Witness');
    });

    it('raising the tier goes through hr:raise_sensitivity and reads the case again, no toast; only for a caseworker', async () => {
        const act = vi.fn(async () => ({}));
        const { load, onToast } = show([full({}, { sensitivity: 'routine' })], act);
        fireEvent.click(await screen.findByTestId('case-manage-access'));
        fireEvent.click(screen.getByRole('radio', { name: 'Restricted' }));
        fireEvent.change(screen.getByTestId('case-access-tier-reason'), { target: { value: 'A witness asked.' } });
        fireEvent.click(screen.getByTestId('case-access-raise'));
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:raise_sensitivity', { caseId: CASE_ID, tier: 'restricted', reason: 'A witness asked.' }));
        await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
        expect(onToast).not.toHaveBeenCalled();
        cleanup();
        show([full({}, { sensitivity: 'routine' })], act, ['hr:case:break_glass']);
        fireEvent.click(await screen.findByTestId('case-manage-access'));
        expect(screen.queryByTestId('case-access-raise-tier')).toBeNull();
        expect(screen.queryByTestId('case-access-add')).toBeNull();
    });

    it('the row and subject views draw no section', async () => {
        const subject = landPeopleCase({ peopleCase: { view: 'subject', caseFile: { id: CASE_ID, kind: 'conduct', ladderStage: 'statement_taken', outcome: null, outcomeShown: null, complainantUserId: null, complainantWithheld: true, allegation: 'What it says', createdAt: ago(MIN), stageDueAt: null, decidedAt: null }, responseState: 'none', entries: [], entriesNext: null } });
        show([subject], vi.fn(async () => ({})), []);
        expect(await screen.findByText('A case about you')).toBeInTheDocument();
        expect(screen.queryByTestId('case-access')).toBeNull();
    });
});
