import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import postcss from 'postcss';

// =============================================================================
// The look, the last of v15's surfaces. The boot splash, the crash page, the claim page and the site's 404. Outside a root the
// token has to resolve at :root, or `bg-ground` paints nothing at all.
// =============================================================================

// The terms are read as the page opens (subset=terms_of_service), one read; the settings bundle carries only their mark.
const tos = vi.hoisted(() => ({ words: '<h2>Our rules</h2><p>Fly straight.</p>', reads: [] as string[], fail: false, bundled: null as string | null }));
vi.mock('../services/apiService', () => ({ default: {
    getInitialState: async () => ({}),
    getStateSubset: async (subset: string) => { tos.reads.push(subset); if (tos.fail) throw new Error('read failed'); return { terms: tos.words }; },
} }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: tos.bundled === null ? { name: 'Lyra Rescue', termsOfServiceSet: true } : { name: 'Lyra Rescue', termsOfService: tos.bundled } }) }));
// The terms are a page of Help: its frame reads the navigation (a tab is a view) and the view gate (a tab drawn only where it opens).
const go = vi.hoisted(() => ({ views: [] as string[] }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: (v: string) => { go.views.push(v); } }) }));
vi.mock('../hooks/useJumpTo', () => ({ useViewGateContext: () => ({ isClient: false, hasPermission: () => true }) }));

const { default: BootSplash } = await import('../components/shared/BootSplash');
const { default: ErrorBoundary } = await import('../components/utility/ErrorBoundary');
const { default: TermsOfServiceView } = await import('../components/views/help/TermsOfServiceView');
const { expectPageScrolls } = await import('./helpers/pageScroll');
const { bootSplashMarkup } = await import('../lib/bootSplashMarkup');

/** The old navy or near-black a page was painted with. */
const OLD_PAGE = /(^|\s)bg-slate-9\d0(\s|$)/;

afterEach(cleanup);

describe('a page outside the dashboard is painted with the ground', () => {
    beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => undefined); });
    afterEach(() => { vi.restoreAllMocks(); });

    const Boom = () => { throw new Error('boom'); };
    // The boot's one node (lib/bootSplashMarkup.ts) paints its ground through the token, so it resolves at :root as well.
    it('the boot splash', () => {
        render(<BootSplash branding={{ name: 'Lyra Rescue' }} />);
        const node = document.querySelector('[data-boot-splash]') as HTMLElement;
        expect(node).toHaveAttribute('data-surface', 'console');
        expect(node.querySelector('style')?.textContent).toContain('var(--sf-ground,#060a12)');
        expect(node.className).not.toMatch(OLD_PAGE);
    });

    it.each<[string, React.ReactElement]>([
        ['the crash page', <ErrorBoundary key="e" root><Boom /></ErrorBoundary>],
    ])('%s', (_name, page) => {
        const { container } = render(page);
        const root = container.firstElementChild as HTMLElement;
        expect(root).toHaveClass('bg-ground');
        expect(root.className).not.toMatch(OLD_PAGE);
    });
});

