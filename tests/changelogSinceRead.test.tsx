import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

// =============================================================================
// Since you last read. The version a member last opened the changelog at is kept in their browser; the next visit draws one
// divider directly above that version's card ("You last read 15.5.0"), marks each newer version as new, and then reads as
// read. Never read here, or read at the newest: no divider.
// =============================================================================

vi.mock('../lib/changelog/releases', async (importOriginal) => ({ ...(await importOriginal<object>()), ...(await import('./fixtures/releaseHistory')) }));
vi.mock('../contexts/AuthContext', async () => (await import('./fixtures/changelogHarness')).authMock());
vi.mock('../contexts/DataContext', async () => (await import('./fixtures/changelogHarness')).dataMock());
vi.mock('../contexts/NavigationContext', async () => (await import('./fixtures/changelogHarness')).navMock());
vi.mock('../contexts/GovernmentContext', async () => (await import('./fixtures/changelogHarness')).govMock());
vi.mock('../contexts/ConfigContext', async () => (await import('./fixtures/changelogHarness')).configMock());
vi.mock('../services/apiService', async () => (await import('./fixtures/changelogHarness')).apiMock());
vi.mock('../components/views/help/WhatChangedForYou', () => ({ default: () => null }));

import { expectPageScrolls } from './helpers/pageScroll';

const { cl, resetChangelogWorld } = await import('./fixtures/changelogHarness');
const { default: ChangeLogView } = await import('../components/views/help/ChangeLogView');
const { lastReadRelease } = await import('../lib/changelog/readerFacts');
const { RELEASES } = await import('../lib/changelog/releases');

beforeEach(resetChangelogWorld);
afterEach(cleanup);

const KEY = 'myrsi.changelog.lastRead.5';
const divider = () => document.querySelector('[data-testid="changelog-since-divider"]');

describe('lastReadRelease', () => {
    it('the newest release at or before the one last read; nothing when there is nothing new or no record', () => {
        expect(lastReadRelease('15.5.0', RELEASES)).toBe('15.5.0');
        expect(lastReadRelease('15.5.5', RELEASES)).toBe('15.5.0');
        expect(lastReadRelease(RELEASES[0].version, RELEASES)).toBeNull();
        expect(lastReadRelease('99.0.0', RELEASES)).toBeNull();
        expect(lastReadRelease(null, RELEASES)).toBeNull();
        expect(lastReadRelease('nonsense', RELEASES)).toBeNull();
    });
});

describe('the page', () => {
    it('scrolls the width of the page, its reading column centred inside', () => {
        const { container } = render(<ChangeLogView />);
        const scroll = expectPageScrolls(container, document.querySelector('[data-release="15.6.0"]') as HTMLElement);
        expect(scroll).toHaveAttribute('data-page-scroll');
        // A reading page with its timeline beside it, at the kit PageBody's split width on the house gutter.
        expect(scroll.firstElementChild).toHaveAttribute('data-page-body', 'split');
        expect(scroll.firstElementChild).toHaveClass('mx-auto', 'max-w-[1080px]', 'px-4', 'md:px-8');
    });

    it('holds its own positioned parts, so a jump scrolls the page and never the frame above it', () => {
        // Owner 12-08: the pre-v16 rows' sr-only Copy link statuses were placed against #main, which then had height to
        // scroll; a timeline press scrolled #main too, taking the Help header and tabs off the top and leaving a hollow band.
        const { container } = render(<ChangeLogView />);
        const scroll = container.querySelector('[data-page-scroll]') as HTMLElement;
        expect(scroll).toHaveClass('relative');
        const statuses = [...scroll.querySelectorAll('.sr-only[aria-live]')];
        expect(statuses.length).toBeGreaterThan(0);
        for (const s of statuses) {
            let n = s.parentElement;
            while (n && n !== scroll && !/(^|\s)(relative|absolute|fixed|sticky)(\s|$)/.test(n.className)) n = n.parentElement;
            expect(n === scroll || scroll.contains(n)).toBe(true);
        }
    });

    it('a sticking kind heading carries the card ground, so the kind reached last covers those before it', () => {
        // Owner 12-08: 16.0.0's Added, Changed, Fixed and Security stuck in one place and read as one smudge.
        render(<ChangeLogView />);
        const sticky = [...document.querySelectorAll('[data-release] > h3[data-change-group]')].filter((h) => /\/rel:sticky\b/.test(h.className));
        expect(sticky.length).toBeGreaterThan(3);
        for (const h of sticky) expect(h).toHaveClass('@min-[40rem]/rel:bg-panel');
    });
});

describe('on screen', () => {
    it('a member who last read 15.5.0 sees the divider directly above 15.5.0, the newer versions marked new; then it reads as read', () => {
        window.localStorage.setItem(KEY, '15.5.0');
        render(<ChangeLogView />);
        const line = divider() as HTMLElement;
        expect(line).toHaveTextContent('You last read 15.5.0');
        expect(line.nextElementSibling?.getAttribute('data-release')).toBe('15.5.0');
        // A release before v16: the divider is a row inside the one Previous releases panel.
        expect(line.closest('[data-release-card="previous"]')).not.toBeNull();
        // The timeline marks the same place: the marker row directly above 15.5.0's node.
        const rail = document.querySelector('nav[data-release-rail="rail"]') as HTMLElement;
        const marker = rail.querySelector('[data-timeline-marker]') as HTMLElement;
        expect(marker).toHaveTextContent('You last read 15.5.0');
        expect(marker.nextElementSibling?.querySelector('a')?.getAttribute('data-timeline-node')).toBe('15.5.0');
        expect(document.querySelector('[data-release="16.0.0"] [data-release-new]')).not.toBeNull();
        expect(document.querySelector('[data-release="15.6.0"] [data-release-new]')).not.toBeNull();
        expect(document.querySelector('[data-release="15.5.0"] [data-release-new]')).toBeNull();
        expect(document.querySelector('[data-module-header]')?.textContent).toContain('You last read 15.5.0');
        expect(window.localStorage.getItem(KEY)).toBe(RELEASES[0].version);
        cleanup();

        render(<ChangeLogView />);
        expect(divider()).toBeNull();
        expect(document.querySelector('[data-release-new]')).toBeNull();
        expect(document.querySelector('[data-timeline-marker]')).toBeNull();
    });

    it('no record (a first visit, another member, storage refused) draws no divider and claims nothing new', () => {
        render(<ChangeLogView />);
        expect(divider()).toBeNull();
        expect(document.querySelector('[data-release-new]')).toBeNull();
        cleanup();

        window.localStorage.setItem('myrsi.changelog.lastRead.77', '15.0.0');
        render(<ChangeLogView />);
        expect(divider()).toBeNull();
        cleanup();

        const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
        render(<ChangeLogView />);
        expect(divider()).toBeNull();
        spy.mockRestore();
    });

    it('a signed-out reader keeps nothing', () => {
        cl.user = null;
        render(<ChangeLogView />);
        expect(divider()).toBeNull();
        expect(window.localStorage.length).toBe(0);
    });
});
