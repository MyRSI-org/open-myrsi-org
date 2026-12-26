import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';

// =============================================================================
// The view key and the page are read at ONE moment. The picture's copy is taken once the lazy drawing chunk is in; a Back, a
// Forward or a redirect while it loads would copy another screen under the first one's key (its reach class, its record). So a
// screen that moved in between is not drawn at all: "Couldn't draw the picture".
// =============================================================================

const { useReportFrame } = await import('../components/help/report/useReportFrame');
type FrameModule = import('../components/help/report/useReportFrame').FrameModule;

function deferredModule() {
    const snapshotPage = vi.fn(() => ({ root: document.createElement('div'), slots: new Map(), counts: {}, width: 10, height: 10, scrollX: 0, scrollY: 0, regions: [] }) as never);
    const renderFrame = vi.fn(async () => new Blob(['x']));
    let release: () => void = () => {};
    const ready = new Promise<FrameModule>((resolve) => { release = () => resolve({ snapshotPage, renderFrame } as FrameModule); });
    return { load: () => ready, release: () => release(), snapshotPage };
}

const base = { enabled: true, roster: [], revealIds: [] };
afterEach(() => { cleanup(); window.history.replaceState(null, '', '/'); });

describe('the picture is the screen the sheet opened on, or none', () => {
    it('the same screen when the chunk is in: drawn', async () => {
        const m = deferredModule();
        const { result } = renderHook(() => useReportFrame({ ...base, view: 'operations', load: m.load }));
        await act(async () => { m.release(); });
        await waitFor(() => expect(result.current?.status).toBe('ready'));
        expect(m.snapshotPage).toHaveBeenCalledWith(expect.objectContaining({ view: 'operations' }));
    });
    it('another view by then (Back or Forward): not copied, the picture failed', async () => {
        const m = deferredModule();
        const { result, rerender } = renderHook(({ view }) => useReportFrame({ ...base, view, load: m.load }), { initialProps: { view: 'operations' } });
        rerender({ view: 'intel' });
        await act(async () => { m.release(); });
        await waitFor(() => expect(result.current?.status).toBe('failed'));
        expect(m.snapshotPage).not.toHaveBeenCalled();
    });
    it('the same view key at another address by then (another record, a redirect): not copied either', async () => {
        const m = deferredModule();
        window.history.replaceState(null, '', '/?view=operation-detail&id=a');
        const { result } = renderHook(() => useReportFrame({ ...base, view: 'operation-detail', load: m.load }));
        window.history.pushState(null, '', '/?view=operation-detail&id=b');
        await act(async () => { m.release(); });
        await waitFor(() => expect(result.current?.status).toBe('failed'));
        expect(m.snapshotPage).not.toHaveBeenCalled();
    });
    it('a view that commits as the chunk lands (a redirect, no act): the check sees the new view, not the one before', async () => {
        // A default-priority render commits the new screen and runs its passive effects a task later; the chunk arriving in
        // that gap must still see the view that is on screen, or the new screen is copied under the first one's key.
        const actEnv = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
        const wasAct = actEnv.IS_REACT_ACT_ENVIRONMENT;
        actEnv.IS_REACT_ACT_ENVIRONMENT = false;
        const el = document.createElement('div');
        document.body.appendChild(el);
        const root = createRoot(el);
        onTestFinished(() => {
            root.unmount();
            el.remove();
            actEnv.IS_REACT_ACT_ENVIRONMENT = wasAct;
        });
        const m = deferredModule();
        let status = '';
        function Host({ view }: { view: string }) {
            const frame = useReportFrame({ ...base, view, load: m.load });
            status = frame?.status ?? 'null';
            // The network: the chunk is in right as the new screen commits.
            useLayoutEffect(() => { if (view === 'intel') m.release(); }, [view]);
            return <div data-screen={view}>{view}</div>;
        }
        const tick = () => new Promise<void>((r) => { setTimeout(r, 0); });
        root.render(<Host view="operations" />);
        for (let i = 0; i < 5; i++) await tick();
        root.render(<Host view="intel" />);
        for (let i = 0; i < 10; i++) await tick();
        expect(m.snapshotPage).not.toHaveBeenCalled();
        expect(status).toBe('failed');
    });
});
