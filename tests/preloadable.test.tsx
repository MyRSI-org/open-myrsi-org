import React, { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { createRoot, type Root } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { ErrorBoundary } from '../components/utility/ErrorBoundary';

/**
 * lib/preloadable.tsx: a screen's code drawn the moment it is here, never held by Suspense's 300 ms; a preload that fails in
 * silence; a drawn page's load with the one retry and the one reload. The reload itself is tests/chunkRecovery.test.ts.
 */
const reload = vi.hoisted(() => vi.fn());
vi.mock('../lib/chunkRecovery', () => ({ recoverFromChunkFailure: reload }));
// Whether the server already runs a newer build than this tab (the deploy banner's own question, lib/buildMoved.ts).
const build = vi.hoisted(() => ({ moved: false }));
vi.mock('../lib/buildMoved', () => ({ buildMoved: () => build.moved }));
vi.mock('../components/views/help/ChangeLogView', () => ({ default: () => <button type="button">Mocked view</button> }));

import { preloadable } from '../lib/preloadable';

const Page = ({ name = 'PAGE' }: { name?: string }) => <p>{name}</p>;
const MARK = <i>LOADING</i>;
const landed = { default: Page };

/** A load held open until the test says: what each call is answered with, in order. */
function heldLoad() {
    const calls: Array<{ land: () => void; fail: (words?: string) => void }> = [];
    const load = vi.fn(() => new Promise<typeof landed>((resolve, reject) => {
        calls.push({ land: () => resolve(landed), fail: (words = 'Failed to fetch dynamically imported module: /assets/x.js') => reject(new Error(words)) });
    }));
    return { load, calls };
}
const fakeClock = () => { vi.useFakeTimers(); };
const tick = async () => { await act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); }); };

beforeEach(() => { reload.mockReset(); build.moved = false; });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe('drawing', () => {
    // eslint-disable-next-line @eslint-react/dom-no-flush-sync -- the page transition draws a view change this way (lib/motion.ts).
    const now = (run: () => void) => { flushSync(run); };
    // The app's shape: a view change is one flushSync over a keyed page (lib/motion.ts). Outside act, whose rules hide the hold.
    let root: Root | null = null;
    let el: HTMLElement;
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    beforeEach(() => { env.IS_REACT_ACT_ENVIRONMENT = false; el = document.createElement('div'); document.body.appendChild(el); root = createRoot(el); });
    afterEach(() => { root?.unmount(); el.remove(); env.IS_REACT_ACT_ENVIRONMENT = true; });
    const macrotasks = async (n: number) => { for (let i = 0; i < n; i++) await new Promise<void>((r) => { setTimeout(r, 0); }); };

    it('code already here is drawn in the same update as the press, with no loading mark', async () => {
        const View = preloadable(async () => landed, { fallback: MARK });
        await View.preload();
        expect(View.isLoaded()).toBe(true);
        let marked = false;
        const seen = new MutationObserver(() => { marked ||= el.textContent?.includes('LOADING') ?? false; });
        seen.observe(el, { childList: true, subtree: true });
        now(() => root?.render(<div key="a">HOME</div>));
        now(() => root?.render(<div key="b"><View name="FLEET" /></div>));
        expect(el.textContent).toBe('FLEET');
        await macrotasks(1);
        seen.disconnect();
        expect(marked).toBe(false);
    });

    it('code on its way draws the mark, then the page the moment it lands (no 300 ms hold, no Suspense)', async () => {
        const { load, calls } = heldLoad();
        const View = preloadable(load, { fallback: MARK });
        now(() => root?.render(<div><View /></div>));
        expect(el.textContent).toBe('LOADING');
        await macrotasks(3);
        expect(load).toHaveBeenCalledTimes(1);
        calls[0].land();
        await macrotasks(4);
        expect(el.textContent).toBe('PAGE');
    });
});

it('the page keeps its own state and effects when a parent draws it again', async () => {
    const mounted = vi.fn();
    const Counted = () => { useEffect(() => { mounted(); }, []); return <p>COUNTED</p>; };
    const View = preloadable(async () => ({ default: Counted }));
    const { rerender } = render(<View />);
    await screen.findByText('COUNTED');
    rerender(<View />);
    rerender(<View />);
    expect(mounted).toHaveBeenCalledTimes(1);
});

it('draws a view whose module a test has mocked (a mocked default export)', async () => {
    const View = preloadable(() => import('../components/views/help/ChangeLogView'));
    render(<View />);
    expect(await screen.findByText('Mocked view')).toBeTruthy();
});

