import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

// =============================================================================
// The changelog follows Keep a Changelog 1.1.0 and Semantic Versioning 2.0.0. Every version is SemVer, unique and newest
// first; every line carries one of the six kinds of change; a version's heading shows its version, title and ISO date (Undated
// without one, YANKED when pulled) and is linkable; its lines are grouped Added, Changed, Deprecated, Removed, Fixed,
// Security, an empty kind never drawn; the history before v16 is condensed to two to four lines a release.
// =============================================================================

vi.mock('../lib/changelog/releases', async (importOriginal) => ({ ...(await importOriginal<object>()), ...(await import('./fixtures/releaseHistory')) }));
vi.mock('../contexts/AuthContext', async () => (await import('./fixtures/changelogHarness')).authMock());
vi.mock('../contexts/DataContext', async () => (await import('./fixtures/changelogHarness')).dataMock());
vi.mock('../contexts/NavigationContext', async () => (await import('./fixtures/changelogHarness')).navMock());
vi.mock('../contexts/GovernmentContext', async () => (await import('./fixtures/changelogHarness')).govMock());
vi.mock('../contexts/ConfigContext', async () => (await import('./fixtures/changelogHarness')).configMock());
vi.mock('../services/apiService', async () => (await import('./fixtures/changelogHarness')).apiMock());
vi.mock('../components/views/help/WhatChangedForYou', () => ({ default: () => null }));

const { resetChangelogWorld, cl } = await import('./fixtures/changelogHarness');
const { default: ChangeLogView } = await import('../components/views/help/ChangeLogView');
const { RELEASES, CHANGE_TYPES } = await import('../lib/changelog/releases');
const { compareVersions } = await import('../lib/changelog/compareVersions');
const { stashPendingAddress, takePendingStash, holdChangelogAnchor } = await import('../lib/addressable');
type Release = (typeof RELEASES)[number];
type ReleaseLine = Release['lines'][number];

/** The regex Semantic Versioning 2.0.0 gives for a version (semver.org, "Is there a suggested regular expression?"). */
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

const KAC_ORDER = ['added', 'changed', 'deprecated', 'removed', 'fixed', 'security'];
const PRE_V16 = ['15.6.0', '15.5.0', '15.4.1', '15.3.0', '15.2.0', '15.1.0', '15.0.0', '14.8.0'];

const L = (key: string, type: ReleaseLine['type'], over: Partial<ReleaseLine> = {}): ReleaseLine =>
    ({ key, type, lead: `${key} lead.`, body: 'Body.', module: null, permission: null, link: null, ...over });

const WORLD: readonly Release[] = [
    {
        version: '2.1.0', title: 'The second minor', date: '2027-01-02',
        lines: [L('a', 'security'), L('b', 'added'), L('c', 'fixed'), L('h', 'changed', { permission: 'wiki:view' }), L('d', 'added'), L('e', 'deprecated')],
    },
    { version: '2.0.0', title: 'The relaunch', date: null, yanked: true, summary: 'Thank you for flying with us.', lines: [L('f', 'removed'), L('g', 'changed')] },
];

const card = (version: string) => document.querySelector(`[data-release="${version}"]`) as HTMLElement;
const groupsOf = (el: Element) => [...el.querySelectorAll(':scope > [data-change-group]')].map((h) => h.getAttribute('data-change-group'));
const keysIn = (el: Element, type: string) => [...el.querySelectorAll(`:scope > ul[data-change-type="${type}"] > li`)].map((li) => li.getAttribute('data-release-line'));

beforeEach(() => {
    resetChangelogWorld();
    window.history.replaceState(null, '', '/');
});
afterEach(() => {
    cleanup();
    window.history.replaceState(null, '', '/');
    vi.restoreAllMocks();
});

describe('Semantic Versioning 2.0.0', () => {
    it('the spec\'s regex reads a version as the spec does', () => {
        for (const ok of ['16.0.0', '0.1.0', '1.0.0-alpha.1', '1.0.0+build.5', '1.0.0-rc.1+sha.5114f85']) expect(SEMVER.test(ok), ok).toBe(true);
        for (const bad of ['16.0', '16', 'v16.0.0', '01.0.0', '1.01.0', '1.0.0-', '1.0.0-01', '16.0.0 ']) expect(SEMVER.test(bad), bad).toBe(false);
    });

    it('every version is SemVer, unique, and the list runs newest first, strictly', () => {
        const versions = RELEASES.map((r) => r.version);
        for (const v of versions) expect(SEMVER.test(v), v).toBe(true);
        expect(new Set(versions).size).toBe(versions.length);
        for (let i = 1; i < versions.length; i++) {
            expect(compareVersions(versions[i - 1], versions[i]), `${versions[i - 1]} before ${versions[i]}`).toBeGreaterThan(0);
        }
    });
});

