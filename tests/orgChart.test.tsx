import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { OrganizationalUnit, User } from '../types';
import { labelForView } from '../lib/navManifest';
import { expectPageScrolls } from './helpers/pageScroll';

// =============================================================================
// The Org Chart on the kit: the module header under the sidebar's own word, its three figures as facts; the kit filter bar's
// search with Expand and Collapse; the tree as nested lists whose rows keep their tier's rail; the keyboard meets a unit's fold,
// then the unit, then what is under it.
// =============================================================================

const h = vi.hoisted(() => ({
    me: null as User | null,
    permissions: [] as string[],
    units: [] as OrganizationalUnit[],
    unitsLanded: true,
    refreshRoster: vi.fn(async () => undefined),
    members: [] as User[],
    usersMeta: null as { saturated?: boolean } | null,
    viewUnitDetail: vi.fn(),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.me, hasPermission: (p: string) => h.permissions.includes(p) }),
}));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({ units: h.units, unitsLanded: h.unitsLanded, refreshRoster: h.refreshRoster, members: h.members, usersMeta: h.usersMeta, memberById: new Map(h.members.map((m) => [m.id, m])) }),
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ viewUnitDetail: h.viewUnitDetail, viewMemberProfile: vi.fn() }) }));
vi.mock('../hooks/useJumpTo', () => ({
    useViewGateContext: () => ({ hasPermission: () => true, isClient: false, features: {}, governmentsEnabled: false }),
}));

const OrganisationView = (await import('../components/views/organisation/OrganisationView')).default;

const UNITS: OrganizationalUnit[] = [
    { id: 1, name: 'Command', motto: 'First in' },
    { id: 2, name: 'Recovery Wing', parentUnitId: 1, isRestricted: true },
    { id: 3, name: 'Rescue Flight', parentUnitId: 2 },
    { id: 4, name: 'Logistics' },
];
const person = (id: number, unitId: number) => ({ id, name: `Member ${id}`, unit: { id: unitId } }) as unknown as User;

const card = (name: string) => screen.getByText(name).closest('button') as HTMLButtonElement;
const names = () => [...document.querySelectorAll('[data-unit-row]')].map((b) => b.querySelector('.truncate')?.textContent);
const search = (words: string) => fireEvent.change(screen.getByRole('searchbox', { name: 'Search units' }), { target: { value: words } });

beforeEach(() => {
    h.me = person(5, 4);
    h.permissions = [];
    h.units = UNITS;
    h.unitsLanded = true;
    h.refreshRoster.mockClear();
    h.members = [person(5, 4), person(6, 1), person(7, 3)];
    h.usersMeta = null;
    h.viewUnitDetail.mockReset();
});
afterEach(cleanup);

describe('the header', () => {
    it("is the kit's, named as the sidebar row and the app bar name the page, with the three figures as its facts", () => {
        render(<OrganisationView />);
        const bar = document.querySelector('[data-module-header]') as HTMLElement;
        const title = within(bar).getByRole('heading', { level: 1 });
        expect(title).toHaveTextContent(/^Org chart$/);
        expect(title.textContent).toBe(labelForView('org-chart'));
        expect(bar.querySelector('[data-module-glyph] .fa-sitemap')).not.toBeNull();
        expect([...bar.querySelectorAll('[data-fact]')].map((f) => f.textContent)).toEqual(['4 units', '3 personnel', '1 restricted']);
        expect(document.body.textContent).not.toMatch(/MODULE|Browse the unit hierarchy/);
        expectPageScrolls(bar.parentElement as Element, screen.getByRole('list', { name: 'Units' }));
        // The chart's body is on the one module cap and the house gutter.
        const body = screen.getByRole('list', { name: 'Units' }).closest('[data-page-body]') as HTMLElement;
        expect(body).toHaveAttribute('data-page-body', 'default');
        expect(body).toHaveClass('mx-auto', 'max-w-[1480px]', 'px-4', 'md:px-8');
    });

    it('a roster the read cut is a floor; one not here yet is not drawn as none', () => {
        h.usersMeta = { saturated: true };
        const { unmount } = render(<OrganisationView />);
        expect(screen.getByText('3+ personnel')).toBeInTheDocument();
        unmount();
        h.members = [];
        render(<OrganisationView />);
        expect(screen.queryByText(/personnel/)).toBeNull();
    });
});

