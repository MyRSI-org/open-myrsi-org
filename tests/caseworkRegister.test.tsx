import React from 'react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';

// The discard question (useDiscardQuestion) asks through useNotification's confirm.
vi.mock('../contexts/NotificationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NotificationContext')>()), useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));

// =============================================================================
// The Casework register (HR Redesign 1g) over `people_casework`, rendered. Withheld and sealed rows keep their place in the
// server's order and the withheld one carries no payload, whatever extra field reached the client; the tier is a StatusChip
// with its word; a sealed row wears the seal band; the kind quick row asks the server (never filters what it holds); a row
// opens only where the app can open it (hidden, never greyed); the Pager walks the server's cursor and a dead end is
// hidden. And the Open a case sheet on `hr:open_case`.
// =============================================================================

const h = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../services/apiService', () => ({ default: { rpc: h.rpc, getStateSubset: vi.fn() } }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [] }) }));

import CaseworkRegister from '../components/views/peopleOps/casework/CaseworkRegister';
import OpenCaseSheet from '../components/views/peopleOps/casework/OpenCaseSheet';
import { landCaseworkPage, type CaseworkFilter, type CaseworkPage } from '../components/views/peopleOps/peopleOpsClient';

const DAY = 86_400_000;
const NOW = Date.parse('2026-10-18T12:00:00Z');
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const readable = (n: number, o: Partial<Record<string, unknown>> = {}) => ({
    id: uuid(n), withheld: false, level: 'full', canWrite: true, kind: 'conduct', tier: 'routine',
    subject: { userId: null, name: `Subject ${n}`, handle: null }, ladderStage: 'reported', stageId: null, ownerId: null,
    outcome: null, createdAt: new Date(NOW - 5 * DAY).toISOString(), stageDueAt: null, overdue: false, ...o,
});
// A withheld row as a careless server might send it: the lander keeps its place, age and handle and nothing else (a stray
// id included: it is never landed, keyed or drawn).
const HANDLE = (n: number) => `h1_${String(n).repeat(48)}`;
const withheldRaw = (n: number) => ({ handle: HANDLE(n), id: uuid(n), withheld: true, sensitivity: 'sealed', createdAt: new Date(NOW - 9 * DAY).toISOString(), subject: { name: 'Hidden Name' }, kind: 'conduct', ownerId: 4 });

const PAGE_ONE = landCaseworkPage({
    peopleCasework: [
        readable(1, { overdue: true, stageDueAt: new Date(NOW - 4 * DAY).toISOString(), kind: 'vetting', ladderStage: 'sign_off', tier: 'restricted' }),
        withheldRaw(2),
        readable(3, { tier: 'sealed', ladderStage: 'statement_taken' }),
        readable(4, { kind: 'transfer', ladderStage: 'losing_unit' }),
    ],
    peopleCaseworkMeta: { cap: 25, returned: 4, saturated: false, oldestIncludedAt: null },
    peopleCaseworkNext: null,
});

const rowsIn = () => Array.from(document.querySelectorAll('[data-casework-register] [role="rowgroup"]:last-of-type > [role="row"]'));

afterEach(cleanup);
beforeEach(() => { h.rpc.mockReset(); });