describe('the ground resolves where no surface root is yet', () => {
    const css = postcss.parse(readFileSync(resolve(__dirname, '..', 'styles', 'surfaces.css'), 'utf8'));
    const groundOf = (selector: string): string | null => {
        let found: string | null = null;
        css.walkRules((r) => {
            if (r.selectors.length !== 1 || r.selector !== selector) return;
            r.walkDecls('--sf-ground', (d) => { found = d.value; });
        });
        return found;
    };

    it(':root carries the console\'s dark ground, value for value, and every surface still declares its own', () => {
        expect(groundOf(':root')).toBe(groundOf("[data-surface='console']"));
        expect(groundOf(':root')).toMatch(/^#[0-9a-f]{6}$/);
        for (const kind of ['console', 'operator', 'landing']) expect(groundOf(`[data-surface='${kind}']`), kind).toMatch(/^#[0-9a-f]{6}$/);
    });

    it('the document and the splash the server paints are that same ground', () => {
        const html = readFileSync(resolve(__dirname, '..', 'index.html'), 'utf8');
        expect([...new DOMParser().parseFromString(html, 'text/html').body.classList]).toContain('bg-ground');
        // The splash is a console surface of its own; its ground is the console token, with this ground as its fallback.
        const splash = bootSplashMarkup({ name: 'Lyra Rescue', version: 'v16.0.0', adopt: true });
        expect(splash).toContain(`var(--sf-ground,${groundOf(':root')})`);
    });
});

describe("the org's terms for clients are a page of Help", () => {
    it("Help's header and its tab; the title and one line say these are the org's own terms for its clients", async () => {
        go.views = [];
        tos.reads = [];
        const { container } = render(<TermsOfServiceView />);
        expect(screen.getByRole('status', { name: 'Reading the terms for clients' })).toBeInTheDocument();
        expect(await screen.findByText('Fly straight.')).toBeInTheDocument();
        // One statement on the open: the page's one read.
        expect(tos.reads).toEqual(['terms_of_service']);
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Help');
        expect(screen.getByRole('tab', { name: 'Terms for clients' })).toHaveAttribute('aria-selected', 'true');
        expect(screen.getByRole('heading', { level: 2, name: 'Lyra Rescue terms for clients' })).toHaveClass('text-accent');
        expect(container.querySelector('[data-tos-publisher]')).toHaveTextContent('Published by Lyra Rescue for its clients.');
        expect(screen.getByText('Fly straight.')).toBeInTheDocument();
        expect(container.textContent).not.toMatch(/Terms of Service|MODULE|Protocol|End of File|Operations Division/);
        screen.getByRole('tab', { name: 'Answers' }).click();
        expect(go.views).toEqual(['help']);
    });

    it('An org that wrote no terms shows the default ones, and the line never says the org published them', async () => {
        tos.words = '';
        try {
            const { container } = render(<TermsOfServiceView />);
            await screen.findByText(/default terms for clients/);
            const line = container.querySelector('[data-tos-publisher]');
            expect(line).toHaveTextContent("Lyra Rescue has not written its own terms, so these are MyRSI's default terms for clients.");
            expect(line?.textContent).not.toMatch(/Published by/);
        } finally {
            tos.words = '<h2>Our rules</h2><p>Fly straight.</p>';
        }
    });

    it('a Client or a branding editor, whose settings carry the text: drawn from there, nothing read', () => {
        tos.reads = [];
        tos.bundled = '<p>Carried rules.</p>';
        try {
            render(<TermsOfServiceView />);
            expect(screen.getByText('Carried rules.')).toBeInTheDocument();
            expect(screen.queryByRole('status', { name: 'Reading the terms for clients' })).toBeNull();
            expect(tos.reads).toEqual([]);
        } finally {
            tos.bundled = null;
        }
    });

    it('A read that fails says so with Try again, never the default terms in the org\'s place', async () => {
        tos.fail = true;
        try {
            const { container } = render(<TermsOfServiceView />);
            expect(await screen.findByText("Couldn't read the terms for clients.")).toBeInTheDocument();
            expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
            expect(container.querySelector('[data-tos-publisher]')).toBeNull();
            expect(container.textContent).not.toMatch(/Introduction to Services|default terms/);
        } finally {
            tos.fail = false;
        }
    });

    it('scrolls the width of the page, its column centred inside', async () => {
        const { container } = render(<TermsOfServiceView />);
        const scroll = expectPageScrolls(container, await screen.findByText('Fly straight.'));
        // A reading page, at the kit PageBody's reading width on the house gutter.
        expect(scroll.firstElementChild).toHaveAttribute('data-page-body', 'read');
        expect(scroll.firstElementChild).toHaveClass('mx-auto', 'max-w-[820px]', 'px-4', 'md:px-8');
    });
});
