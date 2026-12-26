import React, { useState } from 'react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import { useSentWords } from '../components/shared/ui/surface/useSentWords';
import { PRESS_AGAIN_MS, usePressedAgain } from '../components/shared/ui/surface/usePressedAgain';

// =============================================================================
// A member's own words in a list (useSentWords); drawn from the press, once, over the list's read; the control is held for
// the send alone; a refusal takes the line back and its words come home; a second send never takes the first's line. And a
// press that lands on a control that stands where another just stood (usePressedAgain).
// =============================================================================

interface Row { id: number; mine: boolean; words: string }
const gate = () => { let yes: (v?: unknown) => void = () => undefined; let no: (e: Error) => void = () => undefined; const p = new Promise<unknown>((a, b) => { yes = a; no = b; }); return { p, yes, no }; };

let sends: Array<{ words: string; yes: (v?: unknown) => void; no: (e: Error) => void }> = [];
let land: (rows: Row[]) => void = () => undefined;
let said: Array<string | null> = [];
const reads = vi.fn();

function List() {
    const [rows, setRows] = useState<Row[]>([]);
    React.useLayoutEffect(() => { land = setRows; }, []);
    const [draft, setDraft] = useState('');
    const own = React.useMemo(() => rows.filter((r) => r.mine).map((r) => r.words), [rows]);
    const post = useSentWords({
        slice: rows, own,
        send: (words) => { const g = gate(); sends.push({ words, ...g }); return g.p; },
        reconcile: reads,
        fallback: 'Try again.',
    });
    return (
        <div>
            <ul>{rows.map((r) => <li key={r.id}>{r.words}</li>)}{post.sent.map((s) => <li key={s.key} data-sending={s.taken ? 'taken' : 'out'}>{s.words}</li>)}</ul>
            <input aria-label="draft" value={draft} onChange={(e) => setDraft(e.target.value)} />
            <button type="button" data-busy={post.busy} onClick={() => { void post.say(draft).then((w) => said.push(w)); }}>Post</button>
        </div>
    );
}
const lines = () => screen.queryAllByRole('listitem').map((l) => `${l.textContent}${l.getAttribute('data-sending') ? `:${l.getAttribute('data-sending')}` : ''}`);
const press = (words: string) => { fireEvent.change(screen.getByLabelText('draft'), { target: { value: words } }); fireEvent.click(screen.getByRole('button', { name: 'Post' })); };
/** The send goes one turn of the queue after the press. */
const flush = () => act(async () => undefined);
const busy = () => screen.getByRole('button', { name: 'Post' }).getAttribute('data-busy');

beforeEach(() => { sends = []; said = []; reads.mockReset(); });
afterEach(cleanup);

describe('useSentWords', () => {
    it('the line stands from the press, through any read that does not hold it, until the first read after the answer', async () => {
        render(<List />);
        press('Fuel low');
        expect(lines()).toEqual(['Fuel low:out']);
        expect(busy()).toBe('true');
        await flush();
        // Another member's post lands while it is out: the line stays.
        act(() => land([{ id: 1, mine: false, words: 'Hello' }]));
        expect(lines()).toEqual(['Hello', 'Fuel low:out']);
        await act(async () => { sends[0].yes({}); });
        // The answer frees the control and begins the list's read; the line is taken, and still stands.
        expect(busy()).toBe('false');
        expect(reads).toHaveBeenCalledTimes(1);
        expect(lines()).toEqual(['Hello', 'Fuel low:taken']);
        act(() => land([{ id: 1, mine: false, words: 'Hello' }, { id: 2, mine: true, words: 'Fuel low' }]));
        expect(lines()).toEqual(['Hello', 'Fuel low']);
        expect(said).toEqual([null]);
    });

    it('a read that shows it before the answer draws it once', async () => {
        render(<List />);
        act(() => land([{ id: 1, mine: true, words: 'Fuel low' }]));
        press('Fuel low');
        expect(lines()).toEqual(['Fuel low', 'Fuel low:out']);
        await flush();
        act(() => land([{ id: 1, mine: true, words: 'Fuel low' }, { id: 2, mine: true, words: 'Fuel low' }]));
        expect(lines()).toEqual(['Fuel low', 'Fuel low']);
        // Someone else saying the same words is not this line.
        act(() => land([{ id: 1, mine: true, words: 'Fuel low' }, { id: 3, mine: false, words: 'Fuel low' }]));
        expect(lines()).toEqual(['Fuel low', 'Fuel low', 'Fuel low:out']);
        await act(async () => { sends[0].yes({}); });
    });

    it('a refusal takes the line away, gives its words back and begins a read', async () => {
        render(<List />);
        press('Fuel low');
        await flush();
        await act(async () => { sends[0].no(new Error('This thread is closed.')); });
        expect(lines()).toEqual([]);
        expect(said).toEqual(['This thread is closed.']);
        expect(busy()).toBe('false');
        expect(reads).toHaveBeenCalledTimes(1);
    });

    it('a press while one is out sends nothing; one after the answer never takes the first line away, the same words included', async () => {
        render(<List />);
        press('One');
        press('Two');
        await flush();
        expect(sends.map((s) => s.words)).toEqual(['One']);
        await act(async () => { sends[0].yes({}); });
        press('One');
        await flush();
        expect(sends.map((s) => s.words)).toEqual(['One', 'One']);
        expect(lines()).toEqual(['One:taken', 'One:out']);
        // The first's read lands: it is served, the second still stands.
        act(() => land([{ id: 1, mine: true, words: 'One' }]));
        expect(lines()).toEqual(['One', 'One:out']);
        await act(async () => { sends[1].yes({}); });
        act(() => land([{ id: 1, mine: true, words: 'One' }, { id: 2, mine: true, words: 'One' }]));
        expect(lines()).toEqual(['One', 'One']);
    });
});

describe('usePressedAgain', () => {
    beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(Date.parse('2026-11-25T10:00:00Z')); });
    afterEach(() => { vi.useRealTimers(); });

    it('a press on a key inside half a second of the last is that press again; another key, and a later press, are not', () => {
        let ask: (k: string, take?: boolean) => boolean = () => true;
        const Probe = () => { const again = usePressedAgain(); React.useLayoutEffect(() => { ask = again; }, [again]); return null; };
        render(<Probe />);
        expect(ask('a')).toBe(false);
        expect(ask('a')).toBe(true);
        expect(ask('b')).toBe(false);
        // Asked without being a press of its own.
        expect(ask('c', false)).toBe(false);
        expect(ask('c')).toBe(false);
        expect(ask('c', false)).toBe(true);
        vi.setSystemTime(Date.now() + PRESS_AGAIN_MS - 1);
        expect(ask('a')).toBe(true);
        vi.setSystemTime(Date.now() + 1);
        expect(ask('a')).toBe(false);
    });
});
