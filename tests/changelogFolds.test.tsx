import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';

// =============================================================================
// The changelog redesign: how much of a release is drawn until asked. In Short every v16 line is a headline, a lead opening its
// body in place, a patch's too; in Short a kind past eight lines shows its first six and "74 more in Changed" opens the rest in
// the same list. The rest stay in the page, folded with hidden="until-found" where the browser has it, so find in page reaches
// them and opens them (beforematch). Read: In full draws every line whole, and is kept for this member in this browser.
// =============================================================================

vi.mock('../lib/changelog/releases', async (importOriginal) => ({ ...(await importOriginal<object>()), ...(await import('./fixtures/releaseHistory')) }));
vi.mock('../contexts/AuthContext', async () => (await import('./fixtures/changelogHarness')).authMock());
vi.mock('../contexts/DataContext', async () => (await import('./fixtures/changelogHarness')).dataMock());
vi.mock('../contexts/NavigationContext', async () => (await import('./fixtures/changelogHarness')).navMock());
vi.mock('../contexts/GovernmentContext', async () => (await import('./fixtures/changelogHarness')).govMock());
vi.mock('../contexts/ConfigContext', async () => (await import('./fixtures/changelogHarness')).configMock());
vi.mock('../services/apiService', async () => (await import('./fixtures/changelogHarness')).apiMock());
vi.mock('../components/views/help/WhatChangedForYou', () => ({ default: () => null }));

const { cl, resetChangelogWorld } = await import('./fixtures/changelogHarness');
const { default: ChangeLogView } = await import('../components/views/help/ChangeLogView');
const { RELEASES } = await import('../lib/changelog/releases');

const release = (v: string) => document.querySelector(`[data-release="${v}"]`) as HTMLElement;
const kindList = (v: string, type: string) => release(v).querySelector(`:scope > ul[data-change-type="${type}"]`) as HTMLElement;
const items = (ul: HTMLElement) => [...ul.querySelectorAll(':scope > li')] as HTMLElement[];
const foldOf = (v: string, type: string) => release(v).querySelector(`[data-kind-fold="${type}"] button`) as HTMLButtonElement | null;
const countOf = (v: string, type: string) => (RELEASES.find((r) => r.version === v)?.lines ?? []).filter((l) => l.type === type).length;
const READ_KEY = 'myrsi.changelog.read.5';

const realScroll = Element.prototype.scrollIntoView;
let scrolled: ReturnType<typeof vi.fn>;
beforeEach(() => {
    resetChangelogWorld();
    scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled as unknown as typeof Element.prototype.scrollIntoView;
});
afterEach(() => {
    cleanup();
    Element.prototype.scrollIntoView = realScroll;
    delete (HTMLElement.prototype as { onbeforematch?: unknown }).onbeforematch;
});

