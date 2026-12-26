import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, within, act } from '@testing-library/react';
import { recordFor, recordFetch, type PageAnswer, type PageServer } from './fixtures/memberRecordPayload';
import type { PersonnelRecord, RecordCursor, RecordEvent, RecordOperationRow, RecordRequestRow } from '../types';

// =============================================================================
// The history is the Service tab and pages with the kit Pager (Newer / Older over the history's cursor,
// useCursorPages), 25 to a page by default, filtered by the kit FilterBar.
// =============================================================================
// The real MemberRecord on its Service tab over a stubbed fetch: `personnel_record` gives the first window of the
// member's operations (and requests) with a cursor beside each; Older shows the next page of what is loaded and, past
// it, asks `personnel_history_page` for the next server page. What this pins:
//   - page 1 is what the record brought (no read on mount); Older past what is loaded asks for the page after the
//     last row, the cursor exactly as the server sent it (the `+` encoded); Newer steps back with no read;
//   - the HORIZON: while operations have more on the server, nothing older than the oldest loaded operation shows;
//   - a page that did not load, a malformed page and a page that cannot advance are FAILURES, never the end of the
//     list: the reader stays on the page they were on, and Try again asks for the same cursor;
//   - one page in flight per list; a realtime re-read folds back to page 1 and drops the old record's page;
//   - three-state completeness: an absent cursor key is never complete (the capped line), a `null` one is;
//   - the chips count what the server counted for a list the viewer reads, loaded rows otherwise.

const ID = 11;

const h = vi.hoisted(() => ({ watchers: new Map<number, () => void>() }));
vi.mock('../contexts/DataCoreContext', () => ({
    useMemberUpdates: (id: number | null, onUpdate: () => void) => { if (id !== null) h.watchers.set(id, onUpdate); },
}));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5, name: 'Pilot Five', role: 'Member', roleId: 2, permissions: [] }, hasPermission: () => false }),
    useFormatDate: () => ({ prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: [], dutyMode: 'off', shiftFor: () => null }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ setIsManageSpecializationsModalOpen: vi.fn() }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ MemberAvatar: () => <span data-avatar="" />, default: ({ person }: { person?: { name: string } | null }) => <span data-chip="">{person?.name ?? ''}</span> }));

const MemberRecord = (await import('../components/views/personnel/record/MemberRecord')).default;

// ── The member's operations: 147 of them, one an hour back from 1 Sep 2026, newest first. ──────────
const TOTAL = 147;
const opId = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
/** As PostgREST emits it: `+00:00`, no trailing zero fraction. */
const ranAt = (i: number) => new Date(Date.UTC(2026, 8, 1) - i * 3_600_000).toISOString().replace('.000Z', '+00:00');
const op = (i: number): RecordOperationRow => ({ id: opId(i), name: `Op ${i}`, status: 'Concluded' as never, at: ranAt(i), role: null });
const cursorAt = (i: number): RecordCursor => ({ before: ranAt(i), beforeId: opId(i) });
const PAGE_ROWS = 25;

/** The server's page: every op strictly older than the cursor, 25 at a time. */
function opsPage(q: URLSearchParams, total = TOTAL): PageAnswer {
    const from = Array.from({ length: total }, (_, i) => i).findIndex((i) => ranAt(i) === q.get('before') && opId(i) === q.get('before_id')) + 1;
    const rows = Array.from({ length: Math.min(PAGE_ROWS, total - from) }, (_, k) => op(from + k));
    const last = from + rows.length - 1;
    return { body: { state: 'ok', data: { rows, next: last < total - 1 ? cursorAt(last) : null } } };
}

/** A self record whose first window is the newest 25 operations; requests read and complete. */
function firstWindow(over: Partial<PersonnelRecord> & { isSelf?: boolean } = {}): PersonnelRecord {
    return recordFor(ID, 'Ann Able', {
        isSelf: true,
        counts: { requests: { state: 'ok', data: 0 }, operations: { state: 'ok', data: TOTAL }, certifications: 1, commendations: 1 },
        operations: { state: 'ok', data: Array.from({ length: PAGE_ROWS }, (_, i) => op(i)) },
        operationsNext: cursorAt(PAGE_ROWS - 1),
        requests: { state: 'ok', data: [] },
        requestsNext: null,
        ...over,
    });
}

