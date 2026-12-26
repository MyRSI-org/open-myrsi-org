import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import RouteSkeleton, { RouteLoadingBar } from '../components/shared/ui/surface/RouteSkeleton';
import { Skeleton, SkeletonBlock, SkeletonRows } from '../components/shared/ui/surface/Skeleton';
import { SKELETON_DELAY_MS } from '../components/shared/ui/surface/useShownAfter';
import TenantShellSkeleton from '../components/layout/TenantShellSkeleton';
import OfflineBanner, { OFFLINE_WORDS } from '../components/layout/OfflineBanner';
import { preloadable } from '../lib/preloadable';

// =============================================================================
// A route change keeps the chrome and skeletons only the content, and only after 200 ms (a flash of skeleton reads as a glitch);
// Home's first wait after the boot is Home's own archetype; offline, the top stack says so.
// =============================================================================

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

describe('the route skeleton', () => {
    it('draws nothing for 200 ms, then one Loading status: a ModuleHeader-shaped bar over three rows', () => {
        const { container } = render(<RouteSkeleton />);
        advance(SKELETON_DELAY_MS - 1);
        expect(container).toBeEmptyDOMElement();
        advance(1);
        const status = screen.getByRole('status', { name: 'Loading' });
        expect(status.querySelector('[data-skeleton-rows]')?.children).toHaveLength(3);
        // The bar: the glyph's plate and the title, on the chrome like the header it stands in for.
        expect(status.firstElementChild).toHaveClass('bg-chrome', 'border-b');
        expect(status.firstElementChild?.querySelectorAll('[data-skeleton]')).toHaveLength(2);
        expect(container.textContent).toBe('');
    });
});

describe('the kit skeleton', () => {
    it('is the well with the house it, and its delay option holds it back', () => {
        const { container } = render(<><Skeleton className="h-3" delay={SKELETON_DELAY_MS} /><SkeletonRows rows={2} delay={SKELETON_DELAY_MS} /><SkeletonBlock lines={3} delay={SKELETON_DELAY_MS} /></>);
        expect(container).toBeEmptyDOMElement();
        advance(SKELETON_DELAY_MS);
        const bars = container.querySelectorAll('[data-skeleton]');
        // One bar, two rows, and the block's head and three lines.
        expect(bars).toHaveLength(1 + 2 + 4);
        for (const bar of bars) {
            expect(bar).toHaveClass('bg-well');
            expect(bar.firstElementChild).toHaveClass('animate-sweep');
            expect(bar.closest('[aria-hidden="true"]')).not.toBeNull();
        }
        expect(container.querySelector('[data-skeleton-block]')).toHaveClass('bg-panel', 'border-line');
    });

    it('without a delay it is there at once', () => {
        const { container } = render(<Skeleton className="h-3" />);
        expect(container.querySelector('[data-skeleton]')).not.toBeNull();
    });
});

describe('the shell skeleton', () => {
    it("is Home's archetype after 200 ms: the figure strip and the widget grid, one Loading status", () => {
        const { container } = render(<TenantShellSkeleton />);
        advance(SKELETON_DELAY_MS - 1);
        expect(container).toBeEmptyDOMElement();
        advance(1);
        const status = screen.getByRole('status', { name: 'Loading' });
        expect(status).toHaveAttribute('data-shell-skeleton');
        expect(status.querySelectorAll('[data-skeleton-block]')).toHaveLength(4 + 4);
    });
});

describe('the pending bar', () => {
    it('shows while a drawn place waits on its code, after 200 ms, and goes when the code lands', async () => {
        let land: (m: { default: React.FC }) => void = () => undefined;
        const Page = preloadable(() => new Promise<{ default: React.FC }>((done) => { land = done; }));
        const { container } = render(<><RouteLoadingBar /><Page /></>);
        expect(container.querySelector('[data-route-pending]')).not.toBeNull();
        expect(container.querySelector('[data-route-pending-sweep]')).toBeNull();
        advance(SKELETON_DELAY_MS);
        const sweep = container.querySelector('[data-route-pending-sweep]');
        expect(sweep).toHaveClass('bg-accent', 'animate-sweep');
        expect(sweep?.parentElement).toHaveClass('h-[2px]');
        expect(container.querySelector('[data-route-pending]')).toHaveAttribute('aria-hidden', 'true');
        await act(async () => { land({ default: () => <p>Page</p> }); await Promise.resolve(); await Promise.resolve(); });
        expect(screen.getByText('Page')).toBeInTheDocument();
        expect(container.querySelector('[data-route-pending]')).toBeNull();
    });

    it('a place whose code is here draws no bar at all', async () => {
        const Page = preloadable(async () => ({ default: () => <p>Ready</p> }));
        await Page.preload();
        const { container } = render(<><RouteLoadingBar /><Page /></>);
        expect(screen.getByText('Ready')).toBeInTheDocument();
        expect(container.querySelector('[data-route-pending]')).toBeNull();
    });

    it('a place that leaves while it waits ends its wait', () => {
        const Page = preloadable(() => new Promise<{ default: React.FC }>(() => undefined));
        const { container, rerender } = render(<><RouteLoadingBar /><Page /></>);
        expect(container.querySelector('[data-route-pending]')).not.toBeNull();
        rerender(<><RouteLoadingBar /></>);
        expect(container.querySelector('[data-route-pending]')).toBeNull();
    });
});

describe('offline', () => {
    let online = true;
    beforeEach(() => {
        online = true;
        vi.spyOn(window.navigator, 'onLine', 'get').mockImplementation(() => online);
    });
    afterEach(() => { vi.restoreAllMocks(); });

    it("the strip says so while the browser is offline, and goes when it is back", () => {
        const { container } = render(<OfflineBanner />);
        expect(container).toBeEmptyDOMElement();
        online = false;
        act(() => { window.dispatchEvent(new Event('offline')); });
        expect(screen.getByRole('alert')).toHaveTextContent(OFFLINE_WORDS);
        expect(OFFLINE_WORDS).toBe("You're offline. Nothing was changed.");
        online = true;
        act(() => { window.dispatchEvent(new Event('online')); });
        expect(container).toBeEmptyDOMElement();
    });

    it('a tab opened offline says so from its first frame', () => {
        online = false;
        render(<OfflineBanner />);
        expect(screen.getByRole('alert')).toHaveTextContent(OFFLINE_WORDS);
    });
});