describe('Casework register: rows in place', () => {
    it('keeps a withheld row in its place with its age only, and counts it in All', async () => {
        const load = vi.fn(async () => PAGE_ONE);
        render(<CaseworkRegister load={load} now={NOW} canOpen={() => true} onOpen={vi.fn()} />);
        await waitFor(() => expect(rowsIn()).toHaveLength(4));
        const rows = rowsIn();
        expect(rows[0].textContent).toContain('Subject 1');
        expect(rows[1].textContent).toMatch(/A case exists/);
        expect(rows[1].querySelector('[data-age]')?.textContent).toBe('9d');
        expect(rows[1]).toHaveAttribute('data-age-days', '9');
        expect(rows[1].textContent).not.toMatch(/Hidden Name|Conduct/);
        expect(rows[2].textContent).toContain('Subject 3');
        // The withheld entry reached the page as its place, age and handle, nothing else; neither its id nor its handle is drawn.
        expect(Object.keys(PAGE_ONE.rows[1]).sort()).toEqual(['createdAt', 'handle', 'sensitivity', 'withheld']);
        expect(document.body.innerHTML).not.toContain(uuid(2));
        expect(document.body.innerHTML).not.toContain(HANDLE(2));
        // The unfaceted register on one page: All counts every row in place, the withheld one included.
        expect(screen.getByRole('button', { name: /^All/ }).textContent).toContain('4');
    });

    it('draws the tier as its word, the seal band along a sealed row, and an overdue age in red', async () => {
        render(<CaseworkRegister load={async () => PAGE_ONE} now={NOW} canOpen={() => true} onOpen={vi.fn()} />);
        await waitFor(() => expect(rowsIn()).toHaveLength(4));
        const rows = rowsIn();
        expect(rows[0].querySelector('[data-status="Restricted"]')).not.toBeNull();
        expect(rows[2].querySelector('[data-status="Sealed"]')).not.toBeNull();
        expect(rows[3].querySelector('[data-status="Routine"]')).not.toBeNull();
        expect(rows[2].querySelector('[data-seal-band="edge"]')).not.toBeNull();
        expect(rows[0].querySelector('[data-seal-band]')).toBeNull();
        const age = rows[0].querySelector('[data-age]') as HTMLElement;
        expect(age.textContent).toBe('+4d');
        expect(age).toHaveAttribute('data-overdue');
        expect(age.className).toMatch(/text-risk/);
        expect(rows[3].querySelector('[data-age]')).not.toHaveAttribute('data-overdue');
        expect(rows[0].textContent).toContain('Sign-off');
        expect(rows[3].textContent).toContain('Losing unit');
    });

    it('sends its facts up from the unfaceted first page', async () => {
        const onFacts = vi.fn();
        render(<CaseworkRegister load={async () => PAGE_ONE} now={NOW} canOpen={() => true} onFacts={onFacts} onOpen={vi.fn()} />);
        // A withheld row is on the page: its due date is not this viewer's to count, so no overdue fact.
        await waitFor(() => expect(onFacts).toHaveBeenCalledWith(['4 open']));
    });
});

describe('Casework register: the kind quick row asks the server', () => {
    it('choosing Conduct reads the conduct facet; the server leaves withheld rows out and none is drawn', async () => {
        const load = vi.fn(async (f: CaseworkFilter): Promise<CaseworkPage> => (f.kind === 'conduct'
            ? { rows: PAGE_ONE.rows.filter((r) => !r.withheld && r.kind === 'conduct'), meta: null, next: null }
            : PAGE_ONE));
        render(<CaseworkRegister load={load} now={NOW} canOpen={() => true} onOpen={vi.fn()} />);
        await waitFor(() => expect(rowsIn()).toHaveLength(4));
        fireEvent.click(screen.getByRole('button', { name: /^Conduct/ }));
        await waitFor(() => expect(load).toHaveBeenLastCalledWith({ state: 'open', kind: 'conduct' }, 25, null));
        await waitFor(() => expect(rowsIn()).toHaveLength(1));
        expect(document.body.textContent).not.toMatch(/A case exists/);
    });
});

