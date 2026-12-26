import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, waitFor, cleanup } from '@testing-library/react';
import { bootSettled } from './helpers/addressBoot';

// =============================================================================
// Intelligence's address: `?view=intel&page=<page>`, the Index's advisory filter (`&has=advisory`) and a subject's file
// (`&subject=<uuid>&tab=…`; lib/addressable.ts). Ids only, never a handle. Every old address is read as its new place and the
// entry is REPLACED, never history: `?view=warrants` (Caution Notes) and a stored `setActiveView('warrants')` land on the Index
// with the advisory filter, an old tab word on its page. Driven with the real NavigationProvider and AddressableRecords, as
// governmentAddress.test.tsx drives Government.
// =============================================================================

const { addToast, gate } = vi.hoisted(() => ({
    addToast: vi.fn(),
    gate: { perms: new Set<string>(), intelOn: true, client: false },
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast }) }));
vi.mock('../services/apiService', () => ({ default: { getServiceRequest: vi.fn(), getOperation: vi.fn() } }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 3, role: 'Member', roleId: gate.client ? 1 : 2 }, hasPermission: (p: string) => gate.perms.has(p) }),
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: { intel: { enabled: gate.intelOn } }, clientRoleId: 1 } }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => vi.fn() }));

import { NavigationProvider, useNavigation } from '../contexts/NavigationContext';
import AddressableRecords from '../components/layout/AddressableRecords';
import { useOpenNotificationLink } from '../hooks/useOpenNotificationLink';
import { INTEL_PAGES, INTEL_SUBJECT_TABS, formatAddress, linkTargetView, parseAddress } from '../lib/addressable';

const here = () => window.location.pathname + window.location.search;
const setUrl = (to: string) => window.history.replaceState({}, '', to);
const SUBJECT = '3f2a1c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';

function Probe() {
    const nav = useNavigation();
    const openLink = useOpenNotificationLink();
    return (
        <div>
            <span data-testid="where">{`${nav.activeView}:${nav.intelPage}:${nav.intelHas ?? ''}:${nav.intelSubject ?? ''}:${nav.intelSubjectTab ?? ''}`}</span>
            <span data-testid="act">{nav.intelAct ?? ''}</span>
            <span data-testid="landing">{String(nav.intelLanding)}</span>
            <span data-testid="dossier">{nav.selectedDossierTarget ?? ''}</span>
            <span data-testid="place">{nav.intelPlace === null ? '' : String(nav.intelPlace)}</span>
            <span data-testid="btab">{nav.intelBulletinsTab ?? ''}</span>
            <button type="button" onClick={() => nav.openIntel('bulletins', { bulletinsTab: 'advisories' })}>tab-advisories</button>
            <button type="button" onClick={() => nav.replaceIntel('bulletins', { bulletinsTab: null })}>key-bulletins</button>
            <button type="button" onClick={() => openLink('?view=intel&page=bulletins&tab=advisories')}>link-bulletins-advisories</button>
            <button type="button" onClick={() => nav.openIntel('index', { place: 3 })}>open-place</button>
            <button type="button" onClick={() => nav.replaceIntel('index', { place: 5 })}>filter-place</button>
            <button type="button" onClick={() => nav.openIntel('index', { act: 'advisory' })}>act-advisory</button>
            <button type="button" onClick={() => nav.openIntel('index', { act: 'file' })}>act-file</button>
            <button type="button" onClick={() => nav.openIntel('index', { has: 'advisory' })}>jump-advisories</button>
            <button type="button" onClick={() => nav.openIntel('index', { subject: SUBJECT })}>open-subject</button>
            <button type="button" onClick={() => nav.viewDossier('DeadeyeDrayton')}>view-dossier</button>
            <button type="button" onClick={() => nav.openIntel('bulletins')}>open-bulletins</button>
            <button type="button" onClick={() => nav.openIntel('index')}>open-index</button>
            <button type="button" onClick={() => nav.replaceIntel('watch')}>land-watch</button>
            <button type="button" onClick={() => nav.setActiveView('warrants')}>go-warrants</button>
            <button type="button" onClick={() => nav.setActiveView('intel')}>go-intel</button>
            <button type="button" onClick={() => nav.setActiveView('dashboard')}>go-dashboard</button>
            <button type="button" onClick={() => nav.replaceIntel('index', { has: 'advisory' })}>filter-advisory</button>
            <button type="button" onClick={() => openLink('warrants')}>link-warrants</button>
            <button type="button" onClick={() => openLink('intel')}>link-intel</button>
            <button type="button" onClick={() => openLink('?view=intel&page=bulletins')}>link-bulletins</button>
            <button type="button" onClick={() => openLink(`?view=intel&subject=${SUBJECT}&tab=record`)}>link-subject</button>
        </div>
    );
}
function Authed() {
    return (
        <NavigationProvider>
            <AddressableRecords />
            <Probe />
        </NavigationProvider>
    );
}
const where = () => screen.getByTestId('where').textContent;
const click = async (label: string) => { await act(async () => { screen.getByText(label).click(); }); };
const back = async () => { await act(async () => { window.history.back(); }); };