let calls: string[] = [];
let signals: (AbortSignal | undefined)[] = [];
const serve = (rec: PersonnelRecord, pages?: PageServer) => {
    const base = recordFetch({ [ID]: rec }, calls, pages);
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes('personnel_history_page')) signals.push(init?.signal ?? undefined);
        return base(input);
    }));
};
const show = async (rec: PersonnelRecord, pages?: PageServer) => {
    serve(rec, pages);
    render(<MemberRecord userId={ID} tab="service" />);
    await screen.findByRole('heading', { level: 2, name: 'Ann Able' });
    await screen.findByRole('navigation', { name: 'History pages' });
};
const hist = () => document.querySelector('[data-record-section="record-history"]') as HTMLElement;
// The Pager is the kit bar under the history card, never a strip inside it.
const pager = () => within(hist().parentElement as HTMLElement).getByRole('navigation', { name: 'History pages' });
const opRows = () => hist().querySelectorAll('[data-history-kind="operations"]').length;
/** Each row's words after its date. */
const rowNames = () => Array.from(hist().querySelectorAll('li[data-history-kind]')).map((li) => (li.textContent ?? '').replace(/^\d{4}-\d{2}-\d{2}/, ''));
const pageCalls = () => calls.filter((u) => u.includes('personnel_history_page'));
const pageQuery = (n: number) => new URL(pageCalls()[n], 'http://record.test').searchParams;
/** The live move (a move with nowhere to go is hidden from assistive tech and the tab order). */
const olderButton = () => within(pager()).queryByRole('button', { name: /Older/ });
const newerButton = () => within(pager()).queryByRole('button', { name: /Newer/ });
const where = () => pager().querySelector('p')?.textContent ?? '';
const statusText = () => within(hist()).queryAllByRole('status').map((s) => s.textContent ?? '').join(' | ');
const sinceLine = () => within(hist()).queryByText(/^Since /);
const older = async () => { await act(async () => { fireEvent.click(olderButton() as HTMLElement); }); };
const newer = async () => { await act(async () => { fireEvent.click(newerButton() as HTMLElement); }); };
const onPage = (n: number) => waitFor(() => expect(where()).toMatch(new RegExp(`^Page ${n}\\b`)));
/** Older to the last page; how many pages there were. */
const walkToEnd = async (): Promise<number> => {
    let page = 1;
    while (olderButton()) {
        await older();
        page += 1;
        await onPage(page);
    }
    return page;
};

/** A page held in flight until the test lets it go. */
function held() {
    let release: (a: PageAnswer | undefined) => void = () => undefined;
    const promise = new Promise<PageAnswer | undefined>((r) => { release = r; });
    return { promise, release };
}