describe('Casework register: verbs and paging', () => {
    it('a row opens only where the app can open its case', async () => {
        const onOpen = vi.fn();
        render(<CaseworkRegister load={async () => PAGE_ONE} now={NOW} canOpen={(r) => r.id === uuid(1)} onOpen={onOpen} />);
        await waitFor(() => expect(rowsIn()).toHaveLength(4));
        fireEvent.click(rowsIn()[3]);
        expect(onOpen).not.toHaveBeenCalled();
        fireEvent.click(rowsIn()[1]);
        expect(onOpen).not.toHaveBeenCalled();
        fireEvent.click(rowsIn()[0]);
        expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: uuid(1) }));
    });

    it('a withheld row opens its file by its handle (the only way to the withheld view), and only where it is offered', async () => {
        const onOpen = vi.fn();
        const onOpenWithheld = vi.fn();
        render(<CaseworkRegister load={async () => PAGE_ONE} now={NOW} canOpen={() => true} onOpen={onOpen} onOpenWithheld={onOpenWithheld} />);
        await waitFor(() => expect(rowsIn()).toHaveLength(4));
        const row = rowsIn()[1];
        expect(row).toHaveAttribute('tabindex', '0');
        fireEvent.click(row);
        expect(onOpenWithheld).toHaveBeenCalledWith(HANDLE(2));
        fireEvent.keyDown(row, { key: 'Enter' });
        expect(onOpenWithheld).toHaveBeenCalledTimes(2);
        expect(onOpen).not.toHaveBeenCalled();
        // Still the withheld row: nothing of the record, neither its id nor its handle drawn, and no Override (not offered).
        expect(row.textContent).toMatch(/A case exists/);
        expect(within(row as HTMLElement).queryByRole('button')).toBeNull();
        expect(document.body.innerHTML).not.toContain(HANDLE(2));
        expect(document.body.innerHTML).not.toContain(uuid(2));
        cleanup();
        // Not offered (the withheld file offers this viewer no act): the row is not a control at all (hidden, never greyed).
        render(<CaseworkRegister load={async () => PAGE_ONE} now={NOW} canOpen={() => true} onOpen={onOpen} />);
        await waitFor(() => expect(rowsIn()).toHaveLength(4));
        expect(rowsIn()[1]).not.toHaveAttribute('tabindex');
        expect(rowsIn()[1]).not.toHaveAttribute('data-withheld-opens');
    });

    it('the Pager walks the server cursor; the last page offers no Next', async () => {
        const cursor = `o|2026-10-01T00:00:00Z|${uuid(25)}`;
        const load = vi.fn(async (_f: CaseworkFilter, _l: number, after: string | null): Promise<CaseworkPage> => (after === null
            ? { rows: Array.from({ length: 25 }, (_, i) => landCaseworkPage({ peopleCasework: [readable(i + 1)] }).rows[0]), meta: null, next: cursor }
            : { rows: [landCaseworkPage({ peopleCasework: [readable(26)] }).rows[0]], meta: null, next: null }));
        render(<CaseworkRegister load={load} now={NOW} canOpen={() => true} onOpen={vi.fn()} />);
        await waitFor(() => expect(rowsIn()).toHaveLength(25));
        fireEvent.click(screen.getByRole('button', { name: /^Next/ }));
        await waitFor(() => expect(load).toHaveBeenLastCalledWith({ state: 'open', kind: null }, 25, cursor));
        await waitFor(() => expect(rowsIn()).toHaveLength(1));
        expect(screen.queryByRole('button', { name: /^Next/ })).toBeNull();
        expect(screen.getByRole('button', { name: /^Previous/ })).toBeInTheDocument();
    });
});

// =============================================================================
// Who hidden, why shown: a withheld row is laid out as its neighbours are (the same cells, height and type). For the ONE
// viewer the override would lift (`recusal`, the server's offer) it holds the kind, "Hidden while you're recused" where the
// MemberChip would be, why under it, the stage, the tier, Override where the owner would be, and the age; never who. Every
// other withheld row holds what it held before: a case exists, the tier, the age.
// =============================================================================

