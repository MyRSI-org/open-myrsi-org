import React, { useState } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within, act } from '@testing-library/react';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// "Design consistency around navigation seems to be an issue everywhere"; "I had to look for [the tabs] and couldn't
// understand what I was clicking". So the rules are pinned here, each by a test that fails when it is undone.
//   - a module page opens with ONE ModuleHeader: its sections as tabs in a `nav`, the current one `aria-current="page"`
//     and the screen's one accent mark; a section the viewer cannot open is not drawn (never disabled); one section draws
//     no row; a count of null or 0 draws nothing;
//   - on a phone the sections are one button that opens a SectionSheet: it opens from the keyboard, keeps Tab inside,
//     closes on Esc and gives focus back to the button; choosing a row goes there;
//   - page tabs (TabStrip `tabs`) still rove by arrow keys, wrap and never scroll sideways, underline in ink;
//   - navigation never speaks in mono caps (a source rule over the link classes, and the rendered DOM);
//   - lib/moduleNav.ts is the one list: its gates are the existing ones (equal to fleetPages / financePages / canOpenView
//     for every permission set), every page a module had before is still reachable from it, and ⌘K reads it.

const { gate } = vi.hoisted(() => ({
    gate: { perms: new Set<string>(), role: 'Member', features: {} as Record<string, unknown>, governmentsEnabled: false },
}));
vi.mock('../contexts/AuthContext', async () => {
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    return { useAuth: () => ({ currentUser: { role: gate.role }, hasPermission: (p: string) => permissionSatisfied([...gate.perms], p) }) };
});
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: gate.features } }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: gate.governmentsEnabled } }) }));

import ModuleHeader, { MENU_ITEM, MORE_BUTTON, SECTION_BUTTON, SECTION_BUTTON_COMPACT, SECTION_CURRENT, SECTION_LINK, SECTION_OTHER, type ModuleSection } from '../components/shared/ui/surface/ModuleHeader';
import { rowBreak, sectionRowWidth } from '../components/shared/ui/surface/moduleHeaderLayout';
import TabStrip, { TAB_ACTIVE, TAB_BASE, TAB_INACTIVE } from '../components/shared/ui/surface/TabStrip';
import PageBar, { CRUMB_BACK, CRUMB_HERE } from '../components/shared/ui/surface/PageBar';
import { ModuleHeader as KitModuleHeader, SectionSheet as KitSectionSheet } from '../components/shared/ui';
import SectionSheet from '../components/shared/ui/surface/SectionSheet';
import { FINANCES_NAV, FLEET_NAV, LOGISTICS_NAV, MODULE_NAV, moduleJumpRows, sectionForAddress, visibleActions, visibleSections, type ModuleDef } from '../lib/moduleNav';
import { canOpenView, type ViewGateContext } from '../lib/viewGates';
import { CONSOLE_CRUMB_HERE } from '../components/views/admin/console/shell/ConsolePage';
import { BLUEPRINT_PAGE_VIEWS, LOGISTICS_PAGE_VIEWS } from '../lib/navManifest';
import { FLEET_PAGE_META, FLEET_TABS, canOpenFleetPage } from '../components/views/fleet/shell/fleetPages';
import { FINANCE_PAGE_META, FINANCE_TABS, canOpenFinancePage } from '../components/views/finances/shell/financePages';
import { FINANCE_PAGES, FLEET_PAGES } from '../lib/addressable';
import { NavigationProvider, useNavigation } from '../contexts/NavigationContext';
import { SearchProvider } from '../contexts/SearchContext';
import JumpTo from '../components/layout/JumpTo';
import { preloadJumpToCode } from '../components/layout/jumpToCode';
import { timeBudget } from './helpers/timeBudget';
// The palette is code of its own: here, as a first ⌘K leaves it.
await preloadJumpToCode();

