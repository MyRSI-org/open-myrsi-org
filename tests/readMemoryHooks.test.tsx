import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { READ_MEMORY_MS } from '../lib/readMemory';

// Going back to a page: the three read hooks under the memory. A page that mounts again opens on the last accepted answer, says
// it is remembered, and its read still goes; what the read brings (an answer, a failure, nothing) is all that stands after it.

const h = vi.hoisted(() => ({ subset: vi.fn() }));
vi.mock('../services/apiService', () => ({ default: { getStateSubset: h.subset } }));

const { useRead } = await import('../components/views/logistics/useRead');
const { useFleetRead, FLEET_UPDATE_EVENT } = await import('../components/views/fleet/useFleetRead');
const { useCursorPages } = await import('../components/shared/ui/surface/useCursorPages');
const { createReadMemory } = await import('../lib/readMemory');
const { ReadMemoryContext } = await import('../hooks/useReadMemory');
type Memory = ReturnType<typeof createReadMemory>;

/** A read the test answers by hand. */
function reads<T>() {
    const out: Array<{ yes: (v: T) => Promise<void>; no: (e?: unknown) => Promise<void>; arg: unknown }> = [];
    const fn = (arg?: unknown) => new Promise<T>((resolve, reject) => {
        out.push({
            arg,
            yes: async (v) => { await act(async () => { resolve(v); await Promise.resolve(); }); },
            no: async (e) => { await act(async () => { reject(e ?? Object.assign(new Error('no'), { status: 500 })); await Promise.resolve(); }); },
        });
    });
    return { out, fn, last: () => out[out.length - 1] };
}
const settle = () => act(async () => { for (let i = 0; i < 4; i++) await Promise.resolve(); });

let memory: Memory;
let scope: string | null;
let staff: boolean;
beforeEach(() => {
    memory = createReadMemory();
    memory.live(true);
    scope = 'me';
    staff = true;
    h.subset.mockReset();
});
afterEach(cleanup);
const under = (page: React.ReactNode) => <ReadMemoryContext value={{ memory, scope, staff }}>{page}</ReadMemoryContext>;
const said = () => screen.getByTestId('said').textContent;
/** What empties the memory while a page draws a remembered answer, by the query it draws. */
const FORGOTTEN = {
    fleet_berths: { signal: 'fleet_update', action: 'fleet:retire_hull', other: 'academy_update' },
    logistics_short: { signal: 'qm:inventory_update', action: 'qm:issue_direct', other: 'academy_update' },
    academy_courses: { signal: 'academy_update', action: 'academy:approve_course', other: 'fleet_update' },
} as const;
const forgettings = (query: keyof typeof FORGOTTEN): Array<[string, (m: Memory) => void]> => [
    ['its own signal', (m) => m.heard(FORGOTTEN[query].signal)],
    ['a member changed', (m) => m.heard('user_update')],
    ['the modules changed', (m) => m.heard('features_update')],
    ['this member\'s own act', (m) => m.acted(FORGOTTEN[query].action)],
    ['another read answered 403', (m) => m.failed(m.began('me', { query: 'eam_log' }), { status: 403 })],
    ['the memory emptied (a sign-out, a ban, a closed platform, a stream that came back)', (m) => m.clear()],
];
/** Five minutes and a little pass, and the timers that were due fire. */
const aged = () => act(async () => { await vi.advanceTimersByTimeAsync(READ_MEMORY_MS + 1_000); });

// ── useRead ────────────────────────────────────────────────────────────────────────────────────

type Short = { rows: Array<{ refId: number }> };
const kit = reads<Short>();
const Panel: React.FC<{ ask?: boolean; enabled?: boolean; reading?: ReturnType<typeof reads<Short>> }> = ({ ask = true, enabled = true, reading = kit }) => {
    const { state, reload } = useRead<Short>(() => reading.fn(), enabled, '', ask ? { query: 'logistics_short', params: 'kit' } : null);
    return (
        <div>
            <p data-testid="said">{state.status === 'ok' ? `${state.data.rows.map((r) => r.refId).join(',')}${state.remembered ? ' remembered' : ''}` : state.status}</p>
            <button type="button" onClick={reload}>again</button>
        </div>
    );
};

