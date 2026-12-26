import React, { Component, ErrorInfo, ReactNode } from 'react';
import { isChunkLoadError } from '../../lib/chunkError';
import { bootReportLine, removeBootSplash } from '../../lib/bootSplashMarkup';
import { APP_VERSION_LABEL } from '../../lib/version';
import ActionButton from '../shared/ui/surface/ActionButton';
import MonoLabel from '../shared/ui/surface/MonoLabel';
import { TAP_REACH } from '../shared/ui/surface/tapReach';
import Surface from '../shared/ui/surface/Surface';
import { cx } from '../shared/ui/surface/cx';
import { documentGround, type Ground } from '../../lib/ground';

interface Props {
    children: ReactNode;
    /** Drawn instead of the card (a part of a page that fails quietly). */
    fallback?: ReactNode;
    /** The app's own boundary (index.tsx): the whole page, on a console root of its own. */
    root?: boolean;
}

interface State {
    hasError: boolean;
    error: Error | null;
    /** When it was caught, for the copyable line under Details. */
    caughtAt: Date | null;
    /** The browser's own word: false only when it knows it has no network. */
    online: boolean;
    /** The error was caught while the browser said it was offline, so the card for code that did not load was drawn offline. */
    caughtOffline: boolean;
    /** The ground the page wore when it broke (lib/ground.ts): the crash page stands on the same one. */
    ground: Ground;
}

const browserOnline = (): boolean => typeof navigator === 'undefined' || navigator.onLine !== false;

const buildId = (): string | undefined => {
    const id = typeof window !== 'undefined' ? (window as { __BUILD_ID__?: unknown }).__BUILD_ID__ : undefined;
    return typeof id === 'string' ? id : undefined;
};

// Clear any stale SW + caches, then do a one-shot cache-busted navigation so a
// still-controlling stale SW / bfcache can't re-serve the same dead chunk map
// (which is why recovery previously needed a second hard refresh). pwa-init.js
// strips the '_r' marker on the next boot.
async function reinitialize() {
    // Offline the page cannot load again: nothing is cleared and nothing is navigated to.
    if (!browserOnline()) return;
    try {
        if ('serviceWorker' in navigator) {
            const regs = await navigator.serviceWorker.getRegistrations();
            await Promise.all(regs.map(r => r.unregister()));
        }
        if ('caches' in window) {
            const names = await caches.keys();
            await Promise.all(names.map(n => caches.delete(n)));
        }
    } catch (e) {
        console.error('Cache clear failed:', e);
    }
    try {
        const u = new URL(window.location.href);
        u.searchParams.set('_r', Date.now().toString(36));
        window.location.replace(u.toString());
    } catch {
        window.location.replace(window.location.href);
    }
}

type Kind = 'crash' | 'update' | 'offline';

interface Words { title: string; body: string; button: string | null }

function wordsFor(kind: Kind, root: boolean, online: boolean, caughtOffline: boolean): Words {
    if (kind === 'offline') {
        return {
            title: "You're offline",
            body: caughtOffline ? "This page could not load while offline. It reloads when you're back online." : "Reload this page when you're back online.",
            button: null,
        };
    }
    if (kind === 'update') {
        return root
            ? { title: 'Update available', body: 'A new version was released while this tab was open. Reload to carry on.', button: 'Reload to update' }
            : { title: 'Update available', body: 'A new version is out, so this page could not load. Reload to use it.', button: 'Reload' };
    }
    const title = root ? 'Something broke' : 'Something went wrong';
    if (online) return { title, body: root ? 'This page stopped working and has to be reloaded.' : 'This part of the page stopped working.', button: 'Reload' };
    return { title, body: root ? "This page stopped working. Reload when you're back online." : "This part of the page stopped working. Reload when you're back online.", button: null };
}

const PLATE: Record<Kind, { icon: string; tone: string }> = {
    crash: { icon: 'fa-triangle-exclamation', tone: 'text-risk' },
    update: { icon: 'fa-rotate', tone: 'text-accent' },
    offline: { icon: 'fa-wifi', tone: 'text-accent' },
};