const ROOT = join(__dirname, '..');
const src = (p: string) => readFileSync(join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
/** Every .ts / .tsx file under `dir`, repo-relative. */
const listFiles = (dir: string): string[] => (readdirSync(join(ROOT, dir), { recursive: true }) as string[])
    .filter((f) => /\.tsx?$/.test(f)).map((f) => join(dir, f).replace(/\\/g, '/'));

const ALL_ON = { quartermaster: { enabled: true }, warehouse: { enabled: true }, blueprints: { enabled: true }, finances: { enabled: true }, fleet: { enabled: true } };
const ctxOf = (perms: string[], extra: Partial<ViewGateContext> = {}): ViewGateContext => ({
    hasPermission: (p) => perms.includes(p), isClient: false, features: ALL_ON, governmentsEnabled: false, ...extra,
});

const SECTIONS = (current = 'warehouse', counts: Record<string, number | null> = {}): ModuleSection[] =>
    LOGISTICS_NAV.sections.map((s) => ({ key: s.key, label: s.label, icon: s.icon, purpose: s.purpose, startsGroup: s.startsGroup, current: s.key === current, count: counts[s.key], onSelect: vi.fn() }));
/** The wide section row (the tabs), inside the module's one nav. */
const rowOf = (root: ParentNode = document) => root.querySelector('[data-module-sections]') as HTMLElement;

beforeEach(() => {
    gate.perms = new Set();
    gate.role = 'Member';
    gate.features = ALL_ON;
    gate.governmentsEnabled = false;
});

describe('ModuleHeader', () => {
    it('is the kit\'s: exported from the kit index with its sheet', () => {
        expect(KitModuleHeader).toBe(ModuleHeader);
        expect(KitSectionSheet).toBe(SectionSheet);
    });

    it('draws the module as the page heading, the sections as tabs in a nav, the current one aria-current', () => {
        render(<ModuleHeader icon="fa-truck-ramp-box" title="Logistics" sections={SECTIONS()} sectionsLabel="Logistics" />);
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Logistics');
        const nav = screen.getByRole('navigation', { name: 'Logistics' });
        // One nav holds both the row and the phone's button, so a phone screen reader keeps the landmark.
        expect(nav.contains(rowOf())).toBe(true);
        expect(within(nav).getByRole('button', { name: /Logistics · 6 sections/ })).toHaveAttribute('aria-haspopup', 'dialog');
        const links = within(rowOf()).getAllByRole('button');
        expect(links.map((l) => l.textContent)).toEqual(['Overview', 'Quartermaster', 'Warehouse', 'Blueprints', 'Places', 'Movements']);
        const current = links.filter((l) => l.getAttribute('aria-current') === 'page');
        expect(current).toHaveLength(1);
        expect(current[0]).toHaveTextContent('Warehouse');
    });

    it('draws ONE accent mark in the navigation: the current section on the row, the phone button\'s icon on a phone', () => {
        const { container } = render(<ModuleHeader icon="fa-truck-ramp-box" title="Logistics" sections={SECTIONS('blueprints', { quartermaster: 6, warehouse: 3 })} sectionsLabel="Logistics"
            actions={<button type="button" className="bg-accent">Add stock</button>} />);
        const header = container.querySelector('[data-module-header]') as HTMLElement;
        const ACCENT = /^(?:text|bg|border|from|ring)-accent(?:-[a-z]+)?$/;
        // Everything the header draws except the module's glyph and the page's own buttons, which are not navigation;
        // hover and focus rings are not marks at rest.
        const marks = (skip: string) => Array.from(header.querySelectorAll<HTMLElement>('*'))
            .filter((el) => !el.closest('[data-module-glyph], [data-module-actions], dialog') && !el.closest(skip))
            .filter((el) => (el.getAttribute('class') ?? '').split(/\s+/).some((c) => !c.includes(':') && ACCENT.test(c)));
        // The wide screen (the phone's picker is display:none there): the current section alone.
        const wide = marks('[data-module-section-picker]');
        expect(wide.length).toBeGreaterThan(0);
        for (const el of wide) expect(el.closest('[aria-current="page"]'), el.outerHTML).toHaveTextContent('Blueprints');
        // The phone (the row is display:none there): the button's icon alone.
        const phone = marks('[data-module-sections]');
        expect(phone).toHaveLength(1);
        expect(phone[0].closest('[data-module-section-button]')).not.toBeNull();
        // Counts are quiet unless urgent: no amber among them either.
        expect(header.querySelectorAll('[data-section-count].text-warn')).toHaveLength(0);
        // The bar is CSS on the current link (styles/surfaces.css), the page tab's underline is ink, not the accent.
        const css = src('styles/surfaces.css');
        expect(css).toMatch(/\.sf-sec\[aria-current='page'\]::after \{[^}]*background-color: var\(--sf-accent\)/);
        expect(css).toMatch(/\.sf-tab\[aria-selected='true'\]::after \{[^}]*background-color: var\(--sf-ink-2\)/);
    });

    it('a plain click on another section selects it; the current one does nothing', () => {
        const sections = SECTIONS();
        render(<ModuleHeader icon="fa-truck-ramp-box" title="Logistics" sections={sections} sectionsLabel="Logistics" />);
        fireEvent.click(within(rowOf()).getByRole('button', { name: /Quartermaster/ }));
        fireEvent.click(within(rowOf()).getByRole('button', { name: /Warehouse/ }));
        expect(sections[1].onSelect).toHaveBeenCalledTimes(1);
        expect(sections[2].onSelect).not.toHaveBeenCalled();
    });

    it('with an href a section is a real link; a modified click keeps the browser\'s, a plain one stays in the app', () => {
        const onSelect = vi.fn();
        render(<ModuleHeader icon="fa-vault" title="Finances" sectionsLabel="Finances" sections={[
            { key: 'treasury', label: 'Treasury', icon: 'fa-coins', current: true, onSelect: vi.fn(), href: '/?view=finances' },
            { key: 'ledger', label: 'Ledger', icon: 'fa-book', onSelect, href: '/?view=finances&page=ledger' },
        ]} />);
        const ledger = screen.getByRole('link', { name: 'Ledger' });
        expect(ledger).toHaveAttribute('href', '/?view=finances&page=ledger');
        expect(screen.getByRole('link', { name: 'Treasury' })).toHaveAttribute('aria-current', 'page');
        fireEvent.click(ledger, { ctrlKey: true });
        expect(onSelect).not.toHaveBeenCalled();
        fireEvent.click(ledger);
        expect(onSelect).toHaveBeenCalledTimes(1);
    });

    it('a section the viewer cannot open is absent, never disabled or greyed', () => {
        // A member: Warehouse and Blueprints, no Quartermaster (its module off here), no Places.
        const ctx = ctxOf(['warehouse:view', 'blueprint:view'], { features: { ...ALL_ON, quartermaster: { enabled: false } } });
        const visible = visibleSections('logistics', ctx);
        const sections: ModuleSection[] = visible.map((s) => ({ key: s.key, label: s.label, icon: s.icon, current: s.key === 'warehouse', onSelect: vi.fn() }));
        const { container } = render(<ModuleHeader icon="fa-truck-ramp-box" title="Logistics" sections={sections} sectionsLabel="Logistics" />);
        const nav = screen.getByRole('navigation', { name: 'Logistics' });
        expect(within(nav).queryByText('Quartermaster')).toBeNull();
        expect(within(nav).queryByText('Places')).toBeNull();
        expect(within(rowOf()).getAllByRole('button').map((b) => b.textContent)).toEqual(sections.map((s) => s.label));
        expect(container.querySelector('[disabled], [aria-disabled="true"]')).toBeNull();
        expect(container.innerHTML).not.toMatch(/opacity-(?:40|50|60)|cursor-not-allowed|grayscale/);
    });

    it('a module with one section draws no section row and no phone button', () => {
        const { container } = render(<ModuleHeader icon="fa-rocket" title="Fleet" sectionsLabel="Fleet" sections={[{ key: 'hangar', label: 'My hangar', icon: 'fa-house-flag', current: true, onSelect: vi.fn() }]} />);
        expect(screen.queryByRole('navigation')).toBeNull();
        expect(container.querySelector('[data-module-section-button]')).toBeNull();
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/^Fleet$/);
        // ...but the header still says where you are: the one section's name beside the title.
        expect(container.querySelector('[data-module-here]')).toHaveTextContent(/^My hangar$/);
    });

    it('the one section is not named twice when it is the module itself (a Client\'s Marketplace)', () => {
        const { container } = render(<ModuleHeader icon="fa-store" title="Marketplace" sectionsLabel="Marketplace" sections={[{ key: 'm', label: 'Marketplace', icon: 'fa-store', current: true, onSelect: vi.fn() }]} />);
        expect(container.querySelector('[data-module-here]')).toBeNull();
    });

    it('a count of null or 0 draws nothing; a positive count draws, as waiting work', () => {
        const { container } = render(<ModuleHeader icon="fa-truck-ramp-box" title="Logistics" sectionsLabel="Logistics"
            sections={SECTIONS('overview', { quartermaster: 0, warehouse: null, blueprints: 4 })} />);
        const nav = container.querySelector('[data-module-sections]') as HTMLElement;
        const counts = Array.from(nav.querySelectorAll('[data-section-count]'));
        expect(counts).toHaveLength(1);
        expect(counts[0].closest('button')).toHaveTextContent('Blueprints');
        expect(counts[0]).toHaveTextContent('4 waiting');
        expect(nav.textContent).not.toMatch(/\b0\b/);
    });

    it('a count is quiet unless the work is on the viewer (urgent): amber is a state, never decoration', () => {
        const sections = SECTIONS('overview', { quartermaster: 6, warehouse: 3 }).map((s) => (s.key === 'quartermaster' ? { ...s, urgent: true } : s));
        render(<ModuleHeader icon="fa-truck-ramp-box" title="Logistics" sectionsLabel="Logistics" sections={sections} />);
        const qm = within(rowOf()).getByRole('button', { name: /Quartermaster/ }).querySelector('[data-section-count]') as HTMLElement;
        const wh = within(rowOf()).getByRole('button', { name: /Warehouse/ }).querySelector('[data-section-count]') as HTMLElement;
        expect(qm.className).toMatch(/\btext-warn\b/);
        expect(wh.className).not.toMatch(/\btext-warn\b|\bbg-warn/);
        expect(wh.className).toMatch(/\bbg-well\b/);
    });

    it('a section that needs fixing carries a Fix mark', () => {
        render(<ModuleHeader icon="fa-vault" title="Finances" sectionsLabel="Finances" sections={[
            { key: 'a', label: 'Treasury', icon: 'fa-coins', current: true, onSelect: vi.fn() },
            { key: 'b', label: 'Accounts & rules', icon: 'fa-sliders', fix: true, onSelect: vi.fn() },
        ]} />);
        expect(within(rowOf()).getByRole('button', { name: /Accounts & rules/ }).querySelector('[data-section-fix]')).toHaveTextContent('Fix');
    });

    it('the row\'s width is measured, never under: every module bar\'s row as Edge drew it, with and without counts', () => {
        // [labels, real px the row needed in Edge at 14px (content + its 48px padding), the counts it carried]. An estimate
        // under the real row wraps the tabs onto two lines at its break; one far over hides a row that would fit.
        type Counted = { count?: number; countWord?: string };
        const open: Counted[] = [{}, { count: 2, countWord: 'open' }, { count: 3, countWord: 'open' }, { count: 4, countWord: 'open' }];
        const wide: Counted[] = [{}, { count: 12, countWord: 'waiting on you' }, { count: 12, countWord: 'waiting on you' }, { count: 12, countWord: 'waiting on you' }];
        const MEASURED: Array<[string, number, Counted[], number?]> = [
            ['Overview|Quartermaster|Warehouse|Blueprints|Places|Movements', 821, [], 4],
            ['Overview|Quartermaster|Warehouse|Blueprints|Places|Movements', 1171, wide, 4],
            ['Treasury|Ledger|My money|The desk|Accounts & rules', 672, []],
            ['Treasury|Ledger|My money|The desk|Accounts & rules', 1021, wide],
            ['Overview|Elections|Legislation|Motions|Orders|Constitution', 758, []],
            ['Overview|Elections|Legislation|Motions|Orders|Constitution', 933, open],
            ['My HR|Jobs|Recruitment|Members', 488, []],
            ['Org directory|My alliances|Diplomacy|Our profile', 581, []],
            ['CAD board|MDT lookup', 422, wide],
        ];
        for (const [labels, real, counts, groupAt] of MEASURED) {
            const sections = labels.split('|').map((label, i) => ({ label, startsGroup: i === groupAt, ...(counts[i] ?? {}) }));
            const est = sectionRowWidth(sections);
            expect(est, labels).toBeGreaterThanOrEqual(real);
            expect(est - real, labels).toBeLessThanOrEqual(40);
        }
    });

    it('a count\'s word widens the row; Government\'s six sections with their "open" counts show on a 1280 laptop beside the full sidebar', () => {
        const base = [{ label: 'Overview' }, { label: 'Elections', count: 2 }];
        expect(sectionRowWidth([base[0], { ...base[1], countWord: 'waiting on you' }])).toBeGreaterThan(sectionRowWidth(base) + 70);
        const gov = ['Overview', 'Elections', 'Legislation', 'Motions', 'Orders', 'Constitution']
            .map((label, i) => ({ label, ...(i >= 1 && i <= 3 ? { count: 2, countWord: 'open' } : {}) }));
        const px = (cls: string) => Number(/\[(\d+)rem\]/.exec(cls)?.[1]) * 16;
        // The header beside the full sidebar on a 1280 laptop is 992px; beside the collapsed one at 1024, 960px.
        expect(px(rowBreak(gov).row)).toBeLessThanOrEqual(960);
        expect(rowBreak(gov).row).toBe('@min-[60rem]:block');
        expect(rowBreak(gov).button).toBe('@min-[60rem]:hidden');
    });

    it('the row shows only where it fits on one line (by the header\'s own width), else the button; never a sideways scroll', () => {
        const { container } = render(<ModuleHeader icon="fa-truck-ramp-box" title="Logistics" sections={SECTIONS('warehouse', { warehouse: 3 })} sectionsLabel="Logistics" />);
        const header = container.querySelector('[data-module-header]') as HTMLElement;
        expect(header.className.split(/\s+/)).toContain('@container');
        const row = rowOf(container);
        const at = rowBreak(SECTIONS('warehouse', { warehouse: 3 }));
        expect(row.className).toMatch(/\bhidden\b/);
        expect(row.className.split(/\s+/)).toContain(at.row);
        const picker = container.querySelector('[data-module-section-picker]') as HTMLElement;
        expect(picker.className.split(/\s+/)).toContain(at.button);
        // The two switch at the same width, so a header always draws exactly one of them.
        expect(at.row.replace(':block', '')).toBe(at.button.replace(':hidden', ''));
        expect(container.innerHTML).not.toMatch(/overflow-x-(?:auto|scroll)|flex-nowrap|snap-x/);
        const button = container.querySelector('[data-module-section-button]') as HTMLElement;
        // The label line says there are others to switch to; the count sits beside the section's name, and the total never
        // does (two numbers side by side read as one).
        expect(button.querySelector('[data-module-section-total]')?.parentElement).toHaveTextContent('Logistics · 6 sections');
        const name = within(button).getByText('Warehouse');
        expect(name.parentElement?.querySelector('[data-section-count]')).toHaveTextContent('3');
        expect(name.parentElement?.textContent).not.toMatch(/sections/);
    });

    it('the switch width follows the row: Logistics needs more room than Finances, and a tablet beside the sidebar gets the button', () => {
        const fin: ModuleSection[] = FINANCES_NAV.sections.map((s) => ({ key: s.key, label: s.label, icon: s.icon, onSelect: vi.fn() }));
        const logistics = SECTIONS('warehouse', { quartermaster: 6, warehouse: 3, blueprints: 4 });
        expect(sectionRowWidth(logistics)).toBeGreaterThan(sectionRowWidth(fin));
        const px = (cls: string) => Number(/\[(\d+)rem\]/.exec(cls)?.[1]) * 16;
        // The design review measured Logistics' row at about 910px: it must not show narrower than that (an 820px
        // window beside the sidebar gets the button).
        expect(px(rowBreak(logistics).row)).toBeGreaterThanOrEqual(910);
        expect(px(rowBreak(fin).row)).toBeLessThan(px(rowBreak(logistics).row));
    });

    it('actions sit on the right; meta is drawn at every width: its own line under the title on a phone, the title line from md', () => {
        const { container } = render(<ModuleHeader icon="fa-truck-ramp-box" title="Logistics" sections={SECTIONS()} sectionsLabel="Logistics"
            meta="3 places" actions={<button type="button">Add stock</button>} />);
        const meta = container.querySelector('[data-module-meta]') as HTMLElement;
        expect(meta).toHaveTextContent('3 places');
        // Never display:none under md (no bare `hidden`), a line of its own (`basis-full`); from md beside the title again.
        const cls = meta.className.split(/\s+/);
        expect(cls).not.toContain('hidden');
        expect(cls).toContain('basis-full');
        expect(cls).toEqual(expect.arrayContaining(['md:basis-auto', 'md:ml-auto', 'md:max-w-[40%]', 'truncate']));
        // In the title row, after the title, at every width.
        expect(meta.parentElement).toBe(container.querySelector('h1')?.parentElement);
        expect(within(container.querySelector('[data-module-actions]') as HTMLElement).getByRole('button', { name: 'Add stock' })).toBeInTheDocument();
    });
});

