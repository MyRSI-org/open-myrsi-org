import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, act, cleanup, waitFor } from '@testing-library/react';

// =============================================================================
// Every rule below fails if it is undone: the facet that gates by permission (CLEAR and TRUSTED are the request board's),
// a failed read that never draws a 0 or a confident empty, Not checked never read as Unknown, what is withheld kept in
// place on the file and counted on the Index, the ONE 404 in words, the record page, the hazard tape's two triggers,
// intel:manage's record tools, and the peek read on demand with "Open the full file" last.
// =============================================================================

const h = vi.hoisted(() => ({
    answers: {} as Record<string, unknown>,
    fail: {} as Record<string, number>,
    calls: [] as string[],
    rpc: vi.fn(),
    /** intelAct's own door (apiService.rpc). */
    apiRpc: vi.fn(),
    addToast: vi.fn(),
    confirm: vi.fn(),
}));

vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (q: string) => {
            h.calls.push(q);
            const key = q.split('&')[0];
            if (h.fail[key] !== undefined) throw Object.assign(new Error('nope'), { status: h.fail[key] });
            const a = h.answers[key];
            return typeof a === 'function' ? (a as (q: string) => unknown)(q) : a;
        },
        rpc: (action: string, payload: unknown) => h.apiRpc(action, payload),
    },
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ securityClearances: [{ level: 0, name: 'Unrestricted' }, { level: 3, name: 'Confidential' }] }) }));
vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign((iso?: string | null) => String(iso ?? ''), { date: (iso?: string | null) => `D:${String(iso ?? '').slice(0, 10)}`, time: () => '02:41', prefs: {} });
    return { useFormatDate: () => fmt, useAuth: () => ({ hasPermission: () => true }) };
});
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: h.confirm }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({
    default: ({ person }: { person?: { name: string } }) => <span data-member-chip="">{person?.name}</span>,
    MemberAvatar: () => null,
}));
vi.mock('../hooks/useJumpTo', () => ({ useViewGateContext: () => ({ hasPermission: () => true, isClient: false, features: { intel: { enabled: true } } }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openIntel: vi.fn() }) }));

import IntelIndex from '../components/views/intel/IntelIndex';
import WatchBoard from '../components/views/intel/WatchBoard';
import SubjectFile from '../components/views/intel/SubjectFile';
import SubjectRow from '../components/views/intel/SubjectRow';
import VerdictWorking from '../components/views/intel/VerdictWorking';
import AiRead from '../components/views/intel/AiRead';
import IntelSubjectChip from '../components/views/intel/IntelSubjectChip';
import { canEditRecord, editPayload } from '../components/views/intel/file/editRecordModel';
import { toLocalDatetimeValue } from '../lib/time';
import { SubjectChipGateContext } from '../components/shared/ui/surface/subjectChipGate';
import {
    NO_INDEX_FILTER, chronology, fileTaped, filteredTotal, indexQuery, landingOf, lineWords, recordAt, wordKeysFor, type IndexFilter,
} from '../components/views/intel/intelScreensModel';
import { INTEL_GONE_WORDS, type IntelAdvisoryRow, type IntelIndexRow, type IntelRecordRow, type IntelSubjectFile, type IntelWithheldRow } from '../lib/intelReads';
import type { IntelAssessment } from '../lib/intelAssessment';
import { INTEL_UPDATE_EVENT } from '../lib/intelRealtime';

const SUBJ = '3f2a1c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const NOW = Date.now();
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();

const row = (over: Partial<IntelIndexRow> = {}): IntelIndexRow => ({
    id: SUBJ, kind: 'person', handle: 'DeadeyeDrayton', word: 'hostile', confidence: 'confirmed', clearsAll: true, records: 11,
    lastAt: iso(2 * 3_600_000), openAdvisory: true, nextStepAt: null, ...over,
});
const figures = { records: 452, hostile: 6, underWatch: 28, goingStale: 9, total: 214, awaiting: 4, oldestAwaitingAt: iso(19 * 3_600_000), filedWeek: 31, filedWeekMembers: 11, filedWeekSources: 2 };
const indexAnswer = (rows: IntelIndexRow[], extra: Record<string, unknown> = {}) => ({
    intelIndex: rows, intelIndexNext: null, intelIndexMeta: { cap: 25, returned: rows.length, saturated: false, oldestIncludedAt: null },
    intelIndexCounts: { hostile: 6, caution: 11, watch: 11, unknown: 148, not_checked: 0 }, intelIndexFigures: figures, intelIndexAbove: 2, ...extra,
});
const checked = (over: Partial<Extract<IntelAssessment, { state: 'checked' }>> = {}): IntelAssessment => ({
    state: 'checked', word: 'hostile', clearsAll: true, score: 7, confidence: 'confirmed', reporters: 4, nextStepAt: null, clockAt: iso(6 * 86_400_000), held: false,
    path: null, override: null, computedAt: iso(60_000),
    lines: [
        { kind: 'corroboration', value: 3, level: 0, markers: [], members: 4, reports: 5 },
        { kind: 'recency', value: -1, level: 0, markers: [], since: iso(6 * 86_400_000), steps: 1, held: false, nextAt: null, board: false },
    ],
    ...over,
});
const record = (over: Partial<IntelRecordRow> = {}): IntelRecordRow => ({
    id: 'r1', subjectId: SUBJ, kind: 'encounter', origin: 'local', state: 'accepted', sureness: 'first_hand', level: 0, markers: [], summary: 'Sat on the far side of the L1 marker again.',
    tags: ['interdiction'], evidenceUrls: [], place: null, occurredAt: iso(2 * 3_600_000), createdAt: iso(2 * 3_600_000), filer: { id: 7, name: 'Rin Calloway', avatarUrl: null },
    sourceLabel: null, own: false, acceptedAt: null, acceptedBy: null, acceptedByFiler: false, rejectedAt: null, rejectedReason: null, withdrawnAt: null, weightless: false,
    carriedThreat: null, taskId: null, requestId: null, bulletinId: null, endsAt: null, ...over,
});
const withheld = (over: Partial<IntelWithheldRow> = {}): IntelWithheldRow => ({ kind: 'report', level: 4, at: iso(30 * 3_600_000), reason: 'clearance', grantor: 'intel_officer', ...over });
const meta = { cap: 50, returned: 0, saturated: false, oldestIncludedAt: null };
const file = (over: Partial<IntelSubjectFile> = {}): IntelSubjectFile => ({
    subject: { id: SUBJ, kind: 'person', handle: 'DeadeyeDrayton', createdAt: iso(70 * 86_400_000) }, assessment: checked(), overrideBy: null, records: 11, above: 1,
    withheld: [withheld()], withheldMeta: meta, advisories: [], advisoriesMeta: meta, bulletins: [], bulletinsMeta: meta, tasks: [], tasksMeta: meta, watching: false, changes: [], aiRead: null, citedBy: null,
    ...over,
});

beforeEach(() => {
    h.answers = {
        intel_index: indexAnswer([row(), row({ id: 'b1a2c3d4-5e6f-4a7b-8c9d-0e1f2a3b4c5d', handle: 'Wrenna Kade', word: null, confidence: null, clearsAll: false, records: 0, openAdvisory: false, lastAt: null })]),
        intel_bulletins: { intelBulletins: [], intelBulletinsNext: null },
        intel_subject: { intelSubject: file() },
        intel_subject_records: { intelSubjectRecords: [record()], intelSubjectRecordsNext: null },
        intel_watch_board: { intelWatchBoard: { watching: [{ id: SUBJ, kind: 'person', handle: 'DeadeyeDrayton', word: 'hostile' }], pinsCut: true, next: 'OLDER1', needsYou: null } },
        intel_queue: { intelQueue: [record({ id: 'q1', state: 'unverified', summary: 'Interdicted us at the L1 marker again.' })], intelQueueNext: null },
        intel_tasks: { intelTasks: [{ id: 't1', question: 'Is the L1 pair still there tonight?', detail: null, subject: { id: SUBJ, kind: 'person', handle: 'DeadeyeDrayton' }, place: null, priority: 'priority', windowStartsAt: iso(3_600_000), windowEndsAt: null, level: 0, postedBy: null, postedAt: iso(3_600_000), closedAt: null, closedReason: null, takers: 3, takenByMe: false }], intelTasksNext: null },
        intel_sources: { intelSources: [
            { id: 's1', tier: 'trusted', partnerOrganizationId: null, partnerName: 'Crimson Vanguard', feed: null, setBy: null, setAt: iso(1), driftReason: null, driftedAt: null, agreementRate: null, agreementOverlap: null, agreementAt: null },
            { id: 's2', tier: 'blocked', partnerOrganizationId: null, partnerName: 'Drake Collective', feed: null, setBy: null, setAt: iso(1), driftReason: null, driftedAt: null, agreementRate: null, agreementOverlap: null, agreementAt: null },
        ] },
        intel_peek: { intelPeek: { subject: { id: SUBJ, kind: 'person', handle: 'DeadeyeDrayton' }, word: 'hostile', confidence: 'confirmed', records: 11, lastAt: iso(7_200_000), advisory: { severity: 'extreme', instruction: 'Do not engage single-ship.' }, latest: [{ id: 'r1', kind: 'encounter', summary: 'Sat on the far side.', at: iso(7_200_000) }] } },
    };
    h.fail = {};
    h.calls = [];
    for (const f of [h.rpc, h.apiRpc, h.addToast, h.confirm]) f.mockReset();
});
afterEach(cleanup);