describe('useRead', () => {
    beforeEach(() => { kit.out.length = 0; });

    const first = async () => {
        const page = render(under(<Panel />));
        expect(said()).toBe('loading');
        await kit.last().yes({ rows: [{ refId: 1 }] });
        expect(said()).toBe('1');
        page.unmount();
    };

    it('opens on the last answer, its read still sent, and the read\'s answer replaces it', async () => {
        await first();
        render(under(<Panel />));
        expect(said()).toBe('1 remembered');
        await settle();
        expect(kit.out).toHaveLength(2);
        await kit.last().yes({ rows: [{ refId: 2 }] });
        expect(said()).toBe('2');
    });

    it('a read that fails is Unavailable, and nothing remembered is drawn after it', async () => {
        await first();
        const back = render(under(<Panel />));
        await settle();
        await kit.last().no();
        expect(said()).toBe('unavailable');
        back.unmount();
        render(under(<Panel />));
        expect(said()).toBe('loading');
    });

    it('an answer with nothing in it draws as loading when the page comes back', async () => {
        await first();
        const back = render(under(<Panel />));
        await settle();
        await kit.last().yes({ rows: [] });
        expect(said()).toBe('');
        back.unmount();
        render(under(<Panel />));
        expect(said()).toBe('loading');
    });

    it('a read that names no query, and any read outside the provider, open on nothing', async () => {
        await first();
        const plain = render(under(<Panel ask={false} />));
        expect(said()).toBe('loading');
        plain.unmount();
        render(<Panel />);
        expect(said()).toBe('loading');
    });

    it('a viewer whose stream does not carry the staff signals (a Client) keeps nothing and opens on nothing; the read still goes', async () => {
        staff = false;
        const page = render(under(<Panel />));
        await kit.last().yes({ rows: [{ refId: 1 }] });
        expect(said()).toBe('1');
        page.unmount();
        expect(memory.size()).toBe(0);
        staff = true;
        await first();
        staff = false;
        render(under(<Panel />));
        expect(said()).toBe('loading');
        await settle();
        expect(kit.out).toHaveLength(3);
    });

    it('a panel the viewer cannot see opens on nothing and reads nothing', async () => {
        await first();
        render(under(<Panel enabled={false} />));
        await settle();
        expect(said()).toBe('loading');
        expect(kit.out).toHaveLength(1);
    });

    it('under another scope it opens on nothing', async () => {
        await first();
        scope = 'me, another role';
        render(under(<Panel />));
        expect(said()).toBe('loading');
    });

    it('a scope that changes while it is on screen takes it off, and the read that is out stands', async () => {
        await first();
        const back = render(under(<Panel />));
        expect(said()).toBe('1 remembered');
        scope = 'me, another role';
        back.rerender(under(<Panel />));
        expect(said()).toBe('loading');
        await settle();
        await kit.last().yes({ rows: [{ refId: 3 }] });
        expect(said()).toBe('3');
        // It began under the old scope: nothing of it is kept, for either.
        expect(memory.recall('me', { query: 'logistics_short', params: 'kit' })?.data).toEqual({ rows: [{ refId: 1 }] });
        expect(memory.recall(scope, { query: 'logistics_short', params: 'kit' })).toBeNull();
    });

    it.each(forgettings('logistics_short'))('%s takes the remembered answer off the screen, and the read that is out stands', async (_what, forget) => {
        await first();
        render(under(<Panel />));
        expect(said()).toBe('1 remembered');
        await settle();
        act(() => memory.heard(FORGOTTEN.logistics_short.other));
        expect(said()).toBe('1 remembered');
        act(() => forget(memory));
        expect(said()).toBe('loading');
        await kit.last().yes({ rows: [{ refId: 4 }] });
        expect(said()).toBe('4');
        act(() => forget(memory));
        expect(said()).toBe('4');
    });

    it('five minutes take it off the screen, its read still out', async () => {
        vi.useFakeTimers();
        try {
            await first();
            render(under(<Panel />));
            expect(said()).toBe('1 remembered');
            await aged();
            expect(said()).toBe('loading');
        } finally { vi.useRealTimers(); }
    });

    it('a scope out and back, its read still out, draws nothing again', async () => {
        await first();
        const back = render(under(<Panel />));
        expect(said()).toBe('1 remembered');
        for (const next of ['me, another role', 'me']) {
            scope = next;
            act(() => memory.enter(next));
            back.rerender(under(<Panel />));
            expect(said()).toBe('loading');
        }
    });

    it('a reload keeps the fresh answer on screen unmarked, as it did', async () => {
        render(under(<Panel />));
        await kit.last().yes({ rows: [{ refId: 1 }] });
        fireEvent.click(screen.getByText('again'));
        expect(said()).toBe('1');
        await settle();
        expect(kit.out).toHaveLength(2);
    });

    it.each([403, 404, 500])('a %s that lands after the page was left: what it refused is not drawn on the way back', async (status) => {
        await first();
        const back = render(under(<Panel />));
        await settle();
        back.unmount();
        await kit.last().no(Object.assign(new Error('no'), { status }));
        render(under(<Panel />));
        expect(said()).toBe('loading');
    });

    it('an answer that lands after the page was left is not kept', async () => {
        await first();
        const back = render(under(<Panel />));
        await settle();
        back.unmount();
        await kit.last().yes({ rows: [{ refId: 5 }] });
        expect(memory.recall('me', { query: 'logistics_short', params: 'kit' })?.data).toEqual({ rows: [{ refId: 1 }] });
    });

    it('a signal that came while the page was away: it opens on nothing', async () => {
        await first();
        memory.heard('qm:inventory_update');
        render(under(<Panel />));
        expect(said()).toBe('loading');
    });
});