describe('Short', () => {
    it('16.0.0\'s Changed shows its first six; the rest stay in the same list, folded, and its fold opens and closes them', () => {
        render(<ChangeLogView />);
        const ul = kindList('16.0.0', 'changed');
        const total = countOf('16.0.0', 'changed');
        expect(items(ul)).toHaveLength(total);
        expect(items(ul).slice(0, 6).every((li) => !li.hasAttribute('hidden'))).toBe(true);
        expect(items(ul).slice(6).every((li) => li.hasAttribute('hidden'))).toBe(true);
        const fold = foldOf('16.0.0', 'changed') as HTMLButtonElement;
        expect(fold).toHaveTextContent(`${total - 6} more in Changed`);
        expect(fold).toHaveAttribute('aria-expanded', 'false');
        expect(fold).toHaveAttribute('aria-controls', ul.id);

        fireEvent.click(fold);
        expect(items(ul).every((li) => !li.hasAttribute('hidden'))).toBe(true);
        expect(fold).toHaveTextContent('Show fewer');
        expect(fold).toHaveAttribute('aria-expanded', 'true');
        // The rows it opened rise in, 20ms apart, the run capped.
        expect(items(ul)[6]).toHaveClass('animate-rise');
        expect(items(ul)[5]).not.toHaveClass('animate-rise');
        expect(items(ul).at(-1)?.style.animationDelay).toBe('240ms');

        // "Show fewer" folds first and then brings the kind back into view, so the scroll measures the folded kind (a browser
        // without scroll anchoring would otherwise leave the reader thousands of pixels below it).
        const heading = document.getElementById('v16.0.0-changed-heading');
        const foldedAtScroll: boolean[] = [];
        scrolled.mockImplementation(function (this: Element) {
            if (this === heading) foldedAtScroll.push(items(ul).slice(6).every((li) => li.hasAttribute('hidden')));
        });
        fireEvent.click(fold);
        expect(items(ul).slice(6).every((li) => li.hasAttribute('hidden'))).toBe(true);
        expect(fold).toHaveTextContent(`${total - 6} more in Changed`);
        expect(scrolled.mock.contexts.at(-1)).toBe(heading);
        expect(foldedAtScroll).toEqual([true]);
    });

    it('a body rises in on the reader\'s own press only: never again when Read comes back to Short, never when found in page', () => {
        render(<ChangeLogView />);
        const li = items(kindList('16.0.0', 'added'))[0];
        const lead = () => li.querySelector('[data-line-lead] button') as HTMLButtonElement;
        const inner = () => li.querySelector('[data-line-more] > div') as HTMLElement;
        fireEvent.click(lead());
        expect(inner()).toHaveClass('animate-rise');
        fireEvent.click(screen.getByRole('radio', { name: 'In full' }));
        expect(inner()).not.toHaveClass('animate-rise');
        fireEvent.click(screen.getByRole('radio', { name: 'Short' }));
        expect(lead()).toHaveAttribute('aria-expanded', 'true');
        expect(inner()).not.toHaveClass('animate-rise');
        // A fold opened by the reader, then In full and back: its rows are simply there.
        const fold = foldOf('16.0.0', 'fixed') as HTMLButtonElement;
        fireEvent.click(fold);
        expect(items(kindList('16.0.0', 'fixed'))[6]).toHaveClass('animate-rise');
        fireEvent.click(screen.getByRole('radio', { name: 'In full' }));
        fireEvent.click(screen.getByRole('radio', { name: 'Short' }));
        expect(foldOf('16.0.0', 'fixed')).toHaveTextContent('Show fewer');
        expect(items(kindList('16.0.0', 'fixed'))[6]).not.toHaveClass('animate-rise');
        // A closed body the browser found opens without rising.
        const other = items(kindList('16.0.0', 'added'))[1];
        fireEvent(other.querySelector('[data-line-more]') as HTMLElement, new Event('beforematch'));
        expect(other.querySelector('[data-line-lead] button')).toHaveAttribute('aria-expanded', 'true');
        expect(other.querySelector('[data-line-more] > div')).not.toHaveClass('animate-rise');
    });

    it('every kind of 16.0.0 folds, and a patch\'s long kind too; eight lines or fewer never fold; the history never folds', () => {
        render(<ChangeLogView />);
        for (const type of ['added', 'changed', 'fixed', 'security']) {
            expect(foldOf('16.0.0', type)).toHaveTextContent(`${countOf('16.0.0', type) - 6} more in `);
        }
        expect(foldOf('16.0.1', 'fixed')).toHaveTextContent(`${countOf('16.0.1', 'fixed') - 6} more in Fixed`);
        expect(foldOf('16.0.1', 'security')).toBeNull();
        expect(document.querySelectorAll('[data-release-card="previous"] [data-kind-fold]')).toHaveLength(0);
    });

    it('every v16 line is a headline that opens in place, a patch\'s too', () => {
        render(<ChangeLogView />);
        const li = items(kindList('16.0.0', 'added'))[0];
        const lead = li.querySelector('[data-line-lead] button') as HTMLButtonElement;
        const more = li.querySelector('[data-line-more]') as HTMLElement;
        expect(lead).toHaveAttribute('aria-expanded', 'false');
        expect(lead).toHaveAttribute('aria-controls', more.id);
        expect(more).toHaveAttribute('hidden');
        fireEvent.click(lead);
        expect(lead).toHaveAttribute('aria-expanded', 'true');
        expect(more).not.toHaveAttribute('hidden');
        expect(within(more).getByText((_, el) => el?.hasAttribute('data-line-body') ?? false)).toBeInTheDocument();
        fireEvent.click(lead);
        expect(more).toHaveAttribute('hidden');

        for (const v of RELEASES.filter((r) => /^16\.0\.[1-9]\d*$/.test(r.version)).map((r) => r.version)) {
            const rows = [...release(v).querySelectorAll(':scope > ul > li')];
            expect(rows.length, v).toBeGreaterThan(0);
            // Every patch line is a closed headline in Short.
            for (const row of rows) {
                const button = row.querySelector('[data-line-lead] button');
                expect(button, `${v}: ${row.textContent}`).not.toBeNull();
                expect(button).toHaveAttribute('aria-expanded', 'false');
                expect(row.querySelector('[data-line-more]')).toHaveAttribute('hidden');
            }
        }
        const patchLead = release('16.0.1').querySelector('[data-line-lead] button') as HTMLButtonElement;
        fireEvent.click(patchLead);
        expect(patchLead).toHaveAttribute('aria-expanded', 'true');
        expect(patchLead.closest('li')?.querySelector('[data-line-more]')).not.toHaveAttribute('hidden');
        // The history: a lead with a body opens it; a line with nothing to open has no button (14.8.0's two).
        const empty = (RELEASES.find((r) => r.version === '14.8.0')?.lines ?? []).filter((l) => l.body === '').length;
        expect(empty).toBe(2);
        expect([...release('14.8.0').querySelectorAll(':scope > ul > li')].filter((l) => l.querySelector('[data-line-lead] button') === null)).toHaveLength(empty);
        expect(release('15.6.0').querySelectorAll('[data-line-lead] button').length).toBe(release('15.6.0').querySelectorAll(':scope > ul > li').length);
    });
});