beforeEach(() => { calls = []; signals = []; h.watchers.clear(); try { localStorage.clear(); } catch { /* none */ } });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Older pages back to the end; Newer steps back', () => {
    it('page 1 reads nothing; Older asks for the page after the last row, exactly as sent; every op once, then the end', async () => {
        await show(firstWindow(), (q) => opsPage(q));
        expect(opRows()).toBe(25);
        expect(where()).toMatch(/^Page 1/);
        expect(sinceLine()).toBeNull();
        expect(pageCalls()).toHaveLength(0);
        // Paging is the pager's: no capped "Showing 25 of 147" while the list has a cursor.
        expect(statusText()).not.toMatch(/Showing/);

        const seen = new Set<string>(rowNames().filter((t) => t.startsWith('Op ')).map((t) => t.split(' ').slice(0, 2).join(' ')));
        await older();
        await onPage(2);
        const q = pageQuery(0);
        expect(q.get('target')).toBe('state');
        expect(q.get('id')).toBe(String(ID));
        expect(q.get('section')).toBe('operations');
        expect(q.get('before')).toBe(ranAt(24));
        expect(q.get('before_id')).toBe(opId(24));
        // The offset's `+` rides encoded: unencoded it would arrive as a space and be refused.
        expect(pageCalls()[0]).toContain('%2B00%3A00');
        expect(opRows()).toBe(25);
        expect(rowNames()[0]).toMatch(/^Op 25\b/);

        let page = 2;
        for (const t of rowNames()) seen.add(t.split(' ').slice(0, 2).join(' '));
        while (olderButton()) {
            await older();
            page += 1;
            await onPage(page);
            for (const t of rowNames()) if (t.startsWith('Op ')) seen.add(t.split(' ').slice(0, 2).join(' '));
        }
        // 147 ops and the two 2025 awards: six pages of 25, the last 24 rows; the end hides Older (never greyed).
        expect(page).toBe(6);
        expect(rowNames()).toHaveLength(24);
        expect(pager().querySelector('button[data-move="fwd"]')).toHaveAttribute('aria-hidden', 'true');
        expect([...seen].filter((n) => n.startsWith('Op '))).toHaveLength(TOTAL);
        expect(pageQuery(pageCalls().length - 1).get('before_id')).toBe(opId(124));
        // Complete: no capped line, and the history says how far back it goes.
        expect(statusText()).not.toMatch(/Showing/);
        expect(sinceLine()).not.toBeNull();
    });

    it('Newer returns to the page already seen, exactly as it was, with no read', async () => {
        await show(firstWindow(), (q) => opsPage(q));
        const first = rowNames();
        await older();
        await onPage(2);
        expect(pageCalls()).toHaveLength(1);
        await newer();
        await onPage(1);
        expect(rowNames()).toEqual(first);
        expect(pageCalls()).toHaveLength(1);
        // Older again shows the held page 2, no second read.
        await older();
        await onPage(2);
        expect(pageCalls()).toHaveLength(1);
    });

    it('a page that repeats a row already loaded adds it once', async () => {
        await show(firstWindow(), (q) => {
            const page = opsPage(q) as { body: { state: 'ok'; data: { rows: RecordOperationRow[]; next: RecordCursor | null } } };
            return { body: { state: 'ok', data: { ...page.body.data, rows: [op(24), ...page.body.data.rows] } } };
        });
        await older();
        await onPage(2);
        expect(pageCalls()).toHaveLength(1);
        expect(rowNames().some((t) => /^Op 24\b/.test(t))).toBe(false);
        expect(opRows()).toBe(25);
    });

    it('a double click while a page is out asks once, and the pager says it is loading', async () => {
        const gate = held();
        await show(firstWindow(), () => gate.promise);
        const button = olderButton() as HTMLElement;
        await act(async () => { fireEvent.click(button); fireEvent.click(button); });
        await act(async () => { fireEvent.click(button); });
        expect(pageCalls()).toHaveLength(1);
        expect(pager()).toHaveAttribute('aria-busy', 'true');
        expect(where()).toMatch(/Loading/);
        await act(async () => { gate.release(opsPage(pageQuery(0))); });
        await onPage(2);
        expect(pager()).not.toHaveAttribute('aria-busy');
    });

    it('focus lands on the history heading once a page is on screen', async () => {
        await show(firstWindow(), (q) => opsPage(q));
        (olderButton() as HTMLElement).focus();
        await older();
        await onPage(2);
        await waitFor(() => expect(document.activeElement).toBe(document.getElementById('record-history-title')));
    });

    it('the page size is the reader\'s, from a small menu, remembered on the device', async () => {
        await show(firstWindow({ events: { state: 'ok', data: Array.from({ length: 40 }, (_, i) => ({ id: `c${i}`, kind: 'rank', fromLabel: 'A', toLabel: 'B', by: null, at: new Date(Date.UTC(2026, 8, 10) - i * 60_000).toISOString() })) as RecordEvent[] } }), (q) => opsPage(q));
        expect(rowNames()).toHaveLength(25);
        await act(async () => { fireEvent.click(within(pager()).getByRole('button', { name: /25 per page/ })); });
        await act(async () => { fireEvent.click(screen.getByRole('menuitemradio', { name: /50 per page/ })); });
        await waitFor(() => expect(rowNames()).toHaveLength(50));
        expect(localStorage.getItem('myrsi.pageSize.v1:record-history')).toBe('50');
        expect(pageCalls()).toHaveLength(0);
    });
});

