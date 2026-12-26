import React, { useState } from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { pickMember, pickedMember } from './helpers/memberPick';

// People Ops' person pickers are Justice's MemberPick, lifted into components/shared; a name-or-handle search over the
// roster, MemberChip rows, an optional "nobody" choice, and the roster's unread state (never a confident nobody over a
// roster that did not land). Justice's path still names the same field.

const h = vi.hoisted(() => ({
    roster: { rosterState: 'loaded' as 'pending' | 'loaded' | 'missing', usersMeta: { saturated: false } as { saturated: boolean } | null, refreshRoster: vi.fn(async () => undefined) },
    rpc: vi.fn(async (_a: string, _p: Record<string, unknown>): Promise<unknown> => ({ caseId: '' })),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => h.roster }));
vi.mock('../contexts/NotificationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NotificationContext')>()), useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));
vi.mock('../services/apiService', () => ({ default: { rpc: h.rpc, getStateSubset: vi.fn() } }));

const shared = await import('../components/shared/MemberPick');
const justice = await import('../components/views/government/justice/justicePickers');
const { default: OpenCaseSheet } = await import('../components/views/peopleOps/casework/OpenCaseSheet');
const { default: CaseFileView } = await import('../components/views/peopleOps/caseFile/CaseFileView');
const { landPeopleCase } = await import('../components/views/peopleOps/caseFile/caseFileModel');

const ROSTER = [
    { id: 11, name: 'Ann Able', rsiHandle: 'Starling' },
    { id: 12, name: 'Ann Able', rsiHandle: 'Corvid' },
    { id: 13, name: 'Bo Brand', rsiHandle: 'Heron' },
];

afterEach(() => {
    cleanup();
    h.rpc.mockClear();
    h.roster.rosterState = 'loaded';
    h.roster.usersMeta = { saturated: false };
});

function Harness({ members, initial = null, nobody = false, unread = false }: { members: typeof ROSTER; initial?: number | null; nobody?: boolean; unread?: boolean }) {
    const [value, setValue] = useState<number | null>(initial);
    return (
        <shared.MemberPick
            label="Who" name="who" testId="who" members={members} mayBeCut={false} exclude={[]} value={value} onPick={setValue} unread={unread}
            {...(nobody ? { nobody: { label: 'Nobody', onPick: () => setValue(null) } } : {})}
        />
    );
}

describe('the shared member field', () => {
    it('Justice\'s path names the same field', () => {
        expect(justice.MemberPick).toBe(shared.MemberPick);
        expect(justice.PickRow).toBe(shared.PickRow);
    });

    it('finds a member by their RSI handle, so two of one name are told apart', () => {
        render(<Harness members={ROSTER} />);
        fireEvent.change(within(screen.getByTestId('who')).getByRole('searchbox'), { target: { value: 'corv' } });
        const rows = within(screen.getByTestId('who')).getAllByRole('radio').map((r) => (r as HTMLInputElement).value);
        expect(rows).toEqual(['12']);
        pickMember('who', 12);
        expect(pickedMember('who')).toBe('12');
    });

    it('a "nobody" choice comes first, checked while nothing is picked, and picking it clears the pick', () => {
        render(<Harness members={ROSTER} initial={13} nobody />);
        const radios = within(screen.getByTestId('who')).getAllByRole('radio') as HTMLInputElement[];
        expect(radios[0].value).toBe('');
        expect(radios[0].closest('label')?.textContent).toBe('Nobody');
        expect(pickedMember('who')).toBe('13');
        fireEvent.click(radios[0]);
        expect(radios[0]).toBeChecked();
        expect(pickedMember('who')).toBe('');
    });

    it('a picked member past the first 20 stays in sight', () => {
        const many = Array.from({ length: 30 }, (_, i) => ({ id: 100 + i, name: `Member ${String(i).padStart(2, '0')}`, rsiHandle: null }));
        render(<Harness members={many as unknown as typeof ROSTER} initial={129} />);
        const rows = within(screen.getByTestId('who')).getAllByRole('radio') as HTMLInputElement[];
        expect(rows).toHaveLength(20);
        expect(rows[0].value).toBe('129');
        expect(rows[0]).toBeChecked();
        expect(screen.getByText('Showing 20 of 30. Type more of a name to narrow it.')).toBeInTheDocument();
    });

    it('A search that no longer matches the pick keeps the picked member in sight, checked and first', () => {
        render(<Harness members={ROSTER} initial={11} />);
        fireEvent.change(within(screen.getByTestId('who')).getByRole('searchbox'), { target: { value: 'heron' } });
        const rows = within(screen.getByTestId('who')).getAllByRole('radio') as HTMLInputElement[];
        expect(rows.map((r) => r.value)).toEqual(['11', '13']);
        expect(rows[0]).toBeChecked();
        fireEvent.change(within(screen.getByTestId('who')).getByRole('searchbox'), { target: { value: 'zzz' } });
        expect(pickedMember('who')).toBe('11');
        expect(screen.getByText('Nobody matches that.')).toBeInTheDocument();
    });

    it('over a roster that did not land, an empty field says it could not read the members, never "nobody"', () => {
        h.roster.rosterState = 'missing';
        render(<Harness members={[]} unread />);
        expect(screen.getByTestId('who-unread')).toBeInTheDocument();
        expect(screen.queryByText('There is nobody else to name.')).toBeNull();
        fireEvent.click(within(screen.getByTestId('who')).getByRole('button', { name: /Try again/ }));
        expect(h.roster.refreshRoster).toHaveBeenCalled();
    });

    it('over a roster that landed empty, it says there is nobody to name', () => {
        render(<Harness members={[]} />);
        expect(screen.queryByTestId('who-unread')).toBeNull();
        expect(screen.getByText('There is nobody else to name.')).toBeInTheDocument();
    });
});