function IndexHarness(props: Partial<React.ComponentProps<typeof IntelIndex>> & { start?: IndexFilter; onSetter?: (set: React.Dispatch<React.SetStateAction<IndexFilter>>) => void }) {
    const [filter, setFilter] = React.useState<IndexFilter>(props.start ?? NO_INDEX_FILTER);
    const { onSetter } = props;
    React.useEffect(() => { onSetter?.(setFilter); }, [onSetter]);
    return (
        <IntelIndex
            filter={filter} setFilter={setFilter} onOpenSubject={props.onOpenSubject ?? (() => undefined)}
            onQueue={props.onQueue ?? null} onBulletins={null} onFile={props.onFile ?? null} verifier={props.verifier ?? false} board={props.board ?? false}
            override={props.override ?? null} sources={props.sources ?? false}
        />
    );
}
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

describe('the Index (1a)', () => {
    it('the Assessment quick row offers CLEAR and TRUSTED to a request-board reader only, and never asks the server for them otherwise', async () => {
        const { unmount } = render(<IndexHarness />);
        await settle();
        const quick = screen.getByRole('group', { name: 'Filter by threat assessment' });
        expect(within(quick).queryByRole('button', { name: /^Clear\b/ })).toBeNull();
        expect(within(quick).queryByRole('button', { name: /^Trusted\b/ })).toBeNull();
        expect(indexQuery({ ...NO_INDEX_FILTER, words: ['clear', 'trusted', 'hostile'] }, 25, null, false)).toBe('intel_index&limit=25&word=hostile');
        unmount();
        render(<IndexHarness board />);
        await settle();
        const boardQuick = screen.getByRole('group', { name: 'Filter by threat assessment' });
        expect(within(boardQuick).getByRole('button', { name: /^Clear\b/ })).toBeInTheDocument();
        expect(within(boardQuick).getByRole('button', { name: /^Trusted\b/ })).toBeInTheDocument();
        expect(wordKeysFor(true)).toContain('trusted');
    });

    it('draws the server\'s figures, and the subjects above the reader\'s clearance as a count in the footnote (never a list)', async () => {
        const onQueue = vi.fn();
        render(<IndexHarness verifier onQueue={onQueue} />);
        await settle();
        const cards = screen.getByTestId('intel-figures');
        expect(cards).toHaveTextContent('Hostile6');
        expect(cards).toHaveTextContent('Awaiting acceptance4');
        expect(screen.getByTestId('intel-index-above')).toHaveTextContent('2 subjects are above your clearance and not listed.');
        // The officer's figure is the way to the queue (the band carries it; no second row repeats it).
        fireEvent.click(within(cards).getByRole('button', { name: /Awaiting acceptance/ }));
        expect(onQueue).toHaveBeenCalledTimes(1);
    });

    it('Awaiting acceptance is the verifier\'s figure alone', async () => {
        render(<IndexHarness />);
        await settle();
        expect(screen.getByTestId('intel-figures')).not.toHaveTextContent('Awaiting acceptance');
        expect(screen.queryByTestId('intel-queue-row')).toBeNull();
    });

    it('a failed read is one line with Try again and every figure reads Not counted, never 0 or an empty Index', async () => {
        h.fail.intel_index = 500;
        render(<IndexHarness />);
        await settle();
        expect(screen.getByTestId('intel-index-unavailable')).toHaveTextContent("Couldn't read the Index.");
        expect(within(screen.getByTestId('intel-index-unavailable')).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
        expect(screen.queryByTestId('intel-index-empty')).toBeNull();
        expect(screen.getAllByText('Not counted').length).toBeGreaterThanOrEqual(4);
        expect(screen.getByTestId('intel-figures').textContent).not.toMatch(/Hostile0/);
        delete h.fail.intel_index;
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        await settle();
        expect(screen.getByTestId('intel-index-list')).toBeInTheDocument();
    });

    it('an empty Index offers the way to file (empty plus action); a filtered one says no match and nothing else', async () => {
        h.answers.intel_index = indexAnswer([], { intelIndexCounts: { hostile: 0, caution: 0, watch: 0, unknown: 0 } });
        const onFile = vi.fn();
        const { unmount } = render(<IndexHarness onFile={onFile} />);
        await settle();
        fireEvent.click(within(screen.getByTestId('intel-index-empty')).getByRole('button', { name: 'File a report' }));
        expect(onFile).toHaveBeenCalledTimes(1);
        unmount();
        render(<IndexHarness onFile={onFile} start={{ ...NO_INDEX_FILTER, kind: 'org' }} />);
        await settle();
        expect(screen.getByTestId('intel-index-empty')).toHaveTextContent('No subjects match.');
        expect(within(screen.getByTestId('intel-index-empty')).queryByRole('button')).toBeNull();
    });

    it('a subject the server could not assess reads Not checked (never Unknown), and a confidence withheld says so', async () => {
        render(<IndexHarness />);
        await settle();
        const row2 = document.querySelector('[data-subject-row="b1a2c3d4-5e6f-4a7b-8c9d-0e1f2a3b4c5d"]') as HTMLElement;
        expect(row2).toHaveAttribute('data-word', 'not-checked');
        expect(row2).toHaveTextContent('Not checked');
        expect(row2).not.toHaveTextContent(/Unknown/i);
        cleanup();
        render(<SubjectRow row={row({ confidence: null, clearsAll: false })} expanded={false} onToggle={() => undefined} onOpen={() => undefined} now={NOW} rel={() => '2h ago'} when={(s) => s} clock={() => '02:41'} />);
        expect(screen.getByText('Above your clearance')).toBeInTheDocument();
    });

    it('a change re-reads page 1 in place; a later page holds still and offers Back to page 1 (the v15 "new reports" pill)', async () => {
        h.answers.intel_index = indexAnswer([row()], { intelIndexNext: 'c2' });
        render(<IndexHarness />);
        await settle();
        const reads = () => h.calls.filter((c) => c.startsWith('intel_index')).length;
        act(() => { window.dispatchEvent(new CustomEvent('app:realtime:intel-update', { detail: {} })); });
        await settle();
        expect(reads()).toBe(2);
        expect(screen.queryByTestId('intel-index-moved')).toBeNull();
        h.answers.intel_index = indexAnswer([row({ id: 'c0a2c3d4-5e6f-4a7b-8c9d-0e1f2a3b4c5d', handle: 'SableVoss' })]);
        fireEvent.click(screen.getByRole('button', { name: /Next/ }));
        await settle();
        const before = reads();
        act(() => { window.dispatchEvent(new CustomEvent('app:realtime:intel-update', { detail: {} })); });
        await settle();
        expect(reads()).toBe(before);
        fireEvent.click(within(screen.getByTestId('intel-index-moved')).getByRole('button', { name: 'Back to page 1' }));
        await settle();
        expect(reads()).toBe(before + 1);
        expect(screen.queryByTestId('intel-index-moved')).toBeNull();
    });

    it('a row opens IN PLACE to the verdict\'s working (read from the file) and the way into the full file', async () => {
        const onOpen = vi.fn();
        render(<IndexHarness onOpenSubject={onOpen} />);
        await settle();
        const btn = within(document.querySelector(`[data-subject-row="${SUBJ}"]`) as HTMLElement).getAllByRole('button')[0];
        expect(btn).toHaveAttribute('aria-expanded', 'false');
        fireEvent.click(btn);
        await settle();
        expect(btn).toHaveAttribute('aria-expanded', 'true');
        expect(h.calls.some((c) => c.startsWith(`intel_subject&id=${SUBJ}`))).toBe(true);
        expect(document.querySelector('[data-verdict-working]')).toHaveTextContent('5 reports from 4 independent members');
        fireEvent.click(screen.getByRole('button', { name: /Open the full file/ }));
        expect(onOpen).toHaveBeenCalledWith(SUBJ);
    });

    it('a search set from outside the box (a handle lookup, a tag) is written into the box, so the box says what the list is narrowed to', async () => {
        const outer: { set: React.Dispatch<React.SetStateAction<IndexFilter>> | null } = { set: null };
        render(<IndexHarness onSetter={(f) => { outer.set = f; }} />);
        await settle();
        await act(async () => { outer.set!({ ...NO_INDEX_FILTER, q: 'DeadeyeDrayton' }); });
        await settle();
        const box = document.querySelector('input[placeholder="Handle, or #tag"]') as HTMLInputElement;
        expect(box.value).toBe('DeadeyeDrayton');
        expect(h.calls.filter((c) => c.startsWith('intel_index')).pop()).toContain('q=DeadeyeDrayton');
        // Typing on is the reader's, never overwritten by the search the box itself sent.
        fireEvent.change(box, { target: { value: 'Deadeye' } });
        await act(async () => { await new Promise((r) => setTimeout(r, 350)); });
        expect(box.value).toBe('Deadeye');
        expect(h.calls.filter((c) => c.startsWith('intel_index')).pop()).toMatch(/q=Deadeye($|&)/);
    });

    it('A count belongs to the read that brought it: none under a filter whose read failed or is still on its way', async () => {
        const outer: { set: React.Dispatch<React.SetStateAction<IndexFilter>> | null } = { set: null };
        render(<IndexHarness onSetter={(f) => { outer.set = f; }} start={{ ...NO_INDEX_FILTER, words: ['hostile'] }} />);
        await settle();
        expect(document.body.textContent).toMatch(/6\s*of\s*176/);
        h.fail.intel_index = 500;
        await act(async () => { outer.set!((f) => ({ ...f, kind: 'org' })); });
        await settle();
        expect(screen.getByTestId('intel-index-unavailable')).toBeInTheDocument();
        expect(document.body.textContent).not.toMatch(/6\s*of\s*176/);
        expect(screen.queryByTestId('intel-index-footnote')).toBeNull();
    });

    it('the rail: Eyes requested from the open asks for eyes; Sources feeding us for intel:manage alone (never read otherwise), blocked ones left off', async () => {
        const onOpen = vi.fn();
        const { unmount } = render(<IndexHarness onOpenSubject={onOpen} />);
        await settle();
        const eyes = screen.getByTestId('rail-eyes');
        expect(eyes).toHaveTextContent('Is the L1 pair still there tonight?');
        expect(eyes).toHaveTextContent('3 takers');
        fireEvent.click(within(eyes).getByRole('button', { name: /Is the L1 pair/ }));
        expect(onOpen).toHaveBeenCalledWith(SUBJ);
        expect(screen.queryByTestId('rail-sources')).toBeNull();
        expect(h.calls.some((c) => c.startsWith('intel_sources'))).toBe(false);
        unmount();
        render(<IndexHarness sources />);
        await settle();
        const sources = screen.getByTestId('rail-sources');
        expect(sources).toHaveTextContent('Crimson Vanguard');
        expect(sources).toHaveTextContent('Trusted');
        expect(sources).not.toHaveTextContent('Drake Collective');
    });

    it('Override with a reason is an officer\'s act in the row\'s working, written through intel:override_standing at their level or below', async () => {
        const { unmount } = render(<IndexHarness />);
        await settle();
        fireEvent.click(within(document.querySelector(`[data-subject-row="${SUBJ}"]`) as HTMLElement).getAllByRole('button')[0]);
        await settle();
        expect(screen.queryByTestId('verdict-override')).toBeNull();
        unmount();
        h.rpc.mockResolvedValue({});
        render(<IndexHarness override={{ maxLevel: 0 }} />);
        await settle();
        fireEvent.click(within(document.querySelector(`[data-subject-row="${SUBJ}"]`) as HTMLElement).getAllByRole('button')[0]);
        await settle();
        fireEvent.click(screen.getByTestId('verdict-override'));
        const dialog = screen.getByTestId('override-dialog');
        // Only the levels at or below the officer's own are offered.
        expect(within(dialog).getAllByRole('option').map((o) => o.textContent)).toEqual(['Hostile', 'Caution', 'Watch', 'Unknown', 'Clear', 'Trusted', 'Unrestricted']);
        fireEvent.change(within(dialog).getByRole('combobox', { name: 'The word' }), { target: { value: 'caution' } });
        fireEvent.change(within(dialog).getByRole('textbox', { name: /Why/ }), { target: { value: 'Two allies report him clean since the 3rd.' } });
        fireEvent.click(screen.getByTestId('override-save'));
        await settle();
        expect(h.rpc).toHaveBeenCalledWith('intel:override_standing', { subjectId: SUBJ, word: 'caution', level: 0, reason: 'Two allies report him clean since the 3rd.' });
    });
});

describe('the watch board (1b)', () => {
    const board = (over: Partial<React.ComponentProps<typeof WatchBoard>> = {}) => (
        <SubjectChipGateContext value={{ canOpen: true, open: () => undefined }}>
            <WatchBoard onOpenSubject={() => undefined} onQueue={null} onAdvisories={() => undefined} onBulletins={null} verifier reviewer {...over} />
        </SubjectChipGateContext>
    );
    it('the officer\'s column is absent when the server gives none; every older pin is a page away', async () => {
        const OLD = 'c0ffee00-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
        const first = h.answers.intel_watch_board;
        h.answers.intel_watch_board = (q: string) => (q.includes('before=')
            ? { intelWatchBoard: { watching: [{ id: OLD, kind: 'org', handle: 'OlderPin', word: null }], pinsCut: false, next: null, needsYou: null } }
            : first);
        render(board());
        await settle();
        expect(screen.queryByTestId('watch-needs-you')).toBeNull();
        expect(screen.getByTestId('watchlist')).toHaveTextContent('DeadeyeDrayton');
        expect(screen.queryByTestId('watchlist-cut')).toBeNull();
        const pager = screen.getByRole('navigation', { name: 'Watchlist pages' });
        fireEvent.click(within(pager).getByRole('button', { name: /Older/ }));
        await settle();
        expect(h.calls).toContain('intel_watch_board&before=OLDER1');
        expect(screen.getByTestId('watchlist')).toHaveTextContent('OlderPin');
        expect(screen.getByTestId('watchlist')).not.toHaveTextContent('DeadeyeDrayton');
        // The last page: no Older, and Newer goes back to the board's own first page with no read.
        const calls = h.calls.length;
        fireEvent.click(within(screen.getByRole('navigation', { name: 'Watchlist pages' })).getByRole('button', { name: /Newer/ }));
        await settle();
        expect(screen.getByTestId('watchlist')).toHaveTextContent('DeadeyeDrayton');
        expect(h.calls.length).toBe(calls);
    });

    it('an intel tick refreshes page 1 in place and leaves an older page where it is; back on page 1 the new board lands', async () => {
        const OLD = 'c0ffee00-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
        const FRESH = 'f0e1d2c3-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
        let pins: Array<{ id: string; kind: string; handle: string; word: string | null }> = [{ id: SUBJ, kind: 'person', handle: 'DeadeyeDrayton', word: 'hostile' }];
        h.answers.intel_watch_board = (q: string) => (q.includes('before=')
            ? { intelWatchBoard: { watching: [{ id: OLD, kind: 'org', handle: 'OlderPin', word: null }], pinsCut: false, next: null, needsYou: null } }
            : { intelWatchBoard: { watching: pins, pinsCut: true, next: 'OLDER1', needsYou: null } });
        const tick = () => act(async () => { window.dispatchEvent(new Event(INTEL_UPDATE_EVENT)); await new Promise((r) => setTimeout(r, 0)); });
        render(board());
        await settle();
        // On page 1 a tick lands the board read again in place.
        pins = [{ id: FRESH, kind: 'person', handle: 'FreshPin', word: null }, ...pins];
        await tick();
        await settle();
        expect(screen.getByTestId('watchlist')).toHaveTextContent('FreshPin');
        fireEvent.click(within(screen.getByRole('navigation', { name: 'Watchlist pages' })).getByRole('button', { name: /Older/ }));
        await settle();
        expect(screen.getByTestId('watchlist')).toHaveTextContent('OlderPin');
        // Someone files anywhere in the org while the reader is on page 2: the page stays.
        pins = [{ id: SUBJ, kind: 'person', handle: 'DeadeyeDrayton', word: 'hostile' }];
        await tick();
        await settle();
        expect(screen.getByTestId('watchlist')).toHaveTextContent('OlderPin');
        expect(screen.getByRole('navigation', { name: 'Watchlist pages' })).toBeInTheDocument();
        // Back on page 1: the newest board read, not the page as it was.
        fireEvent.click(within(screen.getByRole('navigation', { name: 'Watchlist pages' })).getByRole('button', { name: /Newer/ }));
        await settle();
        expect(screen.getByTestId('watchlist')).toHaveTextContent('DeadeyeDrayton');
        expect(screen.getByTestId('watchlist')).not.toHaveTextContent('FreshPin');
    });

    it('a watchlist with no older pin draws no pager', async () => {
        h.answers.intel_watch_board = { intelWatchBoard: { watching: [{ id: SUBJ, kind: 'person', handle: 'DeadeyeDrayton', word: 'hostile' }], pinsCut: false, next: null, needsYou: null } };
        render(board());
        await settle();
        expect(screen.getByTestId('watchlist')).toHaveTextContent('DeadeyeDrayton');
        expect(screen.queryByRole('navigation', { name: 'Watchlist pages' })).toBeNull();
    });

    // The hub's own rules (the situation room: the hero, Reduce motion, the one waiting line, the reviews due on the
    // advisories' head, This week) are tests/intelHub.test.tsx.

    it('the peek on the watchlist carries Watch: Stop watching, then Watch again (intel:unwatch, intel:watch)', async () => {
        h.rpc.mockResolvedValue({});
        render(board());
        await settle();
        await act(async () => { within(screen.getByTestId('watchlist')).getByRole('link').focus(); });
        await settle();
        const acts = document.querySelector('[data-peek-acts]') as HTMLElement;
        fireEvent.click(within(acts).getByRole('button', { name: /Stop watching/ }));
        await settle();
        expect(h.rpc).toHaveBeenCalledWith('intel:unwatch', { subjectId: SUBJ });
    });
});

describe('the subject file (12a)', () => {
    const renderFile = (over: Partial<React.ComponentProps<typeof SubjectFile>> = {}) => render(
        <SubjectFile id={SUBJ} tab="assessment" onTab={() => undefined} onIndex={() => undefined} onTag={() => undefined} canWatch canManage={false} {...over} />,
    );

    describe('Associates', () => {
        const NINE = 'a55oc000-0000-4000-8000-000000000001'.replace('o', '0');
        const MARROW = 'a55oc000-0000-4000-8000-000000000002'.replace('o', '0');
        const assoc = (id: string, handle: string, records: number, word: 'hostile' | null = null) => ({ subject: { id, kind: 'person', handle }, word, records });
        const renderAssociates = () => render(
            <SubjectChipGateContext value={{ canOpen: true, open: () => undefined }}>
                <SubjectFile id={SUBJ} tab="associates" onTab={() => undefined} onIndex={() => undefined} onTag={() => undefined} canWatch canManage={false} />
            </SubjectChipGateContext>,
        );

        it('orgs named with no file to open are listed by name, and Add an affiliation opens a report on this person; hidden without the right to file', async () => {
            h.answers.intel_subject_associates = {
                intelAssociates: [], intelAssociatesNext: null, intelAssociatesTotal: 0, intelAssociatesWithheld: 0,
                intelAssociatesNamed: [{ handle: 'Nine-Tails', records: 2 }], intelAssociatesNamedMore: 0,
            };
            const onFile = vi.fn();
            const { unmount } = render(<SubjectFile id={SUBJ} tab="associates" onTab={() => undefined} onIndex={() => undefined} onTag={() => undefined} canWatch canManage={false} onFile={onFile} />);
            await settle();
            expect(screen.getByTestId('associates-named')).toHaveTextContent('Nine-Tails');
            expect(screen.getByTestId('associates-named')).toHaveTextContent('2 records');
            expect(screen.queryByTestId('associates-empty')).toBeNull();
            fireEvent.click(screen.getByRole('button', { name: 'Add an affiliation' }));
            expect(onFile).toHaveBeenCalledWith({ subject: expect.objectContaining({ kind: 'person' }), onAffiliation: true });
            unmount();
            renderAssociates();
            await settle();
            expect(screen.queryByTestId('associates-add')).toBeNull();
        });

        it('one SubjectChip row per associate with its word and its records, what is withheld a count in words, pages by its keyset', async () => {
            h.answers.intel_subject = { intelSubject: file({ subject: { id: SUBJ, kind: 'org', handle: 'Nine-Tails', createdAt: iso(1) } }) };
            h.answers.intel_subject_associates = (q: string) => (q.includes('after=')
                ? { intelAssociates: [assoc(MARROW, 'GhostlineRuiz', 1)], intelAssociatesNext: null, intelAssociatesTotal: 2, intelAssociatesWithheld: 1 }
                : { intelAssociates: [assoc(NINE, 'Marrow_Vex', 3, 'hostile')], intelAssociatesNext: 'NEXT1', intelAssociatesTotal: 2, intelAssociatesWithheld: 1 });
            renderAssociates();
            await settle();
            expect(screen.getByRole('tab', { name: 'Associates' })).toHaveAttribute('aria-selected', 'true');
            const panel = screen.getByTestId('subject-associates');
            expect(within(panel).getByRole('heading', { name: 'Known members' })).toBeInTheDocument();
            const list = screen.getByTestId('associates-list');
            expect(list).toHaveTextContent('Marrow_Vex');
            expect(list).toHaveTextContent('Named together on 3 records');
            expect(list.querySelector(`[data-associate="${NINE}"] a`)).not.toBeNull();
            expect(screen.getByTestId('associates-withheld')).toHaveTextContent('1 more is withheld from you.');
            expect(h.calls.find((c) => c.startsWith('intel_subject_associates'))).toBe(`intel_subject_associates&id=${SUBJ}&limit=25`);
            fireEvent.click(within(screen.getByRole('navigation', { name: 'Associate pages' })).getByRole('button', { name: /Next/ }));
            await settle();
            expect(h.calls).toContain(`intel_subject_associates&id=${SUBJ}&limit=25&after=NEXT1`);
            expect(screen.getByTestId('associates-list')).toHaveTextContent('GhostlineRuiz');
        });

        it("a person's file says Affiliations; none to read is said, and a failed read is never an empty", async () => {
            h.answers.intel_subject_associates = { intelAssociates: [], intelAssociatesNext: null, intelAssociatesTotal: 0, intelAssociatesWithheld: 0 };
            const { unmount } = renderAssociates();
            await settle();
            expect(within(screen.getByTestId('subject-associates')).getByRole('heading', { name: 'Affiliations' })).toBeInTheDocument();
            expect(screen.getByTestId('associates-empty')).toHaveTextContent('No accepted record you can read names an org they belong to.');
            expect(screen.queryByTestId('associates-withheld')).toBeNull();
            unmount();
            h.fail.intel_subject_associates = 500;
            renderAssociates();
            await settle();
            expect(screen.getByTestId('associates-unavailable')).toBeInTheDocument();
            expect(screen.queryByTestId('associates-empty')).toBeNull();
        });

        it('none to open but some withheld: the count alone, never "nothing" beside it and never "more"', async () => {
            h.answers.intel_subject_associates = { intelAssociates: [], intelAssociatesNext: null, intelAssociatesTotal: 0, intelAssociatesWithheld: 2 };
            const { unmount } = renderAssociates();
            await settle();
            expect(screen.queryByTestId('associates-empty')).toBeNull();
            expect(screen.getByTestId('associates-withheld')).toHaveTextContent(/^2 associates are withheld from you\.$/);
            unmount();
            h.answers.intel_subject_associates = { intelAssociates: [], intelAssociatesNext: null, intelAssociatesTotal: 0, intelAssociatesWithheld: 1 };
            renderAssociates();
            await settle();
            expect(screen.queryByTestId('associates-empty')).toBeNull();
            expect(screen.getByTestId('associates-withheld')).toHaveTextContent(/^1 associate is withheld from you\.$/);
        });
    });

    describe('Reopen: an officer sends a decided report back to review', () => {
        it('offered on an accepted or rejected report to intel:verify, never on one waiting or withdrawn, nor to anyone else', async () => {
            h.answers.intel_subject_records = { intelSubjectRecords: [
                record({ id: 'ra', state: 'accepted' }), record({ id: 'rr', state: 'rejected' }), record({ id: 'ru', state: 'unverified' }), record({ id: 'rw', state: 'withdrawn' }),
            ], intelSubjectRecordsNext: null };
            const { unmount } = renderFile({ tab: 'record', canReopen: true });
            await settle();
            const reopenable = [...document.querySelectorAll('[data-record-reopen]')].map((e) => e.getAttribute('data-record-reopen'));
            expect(reopenable).toEqual(['ra', 'rr']);
            unmount();
            renderFile({ tab: 'record' });
            await settle();
            expect(document.querySelectorAll('[data-record-reopen]')).toHaveLength(0);
        });

        it('asks first, then sends intel:reopen_report with the report alone and reads the file again', async () => {
            h.answers.intel_subject_records = { intelSubjectRecords: [record({ id: 'ra', state: 'accepted' })], intelSubjectRecordsNext: null };
            h.confirm.mockResolvedValue(true);
            h.rpc.mockResolvedValue({ id: 'ra' });
            renderFile({ tab: 'record', canReopen: true });
            await settle();
            const before = h.calls.filter((c) => c.startsWith('intel_subject&')).length;
            fireEvent.click(document.querySelector('[data-record-reopen="ra"]') as HTMLElement);
            await settle();
            expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Reopen this report?' }));
            expect(h.rpc).toHaveBeenCalledWith('intel:reopen_report', { reportId: 'ra' });
            expect(h.calls.filter((c) => c.startsWith('intel_subject&')).length).toBeGreaterThan(before);
        });
    });

    describe('Move: an officer puts a report on the right subject', () => {
        it('offered on a waiting or accepted report to an officer who clears it, never on a decided-away one, one above them, nor to anyone else', async () => {
            h.answers.intel_subject_records = { intelSubjectRecords: [
                record({ id: 'ra', state: 'accepted' }), record({ id: 'ru', state: 'unverified' }), record({ id: 'rr', state: 'rejected' }), record({ id: 'rw', state: 'withdrawn' }),
                record({ id: 'rd', state: 'accepted', kind: 'decision' }), record({ id: 'rh', state: 'unverified', level: 5, own: true }),
            ], intelSubjectRecordsNext: null };
            const { unmount } = renderFile({ tab: 'record', canReopen: true });
            await settle();
            expect([...document.querySelectorAll('[data-record-move]')].map((e) => e.getAttribute('data-record-move'))).toEqual(['ra', 'ru']);
            unmount();
            renderFile({ tab: 'record' });
            await settle();
            expect(document.querySelectorAll('[data-record-move]')).toHaveLength(0);
        });

        it('takes a handle, asks first, sends the file it was moved from, and reads the file again', async () => {
            h.answers.intel_subject_records = { intelSubjectRecords: [record({ id: 'ra', kind: 'report', state: 'accepted', subjectId: 'wrong-id' })], intelSubjectRecordsNext: null };
            h.confirm.mockResolvedValueOnce(false).mockResolvedValue(true);
            h.apiRpc.mockResolvedValue({ success: true, data: { id: 'ra' } });
            renderFile({ tab: 'record', canReopen: true });
            await settle();
            fireEvent.click(document.querySelector('[data-record-move="ra"]') as HTMLElement);
            await settle();
            expect(screen.getByTestId('intel-move-submit')).toBeDisabled();
            fireEvent.change(screen.getByTestId('intel-move-handle'), { target: { value: 'Right_One' } });
            fireEvent.click(screen.getByTestId('intel-move-submit'));
            await settle();
            expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Move this report to Right_One?' }));
            expect(h.apiRpc).not.toHaveBeenCalled();
            const before = h.calls.filter((c) => c.startsWith('intel_subject&')).length;
            fireEvent.click(screen.getByTestId('intel-move-submit'));
            await settle();
            expect(h.apiRpc).toHaveBeenCalledWith('intel:move_report', { reportId: 'ra', fromSubjectId: 'wrong-id', handle: 'Right_One', subjectKind: 'person' });
            expect(h.calls.filter((c) => c.startsWith('intel_subject&')).length).toBeGreaterThan(before);
            expect(screen.queryByTestId('intel-move-modal')).toBeNull();
        });
    });

    it('is a record page: crumbs back to the Index, the handle the page\'s h1, the file\'s page tabs', async () => {
        const onIndex = vi.fn();
        const onTab = vi.fn();
        renderFile({ onIndex, onTab });
        await settle();
        const crumbs = screen.getByRole('navigation', { name: 'Breadcrumb' });
        expect(within(crumbs).getByRole('heading', { level: 1, name: 'DeadeyeDrayton' })).toBeInTheDocument();
        fireEvent.click(within(crumbs).getByRole('button', { name: 'Index' }));
        expect(onIndex).toHaveBeenCalled();
        expect(screen.getAllByRole('tab').map((t) => t.textContent?.replace(/\s*\d+$/, ''))).toEqual(['The assessment', 'The record', 'Associates']);
        fireEvent.click(screen.getByRole('tab', { name: /The record/ }));
        expect(onTab).toHaveBeenCalledWith('record');
    });

    it('7 Dec: the verdict\'s working is the assessment\'s own, every line shown, the facts beside it; the word\'s moves are The record\'s alone', async () => {
        h.answers.intel_subject = { intelSubject: file({
            assessment: checked({ lines: [
                { kind: 'corroboration', value: 3, level: 0, markers: [], members: 4, reports: 5 },
                { kind: 'corroboration', value: 2, level: 0, markers: [], members: 2, reports: 2 },
                { kind: 'recency', value: -1, level: 0, markers: [], since: iso(6 * 86_400_000), steps: 1, held: false, nextAt: null, board: false },
                { kind: 'recency', value: -2, level: 0, markers: [], since: iso(9 * 86_400_000), steps: 2, held: false, nextAt: null, board: false },
            ] }),
            changes: [{ from: 'watch', to: 'hostile', cause: 'Two reports accepted', at: iso(86_400_000) }],
        }) };
        const { unmount } = renderFile();
        await settle();
        const aside = screen.getByRole('complementary', { name: 'On this file' });
        const working = document.querySelector('[data-verdict-working]') as HTMLElement;
        expect(screen.getByTestId('subject-assessment')).toContainElement(working);
        expect(aside).not.toContainElement(working);
        expect(working).toHaveAttribute('data-verdict-density', 'full');
        // Every line at once, the total under them; nothing to open.
        expect(working.querySelectorAll('[data-line-kind]')).toHaveLength(4);
        expect(working.querySelector('[data-verdict-total]')).toHaveTextContent('= 7');
        expect(within(working).queryByRole('button', { name: /the working/ })).toBeNull();
        // No timeline on the assessment: the move is drawn on The record only.
        expect(document.querySelector('[data-move]')).toBeNull();
        unmount();
        renderFile({ tab: 'record' });
        await settle();
        expect(document.querySelector('[data-move="up"]')).toHaveTextContent('Moved from Watch to Hostile');
        expect(document.querySelector('[data-verdict-working]')).toBeNull();
    });

    it('The Reporting timeline draws every current record at full strength, however old; a rejected or withdrawn one is quieter and says so', async () => {
        const words = record().summary;
        h.answers.intel_subject_records = { intelSubjectRecords: [
            record({ id: 'old', occurredAt: iso(90 * 86_400_000), createdAt: iso(90 * 86_400_000) }),
            record({ id: 'gone', state: 'rejected', rejectedAt: iso(86_400_000) }),
            record({ id: 'back', state: 'withdrawn', withdrawnAt: iso(86_400_000) }),
        ], intelSubjectRecordsNext: null };
        renderFile({ tab: 'record' });
        await settle();
        expect(screen.getByRole('list', { name: 'The reporting timeline, newest first' })).toBeInTheDocument();
        expect(screen.queryByText('One chronology')).toBeNull();
        const old = document.querySelector('[data-record="old"]') as HTMLElement;
        // A three-month-old accepted record: no fade on the entry, its words in ink, nothing saying it is retracted.
        expect(old.style.opacity).toBe('');
        expect(within(old).getByText(words)).toHaveClass('text-ink');
        expect(old.querySelector('[data-record-retracted]')).toBeNull();
        for (const [id, said] of [['gone', /^Rejected: it moves nothing/], ['back', /^Withdrawn: it moves nothing/]] as const) {
            const el = document.querySelector(`[data-record="${id}"]`) as HTMLElement;
            expect(el.style.opacity).toBe('');
            expect(el.querySelector('[data-record-retracted]')).toHaveTextContent(said);
            expect(within(el).getByText(words)).toHaveClass('text-mute');
        }
    });

    it('keeps what is withheld in its place: a hatched row with its reason, never the record, and the count once', async () => {
        renderFile({ tab: 'record' });
        await settle();
        const held = screen.getByTestId('record-withheld');
        expect(held).toHaveTextContent('Above your clearance');
        expect(held).not.toHaveTextContent('Sat on the far side');
        expect(screen.getByTestId('subject-record-above')).toHaveTextContent('1 record is above your clearance.');
        // Nothing withheld: no hatched row and no line.
        cleanup();
        h.answers.intel_subject = { intelSubject: file({ above: 0, withheld: [] }) };
        renderFile({ tab: 'record' });
        await settle();
        expect(screen.queryByTestId('record-withheld')).toBeNull();
        expect(screen.queryByTestId('subject-record-above')).toBeNull();
    });

    it('Cited by: the pages the server sent, each opening its page; a cut list says so; nothing drawn without one', async () => {
        const PAGE = 'e1000000-0000-4000-8000-000000000001';
        const onOpenWikiPage = vi.fn();
        h.answers.intel_subject = { intelSubject: file({ citedBy: {
            pages: [{ kind: 'page', id: PAGE, title: 'The Yela lane', template: 'reference', updatedAt: iso(86_400_000) }],
            meta: { cap: 10, returned: 1, saturated: false, oldestIncludedAt: iso(86_400_000) },
        } }) };
        renderFile({ onOpenWikiPage });
        await settle();
        const cited = screen.getByTestId('subject-cited-by');
        expect(within(cited).getByRole('heading', { name: 'Cited by' })).toBeInTheDocument();
        fireEvent.click(within(cited).getByRole('button', { name: 'The Yela lane' }));
        expect(onOpenWikiPage).toHaveBeenCalledWith(PAGE);
        expect(cited).not.toHaveTextContent('most recently updated');
        // Ten sent and the read cut: the list says it is the newest ten.
        cleanup();
        const ten = Array.from({ length: 10 }, (_, i) => ({ kind: 'page' as const, id: `e1000000-0000-4000-8000-0000000000${String(i + 10)}`, title: `Page ${i}`, template: 'plain' as const, updatedAt: iso(86_400_000) }));
        h.answers.intel_subject = { intelSubject: file({ citedBy: { pages: ten, meta: { cap: 10, returned: 10, saturated: true, oldestIncludedAt: iso(86_400_000) } } }) };
        renderFile({ onOpenWikiPage });
        await settle();
        expect(screen.getByTestId('subject-cited-by')).toHaveTextContent('The 10 most recently updated.');
        // No page (or a reader who does not read the Wiki): no section at all.
        for (const citedBy of [null, { pages: [], meta: { cap: 10, returned: 0, saturated: false, oldestIncludedAt: null } }]) {
            cleanup();
            h.answers.intel_subject = { intelSubject: file({ citedBy }) };
            renderFile({ onOpenWikiPage });
            await settle();
            expect(screen.queryByTestId('subject-cited-by')).toBeNull();
        }
    });

    it('a file the reader may not open is the ONE 404 in words, with no Try again', async () => {
        h.fail.intel_subject = 404;
        renderFile();
        await settle();
        const gone = screen.getByTestId('subject-unavailable');
        expect(gone).toHaveTextContent(INTEL_GONE_WORDS.subject);
        expect(within(gone).queryByRole('button', { name: 'Try again' })).toBeNull();
    });

    it('hazard tape only at Hostile or on a caveat that holds a record back', async () => {
        renderFile();
        await settle();
        expect(document.querySelector('[data-file-tape]')).not.toBeNull();
        cleanup();
        h.answers.intel_subject = { intelSubject: file({ assessment: checked({ word: 'watch', score: 2 }), withheld: [withheld()] }) };
        renderFile();
        await settle();
        expect(document.querySelector('[data-file-tape]')).toBeNull();
        expect(fileTaped('watch', [withheld({ reason: 'caveat' })])).toBe(true);
        expect(fileTaped(null, [])).toBe(false);
    });

    it('the record tools (pick, tags, affiliation, delete) are intel:manage\'s alone', async () => {
        const { unmount } = renderFile({ tab: 'record' });
        await settle();
        expect(document.querySelector('[data-record-pick]')).toBeNull();
        unmount();
        renderFile({ tab: 'record', canManage: true });
        await settle();
        fireEvent.click(document.querySelector('[data-record-pick="r1"]') as HTMLElement);
        expect(screen.getByTestId('record-tools')).toHaveTextContent('1 selected');
        h.confirm.mockResolvedValue(true);
        h.rpc.mockResolvedValue({});
        fireEvent.click(within(screen.getByTestId('record-tools')).getByRole('button', { name: 'Delete' }));
        await settle();
        expect(h.rpc).toHaveBeenCalledWith('intel:bulk_delete_reports', { reportIds: ['r1'] });
    });

    it('Set affiliation counts the records the server wrote; the ONE 404 says they are gone, drops the picks and reads again', async () => {
        h.answers.intel_subject_records = { intelSubjectRecords: [record({ id: 'r1' }), record({ id: 'r2' }), record({ id: 'r3' })], intelSubjectRecordsNext: null };
        const pickAll = () => { for (const id of ['r1', 'r2', 'r3']) fireEvent.click(document.querySelector(`[data-record-pick="${id}"]`) as HTMLElement); };
        const setAffiliation = async () => {
            const tools = screen.getByTestId('record-tools');
            fireEvent.click(within(tools).getByRole('button', { name: 'Set affiliation' }));
            fireEvent.change(within(tools).getByRole('textbox', { name: 'Affiliation (the org they belong to)' }), { target: { value: 'Nine-Tails Collective' } });
            fireEvent.click(within(tools).getByRole('button', { name: 'Set affiliation' }));
            await settle();
        };
        renderFile({ tab: 'record', canManage: true });
        await settle();
        // Three picked, the server wrote two: the toast says two, and one gone.
        pickAll();
        h.rpc.mockResolvedValue({ ids: ['r1', 'r2'] });
        await setAffiliation();
        expect(h.rpc).toHaveBeenCalledWith('intel:bulk_update_affiliation', { reportIds: ['r1', 'r2', 'r3'], affiliatedOrg: 'Nine-Tails Collective' });
        expect(h.addToast.mock.calls.at(-1)?.[0]).toBe('Affiliation set on 2 records (1 was no longer available)');
        // All three written: as before.
        pickAll();
        h.rpc.mockResolvedValue({ ids: ['r1', 'r2', 'r3'] });
        await setAffiliation();
        expect(h.addToast.mock.calls.at(-1)?.[0]).toBe('Affiliation set on 3 records');
        // The ONE 404: the gone words, the picks dropped, the file read again.
        pickAll();
        h.rpc.mockRejectedValue(Object.assign(new Error('That is no longer available.'), { code: 'RECORD_GONE', status: 404 }));
        const reads = h.calls.filter((q) => q.startsWith('intel_subject&') || q === 'intel_subject').length;
        await setAffiliation();
        expect(h.addToast.mock.calls.at(-1)?.[0]).toBe('Those records are no longer available.');
        expect(screen.queryByTestId('record-tools')).toBeNull();
        expect(h.calls.filter((q) => q.startsWith('intel_subject&') || q === 'intel_subject').length).toBeGreaterThan(reads);
        // Any other refusal keeps today's words and the picks.
        pickAll();
        h.rpc.mockRejectedValue(Object.assign(new Error('boom'), { status: 500 }));
        await setAffiliation();
        expect(h.addToast.mock.calls.at(-1)?.[0]).toBe("That didn't save");
        expect(screen.getByTestId('record-tools')).toHaveTextContent('3 selected');
        expect(h.addToast.mock.calls.at(-1)?.[3]).toMatchObject({ description: 'Nothing was changed. Try again.' });
        // An advisory about the reader, picked in a stale tab (lib/ownRecord.ts): the server's words, never "Try again".
        h.rpc.mockRejectedValue(Object.assign(new Error('Someone else must change an advisory about you.'), { code: 'ADVISORY_OWN', status: 403 }));
        await setAffiliation();
        expect(h.addToast.mock.calls.at(-1)?.[3]).toMatchObject({ description: 'Someone else must change an advisory about you.' });
    });

    it('The delete\'s ONE 404 (one pick went, the server deleted nothing) says nothing was deleted, never that the records are gone; it drops the picks and reads again', async () => {
        h.answers.intel_subject_records = { intelSubjectRecords: [record({ id: 'r1' }), record({ id: 'r2' }), record({ id: 'r3' })], intelSubjectRecordsNext: null };
        renderFile({ tab: 'record', canManage: true });
        await settle();
        for (const id of ['r1', 'r2', 'r3']) fireEvent.click(document.querySelector(`[data-record-pick="${id}"]`) as HTMLElement);
        expect(screen.getByTestId('record-tools')).toHaveTextContent('3 selected');
        h.confirm.mockResolvedValue(true);
        // bulkDelete reads every pick first (readableRecords): one missing refuses the whole delete with RECORD_GONE.
        h.rpc.mockRejectedValue(Object.assign(new Error('That record is no longer available.'), { code: 'RECORD_GONE', status: 404 }));
        const reads = h.calls.filter((q) => q.startsWith('intel_subject&') || q === 'intel_subject').length;
        fireEvent.click(within(screen.getByTestId('record-tools')).getByRole('button', { name: 'Delete' }));
        await settle();
        await settle();
        expect(h.rpc).toHaveBeenCalledWith('intel:bulk_delete_reports', { reportIds: ['r1', 'r2', 'r3'] });
        const last = h.addToast.mock.calls.at(-1) as unknown[] | undefined;
        expect(last?.[0]).toBe('One or more of those records is no longer available.');
        expect(last?.[0]).not.toBe('Those records are no longer available.');
        expect((last?.[3] as { description?: string; variant?: string } | undefined)).toMatchObject({ variant: 'error', description: 'Nothing was deleted.' });
        expect(screen.queryByTestId('record-tools')).toBeNull();
        expect(h.calls.filter((q) => q.startsWith('intel_subject&') || q === 'intel_subject').length).toBeGreaterThan(reads);
    });

    it('066: the tag tool counts the records the server changed, never the picks; an answer with no list names no number', async () => {
        h.answers.intel_subject_records = () => ({
            intelSubjectRecords: [record({ id: 'a' }), record({ id: 'b' }), record({ id: 'c' })],
            intelSubjectRecordsNext: null,
        });
        const addTags = async (answer: unknown) => {
            for (const id of ['a', 'b', 'c']) fireEvent.click(document.querySelector(`[data-record-pick="${id}"]`) as HTMLElement);
            const tools = screen.getByTestId('record-tools');
            expect(tools).toHaveTextContent('3 selected');
            fireEvent.click(within(tools).getByRole('button', { name: 'Add tags' }));
            fireEvent.change(within(tools).getByLabelText('Tags to add, separated by commas'), { target: { value: 'interdiction' } });
            h.rpc.mockResolvedValue(answer);
            fireEvent.click(within(tools).getByRole('button', { name: 'Add tags' }));
            await settle();
            expect(h.rpc).toHaveBeenCalledWith('intel:bulk_add_tags', { reportIds: ['a', 'b', 'c'], tags: ['interdiction'] });
        };
        const { unmount } = renderFile({ tab: 'record', canManage: true });
        await settle();
        // Record b was deleted meanwhile: the database changed two of the three picked.
        await addTags({ ids: ['a', 'c'] });
        expect(h.addToast).toHaveBeenCalledWith('Tags added to 2 records', expect.anything(), '', { variant: 'success' });
        expect(h.addToast).not.toHaveBeenCalledWith('Tags added to 3 records', expect.anything(), '', expect.anything());
        unmount();
        h.addToast.mockReset();
        const second = renderFile({ tab: 'record', canManage: true });
        await settle();
        await addTags({});
        expect(h.addToast).toHaveBeenCalledWith('Tags added', expect.anything(), '', { variant: 'success' });
        // No pick changed is the ONE 404 (066's answer through assertWroteRow): the gone words, as Set affiliation says them.
        second.unmount();
        h.addToast.mockReset();
        renderFile({ tab: 'record', canManage: true });
        await settle();
        for (const id of ['a', 'b', 'c']) fireEvent.click(document.querySelector(`[data-record-pick="${id}"]`) as HTMLElement);
        const tools = screen.getByTestId('record-tools');
        fireEvent.click(within(tools).getByRole('button', { name: 'Add tags' }));
        fireEvent.change(within(tools).getByLabelText('Tags to add, separated by commas'), { target: { value: 'interdiction' } });
        h.rpc.mockRejectedValue(Object.assign(new Error('That is no longer available.'), { code: 'RECORD_GONE', status: 404 }));
        fireEvent.click(within(tools).getByRole('button', { name: 'Add tags' }));
        await settle();
        expect(h.addToast.mock.calls.at(-1)?.[0]).toBe('Those records are no longer available.');
    });

    it('11-22: a record row shows the affiliation it carries, through the org\'s chip; a record without one shows none', async () => {
        h.answers.intel_subject_records = () => ({
            intelSubjectRecords: [record({ id: 'a', affiliatedOrg: 'Nine-Tails Collective' }), record({ id: 'b', affiliatedOrg: null })],
            intelSubjectRecordsNext: null,
        });
        renderFile({ tab: 'record' });
        await settle();
        const line = document.querySelector('[data-record-affiliation="a"]') as HTMLElement;
        expect(line).not.toBeNull();
        expect(line).toHaveTextContent('Nine-Tails Collective');
        expect(line.querySelector('[data-capture="name"]')).not.toBeNull();
        expect(document.querySelector('[data-record-affiliation="b"]')).toBeNull();
    });

    it('a withheld row dated between two record pages keeps its place: drawn once, on the page its date falls in', async () => {
        const at = (d: string) => `2026-10-${d}T12:00:00.000Z`;
        h.answers.intel_subject = { intelSubject: file({ withheld: [withheld({ at: at('07') })] }) };
        h.answers.intel_subject_records = (q: string) => (q.includes('before=c1')
            ? { intelSubjectRecords: [record({ id: 'c', occurredAt: at('05'), createdAt: at('05') })], intelSubjectRecordsNext: null }
            : { intelSubjectRecords: [record({ id: 'a', occurredAt: at('10'), createdAt: at('10') }), record({ id: 'b', occurredAt: at('08'), createdAt: at('08') })], intelSubjectRecordsNext: 'c1' });
        renderFile({ tab: 'record' });
        await settle();
        expect(screen.queryAllByTestId('record-withheld')).toHaveLength(0);
        fireEvent.click(screen.getByRole('button', { name: /Older/ }));
        await settle();
        expect(document.querySelector('[data-record="c"]')).not.toBeNull();
        expect(screen.queryAllByTestId('record-withheld')).toHaveLength(1);
    });

    it('Back from a later page of The record to The assessment names the newest record, never an older one and never "None yet"', async () => {
        const at = (d: string) => `2026-10-${d}T12:00:00.000Z`;
        h.answers.intel_subject = { intelSubject: file({ withheld: [], above: 0 }) };
        h.answers.intel_subject_records = (q: string) => (q.includes('before=c1')
            ? { intelSubjectRecords: [record({ id: 'c', kind: 'encounter', occurredAt: at('05'), createdAt: at('05') })], intelSubjectRecordsNext: null }
            : { intelSubjectRecords: [record({ id: 'a', kind: 'report', occurredAt: at('10'), createdAt: at('10') }), record({ id: 'b', occurredAt: at('08'), createdAt: at('08') })], intelSubjectRecordsNext: 'c1' });
        const onTab = vi.fn();
        const props = { id: SUBJ, onTab, onIndex: () => undefined, onTag: () => undefined, canWatch: true, canManage: false };
        const { rerender } = render(<SubjectFile {...props} tab="record" />);
        await settle();
        fireEvent.click(screen.getByRole('button', { name: /Older/ }));
        await settle();
        expect(document.querySelector('[data-record="c"]')).not.toBeNull();
        // The browser's Back: the address alone changes the tab, no click.
        rerender(<SubjectFile {...props} tab="assessment" />);
        await settle();
        // The assessment draws no record row: it names page 1's newest (a, a report), never page 2's (c, a sighting).
        expect(document.querySelector('[data-record]')).toBeNull();
        const newest = screen.getByTestId('subject-newest');
        expect(newest).toHaveTextContent(/Newest record\s*Report, /);
        expect(newest).not.toHaveTextContent('Sighting');
        expect(newest).not.toHaveTextContent('None yet');
        // The reference leads into The record (a history step, as a tab click is).
        fireEvent.click(screen.getByTestId('subject-open-record'));
        expect(onTab).toHaveBeenLastCalledWith('record');
    });

    it('the file\'s bar offers File report and Raise bulletin where the shell would, and Override with a reason to an officer', async () => {
        const onFile = vi.fn();
        const onBulletin = vi.fn();
        const { unmount } = renderFile();
        await settle();
        expect(screen.queryByTestId('subject-act-file')).toBeNull();
        expect(screen.queryByTestId('subject-act-bulletin')).toBeNull();
        expect(screen.queryByTestId('verdict-override')).toBeNull();
        unmount();
        renderFile({ onFile, onBulletin, override: { maxLevel: 3 } });
        await settle();
        fireEvent.click(screen.getByTestId('subject-act-file'));
        fireEvent.click(screen.getByTestId('subject-act-bulletin'));
        expect(onFile).toHaveBeenCalledTimes(1);
        expect(onBulletin).toHaveBeenCalledTimes(1);
        expect(onBulletin).toHaveBeenCalledWith({ id: SUBJ, kind: 'person', handle: 'DeadeyeDrayton' });
        fireEvent.click(screen.getByTestId('verdict-override'));
        expect(screen.getByTestId('override-dialog')).toBeInTheDocument();
    });

    it('advisories join the record tools\' delete only for intel:manage with warrant:manage, sent as advisoryIds', async () => {
        const advisory: IntelAdvisoryRow = { id: 'ad1', subject: null, handle: 'DeadeyeDrayton', severity: 'extreme', instruction: 'Do not engage single-ship.', reason: 'Four reports.', note: null, open: true, level: 0, markers: [], foreign: false, issuedBy: null, sourceLabel: null, createdAt: iso(86_400_000), reviewDueAt: null, closedAt: null, closedReason: null, closedBy: null, own: false };
        h.answers.intel_subject = { intelSubject: file({ advisories: [advisory] }) };
        const { unmount } = renderFile({ tab: 'record', canManage: true });
        await settle();
        expect(document.querySelector('[data-advisory-pick]')).toBeNull();
        unmount();
        renderFile({ tab: 'record', canManage: true, canDeleteAdvisories: true });
        await settle();
        fireEvent.click(document.querySelector('[data-advisory-pick="ad1"]') as HTMLElement);
        const tools = screen.getByTestId('record-tools');
        expect(tools).toHaveTextContent('1 selected');
        // Tags and the affiliation are a record's: not offered for an advisory alone.
        expect(within(tools).queryByRole('button', { name: 'Add tags' })).toBeNull();
        h.confirm.mockResolvedValue(true);
        h.rpc.mockResolvedValue({});
        fireEvent.click(within(tools).getByRole('button', { name: 'Delete' }));
        await settle();
        expect(h.rpc).toHaveBeenCalledWith('intel:bulk_delete_reports', { advisoryIds: ['ad1'] });
    });

    it('watching is the reader\'s own pin, written through intel:watch', async () => {
        h.rpc.mockResolvedValue({});
        renderFile();
        await settle();
        fireEvent.click(screen.getByTestId('subject-watch'));
        await settle();
        expect(h.rpc).toHaveBeenCalledWith('intel:watch', { subjectId: SUBJ });
        expect(screen.getByTestId('subject-watch')).toHaveTextContent('Watching');
    });

    // The deleted report window's edit and ToS report live on the file's record rows now.
    it("Edit is offered where intel:update_report takes it: the filer's own unverified record, or intel:manage on a report or encounter", async () => {
        h.answers.intel_subject_records = { intelSubjectRecords: [
            record({ id: 'mine', own: true, state: 'unverified' }),
            record({ id: 'mine-done', own: true, state: 'accepted' }),
            record({ id: 'theirs', state: 'unverified' }),
            record({ id: 'dec', kind: 'decision', own: true, state: 'unverified' }),
        ], intelSubjectRecordsNext: null };
        const edits = () => [...document.querySelectorAll('[data-record-edit]')].map((e) => e.getAttribute('data-record-edit'));
        const { unmount } = renderFile({ tab: 'record', canCreate: true });
        await settle();
        expect(edits()).toEqual(['mine']);
        unmount();
        // Without intel:create the server refuses the edit and the withdrawal, so neither is drawn.
        const { unmount: gone } = renderFile({ tab: 'record' });
        await settle();
        expect(edits()).toEqual([]);
        expect(document.querySelector('[data-record-withdraw]')).toBeNull();
        gone();
        // An officer's edit passes the same intel:create door first.
        const { unmount: bare } = renderFile({ tab: 'record', canManage: true });
        await settle();
        expect(edits()).toEqual([]);
        bare();
        renderFile({ tab: 'record', canManage: true, canCreate: true });
        await settle();
        expect(edits()).toEqual(['mine', 'mine-done', 'theirs']);
        expect(canEditRecord({ kind: 'bulletin', own: true, state: 'unverified' }, true)).toBe(false);
    });

    // 16.0.7: the app told a filer to withdraw on this file, and it had no such control.
    it("Withdraw is on the filer's own waiting report or sighting alone; it asks first, sends intel:withdraw_report and reads the file again", async () => {
        h.answers.intel_subject_records = { intelSubjectRecords: [
            record({ id: 'mine', own: true, state: 'unverified' }), record({ id: 'seen', kind: 'encounter', own: true, state: 'unverified' }),
            record({ id: 'mine-done', own: true, state: 'accepted' }), record({ id: 'theirs', state: 'unverified' }), record({ id: 'dec', kind: 'decision', own: true, state: 'unverified' }),
        ], intelSubjectRecordsNext: null };
        h.rpc.mockResolvedValue({ id: 'mine' });
        renderFile({ tab: 'record', canManage: true, canCreate: true });
        await settle();
        expect([...document.querySelectorAll('[data-record-withdraw]')].map((e) => e.getAttribute('data-record-withdraw'))).toEqual(['mine', 'seen']);
        h.confirm.mockResolvedValueOnce(false);
        fireEvent.click(document.querySelector('[data-record-withdraw="mine"]') as HTMLElement);
        await settle();
        expect(h.rpc).not.toHaveBeenCalled();
        h.confirm.mockResolvedValueOnce(true);
        const before = h.calls.length;
        fireEvent.click(document.querySelector('[data-record-withdraw="mine"]') as HTMLElement);
        await settle();
        expect(h.rpc).toHaveBeenCalledWith('intel:withdraw_report', { reportId: 'mine' });
        expect(h.calls.slice(before).some((q) => q.startsWith('intel_subject&'))).toBe(true);
    });

    it("a rejected record says the officer's reason, and evidence opens as a link", async () => {
        h.answers.intel_subject_records = { intelSubjectRecords: [
            record({ id: 'rr', state: 'rejected', rejectedReason: 'Same rumour as last week.', evidenceUrls: ['https://example.com/a'] }), record({ id: 'ok', state: 'accepted' }),
        ], intelSubjectRecordsNext: null };
        renderFile({ tab: 'record' });
        await settle();
        expect(document.querySelectorAll('[data-record-reason]')).toHaveLength(1);
        expect(document.querySelector('[data-record-reason="rr"]')).toHaveTextContent('Why it was rejected: Same rumour as last week.');
        expect(screen.getByRole('link', { name: /example\.com/ })).toHaveAttribute('href', 'https://example.com/a');
    });

    it("saving an edit sends intel:update_report with the record's id and only what changed, then reads the file again", async () => {
        h.answers.intel_subject_records = { intelSubjectRecords: [record({ id: 'mine', own: true, state: 'unverified' })], intelSubjectRecordsNext: null };
        h.rpc.mockResolvedValue({ id: 'mine' });
        renderFile({ tab: 'record', canCreate: true });
        await settle();
        fireEvent.click(document.querySelector('[data-record-edit="mine"]') as HTMLElement);
        const modal = screen.getByTestId('intel-edit-modal');
        // A filer is not offered an officer's tags or evidence links.
        expect(within(modal).queryByTestId('intel-edit-tags')).toBeNull();
        expect(within(modal).getByTestId('intel-edit-submit')).toBeDisabled();
        fireEvent.change(within(modal).getByTestId('intel-edit-what'), { target: { value: 'Two of them at the L1 marker, not one.' } });
        const before = h.calls.length;
        fireEvent.click(within(modal).getByTestId('intel-edit-submit'));
        await settle();
        expect(h.rpc).toHaveBeenCalledWith('intel:update_report', { reportId: 'mine', what: 'Two of them at the L1 marker, not one.' });
        expect(screen.queryByTestId('intel-edit-modal')).toBeNull();
        expect(h.calls.slice(before).some((q) => q.startsWith('intel_subject&'))).toBe(true);
    });

    it("an edit sends a place as a key or as words, never both, and an officer's tags and evidence only for intel:manage", () => {
        const r = record({ place: { key: 41, name: 'ARC-L1', path: 'Stanton › ARC-L1', text: null }, tags: ['interdiction'] });
        const same = { what: r.summary, place: { key: 41, name: 'Stanton › ARC-L1' }, when: toLocalDatetimeValue(r.occurredAt), sureness: r.sureness, tags: 'interdiction', evidence: '', affiliatedOrg: '' };
        expect(editPayload(r, same, true)).toEqual({});
        expect(editPayload(r, { ...same, place: { text: 'Behind the L1 marker' } }, false)).toEqual({ reportId: 'r1', placeKey: null, placeText: 'Behind the L1 marker' });
        expect(editPayload(r, { ...same, tags: 'interdiction, l1' }, false)).toEqual({});
        // The affiliation is the filer's to set too; emptied, it is cleared.
        expect(editPayload(r, { ...same, affiliatedOrg: ' Nine-Tails ' }, false)).toEqual({ reportId: 'r1', affiliatedOrg: 'Nine-Tails' });
        expect(editPayload({ ...r, affiliatedOrg: 'Nine-Tails' }, same, false)).toEqual({ reportId: 'r1', affiliatedOrg: null });
        expect(editPayload(r, { ...same, tags: 'interdiction, l1', evidence: 'https://example.com/a' }, true)).toEqual({ reportId: 'r1', tags: ['interdiction', 'l1'], evidenceUrls: ['https://example.com/a'] });
    });
});

describe('the verdict\'s working and the AI read', () => {
    it('a score withheld from the reader is said in words, never summed from the lines they can see', () => {
        render(<VerdictWorking assessment={checked({ score: null, clearsAll: false, computedAt: null })} when={(s) => s} clock={() => '02:41'} />);
        const total = document.querySelector('[data-verdict-total]') as HTMLElement;
        expect(total.textContent).toBe('=Hostile: the threshold is 6');
        expect(document.querySelector('[data-verdict-partial]')).toBeInTheDocument();
        cleanup();
        render(<VerdictWorking assessment={{ state: 'not_checked' }} when={(s) => s} clock={() => '02:41'} />);
        expect(document.querySelector('[data-verdict-working="not-checked"]')).toHaveTextContent('Not checked');
    });

    it('each line in words from its own facts (no id, no name)', () => {
        expect(lineWords({ kind: 'foreign', value: 1, level: 0, markers: [], reports: 2, sources: { trusted: 1, accepted: 0, review: 1 } }, (s) => s).text)
            .toBe('2 reports from partner sources (1 trusted, 1 on review, not counted)');
    });

    it('the AI read draws only what the server sent: nothing when it is absent', () => {
        const { container } = render(<AiRead read={null} when={(s) => s} />);
        expect(container).toBeEmptyDOMElement();
    });
});

describe('the peek (1d)', () => {
    it('reads the server\'s peek the first time it opens, and "Open the full file" is the last row\'s lead', async () => {
        render(
            <SubjectChipGateContext value={{ canOpen: true, open: () => undefined }}>
                <IntelSubjectChip subject={{ id: SUBJ, handle: 'DeadeyeDrayton', kind: 'person', standing: 'hostile' }} density="row" />
            </SubjectChipGateContext>,
        );
        expect(h.calls).toEqual([]);
        await act(async () => { screen.getByRole('link').focus(); });
        await waitFor(() => expect(document.querySelector('[data-peek-advisory]')).toHaveTextContent('Do not engage single-ship.'));
        expect(h.calls).toEqual([`intel_peek&id=${SUBJ}`]);
        const acts = document.querySelector('[data-peek-acts]') as HTMLElement;
        expect(acts.firstElementChild).toHaveTextContent('Open the full file');
    });

    // The Intelligence directions (vignette 01): the peek draws only what the one peek read returned for this reader. A
    // confidence withheld from them is not drawn (never "Not checked"), only the records they clear are counted, who filed
    // each comes from the read, the waiting one says so, and the marking band is the caller's to hand. Killed by drawing a
    // withheld confidence, or a waiting record as accepted.
    it('shows only what the reader clears: no withheld confidence, the records they clear, the waiting one said, the band only when handed', async () => {
        h.answers.intel_peek = { intelPeek: {
            subject: { id: SUBJ, kind: 'person', handle: 'DeadeyeDrayton' }, word: 'caution', confidence: null, records: 3, lastAt: iso(7_200_000), advisory: null,
            latest: [
                { id: 'r1', kind: 'sighting', summary: 'Seen at the pad.', at: iso(7_200_000), state: 'unverified', by: 'Arden' },
                { id: 'r2', kind: 'report', summary: 'Docked with three.', at: iso(9_000_000), state: 'accepted', by: null },
            ],
        } };
        render(
            <SubjectChipGateContext value={{ canOpen: true, open: () => undefined }}>
                <IntelSubjectChip subject={{ id: SUBJ, handle: 'DeadeyeDrayton', kind: 'person', standing: 'caution' }} density="row" marking="SECRET (MED)" />
            </SubjectChipGateContext>,
        );
        await act(async () => { screen.getByRole('link').focus(); });
        const peek = await screen.findByRole('group', { name: 'DeadeyeDrayton at a glance' });
        await waitFor(() => expect(peek.querySelector('[data-peek-record-waiting]')).not.toBeNull());
        expect(peek.querySelectorAll('[data-peek-record-waiting]')).toHaveLength(1);
        // The waiting one is the unverified sighting, never the accepted report.
        const rowOf = (text: string) => within(peek).getByText(text).parentElement as HTMLElement;
        expect(rowOf('Seen at the pad.').querySelector('[data-peek-record-waiting]')).not.toBeNull();
        expect(rowOf('Docked with three.').querySelector('[data-peek-record-waiting]')).toBeNull();
        expect(peek.querySelector('[data-peek-record-by]')).toHaveTextContent('Arden');
        expect(peek.querySelector('[data-confidence]')).toBeNull();
        expect(peek.textContent).not.toMatch(/Not checked/);
        expect(peek).toHaveTextContent('3 records');
        expect(peek).toHaveTextContent('1 more in the file');
        expect(peek.querySelector('[data-peek-marking]')).toHaveTextContent('SECRET (MED)');
        expect(peek.querySelector('[data-peek-advisory]')).toBeNull();
    });
});

describe('the model', () => {
    it('the landing is the watch board only when the org set it', () => {
        expect(landingOf({ defaultView: 'watch' })).toBe('watch');
        expect(landingOf({ defaultView: 'index' })).toBe('index');
        expect(landingOf(null)).toBe('index');
        expect(landingOf('watch')).toBe('index');
    });

    it('a count the server did not give is not counted, never 0', () => {
        expect(filteredTotal({ hostile: 2 }, ['hostile', 'caution'], false)).toBeNull();
        expect(filteredTotal({ hostile: 2, caution: 1 }, ['hostile', 'caution'], false)).toBe(3);
    });

    it('the chronology keeps a withheld row in its page\'s span, the older ones once the last page is reached', () => {
        const r = [record({ id: 'a', occurredAt: iso(1_000) }), record({ id: 'b', occurredAt: iso(10_000) })];
        const inside = withheld({ at: iso(5_000) });
        const older = withheld({ at: iso(50_000) });
        const mid = chronology(r, [inside, older], { upper: null, last: false });
        expect(mid.map((e) => e.kind)).toEqual(['record', 'withheld', 'record']);
        expect(chronology(r, [inside, older], { upper: null, last: true }).map((e) => e.kind)).toEqual(['record', 'withheld', 'record', 'withheld']);
    });

    it('a later page is bounded by the cursor it was read with: a withheld row between two pages is drawn on exactly one', () => {
        const at = (d: string) => `2026-10-${d}T00:00:00.000Z`;
        const page1 = [record({ id: 'a', occurredAt: at('10') }), record({ id: 'b', occurredAt: at('08') })];
        const page2 = [record({ id: 'c', occurredAt: at('05') })];
        const between = [withheld({ at: at('07') })];
        const drawn = (rows: IntelRecordRow[], o: { upper: string | null; last: boolean }) => chronology(rows, between, o).filter((e) => e.kind === 'withheld').length;
        expect(drawn(page1, { upper: null, last: false }) + drawn(page2, { upper: recordAt(page1[1]), last: true })).toBe(1);
        // On the boundary itself: page 1 keeps it, page 2 does not draw it again.
        const onEdge = [withheld({ at: at('08') })];
        expect(chronology(page1, onEdge, { upper: null, last: false }).filter((e) => e.kind === 'withheld')).toHaveLength(1);
        expect(chronology(page2, onEdge, { upper: recordAt(page1[1]), last: true }).filter((e) => e.kind === 'withheld')).toHaveLength(0);
    });
});
