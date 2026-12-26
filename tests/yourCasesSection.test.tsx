import React from 'react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, within, act } from '@testing-library/react';
import { recordFor, recordFetch } from './fixtures/memberRecordPayload';
import type { PersonnelRecord } from '../types';

// =============================================================================
// Your cases: on the member's OWN record, on Overview, drawn only when they have a case. Driven through the real
// MemberRecord and the real read over fetch: the read fires only while that tab is on screen and never on anyone else's
// record, an admin's included; a row opens the case at its own address; a failed read says so with Try again, and nothing
// is drawn for a member with none.
// =============================================================================

const ID = 11;
const CASE = '6a7b8c9d-0e1f-4a2b-9c3d-4e5f60718293';
const CASE_2 = '1d2e3f40-5a6b-4c7d-8e9f-a0b1c2d3e4f5';
const h = vi.hoisted(() => ({ admin: false }));

vi.mock('../contexts/DataCoreContext', () => ({ useMemberUpdates: () => undefined }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5, name: 'Pilot Five', role: 'Member', roleId: 2, permissions: [] }, hasPermission: () => h.admin }),
    useFormatDate: () => ({ prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: [], dutyMode: 'off', shiftFor: () => null }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ setIsManageSpecializationsModalOpen: vi.fn() }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ MemberAvatar: () => <span data-avatar="" />, default: ({ person }: { person?: { name: string } | null }) => <span>{person?.name}</span> }));

const MemberRecord = (await import('../components/views/personnel/record/MemberRecord')).default;
const { caseLink } = await import('../lib/governmentLinks');
const { GOVERNMENT_UPDATE_EVENT } = await import('../lib/governmentRealtime');
const { MY_CASES_PAGE } = await import('../lib/justiceReads');
const { CASE_PART_WORDS } = await import('../components/views/government/justice/justiceModel');

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const row = (over: Record<string, unknown> = {}) => ({
    id: CASE, ref: '2026-06', kind: 'order_or_election', subject: { kind: 'order', id: 'aaaaaaaa-0000-4000-8000-000000000001', number: 'SO-4', title: 'Curfew' },
    stage: 'hearing', yourTurn: true, part: 'respondent', openedAt: '2026-11-03T12:00:00.000000+00:00', ...over,
});
const page = (rows: unknown[], next: string | null = null) => ({
    govMyCases: rows, govMyCasesNext: next, govMyCasesMeta: { cap: MY_CASES_PAGE, returned: rows.length, saturated: rows.length >= MY_CASES_PAGE, oldestIncludedAt: null },
});

type Answer = unknown | 'fail';
function serve(rec: PersonnelRecord, answers: (url: string, nth: number) => Answer, calls: string[]) {
    const records = recordFetch({ [ID]: rec }, []);
    return async (input: RequestInfo | URL): Promise<Response> => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes('subset=gov_my_cases')) {
            calls.push(url);
            const a = answers(url, calls.length);
            return a === 'fail' ? json({ message: 'Database Error' }, 500) : json(a);
        }
        return records(input);
    };
}

const SELF = () => recordFor(ID, 'Ann Able', { isSelf: true });
const section = () => document.querySelector('[data-record-section="record-your-cases"]') as HTMLElement | null;

async function show(rec: PersonnelRecord, answers: (url: string, nth: number) => Answer, props: Partial<React.ComponentProps<typeof MemberRecord>> = {}) {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(serve(rec, answers, calls)));
    const courtCase = vi.fn();
    render(<MemberRecord userId={ID} historyOpeners={{ courtCase }} {...props} />);
    await screen.findByRole('heading', { level: 2, name: rec.subject.name });
    return { calls, courtCase };
}
/** Everything already asked has landed. */
const settled = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