describe("the access list's add on the shared field", () => {
    it('offers nobody already on the list, recused, or being added', async () => {
        const CASE = '0181aaaa-0000-4000-8000-000000000031';
        const read = landPeopleCase({
            peopleCase: {
                view: 'full', canWrite: true,
                caseFile: {
                    id: CASE, kind: 'conduct', sensitivity: 'restricted', subjectName: 'Ilya Brandt', subjectHandle: null, subjectUserId: 20, applicantUserId: null,
                    complainantUserId: null, complainantWithheld: false, ownerId: 10, ladderStage: 'reported', courtFromStage: null, outcome: null, outcomeReason: null,
                    outcomeShown: null, decidedAt: null, allegation: 'Words.', createdAt: '2026-11-28T12:00:00Z', stageDueAt: null,
                },
                entries: [], entriesNext: null,
                accessList: [{ userId: 30, canWrite: false, addedBy: 10, addedAt: '2026-11-28T12:00:00Z', addedReason: null }],
                recused: [{ userId: 31, reasons: ['commands_subject'], overridden: false }], recusedComplete: true, courtRef: null, appealId: null,
            },
        });
        const act = vi.fn((action: string) => (action === 'hr:add_to_access' ? new Promise<unknown>(() => undefined) : Promise.resolve({})));
        const members = [30, 31, 32, 33].map((id) => ({ id, name: `Member ${id}`, rsiHandle: null }));
        render(<CaseFileView caseId={CASE} now={Date.parse('2026-12-01T12:00:00Z')} selfId={10} can={(p) => p === 'hr:recruiter'} load={async () => read} act={act}
            onPeopleOps={vi.fn()} onCasework={vi.fn()} members={members} clearances={[]} ranks={[]} units={[]} finances={false} government={false} />);
        fireEvent.click(await screen.findByTestId('case-manage-access'));
        const offered = () => Array.from(screen.getByTestId('case-access-add-member').querySelectorAll<HTMLInputElement>('input[type="radio"]')).map((r) => r.value);
        expect(offered()).toEqual(['32', '33']);
        pickMember('case-access-add-member', 32);
        fireEvent.change(screen.getByRole('textbox', { name: 'Why they need it' }), { target: { value: 'Second reader.' } });
        fireEvent.click(screen.getByTestId('case-access-add-submit'));
        await waitFor(() => expect(offered()).toEqual(['33']));
    });
});

describe('Open a case on the shared field', () => {
    it('the subject is found by handle, and Nobody as complainant sends no complainant', async () => {
        render(<OpenCaseSheet open onClose={vi.fn()} members={ROSTER} onOpened={vi.fn()} />);
        fireEvent.change(within(screen.getByTestId('people-open-case-subject')).getByRole('searchbox'), { target: { value: 'starling' } });
        pickMember('people-open-case-subject', 11);
        // The subject is never their own complainant: their row is not offered there.
        expect(within(screen.getByTestId('people-open-case-complainant')).getAllByRole('radio').map((r) => (r as HTMLInputElement).value)).toEqual(['', '12', '13']);
        pickMember('people-open-case-complainant', 13);
        pickMember('people-open-case-complainant', '');
        expect(screen.queryByRole('switch', { name: /Withhold/ })).toBeNull();
        fireEvent.change(screen.getByTestId('people-open-case-statement'), { target: { value: 'It happened.' } });
        fireEvent.click(screen.getByTestId('people-open-case-submit'));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('hr:open_case', { kind: 'conduct', subjectUserId: 11, statement: 'It happened.' }));
    });

    it('a roster window that may be cut says so under the field', () => {
        h.roster.usersMeta = { saturated: true };
        render(<OpenCaseSheet open onClose={vi.fn()} members={ROSTER} onOpened={vi.fn()} />);
        expect(within(screen.getByTestId('people-open-case-subject')).getByText('This list may not include every member.')).toBeInTheDocument();
    });
});

