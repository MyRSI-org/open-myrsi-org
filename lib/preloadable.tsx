import React, { useLayoutEffect, useSyncExternalStore } from 'react';
import { recoverFromChunkFailure } from './chunkRecovery.js';
import { buildMoved } from './buildMoved.js';
import { beginChunkWait } from './chunkPending.js';

/** Any component: its own props pass through, as React.lazy's do. */
type AnyComponent = React.ComponentType<any>;

/**
 * A component whose code loads on its own, WITHOUT Suspense. React 19.3 holds every Suspense reveal until 300 ms after its
 * fallback was committed, network or not, so `React.lazy` cost each page and dialog 300 ms on its first open. Here the loaded
 * component is kept and drawn directly; until it is there the fallback is drawn, and a plain state update (never a retry)
 * draws it the moment it lands.
 *
 *   preload()   start the code now (a hover, a focus, a press, the idle pass). Silent: it never rejects (an unhandled rejection
 *               reaches pwa-init.js, which reloads), never reloads the page and never shows an error; a failure leaves nothing
 *               behind, so the render tries again. Nothing once the build has moved under the tab (lib/buildMoved.ts).
 *   isLoaded()  the component is here: a render draws it at once, inside the same update.
 *
 * A load a RENDER is waiting on is tried twice, 1.5 s apart (a dropped connection, Safari's module preload; best effort, as some
 * browsers keep a failed module for the page's life), and once only where the build has already moved under the tab. After
 * that, with `reload` (App.tsx, DashboardApp.tsx, the operator), the tab takes the one cache-busted reload where the server
 * answers (lib/chunkRecovery.ts), and the failure is thrown in render, inside whatever ErrorBoundary holds it, in the words the
 * boundaries read as "Update available" (lib/chunkError.ts). A load nobody is waiting on any more fails in silence.
 */
export interface Preloadable<P> extends React.FunctionComponent<P> {
    preload: () => Promise<void>;
    isLoaded: () => boolean;
}

export interface PreloadableOptions {
    /** Drawn while the code is on its way. A dialog draws nothing. */
    fallback?: React.ReactNode;
    /** A render's second failure takes the tab's one reload. */
    reload?: boolean;
}

const RETRY_MS = 1500;
/** Vite answers a failed import with `undefined` when its preloadError event is held (index.tsx holds it): the same failure. */
const NO_MODULE = 'Failed to fetch dynamically imported module';

interface Held { readonly component: AnyComponent | null; readonly error: Error | null }
const NOTHING: Held = { component: null, error: null };

export function preloadable<T extends AnyComponent>(
    load: () => Promise<{ default: T }>,
    { fallback = null, reload = false }: PreloadableOptions = {},
): Preloadable<React.ComponentProps<T>> {
    let held: Held = NOTHING;
    let silent: Promise<void> | null = null;
    let awaited: Promise<void> | null = null;
    const waiting = new Set<() => void>();

    const hold = (next: Held) => {
        held = next;
        for (const draw of [...waiting]) draw();
    };
    const fetchOnce = async () => {
        const mod = await load() as { default: T } | undefined;
        if (!mod?.default) throw new Error(NO_MODULE);
        // A page that is itself a preloadable (a console area's file naming one): its code too, so it draws in one go.
        const inner = (mod.default as Partial<Preloadable<unknown>>).preload;
        if (typeof inner === 'function') await inner();
        hold({ component: mod.default, error: null });
    };
    const preload = (): Promise<void> => {
        if (held.component || buildMoved()) return Promise.resolve();
        if (awaited) return awaited;
        silent ??= fetchOnce().catch(() => undefined).finally(() => { silent = null; });
        return silent;
    };
    // The load a render waits on: a preload under way is joined first, then this load's own two tries.
    const loadForRender = async () => {
        if (silent) await silent;
        if (held.component) return;
        let failed: unknown;
        try {
            await fetchOnce();
            return;
        } catch (e) {
            failed = e;
        }
        // Under a build that has moved (lib/buildMoved.ts) the purged chunk can only fail again: no wait, no second try.
        if (!buildMoved()) {
            await new Promise<void>((done) => { setTimeout(done, RETRY_MS); });
            try {
                await fetchOnce();
                return;
            } catch (e) {
                failed = e;
            }
        }
        // The page keeps its mark while the server is asked; whoever leaves meanwhile has left for good.
        if (reload && waiting.size > 0) await recoverFromChunkFailure(() => waiting.size > 0);
        if (waiting.size === 0) return;
        hold({ component: null, error: failed instanceof Error ? failed : new Error(NO_MODULE) });
    };
    const begin = () => {
        if (!held.component && !held.error) awaited ??= loadForRender().finally(() => { awaited = null; });
    };
    const subscribe = (draw: () => void) => {
        waiting.add(draw);
        begin();
        return () => {
            waiting.delete(draw);
            // The boundary has its failure: the next time the page is opened its code is asked for again.
            if (waiting.size === 0 && held.error) held = NOTHING;
        };
    };
    const read = () => held;

    const Drawn = (props: React.ComponentProps<T>) => {
        // With the commit, not after the paint that the subscription waits for.
        useLayoutEffect(begin, []);
        const now = useSyncExternalStore(subscribe, read, read);
        // While this place draws its fallback it is waiting on code: the shell's bar says so (lib/chunkPending.ts).
        const waitingHere = !now.component && !now.error;
        useLayoutEffect(() => (waitingHere ? beginChunkWait() : undefined), [waitingHere]);
        if (now.error) throw now.error;
        return now.component ? React.createElement(now.component, props) : fallback;
    };
    return Object.assign(Drawn, { displayName: 'Preloadable', preload, isLoaded: () => held.component !== null });
}