describe('SectionSheet (the phone)', () => {
    const openDialog = () => document.querySelector<HTMLDialogElement>('dialog[open]');

    function Harness({ onPick }: { onPick: (k: string) => void }) {
        const [current, setCurrent] = useState('warehouse');
        const sections = LOGISTICS_NAV.sections.map((s) => ({
            key: s.key, label: s.label, icon: s.icon, purpose: s.purpose, current: s.key === current,
            count: s.key === 'quartermaster' ? 6 : null,
            onSelect: () => { setCurrent(s.key); onPick(s.key); },
        }));
        return <ModuleHeader icon="fa-truck-ramp-box" title="Logistics" sections={sections} sectionsLabel="Logistics" />;
    }

    it('opens from the keyboard on the section button, naming every section with its purpose, the current one checked', () => {
        const { container } = render(<Harness onPick={vi.fn()} />);
        const button = container.querySelector('[data-module-section-button]') as HTMLButtonElement;
        expect(button).toHaveAttribute('aria-haspopup', 'dialog');
        expect(button).toHaveAttribute('aria-expanded', 'false');
        button.focus();
        // A native button activates on Enter as a click; jsdom does not synthesise it, so the press is the click it makes.
        fireEvent.keyDown(button, { key: 'Enter' });
        fireEvent.click(button);
        const dialog = openDialog();
        expect(dialog).not.toBeNull();
        expect(button).toHaveAttribute('aria-expanded', 'true');
        const list = within(dialog as HTMLElement).getByRole('navigation', { name: 'Logistics' });
        const rows = within(list).getAllByRole('button');
        expect(rows).toHaveLength(6);
        expect(rows[0]).toHaveTextContent('Each store and what waits there');
        const current = rows.filter((r) => r.getAttribute('aria-current') === 'page');
        expect(current).toHaveLength(1);
        expect(current[0]).toHaveTextContent('Warehouse');
        expect(current[0].querySelector('.fa-check')).not.toBeNull();
        expect(rows[1].querySelector('[data-section-count]')).toHaveTextContent('6');
        // It opens on the section you are in.
        expect(document.activeElement).toBe(current[0]);
    });

    it('keeps Tab inside the sheet (last wraps to first, Shift+Tab from first to last)', () => {
        const { container } = render(<Harness onPick={vi.fn()} />);
        fireEvent.click(container.querySelector('[data-module-section-button]') as HTMLButtonElement);
        const dialog = openDialog() as HTMLDialogElement;
        const focusables = Array.from(dialog.querySelectorAll<HTMLElement>('button'));
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        last.focus();
        fireEvent.keyDown(last, { key: 'Tab' });
        expect(document.activeElement).toBe(first);
        fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
        expect(document.activeElement).toBe(last);
    });

    it('closes on Esc and gives focus back to the section button', () => {
        const { container } = render(<Harness onPick={vi.fn()} />);
        const button = container.querySelector('[data-module-section-button]') as HTMLButtonElement;
        button.focus();
        fireEvent.click(button);
        const dialog = openDialog() as HTMLDialogElement;
        act(() => { fireEvent(dialog, new Event('cancel', { cancelable: true })); });
        expect(openDialog()).toBeNull();
        expect(document.activeElement).toBe(button);
        expect(button).toHaveAttribute('aria-expanded', 'false');
    });

    it('choosing a row goes there and closes the sheet', () => {
        const onPick = vi.fn();
        const { container } = render(<Harness onPick={onPick} />);
        fireEvent.click(container.querySelector('[data-module-section-button]') as HTMLButtonElement);
        const dialog = openDialog() as HTMLDialogElement;
        fireEvent.click(within(dialog).getByRole('button', { name: /Blueprints/ }));
        expect(onPick).toHaveBeenCalledWith('blueprints');
        expect(openDialog()).toBeNull();
        expect(container.querySelector('[data-module-section-button]')).toHaveTextContent('Blueprints');
    });

    it('the shared pages sit under a hairline, as on the wide row (Places starts the second group)', () => {
        render(<ModuleHeader icon="fa-truck-ramp-box" title="Logistics" sections={SECTIONS()} sectionsLabel="Logistics" />);
        fireEvent.click(document.querySelector('[data-module-section-button]') as HTMLButtonElement);
        const dialog = openDialog() as HTMLDialogElement;
        const grouped = Array.from(dialog.querySelectorAll('li[data-starts-group]'));
        expect(grouped).toHaveLength(1);
        expect(grouped[0]).toHaveTextContent('Places');
        expect(grouped[0].className).toMatch(/\bborder-t\b/);
    });

    it('a choice that lands on a page with its own header gives that page\'s title the focus (never the body)', () => {
        // Each Logistics section is its own view with its own header: the header remounts under the choice.
        function Views() {
            const [current, setCurrent] = useState('warehouse');
            const sections = LOGISTICS_NAV.sections.map((s) => ({ key: s.key, label: s.label, icon: s.icon, current: s.key === current, onSelect: () => setCurrent(s.key) }));
            return <ModuleHeader key={current} icon="fa-truck-ramp-box" title={'Logistics ' + current} sections={sections} sectionsLabel="Logistics" />;
        }
        render(<Views />);
        const button = document.querySelector('[data-module-section-button]') as HTMLButtonElement;
        button.focus();
        fireEvent.click(button);
        fireEvent.click(within(openDialog() as HTMLElement).getByRole('button', { name: /Blueprints/ }));
        const h1 = screen.getByRole('heading', { level: 1 });
        expect(h1).toHaveTextContent('Logistics blueprints');
        expect(document.activeElement).toBe(h1);
        expect(h1).toHaveAttribute('tabindex', '-1');
    });

    it('the focus mark lapses: a header mounted later, with no choice made, never takes focus', async () => {
        render(<ModuleHeader icon="fa-truck-ramp-box" title="Logistics" sections={SECTIONS()} sectionsLabel="Logistics" />);
        const button = document.querySelector('[data-module-section-button]') as HTMLButtonElement;
        fireEvent.click(button);
        // The current row: nothing to go to, no mark.
        fireEvent.click(within(openDialog() as HTMLElement).getByRole('button', { name: /Warehouse/ }));
        await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
        const other = document.createElement('button');
        document.body.appendChild(other);
        other.focus();
        render(<ModuleHeader icon="fa-vault" title="Finances" sections={[{ key: 'a', label: 'A', icon: 'fa-coins', current: true, onSelect: vi.fn() }, { key: 'b', label: 'B', icon: 'fa-book', onSelect: vi.fn() }]} sectionsLabel="Finances" />);
        expect(document.activeElement).toBe(other);
        other.remove();
    });
});

