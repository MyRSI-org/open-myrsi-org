import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

// =============================================================================
// Reported by on screen. The credits read (`changelog_credits`) is asked once for a member, never for a Client (by the system
// Client role id); each name renders through MemberChip on its line; a read that fails says so once with Try again and never
// claims nobody reported anything.
// =============================================================================

vi.mock('../lib/changelog/releases', async (importOriginal) => ({ ...(await importOriginal<object>()), ...(await import('./fixtures/releaseHistory')) }));
vi.mock('../contexts/AuthContext', async () => (await import('./fixtures/changelogHarness')).authMock());
vi.mock('../contexts/DataContext', async () => (await import('./fixtures/changelogHarness')).dataMock());
vi.mock('../contexts/NavigationContext', async () => (await import('./fixtures/changelogHarness')).navMock());
vi.mock('../contexts/GovernmentContext', async () => (await import('./fixtures/changelogHarness')).govMock());
vi.mock('../contexts/ConfigContext', async () => (await import('./fixtures/changelogHarness')).configMock());
vi.mock('../services/apiService', async () => (await import('./fixtures/changelogHarness')).apiMock());
vi.mock('../components/views/help/WhatChangedForYou', () => ({ default: () => null }));

const { cl, resetChangelogWorld, CLIENT_ROLE } = await import('./fixtures/changelogHarness');
const { default: ChangeLogView } = await import('../components/views/help/ChangeLogView');

beforeEach(resetChangelogWorld);
afterEach(cleanup);

describe('Reported by', () => {
    it('names the org\'s opted-in reporters on the line they fixed, through MemberChip', async () => {
        cl.getStateSubset.mockResolvedValue({ changelogCredits: [{ key: 'wiki', people: [{ id: 41, name: 'Cutter', avatarUrl: null }] }] });
        render(<ChangeLogView />);
        await waitFor(() => expect(document.querySelector('[data-release-line="wiki"] [data-line-credits]')).not.toBeNull());
        expect(cl.getStateSubset).toHaveBeenCalledTimes(1);
        expect(cl.getStateSubset).toHaveBeenCalledWith('changelog_credits');
        const credits = document.querySelector('[data-release-line="wiki"] [data-line-credits]') as HTMLElement;
        expect(credits).toHaveTextContent('Reported by');
        expect(credits).toHaveTextContent('Cutter');
        expect(document.querySelectorAll('[data-line-credits]')).toHaveLength(1);
    });

    it('shows on a closed line, outside its folded body', async () => {
        // The first Added line of 16.0.0: a headline, shown (not past its kind's fold), closed.
        cl.getStateSubset.mockResolvedValue({ changelogCredits: [{ key: 'intel-subjects', people: [{ id: 41, name: 'Cutter', avatarUrl: null }] }] });
        render(<ChangeLogView />);
        await waitFor(() => expect(document.querySelector('[data-release-line="intel-subjects"] [data-line-credits]')).not.toBeNull());
        const li = document.querySelector('[data-release-line="intel-subjects"]') as HTMLElement;
        expect(li.closest('[hidden]')).toBeNull();
        expect(li.querySelector('[data-line-lead] button')).toHaveAttribute('aria-expanded', 'false');
        expect(li.querySelector('[data-line-more]')).toHaveAttribute('hidden');
        const credits = li.querySelector('[data-line-credits]') as HTMLElement;
        expect(credits.closest('[hidden]')).toBeNull();
        expect(credits.closest('[data-line-more]')).toBeNull();
        expect(credits).toHaveTextContent('Cutter');
    });

    it('a Client, by the role id, is never read any names', async () => {
        cl.user = { id: 6, roleId: CLIENT_ROLE };
        render(<ChangeLogView />);
        await new Promise((r) => setTimeout(r, 0));
        expect(cl.getStateSubset).not.toHaveBeenCalled();
        expect(document.querySelector('[data-line-credits]')).toBeNull();
    });

    it('a read that fails says so once, with Try again, and reads again', async () => {
        cl.getStateSubset.mockRejectedValueOnce(new Error('500'));
        render(<ChangeLogView />);
        const alert = await screen.findByTestId('changelog-credits-failed');
        expect(alert).toHaveTextContent('Couldn’t load who reported these.');
        cl.getStateSubset.mockResolvedValue({ changelogCredits: [{ key: 'wiki', people: [{ id: 41, name: 'Cutter', avatarUrl: null }] }] });
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        await waitFor(() => expect(document.querySelector('[data-release-line="wiki"] [data-line-credits]')).not.toBeNull());
        expect(screen.queryByTestId('changelog-credits-failed')).toBeNull();
    });

    it('an answer the browser cannot land is a failure, never a calm empty', async () => {
        cl.getStateSubset.mockResolvedValue({ changelogCredits: [{ key: 'wiki', people: [{ id: 'x', name: '' }] }] });
        render(<ChangeLogView />);
        expect(await screen.findByTestId('changelog-credits-failed')).toBeTruthy();
        expect(document.querySelector('[data-line-credits]')).toBeNull();
    });
});