describe('a preload', () => {
    it('that fails is silent: it resolves, nothing is thrown, the page is not reloaded, and a render tries again', async () => {
        const { load, calls } = heldLoad();
        const View = preloadable(load, { fallback: MARK, reload: true });
        const warmed = View.preload();
        calls[0].fail();
        await expect(warmed).resolves.toBeUndefined();
        expect(View.isLoaded()).toBe(false);
        expect(reload).not.toHaveBeenCalled();
        render(<ErrorBoundary><View /></ErrorBoundary>);
        expect(screen.getByText('LOADING')).toBeTruthy();
        await tick();
        expect(load).toHaveBeenCalledTimes(2);
        calls[1].land();
        await tick();
        expect(screen.getByText('PAGE')).toBeTruthy();
    });

    it('again and again: every hover tries anew and none of them reloads', async () => {
        const load = vi.fn((): Promise<typeof landed> => Promise.reject(new Error('Importing a module script failed')));
        const View = preloadable(load, { reload: true });
        for (let i = 0; i < 4; i++) await View.preload();
        expect(load).toHaveBeenCalledTimes(4);
        expect(reload).not.toHaveBeenCalled();
    });

    it('under way is joined by the render and by another hover: one load', async () => {
        const { load, calls } = heldLoad();
        const View = preloadable(load, { fallback: MARK });
        void View.preload();
        void View.preload();
        render(<View />);
        await tick();
        void View.preload();
        expect(load).toHaveBeenCalledTimes(1);
        calls[0].land();
        await tick();
        expect(screen.getByText('PAGE')).toBeTruthy();
    });

    it('that a render had joined and that fails leaves the render its own two tries', async () => {
        fakeClock();
        const { load, calls } = heldLoad();
        const View = preloadable(load, { fallback: MARK, reload: true });
        void View.preload();
        render(<ErrorBoundary><View /></ErrorBoundary>);
        calls[0].fail();
        await tick();
        expect(load).toHaveBeenCalledTimes(2);
        calls[1].fail();
        await tick();
        await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
        expect(load).toHaveBeenCalledTimes(3);
        calls[2].land();
        await tick();
        expect(screen.getByText('PAGE')).toBeTruthy();
        expect(reload).not.toHaveBeenCalled();
    });

    it('takes the code of a page that names its own preload, so both are drawn in one go', async () => {
        const inner = heldLoad();
        const Inner = preloadable(inner.load, { fallback: MARK });
        const Area = Object.assign(() => React.createElement(Inner), { preload: Inner.preload });
        const View = preloadable(async () => ({ default: Area }), { fallback: <i>AREA LOADING</i> });
        render(<View />);
        await tick();
        expect(screen.getByText('AREA LOADING')).toBeTruthy();
        inner.calls[0].land();
        await tick();
        expect(screen.getByText('PAGE')).toBeTruthy();
        expect(inner.load).toHaveBeenCalledTimes(1);
    });
});

