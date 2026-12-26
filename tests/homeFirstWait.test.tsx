import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';

// =============================================================================
// The dashboard's screens wait in the kit's skeletons. Home, the first page after the cold boot, waits in its own archetype
// (TenantShellSkeleton); every other page in the route skeleton; neither draws anything for its first 200 ms, and v15's 'Loading
// Module' is gone. Home's and a page's code are held here, so the waits are the real ones.
// =============================================================================

vi.mock('../components/views/operations/DashboardView', () => new Promise(() => undefined));
vi.mock('../components/views/status/StatusView', () => new Promise(() => undefined));

await import('../DashboardApp');
const { viewCodeOf } = await import('../lib/screenPreload');

afterEach(cleanup);

const after = (ms: number) => act(async () => { await new Promise((r) => { setTimeout(r, ms); }); });

describe("the dashboard's waits", () => {
    it("Home's code on its way: nothing for 200 ms, then Home's archetype", async () => {
        const Home = viewCodeOf('dashboard') as unknown as React.FC;
        const { container } = render(<Home />);
        expect(container).toBeEmptyDOMElement();
        await after(250);
        expect(screen.getByRole('status', { name: 'Loading' })).toHaveAttribute('data-shell-skeleton');
        expect(container.textContent).not.toContain('Loading Module');
    });

    it("another page's code on its way: nothing for 200 ms, then the route skeleton", async () => {
        const Status = viewCodeOf('status') as unknown as React.FC;
        const { container } = render(<Status />);
        expect(container).toBeEmptyDOMElement();
        await after(250);
        expect(screen.getByRole('status', { name: 'Loading' })).toHaveAttribute('data-route-skeleton');
        expect(container.textContent).not.toContain('Loading Module');
    });
});
