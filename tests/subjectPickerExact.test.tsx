import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// The subject picker offers the EXACT handle, and a handle pasted as "@Name" is searched as "Name". The search is every
// handle containing the words, newest first, five shown: an older subject whose handle is exactly the words ("ace" behind
// thirty newer "…ace…" files) was never offered. When more pages hold matches, the exact row is looked up on its own
// (findSubjectRowByHandle, the MDT's walk) and put first; a failed lookup leaves the five as they are.
// =============================================================================

const h = vi.hoisted(() => ({
    search: new Map<string, unknown>(),
    pages: new Map<string, unknown>(),
    pageFails: false,
    asked: [] as string[],
    target: null as string | null,
}));

vi.mock('../components/views/intel/intelClient', () => ({
    readIntel: async (q: string) => {
        h.asked.push(q);
        if (!h.search.has(q)) throw new Error(`no read for ${q}`);
        return h.search.get(q);
    },
}));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (q: string) => {
            h.asked.push(q);
            if (h.pageFails || !h.pages.has(q)) throw new Error(`no page for ${q}`);
            const v = h.pages.get(q);
            return typeof v === 'function' ? (v as () => Promise<unknown>)() : v;
        },
    },
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ selectedDossierTarget: h.target, setSelectedDossierTarget: () => { h.target = null; } }) }));
vi.mock('../components/shared/ui/surface/SubjectChip', () => ({ default: ({ subject }: { subject: { handle: string } }) => <span data-testid="subject-chip">{subject.handle}</span> }));

import SubjectPicker from '../components/views/intel/file/SubjectPicker';
import type { SubjectPick } from '../components/views/intel/file/subjectPick';
import type { IntelIndexRow } from '../lib/intelReads';
import { useHandleOpen } from '../components/views/intel/shell/useHandleOpen';

const row = (id: string, handle: string): IntelIndexRow => ({
    id, kind: 'person', handle, word: null, confidence: null, clearsAll: false, records: 1, lastAt: null, openAdvisory: false, nextStepAt: null,
});
const crowd = (n: number) => Array.from({ length: n }, (_, i) => row(`n${i}`, `${['Sp', 'Gr', 'Tr', 'Br'][i % 4]}ace${i}`));
const indexPage = (rows: IntelIndexRow[], next: string | null) => ({ intelIndex: rows, intelIndexNext: next, intelIndexFigures: {}, intelIndexAbove: 0, intelIndexCounts: {} });

function Harness() {
    const [value, setValue] = React.useState<SubjectPick>({ picked: null, handle: '', kind: 'person' });
    return <SubjectPicker value={value} onChange={setValue} readsIndex testId="pick" />;
}

const offered = () => within(screen.getByTestId('pick-matches')).getAllByRole('button').map((b) => b.querySelector('span')?.textContent);

beforeEach(() => {
    h.search.clear();
    h.pages.clear();
    h.pageFails = false;
    h.asked = [];
    h.target = null;
});
afterEach(cleanup);