beforeEach(() => { h.admin = false; });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('your own record', () => {
    it('draws the case: the number, what it is about, the stage, your turn, the date, and no person', async () => {
        const { calls } = await show(SELF(), () => page([row()]));
        const rows = await screen.findAllByTestId('your-case');
        expect(rows).toHaveLength(1);
        expect(rows[0]).toHaveTextContent('Case 2026-06');
        expect(rows[0]).toHaveTextContent('Order or election challenge · SO-4 · Curfew');
        expect(rows[0]).toHaveTextContent('Hearing');
        expect(rows[0]).toHaveTextContent('Your turn');
        expect(rows[0]).toHaveTextContent('Opened 3 Nov 2026');
        expect(section()?.querySelector('h3')).toHaveTextContent('Your cases');
        expect(calls).toHaveLength(1);
    });

    it("each row names the viewer's own part in one quiet chip, so a case against them reads differently from one they judged", async () => {
        const parts = Object.entries(CASE_PART_WORDS);
        expect(parts.map(([, words]) => words)).toEqual(['Accused', 'Respondent', 'Other party', 'Advocate', 'Called to speak', 'Bench', 'Putting the case', 'Referred by you']);
        const ids = parts.map((_, i) => `6a7b8c9d-0e1f-4a2b-9c3d-4e5f6071${String(1000 + i)}`);
        await show(SELF(), () => page(parts.map(([part], i) => row({ id: ids[i], part, yourTurn: false }))));
        const rows = await screen.findAllByTestId('your-case');
        expect(rows.map((r) => within(r).getByTestId('your-case-part').textContent)).toEqual(parts.map(([, words]) => words));
        expect(within(rows[0]).getAllByTestId('your-case-part')).toHaveLength(1);
    });

    it('opens the case at its own address, through the mount\'s opener', async () => {
        const { courtCase } = await show(SELF(), () => page([row()]));
        const link = await screen.findByTestId('your-case');
        expect(link).toHaveAttribute('href', caseLink(CASE));
        fireEvent.click(link);
        expect(courtCase).toHaveBeenCalledWith(CASE);
    });

    it('a case not waiting on you says nothing about a turn; a judged one says its stage', async () => {
        await show(SELF(), () => page([row({ yourTurn: false, stage: 'concluded', subject: null, kind: 'member_dispute' })]));
        const link = await screen.findByTestId('your-case');
        expect(link).not.toHaveTextContent('Your turn');
        expect(link).toHaveTextContent('Concluded');
        expect(link).toHaveTextContent('Member dispute');
    });

    it('with no case, nothing is drawn: no card, no empty line', async () => {
        const { calls } = await show(SELF(), () => page([]));
        await waitFor(() => expect(calls).toHaveLength(1));
        await settled();
        expect(section()).toBeNull();
        expect(screen.queryByText(/your cases/i)).toBeNull();
    });

    it('while the read is out nothing is drawn either', async () => {
        const calls: string[] = [];
        const records = recordFetch({ [ID]: SELF() }, []);
        vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
            const url = String(input);
            if (url.includes('subset=gov_my_cases')) { calls.push(url); return new Promise<Response>(() => undefined); }
            return records(input);
        }));
        render(<MemberRecord userId={ID} historyOpeners={{ courtCase: vi.fn() }} />);
        await screen.findByRole('heading', { level: 2, name: 'Ann Able' });
        await waitFor(() => expect(calls).toHaveLength(1));
        expect(section()).toBeNull();
    });
});