describe('Casework register: who hidden, why shown', () => {
    const COVERED = { kind: 'conduct', ladderStage: 'statement_taken', referred: false, why: ['chain'] };
    const coveredRaw = (n: number, recusal: unknown = COVERED) => ({ ...withheldRaw(n), sensitivity: 'restricted', recusal, unitName: 'Hidden Wing' });
    const page = (...entries: unknown[]) => landCaseworkPage({ peopleCasework: [readable(1, { ownerId: 4 }), ...entries], peopleCaseworkNext: null });
    const cellsOf = (row: Element) => Array.from(row.querySelectorAll(':scope > [role="cell"]'));

    it('the lander keeps `recusal` only as its allowlisted facts, and only when it is one', () => {
        // A retired direction key lands as nothing, as any unknown key does.
        const rows = page(coveredRaw(2), coveredRaw(3, { kind: 'conduct', why: ['made_up', 'they_lead_your_unit'] }), coveredRaw(5, { kind: 'x', why: ['named'] }), withheldRaw(6)).rows;
        expect(rows[1]).toEqual({ handle: HANDLE(2), withheld: true, sensitivity: 'restricted', createdAt: expect.any(String), recusal: { kind: 'conduct', ladderStage: 'statement_taken', referred: false, why: ['chain'] } });
        for (const r of rows.slice(2)) expect(Object.keys(r).sort()).toEqual(['createdAt', 'handle', 'sensitivity', 'withheld']);
    });

    it('the covered viewer: kind, placeholder, why, stage, tier, Override and age, in the same cells as the row above; never who', async () => {
        const act = vi.fn(async () => ({ success: true, data: { caseId: uuid(2) } }));
        const onOverridden = vi.fn();
        const onOpenWithheld = vi.fn();
        render(<CaseworkRegister load={async () => page(coveredRaw(2))} now={NOW} canOpen={() => true} onOpen={vi.fn()} onOpenWithheld={onOpenWithheld} act={act} onOverridden={onOverridden} />);
        await waitFor(() => expect(rowsIn()).toHaveLength(2));
        const [readableRow, row] = rowsIn();
        // The same layout: one cell per column, the same row classes (height and type), on the same grid.
        expect(cellsOf(row)).toHaveLength(cellsOf(readableRow).length);
        expect(row.getAttribute('style')).toBe(readableRow.getAttribute('style'));
        for (const c of ['h-14', 'grid', 'px-[18px]']) expect(row.className.split(' ')).toContain(c);
        const [kind, person, stage, access, owner, age] = cellsOf(row);
        expect(kind.textContent).toBe('Conduct');
        expect(within(person as HTMLElement).getByText("Hidden while you're recused")).toBeInTheDocument();
        const why = person.querySelector('[data-withheld-why]') as HTMLElement;
        expect(why.textContent).toContain("You're recused: you're in their chain of command");
        expect(why).toHaveAttribute('data-capture', 'classified');
        expect(kind.querySelector('[data-capture="classified"]')).not.toBeNull();
        expect(stage.textContent).toBe('Statement taken');
        expect(access.querySelector('[data-status="Restricted"]')).not.toBeNull();
        expect(age.querySelector('[data-age]')?.textContent).toBe('9d');
        // Never who: no MemberChip, no name, no unit, no id, no handle.
        expect(row.querySelector('[data-member-chip], [data-person]')).toBeNull();
        expect(row.textContent).not.toMatch(/Hidden Name|Hidden Wing|A case exists/);
        expect(document.body.innerHTML).not.toContain(uuid(2));
        expect(document.body.innerHTML).not.toContain(HANDLE(2));
        // Override at every width: in the Owner cell from lg (the column hides below it), and beside the placeholder
        // below lg, so the act is on the row on md and the phone too. One of the two is ever shown.
        const below = within(person as HTMLElement).getByRole('button', { name: 'Override your recusal' });
        expect(below.className.split(' ')).toContain('lg:hidden');
        expect(owner.className.split(' ')).toContain('max-lg:hidden');
        expect(within(row as HTMLElement).getAllByRole('button', { name: 'Override your recusal' })).toHaveLength(2);
        fireEvent.click(below);
        expect(onOpenWithheld).not.toHaveBeenCalled();
        expect(screen.getByTestId('case-override-dialog-submit')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        // Override: its own act (the row does not open under it), by the handle, a reason required, then the case opens.
        fireEvent.click(within(owner as HTMLElement).getByRole('button', { name: 'Override your recusal' }));
        expect(onOpenWithheld).not.toHaveBeenCalled();
        const submit = screen.getByTestId('case-override-dialog-submit');
        expect(submit).toBeDisabled();
        fireEvent.change(screen.getByTestId('case-override-dialog-reason'), { target: { value: 'Nobody else can take it' } });
        fireEvent.click(submit);
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:override_recusal', { caseId: HANDLE(2), reason: 'Nobody else can take it' }));
        await waitFor(() => expect(onOverridden).toHaveBeenCalledWith(uuid(2), HANDLE(2)));
        // The row itself still opens the withheld file (kind, stage and why above Override there).
        fireEvent.click(row);
        expect(onOpenWithheld).toHaveBeenCalledWith(HANDLE(2));
    });

    it('a refused override stays in its dialog in the server\'s words; nothing opens', async () => {
        const act = vi.fn(async () => { throw new Error('You are a party to this case, so the override does not apply.'); });
        const onOverridden = vi.fn();
        render(<CaseworkRegister load={async () => page(coveredRaw(2))} now={NOW} canOpen={() => true} onOpen={vi.fn()} act={act} onOverridden={onOverridden} />);
        await waitFor(() => expect(rowsIn()).toHaveLength(2));
        fireEvent.click(screen.getAllByRole('button', { name: 'Override your recusal' })[0]);
        fireEvent.change(screen.getByTestId('case-override-dialog-reason'), { target: { value: 'Reason' } });
        fireEvent.click(screen.getByTestId('case-override-dialog-submit'));
        expect(await screen.findByText('You are a party to this case, so the override does not apply.')).toBeInTheDocument();
        expect(onOverridden).not.toHaveBeenCalled();
    });

    it('every other withheld row: the same layout, and only a case exists, its tier and its age (no kind, stage, why or Override)', async () => {
        const act = vi.fn();
        render(<CaseworkRegister load={async () => page(withheldRaw(2))} now={NOW} canOpen={() => true} onOpen={vi.fn()} onOpenWithheld={vi.fn()} act={act} onOverridden={vi.fn()} />);
        await waitFor(() => expect(rowsIn()).toHaveLength(2));
        const [readableRow, row] = rowsIn();
        expect(cellsOf(row)).toHaveLength(cellsOf(readableRow).length);
        expect(row.getAttribute('style')).toBe(readableRow.getAttribute('style'));
        expect(row.className.split(' ')).toContain('h-14');
        const [kind, person, stage, access, owner, age] = cellsOf(row);
        expect(kind.textContent).toBe('');
        expect(within(person as HTMLElement).getByText('A case exists')).toBeInTheDocument();
        expect(person.querySelector('[data-withheld-why]')).toBeNull();
        expect(stage.textContent).toBe('');
        expect(access.querySelector('[data-status="Sealed"]')).not.toBeNull();
        expect(owner.textContent).toBe('');
        expect(age.querySelector('[data-age]')?.textContent).toBe('9d');
        expect(row.textContent).not.toMatch(/recused|Hidden Name|Conduct/);
        expect(within(row as HTMLElement).queryByRole('button')).toBeNull();
    });

    it('a covered row with no act to send offers no Override on the row (the withheld file still does)', async () => {
        render(<CaseworkRegister load={async () => page(coveredRaw(2))} now={NOW} canOpen={() => true} onOpen={vi.fn()} onOpenWithheld={vi.fn()} />);
        await waitFor(() => expect(rowsIn()).toHaveLength(2));
        expect(within(rowsIn()[1] as HTMLElement).queryByRole('button')).toBeNull();
        expect(rowsIn()[1].textContent).toContain("Hidden while you're recused");
    });
});

describe('Open a case', () => {
    const MEMBERS = [{ id: 11, name: 'Alpha' }, { id: 12, name: 'Bravo' }];
    // The pickers are searchable radio lists: a member is picked by their row.
    const pick = (testId: string, name: string) => fireEvent.click(within(screen.getByTestId(testId)).getByRole('radio', { name: new RegExp(name) }));

    it('the withhold toggle is offered only once a complainant is named; it opens on hr:open_case', async () => {
        h.rpc.mockResolvedValue({ success: true, data: { caseId: uuid(9) } });
        const onOpened = vi.fn();
        render(<OpenCaseSheet open onClose={vi.fn()} members={MEMBERS} onOpened={onOpened} />);
        expect(screen.getByText('Conduct')).toBeInTheDocument();
        expect(screen.queryByRole('switch', { name: /Withhold/ })).toBeNull();
        pick('people-open-case-subject', 'Alpha');
        pick('people-open-case-complainant', 'Bravo');
        fireEvent.click(screen.getByRole('switch', { name: /Withhold/ }));
        fireEvent.click(screen.getByRole('radio', { name: 'Sealed' }));
        fireEvent.change(screen.getByTestId('people-open-case-statement'), { target: { value: '  It happened on the 3rd.  ' } });
        fireEvent.click(screen.getByTestId('people-open-case-submit'));
        await waitFor(() => expect(onOpened).toHaveBeenCalledWith(uuid(9)));
        expect(h.rpc).toHaveBeenCalledWith('hr:open_case', {
            kind: 'conduct', subjectUserId: 11, complainantUserId: 12, complainantWithheld: true, tier: 'sealed', statement: 'It happened on the 3rd.',
        });
    });

    it('the subject is never offered as their own complainant; the org default sends no tier; a refusal shows the writer\'s words', async () => {
        h.rpc.mockRejectedValue(new Error("A case opens at its kind's default tier or higher."));
        render(<OpenCaseSheet open onClose={vi.fn()} members={MEMBERS} onOpened={vi.fn()} />);
        pick('people-open-case-subject', 'Alpha');
        const complainants = within(screen.getByTestId('people-open-case-complainant')).getAllByRole('radio').map((r) => r.closest('label')?.textContent ?? '');
        expect(complainants).toEqual(['Nobody', expect.stringContaining('Bravo')]);
        fireEvent.change(screen.getByTestId('people-open-case-statement'), { target: { value: 'Statement' } });
        fireEvent.click(screen.getByTestId('people-open-case-submit'));
        await waitFor(() => expect(screen.getByTestId('people-open-case-refusal').textContent).toBe("A case opens at its kind's default tier or higher."));
        expect(h.rpc).toHaveBeenCalledWith('hr:open_case', { kind: 'conduct', subjectUserId: 11, statement: 'Statement' });
    });
});