describe('the horizon: nothing older than the oldest loaded operation while more are on the server', () => {
    // A change dated between op 30 and op 31: older than the first window, newer than the second.
    const change: RecordEvent = {
        id: 'e1', kind: 'rank', fromLabel: 'Ensign', toLabel: 'Lieutenant', by: null,
        at: new Date(Date.UTC(2026, 8, 1) - 30.5 * 3_600_000).toISOString(),
    };
    const withChange = () => firstWindow({ events: { state: 'ok', data: [change] }, eventsMeta: { cap: 200, returned: 1, saturated: false, oldestIncludedAt: change.at } });
    const changeRow = () => within(hist()).queryByText('Rank changed to Lieutenant');

    it('an older change waits for the page that passes it, then shows in its place', async () => {
        await show(withChange(), (q) => opsPage(q));
        expect(changeRow()).toBeNull();
        // The awards (2025) wait too.
        expect(hist().querySelectorAll('[data-history-kind="awards"]')).toHaveLength(0);
        await older();
        await onPage(2);
        expect(changeRow()).not.toBeNull();
        // In date order: after op 30, before op 31.
        const items = Array.from(hist().querySelectorAll('li[data-history-kind]'));
        const at = items.findIndex((li) => li.getAttribute('data-history-kind') === 'changes');
        expect(items[at - 1]).toHaveTextContent('Op 30');
        expect(items[at + 1]).toHaveTextContent('Op 31');
    });

    it('the Changes filter has no paged list: every change shows at once, on one page, and nothing is read', async () => {
        await show(withChange(), (q) => opsPage(q));
        fireEvent.click(within(hist()).getByRole('button', { name: /^Changes\s+1$/ }));
        expect(changeRow()).not.toBeNull();
        await waitFor(() => expect(where()).toMatch(/One page/));
        expect(olderButton()).toBeNull();
        expect(pageCalls()).toHaveLength(0);
    });
});