/**
 * The one error boundary: the app's own at the root (index.tsx, `root`) and one round every page and panel. Both are drawn in
 * the boot's look (lib/bootSplashMarkup.ts): the 56px plate, the words, one button, and a collapsed Details holding only the
 * version, the build and when, to copy into a report. The error's own words and the component stack go to the console, never
 * on screen. Code that did not load is not a crash: online a redeploy purged it, offline the network did, and a card drawn
 * offline for it reloads once the browser is back online.
 */
export class ErrorBoundary extends Component<Props, State> {
    public state: State = {
        hasError: false,
        error: null,
        caughtAt: null,
        online: browserOnline(),
        caughtOffline: false,
        ground: 'dark',
    };

    public static getDerivedStateFromError(error: Error): Partial<State> {
        const online = browserOnline();
        // Read as it is caught, before the tree that set the body's ground is taken down (TenantSurface's clean-up clears it).
        return { hasError: true, error, caughtAt: new Date(), online, caughtOffline: !online, ground: documentGround() };
    }

    public componentDidMount() {
        window.addEventListener('online', this.onOnline);
        window.addEventListener('offline', this.onOffline);
    }

    public componentWillUnmount() {
        window.removeEventListener('online', this.onOnline);
        window.removeEventListener('offline', this.onOffline);
    }

    // The boot's node sits above every page: a crash before the shell painted must be seen, not hidden under it.
    public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
        removeBootSplash();
        console.error('Uncaught error:', error, errorInfo);
    }

    private onOffline = () => { this.setState({ online: false }); };

    // A page that could not load while offline loads again once the browser is back on the network. Only that card says so:
    // a boundary drawing its own fallback, or a card drawn online that nobody pressed, never reloads the page unasked.
    private onOnline = () => {
        this.setState({ online: true });
        if (this.state.hasError && !this.props.fallback && this.state.caughtOffline && isChunkLoadError(this.state.error)) {
            void reinitialize();
        }
    };

    public render() {
        if (!this.state.hasError) return this.props.children;
        if (this.props.fallback) return this.props.fallback;

        const root = this.props.root === true;
        const { online, caughtOffline, caughtAt } = this.state;
        const kind: Kind = isChunkLoadError(this.state.error) ? (online ? 'update' : 'offline') : 'crash';
        const words = wordsFor(kind, root, online, caughtOffline);
        const plate = PLATE[kind];
        const Title = root ? 'h1' : 'h2';

        const card = (
            <div data-error-card={kind} className="flex w-full max-w-[420px] flex-col items-center text-center">
                <div aria-hidden="true" className="flex size-14 flex-none items-center justify-center rounded-[14px] border border-line bg-panel">
                    <i className={cx('fa-solid text-[22px]', plate.icon, plate.tone)} />
                </div>
                <Title className={cx('m-0 mt-4 text-ink', root ? 'text-record-title' : 'text-section')}>{words.title}</Title>
                <p className="m-0 mt-2 text-body text-mute" role={kind === 'offline' ? 'status' : undefined}>{words.body}</p>
                {words.button && (
                    <ActionButton
                        variant={kind === 'crash' ? 'alarm' : 'primary'}
                        className="mt-5 min-h-11"
                        icon={<i className="fa-solid fa-rotate" />}
                        onClick={() => { void reinitialize(); }}
                    >
                        {words.button}
                    </ActionButton>
                )}
                <details data-error-details="" className="mt-5 text-[12px] text-faint">
                    <summary className={`cursor-pointer select-none ${TAP_REACH}`}><MonoLabel size="sm" tone="faint">Details</MonoLabel></summary>
                    <p className="m-0 mt-2 select-all font-mono text-[11px] leading-normal">{bootReportLine(APP_VERSION_LABEL, buildId(), caughtAt ?? new Date())}</p>
                </details>
            </div>
        );

        if (root) {
            // On a console root of its own: TenantSurface's clean-up takes `data-surface` off the body when the app goes. On the
            // ground the page wore (a member's light dashboard breaks onto a light page; the portal and the landing on dark).
            return (
                <Surface kind="console" data-ground={this.state.ground === 'light' ? 'light' : undefined} className="fixed inset-0 z-outage flex flex-col items-center justify-center overflow-y-auto bg-ground p-6 font-sans text-ink-2">
                    {card}
                </Surface>
            );
        }
        return <div className="flex h-full min-h-[400px] flex-col items-center justify-center p-8">{card}</div>;
    }
}

export default ErrorBoundary;
