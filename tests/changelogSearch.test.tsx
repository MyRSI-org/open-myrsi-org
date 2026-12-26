import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';

// =============================================================================
// The changelog redesign: the search in the kit FilterBar. Every word, case and accents aside, in a line's lead, its body, its
// module's name or its permission's words; the browser alone (no read, kept nowhere). While a term is set every kept line is
// drawn whole with its words marked and nothing folds; a release that keeps nothing is a stub (its header and "N more in X"), so
// every anchor keeps its target; nothing kept anywhere says so with Show everything. Clear all clears the search, Module and
// Show, never Read.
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
type Release = (typeof RELEASES)[number];
type ReleaseLine = Release['lines'][number];

const L = (key: string, over: Partial<ReleaseLine> = {}): ReleaseLine =>
    ({ key, type: 'fixed', lead: `${key} lead.`, body: 'It works.', module: null, permission: null, link: null, ...over });

const WORLD: readonly Release[] = [
    { version: '17.0.1', title: 'A fix', date: '2027-02-01', lines: [L('voice', { lead: 'Voice nets reconnect.' }), L('maps', { lead: 'Maps load sooner.' })] },
    {
        version: '17.0.0', title: 'The next one', date: '2027-01-01',
        lines: [
            L('cafe', { type: 'added', lead: 'The Café opens.', body: 'Order a café crème. It is warm.' }),
            L('intel', { type: 'added', lead: 'Files are shared.', body: 'Allies read them. Nobody else.', module: 'intel' }),
            L('hub', { type: 'changed', lead: 'A quieter board.', body: 'Fewer lines. More room.', permission: 'intel:view' }),
        ],
    },
];

const box = () => screen.getByRole('searchbox', { name: 'Search the changelog' }) as HTMLInputElement;
const type = (term: string) => fireEvent.change(box(), { target: { value: term } });
const keys = () => [...document.querySelectorAll('[data-release-line]')].map((li) => li.getAttribute('data-release-line'));
const release = (v: string) => document.querySelector(`[data-release="${v}"]`) as HTMLElement;

beforeEach(resetChangelogWorld);
afterEach(cleanup);

describe('the search', () => {
    it('every word, case and accents aside, in the lead, the body, the module name or the permission words; marked as written', () => {
        render(<ChangeLogView releases={WORLD} />);
        expect(box()).toHaveAttribute('maxLength', '80');
        type('CAFE');
        expect(keys()).toEqual(['cafe']);
        expect([...document.querySelectorAll('mark[data-search-hit]')].map((m) => m.textContent)).toEqual(['Café', 'café']);
        // The module's name (Intelligence) and the permission's words (View Intelligence Hub).
        type('intelligence');
        expect(keys()).toEqual(['intel', 'hub']);
        type('hub');
        expect(keys()).toEqual(['hub']);
        type('voice reconnect');
        expect(keys()).toEqual(['voice']);
        type('voice maps');
        expect(keys()).toEqual([]);
        // Read in the browser alone: the credits read is the only one the page made.
        expect(cl.getStateSubset).toHaveBeenCalledTimes(1);
        expect(cl.getStateSubset).toHaveBeenCalledWith('changelog_credits');
    });

    it('kept lines read whole, nothing folds, and the bar counts what is kept', () => {
        render(<ChangeLogView />);
        expect(document.querySelectorAll('[data-kind-fold]').length).toBeGreaterThan(0);
        type('wiki');
        const kept = document.querySelectorAll('[data-release] > ul > li');
        expect(kept.length).toBeGreaterThan(0);
        expect(document.querySelectorAll('[data-kind-fold]')).toHaveLength(0);
        expect(document.querySelectorAll('[data-release] li[hidden], [data-line-more][hidden]')).toHaveLength(0);
        expect(document.querySelectorAll('[data-line-lead] button')).toHaveLength(0);
        const total = RELEASES.reduce((n, r) => n + r.lines.length, 0);
        expect(document.querySelector('[data-filter-count]')).toHaveTextContent(`${kept.length} of ${total}`);
        for (const li of kept) expect(li.textContent?.toLowerCase(), li.getAttribute('data-release-line') ?? '').toMatch(/wiki/);
    });

    it('a release that keeps nothing is a stub: its header and "N more in X", its anchor kept', () => {
        render(<ChangeLogView releases={WORLD} />);
        type('cafe');
        const stub = release('17.0.1');
        expect(stub.querySelector(':scope > header')).toHaveTextContent('Version 17.0.1');
        expect(stub.querySelector('ul')).toBeNull();
        const more = stub.querySelector('[data-release-more]') as HTMLElement;
        expect(more).toHaveTextContent('2 more in 17.0.1');
        expect(release('17.0.0').querySelector('[data-release-more]')).toHaveTextContent('2 more in 17.0.0');
        fireEvent.click(within(more).getByRole('button', { name: 'Show everything' }));
        expect(box().value).toBe('');
        expect(keys()).toHaveLength(5);
    });

    it('nothing kept anywhere says so, every release still there to land on', () => {
        render(<ChangeLogView />);
        type('zzzzqqq');
        expect(screen.getByText('Nothing in the changelog matches.')).toBeInTheDocument();
        expect(document.querySelectorAll('[data-release-anchor]')).toHaveLength(RELEASES.length);
        expect(document.querySelectorAll('[data-release-line]')).toHaveLength(0);
        const buttons = screen.getAllByRole('button', { name: 'Show everything' });
        fireEvent.click(buttons[0]);
        expect(screen.queryByText('Nothing in the changelog matches.')).toBeNull();
        expect(box().value).toBe('');
    });

    it('lines the reader opened stay open when the term is cleared: the search never stores what is open', () => {
        render(<ChangeLogView />);
        const first = document.querySelector('[data-release="16.0.0"] > ul[data-change-type="added"] > li') as HTMLElement;
        const key = first.getAttribute('data-release-line') as string;
        fireEvent.click(first.querySelector('[data-line-lead] button') as HTMLElement);
        type('a');
        type('');
        const again = document.querySelector(`[data-release-line="${key}"]`) as HTMLElement;
        expect(again.querySelector('[data-line-lead] button')).toHaveAttribute('aria-expanded', 'true');
        const second = document.querySelectorAll('[data-release="16.0.0"] > ul[data-change-type="added"] > li')[1] as HTMLElement;
        expect(second.querySelector('[data-line-lead] button')).toHaveAttribute('aria-expanded', 'false');
    });

    it('Clear all clears the search, Module and Show; never Read', () => {
        render(<ChangeLogView />);
        fireEvent.click(screen.getByRole('radio', { name: 'In full' }));
        fireEvent.click(screen.getAllByRole('button', { name: /Affects me/ })[0]);
        type('wiki');
        fireEvent.click(screen.getAllByRole('button', { name: 'Clear all' })[0]);
        expect(box().value).toBe('');
        expect(screen.getByRole('radio', { name: 'In full' })).toHaveAttribute('aria-checked', 'true');
        expect(document.querySelector('[data-filter-count]')).toBeNull();
    });
});