describe('the lines', () => {
    it('the six kinds are Keep a Changelog\'s, in its order', () => {
        expect([...CHANGE_TYPES]).toEqual(KAC_ORDER);
    });

    it('every line carries one of the six kinds', () => {
        for (const l of RELEASES.flatMap((r) => r.lines)) expect(KAC_ORDER, l.lead).toContain(l.type);
    });

    it('the history before v16 keeps its eight releases, titles and Undated, each condensed to two to four lines', () => {
        const history = RELEASES.filter((r) => (compareVersions(r.version, '16.0.0') ?? 0) < 0);
        expect(history.map((r) => r.version)).toEqual(PRE_V16);
        for (const r of history) {
            expect(r.lines.length, r.version).toBeGreaterThanOrEqual(2);
            expect(r.lines.length, r.version).toBeLessThanOrEqual(4);
            expect(r.date, r.version).toBeNull();
            expect(r.title.trim(), r.version).not.toBe('');
        }
    });

    it('a note that is no change is a release\'s summary, never a typed line', () => {
        const leads = RELEASES.flatMap((r) => r.lines.map((l) => l.lead));
        for (const note of ['Thank you.', 'A personal note.', 'In short:', 'Built the same careful way.', 'Open Source Repo Updates.', 'Continued security hardening (June 2026).']) {
            expect(leads, note).not.toContain(note);
        }
        const v15 = RELEASES.find((r) => r.version === '15.0.0');
        expect(v15?.summary).toBe('A thank you.');
    });

    // The next version after launch was a patch, and every 16.0.x since: each line a short lead and a body of one to three
    // short sentences. 16.0.1 to 16.0.3 hold fixes and security only. From 16.0.4 a 16.0 patch may also add and change: the
    // features drawn for v16.0 and finished after launch ship as patches, not 16.1; nothing is deprecated or removed in one.
    it('every released patch of 16.0 is short lines of one to three sentences; fixes and security only before 16.0.4', () => {
        const patches = RELEASES.filter((r) => /^16\.0\.[1-9]\d*$/.test(r.version));
        expect(patches.map((r) => r.version)).toContain('16.0.1');
        for (const r of patches) {
            const kinds = Number(r.version.split('.')[2]) < 4 ? ['fixed', 'security'] : ['added', 'changed', 'fixed', 'security'];
            for (const l of r.lines) {
                expect(kinds, `${r.version} ${l.lead}`).toContain(l.type);
                expect(l.lead.trim().split(/(?<=[.!?])\s+/), l.lead).toHaveLength(1);
                const sentences = l.body.trim().split(/(?<=[.!?])\s+/).length;
                expect(sentences, l.lead).toBeGreaterThanOrEqual(1);
                expect(sentences, l.lead).toBeLessThanOrEqual(3);
            }
        }
    });

    it('only what has shipped is written: no list for the next version, and the page never speaks of one', async () => {
        expect(Object.keys(await import('../lib/changelog/releases')).filter((k) => /unreleased|upcoming|next/i.test(k))).toEqual([]);
        render(<ChangeLogView />);
        expect(document.querySelectorAll('[data-release]').length).toBe(RELEASES.length);
        expect(document.body.textContent).not.toMatch(/unreleased/i);
        expect(document.body.innerHTML).not.toMatch(/unreleased/i);
    });
});

