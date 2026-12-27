import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, within } from '@testing-library/react';

// =============================================================================
// The changelog redesign: the timeline beside the releases (components/views/help/changelog/ReleaseRail.tsx). Every release a node and
// a plain link in order, Current, YANKED and NEW on them, the "You last read" marker, the era row, and the branch under 16.0.0
// following the filter. A press writes the release's anchor in place (replaceState: no history entry, no hashchange), scrolls to the
// release and focuses it; a modified click is the browser's. The light follows the reading band (an IntersectionObserver on the page
// scroller), and the rail sticks at 16px while it fits, bottom-aligned when it does not (a ResizeObserver).
// =============================================================================

vi.mock('../lib/changelog/releases', async (importOriginal) => ({ ...(await importOriginal<object>()), ...(await import('./fixtures/releaseHistory')) }));
vi.mock('../contexts/AuthContext', async () => (await import('./fixtures/changelogHarness')).authMock());
vi.mock('../contexts/DataContext', async () => (await import('./fixtures/changelogHarness')).dataMock());
vi.mock('../contexts/NavigationContext', async () => (await import('./fixtures/changelogHarness')).navMock());
vi.mock('../contexts/GovernmentContext', async () => (await import('./fixtures/changelogHarness')).govMock());
vi.mock('../contexts/ConfigContext', async () => (await import('./fixtures/changelogHarness')).configMock());
vi.mock('../services/apiService', async () => (await import('./fixtures/changelogHarness')).apiMock());
vi.mock('../components/views/help/WhatChangedForYou', () => ({ default: () => null }));
// Each line as its kind draws it, counted (the real line inside): a change of place must draw none again.
const lineRenders = vi.hoisted(() => ({ n: 0 }));
vi.mock('../components/views/help/changelog/LineItem', async (importOriginal) => {
    const { createElement } = await import('react');
    const real = await importOriginal<typeof import('../components/views/help/changelog/LineItem')>();
    const Counted = (props: Parameters<typeof real.default>[0]) => { lineRenders.n += 1; return createElement(real.default, props); };
    return { default: Counted };
});

import { expectPageScrolls } from './helpers/pageScroll';

const { resetChangelogWorld } = await import('./fixtures/changelogHarness');
const { default: ChangeLogView } = await import('../components/views/help/ChangeLogView');
const { RELEASES, CHANGE_TYPE_WORDS, releaseIsoDate } = await import('../lib/changelog/releases');
type Release = (typeof RELEASES)[number];
type ReleaseLine = Release['lines'][number];

const L = (key: string, over: Partial<ReleaseLine> = {}): ReleaseLine =>
    ({ key, type: 'fixed', lead: `${key} lead.`, body: 'It works.', module: null, permission: null, link: null, ...over });

const rail = () => document.querySelector('nav[data-release-rail="rail"]') as HTMLElement;
const nodeIn = (v: string) => rail().querySelector(`a[data-timeline-node="${v}"]`) as HTMLAnchorElement;
const versionsOnRail = () => [...rail().querySelectorAll('a[data-timeline-node]')].map((a) => a.getAttribute('data-timeline-node'));

const realScroll = Element.prototype.scrollIntoView;
let scrolled: ReturnType<typeof vi.fn>;