describe('a page that did not come back right is a failure, never the end', () => {
    const bad: ReadonlyArray<readonly [string, (q: URLSearchParams) => PageAnswer]> = [
        ['a server error', () => ({ status: 500, body: { message: 'Internal error' } })],
        ['an unavailable answer', () => ({ body: { state: 'unavailable' } })],
        ['a row that is not an operation', () => ({ body: { state: 'ok', data: { rows: [{ id: 'nope', name: 'x' }], next: null } } })],
        ['a page with no next key', () => ({ body: { state: 'ok', data: { rows: [op(25)] } } })],
        ['a next that repeats the cursor asked', (q) => ({ body: { state: 'ok', data: { rows: [op(25)], next: { before: q.get('before'), beforeId: q.get('before_id') } } } })],
        ['an empty page that still claims more', () => ({ body: { state: 'ok', data: { rows: [], next: cursorAt(60) } } })],
    ];
    it.each(bad)('%s: "Couldn\'t read older entries." on the page the reader was on, and Try again asks for the same cursor', async (_what, answer) => {
        let fail = true;
        await show(firstWindow(), (q) => (fail ? answer(q) : opsPage(q)));
        await older();
        await waitFor(() => expect(statusText()).toMatch(/Couldn't read older entries\./));
        // Not the end: still page 1, the same rows, Older still there, no "Since".
        expect(where()).toMatch(/^Page 1/);
        expect(opRows()).toBe(25);
        expect(rowNames()[0]).toMatch(/^Op 0\b/);
        expect(olderButton()).not.toBeNull();
        expect(sinceLine()).toBeNull();

        fail = false;
        await act(async () => { fireEvent.click(within(hist()).getByRole('button', { name: 'Try again' })); });
        await onPage(2);
        expect(pageCalls()).toHaveLength(2);
        expect(pageQuery(1).get('before')).toBe(pageQuery(0).get('before'));
        expect(pageQuery(1).get('before_id')).toBe(pageQuery(0).get('before_id'));
        expect(statusText()).not.toMatch(/Couldn't read older entries/);
        // The whole record was not read again for it.
        expect(calls.filter((u) => u.includes('subset=personnel_record'))).toHaveLength(1);
    });
});

describe('review: a list that failed asks again from wherever the reader is', () => {
    it('Older fails, the reader changes the filter, Try again asks the server again (never a reload of page 1 that reads nothing)', async () => {
        let fail = true;
        await show(firstWindow(), (q) => (fail ? { status: 500, body: { message: 'Internal error' } } : opsPage(q)));
        await older();
        await waitFor(() => expect(statusText()).toMatch(/Couldn't read older entries\./));
        expect(pageCalls()).toHaveLength(1);
        // Another filter starts again at page 1; the list that failed still says so.
        fireEvent.click(within(hist()).getByRole('button', { name: /^Operations/ }));
        await waitFor(() => expect(statusText()).toMatch(/Couldn't read older entries\./));
        fail = false;
        await act(async () => { fireEvent.click(within(hist()).getByRole('button', { name: 'Try again' })); });
        await waitFor(() => expect(pageCalls()).toHaveLength(2));
        expect(pageQuery(1).get('before')).toBe(pageQuery(0).get('before'));
        await waitFor(() => expect(statusText()).not.toMatch(/Couldn't read older entries/));
    });
});

describe('a realtime re-read folds back to page 1', () => {
    it('the loaded pages go; a page still out for the old record is dropped and its read aborted', async () => {
        const gate = held();
        let hold = false;
        await show(firstWindow(), (q) => (hold ? gate.promise : opsPage(q)));
        await older();
        await onPage(2);

        // A second page goes out, then a user_update naming the member reads the record again.
        hold = true;
        await older();
        expect(pageCalls()).toHaveLength(2);
        await act(async () => { h.watchers.get(ID)?.(); });
        await onPage(1);
        await waitFor(() => expect(rowNames()[0]).toMatch(/^Op 0\b/));
        expect(signals[1]?.aborted).toBe(true);

        // The old record's page comes back late: it lands nowhere.
        await act(async () => { gate.release(opsPage(pageQuery(1))); });
        await new Promise((r) => setTimeout(r, 20));
        expect(where()).toMatch(/^Page 1/);
        expect(rowNames()[0]).toMatch(/^Op 0\b/);
    });

    it('the new record pages at once, even while the old record\'s page never came back', async () => {
        const never = held();
        let hold = false;
        await show(firstWindow(), (q) => (hold ? never.promise : opsPage(q)));
        hold = true;
        await older();
        expect(pageCalls()).toHaveLength(1);
        await act(async () => { h.watchers.get(ID)?.(); });
        await waitFor(() => expect(pager()).not.toHaveAttribute('aria-busy'));
        hold = false;
        await older();
        await onPage(2);
        expect(pageCalls()).toHaveLength(2);
    });
});

describe('only a list whose rows the viewer reads pages', () => {
    it('a peer (request count, no rows) never asks for a request page, even beside a cursor', async () => {
        await show(recordFor(ID, 'Ann Able', {
            counts: { requests: { state: 'ok', data: 12 }, certifications: 1, commendations: 1 },
            requests: { state: 'ok', data: null },
            requestsNext: { before: '2026-05-01T00:00:00+00:00', beforeId: 'SR-ABC123' },
        }), () => ({ body: { state: 'ok', data: { rows: [], next: null } } }));
        // A kind with no rows to show is not offered (never "Requests 0" beside the band's 12).
        expect(within(hist()).queryByRole('button', { name: /^Requests/ })).toBeNull();
        expect(olderButton()).toBeNull();
        expect(pageCalls()).toHaveLength(0);
        // The count is explained where the rows would be, never drawn as a chip over an empty list.
        expect(within(hist()).getByRole('note')).toHaveTextContent(/12\s+of\s+14\s+entries are withheld/);
    });

    it('a cursor the server could never take back, or one beside an empty window, does not page', async () => {
        await show(firstWindow({ operationsNext: { before: '2026-08-31 23:00:00,id.gt.0', beforeId: opId(24) } }), (q) => opsPage(q));
        expect(statusText()).toMatch(/Showing 25 of 147 operations/);
        // What is loaded pages (the two awards are page 2); the server is never asked.
        expect(await walkToEnd()).toBe(2);
        expect(pageCalls()).toHaveLength(0);
        cleanup();
        await show(firstWindow({ operations: { state: 'ok', data: [] } }), (q) => opsPage(q));
        expect(olderButton()).toBeNull();
        expect(sinceLine()).toBeNull();
        expect(pageCalls()).toHaveLength(0);
    });
});

describe('three-state completeness', () => {
    it('no operationsNext key: the capped line, no Older, never "Since"', async () => {
        const rec = firstWindow();
        delete rec.operationsNext;
        await show(rec, (q) => opsPage(q));
        expect(statusText()).toMatch(/Showing 25 of 147 operations/);
        expect(await walkToEnd()).toBe(2);
        expect(pageCalls()).toHaveLength(0);
        expect(sinceLine()).toBeNull();
    });

    it('a list read whole is exact only when its cursor is null: an absent key never is', async () => {
        const three = { counts: { requests: { state: 'ok' as const, data: 0 }, operations: { state: 'ok' as const, data: 3 }, certifications: 1, commendations: 1 }, operations: { state: 'ok' as const, data: [op(0), op(1), op(2)] } };
        const absent = firstWindow(three);
        delete absent.operationsNext;
        await show(absent);
        expect(sinceLine()).toBeNull();
        cleanup();
        await show(firstWindow({ ...three, operationsNext: null }));
        expect(sinceLine()).not.toBeNull();
        // The filter bar gives the count, once; the pager says where the reader is.
        expect(hist().querySelector('[data-filter-count]')).toHaveTextContent(/5 entries/);
        expect(where()).toMatch(/One page/);
        expect(where()).not.toMatch(/entries/);
        cleanup();
        // Requests the viewer reads must be complete too.
        const reqAbsent = firstWindow({ ...three, operationsNext: null });
        delete reqAbsent.requestsNext;
        await show(reqAbsent);
        expect(sinceLine()).toBeNull();
    });

    it('a count that could not be read beside a cursor: Older still reaches the rest, and no count is claimed', async () => {
        await show(firstWindow({ counts: { requests: { state: 'ok', data: 0 }, operations: { state: 'unavailable' }, certifications: 1, commendations: 1 } }), (q) => opsPage(q));
        expect(olderButton()).not.toBeNull();
        expect(where()).not.toMatch(/147/);
        // The 25 loaded are a part, never the total: no chip, All, filter or tab count claims them.
        expect(within(hist()).getByRole('button', { name: /^Operations$/ })).toBeInTheDocument();
        expect(within(hist()).getByRole('button', { name: /^All$/ })).toBeInTheDocument();
        expect(hist().querySelector('[data-filter-count]')?.textContent ?? '').not.toMatch(/\d/);
        expect(screen.getByRole('tab', { name: /^Service/ }).querySelector('[data-tab-count]')).toBeNull();
        // Paged to its end, the list is whole: its count is what was loaded.
        await walkToEnd();
        await waitFor(() => expect(within(hist()).getByRole('button', { name: /^Operations\s+147$/ })).toBeInTheDocument());
        expect(screen.getByRole('tab', { name: /^Service/ }).querySelector('[data-tab-count]')).toHaveTextContent('149');
    });

    it('a list the server says is complete has no capped line, even where the count moved on since', async () => {
        await show(firstWindow({ operationsNext: null }));
        expect(statusText()).not.toMatch(/Showing/);
        expect(await walkToEnd()).toBe(2);
        expect(pageCalls()).toHaveLength(0);
    });
});

describe('Older shows what is loaded before it asks the server', () => {
    it('60 newer changes over 25 operations: pages 2 and 3 are what is loaded; page 4 asks for the next operations', async () => {
        const changes: RecordEvent[] = Array.from({ length: 60 }, (_, i) => ({
            id: `c${i}`, kind: 'rank', fromLabel: 'Ensign', toLabel: 'Lieutenant', by: null,
            at: new Date(Date.UTC(2026, 8, 10) - i * 60_000).toISOString(),
        }));
        await show(firstWindow({ events: { state: 'ok', data: changes }, eventsMeta: { cap: 200, returned: 60, saturated: false, oldestIncludedAt: changes[59].at } }), (q) => opsPage(q));
        expect(rowNames()).toHaveLength(25);
        expect(opRows()).toBe(0);
        await older();
        await onPage(2);
        await older();
        await onPage(3);
        // Page 3: the last ten changes, then the first fifteen operations; nothing read yet.
        expect(opRows()).toBe(15);
        expect(pageCalls()).toHaveLength(0);
        await older();
        await onPage(4);
        expect(pageCalls()).toHaveLength(1);
        expect(opRows()).toBe(25);
        expect(rowNames()[0]).toMatch(/^Op 15\b/);
    });
});

describe('the chips count what the server counted for a list the viewer reads', () => {
    it('Operations shows the band\'s 147 over 25 loaded; a peer\'s Requests shows what is loaded; All is the sum', async () => {
        await show(firstWindow({
            isSelf: false,
            counts: { requests: { state: 'ok', data: 12 }, operations: { state: 'ok', data: TOTAL }, certifications: 1, commendations: 1 },
            requests: { state: 'ok', data: null },
        }));
        expect(within(hist()).getByRole('button', { name: /^Operations\s+147$/ })).toBeInTheDocument();
        expect(within(hist()).queryByRole('button', { name: /^Requests/ })).toBeNull();
        expect(within(hist()).getByRole('button', { name: /^All\s+149$/ })).toBeInTheDocument();
        // The live count says the same; a filter narrows it.
        expect(hist().querySelector('[data-filter-count]')).toHaveTextContent(/149 entries/);
        fireEvent.click(within(hist()).getByRole('button', { name: /^Operations\s+147$/ }));
        expect(hist().querySelector('[data-filter-count]')).toHaveTextContent(/147 of 149/);
        // The withheld panel counts against the same whole: the 149 in the chips and the 12 withheld.
        fireEvent.click(within(hist()).getByRole('button', { name: /^All\s+149$/ }));
        expect(within(hist()).getByRole('note')).toHaveTextContent(/12\s+of\s+161\s+entries are withheld/);
    });
});

// =============================================================================
// Fold 3 review — two lists paging at once
// =============================================================================
// Under All, the list whose oldest loaded row is NEWEST sets the horizon, so the other list can hold loaded rows back.
// Older asks for the list that set the horizon (requests included), request pages land, and a change dated between the
// two lists' oldest rows waits for the newer list's page.
describe('two lists paging at once', () => {
    const T = Date.UTC(2026, 8, 1);
    const HOUR = 3_600_000;
    const DAY = 24 * HOUR;
    const iso = (ms: number) => new Date(ms).toISOString().replace('.000Z', '+00:00');
    const reqId = (i: number) => `SR-R${String(i).padStart(5, '0')}`;
    const reqRows = () => hist().querySelectorAll('[data-history-kind="requests"]').length;
    const changeRow = () => within(hist()).queryByText('Rank changed to Lieutenant');

    /** A self record with `ops` operations every `opStep` and `reqs` requests every `reqStep` (half an hour off the ops' grid), the newest 25 of each, a cursor beside each, and the server behind them. */
    function twoLists(ops: number, opStep: number, reqs: number, reqStep: number, over: Partial<PersonnelRecord> = {}) {
        const opAt = (i: number): RecordOperationRow => ({ id: opId(i), name: `Op ${i}`, status: 'Concluded' as never, at: iso(T - i * opStep), role: null });
        const reqAt = (i: number): RecordRequestRow => ({ id: reqId(i), serviceType: `Rescue ${i}`, status: 'Success' as never, at: iso(T - HOUR / 2 - i * reqStep) });
        const rec = recordFor(ID, 'Ann Able', {
            isSelf: true,
            counts: { requests: { state: 'ok', data: reqs }, operations: { state: 'ok', data: ops }, certifications: 1, commendations: 1 },
            operations: { state: 'ok', data: Array.from({ length: PAGE_ROWS }, (_, i) => opAt(i)) },
            operationsNext: { before: opAt(PAGE_ROWS - 1).at, beforeId: opAt(PAGE_ROWS - 1).id },
            requests: { state: 'ok', data: Array.from({ length: PAGE_ROWS }, (_, i) => reqAt(i)) },
            requestsNext: { before: reqAt(PAGE_ROWS - 1).at, beforeId: reqAt(PAGE_ROWS - 1).id },
            ...over,
        });
        const server: PageServer = (q) => {
            const isOps = q.get('section') === 'operations';
            const total = isOps ? ops : reqs;
            const make = (i: number) => (isOps ? opAt(i) : reqAt(i));
            const from = Array.from({ length: total }, (_, i) => i).findIndex((i) => make(i).at === q.get('before') && make(i).id === q.get('before_id')) + 1;
            const rows = Array.from({ length: Math.min(PAGE_ROWS, total - from) }, (_, k) => make(from + k));
            const last = from + rows.length - 1;
            return { body: { state: 'ok', data: { rows, next: last < total - 1 ? { before: make(last).at, beforeId: make(last).id } : null } } };
        };
        return { rec, server };
    }

    it('dense operations, sparse requests: the operations hold the older requests back; under Requests all 25 loaded show', async () => {
        const { rec, server } = twoLists(147, HOUR, 60, DAY);
        await show(rec, server);
        // The operations set the horizon (24 h back): of 25 loaded requests, one is newer than it; page 1 is its 25 newest.
        expect(opRows()).toBe(24);
        expect(reqRows()).toBe(1);
        await older();
        await onPage(2);
        expect(pageQuery(0).get('section')).toBe('operations');
        expect(reqRows()).toBe(1);
        // Under Requests alone the requests' own list shows, all 25 loaded, from page 1.
        fireEvent.click(within(hist()).getByRole('button', { name: /^Requests\s+60$/ }));
        await onPage(1);
        expect(reqRows()).toBe(25);
    });

    it('dense requests, sparse operations: the requests set the horizon, Older asks for request pages, and every row of both lists shows once', async () => {
        // A change 30 h back: older than the oldest loaded request (24.5 h), newer than the oldest loaded operation (24 days).
        const change: RecordEvent = { id: 'e1', kind: 'rank', fromLabel: 'Ensign', toLabel: 'Lieutenant', by: null, at: new Date(T - 30 * HOUR).toISOString() };
        const { rec, server } = twoLists(30, DAY, 60, HOUR, { events: { state: 'ok', data: [change] }, eventsMeta: { cap: 200, returned: 1, saturated: false, oldestIncludedAt: change.at } });
        await show(rec, server);
        expect(changeRow()).toBeNull();
        const seen = new Set<string>(rowNames());
        let page = 1;
        let sawChange = false;
        while (olderButton()) {
            await older();
            page += 1;
            await onPage(page);
            if (changeRow()) sawChange = true;
            for (const t of rowNames()) seen.add(t);
        }
        const sections = pageCalls().map((_, i) => pageQuery(i).get('section'));
        expect(sections[0]).toBe('requests');
        expect(pageQuery(0).get('before_id')).toBe(reqId(24));
        expect(sections).toContain('operations');
        expect(sawChange).toBe(true);
        expect([...seen].filter((t) => /^Op \d+/.test(t))).toHaveLength(30);
        expect([...seen].filter((t) => /^Rescue \d+/.test(t))).toHaveLength(60);
    });
});