describe('the subject picker finds the exact handle and drops a pasted "@"', () => {
    it('an older "ace" behind thirty newer "…ace…" files is offered first', async () => {
        const newer = crowd(30);
        h.search.set('intel_index&q=ace&limit=25', indexPage(newer.slice(0, 25), 'c25'));
        h.pages.set('intel_index&limit=100&q=ace', indexPage([...newer, row('old', 'ace')], null));
        render(<Harness />);
        fireEvent.change(screen.getByTestId('pick-handle'), { target: { value: 'ace' } });
        await waitFor(() => expect(offered()[0]).toBe('ace'), { timeout: timeBudget(3000) });
        expect(offered()).toEqual(['ace', 'Space0', 'Grace1', 'Trace2', 'Brace3']);
    });

    it('with no exact handle on any page, the five newest as before', async () => {
        const newer = crowd(30);
        h.search.set('intel_index&q=ace&limit=25', indexPage(newer.slice(0, 25), 'c25'));
        h.pages.set('intel_index&limit=100&q=ace', indexPage(newer, null));
        render(<Harness />);
        fireEvent.change(screen.getByTestId('pick-handle'), { target: { value: 'ace' } });
        await waitFor(() => expect(h.asked).toContain('intel_index&limit=100&q=ace'), { timeout: timeBudget(3000) });
        await waitFor(() => expect(offered()).toEqual(['Space0', 'Grace1', 'Trace2', 'Brace3', 'Space4']), { timeout: timeBudget(3000) });
    });

    it('the exact lookup failing leaves the five as they are, with no "no match" claim', async () => {
        h.search.set('intel_index&q=ace&limit=25', indexPage(crowd(25), 'c25'));
        h.pageFails = true;
        render(<Harness />);
        fireEvent.change(screen.getByTestId('pick-handle'), { target: { value: 'ace' } });
        await waitFor(() => expect(h.asked).toContain('intel_index&limit=100&q=ace'), { timeout: timeBudget(3000) });
        await waitFor(() => expect(offered()).toEqual(['Space0', 'Grace1', 'Trace2', 'Brace3', 'Space4']), { timeout: timeBudget(3000) });
        expect(screen.queryByText(/Couldn't search/)).toBeNull();
    });

    it('an exact handle among the newest goes first without a second read; a short answer is not walked', async () => {
        h.search.set('intel_index&q=ace&limit=25', indexPage([...crowd(3), row('old', 'ACE')], null));
        render(<Harness />);
        fireEvent.change(screen.getByTestId('pick-handle'), { target: { value: 'ace' } });
        await waitFor(() => expect(offered()[0]).toBe('ACE'), { timeout: timeBudget(3000) });
        expect(h.asked.filter((q) => q.startsWith('intel_index&limit=100'))).toEqual([]);
    });

    it('"@ace" searches for "ace" and finds the row "ace"; "ace" as typed searches the same', async () => {
        h.search.set('intel_index&q=ace&limit=25', indexPage([row('old', 'ace')], null));
        render(<Harness />);
        fireEvent.change(screen.getByTestId('pick-handle'), { target: { value: '@ace' } });
        await waitFor(() => expect(offered()).toEqual(['ace']), { timeout: timeBudget(3000) });
        expect(h.asked).toEqual(['intel_index&q=ace&limit=25']);
    });

    // The server keeps a pasted "@", so a subject may be on file as "@ace".
    it('a subject on file as "@ace" is offered first for "@ace" and for "ace"', async () => {
        h.search.set('intel_index&q=ace&limit=25', indexPage([...crowd(3), row('at', '@ace')], null));
        render(<Harness />);
        fireEvent.change(screen.getByTestId('pick-handle'), { target: { value: '@ace' } });
        await waitFor(() => expect(offered()[0]).toBe('@ace'), { timeout: timeBudget(3000) });
        cleanup();
        render(<Harness />);
        fireEvent.change(screen.getByTestId('pick-handle'), { target: { value: 'ace' } });
        await waitFor(() => expect(offered()[0]).toBe('@ace'), { timeout: timeBudget(3000) });
    });

    it('with "ace" newest and "@ace" on a later page, "@ace" walks on and offers "@ace" first', async () => {
        const newer = [row('plain', 'ace'), ...crowd(24)];
        h.search.set('intel_index&q=ace&limit=25', indexPage(newer, 'c25'));
        h.pages.set('intel_index&limit=100&q=ace', indexPage([...newer, row('at', '@ace')], null));
        render(<Harness />);
        fireEvent.change(screen.getByTestId('pick-handle'), { target: { value: '@ace' } });
        await waitFor(() => expect(offered()[0]).toBe('@ace'), { timeout: timeBudget(3000) });
        expect(offered().slice(0, 2)).toEqual(['@ace', 'ace']);
    });
});

// The walk stops when the words change, starts only once they settle, and a late row moves nothing in hand.
describe('the exact handle walk is bounded and lands without moving what is in hand', () => {
    const held = () => {
        let release: (v: unknown) => void = () => undefined;
        const answer = new Promise((r) => { release = r; });
        return { answer: () => answer, release: (v: unknown) => release(v) };
    };

    it('"ac" then "ace": the walk for "ac" stops after the page in flight', async () => {
        const newer = crowd(30);
        const first = held();
        h.search.set('intel_index&q=ac&limit=25', indexPage(newer.slice(0, 25), 'c25'));
        h.search.set('intel_index&q=ace&limit=25', indexPage(newer.slice(0, 3), null));
        h.pages.set('intel_index&limit=100&q=ac', first.answer);
        h.pages.set('intel_index&limit=100&q=ac&after=p2', indexPage([], null));
        render(<Harness />);
        fireEvent.change(screen.getByTestId('pick-handle'), { target: { value: 'ac' } });
        await waitFor(() => expect(h.asked).toContain('intel_index&limit=100&q=ac'), { timeout: timeBudget(3000) });
        fireEvent.change(screen.getByTestId('pick-handle'), { target: { value: 'ace' } });
        await waitFor(() => expect(h.asked).toContain('intel_index&q=ace&limit=25'), { timeout: timeBudget(3000) });
        first.release(indexPage(crowd(100), 'p2'));
        await new Promise((r) => { setTimeout(r, 300); });
        expect(h.asked).not.toContain('intel_index&limit=100&q=ac&after=p2');
    });

    it('the walked row arriving while the fifth row has focus: focus stays on it, and the rows above it keep their places', async () => {
        const newer = crowd(30);
        const page = held();
        h.search.set('intel_index&q=ace&limit=25', indexPage(newer.slice(0, 25), 'c25'));
        h.pages.set('intel_index&limit=100&q=ace', page.answer);
        render(<Harness />);
        fireEvent.change(screen.getByTestId('pick-handle'), { target: { value: 'ace' } });
        await waitFor(() => expect(h.asked).toContain('intel_index&limit=100&q=ace'), { timeout: timeBudget(3000) });
        expect(offered()).toEqual(['Space0', 'Grace1', 'Trace2', 'Brace3', 'Space4']);
        const fifth = within(screen.getByTestId('pick-matches')).getAllByRole('button')[4];
        fifth.focus();
        page.release(indexPage([...newer, row('old', 'ace')], null));
        await waitFor(() => expect(offered()).toContain('ace'), { timeout: timeBudget(3000) });
        expect(document.activeElement).toBe(fifth);
        expect(fifth.isConnected).toBe(true);
        expect(offered().slice(0, 5)).toEqual(['Space0', 'Grace1', 'Trace2', 'Brace3', 'Space4']);
    });

    it('onMissing for "@Name" searches "Name"', async () => {
        h.pages.set('intel_index&limit=100&q=Name', indexPage([], null));
        const onMissing = vi.fn();
        h.target = '@Name';
        function Opener() {
            useHandleOpen({ enabled: true, onFound: () => undefined, onMissing, onFailed: () => undefined });
            return null;
        }
        render(<Opener />);
        await waitFor(() => expect(onMissing).toHaveBeenCalledWith('Name'), { timeout: timeBudget(3000) });
    });
});

// rel-screen (release list, Screen): the picker shows five suggestions from a search's first page of 25 (ranked by word, then
// last contact, so never "the newest"). When the answer held more matches than it shows (a page past five, or a further page),
// it says not every match is shown.
describe('more matches than the picker shows are said, never read as every match', () => {
    it('a full page with a further one says not every match is shown', async () => {
        h.search.set('intel_index&q=ace&limit=25', indexPage(crowd(25), 'c25'));
        h.pages.set('intel_index&limit=100&q=ace', indexPage(crowd(30), null));
        render(<Harness />);
        fireEvent.change(screen.getByTestId('pick-handle'), { target: { value: 'ace' } });
        await waitFor(() => expect(offered()).toHaveLength(5), { timeout: timeBudget(3000) });
        expect(screen.getByTestId('pick-more')).toHaveTextContent('Not every match is shown. Type more to narrow them.');
        expect(screen.getByTestId('pick-more')).not.toHaveTextContent(/newest/i);
    });

    it('six matches on one page (one more than shown) say so too', async () => {
        h.search.set('intel_index&q=ace&limit=25', indexPage(crowd(6), null));
        render(<Harness />);
        fireEvent.change(screen.getByTestId('pick-handle'), { target: { value: 'ace' } });
        await waitFor(() => expect(offered()).toHaveLength(5), { timeout: timeBudget(3000) });
        expect(screen.getByTestId('pick-more')).toBeInTheDocument();
    });

    it('a further page with five or fewer on this one says so', async () => {
        h.search.set('intel_index&q=ace&limit=25', indexPage(crowd(4), 'c4'));
        h.pages.set('intel_index&limit=100&q=ace', indexPage(crowd(4), null));
        render(<Harness />);
        fireEvent.change(screen.getByTestId('pick-handle'), { target: { value: 'ace' } });
        await waitFor(() => expect(offered()).toHaveLength(4), { timeout: timeBudget(3000) });
        expect(screen.getByTestId('pick-more')).toBeInTheDocument();
    });

    it('every match shown (five, no further page) claims nothing more', async () => {
        h.search.set('intel_index&q=ace&limit=25', indexPage(crowd(5), null));
        render(<Harness />);
        fireEvent.change(screen.getByTestId('pick-handle'), { target: { value: 'ace' } });
        await waitFor(() => expect(offered()).toHaveLength(5), { timeout: timeBudget(3000) });
        expect(screen.queryByTestId('pick-more')).toBeNull();
    });
});