beforeEach(() => {
    resetChangelogWorld();
    lineRenders.n = 0;
    window.history.replaceState(null, '', '/?view=changelog');
    scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled as unknown as typeof Element.prototype.scrollIntoView;
});
afterEach(() => {
    cleanup();
    Element.prototype.scrollIntoView = realScroll;
    window.history.replaceState(null, '', '/');
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('the nodes', () => {
    it('every release a link in order, named by its own words; the era row before the history', () => {
        render(<ChangeLogView />);
        expect(rail()).toHaveAttribute('aria-label', 'Releases');
        // The oldest seven 16.0 patches sit in the patch fold's one row (lib/changelog/pageShape.ts), closed until pressed.
        const folded = ['16.0.7', '16.0.6', '16.0.5', '16.0.4', '16.0.3', '16.0.2', '16.0.1'];
        expect(versionsOnRail()).toEqual(RELEASES.map((r) => r.version).filter((v) => !folded.includes(v)));
        expect(rail().querySelectorAll('[data-timeline-fold]')).toHaveLength(1);
        const top = RELEASES[0];
        expect(nodeIn(top.version)).toHaveAttribute('href', `?view=changelog#v${top.version}`);
        const name = `${top.version}, Current, ${releaseIsoDate(top.date)}, ${top.title}, ${top.lines.length} ${top.lines.length === 1 ? 'change' : 'changes'}`;
        expect(within(rail()).getByRole('link', { name })).toBe(nodeIn(top.version));
        expect(nodeIn(top.version)).toHaveTextContent('Current');
        expect(nodeIn('15.0.0')).toHaveAttribute('aria-label', `15.0.0, ${RELEASES.find((r) => r.version === '15.0.0')?.title}, ${RELEASES.find((r) => r.version === '15.0.0')?.lines.length} changes`);
        const era = rail().querySelector('[data-timeline-era]') as HTMLElement;
        expect(era).toHaveTextContent('Previous releases');
        expect(era.nextElementSibling?.querySelector('a')?.getAttribute('data-timeline-node')).toBe('15.6.0');
        // One Tab stop each: plain links, none taken out of the order.
        expect([...rail().querySelectorAll('a[data-timeline-node]')].every((a) => a.getAttribute('tabindex') === null)).toBe(true);
    });

    it('Current, YANKED and NEW on the nodes, and the marker directly above the release last read', () => {
        const WORLD: Release[] = [
            { version: '17.0.2', title: 'Second fix', date: '2027-02-02', lines: [L('a')] },
            { version: '17.0.1', title: 'First fix', date: '2027-02-01', yanked: true, lines: [L('b'), L('c')] },
            { version: '17.0.0', title: 'The next one', date: '2027-01-01', lines: [L('d')] },
            { version: '15.0.0', title: 'Old', date: null, lines: [L('e')] },
        ];
        window.localStorage.setItem('myrsi.changelog.lastRead.5', '17.0.0');
        render(<ChangeLogView releases={WORLD} />);
        expect(nodeIn('17.0.2')).toHaveAttribute('aria-label', '17.0.2, Current, New since you last read, 2027-02-02, Second fix, 1 change');
        expect(nodeIn('17.0.1')).toHaveTextContent('Yanked');
        expect(nodeIn('17.0.1').getAttribute('aria-label')).toMatch(/^17\.0\.1, Yanked, New since you last read, /);
        expect(nodeIn('17.0.0').getAttribute('aria-label')).not.toMatch(/New/);
        const marker = rail().querySelector('[data-timeline-marker]') as HTMLElement;
        expect(marker).toHaveTextContent('You last read 17.0.0');
        expect(marker.nextElementSibling?.querySelector('a')?.getAttribute('data-timeline-node')).toBe('17.0.0');
        expect(marker.querySelector('a')).toBeNull();
    });
});

describe('the branch', () => {
    const kindRows = () => [...(nodeIn('16.1.0').parentElement as HTMLElement).querySelectorAll('[data-timeline-kind]')];
    const keptIn = (type: string) => document.querySelectorAll(`[data-release="16.1.0"] > ul[data-change-type="${type}"] > li`).length;

    it('16.1.0 alone branches, into its kinds in Keep a Changelog order; they follow the filter', () => {
        render(<ChangeLogView />);
        expect(rail().querySelectorAll('ol[data-timeline-branch]')).toHaveLength(1);
        const rows = kindRows();
        expect(rows.map((b) => b.getAttribute('data-timeline-kind'))).toEqual(['added', 'changed', 'fixed', 'security']);
        for (const b of rows) {
            const type = b.getAttribute('data-timeline-kind') as keyof typeof CHANGE_TYPE_WORDS;
            expect(b).toHaveTextContent(`${CHANGE_TYPE_WORDS[type]}${keptIn(type)}`);
        }

        fireEvent.change(document.querySelector('input[type="search"]') as HTMLInputElement, { target: { value: 'alliance' } });
        const narrowed = kindRows();
        expect(narrowed.length).toBeGreaterThan(0);
        for (const b of narrowed) {
            const type = b.getAttribute('data-timeline-kind') as keyof typeof CHANGE_TYPE_WORDS;
            expect(keptIn(type)).toBeGreaterThan(0);
            expect(b).toHaveTextContent(`${CHANGE_TYPE_WORDS[type]}${keptIn(type)}`);
        }
        const kept = document.querySelectorAll('[data-release="16.1.0"] > ul[data-change-type] > li').length;
        expect(nodeIn('16.1.0')).toHaveTextContent(`${kept} of ${RELEASES.find((r) => r.version === '16.1.0')?.lines.length}`);
        expect(rail().querySelector('[data-timeline-narrowing]')).toHaveTextContent('Showing “alliance”');
        // A release the filter keeps nothing of dims and stays a link to its stub.
        const dim = rail().querySelector('a[data-dim]') as HTMLAnchorElement;
        expect(dim).not.toBeNull();
        expect(document.getElementById((dim.getAttribute('href') as string).split('#')[1])).not.toBeNull();

        fireEvent.click(within(rail().querySelector('[data-timeline-narrowing]') as HTMLElement).getByRole('button', { name: 'Show everything' }));
        expect(kindRows()).toHaveLength(4);
        expect(rail().querySelector('[data-timeline-narrowing]')).toBeNull();
    });

    it('a kind row brings its kind\'s heading to the top and focuses it', () => {
        render(<ChangeLogView />);
        fireEvent.click(kindRows()[1]);
        const heading = document.getElementById('v16.1.0-changed-heading') as HTMLElement;
        expect(document.activeElement).toBe(heading);
        expect(scrolled.mock.contexts.at(-1)).toBe(heading);
        expect(heading).toHaveAttribute('data-change-group', 'changed');
    });
});

describe('a press', () => {
    it('writes the anchor in place, scrolls to the release and focuses it: no history entry, no hashchange', () => {
        const replace = vi.spyOn(window.history, 'replaceState');
        const onHash = vi.fn();
        window.addEventListener('hashchange', onHash);
        render(<ChangeLogView />);
        const length = window.history.length;
        const section = document.getElementById('v16.0.9') as HTMLElement;
        expect(fireEvent.click(nodeIn('16.0.9'))).toBe(false); // the browser's own jump is prevented
        expect(replace).toHaveBeenCalledWith(window.history.state, '', expect.stringMatching(/\?view=changelog#v16\.0\.9$/));
        expect(window.location.hash).toBe('#v16.0.9');
        expect(window.history.length).toBe(length);
        expect(onHash).not.toHaveBeenCalled();
        expect(scrolled.mock.contexts.at(-1)).toBe(section);
        expect(document.activeElement).toBe(section);
        // The arrival: the node lit, the card's edge lit, its header's hairline drawn once.
        expect(nodeIn('16.0.9')).toHaveAttribute('aria-current', 'location');
        expect(document.querySelector('[data-release-card="16.0.9"]')).toHaveAttribute('data-in-view');
        expect(section.querySelector('[data-arrived]')).not.toBeNull();
        window.removeEventListener('hashchange', onHash);
    });

    it('a modified or middle click is the browser\'s', () => {
        const replace = vi.spyOn(window.history, 'replaceState');
        render(<ChangeLogView />);
        expect(fireEvent.click(nodeIn('16.0.9'), { ctrlKey: true })).toBe(true);
        expect(fireEvent.click(nodeIn('16.0.9'), { metaKey: true })).toBe(true);
        expect(fireEvent.click(nodeIn('16.0.9'), { button: 1 })).toBe(true);
        expect(replace).not.toHaveBeenCalled();
        expect(scrolled).not.toHaveBeenCalled();
    });
});

describe('where the reader is', () => {
    class FakeIO {
        static all: FakeIO[] = [];
        observed: Element[] = [];
        constructor(public cb: IntersectionObserverCallback, public opts?: IntersectionObserverInit) { FakeIO.all.push(this); }
        observe(el: Element) { this.observed.push(el); }
        unobserve() { /* none */ }
        disconnect() { /* none */ }
        takeRecords() { return []; }
    }
    /** The band's entries: `id` crossing in, `-id` leaving. */
    const cross = (...ids: string[]) => {
        const io = FakeIO.all[FakeIO.all.length - 1];
        const entries = ids.map((id) => ({ target: document.getElementById(id.replace(/^-/, '')) as Element, isIntersecting: !id.startsWith('-') }) as IntersectionObserverEntry);
        act(() => io.cb(entries, io as unknown as IntersectionObserver));
    };

    beforeEach(() => {
        FakeIO.all = [];
        vi.stubGlobal('IntersectionObserver', FakeIO);
    });

    it('without a band crossed the newest release is lit; the reading band lights the release it crosses, and the card', () => {
        render(<ChangeLogView />);
        const io = FakeIO.all[FakeIO.all.length - 1];
        expect(io.opts?.root).toBe(document.querySelector('[data-page-scroll]'));
        expect(io.opts?.rootMargin).toBe('-25% 0px -74% 0px');
        expect(io.observed.map((e) => e.id)).toEqual(expect.arrayContaining(RELEASES.map((r) => `v${r.version}`)));
        expect(nodeIn(RELEASES[0].version)).toHaveAttribute('aria-current', 'location');

        cross('v16.0.9');
        expect(nodeIn('16.0.9')).toHaveAttribute('aria-current', 'location');
        expect(rail().querySelectorAll('[aria-current]')).toHaveLength(1);
        expect(document.querySelector('[data-release-card="16.0.9"]')).toHaveAttribute('data-in-view');
        expect(document.querySelector(`[data-release-card="${RELEASES[0].version}"]`)).not.toHaveAttribute('data-in-view');

        // A kind of the branching release: the most specific row is the one marked.
        cross('-v16.0.9', 'v16.1.0', 'v16.1.0-changed');
        const changed = rail().querySelector('[data-timeline-kind="changed"]') as HTMLElement;
        expect(changed).toHaveAttribute('aria-current', 'location');
        expect(nodeIn('16.1.0')).not.toHaveAttribute('aria-current');
        expect(rail().querySelectorAll('[aria-current]')).toHaveLength(1);

        // The history lights its one panel.
        cross('-v16.1.0', '-v16.1.0-changed', 'v15.0.0');
        expect(nodeIn('15.0.0')).toHaveAttribute('aria-current', 'location');
        expect(document.querySelector('[data-release-card="previous"]')).toHaveAttribute('data-in-view');
    });

    it('a change of place draws no line again: only the shells of the releases that gain or lose the light', () => {
        render(<ChangeLogView />);
        const before = lineRenders.n;
        expect(before).toBe(RELEASES.reduce((n, r) => n + r.lines.length, 0));
        cross(`-v${RELEASES[0].version}`, 'v16.0.9');
        cross('-v16.0.9', 'v16.0.0', 'v16.0.0-changed');
        cross('-v16.0.0', '-v16.0.0-changed', 'v15.0.0');
        expect(nodeIn('15.0.0')).toHaveAttribute('aria-current', 'location');
        expect(lineRenders.n).toBe(before);
    });

    it('a press\'s hairline draws once: gone when the reader moves on, not drawn again on the way back', () => {
        Object.defineProperty(HTMLElement.prototype, 'onscrollend', { configurable: true, writable: true, value: null });
        try {
            render(<ChangeLogView />);
            const section = document.getElementById('v16.0.9') as HTMLElement;
            fireEvent.click(nodeIn('16.0.9'));
            expect(section.querySelector('[data-arrived]')).not.toBeNull();
            // The scroll the press started ends: the light follows the reading band again.
            act(() => { document.querySelector('[data-page-scroll]')?.dispatchEvent(new Event('scrollend')); });
            cross('-v16.0.9', 'v16.0.0');
            expect(section.querySelector('[data-arrived]')).toBeNull();
            cross('-v16.0.0', 'v16.0.9');
            expect(nodeIn('16.0.9')).toHaveAttribute('aria-current', 'location');
            expect(section.querySelector('[data-arrived]')).toBeNull();
            // Another press draws it again.
            fireEvent.click(nodeIn('16.0.9'));
            expect(section.querySelector('[data-arrived]')).not.toBeNull();
        } finally {
            delete (HTMLElement.prototype as { onscrollend?: unknown }).onscrollend;
        }
    });
});

describe('sticking', () => {
    class FakeRO {
        constructor(public cb: ResizeObserverCallback) {}
        observe() { /* none */ }
        unobserve() { /* none */ }
        disconnect() { /* none */ }
    }
    const heights = (railHeight: number) => {
        vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
            return this.matches('nav[data-release-rail="rail"]') ? railHeight : 0;
        });
        vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: Element) {
            return this.hasAttribute('data-page-scroll') ? 700 : 0;
        });
    };

    it('one scroller, the page\'s; the rail sticks inside it with no overflow of its own', () => {
        const { container } = render(<ChangeLogView />);
        expectPageScrolls(container, rail());
        expect(rail()).toHaveClass('sticky', 'top-(--rail-top)', 'self-start');
        for (let n: HTMLElement | null = rail(); n && !n.hasAttribute('data-page-scroll'); n = n.parentElement) {
            expect(n.className, n.tagName).not.toMatch(/\boverflow-/);
        }
        // No ResizeObserver to measure with: 16px.
        expect(rail().style.getPropertyValue('--rail-top')).toBe('16px');
    });

    it('16px while it fits; bottom-aligned (a negative top) when it does not', () => {
        vi.stubGlobal('ResizeObserver', FakeRO);
        heights(560);
        render(<ChangeLogView />);
        expect(rail().style.getPropertyValue('--rail-top')).toBe('16px');
        cleanup();
        vi.restoreAllMocks();
        heights(900);
        render(<ChangeLogView />);
        expect(rail().style.getPropertyValue('--rail-top')).toBe('-216px');
    });
});