// ── useFleetRead ───────────────────────────────────────────────────────────────────────────────

const OK = { status: 'ok' } as const;
const berths = (id: number) => ({ berths: { ...OK, rows: [{ id }] }, unplaced: { ...OK, count: 0 } });
const landed = (raw: unknown) => (raw && typeof raw === 'object' ? raw as ReturnType<typeof berths> : null);
const Fleet: React.FC<{ query?: string; remember?: boolean }> = ({ query = 'fleet_berths', remember = true }) => {
    const { state } = useFleetRead(query, landed, undefined, remember);
    return <p data-testid="said">{state.status === 'ok' ? `${state.data.berths.rows[0].id}${state.remembered ? ' remembered' : ''}` : state.status}</p>;
};

describe('useFleetRead', () => {
    let fleet: ReturnType<typeof reads<unknown>>;
    beforeEach(() => {
        fleet = reads<unknown>();
        h.subset.mockImplementation(fleet.fn);
    });
    const first = async (query?: string) => {
        const page = render(under(<Fleet query={query} />));
        await settle();
        await fleet.last().yes(berths(1));
        expect(said()).toBe('1');
        page.unmount();
    };

    it('opens on the subset\'s last answer, reads it again, and the answer replaces it', async () => {
        await first();
        render(under(<Fleet />));
        expect(said()).toBe('1 remembered');
        await settle();
        expect(fleet.out).toHaveLength(2);
        await fleet.last().yes(berths(2));
        expect(said()).toBe('2');
    });

    it('a subset not ruled in (the hull\'s record) opens on nothing', async () => {
        await first('fleet_hull&id=7');
        render(under(<Fleet query="fleet_hull&id=7" />));
        expect(said()).toBe('loading');
        expect(memory.size()).toBe(0);
    });

    it('a screen that draws no mark never opens on it; its answer is kept for one that does, its refusal forgets it', async () => {
        const dialog = render(under(<Fleet remember={false} />));
        await settle();
        await fleet.last().yes(berths(4));
        dialog.unmount();
        const list = render(under(<Fleet />));
        expect(said()).toBe('4 remembered');
        list.unmount();
        const again = render(under(<Fleet remember={false} />));
        expect(said()).toBe('loading');
        await settle();
        await fleet.last().no(Object.assign(new Error('no'), { status: 403 }));
        again.unmount();
        render(under(<Fleet />));
        expect(said()).toBe('loading');
    });

    it.each([
        ['a 404', () => Object.assign(new Error('no'), { status: 404 }), 'missing'],
        ['a 500', () => Object.assign(new Error('no'), { status: 500 }), 'unavailable'],
    ])('%s is drawn as it was, and the answer is gone', async (_what, failure, word) => {
        await first();
        const back = render(under(<Fleet />));
        await settle();
        await fleet.last().no(failure());
        expect(said()).toBe(word);
        back.unmount();
        render(under(<Fleet />));
        expect(said()).toBe('loading');
    });

    it.each([403, 404, 500])('a %s that lands after the page was left: what it refused is not drawn on the way back', async (status) => {
        await first();
        const back = render(under(<Fleet />));
        await settle();
        back.unmount();
        await fleet.last().no(Object.assign(new Error('no'), { status }));
        render(under(<Fleet />));
        expect(said()).toBe('loading');
    });

    it('an answer the page refuses that lands after it was left takes the remembered one too', async () => {
        await first();
        const back = render(under(<Fleet />));
        await settle();
        back.unmount();
        await fleet.last().yes(null);
        render(under(<Fleet />));
        expect(said()).toBe('loading');
    });

    it('an answer the page refuses is Unavailable and takes the remembered one with it', async () => {
        await first();
        const back = render(under(<Fleet />));
        await settle();
        await fleet.last().yes(null);
        expect(said()).toBe('unavailable');
        back.unmount();
        render(under(<Fleet />));
        expect(said()).toBe('loading');
    });

    it('its own signal while it is on screen takes it off and reads again; the superseded read keeps nothing', async () => {
        await first();
        render(under(<Fleet />));
        await settle();
        const superseded = fleet.last();
        act(() => memory.heard('fleet_update'));
        expect(said()).toBe('loading');
        await act(async () => { window.dispatchEvent(new CustomEvent(FLEET_UPDATE_EVENT, { detail: {} })); });
        await settle();
        expect(fleet.out).toHaveLength(3);
        await superseded.yes(berths(8));
        expect(said()).toBe('loading');
        expect(memory.size()).toBe(0);
        await fleet.last().yes(berths(9));
        expect(said()).toBe('9');
    });

    it.each(forgettings('fleet_berths'))('%s takes the remembered answer off the screen, and the read that is out stands', async (_what, forget) => {
        await first();
        render(under(<Fleet />));
        await settle();
        act(() => memory.heard(FORGOTTEN.fleet_berths.other));
        expect(said()).toBe('1 remembered');
        act(() => forget(memory));
        expect(said()).toBe('loading');
        await fleet.last().yes(berths(4));
        expect(said()).toBe('4');
        act(() => forget(memory));
        expect(said()).toBe('4');
    });

    it('what is forgotten while the page is still committing (an act sent as the last page closes) is never left on screen', async () => {
        await first();
        const Closing: React.FC = () => {
            React.useLayoutEffect(() => { memory.acted('fleet:update_hull'); }, []);
            return null;
        };
        render(under(<><Fleet /><Closing /></>));
        expect(said()).toBe('loading');
    });

    it('a re-read that failed after a newer one began takes it off the screen: nothing remembered is drawn after a failed read', async () => {
        await first();
        render(under(<Fleet />));
        await settle();
        const overtaken = fleet.last();
        await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
        await settle();
        expect(fleet.out).toHaveLength(3);
        expect(said()).toBe('1 remembered');
        await overtaken.no();
        expect(said()).toBe('loading');
        await fleet.last().yes(berths(6));
        expect(said()).toBe('6');
        expect(memory.recall('me', { query: 'fleet_berths' })?.data).toEqual(berths(6));
    });

    it('five minutes take it off the screen, its read still out', async () => {
        vi.useFakeTimers();
        try {
            await first();
            render(under(<Fleet />));
            expect(said()).toBe('1 remembered');
            await aged();
            expect(said()).toBe('loading');
        } finally { vi.useRealTimers(); }
    });
});