describe('a read that fails says so', () => {
    it('with Try again, never a confident empty; Try again reads again and lands', async () => {
        const { calls } = await show(SELF(), (_u, n) => (n === 1 ? 'fail' : page([row()])));
        const card = await waitFor(() => { const s = section(); expect(s).not.toBeNull(); return s as HTMLElement; });
        expect(card).toHaveTextContent("Couldn't read this section.");
        expect(screen.queryByTestId('your-case')).toBeNull();
        fireEvent.click(within(card).getByRole('button', { name: 'Try again' }));
        expect(await screen.findByTestId('your-case')).toBeInTheDocument();
        expect(calls).toHaveLength(2);
    });

    it('an answer without the shape the row reads is a read that failed, not a list', async () => {
        await show(SELF(), () => ({ govMyCases: [{ id: 'not-a-uuid', ref: 7 }], govMyCasesNext: null }));
        const card = await waitFor(() => { const s = section(); expect(s).not.toBeNull(); return s as HTMLElement; });
        expect(card).toHaveTextContent("Couldn't read this section.");
    });

    it.each([
        ['no date', { openedAt: undefined }],
        ['a subject the screen cannot draw', { subject: { kind: 'order', title: 7 } }],
        ['a stage nobody knows', { stage: 'sealed' }],
        ['no word on the turn', { yourTurn: undefined }],
        ['a kind nobody knows', { kind: 'brawl' }],
    ])('a row with %s is a read that failed', async (_what, over) => {
        await show(SELF(), () => page([row(over)]));
        const card = await waitFor(() => { const s = section(); expect(s).not.toBeNull(); return s as HTMLElement; });
        expect(card).toHaveTextContent("Couldn't read this section.");
    });

    it('a later page that fails says so and keeps the rows on screen', async () => {
        await show(SELF(), (url) => (url.includes('after=') ? 'fail' : page([row()], 'cursor-1')));
        await screen.findByTestId('your-case');
        fireEvent.click(screen.getByRole('button', { name: /older/i }));
        expect(await screen.findByTestId('your-cases-older-failed')).toHaveTextContent("Couldn't read the next page.");
        expect(screen.getByTestId('your-case')).toBeInTheDocument();
    });
});

describe('paged', () => {
    it('Older reads past the cap by the cursor; Newer steps back with no read', async () => {
        const { calls } = await show(SELF(), (url) => (url.includes('after=') ? page([row({ id: CASE_2, ref: '2026-02' })]) : page([row()], 'cur+sor/1')));
        await screen.findByTestId('your-case');
        fireEvent.click(screen.getByRole('button', { name: /older/i }));
        await screen.findByText('Case 2026-02');
        expect(calls[1]).toContain(`after=${encodeURIComponent('cur+sor/1')}`);
        expect(screen.queryByText('Case 2026-06')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: /newer/i }));
        await screen.findByText('Case 2026-06');
        expect(calls).toHaveLength(2);
    });

    it('one page of cases draws no pager', async () => {
        await show(SELF(), () => page([row()]));
        await screen.findByTestId('your-case');
        expect(screen.queryByRole('navigation', { name: 'Your cases pages' })).toBeNull();
    });
});

describe('it reads only while it is on screen', () => {
    it('another tab reads nothing; Overview reads once it opens', async () => {
        const { calls } = await show(SELF(), () => page([row()]), { tab: 'service', onTab: vi.fn() });
        await settled();
        expect(calls).toEqual([]);
        expect(section()).toBeNull();
        cleanup();
        const again = await show(SELF(), () => page([row()]), { tab: 'record', onTab: vi.fn() });
        await screen.findByTestId('your-case');
        expect(again.calls).toHaveLength(1);
    });

    it('a change to a case re-reads; a change to anything else does not', async () => {
        const { calls } = await show(SELF(), () => page([row()]));
        await screen.findByTestId('your-case');
        await act(async () => { window.dispatchEvent(new CustomEvent(GOVERNMENT_UPDATE_EVENT, { detail: { kind: 'bill', id: 3 } })); });
        await settled();
        expect(calls).toHaveLength(1);
        await act(async () => { window.dispatchEvent(new CustomEvent(GOVERNMENT_UPDATE_EVENT, { detail: { kind: 'case', id: CASE } })); });
        await waitFor(() => expect(calls).toHaveLength(2));
    });
});

describe('nobody else\'s record', () => {
    it('another member\'s record draws nothing and reads nothing', async () => {
        const { calls } = await show(recordFor(ID, 'Ann Able', { isSelf: false }), () => page([row()]));
        await settled();
        expect(calls).toEqual([]);
        expect(section()).toBeNull();
    });

    it('nor for an admin holding everything', async () => {
        h.admin = true;
        const { calls } = await show(recordFor(ID, 'Ann Able', { isSelf: false }), () => page([row()]));
        await settled();
        expect(calls).toEqual([]);
        expect(section()).toBeNull();
    });

    it('a viewer who may not open a case (a Client, Government off: no opener) reads nothing, even on their own', async () => {
        const { calls } = await show(SELF(), () => page([row()]), { historyOpeners: {} });
        await settled();
        expect(calls).toEqual([]);
        expect(section()).toBeNull();
    });
});