describe('a drawn page whose code does not load', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failTwice = async (calls: ReturnType<typeof heldLoad>['calls']) => {
        calls[calls.length - 1].fail();
        await tick();
        await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
        calls[calls.length - 1].fail();
        await tick();
    };

    it('is tried once more 1.5 s later, and drawn when that lands', async () => {
        const { load, calls } = heldLoad();
        const View = preloadable(load, { fallback: MARK, reload: true });
        render(<View />);
        await tick();
        calls[0].fail('dropped');
        await tick();
        await act(async () => { await vi.advanceTimersByTimeAsync(1400); });
        expect(load).toHaveBeenCalledTimes(1);
        await act(async () => { await vi.advanceTimersByTimeAsync(100); });
        expect(load).toHaveBeenCalledTimes(2);
        calls[1].land();
        await tick();
        expect(screen.getByText('PAGE')).toBeTruthy();
        expect(reload).not.toHaveBeenCalled();
    });

    it('twice: a dashboard page takes the one reload and throws inside its boundary', async () => {
        quiet();
        const { load, calls } = heldLoad();
        const View = preloadable(load, { fallback: MARK, reload: true });
        render(<><p>SHELL</p><ErrorBoundary><View /></ErrorBoundary></>);
        await tick();
        await failTwice(calls);
        expect(load).toHaveBeenCalledTimes(2);
        expect(reload).toHaveBeenCalledTimes(1);
        expect(screen.getByText('Update available')).toBeTruthy();
        expect(screen.getByText('SHELL')).toBeTruthy();
    });

    it('keeps its mark while the reload asks for the server, and says it failed only then', async () => {
        quiet();
        let answered: () => void = () => undefined;
        reload.mockReturnValue(new Promise<void>((r) => { answered = r; }));
        const { load, calls } = heldLoad();
        const View = preloadable(load, { fallback: MARK, reload: true });
        render(<ErrorBoundary><View /></ErrorBoundary>);
        await tick();
        await failTwice(calls);
        expect(reload).toHaveBeenCalledTimes(1);
        expect(screen.getByText('LOADING')).toBeTruthy();
        answered();
        await tick();
        expect(screen.getByText('Update available')).toBeTruthy();
    });

    it('left while the reload asks for the server: the reload is told, and the page is asked for again the next time', async () => {
        quiet();
        let answered: () => void = () => undefined;
        reload.mockReturnValue(new Promise<void>((r) => { answered = r; }));
        const { load, calls } = heldLoad();
        const View = preloadable(load, { fallback: MARK, reload: true });
        const { unmount } = render(<ErrorBoundary><View /></ErrorBoundary>);
        await tick();
        await failTwice(calls);
        const stillWaiting = reload.mock.calls[0][0] as () => boolean;
        expect(stillWaiting()).toBe(true);
        unmount();
        expect(stillWaiting()).toBe(false);
        answered();
        await tick();
        render(<ErrorBoundary><View /></ErrorBoundary>);
        expect(screen.getByText('LOADING')).toBeTruthy();
        await tick();
        expect(load).toHaveBeenCalledTimes(3);
        calls[2].land();
        await tick();
        expect(screen.getByText('PAGE')).toBeTruthy();
    });

    // The server already runs another build, so the purged chunk can only fail again: the 1.5 s wait and the second fetch are
    // skipped, the one reload is taken at once (it stays once per address, lib/chunkRecovery.ts), and the page keeps its mark
    // until the reload has asked the server.
    it('under a build that has already moved: no 1.5 s wait and no second try, the one reload at once', async () => {
        quiet();
        build.moved = true;
        const { load, calls } = heldLoad();
        const View = preloadable(load, { fallback: MARK, reload: true });
        render(<><p>SHELL</p><ErrorBoundary><View /></ErrorBoundary></>);
        await tick();
        calls[0].fail();
        await tick();
        expect(load).toHaveBeenCalledTimes(1);
        expect(reload).toHaveBeenCalledTimes(1);
        expect(screen.getByText('Update available')).toBeTruthy();
        await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
        expect(load).toHaveBeenCalledTimes(1);
        expect(reload).toHaveBeenCalledTimes(1);
        expect(screen.getByText('SHELL')).toBeTruthy();
    });

    it('under a moved build without `reload`: one try, then the import error itself reaches the boundary', async () => {
        quiet();
        build.moved = true;
        const { load, calls } = heldLoad();
        const View = preloadable(load, { fallback: MARK });
        render(<ErrorBoundary><View /></ErrorBoundary>);
        await tick();
        calls[0].fail();
        await tick();
        expect(load).toHaveBeenCalledTimes(1);
        expect(reload).not.toHaveBeenCalled();
        expect(screen.getByText('Update available')).toBeTruthy();
    });

    it('a build that moves only after the first failure: the second try still goes, 1.5 s later', async () => {
        const { load, calls } = heldLoad();
        const View = preloadable(load, { fallback: MARK, reload: true });
        render(<View />);
        await tick();
        calls[0].fail('dropped');
        await tick();
        build.moved = true;
        await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
        expect(load).toHaveBeenCalledTimes(2);
        calls[1].land();
        await tick();
        expect(screen.getByText('PAGE')).toBeTruthy();
        expect(reload).not.toHaveBeenCalled();
    });

    it('twice without `reload`: never a reload, and the import error itself reaches the boundary (Update available)', async () => {
        quiet();
        const { load, calls } = heldLoad();
        const View = preloadable(load, { fallback: MARK });
        render(<ErrorBoundary><View /></ErrorBoundary>);
        await tick();
        await failTwice(calls);
        expect(reload).not.toHaveBeenCalled();
        expect(screen.getByText('Update available')).toBeTruthy();
    });

    it('an import that answers undefined (Vite, its preloadError held) is a failure: tried again, then said as one', async () => {
        quiet();
        const load = vi.fn(async () => undefined as unknown as typeof landed);
        const View = preloadable(load, { fallback: MARK });
        render(<ErrorBoundary><View /></ErrorBoundary>);
        await tick();
        await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
        await tick();
        expect(load).toHaveBeenCalledTimes(2);
        expect(screen.getByText('Update available')).toBeTruthy();
    });

    it('nobody is waiting on any more fails in silence: the page left meanwhile never reloads the tab', async () => {
        const { load, calls } = heldLoad();
        const View = preloadable(load, { fallback: MARK, reload: true });
        const { unmount } = render(<View />);
        await tick();
        unmount();
        await failTwice(calls);
        expect(load).toHaveBeenCalledTimes(2);
        expect(reload).not.toHaveBeenCalled();
    });

    it('is asked for again the next time it is opened', async () => {
        quiet();
        const { load, calls } = heldLoad();
        const View = preloadable(load, { fallback: MARK });
        const { unmount } = render(<ErrorBoundary><View /></ErrorBoundary>);
        await tick();
        await failTwice(calls);
        expect(screen.queryByText('LOADING')).toBeNull();
        unmount();
        render(<ErrorBoundary><View /></ErrorBoundary>);
        expect(screen.getByText('LOADING')).toBeTruthy();
        await tick();
        expect(load).toHaveBeenCalledTimes(3);
        calls[2].land();
        await tick();
        expect(screen.getByText('PAGE')).toBeTruthy();
    });
});