describe('TabStrip tabs: page tabs', () => {
    function Pages() {
        const [v, setV] = useState('stock');
        return <TabStrip aria-label="Warehouse pages" value={v} onChange={setV} items={[
            { key: 'stock', label: 'Stock' }, { key: 'withdrawals', label: 'Withdrawals', badge: 3, tone: 'warn' }, { key: 'catalogue', label: 'Catalogue' }, { key: 'ledger', label: 'Ledger' },
        ]} />;
    }

    it('arrow keys still move the selection and focus, and wrap', () => {
        render(<Pages />);
        const tabs = () => screen.getAllByRole('tab');
        expect(tabs()[0]).toHaveAttribute('aria-selected', 'true');
        fireEvent.keyDown(tabs()[0], { key: 'ArrowRight' });
        expect(tabs()[1]).toHaveAttribute('aria-selected', 'true');
        expect(document.activeElement).toBe(tabs()[1]);
        fireEvent.keyDown(tabs()[1], { key: 'End' });
        expect(tabs()[3]).toHaveAttribute('aria-selected', 'true');
        fireEvent.keyDown(tabs()[3], { key: 'ArrowRight' });
        expect(tabs()[0]).toHaveAttribute('aria-selected', 'true');
    });

    it('wraps on its own rule, underline in ink (sf-tab), first tab flush left; a number badge is a counted pill', () => {
        render(<Pages />);
        const list = screen.getByRole('tablist');
        expect(list.className).toMatch(/\bflex-wrap\b/);
        expect(list.className).toMatch(/\bborder-b\b/);
        expect(list.className).not.toMatch(/overflow-x|flex-nowrap/);
        const [stock, withdrawals] = screen.getAllByRole('tab');
        expect(stock.className).toMatch(/\bsf-tab\b/);
        expect(stock.className).toMatch(/\bfirst:pl-0\b/);
        expect(stock.className).not.toMatch(/\bbg-well\b/);
        expect(withdrawals.querySelector('[data-tab-count]')).toHaveTextContent('3');
        expect(withdrawals.querySelector('[data-tab-count]')?.className).toMatch(/\btext-warn\b/);
    });

    it('on a phone four tabs fit a 390px screen, and a wrapped row sits on its own rule (no orphan floating between rows)', () => {
        render(<Pages />);
        const list = screen.getByRole('tablist');
        expect(list.className.split(/\s+/)).toEqual(expect.arrayContaining(['max-md:gap-x-0', 'max-md:gap-y-1']));
        for (const tab of screen.getAllByRole('tab')) {
            // Each tab draws the line under itself, over the strip's: every row is ruled, the underline sits on it.
            expect(tab.className.split(/\s+/)).toEqual(expect.arrayContaining(['max-md:border-b', 'max-md:-mb-px', 'max-md:pr-3.5']));
            expect(tab.className).not.toMatch(/max-md:pr-\[18px\]/);
        }
        expect(src('styles/surfaces.css')).toMatch(/\.sf-tab\[aria-selected='true'\]::after \{ left: 0; right: 14px; \}/);
    });

    it('ruled={false} leaves the line to the container it sits flush on', () => {
        render(<TabStrip aria-label="x" ruled={false} value="a" onChange={() => undefined} items={[{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }]} />);
        expect(screen.getByRole('tablist').className).not.toMatch(/\bborder-b\b/);
    });

    it('pills are untouched: filter chips in mono, never page tabs', () => {
        render(<TabStrip aria-label="f" variant="pills" value="a" onChange={() => undefined} items={[{ key: 'a', label: 'All' }, { key: 'b', label: 'Open' }]} />);
        const [a] = screen.getAllByRole('tab');
        expect(a.className).toMatch(/\bfont-mono\b/);
        expect(a.className).not.toMatch(/\bsf-tab\b/);
    });
});