describe('Enter in the name-or-handle search submits nothing', () => {
    // What the browser does with an Enter in a form's text field when nothing prevents it: a click on the form's default
    // (first enabled submit) button. jsdom does not, so the press is played here as the browser plays it.
    const pressEnter = (field: HTMLElement) => {
        const form = (field as HTMLInputElement).form;
        if (!fireEvent.keyDown(field, { key: 'Enter', code: 'Enter' }) || !form) return;
        const submit = Array.from(form.elements).find((el): el is HTMLButtonElement => el instanceof HTMLButtonElement && el.type === 'submit');
        if (submit && !submit.disabled) fireEvent.click(submit);
    };

    it("the case composer's Statement by: the statement is not posted with nobody named", async () => {
        const CASE = '0181aaaa-0000-4000-8000-000000000041';
        const read = landPeopleCase({
            peopleCase: {
                view: 'full', canWrite: true,
                caseFile: {
                    id: CASE, kind: 'conduct', sensitivity: 'restricted', subjectName: 'Ilya Brandt', subjectHandle: null, subjectUserId: 20, applicantUserId: null,
                    complainantUserId: null, complainantWithheld: false, ownerId: 10, ladderStage: 'reported', courtFromStage: null, outcome: null, outcomeReason: null,
                    outcomeShown: null, decidedAt: null, allegation: 'Words.', createdAt: '2026-11-28T12:00:00Z', stageDueAt: null,
                },
                entries: [], entriesNext: null,
                accessList: [{ userId: 10, canWrite: true, addedBy: 10, addedAt: '2026-11-28T12:00:00Z', addedReason: null }],
                recused: [], recusedComplete: true, courtRef: null, appealId: null,
            },
        });
        const act = vi.fn(async () => ({ success: true, data: null }));
        render(<CaseFileView caseId={CASE} now={Date.parse('2026-12-01T12:00:00Z')} selfId={10} can={(p) => p === 'hr:recruiter'} load={async () => read} act={act}
            onPeopleOps={vi.fn()} onCasework={vi.fn()} members={ROSTER} clearances={[]} ranks={[]} units={[]} finances={false} government={false} />);
        const composer = await screen.findByTestId('case-composer');
        fireEvent.change(screen.getByTestId('case-composer-message'), { target: { value: 'She saw it happen.' } });
        fireEvent.click(within(composer).getByRole('radio', { name: 'Statement' }));
        const search = within(screen.getByTestId('case-composer-by')).getByRole('searchbox');
        fireEvent.change(search, { target: { value: 'heron' } });
        expect(screen.getByTestId('case-composer-submit')).toBeEnabled();
        pressEnter(search);
        expect(act).not.toHaveBeenCalledWith('hr:add_entry', expect.anything());
        expect(screen.getByTestId('case-composer-message')).toHaveValue('She saw it happen.');
        // The pick is still a row's press, and then the press of Add to the log sends it.
        pickMember('case-composer-by', 13);
        fireEvent.click(screen.getByTestId('case-composer-submit'));
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:add_entry', expect.objectContaining({ caseId: CASE, statementByUserId: 13 })));
    });

    it('Open a case: searching for a complainant does not open the case on the pick made before', () => {
        render(<OpenCaseSheet open onClose={vi.fn()} members={ROSTER} onOpened={vi.fn()} />);
        pickMember('people-open-case-subject', 11);
        fireEvent.change(screen.getByTestId('people-open-case-statement'), { target: { value: 'It happened.' } });
        expect(screen.getByTestId('people-open-case-submit')).toBeEnabled();
        const search = within(screen.getByTestId('people-open-case-complainant')).getByRole('searchbox');
        fireEvent.change(search, { target: { value: 'heron' } });
        pressEnter(search);
        pressEnter(within(screen.getByTestId('people-open-case-subject')).getByRole('searchbox'));
        expect(h.rpc).not.toHaveBeenCalled();
    });
});