beforeEach(() => {
    addToast.mockReset();
    sessionStorage.clear();
    setUrl('/');
    gate.perms = new Set(['intel:view', 'warrant:view']);
    gate.intelOn = true;
    gate.client = false;
});

describe('lib/addressable: Intelligence\'s pages, its filter and a subject', () => {
    it('every page round-trips, the Index included; the bare view names no page (the landing)', () => {
        for (const page of INTEL_PAGES) {
            const written = formatAddress('/', { view: 'intel', intelPage: page });
            expect(written, page).toBe(`/?view=intel&page=${page}`);
            const read = parseAddress(written.slice(1));
            expect(read.view).toBe('intel');
            expect(read.intelPage, page).toBe(page);
            expect(read.intelLegacy).toBeUndefined();
        }
        expect(formatAddress('/', { view: 'intel' })).toBe('/?view=intel');
        expect(parseAddress('?view=intel').intelPage).toBeUndefined();
    });

    it('the advisory filter rides only with the Index, and writes the Index with it', () => {
        expect(formatAddress('/', { view: 'intel', intelPage: 'index', intelHas: 'advisory' })).toBe('/?view=intel&page=index&has=advisory');
        expect(parseAddress('?view=intel&page=index&has=advisory')).toEqual({ view: 'intel', intelPage: 'index', intelHas: 'advisory' });
        expect(parseAddress('?view=intel&has=advisory')).toEqual({ view: 'intel', intelPage: 'index', intelHas: 'advisory' });
        // Another page drops it; an unknown filter is no filter.
        expect(parseAddress('?view=intel&page=bulletins&has=advisory')).toEqual({ view: 'intel', intelPage: 'bulletins' });
        expect(formatAddress('/', { view: 'intel', intelPage: 'bulletins', intelHas: 'advisory' })).toBe('/?view=intel&page=bulletins');
        expect(parseAddress('?view=intel&has=reward')).toEqual({ view: 'intel' });
    });

    it('an unknown page falls to the Index, written as the bare view', () => {
        expect(parseAddress('?view=intel&page=warrants')).toEqual({ view: 'intel' });
        expect(formatAddress('/', parseAddress('?view=intel&page=../x'))).toBe('/?view=intel');
    });

    it('a subject is an id, never a handle: the uuid is read lower-case, anything else names no subject', () => {
        const read = parseAddress(`?view=intel&subject=${SUBJECT.toUpperCase()}&tab=associates`);
        expect(read.entity).toEqual({ kind: 'subject', id: SUBJECT });
        expect(read.view).toBe('intel');
        expect(read.intelTab).toBe('associates');
        expect(formatAddress('/', read)).toBe(`/?view=intel&subject=${SUBJECT}&tab=associates`);
        for (const bad of ['DeadeyeDrayton', 'Deadeye Drayton', '12', `${SUBJECT}x`, '%00']) {
            const r = parseAddress(`?view=intel&subject=${encodeURIComponent(bad)}`);
            expect(r.entity, bad).toBeUndefined();
            expect(r.view, bad).toBe('intel');
        }
    });

    it('a subject\'s tab: each one round-trips, Assessment is never written, an unknown tab falls to it', () => {
        for (const tab of INTEL_SUBJECT_TABS) {
            const written = formatAddress('/', { entity: { kind: 'subject', id: SUBJECT }, intelTab: tab });
            expect(written, tab).toBe(tab === 'assessment' ? `/?view=intel&subject=${SUBJECT}` : `/?view=intel&subject=${SUBJECT}&tab=${tab}`);
        }
        // The AI summary is a tab of its own, so the address names it (a reload and a link keep it).
        expect(parseAddress(`?view=intel&subject=${SUBJECT}&tab=ai`).intelTab).toBe('ai');
        expect(parseAddress(`?view=intel&subject=${SUBJECT}&tab=gossip`).intelTab).toBeUndefined();
        expect(parseAddress(`?view=intel&subject=${SUBJECT}&tab=assessment`).intelTab).toBeUndefined();
    });

    it('Caution Notes (`?view=warrants`) reads as the Index on the advisory filter, marked to be replaced', () => {
        expect(parseAddress('?view=warrants')).toEqual({ view: 'intel', intelPage: 'index', intelHas: 'advisory', intelLegacy: true });
        expect(formatAddress('/', parseAddress('?view=warrants'))).toBe('/?view=intel&page=index&has=advisory');
    });

    it('an old tab word is its page, and any `tab=` on a page address is dropped (replaced)', () => {
        expect(parseAddress('?view=intel&tab=hub')).toEqual({ view: 'intel', intelPage: 'index', intelLegacy: true });
        expect(parseAddress('?view=intel&tab=bulletins')).toEqual({ view: 'intel', intelPage: 'bulletins', intelLegacy: true });
        expect(parseAddress('?view=intel&tab=zz')).toEqual({ view: 'intel', intelLegacy: true });
        expect(formatAddress('/', parseAddress('?view=intel&tab=hub'))).toBe('/?view=intel&page=index');
    });

    it("The Bulletins page's Advisories tab rides as `tab=advisories`, only with that page; Bulletins is never written", () => {
        expect(formatAddress('/', { view: 'intel', intelPage: 'bulletins', intelBulletinsTab: 'advisories' })).toBe('/?view=intel&page=bulletins&tab=advisories');
        expect(parseAddress('?view=intel&page=bulletins&tab=advisories')).toEqual({ view: 'intel', intelPage: 'bulletins', intelBulletinsTab: 'advisories' });
        expect(formatAddress('/', { view: 'intel', intelPage: 'bulletins', intelBulletinsTab: 'bulletins' })).toBe('/?view=intel&page=bulletins');
        // Another page drops it; the first tab named is an old word, dropped (replaced); a bare `tab=advisories` is no page.
        expect(formatAddress('/', { view: 'intel', intelPage: 'index', intelBulletinsTab: 'advisories' })).toBe('/?view=intel&page=index');
        expect(parseAddress('?view=intel&page=bulletins&tab=bulletins')).toEqual({ view: 'intel', intelPage: 'bulletins', intelLegacy: true });
        expect(parseAddress('?view=intel&page=index&tab=advisories')).toEqual({ view: 'intel', intelPage: 'index', intelLegacy: true });
        expect(parseAddress('?view=intel&tab=advisories')).toEqual({ view: 'intel', intelLegacy: true });
    });

    it('only `intel` reads these params; a notice link targets the view it is gated on', () => {
        expect(parseAddress('?view=fleet&page=bulletins&has=advisory')).toEqual({ view: 'fleet' });
        expect(linkTargetView(`?view=intel&subject=${SUBJECT}`, 3)).toBe('intel');
        expect(linkTargetView('?view=warrants', 3)).toBe('intel');
        expect(linkTargetView('?view=intel&page=bulletins', 3)).toBe('intel');
    });
});