// A module of two sections spends one row on a phone, not two: its section button sits on the title's row, a 44px target,
// and the row of tabs (from the break up) is the only thing under it. Three or more keep the button's own row.
describe('two sections: the section button shares the title row', () => {
    const TWO = (current = 'a'): ModuleSection[] => [
        { key: 'a', label: 'Treasury', icon: 'fa-vault', current: current === 'a', count: 2, onSelect: vi.fn() },
        { key: 'b', label: 'Ledger', icon: 'fa-book', current: current === 'b', onSelect: vi.fn() },
    ];

    it('the button is on the title row beside the h1, compact and 44px; the tabs\' nav is hidden below the break, so one row is drawn', () => {
        const sections = TWO();
        const { container } = render(<ModuleHeader icon="fa-vault" title="Finances" sections={sections} sectionsLabel="Finances" />);
        const h1 = screen.getByRole('heading', { level: 1, name: 'Finances' });
        const button = container.querySelector('[data-module-section-button]') as HTMLElement;
        expect(h1.parentElement?.contains(button)).toBe(true);
        expect(button.className).toBe(SECTION_BUTTON_COMPACT);
        expect(button.className.split(/\s+/)).toContain('min-h-11');
        expect(button).toHaveTextContent('Treasury');
        // Still says there are others, to a screen reader, before it is opened.
        expect(button.querySelector('[data-module-section-total]')).toHaveTextContent('2 sections');
        const at = rowBreak(sections);
        const picker = container.querySelector('[data-module-section-picker]') as HTMLElement;
        // Not a second landmark named for the module: the tabs' nav is the one (only one of the two is drawn at any width).
        expect(picker.closest('nav')).toBeNull();
        expect(picker.className.split(/\s+/)).toContain(at.button);
        const tabsNav = container.querySelector('[data-module-nav]') as HTMLElement;
        expect(tabsNav.className.split(/\s+/)).toEqual(expect.arrayContaining(['hidden', at.row]));
        expect(tabsNav.querySelector('[data-module-section-button]')).toBeNull();
        // The title row carries the whole header's foot below the break, the tabs' gap above it.
        expect(h1.parentElement?.className.split(/\s+/)).toEqual(expect.arrayContaining(['pb-3.5', at.pad]));
        fireEvent.click(button);
        expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    it('three sections keep the full button on a row of its own under the title', () => {
        const three: ModuleSection[] = [...TWO(), { key: 'c', label: 'Statements', icon: 'fa-file', onSelect: vi.fn() }];
        const { container } = render(<ModuleHeader icon="fa-vault" title="Finances" sections={three} sectionsLabel="Finances" />);
        const h1 = screen.getByRole('heading', { level: 1, name: 'Finances' });
        const button = container.querySelector('[data-module-section-button]') as HTMLElement;
        expect(h1.parentElement?.contains(button)).toBe(false);
        expect(button.className).toBe(SECTION_BUTTON);
        expect((container.querySelector('[data-module-nav]') as HTMLElement).className.split(/\s+/)).not.toContain('hidden');
    });
});

describe('navigation never speaks in mono caps', () => {
    const NAV_CLASSES: Record<string, string> = { SECTION_LINK, SECTION_CURRENT, SECTION_OTHER, SECTION_BUTTON, SECTION_BUTTON_COMPACT, MORE_BUTTON, MENU_ITEM, TAB_BASE, TAB_ACTIVE, TAB_INACTIVE, CRUMB_BACK, CRUMB_HERE };

    it('the link classes carry no font-mono, no uppercase, no letter-spaced caps', () => {
        for (const [name, cls] of Object.entries(NAV_CLASSES)) {
            expect(cls, name).not.toMatch(/\bfont-mono\b/);
            expect(cls, name).not.toMatch(/\buppercase\b/);
            expect(cls, name).not.toMatch(/tracking-\[0\.1/);
        }
    });

    it('the source: no font-mono or uppercase anywhere in the navigation parts but the allowed facts (meta, counts, Fix, pills)', () => {
        const header = src('components/shared/ui/surface/ModuleHeader.tsx');
        // Every <a> and <button> in the header takes its class from the exported constants.
        const tags = [...header.matchAll(/<(?:a|button)\s[\s\S]*?className=\{([^}]*)\}/g)].map((m) => m[1]);
        expect(tags.length).toBeGreaterThanOrEqual(3);
        for (const t of tags) expect(t).toMatch(/^(?:cls|SECTION_BUTTON|MORE_BUTTON|MENU_ITEM)$/);
        // Every line that says font-mono or uppercase is one of the allowed facts; a label span gaining it fails.
        const ALLOWED: Record<string, RegExp[]> = {
            'components/shared/ui/surface/ModuleHeader.tsx': [/data-module-meta=""/],
            'components/shared/ui/surface/SectionSheet.tsx': [/data-section-count=""/, /data-section-fix=""/],
            'components/shared/ui/surface/TabStrip.tsx': [/^const COUNT = /, /^const PILL_BASE = /, /if \(pills\) badge = /],
            'components/views/admin/console/shell/ConsolePage.tsx': [/font-mono font-medium text-\[11\.5px\] text-mute/, /font-mono text-\[11px\] text-faint">\{meta\}/],
        };
        for (const [file, allowed] of Object.entries(ALLOWED)) {
            const lines = src(file).split('\n').filter((l) => /\bfont-mono\b|\buppercase\b/.test(l) && !/^\s*(?:\/\/|\*|\/\*)/.test(l));
            for (const l of lines) expect(allowed.some((re) => re.test(l.trim())), file + ': ' + l.trim()).toBe(true);
        }
        const strip = src('components/shared/ui/surface/TabStrip.tsx');
        // The phone grid adds only a divider's hairline (a pseudo-element, no type at all).
        expect(strip).toMatch(/: cx\(tabBase, active \? TAB_ACTIVE : TAB_INACTIVE, FOCUS, grid && item\.divider && GRID_DIVIDER\)/);
        expect(strip.match(/const GRID_DIVIDER = '([^']*)'/)?.[1]).not.toMatch(/font-|uppercase|text-/);
        // The phone grid's tab is the same tab (TAB_BASE with its phone padding swapped), never a mono one.
        expect(strip).toMatch(/const tabBase = grid \? TAB_GRID_BASE : TAB_BASE;/);
        expect(strip).toMatch(/const TAB_GRID_BASE = TAB_BASE\.replace\('max-md:px-0 max-md:pr-3\.5', 'max-md:px-1 max-md:justify-center'\);/);
        const bar = src('components/shared/ui/surface/PageBar.tsx');
        expect(bar).toMatch(/const word = last \? CRUMB_HERE : CRUMB_BACK;/);
        expect(CONSOLE_CRUMB_HERE).not.toMatch(/\bfont-mono\b|\buppercase\b/);
    });

    it("every page tab reaches the phone's 44px tap floor, in a wrapping strip and in the phone grid alike, and only once", () => {
        const items = [{ key: 'a', label: 'Stock' }, { key: 'b', label: 'Ledger', divider: true }, { key: 'c', label: 'Places' }];
        render(
            <>
                <TabStrip aria-label="wrapping" value="a" onChange={() => undefined} items={items} />
                <TabStrip aria-label="grid" phoneGrid value="a" onChange={() => undefined} items={items} />
            </>,
        );
        for (const name of ['wrapping', 'grid']) {
            const tabs = within(screen.getByRole('tablist', { name })).getAllByRole('tab');
            expect(tabs).toHaveLength(3);
            for (const t of tabs) expect(t.className.split(/\s+/).filter((c) => c === 'max-md:min-h-11'), `${name}: ${t.textContent}`).toHaveLength(1);
        }
    });

    it('rendered: no navigating word in the header, the page tabs or the crumbs is mono', () => {
        const { container } = render(
            <>
                <ModuleHeader icon="fa-truck-ramp-box" title="Logistics" sections={SECTIONS()} sectionsLabel="Logistics" />
                <TabStrip aria-label="pages" value="a" onChange={() => undefined} items={[{ key: 'a', label: 'Stock' }, { key: 'b', label: 'Ledger' }]} />
                <PageBar icon="fa-truck-ramp-box" crumbs={[{ label: 'Logistics', onClick: () => undefined }, { label: 'Q-Record' }]} />
            </>,
        );
        // The sheet's rows too.
        fireEvent.click(container.querySelector('[data-module-section-button]') as HTMLButtonElement);
        const sheetRows = Array.from(document.querySelectorAll('dialog[open] nav button'));
        expect(sheetRows).toHaveLength(6);
        const navigating = [
            ...Array.from(container.querySelectorAll('[data-module-sections] button, [data-module-section-button]')),
            ...screen.getAllByRole('tab'),
            ...Array.from(container.querySelectorAll('nav[aria-label="Breadcrumb"] button, nav[aria-label="Breadcrumb"] h1')),
            ...sheetRows,
        ];
        expect(navigating.length).toBeGreaterThanOrEqual(16);
        // Every word inside them, not only the button's own class: a label span gaining mono caps fails. A count's
        // digits and the Fix mark are facts, not words that navigate.
        for (const el of navigating) {
            for (const node of [el, ...Array.from(el.querySelectorAll('*'))]) {
                if (node.closest('[data-section-count], [data-section-fix], [data-tab-count]')) continue;
                expect(node.getAttribute('class') ?? '', node.outerHTML).not.toMatch(/\bfont-mono\b|\buppercase\b/);
            }
        }
    });
});

describe('PageBar: crumbs only for a record page', () => {
    it('crumbs speak sentence case, the way back first, the page you are on as the h1', () => {
        const back = vi.fn();
        render(<PageBar icon="fa-rocket" crumbs={[{ label: 'Fleet', onClick: back }, { label: 'Cutlass Black' }]} />);
        const h1 = screen.getByRole('heading', { level: 1 });
        expect(h1).toHaveTextContent('Cutlass Black');
        expect(h1.className).not.toMatch(/uppercase/);
        fireEvent.click(screen.getByRole('button', { name: 'Fleet' }));
        expect(back).toHaveBeenCalled();
        expect(screen.queryByRole('navigation', { name: 'Sections' })).toBeNull();
    });

    it('The deprecated section links are gone (every module is on ModuleHeader), so no bar can draw a links row', () => {
        const bar = src('components/shared/ui/surface/PageBar.tsx');
        expect(bar).not.toMatch(/\blinks\?:|\blinksLabel\b|PageBarLink|LINKED_CRUMB|sf-bar-link|@deprecated/);
        expect(src('components/shared/ui/index.ts')).not.toMatch(/PageBarLink/);
        expect(src('styles/surfaces.css')).not.toMatch(/\.sf-bar-link|\.sf-bar-here/);
        // No caller passes them either (a stray prop would be a type error, but a spread would not).
        for (const f of listFiles('components')) expect(src(f), f).not.toMatch(/<PageBar[^>]*\blinks=|linksLabel=/);
    }, timeBudget(60_000));

    it('the record bar\'s crumbs are always sans: the last one the page\'s h1, never mono caps', () => {
        render(<PageBar icon="fa-vault" crumbs={[{ label: 'Finances', onClick: vi.fn() }, { label: 'Committed' }]} />);
        const h1 = screen.getByRole('heading', { level: 1 });
        expect(h1).toHaveTextContent(/^Committed$/);
        expect(h1.className).not.toMatch(/\bfont-mono\b|\buppercase\b/);
        expect(screen.getAllByRole('navigation')).toHaveLength(1);
    });
});

describe('lib/moduleNav.ts: one list, the existing gates', () => {
    const FLEET_PERMS = ['fleet:manage_own', 'fleet:view', 'fleet:manage'];
    const FIN_PERMS = ['finance:view', 'finance:approve', 'finance:manage'];
    const subsets = (xs: string[]): string[][] => xs.reduce<string[][]>((acc, x) => [...acc, ...acc.map((a) => [...a, x])], [[]]);

    it('Fleet: the sections are FLEET_TABS, each on canOpenFleetPage (and the Fleet item), for every permission set', () => {
        expect(FLEET_NAV.sections.map((s) => s.key)).toEqual([...FLEET_TABS]);
        expect(FLEET_NAV.sections.map((s) => s.label)).toEqual(FLEET_TABS.map((t) => FLEET_PAGE_META[t].label));
        for (const perms of subsets(FLEET_PERMS)) {
            const ctx = ctxOf(perms);
            const want = canOpenView('fleet', ctx) ? FLEET_TABS.filter((t) => canOpenFleetPage(t, ctx.hasPermission)) : [];
            expect(visibleSections('fleet', ctx).map((s) => s.key), perms.join(',')).toEqual(want);
        }
        // A Client, or the module off: no Fleet at all.
        expect(visibleSections('fleet', ctxOf(FLEET_PERMS, { isClient: true }))).toEqual([]);
        expect(visibleSections('fleet', ctxOf(FLEET_PERMS, { features: { ...ALL_ON, fleet: { enabled: false } } }))).toEqual([]);
    });

    it('Overview, My hangar, Hulls, Bookings in that order; Setup and Register a hull are the header actions on their own gates, never sections', () => {
        expect(FLEET_NAV.sections.map((s) => s.label)).toEqual(['Overview', 'My hangar', 'Hulls', 'Bookings', 'Maintenance', 'Diagrams']);
        expect(FLEET_NAV.sections.some((s) => s.key === 'setup' || s.key === 'register')).toBe(false);
        expect(FLEET_NAV.actions?.map((a) => a.key)).toEqual(['setup', 'register']);
        for (const perms of subsets(FLEET_PERMS)) {
            const ctx = ctxOf(perms);
            const want = canOpenView('fleet', ctx) ? (['setup', 'register'] as const).filter((k) => canOpenFleetPage(k, ctx.hasPermission)) : [];
            expect(visibleActions('fleet', ctx).map((s) => s.key), perms.join(',')).toEqual(want);
        }
        expect(visibleActions('fleet', ctxOf(FLEET_PERMS, { isClient: true }))).toEqual([]);
        // ⌘K still reaches Setup, as it did when Setup was a tab; never for a member without fleet:manage.
        expect(moduleJumpRows(ctxOf(['fleet:manage'])).map((r) => r.id)).toEqual(expect.arrayContaining(['fleet:overview', 'fleet:setup']));
        expect(moduleJumpRows(ctxOf(['fleet:manage_own', 'fleet:view'])).map((r) => r.id)).not.toContain('fleet:setup');
    });

    it('Finances: the sections are FINANCE_TABS, each on canOpenFinancePage (and the Finances item), for every permission set', () => {
        expect(FINANCES_NAV.sections.map((s) => s.key)).toEqual([...FINANCE_TABS]);
        expect(FINANCES_NAV.sections.map((s) => s.label)).toEqual(FINANCE_TABS.map((t) => FINANCE_PAGE_META[t].label));
        for (const perms of subsets(FIN_PERMS)) {
            const ctx = ctxOf(perms);
            // `own` as the app passes it (useOwnMoneyOpen: Finances opens and the viewer is not a Client), so My money is in the parity.
            const own = canOpenView('finances', ctx) && !ctx.isClient;
            const want = canOpenView('finances', ctx) ? FINANCE_TABS.filter((t) => canOpenFinancePage(t, ctx.hasPermission, own)) : [];
            expect(visibleSections('finances', ctx).map((s) => s.key), perms.join(',')).toEqual(want);
        }
    });

    it('Logistics: every page is on its own canOpenView gate; a section shows when one of its pages opens', () => {
        const PERMS = ['qm:view', 'qm:manage', 'warehouse:view', 'blueprint:view', 'blueprint:manage', 'org:places:view', 'admin:data:era'];
        for (const perms of subsets(PERMS)) {
            for (const isClient of [false, true]) {
                const ctx = ctxOf(perms, { isClient });
                const got = visibleSections('logistics', ctx);
                for (const s of LOGISTICS_NAV.sections) {
                    // A Client is offered none of Logistics' sections (its own Blueprints pages are its own bar).
                    const want = isClient ? [] : s.pages.filter((p) => canOpenView((p.address as { view: string }).view, ctx)).map((p) => p.key);
                    const shown = got.find((g) => g.key === s.key);
                    expect(shown?.pages.map((p) => p.key) ?? [], `${s.key} ${perms.join(',')} client=${isClient}`).toEqual(want);
                }
                expect(got[0]?.startsGroup ?? false).toBe(false);
            }
        }
    });

    it('a Client gets no section of any module, and no ⌘K row, whatever it holds', () => {
        const ALL = ['qm:view', 'qm:manage', 'warehouse:view', 'blueprint:view', 'blueprint:manage', 'org:places:view', 'admin:data:era', 'finance:view', 'finance:approve', 'finance:manage', 'fleet:view', 'fleet:manage', 'fleet:manage_own'];
        const client = ctxOf(ALL, { isClient: true });
        for (const key of Object.keys(MODULE_NAV) as Array<keyof typeof MODULE_NAV>) expect(visibleSections(key, client), key).toEqual([]);
        expect(moduleJumpRows(client)).toEqual([]);
        // The same holder as a member gets them.
        expect(moduleJumpRows(ctxOf(ALL)).length).toBeGreaterThan(0);
    });

    it('a member sees Warehouse and Blueprints, never Quartermaster\'s requests or Places; an officer sees all six', () => {
        const member = visibleSections('logistics', ctxOf(['qm:view', 'warehouse:view', 'blueprint:view']));
        expect(member.map((s) => s.key)).toEqual(['overview', 'quartermaster', 'warehouse', 'blueprints', 'movements']);
        // My record (your own Q-Record) is Quartermaster's last page tab, for every member while it is on.
        expect(member.find((s) => s.key === 'quartermaster')?.pages.map((p) => p.key)).toEqual(['armoury', 'catalogue', 'record']);
        const officer = visibleSections('logistics', ctxOf(['qm:view', 'qm:manage', 'warehouse:view', 'blueprint:view', 'blueprint:manage', 'org:places:view', 'admin:data:era']));
        expect(officer.map((s) => s.key)).toEqual(['overview', 'quartermaster', 'warehouse', 'blueprints', 'places', 'movements']);
        expect(officer.find((s) => s.key === 'places')?.startsGroup).toBe(true);
    });

    it('nothing is lost: every page a module had is a section, a page or an extra here', () => {
        const reached = (def: ModuleDef) => new Set([...def.sections.flatMap((s) => s.pages), ...(def.actions ?? []).flatMap((s) => s.pages), ...def.extras].map((p) => JSON.stringify(p.address)));
        const logistics = reached(LOGISTICS_NAV);
        for (const view of ['logistics', 'blueprints', ...LOGISTICS_PAGE_VIEWS, ...BLUEPRINT_PAGE_VIEWS]) expect(logistics.has(JSON.stringify({ view })), view).toBe(true);
        const fin = reached(FINANCES_NAV);
        for (const page of FINANCE_PAGES) expect(fin.has(JSON.stringify({ view: 'finances', finance: page })), page).toBe(true);
        const fleet = reached(FLEET_NAV);
        for (const page of FLEET_PAGES) expect(fleet.has(JSON.stringify({ view: 'fleet', fleet: page })), page).toBe(true);
    });

    it('one word, one page: Warehouse\'s ledger is "Ledger" (its view key unchanged); Movements is the shared page', () => {
        const wh = LOGISTICS_NAV.sections.find((s) => s.key === 'warehouse');
        expect(wh?.pages.find((p) => p.label === 'Ledger')?.address).toEqual({ view: 'warehouse-movements' });
        const labels = LOGISTICS_NAV.sections.flatMap((s) => [s.label, ...s.pages.filter((p) => p.label !== s.label).map((p) => `${s.key}:${p.label}`)]);
        expect(labels.filter((l) => l === 'Movements')).toHaveLength(1);
    });

    it('sectionForAddress finds the section and page an address belongs to', () => {
        const all = visibleSections('logistics', ctxOf(['qm:view', 'qm:manage', 'warehouse:view', 'blueprint:view', 'org:places:view']));
        expect(sectionForAddress(all, { view: 'warehouse-withdrawals' })?.section.key).toBe('warehouse');
        expect(sectionForAddress(all, { view: 'quartermaster-record' })?.page.label).toBe('My record');
        const fin = visibleSections('finances', ctxOf(['finance:view', 'finance:approve']));
        expect(sectionForAddress(fin, { view: 'finances', finance: 'desk' })?.page.label).toBe('The desk');
    });

    it('every section has an icon and a purpose line, and no string on screen carries an em dash', () => {
        for (const def of Object.values(MODULE_NAV)) {
            for (const s of def.sections) {
                expect(s.icon).toMatch(/^fa-[a-z-]+$/);
                expect(s.purpose.length).toBeGreaterThan(8);
                for (const w of [s.label, s.purpose, ...s.pages.map((p) => p.label)]) expect(w).not.toMatch(/—/);
            }
        }
    });
});

describe('⌘K reads the same list', () => {
    function Probe() {
        const nav = useNavigation();
        return <span data-testid="where">{`${nav.activeView}|${nav.financePage}|${nav.fleetPage ?? ''}`}</span>;
    }
    const open = () => fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const type = (q: string) => fireEvent.change(screen.getByRole('combobox'), { target: { value: q } });
    const optionTexts = () => screen.queryAllByRole('option').map((o) => o.textContent?.replace(/\s+/g, ' ').trim());
    const mount = () => render(<NavigationProvider><SearchProvider><JumpTo /><Probe /></SearchProvider></NavigationProvider>);

    it('moduleJumpRows: the visible sections, never the module\'s own sidebar row, never a gated one', () => {
        const rows = moduleJumpRows(ctxOf(['warehouse:view', 'finance:view', 'fleet:manage_own']));
        const ids = rows.map((r) => r.id);
        expect(ids).toContain('logistics:warehouse');
        expect(ids).not.toContain('logistics:overview');
        expect(ids).toContain('finances:treasury');
        expect(ids).not.toContain('finances:desk');
        expect(ids).toContain('fleet:hangar');
        expect(ids).toContain('fleet:register');
        // fleet:manage_own alone opens none of fleet staff's pages.
        for (const staff of ['fleet:overview', 'fleet:bookings', 'fleet:setup', 'fleet:hulls']) expect(ids).not.toContain(staff);
    });

    it('a typed section word finds the section ("Warehouse · Logistics") and Enter goes there', () => {
        gate.perms = new Set(['warehouse:view']);
        mount();
        open();
        type('stock');
        expect(optionTexts()).not.toContain('Warehouse, Logistics');
        type('wareh');
        expect(optionTexts()).toContain('Warehouse, Logistics');
        const row = screen.getAllByRole('option').find((o) => /Warehouse, Logistics/.test(o.textContent?.replace(/\s+/g, ' ') ?? '')) as HTMLElement;
        fireEvent.click(row);
        expect(screen.getByTestId('where').textContent).toMatch(/^warehouse\|/);
    });

    it('typing a section\'s whole word puts that section first: "warehouse" + Enter is Warehouse, not the Logistics hub', () => {
        gate.perms = new Set(['warehouse:view', 'qm:view']);
        mount();
        open();
        type('warehouse');
        const texts = optionTexts();
        expect(texts[0]).toBe('Warehouse, Logistics');
        // The hub is still offered (found by its keyword), after the section named by the word.
        expect(texts.some((t) => /^Logistics/.test(t ?? ''))).toBe(true);
        fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' });
        expect(screen.getByTestId('where').textContent).toMatch(/^warehouse\|/);
    });

    it('a Finances or Fleet section opens its page, and a section the viewer cannot open is never offered', () => {
        gate.perms = new Set(['finance:view', 'finance:approve', 'fleet:manage_own']);
        mount();
        open();
        type('desk');
        const desk = screen.getAllByRole('option').find((o) => /The desk/.test(o.textContent ?? '')) as HTMLElement;
        fireEvent.click(desk);
        expect(screen.getByTestId('where').textContent).toBe('finances|desk|');
        open();
        type('readiness');
        expect(optionTexts().some((t) => /Readiness/.test(t ?? ''))).toBe(false);
        type('hangar');
        const hangar = screen.getAllByRole('option').find((o) => /My hangar/.test(o.textContent ?? '')) as HTMLElement;
        fireEvent.click(hangar);
        expect(screen.getByTestId('where').textContent).toMatch(/^fleet\|[a-z]+\|hangar$/);
    });
});

describe('The page\'s other acts fold into More on a phone', () => {
    it('from md each is a quiet button before the primary; under md one More menu lists them, labelled', () => {
        const csv = vi.fn();
        const add = vi.fn();
        const { container } = render(
            <ModuleHeader icon="fa-truck-ramp-box" title="Logistics" sections={SECTIONS()} sectionsLabel="Logistics"
                more={[{ key: 'csv', label: 'Export CSV', icon: 'fa-download', onSelect: csv }, { key: 'add', label: 'Add stock', icon: 'fa-plus', onSelect: add }]}
                actions={<button type="button">Issue kit</button>} />,
        );
        const acts = container.querySelector('[data-module-actions]') as HTMLElement;
        const wide = within(acts).getAllByRole('button').filter((b) => b.className.includes('max-md:hidden'));
        expect(wide.map((b) => b.textContent)).toEqual(['Export CSV', 'Add stock']);
        // The primary stays drawn at every width, last.
        expect(within(acts).getAllByRole('button').at(-1)).toHaveTextContent('Issue kit');
        const more = acts.querySelector('[data-module-more]') as HTMLElement;
        expect(more.closest('[class~="md:hidden"]')).not.toBeNull();
        fireEvent.click(more);
        const items = screen.getAllByRole('menuitem');
        expect(items.map((i) => i.textContent)).toEqual(['Export CSV', 'Add stock']);
        fireEvent.click(items[0]);
        expect(csv).toHaveBeenCalledTimes(1);
        expect(add).not.toHaveBeenCalled();
    });

    it('no other acts, no More', () => {
        const { container } = render(<ModuleHeader icon="fa-truck-ramp-box" title="Logistics" sections={SECTIONS()} sectionsLabel="Logistics" actions={<button type="button">Issue kit</button>} />);
        expect(container.querySelector('[data-module-more]')).toBeNull();
    });
});
