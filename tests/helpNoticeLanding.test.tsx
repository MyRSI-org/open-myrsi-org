import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor  } from '@testing-library/react';

// =============================================================================
// The drawn pieces left (2/2): a voicer's notice lands on the right card. "Has moved" opens What's coming on its card
// (`?view=whats-coming&card=<thread id>`), shown under Everything when the default filter would hide it; "was fixed" or "has
// shipped" opens the changelog on the line (`?view=changelog&line=<key>`). The bell offers both links (the view gate's answer),
// the target is taken once, and an address naming none, or a card no longer on the board, lands on the page as it is.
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
const { landHelp, takeHelpLanding, helpLandingOf } = await import('../lib/help/landing');
const { isNotificationLink } = await import('../lib/notificationSpine');
const { linkTargetView } = await import('../lib/addressable');

const T1 = '70000000-0000-4000-8000-000000000001';
const scrolled = vi.fn();

beforeEach(() => {
    resetChangelogWorld();
    landHelp(null);
    scrolled.mockReset();
    Element.prototype.scrollIntoView = scrolled;
});
afterEach(cleanup);

describe('the links a voicer is sent', () => {
    it('are links the bell opens, on the view the gate is asked about', () => {
        const card1 = `?view=whats-coming&card=${T1}`;
        const line = '?view=changelog&line=help';
        expect(isNotificationLink(card1)).toBe(true);
        expect(isNotificationLink(line)).toBe(true);
        expect(linkTargetView(card1, 11)).toBe('whats-coming');
        expect(linkTargetView(line, 11)).toBe('changelog');
    });

    it('name a card by its thread id and a line by its key, and nothing else', () => {
        expect(helpLandingOf(`?view=whats-coming&card=${T1.toUpperCase()}`)).toEqual({ view: 'whats-coming', target: T1 });
        expect(helpLandingOf('?view=changelog&line=help')).toEqual({ view: 'changelog', target: 'help' });
        expect(helpLandingOf('?view=whats-coming&card=not-a-thread')).toBeNull();
        expect(helpLandingOf('?view=changelog&line=../x')).toBeNull();
        expect(helpLandingOf(`?view=wiki&card=${T1}`)).toBeNull();
        expect(helpLandingOf('whats-coming')).toBeNull();
    });

    it('are taken once, by their own page, and another link clears one held', () => {
        landHelp(`?view=whats-coming&card=${T1}`);
        expect(takeHelpLanding('changelog')).toBeNull();
        expect(takeHelpLanding('whats-coming')).toBe(T1);
        expect(takeHelpLanding('whats-coming')).toBeNull();
        landHelp('?view=changelog&line=help');
        landHelp('dispatch');
        expect(takeHelpLanding('changelog')).toBeNull();
    });
});

describe('the changelog lands on the line', () => {
    it('rings and brings into view the line the notice named', async () => {
        landHelp('?view=changelog&line=help');
        render(<ChangeLogView />);
        const line = document.querySelector('[data-release-line="help"]') as HTMLElement;
        await waitFor(() => expect(line).toHaveAttribute('data-landed'));
        expect(document.querySelectorAll('[data-landed]')).toHaveLength(1);
        expect(scrolled).toHaveBeenCalled();
    });

    it('a line inside a folded kind, its body closed, opens first: its kind unfolded, the line open, focused and ringed', async () => {
        landHelp('?view=changelog&line=help');
        render(<ChangeLogView />);
        const release = document.querySelector('[data-release="16.0.0"]') as HTMLElement;
        const line = release.querySelector('[data-release-line="help"]') as HTMLElement;
        // Past the first six of 16.0.0's Added, which folds in Short: drawn unfolded from the first paint.
        const kind = release.querySelector(':scope > ul[data-change-type="added"]') as HTMLElement;
        expect(Array.from(kind.children).indexOf(line)).toBeGreaterThanOrEqual(6);
        expect(line).not.toHaveAttribute('hidden');
        expect(release.querySelector('[data-kind-fold="added"] button')).toHaveTextContent('Show fewer');
        // Its body open, so the notice's words are there to read.
        expect(line.querySelector('[data-line-lead] button')).toHaveAttribute('aria-expanded', 'true');
        expect(line.querySelector('[data-line-more]')).not.toHaveAttribute('hidden');
        await waitFor(() => expect(document.activeElement).toBe(line));
        expect(line).toHaveAttribute('data-landed');
        expect(line).toHaveClass('ring-2');
    });

    it('opened without a notice rings nothing', () => {
        render(<ChangeLogView />);
        expect(document.querySelector('[data-landed]')).toBeNull();
    });
});