describe('the boot', () => {
    it('`?view=warrants` lands on the Index with the advisory filter, and the entry is REPLACED, never a new one', async () => {
        setUrl('/?view=warrants');
        const length = window.history.length;
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('intel:index:advisory::'));
        await waitFor(() => expect(here()).toBe('/?view=intel&page=index&has=advisory'));
        expect(window.history.length).toBe(length);
        expect(addToast).not.toHaveBeenCalled();
    });

    it('an old tab word lands on its page and the entry is replaced', async () => {
        setUrl('/?view=intel&tab=hub');
        const length = window.history.length;
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('intel:index:::'));
        await waitFor(() => expect(here()).toBe('/?view=intel&page=index'));
        expect(window.history.length).toBe(length);
    });

    it('a subject\'s address opens Intelligence on it, written back lower-case with its tab', async () => {
        setUrl(`/?view=intel&subject=${SUBJECT.toUpperCase()}&tab=record`);
        render(<Authed />);
        await waitFor(() => expect(where()).toBe(`intel:index::${SUBJECT}:record`));
        await waitFor(() => expect(here()).toBe(`/?view=intel&subject=${SUBJECT}&tab=record`));
    });

    it('a viewer who holds warrant:view without Intelligence is not opened onto it', async () => {
        gate.perms = new Set(['warrant:view']);
        setUrl('/?view=warrants');
        render(<Authed />);
        await waitFor(() => expect(here()).not.toMatch(/warrants|intel/));
        expect(where()).not.toMatch(/^intel/);
    });

    it('a Client is refused whatever it holds, by the Client ROLE ID', async () => {
        gate.client = true;
        gate.perms = new Set(['intel:view', 'intel:create', 'warrant:view']);
        setUrl('/?view=intel&page=bulletins');
        render(<Authed />);
        await waitFor(() => expect(here()).not.toMatch(/intel/));
        expect(where()).not.toMatch(/^intel/);
    });

    it('Intelligence switched off: refused', async () => {
        gate.intelOn = false;
        setUrl(`/?view=intel&subject=${SUBJECT}`);
        render(<Authed />);
        await waitFor(() => expect(here()).not.toMatch(/intel/));
        expect(where()).not.toMatch(/^intel/);
    });
});