describe('the page', () => {
    it('groups a version\'s lines in Keep a Changelog\'s order, each kind once, in the order written, an empty kind not drawn', () => {
        cl.perms = new Set(['wiki:view']);
        render(<ChangeLogView releases={WORLD} />);
        const newer = card('2.1.0');
        expect(groupsOf(newer)).toEqual(['added', 'changed', 'deprecated', 'fixed', 'security']);
        expect([...newer.querySelectorAll(':scope > [data-change-group]')].map((h) => h.textContent)).toEqual(['Added', 'Changed', 'Deprecated', 'Fixed', 'Security']);
        expect([...newer.querySelectorAll(':scope > [data-change-group]')].every((h) => h.tagName === 'H3')).toBe(true);
        expect(keysIn(newer, 'added')).toEqual(['b', 'd']);
        expect(keysIn(newer, 'security')).toEqual(['a']);
        expect(newer.querySelector('[data-change-type="removed"]')).toBeNull();
        expect(groupsOf(card('2.0.0'))).toEqual(['changed', 'removed']);
    });

    it('a kind whose every line the filter takes out is not drawn either', () => {
        render(<ChangeLogView releases={WORLD} />);
        expect(groupsOf(card('2.1.0'))).toContain('changed');
        fireEvent.click(screen.getAllByRole('button', { name: /Affects me/ })[0]);
        // h needs wiki:view, which this reader lacks: Changed goes with it, the rest stay (they touch every member).
        expect(groupsOf(card('2.1.0'))).toEqual(['added', 'deprecated', 'fixed', 'security']);
        expect(card('2.1.0').textContent).toMatch(/1 more in 2\.1\.0/);
    });

    it('every real version\'s kinds run in Keep a Changelog\'s order, each holding exactly its lines', () => {
        render(<ChangeLogView />);
        for (const r of RELEASES) {
            const el = card(r.version);
            const drawn = groupsOf(el);
            expect(drawn, r.version).toEqual(KAC_ORDER.filter((t) => r.lines.some((l) => l.type === t)));
            for (const t of drawn) {
                expect(el.querySelectorAll(`:scope > ul[data-change-type="${t}"] > li`).length, `${r.version} ${t}`).toBe(r.lines.filter((l) => l.type === t).length);
            }
        }
    });

    it('a heading shows the version, its title and its date in ISO 8601, or Undated, and YANKED only on a yanked release', () => {
        render(<ChangeLogView releases={WORLD} />);
        const newer = card('2.1.0');
        expect(newer.querySelector('h2')?.textContent).toBe('Version 2.1.0');
        expect(newer.querySelector('header')?.textContent).toContain('The second minor');
        const time = newer.querySelector('[data-release-date] time');
        expect(time?.getAttribute('datetime')).toBe('2027-01-02');
        expect(time?.textContent).toBe('2027-01-02');
        expect(newer.querySelector('[data-release-yanked]')).toBeNull();
        const older = card('2.0.0');
        expect(older.querySelector('[data-release-date]')?.textContent).toBe('Undated');
        expect(older.querySelector('[data-release-date] time')).toBeNull();
        expect(older.querySelector('[data-release-yanked]')?.textContent).toBe('YANKED');
    });

    it('a summary sits under its heading, before the first kind; a release with none draws none', () => {
        render(<ChangeLogView releases={WORLD} />);
        const older = card('2.0.0');
        const summary = older.querySelector(':scope > [data-release-summary]');
        expect(summary?.textContent).toBe('Thank you for flying with us.');
        expect(summary?.previousElementSibling?.tagName).toBe('HEADER');
        // What changed for you may stand between the summary and the first kind, in the release that holds it.
        let next = summary?.nextElementSibling ?? null;
        if (next?.getAttribute('data-testid') === 'changelog-what-changed') next = next.nextElementSibling;
        expect(next?.hasAttribute('data-change-group')).toBe(true);
        expect(card('2.1.0').querySelector('[data-release-summary]')).toBeNull();
    });

    it('Current marks the newest release alone', () => {
        render(<ChangeLogView />);
        const marked = RELEASES.filter((r) => [...card(r.version).querySelectorAll(':scope > header *')].some((el) => el.children.length === 0 && el.textContent === 'Current'));
        expect(marked.map((r) => r.version)).toEqual([RELEASES[0].version]);
    });

    it('the attribution card is last on the page, its words as they were', () => {
        render(<ChangeLogView />);
        const last = document.querySelector('[data-reading-column]')?.lastElementChild as HTMLElement;
        const text = last.textContent?.replace(/\s+/g, ' ') ?? '';
        for (const words of ['Application Attribution', 'Referral Code: STAR-2GNM-TTHD', 'STC-2955 Compliance Confirmed', 'Source Available, Noncommercial']) {
            expect(text, words).toContain(words);
        }
        expect(text).toMatch(/Built by \S+/);
        expect(last.querySelector('a[href="https://www.robertsspaceindustries.com/enlist?referral=STAR-2GNM-TTHD"]')).toHaveTextContent('STAR-2GNM-TTHD');
    });

    it('every version is linkable: its card carries the id v<version>, named by its heading', () => {
        render(<ChangeLogView />);
        const ids = RELEASES.map((r) => card(r.version).id);
        expect(ids).toEqual(RELEASES.map((r) => `v${r.version}`));
        expect(new Set(ids).size).toBe(ids.length);
        for (const r of RELEASES) {
            const el = document.getElementById(`v${r.version}`) as HTMLElement;
            expect(el.getAttribute('data-release'), r.version).toBe(r.version);
            expect(document.getElementById(el.getAttribute('aria-labelledby') ?? '')?.textContent).toBe(`Version ${r.version}`);
        }
    });

    it('Copy link copies the changelog\'s address with the version\'s anchor, and says so', async () => {
        const writeText = vi.fn(async (_text: string) => {});
        Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
        window.history.replaceState(null, '', '/?view=changelog&line=wiki');
        render(<ChangeLogView />);
        const button = card('16.0.0').querySelector('[data-copy-anchor="v16.0.0"]') as HTMLElement;
        expect(button.getAttribute('aria-label')).toBe('Copy the link to version 16.0.0');
        await act(async () => { fireEvent.click(button); });
        expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/?view=changelog#v16.0.0`);
        await waitFor(() => expect(button.textContent).toBe('Link copied'));
    });

    it('a clipboard the browser refuses says it could not copy, never that it did', async () => {
        Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn(async () => { throw new Error('denied'); }) }, configurable: true });
        Object.defineProperty(document, 'execCommand', { value: () => false, configurable: true });
        render(<ChangeLogView />);
        const button = card('15.5.0').querySelector('[data-copy-anchor="v15.5.0"]') as HTMLElement;
        await act(async () => { fireEvent.click(button); });
        await waitFor(() => expect(button.textContent).toBe('Couldn’t copy'));
    });

    it('an address naming a version opens the page on it, and a change of anchor follows; any other anchor is not followed', () => {
        const scrolled = vi.fn();
        Element.prototype.scrollIntoView = scrolled;
        window.history.replaceState(null, '', '/?view=changelog#v15.5.0');
        render(<ChangeLogView />);
        expect(document.activeElement).toBe(card('15.5.0'));
        expect(scrolled).toHaveBeenCalled();

        window.history.replaceState(null, '', '/?view=changelog#v15.0.0');
        act(() => { window.dispatchEvent(new HashChangeEvent('hashchange')); });
        expect(document.activeElement).toBe(card('15.0.0'));

        // Something else on the page that holds an id and takes focus is never the changelog's to move to.
        const elsewhere = document.createElement('button');
        elsewhere.id = 'elsewhere';
        document.body.appendChild(elsewhere);
        window.history.replaceState(null, '', '/?view=changelog#elsewhere');
        act(() => { window.dispatchEvent(new HashChangeEvent('hashchange')); });
        expect(document.activeElement).toBe(card('15.0.0'));
        elsewhere.remove();
    });

    it('a version link opened signed out still opens on its version after the sign-in', () => {
        Element.prototype.scrollIntoView = vi.fn();
        sessionStorage.clear();
        // login() parks the link (contexts/SessionContext.tsx); the Discord callback comes back stripped to the path.
        window.history.replaceState(null, '', '/?view=changelog#v15.5.0');
        stashPendingAddress(window.location.search, window.location.hash);
        window.history.replaceState(null, '', '/');
        // AddressableRecords follows the stash (the live address is empty) and holds its anchor; the boot writes the view's address.
        const { address, anchor } = takePendingStash();
        expect(address).toEqual({ view: 'changelog' });
        holdChangelogAnchor(anchor);
        window.history.replaceState(null, '', '/?view=changelog');
        render(<ChangeLogView />);
        expect(document.activeElement).toBe(card('15.5.0'));
        // Taken once: the next visit opens at the top.
        cleanup();
        render(<ChangeLogView />);
        expect(document.activeElement).not.toBe(card('15.5.0'));
    });
});
