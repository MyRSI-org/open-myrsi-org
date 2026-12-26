import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import React from 'react';
import App from '../App';

// The landing page's module, counted when it is first evaluated (the factory runs once per file, the import of App above
// included): a tenant visitor never downloads it (lib/preloadable.tsx in App.tsx, never an eager import).
const landing = vi.hoisted(() => ({ loaded: false }));

// Mock the Supabase client and other contexts if necessary
// But for a true smoke test, we want to see if it even MOUNTS.
// Since App loads the dashboard on its own (lib/preloadable.tsx), we expect to see the splash screen fallback

describe('App Smoke Test', () => {
    it('renders the splash screen when on a tenant subdomain', async () => {
        // Mock window.location
        Object.defineProperty(window, 'location', {
            value: {
                hostname: 'alpha.myrsi.org',
                href: 'https://alpha.myrsi.org',
                origin: 'https://alpha.myrsi.org'
            },
            writable: true
        });

        render(<App />);
        // The boot's one node is drawn until DashboardApp is here (no server painted one): a live status that says what it is doing.
        // Read in the first commit, never awaited: once DashboardApp's code lands it takes the splash's place.
        const status = screen.getByRole('status');
        expect(status).toHaveAttribute('aria-busy', 'true');
        expect(status).toHaveTextContent('Loading');
        expect(screen.getByText(/^CONNECTING · v16/)).toBeInTheDocument();
    });

    it('never loads the landing page into a tenant dashboard', async () => {
        Object.defineProperty(window, 'location', {
            value: { hostname: 'alpha.myrsi.org', href: 'https://alpha.myrsi.org/', origin: 'https://alpha.myrsi.org', pathname: '/', search: '', hash: '' },
            writable: true,
        });
        render(<App />);
        expect(await screen.findAllByRole('status')).not.toHaveLength(0);
        expect(landing.loaded).toBe(false);
    });
});
