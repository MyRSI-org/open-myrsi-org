import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';

/**
 * A purged chunk as this app meets it in a built tab: vite's own preload helper around the import and index.tsx's REAL
 * listener holding `vite:preloadError`, so the import RESOLVES, to undefined. Nothing of a failed load may reach
 * `unhandledrejection` (public/pwa-init.js clears the caches and reloads on it), a hover never reloads, and a drawn page gets
 * its retry, the one reload and the calm card.
 */
const reload = vi.hoisted(() => vi.fn());
vi.mock('../lib/chunkRecovery', () => ({ recoverFromChunkFailure: reload }));
vi.mock('../App', () => ({ default: () => null }));

import { preloadable } from '../lib/preloadable';
import { LiveKitLoadError, liveKitLoader } from '../lib/audio/livekit';
import DeployUpdateBanner from '../components/utility/DeployUpdateBanner';
import { ErrorBoundary } from '../components/utility/ErrorBoundary';
import { named } from '../components/views/admin/console/registry';

const Page = () => <p>PAGE</p>;

/** Vite's helper, its own words (node_modules/vite): what a built `import()` of a chunk with dependencies goes through. */
type Helper = (promise: Promise<unknown[]>, baseModule: () => Promise<unknown>) => Promise<{ default: typeof Page }>;
const viteHelper = (): Helper => {
    const src = fs.readFileSync(path.resolve(__dirname, '../node_modules/vite/dist/node/chunks/node.js'), 'utf8').replace(/\r\n/g, '\n');
    const at = src.indexOf('function handlePreloadError(err) {');
    const end = src.indexOf('\n}\n', at);
    if (at < 0 || end < 0) throw new Error("vite's preload helper has moved: read it again");
    const body = src.slice(at, end);
    // Vite's own text, run as the browser runs it.
    return new Function('promise', 'baseModule', body) as Helper;
};
const purged = () => Promise.reject(new TypeError('Failed to fetch dynamically imported module: https://x.myrsi.org/assets/WeekView-abc.js'));

let helper: Helper;
const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => { unhandled.push(reason); };

beforeAll(async () => {
    const root = document.createElement('div');
    root.id = 'root';
    document.body.appendChild(root);
    await act(async () => { await import('../index'); });
    helper = viteHelper();
});
beforeEach(() => { reload.mockReset(); unhandled.length = 0; process.on('unhandledRejection', onUnhandled); vi.useFakeTimers(); vi.spyOn(console, 'error').mockImplementation(() => undefined); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); process.off('unhandledRejection', onUnhandled); });
const tick = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(0); }); };

describe('a purged chunk in a built tab', () => {
    it('the import answers undefined (the fact the rest of this file is about)', async () => {
        await expect(helper(Promise.resolve([]), purged)).resolves.toBeUndefined();
    });

    it('the voice code: a join is told it did not load, a warm is silent, and nothing reloads', async () => {
        const load = vi.fn(async () => { const { Room } = await helper(Promise.resolve([]), purged) as never; return { Room } as never; });
        const kit = liveKitLoader(load);
        kit.warm();
        await tick();
        expect(load).toHaveBeenCalledTimes(1);
        await expect(kit.load()).rejects.toBeInstanceOf(LiveKitLoadError);
        expect(kit.held()).toBeNull();
        expect(reload).not.toHaveBeenCalled();
        expect(unhandled).toEqual([]);
    });

    it('a drawn page: tried again 1.5 s later, then the one reload and the calm card, never the red one', async () => {
        const load = vi.fn(() => helper(Promise.resolve([]), purged));
        const View = preloadable(load, { fallback: <i>LOADING</i>, reload: true });
        render(<ErrorBoundary><View /></ErrorBoundary>);
        await tick();
        expect(load).toHaveBeenCalledTimes(1);
        expect(screen.getByText('LOADING')).toBeTruthy();
        await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
        await tick();
        expect(load).toHaveBeenCalledTimes(2);
        expect(reload).toHaveBeenCalledTimes(1);
        expect(screen.getByText('Update available')).toBeTruthy();
        expect(screen.queryByText('Something went wrong')).toBeNull();
        expect(unhandled).toEqual([]);
    });

    it("a console page in an area's file: the same calm card in place and no reload, never a crash of its own", async () => {
        const load = vi.fn(() => helper(Promise.resolve([]), purged));
        const Units = named(load as unknown as Parameters<typeof named<'UnitsPage'>>[0], 'UnitsPage');
        render(<ErrorBoundary><Units page="structure.units" item={null} /></ErrorBoundary>);
        await tick();
        await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
        await tick();
        expect(load).toHaveBeenCalledTimes(2);
        expect(screen.getByText('Update available')).toBeTruthy();
        expect(screen.queryByText('Something went wrong')).toBeNull();
        expect(reload).not.toHaveBeenCalled();
        expect(unhandled).toEqual([]);
    });

    it('a hover: silent, handled and no reload; the page opened after it has its own two tries and draws when one lands', async () => {
        let purgedNow = true;
        const load = vi.fn(() => helper(Promise.resolve([]), () => (purgedNow ? purged() : Promise.resolve({ default: Page }))));
        const View = preloadable(load, { fallback: <i>LOADING</i>, reload: true });
        await View.preload();
        await tick();
        expect(View.isLoaded()).toBe(false);
        expect(unhandled).toEqual([]);
        purgedNow = false;
        render(<ErrorBoundary><View /></ErrorBoundary>);
        await tick();
        expect(screen.getByText('PAGE')).toBeTruthy();
        expect(reload).not.toHaveBeenCalled();
    });

    it('a preload whose import rejects outright (no dependencies, so no helper) is handled too', async () => {
        const View = preloadable(purged as () => Promise<{ default: typeof Page }>, { reload: true });
        void View.preload();
        await vi.advanceTimersByTimeAsync(0);
        vi.useRealTimers();
        await new Promise((r) => { setTimeout(r, 20); });
        expect(unhandled).toEqual([]);
        expect(reload).not.toHaveBeenCalled();
    });

    // Last: the flag holds for the page's life.
    it('once the update banner knows the build has moved nothing is preloaded, and a page that is opened still loads', async () => {
        const tab = window as unknown as { __BUILD_ID__?: string };
        tab.__BUILD_ID__ = 'booted';
        vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ buildId: 'newer' }) })));
        const banner = render(<DeployUpdateBanner />);
        await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
        expect(screen.getByTestId('deploy-update')).toBeTruthy();
        banner.unmount();
        delete tab.__BUILD_ID__;
        vi.unstubAllGlobals();
        const load = vi.fn(async () => ({ default: Page }));
        const View = preloadable(load, { fallback: <i>LOADING</i> });
        await View.preload();
        expect(load).not.toHaveBeenCalled();
        render(<View />);
        await tick();
        expect(screen.getByText('PAGE')).toBeTruthy();
    });
});