describe('Read: In full', () => {
    it('draws every line of every release whole, nothing folded; kept for this member, not another', () => {
        render(<ChangeLogView />);
        fireEvent.click(screen.getByRole('radio', { name: 'In full' }));
        expect(document.querySelectorAll('[data-release-line][hidden], li[data-affects][hidden]')).toHaveLength(0);
        expect([...document.querySelectorAll('[data-release] > ul > li')].every((li) => !li.hasAttribute('hidden'))).toBe(true);
        expect(document.querySelectorAll('[data-kind-fold]')).toHaveLength(0);
        expect(document.querySelectorAll('[data-line-lead] button')).toHaveLength(0);
        expect([...document.querySelectorAll('[data-line-more]')].every((m) => !m.hasAttribute('hidden'))).toBe(true);
        expect(window.localStorage.getItem(READ_KEY)).toBe('full');
        cleanup();

        render(<ChangeLogView />);
        expect(screen.getByRole('radio', { name: 'In full' })).toHaveAttribute('aria-checked', 'true');
        expect(document.querySelectorAll('[data-kind-fold]')).toHaveLength(0);
        cleanup();

        cl.user = { id: 6, roleId: 2 };
        render(<ChangeLogView />);
        expect(screen.getByRole('radio', { name: 'Short' })).toHaveAttribute('aria-checked', 'true');
        expect(foldOf('16.0.0', 'changed')).not.toBeNull();
        fireEvent.click(screen.getByRole('radio', { name: 'Short' }));
        expect(window.localStorage.getItem('myrsi.changelog.read.6')).toBe('short');
    });

    it('a storage that refuses keeps nothing and still reads', () => {
        const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
        const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
        render(<ChangeLogView />);
        fireEvent.click(screen.getByRole('radio', { name: 'In full' }));
        expect(document.querySelectorAll('[data-kind-fold]')).toHaveLength(0);
        get.mockRestore();
        set.mockRestore();
    });
});

describe('find in page', () => {
    it('a folded line the browser found opens its kind; a closed body found opens its line', () => {
        render(<ChangeLogView />);
        const ul = kindList('16.0.0', 'fixed');
        const folded = items(ul)[10];
        expect(folded).toHaveAttribute('hidden');
        fireEvent(folded, new Event('beforematch'));
        expect(folded).not.toHaveAttribute('hidden');
        expect(foldOf('16.0.0', 'fixed')).toHaveTextContent('Show fewer');

        const more = folded.querySelector('[data-line-more]') as HTMLElement;
        expect(more).toHaveAttribute('hidden');
        fireEvent(more, new Event('beforematch'));
        expect(more).not.toHaveAttribute('hidden');
        expect(folded.querySelector('[data-line-lead] button')).toHaveAttribute('aria-expanded', 'true');
    });

    it('hidden="until-found" where the browser has it; the plain hidden where it does not', () => {
        render(<ChangeLogView />);
        expect(items(kindList('16.0.0', 'added'))[7].getAttribute('hidden')).toBe('');
        cleanup();

        Object.defineProperty(HTMLElement.prototype, 'onbeforematch', { configurable: true, writable: true, value: null });
        render(<ChangeLogView />);
        const li = items(kindList('16.0.0', 'added'))[7];
        expect(li.getAttribute('hidden')).toBe('until-found');
        expect(li).toHaveClass('cl-until-found');
        expect(items(kindList('16.0.0', 'added'))[0].querySelector('[data-line-more]')?.getAttribute('hidden')).toBe('until-found');
    });
});
