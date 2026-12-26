import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, within } from '@testing-library/react';

// =============================================================================
// A line's deep link appears only where the reader can reach the screen: the view through canOpenView, a console page
// through the console's own gate, the same answers the app's link opener gives before it navigates. A link it draws opens
// through the navigation.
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
const { linkOpens } = await import('../lib/changelog/readerFacts');
const { RELEASES } = await import('../lib/changelog/releases');
const { canOpenView } = await import('../lib/viewGates');

beforeEach(resetChangelogWorld);
afterEach(cleanup);

const linkIn = (key: string) => document.querySelector(`[data-release-line="${key}"] [data-line-link]`) as HTMLElement | null;

describe('only where reachable', () => {
    it('Open the Wiki is drawn for a reader who can open the Wiki, and not without wiki:view or with the Wiki off', () => {
        cl.perms = new Set(['wiki:view']);
        render(<ChangeLogView />);
        expect(linkIn('wiki')).toHaveTextContent('Open the Wiki');
        cleanup();

        cl.perms = new Set();
        render(<ChangeLogView />);
        expect(linkIn('wiki')).toBeNull();
        expect(document.querySelector('[data-release-line="wiki"]')).not.toBeNull(); // the line stays, its link does not
        cleanup();

        cl.perms = new Set(['wiki:view']);
        cl.features = { wiki: { enabled: false } };
        render(<ChangeLogView />);
        expect(linkIn('wiki')).toBeNull();
    });

    it('a console page link follows that page\'s own gate: Permission sets for admin:config:roles alone', () => {
        cl.perms = new Set(['admin:access', 'wiki:view']);
        render(<ChangeLogView />);
        expect(linkIn('help')).toBeNull();
        cleanup();

        cl.perms = new Set(['admin:access', 'admin:config:roles']);
        render(<ChangeLogView />);
        const link = linkIn('help') as HTMLElement;
        expect(link).toHaveTextContent('Open Permission sets');
        fireEvent.click(link);
        expect(cl.openConsole).toHaveBeenCalledWith('people.sets', null, 'record');
    });

    it('a Client, by the role id, gets no member view link even holding its permission', () => {
        cl.user = { id: 6, roleId: CLIENT_ROLE };
        cl.perms = new Set(['wiki:view', 'operations:view']);
        render(<ChangeLogView />);
        expect(linkIn('wiki')).toBeNull();
        expect(linkIn('awards')).toBeNull();
    });

    it('a drawn view link opens its view', () => {
        cl.perms = new Set(['operations:view']);
        render(<ChangeLogView />);
        const line = document.querySelector('[data-release-line="awards"]') as HTMLElement;
        // 16.0.0 reads as headlines: Added shows its first six, its fold opens the rest, and a line's lead opens its link.
        expect(line).toHaveAttribute('hidden');
        fireEvent.click(document.querySelector('[data-release="16.0.0"] [data-kind-fold="added"] button') as HTMLElement);
        fireEvent.click(line.querySelector('[data-line-lead] button') as HTMLElement);
        fireEvent.click(within(line).getByRole('button', { name: /Open Operations/ }));
        expect(cl.setActiveView).toHaveBeenCalledWith('operations');
    });

    it('Open Events opens Operations on the Events tab, never the board', () => {
        cl.perms = new Set(['operations:view']);
        render(<ChangeLogView />);
        const link = linkIn('events') as HTMLElement;
        expect(link).toHaveTextContent('Open Events');
        fireEvent.click(link);
        expect(cl.openOperations).toHaveBeenCalledWith('events');
        expect(cl.setActiveView).not.toHaveBeenCalled();
    });

    it('for every line and three readers, a link is drawn exactly when the app would open its view', () => {
        const readers = [
            { hasPermission: () => true, isClient: false, features: {}, governmentsEnabled: true },
            { hasPermission: () => false, isClient: false, features: {}, governmentsEnabled: false },
            { hasPermission: (p: string) => p === 'request:create', isClient: true, features: {}, governmentsEnabled: false },
        ];
        for (const g of readers) {
            for (const l of RELEASES.flatMap((r) => r.lines)) {
                if (!l.link || l.link.to.startsWith('?')) continue;
                expect(linkOpens(l.link, g, 5), `${l.link.to}`).toBe(canOpenView(l.link.to, g));
            }
        }
    });
});
