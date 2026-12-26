import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useShellTopStackSlot } from '../layout/shellTopStack';
import { markBuildMoved } from '../../lib/buildMoved';
import UpdateNotice from '../shared/ui/surface/UpdateNotice';
import { OPEN_WALL_SELECTOR } from '../shared/ui/surface/Modal';

// Proactive deploy-update detector.
//
// The server injects window.__BUILD_ID__ into the HTML each client loads
// (api/index.ts) and exposes the current build id at GET /api/version. This polls
// that endpoint and, when the server's build id no longer matches the one we
// booted with, shows a dismissible "a new version is available — reload" banner.
//
// Why: every existing deploy-recovery path (service-worker controllerchange
// reload, pwa-init.js recoverFromStaleChunks, lib/chunkRecovery.ts, the red
// ErrorBoundary) is REACTIVE — it only fires AFTER the user navigates into a view
// whose lazy chunk was purged by the redeploy and 404s. This catches the deploy
// proactively, before that failure, and lets the user reload on their own timing.
// It is drawn as MyRSI's update notice (components/shared/ui/surface/UpdateNotice.tsx): the platform band's look.
//
// No auth, no PII — just an opaque id comparison. Polls on an interval and, more
// importantly, whenever the tab regains focus (the common "left it open, a deploy
// happened" case). Self-contained: no context dependencies, safe to mount anywhere.
//
// Where it shows: inside the dashboard shell's full-width top stack, under the EAM
// bands and MyRSI's notices, in the stack's flow — it never floats over them. On
// every other screen (the door, the wizards) there is no stack and it floats at the
// top as it always has.

// 3 min — comfortably under the global /api 100/min/IP limiter, and each poll is a
// tiny no-DB JSON response. The visibility-regain check below is the primary signal.
const POLL_INTERVAL_MS = 3 * 60 * 1000;
// Small delay after mount so a user who opened the tab moments after a deploy
// learns quickly, without firing on the very first (cold-boot) frame.
const INITIAL_CHECK_DELAY_MS = 10_000;

/**
 * The org lock's wall while one stands (Modal `wall`, a modal dialog over an inert page): the banner is drawn inside it, the
 * one place a locked member can still reach Reload. Watched only while there is a banner to draw.
 */
function useOpenWall(watch: boolean): Element | null {
    const [wall, setWall] = useState<Element | null>(null);
    useEffect(() => {
        if (!watch || typeof MutationObserver === 'undefined') return;
        const check = () => setWall(document.querySelector(OPEN_WALL_SELECTOR));
        const observer = new MutationObserver(check);
        observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] });
        // The first look off the effect's own turn (as the toast host's dialog watch does).
        void Promise.resolve().then(check);
        return () => observer.disconnect();
    }, [watch]);
    return watch ? wall : null;
}

const DeployUpdateBanner: React.FC = () => {
    // The build we actually loaded. Captured once; null when the server didn't
    // inject an id (e.g. the SSR-failure fallback serves raw index.html) — in
    // which case we stay silent rather than risk a false "update" prompt.
    const bootBuildIdRef = useRef<string | null>(
        typeof window !== 'undefined' && typeof (window as { __BUILD_ID__?: string }).__BUILD_ID__ === 'string'
            ? (window as unknown as { __BUILD_ID__: string }).__BUILD_ID__
            : null,
    );
    const [updateAvailable, setUpdateAvailable] = useState(false);
    const [dismissed, setDismissed] = useState(false);
    // The shell's top stack, while it is mounted; null on every other screen.
    const stackSlot = useShellTopStackSlot();
    const wall = useOpenWall(updateAvailable && !dismissed);

    useEffect(() => {
        if (!bootBuildIdRef.current) return; // nothing to compare against
        let cancelled = false;

        const check = async () => {
            // Don't poll a backgrounded tab — the visibility handler re-checks the
            // moment it returns to the foreground, which is when it matters.
            if (cancelled || document.visibilityState !== 'visible') return;
            try {
                const res = await fetch('/api/version', { cache: 'no-store' });
                if (!res.ok) return;
                const data = await res.json();
                const serverId = typeof data?.buildId === 'string' ? data.buildId : null;
                if (!cancelled && serverId && serverId !== bootBuildIdRef.current) {
                    markBuildMoved();
                    setUpdateAvailable(true);
                }
            } catch {
                /* transient network / CDN error — try again next tick */
            }
        };

        const interval = window.setInterval(check, POLL_INTERVAL_MS);
        const initial = window.setTimeout(check, INITIAL_CHECK_DELAY_MS);
        const onVisible = () => { if (document.visibilityState === 'visible') void check(); };
        document.addEventListener('visibilitychange', onVisible);

        return () => {
            cancelled = true;
            window.clearInterval(interval);
            window.clearTimeout(initial);
            document.removeEventListener('visibilitychange', onVisible);
        };
    }, []);

    if (!updateAvailable || dismissed) return null;

    const reload = () => {
        // Cache-busted navigation (not a same-href reload): a still-controlling
        // stale SW (cache key matches '/' exactly) or bfcache could otherwise
        // re-serve the prior chunk map. pwa-init.js strips the '_r' marker on boot.
        try {
            const u = new URL(window.location.href);
            u.searchParams.set('_r', Date.now().toString(36));
            window.location.replace(u.toString());
        } catch {
            window.location.reload();
        }
    };

    const dismiss = () => setDismissed(true);

    // Under the org lock's wall: inside it, below its own words, so a locked member can still reload.
    if (wall) {
        return createPortal(
            <div data-testid="deploy-update" className="flex justify-center px-4 pb-4">
                <UpdateNotice variant="card" onReload={reload} onDismiss={dismiss} className="w-full max-w-2xl" />
            </div>,
            wall,
        );
    }

    // In the shell: a full-width band in the top stack's flow, below the notices, drawn as they are (the platform band:
    // the blue tape, the MYRSI plate). It pushes the page down, never covers it.
    if (stackSlot) {
        return createPortal(
            <div data-testid="deploy-update">
                <UpdateNotice variant="strip" onReload={reload} onDismiss={dismiss} className="animate-fade-in-up" />
            </div>,
            stackSlot,
        );
    }

    return (
        <div data-testid="deploy-update" className="fixed top-0 inset-x-0 z-toast flex justify-center px-4 pt-(--shell-inset-top) pointer-events-none">
            <UpdateNotice variant="card" onReload={reload} onDismiss={dismiss} className="pointer-events-auto mt-3 w-full max-w-2xl shadow-lift animate-fade-in-up" />
        </div>
    );
};

export default DeployUpdateBanner;
