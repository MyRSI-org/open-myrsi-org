import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

// =============================================================================
// The changelog redesign: the narrow page (under 800px of content, where the timeline has no room). A bar sticks under the
// filters naming the release the reader is at, and "Releases" opens the same timeline as a sheet: it opens on the node the reader
// is at, and a choice closes it, then (on the next frame, after the sheet has handed the focus back) scrolls to that release and
// focuses it.
// =============================================================================

vi.mock('../lib/changelog/releases', async (importOriginal) => ({ ...(await importOriginal<object>()), ...(await import('./fixtures/releaseHistory')) }));
vi.mock('../contexts/AuthContext', async () => (await import('./fixtures/changelogHarness')).authMock());
vi.mock('../contexts/DataContext', async () => (await import('./fixtures/changelogHarness')).dataMock());
vi.mock('../contexts/NavigationContext', async () => (await import('./fixtures/changelogHarness')).navMock());
vi.mock('../contexts/GovernmentContext', async () => (await import('./fixtures/changelogHarness')).govMock());
vi.mock('../contexts/ConfigContext', async () => (await import('./fixtures/changelogHarness')).configMock());
vi.mock('../services/apiService', async () => (await import('./fixtures/changelogHarness')).apiMock());
vi.mock('../components/views/help/WhatChangedForYou', () => ({ default: () => null }));

const { resetChangelogWorld } = await import('./fixtures/changelogHarness');
const { default: ChangeLogView } = await import('../components/views/help/ChangeLogView');
const { RELEASES } = await import('../lib/changelog/releases');

class FakeIO {
    static all: FakeIO[] = [];
    constructor(public cb: IntersectionObserverCallback) { FakeIO.all.push(this); }
    observe() { /* none */ }
    unobserve() { /* none */ }
    disconnect() { /* none */ }
    takeRecords() { return []; }
}
const cross = (...ids: string[]) => {
    const io = FakeIO.all[FakeIO.all.length - 1];
    const entries = ids.map((id) => ({ target: document.getElementById(id.replace(/^-/, '')) as Element, isIntersecting: !id.startsWith('-') }) as IntersectionObserverEntry);
    act(() => io.cb(entries, io as unknown as IntersectionObserver));
};

const bar = () => document.querySelector('[data-where-bar]') as HTMLElement;
const releasesButton = () => within(bar()).getByRole('button', { name: /^Releases/ });
const sheet = () => document.querySelector('nav[data-release-rail="sheet"]') as HTMLElement | null;

const realScroll = Element.prototype.scrollIntoView;
let scrolled: ReturnType<typeof vi.fn>;
beforeEach(() => {
    resetChangelogWorld();
    window.history.replaceState(null, '', '/?view=changelog');
    FakeIO.all = [];
    vi.stubGlobal('IntersectionObserver', FakeIO);
    scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled as unknown as typeof Element.prototype.scrollIntoView;
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    Element.prototype.scrollIntoView = realScroll;
    window.history.replaceState(null, '', '/');
});

describe('the where-bar', () => {
    it('drawn under 800px of content in place of the timeline, naming the release the reader is at', () => {
        render(<ChangeLogView />);
        expect(bar()).toHaveClass('sticky', 'top-0', '@min-[50rem]/cl:hidden');
        expect(document.querySelector('nav[data-release-rail="rail"]')).toHaveClass('hidden', '@min-[50rem]/cl:block');
        const top = RELEASES[0];
        expect(bar().querySelector('[data-where-here]')).toHaveTextContent(`${top.version}${top.title}`);
        expect(releasesButton()).toHaveAccessibleName(`Releases, now at version ${top.version}`);

        cross(`-v${top.version}`, 'v16.0.0');
        expect(bar().querySelector('[data-where-here]')).toHaveTextContent('16.0.0The v16 relaunch');
        expect(releasesButton()).toHaveAccessibleName('Releases, now at version 16.0.0');
        expect(sheet()).toBeNull();
    });
});

describe('the Releases sheet', () => {
    it('opens on the node the reader is at; a choice closes it, then scrolls to that release and focuses it', async () => {
        render(<ChangeLogView />);
        cross(`-v${RELEASES[0].version}`, 'v16.0.0');
        // Focus on the button first, as a press gives it: the sheet hands the focus back to it as it closes, and the choice's own
        // focus must still win.
        releasesButton().focus();
        fireEvent.click(releasesButton());
        const dialog = screen.getByRole('dialog', { name: 'Releases' });
        // The dialog's title names it; the rail inside draws no second "Releases" heading.
        expect(within(dialog).getAllByText('Releases')).toHaveLength(1);
        // Every row of the sheet is a 44px target whatever the window, a one-line row's dot in its middle.
        const oneLine = sheet()?.querySelector('a[data-timeline-node="15.3.0"]') as HTMLElement;
        expect(oneLine).toHaveClass('min-h-11');
        expect(oneLine.querySelector(':scope > span[aria-hidden="true"]')).toHaveClass('top-1/2', '-translate-y-1/2');
        const kinds = [...(sheet()?.querySelectorAll('[data-timeline-kind]') ?? [])];
        expect(kinds.length).toBeGreaterThan(0);
        for (const k of kinds) expect(k).toHaveClass('min-h-11');
        expect(dialog).toHaveAttribute('open');
        expect(sheet()).not.toBeNull();
        const here = sheet()?.querySelector('a[data-timeline-node="16.0.0"]') as HTMLElement;
        expect(document.activeElement).toBe(here);
        expect(here).toHaveAttribute('aria-current', 'location');

        const pick = sheet()?.querySelector('a[data-timeline-node="15.3.0"]') as HTMLElement;
        expect(fireEvent.click(pick)).toBe(false);
        expect(dialog).not.toHaveAttribute('open');
        expect(sheet()).toBeNull();
        const section = document.getElementById('v15.3.0') as HTMLElement;
        await waitFor(() => expect(document.activeElement).toBe(section));
        // And it stays there: nothing hands the focus back to the button after the choice.
        await new Promise((r) => setTimeout(r, 50));
        expect(document.activeElement).toBe(section);
        expect(scrolled.mock.contexts).toContain(section);
        expect(window.location.hash).toBe('#v15.3.0');
    });

    it('a kind row closes it, then brings that kind\'s heading to the top', async () => {
        render(<ChangeLogView />);
        fireEvent.click(releasesButton());
        fireEvent.click(sheet()?.querySelector('[data-timeline-kind="fixed"]') as HTMLElement);
        expect(sheet()).toBeNull();
        const heading = document.getElementById('v16.0.0-fixed-heading') as HTMLElement;
        await waitFor(() => expect(document.activeElement).toBe(heading));
    });

    it('closed without a choice, the focus goes back to the button', () => {
        render(<ChangeLogView />);
        const button = releasesButton();
        button.focus();
        fireEvent.click(button);
        fireEvent.click(within(screen.getByRole('dialog', { name: 'Releases' })).getByRole('button', { name: 'Close' }));
        expect(sheet()).toBeNull();
        expect(document.activeElement).toBe(button);
    });
});
