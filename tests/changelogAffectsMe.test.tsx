import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';

// =============================================================================
// Affects me, computed from the org's switches and the reader's permissions, the navigation's two inputs. A line with a
// module the org runs without, or a permission the reader does not hold, does not affect them; a Client (by the system Client
// role id, who holds no staff permission) never reads about the ban hammer under Affects me again.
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
const { affectsReader } = await import('../lib/changelog/readerFacts');
const { RELEASES } = await import('../lib/changelog/releases');

beforeEach(resetChangelogWorld);
afterEach(cleanup);

const gate = (perms: string[], features: Record<string, { enabled?: boolean }>, governmentsEnabled = false, isClient = false) =>
    ({ hasPermission: (p: string) => perms.includes(p), isClient, features, governmentsEnabled });

describe('affectsReader: the module on and the permission held', () => {
    it('both inputs decide; a line with neither touches everyone', () => {
        expect(affectsReader({ module: 'wiki', permission: 'wiki:view' }, gate(['wiki:view'], {}))).toBe(true);
        expect(affectsReader({ module: 'wiki', permission: 'wiki:view' }, gate(['wiki:view'], { wiki: { enabled: false } }))).toBe(false);
        expect(affectsReader({ module: 'wiki', permission: 'wiki:view' }, gate([], {}))).toBe(false);
        expect(affectsReader({ module: 'academy', permission: null }, gate([], {}))).toBe(false); // academy is off until switched on
        expect(affectsReader({ module: 'academy', permission: null }, gate([], { academy: { enabled: true } }))).toBe(true);
        expect(affectsReader({ module: 'government', permission: 'gov:view' }, gate(['gov:view'], {}, true))).toBe(true);
        expect(affectsReader({ module: 'government', permission: 'gov:view' }, gate(['gov:view'], {}, false))).toBe(false);
        expect(affectsReader({ module: null, permission: null }, gate([], {}))).toBe(true);
    });
});

const banLead = 'A proper ban hammer.';
const lineWith = (lead: string) => [...document.querySelectorAll('li')].find((li) => li.querySelector('p strong')?.textContent === lead) ?? null;

describe('on screen', () => {
    it('Everything shows every line; Affects me keeps only the reader\'s, each marked "Affects you", the rest counted per version', () => {
        cl.perms = new Set(['wiki:view']);
        render(<ChangeLogView />);
        const total = RELEASES.reduce((n, r) => n + r.lines.length, 0);
        expect(document.querySelectorAll('[data-release] > ul > li')).toHaveLength(total);
        expect(lineWith(banLead)).not.toBeNull();
        expect(lineWith(banLead)?.querySelector('[data-line-affects]')).toBeNull();
        const wiki = document.querySelector('[data-release-line="wiki"]') as HTMLElement;
        expect(within(wiki).getByText('Affects you')).toBeTruthy();

        fireEvent.click(screen.getAllByRole('button', { name: /Affects me/ })[0]);
        expect(lineWith(banLead)).toBeNull();
        expect(document.querySelector('[data-release-line="wiki"]')).not.toBeNull();
        expect(document.querySelector('[data-release-line="help"]')).toBeNull(); // admin:config:roles, not held
        const shown = document.querySelectorAll('[data-release] > ul > li');
        expect([...shown].every((li) => li.hasAttribute('data-affects'))).toBe(true);
        expect(document.querySelector('[data-release="15.5.0"]')?.textContent).toMatch(/\d+ more in 15\.5\.0/);
    });

    it('a ban holder reads the ban hammer under Affects me; a Client, by the role id, never does', () => {
        cl.perms = new Set(['admin:user:ban']);
        render(<ChangeLogView />);
        fireEvent.click(screen.getAllByRole('button', { name: /Affects me/ })[0]);
        expect(lineWith(banLead)).not.toBeNull();
        cleanup();

        cl.user = { id: 6, roleId: CLIENT_ROLE };
        cl.perms = new Set(['request:create']);
        render(<ChangeLogView />);
        fireEvent.click(screen.getAllByRole('button', { name: /Affects me/ })[0]);
        expect(lineWith(banLead)).toBeNull();
        // 15.5.0's request:create line went with the condensed history; a line for every member is still hers.
        expect(lineWith('Clients only see what clients should.')).not.toBeNull();
    });

    it('a module the org runs without takes its lines out of Affects me, permission held or not', () => {
        cl.perms = new Set(['wiki:view']);
        cl.features = { wiki: { enabled: false } };
        render(<ChangeLogView />);
        expect(document.querySelector('[data-release-line="wiki"] [data-line-affects]')).toBeNull();
        fireEvent.click(screen.getAllByRole('button', { name: /Affects me/ })[0]);
        expect(document.querySelector('[data-release-line="wiki"]')).toBeNull();
    });

    it('each line shows its module and the permission it needs, in words', () => {
        render(<ChangeLogView />);
        const help = document.querySelector('[data-release-line="help"]') as HTMLElement;
        expect(help.querySelector('[data-line-permission]')?.textContent).toBe('Needs Manage Roles & Permissions');
        const wiki = document.querySelector('[data-release-line="wiki"]') as HTMLElement;
        expect(wiki.querySelector('[data-line-module]')?.textContent).toBe('Wiki');
    });
});