// ── useCursorPages ─────────────────────────────────────────────────────────────────────────────

type Page = { rows: Array<{ id: string }>; next: string | null };
let list: ReturnType<typeof reads<Page>>;
const List: React.FC<{ filter?: string; ask?: boolean }> = ({ filter = 'all', ask = true }) => {
    const pages = useCursorPages<{ id: string }, string>(list.fn as (c: string | null) => Promise<Page>, filter, ask ? { query: 'academy_courses', params: filter } : null);
    return (
        <div>
            <p data-testid="said">{`${pages.status} ${pages.rows.map((r) => r.id).join(',')}${pages.remembered ? ' remembered' : ''} p${pages.page}`}</p>
            <button type="button" onClick={pages.older}>older</button>
            <button type="button" onClick={pages.newer}>newer</button>
            <button type="button" onClick={() => pages.refresh()}>refresh</button>
            <button type="button" onClick={pages.reload}>reload</button>
        </div>
    );
};
const press = (name: string) => fireEvent.click(screen.getByText(name));

describe('useCursorPages', () => {
    beforeEach(() => { list = reads<Page>(); });
    const first = async (next: string | null = 'c1') => {
        const page = render(under(<List />));
        await list.last().yes({ rows: [{ id: 'a' }], next });
        expect(said()).toBe('ready a p1');
        page.unmount();
    };

    it('opens on the last first page, reads page 1, and its answer replaces it', async () => {
        await first();
        render(under(<List />));
        expect(said()).toBe('ready a remembered p1');
        expect(list.out).toHaveLength(2);
        expect(list.last().arg).toBeNull();
        await list.last().yes({ rows: [{ id: 'b' }], next: null });
        expect(said()).toBe('ready b p1');
    });

    it('Older waits for page 1: it never walks the old page\'s cursor', async () => {
        await first();
        render(under(<List />));
        press('older');
        expect(list.out).toHaveLength(2);
        expect(said()).toBe('ready a remembered p1');
        await list.last().yes({ rows: [{ id: 'b' }], next: 'c2' });
        press('older');
        expect(list.last().arg).toBe('c2');
    });

    it('a signal re-reads page 1 in place while it is remembered', async () => {
        await first();
        render(under(<List />));
        press('refresh');
        expect(list.out).toHaveLength(3);
        expect(said()).toBe('ready a remembered p1');
        await list.last().yes({ rows: [{ id: 'n' }], next: null });
        expect(said()).toBe('ready n p1');
    });

    it('a page 1 that fails is the error it was, and the next visit opens on nothing', async () => {
        await first();
        const back = render(under(<List />));
        await list.last().no();
        expect(said()).toBe('error  p1');
        back.unmount();
        render(under(<List />));
        expect(said()).toBe('loading  p1');
    });

    it('a re-read in place that fails forgets it too', async () => {
        await first();
        const back = render(under(<List />));
        await list.last().yes({ rows: [{ id: 'b' }], next: null });
        press('refresh');
        await list.last().no();
        back.unmount();
        render(under(<List />));
        expect(said()).toBe('loading  p1');
    });

    it('an older page refused (403) forgets the list', async () => {
        await first();
        const back = render(under(<List />));
        await list.last().yes({ rows: [{ id: 'b' }], next: 'c2' });
        press('older');
        await list.last().no(Object.assign(new Error('no'), { status: 403 }));
        back.unmount();
        render(under(<List />));
        expect(said()).toBe('loading  p1');
    });

    it('a filter changed on the page never opens on a remembered list, and reload never goes back to one', async () => {
        const other = render(under(<List filter="draft" />));
        await list.last().yes({ rows: [{ id: 'd' }], next: null });
        other.unmount();
        await first();
        const back = render(under(<List />));
        back.rerender(under(<List filter="draft" />));
        expect(said()).toBe('loading  p1');
        await list.last().yes({ rows: [{ id: 'd2' }], next: null });
        expect(said()).toBe('ready d2 p1');
        press('reload');
        expect(said()).toBe('loading  p1');
    });

    it('a first page refused after the filter moved on, or after the page was left, is forgotten', async () => {
        for (const leave of [(p: ReturnType<typeof render>) => p.rerender(under(<List filter="draft" />)), (p: ReturnType<typeof render>) => p.unmount()]) {
            await first();
            const back = render(under(<List />));
            const overtaken = list.last();
            leave(back);
            await overtaken.no();
            back.unmount();
            render(under(<List />));
            expect(said()).toBe('loading  p1');
            cleanup();
        }
    });

    it('an older page that fails after the filter moved on forgets its own list, not the new one', async () => {
        const page = render(under(<List />));
        await list.last().yes({ rows: [{ id: 'a' }], next: 'c1' });
        press('older');
        const older = list.last();
        page.rerender(under(<List filter="draft" />));
        await list.last().yes({ rows: [{ id: 'd' }], next: null });
        await older.no();
        expect(said()).toBe('ready d p1');
        expect(memory.recall('me', { query: 'academy_courses', params: 'draft' })).not.toBeNull();
        expect(memory.recall('me', { query: 'academy_courses', params: 'all' })).toBeNull();
    });

    it('a re-read in place that fails after a newer read began is forgotten', async () => {
        await first();
        const back = render(under(<List />));
        await list.last().yes({ rows: [{ id: 'b' }], next: null });
        press('refresh');
        const overtaken = list.last();
        press('reload');
        await overtaken.no();
        back.unmount();
        render(under(<List />));
        expect(said()).toBe('loading  p1');
    });

    it('a later page is never remembered: the list opens on its first', async () => {
        const page = render(under(<List />));
        await list.last().yes({ rows: [{ id: 'a' }], next: 'c1' });
        press('older');
        await list.last().yes({ rows: [{ id: 'z' }], next: null });
        expect(said()).toBe('ready z p2');
        page.unmount();
        render(under(<List />));
        expect(said()).toBe('ready a remembered p1');
    });

    it('a scope that changes while it is on screen takes it off', async () => {
        await first();
        const back = render(under(<List />));
        scope = 'me, another role';
        back.rerender(under(<List />));
        expect(said()).toBe('loading  p1');
        await list.last().yes({ rows: [{ id: 'b' }], next: null });
        expect(said()).toBe('ready b p1');
        expect(memory.recall('me', { query: 'academy_courses', params: 'all' })?.data).toEqual({ rows: [{ id: 'a' }], next: 'c1' });
        expect(memory.recall(scope, { query: 'academy_courses', params: 'all' })).toBeNull();
    });

    it.each(forgettings('academy_courses'))('%s takes the remembered page off the screen, and the read that is out stands', async (_what, forget) => {
        await first();
        render(under(<List />));
        act(() => memory.heard(FORGOTTEN.academy_courses.other));
        expect(said()).toBe('ready a remembered p1');
        act(() => forget(memory));
        expect(said()).toBe('loading  p1');
        press('older');
        expect(list.out).toHaveLength(2);
        await list.last().yes({ rows: [{ id: 'b' }], next: 'c2' });
        expect(said()).toBe('ready b p1');
        act(() => forget(memory));
        expect(said()).toBe('ready b p1');
    });

    it('five minutes take it off the screen, its read still out', async () => {
        vi.useFakeTimers();
        try {
            await first();
            render(under(<List />));
            expect(said()).toBe('ready a remembered p1');
            await aged();
            expect(said()).toBe('loading  p1');
        } finally { vi.useRealTimers(); }
    });

    it('a list that names no query opens on nothing', async () => {
        await first();
        render(under(<List ask={false} />));
        expect(said()).toBe('loading  p1');
    });
});