describe('moving, Back and the old key', () => {
    it('a page is one entry; walking in opens the Index with nothing set', async () => {
        setUrl('/?view=intel&page=index&has=advisory');
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('intel:index:advisory::'));
        const length = window.history.length;
        await click('open-bulletins');
        expect(here()).toBe('/?view=intel&page=bulletins');
        expect(window.history.length).toBe(length + 1);
        await click('go-dashboard');
        await click('go-intel');
        expect(where()).toBe('intel:index:::');
        expect(here()).toBe('/?view=intel');
        await back();
        await waitFor(() => expect(where()).toMatch(/^dashboard/));
    });

    it('a stored `setActiveView(\'warrants\')` is ONE entry, the new address; no `warrants` address is ever written', async () => {
        // Booted on a page of its own, so the boot has painted before the move (a dashboard boot reads the same at once).
        setUrl('/?view=intel&page=bulletins');
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('intel:bulletins:::'));
        const push = vi.spyOn(window.history, 'pushState');
        const replace = vi.spyOn(window.history, 'replaceState');
        await click('go-warrants');
        expect(where()).toBe('intel:index:advisory::');
        expect(here()).toBe('/?view=intel&page=index&has=advisory');
        // One push, the new address (the history's length depends on where earlier tests left the cursor, so the writes are counted).
        expect(push.mock.calls.map((c) => String(c[2]))).toEqual(['/?view=intel&page=index&has=advisory']);
        const written = [...push.mock.calls, ...replace.mock.calls].map((c) => String(c[2] ?? ''));
        expect(written.some((u) => /view=warrants/.test(u))).toBe(false);
        push.mockRestore();
        replace.mockRestore();
    });

    it('the Index\'s place (By place\'s way in) is an entry of its own, a change of it replaces, and a reload or Back keeps it', async () => {
        setUrl('/?view=intel&page=places');
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('intel:places:::'));
        const length = window.history.length;
        await click('open-place');
        expect(here()).toBe('/?view=intel&page=index&place=3');
        expect(screen.getByTestId('place').textContent).toBe('3');
        expect(window.history.length).toBe(length + 1);
        await click('filter-place');
        expect(here()).toBe('/?view=intel&page=index&place=5');
        expect(window.history.length).toBe(length + 1);
        // A subject's file opened from the filtered Index names no place; Back returns to the filtered Index.
        await click('open-subject');
        expect(screen.getByTestId('place').textContent).toBe('');
        await back();
        await waitFor(() => expect(screen.getByTestId('place').textContent).toBe('5'));
        expect(here()).toBe('/?view=intel&page=index&place=5');
        cleanup();
        setUrl('/?view=intel&page=index&place=9');
        render(<Authed />);
        await waitFor(() => expect(screen.getByTestId('place').textContent).toBe('9'));
        expect(screen.getByTestId('landing').textContent).toBe('false');
    });

    it("The Bulletins page's Advisories tab is an entry of its own; Back returns to Bulletins, a reload keeps it, a key replaces", async () => {
        setUrl('/?view=intel&page=bulletins');
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('intel:bulletins:::'));
        // Counted on the calls: an earlier test's Back can leave forward entries, which a push cuts (the length then lies).
        const pushes = vi.spyOn(window.history, 'pushState');
        const replaces = vi.spyOn(window.history, 'replaceState');
        await click('tab-advisories');
        expect(here()).toBe('/?view=intel&page=bulletins&tab=advisories');
        expect(screen.getByTestId('btab').textContent).toBe('advisories');
        expect(pushes.mock.calls.map((c) => c[2])).toEqual(['/?view=intel&page=bulletins&tab=advisories']);
        expect(replaces).not.toHaveBeenCalled();
        pushes.mockRestore();
        replaces.mockRestore();
        await back();
        await waitFor(() => expect(screen.getByTestId('btab').textContent).toBe(''));
        expect(here()).toBe('/?view=intel&page=bulletins');
        expect(where()).toBe('intel:bulletins:::');
        cleanup();
        setUrl('/?view=intel&page=bulletins&tab=advisories');
        render(<Authed />);
        await waitFor(() => expect(screen.getByTestId('btab').textContent).toBe('advisories'));
        expect(here()).toBe('/?view=intel&page=bulletins&tab=advisories');
        const pushed = vi.spyOn(window.history, 'pushState');
        await click('key-bulletins');
        expect(here()).toBe('/?view=intel&page=bulletins');
        expect(pushed).not.toHaveBeenCalled();
        pushed.mockRestore();
        // Another page names no tab.
        await click('open-index');
        expect(screen.getByTestId('btab').textContent).toBe('');
    });

    it('the advisory filter is a filter, not a place: setting it replaces the entry', async () => {
        setUrl('/?view=intel');
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('intel:index:::'));
        const length = window.history.length;
        await click('filter-advisory');
        expect(here()).toBe('/?view=intel&page=index&has=advisory');
        expect(window.history.length).toBe(length);
    });

    it('Back onto an old `?view=warrants` entry lands on the advisory filter and corrects that entry in place', async () => {
        setUrl('/?view=intel');
        const settled = bootSettled();
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('intel:index:::'));
        await settled();
        await act(async () => { window.history.pushState(null, '', '/?view=warrants'); });
        await click('open-bulletins');
        const length = window.history.length;
        await back();
        await waitFor(() => expect(where()).toBe('intel:index:advisory::'));
        await waitFor(() => expect(here()).toBe('/?view=intel&page=index&has=advisory'));
        expect(window.history.length).toBe(length);
    });
});