describe('the tree', () => {
    it('reads in order: a unit\'s fold, the unit, then the units under it, each inside its parent\'s list item', () => {
        render(<OrganisationView />);
        expect(names()).toEqual(['Command', 'Recovery Wing', 'Rescue Flight', 'Logistics']);
        const buttons = within(screen.getByRole('list', { name: 'Units' })).getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.querySelector('.truncate')?.textContent);
        expect(buttons).toEqual(['Collapse Command', 'Command', 'Collapse Recovery Wing', 'Recovery Wing', 'Rescue Flight', 'Logistics']);
        expect(card('Command').closest('li')?.contains(card('Rescue Flight'))).toBe(true);
        expect(card('Logistics').closest('li')?.contains(card('Command'))).toBe(false);
    });

    it('a row is the kit\'s panel with its tier\'s hue on its rail alone', () => {
        render(<OrganisationView />);
        const rails = ['Command', 'Recovery Wing', 'Rescue Flight'].map((n) => {
            expect(card(n)).toHaveClass('bg-panel', 'border-line', 'border-l-[3px]');
            return [...card(n).classList].find((c) => /^border-l-[a-z]+$/.test(c));
        });
        expect(new Set(rails).size).toBe(3);
        for (const el of document.querySelectorAll('*')) expect(String(el.getAttribute('class') ?? '')).not.toMatch(/(slate|indigo|cyan|emerald|fuchsia|amber)-\d/);
    });

    it('counts a unit\'s own members and, where they differ, all under it, in words for a screen reader', () => {
        render(<OrganisationView />);
        expect(card('Command')).toHaveTextContent('1/ 2members direct and in all');
        expect(card('Logistics')).toHaveTextContent('1member');
    });

    it('says your unit and a restricted one, and opens either', () => {
        render(<OrganisationView />);
        expect(card('Logistics')).toHaveTextContent('Your unit');
        expect(card('Recovery Wing')).toHaveTextContent('Restricted');
        fireEvent.click(card('Recovery Wing'));
        expect(h.viewUnitDetail).toHaveBeenCalledWith(2);
    });

    it('a fold is a button that says its state; Collapse folds every unit and Expand opens them', () => {
        render(<OrganisationView />);
        fireEvent.click(screen.getByRole('button', { name: 'Collapse Recovery Wing' }));
        expect(screen.getByRole('button', { name: 'Expand Recovery Wing' })).toHaveAttribute('aria-expanded', 'false');
        expect(names()).toEqual(['Command', 'Recovery Wing', 'Logistics']);
        fireEvent.click(screen.getByRole('button', { name: 'Collapse' }));
        expect(names()).toEqual(['Command', 'Logistics']);
        fireEvent.click(screen.getByRole('button', { name: 'Expand' }));
        expect(names()).toEqual(['Command', 'Recovery Wing', 'Rescue Flight', 'Logistics']);
    });

    it('a chart with nothing under any unit offers neither', () => {
        h.units = [UNITS[0], UNITS[3]];
        render(<OrganisationView />);
        expect(screen.queryByRole('button', { name: /^(Expand|Collapse)/ })).toBeNull();
    });
});

describe('the search', () => {
    it('is the filter bar\'s: it narrows to a match and the units above it, opens the path, and counts the matches', () => {
        render(<OrganisationView />);
        fireEvent.click(screen.getByRole('button', { name: 'Collapse' }));
        search('rescue');
        expect(names()).toEqual(['Command', 'Recovery Wing', 'Rescue Flight']);
        expect(document.querySelector('[data-filter-count]')).toHaveTextContent('1 of 4');
        // Every path to a match is open while a search is on: nothing to expand or collapse at once.
        expect(screen.queryByRole('button', { name: 'Expand' })).toBeNull();
        search('first in');
        expect(names()).toEqual(['Command']);
    });

    it('nothing found says so with the way back; no units yet says that', () => {
        const { unmount } = render(<OrganisationView />);
        search('zzz');
        const empty = screen.getByTestId('org-chart-empty');
        expect(empty).toHaveTextContent('No unit matches that search.');
        fireEvent.click(within(empty).getByRole('button', { name: 'Clear the search' }));
        expect(names()).toHaveLength(4);
        unmount();
        h.units = [];
        render(<OrganisationView />);
        expect(screen.getByTestId('org-chart-empty')).toHaveTextContent('No units yet.');
        expect(screen.queryByRole('searchbox')).toBeNull();
    });

    it('Units no read has carried say they could not be read, with Try again (the main read), never "No units yet"', () => {
        h.units = [];
        h.unitsLanded = false;
        render(<OrganisationView />);
        const unread = screen.getByTestId('org-chart-unread');
        expect(unread).toHaveTextContent("Units couldn't be read.");
        expect(screen.queryByText(/No units yet/)).toBeNull();
        fireEvent.click(within(unread).getByRole('button', { name: 'Try again' }));
        expect(h.refreshRoster).toHaveBeenCalledTimes(1);
    });
});

// A control that goes when pressed or when its read lands leaves focus on the page's heading, never on the body.
describe('focus when the line goes', () => {
    const settleFocus = () => act(async () => { await Promise.resolve(); });

    it("units' Try again: the units land and the line goes; focus is on the Org Chart's heading", async () => {
        h.units = [];
        h.unitsLanded = false;
        const view = render(<OrganisationView />);
        const again = within(screen.getByTestId('org-chart-unread')).getByRole('button', { name: 'Try again' });
        again.focus();
        fireEvent.click(again);
        h.units = UNITS;
        h.unitsLanded = true;
        view.rerender(<OrganisationView />);
        await settleFocus();
        expect(screen.queryByTestId('org-chart-unread')).toBeNull();
        expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: 'Org chart' }));
    });

    it("Clear the search: the units come back; focus is on the Org Chart's heading", async () => {
        render(<OrganisationView />);
        search('zzz');
        const clear = within(screen.getByTestId('org-chart-empty')).getByRole('button', { name: 'Clear the search' });
        clear.focus();
        fireEvent.click(clear);
        await settleFocus();
        expect(names()).toHaveLength(4);
        expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: 'Org chart' }));
    });
});