describe('⌘K, a subject chip and a dossier from inside Intelligence', () => {
    it('a flow named alone opens where the reader is: the advisories, Bulletins and their filter are kept', async () => {
        setUrl('/?view=intel&page=index&has=advisory');
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('intel:index:advisory::'));
        const push = vi.spyOn(window.history, 'pushState');
        await click('act-advisory');
        expect(where()).toBe('intel:index:advisory::');
        expect(screen.getByTestId('act').textContent).toBe('advisory');
        expect(here()).toBe('/?view=intel&page=index&has=advisory');
        await click('open-bulletins');
        await click('act-file');
        expect(where()).toBe('intel:bulletins:::');
        expect(screen.getByTestId('act').textContent).toBe('file');
        // The flows wrote nothing; only the page move did.
        expect(push.mock.calls.map((c) => String(c[2]))).toEqual(['/?view=intel&page=bulletins']);
        push.mockRestore();
    });

    it('from elsewhere a flow opens the Index (its row\'s address), and ⌘K\'s Advisories opens the filter', async () => {
        // Booted on a page of its own and painted, then walked out, so the boot never lands after the move under test.
        setUrl('/?view=intel&page=bulletins');
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('intel:bulletins:::'));
        await click('go-dashboard');
        await click('act-file');
        expect(where()).toBe('intel:index:::');
        expect(screen.getByTestId('act').textContent).toBe('file');
        await click('go-dashboard');
        await click('jump-advisories');
        expect(where()).toBe('intel:index:advisory::');
        expect(here()).toBe('/?view=intel&page=index&has=advisory');
    });

    it('a subject opened from inside Intelligence is a move of its own (the file is a page), so Back returns to the Index', async () => {
        setUrl('/?view=intel');
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('intel:index:::'));
        const push = vi.spyOn(window.history, 'pushState');
        await click('open-subject');
        expect(where()).toBe(`intel:index::${SUBJECT}:`);
        expect(push.mock.calls.map((c) => String(c[2]))).toEqual([`/?view=intel&subject=${SUBJECT}`]);
        // From another view it is a move of its own (one entry), as any page.
        await click('go-dashboard');
        push.mockClear();
        await click('open-subject');
        expect(push.mock.calls.map((c) => String(c[2]))).toEqual([`/?view=intel&subject=${SUBJECT}`]);
        push.mockRestore();
    });

    it('walking into Intelligence never reopens a dossier an earlier visit left; viewDossier still opens its own', async () => {
        // Booted on a page of its own and painted, then walked out, so the boot never lands after the move under test.
        setUrl('/?view=intel&page=bulletins');
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('intel:bulletins:::'));
        await click('go-dashboard');
        await click('view-dossier');
        expect(where()).toBe('intel:index:::');
        expect(screen.getByTestId('dossier').textContent).toBe('DeadeyeDrayton');
        await click('go-dashboard');
        await click('go-intel');
        expect(screen.getByTestId('dossier').textContent).toBe('');
    });
});

describe('the landing: the bare address alone', () => {
    it('walking in names no page; the landing replace and a chosen Index name theirs, so Back onto the Index keeps it', async () => {
        setUrl('/?view=intel&page=bulletins');
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('intel:bulletins:::'));
        expect(screen.getByTestId('landing').textContent).toBe('false');
        await click('go-dashboard');
        await click('go-intel');
        expect(here()).toBe('/?view=intel');
        expect(screen.getByTestId('landing').textContent).toBe('true');
        // The shell lands an org that set the watch board (IntelView): the replace names the page.
        await click('land-watch');
        expect(here()).toBe('/?view=intel&page=watch');
        expect(screen.getByTestId('landing').textContent).toBe('false');
        await click('open-index');
        expect(here()).toBe('/?view=intel&page=index');
        expect(screen.getByTestId('landing').textContent).toBe('false');
        await click('go-dashboard');
        await back();
        await waitFor(() => expect(where()).toBe('intel:index:::'));
        expect(here()).toBe('/?view=intel&page=index');
        expect(screen.getByTestId('landing').textContent).toBe('false');
    });

    it('a boot on a named Index (a refresh) is no landing; a boot on the bare address is', async () => {
        setUrl('/?view=intel&page=index');
        const { unmount } = render(<Authed />);
        await waitFor(() => expect(where()).toBe('intel:index:::'));
        expect(screen.getByTestId('landing').textContent).toBe('false');
        expect(here()).toBe('/?view=intel&page=index');
        unmount();
        setUrl('/?view=intel');
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('intel:index:::'));
        await waitFor(() => expect(screen.getByTestId('landing').textContent).toBe('true'));
        expect(here()).toBe('/?view=intel');
    });
});

describe('notification links', () => {
    it('an old bell row linking `warrants` opens the advisory filter; a bare `intel` row lands on the Index', async () => {
        setUrl('/?view=dashboard');
        render(<Authed />);
        await waitFor(() => expect(where()).toMatch(/^dashboard/));
        await click('link-warrants');
        expect(where()).toBe('intel:index:advisory::');
        await click('open-bulletins');
        await click('link-intel');
        expect(where()).toBe('intel:index:::');
    });

    it('a link to a page or a subject opens it (a subject is never the request fetch)', async () => {
        setUrl('/?view=dashboard');
        render(<Authed />);
        await waitFor(() => expect(where()).toMatch(/^dashboard/));
        await click('link-bulletins');
        expect(where()).toBe('intel:bulletins:::');
        await click('link-bulletins-advisories');
        expect(where()).toBe('intel:bulletins:::');
        expect(screen.getByTestId('btab').textContent).toBe('advisories');
        await click('link-subject');
        expect(where()).toBe(`intel:index::${SUBJECT}:record`);
        expect(screen.getByTestId('btab').textContent).toBe('');
        const api = (await import('../services/apiService')).default as unknown as { getServiceRequest: ReturnType<typeof vi.fn> };
        expect(api.getServiceRequest).not.toHaveBeenCalled();
    });

    it('a viewer who cannot open Intelligence is refused the link, and nothing moves', async () => {
        gate.perms = new Set(['warrant:view']);
        setUrl('/?view=dashboard');
        render(<Authed />);
        await waitFor(() => expect(where()).toMatch(/^dashboard/));
        await click('link-subject');
        expect(where()).toMatch(/^dashboard/);
        await click('link-warrants');
        expect(where()).toMatch(/^dashboard/);
        expect(addToast).toHaveBeenCalledTimes(2);
    });
});
