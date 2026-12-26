import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { recordFor, recordFetch } from './fixtures/memberRecordPayload';
import type { PersonnelRecord, RecordOperationRow } from '../types';

// =============================================================================
// =============================================================================
// "The personnel record has a main scroll bar and then the tooling to administer them has an inner scroll of its own.
// [...] Tabs might be a solution here." Pinned as renders of the real MemberRecord, each rule with a test that fails if
// it is undone:
//   - ONE tab bar (the kit's page tabs, at the hero's foot) and ONE tab panel under the header; Overview, Service,
//     Awards, then the mount's own tabs; the tab bar is the kit TabStrip `tabs`, never a new variant in mono capitals;
//   - one page scroll: nothing inside the record scrolls on its own (the staff tools are the Manage tab, part 2);
//   - the tabs' counts: Awards counts what the server sent; Service is the history's All, and none (never a 0) when a
//     part could not be read;
//   - Overview: the strip of at most three figures, two independent stacks, Latest service (8 rows, 6 for a reader without staff tools),
//     Posts held with dates only from what was read; a tab the record does not draw opens Overview and a mount that
//     addresses it is told to correct its address;
//   - the Changes card and ServiceSection are retired (the history's Changes filter holds them).

const ID = 11;
vi.mock('../contexts/DataCoreContext', () => ({ useMemberUpdates: () => undefined }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5, name: 'Pilot Five', role: 'Member', roleId: 2, permissions: [] }, hasPermission: () => false }),
    useFormatDate: () => ({ prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: [], dutyMode: 'off', shiftFor: () => null }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ setIsManageSpecializationsModalOpen: vi.fn() }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ MemberAvatar: () => <span data-avatar="" />, default: ({ person }: { person?: { name: string } | null }) => <span>{person?.name ?? ''}</span> }));

const MemberRecord = (await import('../components/views/personnel/record/MemberRecord')).default;
const { LATEST_SHOWN, LATEST_SHOWN_PEER } = await import('../components/views/personnel/record/OverviewPanel');
const { StubManage } = await import('./fixtures/stubManage');

const show = async (rec: PersonnelRecord, props: Partial<React.ComponentProps<typeof MemberRecord>> = {}) => {
    vi.stubGlobal('fetch', vi.fn(recordFetch({ [ID]: rec })));
    const out = render(<MemberRecord userId={ID} {...props} />);
    await screen.findByRole('heading', { level: 2, name: rec.subject.name });
    return out;
};
const words = () => screen.getAllByRole('tab').map((t) => t.querySelector('span')?.textContent);
const badge = (name: RegExp) => screen.getByRole('tab', { name }).querySelector('[data-tab-count]')?.textContent ?? null;
const ops = (n: number): RecordOperationRow[] => Array.from({ length: n }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, name: `Op ${i}`, status: 'Concluded' as never, at: new Date(Date.UTC(2026, 8, 1) - i * 3_600_000).toISOString(), role: null,
}));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('one tab bar, one panel', () => {
    it('the bar is the kit\'s page tabs at the hero\'s foot; one tabpanel under the header; Overview, Service, Awards, then the mount\'s', async () => {
        await show(recordFor(ID, 'Ann Able'), { tabs: [{ key: 'profile', label: 'Profile', content: <p>the profile</p> }] });
        const header = document.querySelector('[data-record-header]') as HTMLElement;
        const bar = within(header).getByRole('tablist');
        expect(bar).toHaveAttribute('data-tab-variant', 'tabs');
        expect(words()).toEqual(['Overview', 'Service', 'Awards', 'Profile']);
        expect(screen.getAllByRole('tabpanel')).toHaveLength(1);
        expect(header.contains(screen.getByRole('tabpanel'))).toBe(false);
        fireEvent.click(screen.getByRole('tab', { name: 'Profile' }));
        expect(screen.getByRole('tabpanel')).toHaveTextContent('the profile');
        expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-label', 'Profile');
    });

    it('a rule that fails if undone: the record\'s tabs are TabStrip `tabs` (no `bar` variant, no mono capitals on a tab)', () => {
        const src = readFileSync('components/views/personnel/record/MemberRecord.tsx', 'utf8');
        expect(src).toMatch(/<TabStrip items=\{items\}/);
        expect(src).not.toMatch(/variant="(bar|pills)"/);
        expect(readFileSync('components/shared/ui/surface/TabStrip.tsx', 'utf8')).not.toMatch(/'bar'/);
    });

    // The staff tools are the LAST tab, after the mount's, set apart by a hairline; one panel on screen.
    it('Manage is the last tab, after the mount\'s, behind a hairline; its panel is the only one on screen, nothing beside any tab', async () => {
        await show(recordFor(ID, 'Ann Able'), { manage: <StubManage />, tabs: [{ key: 'profile', label: 'Profile', content: <p>p</p> }] });
        await waitFor(() => expect(words()).toEqual(['Overview', 'Service', 'Awards', 'Profile', 'Manage']));
        expect(screen.getByRole('tab', { name: 'Manage' }).previousElementSibling).toHaveAttribute('aria-hidden', 'true');
        // On every other tab the staff tools are not drawn, and nothing sits beside the panel.
        for (const tab of [/^Overview/, /^Service/, /^Awards/, /^Profile/]) {
            fireEvent.click(screen.getByRole('tab', { name: tab }));
            expect(screen.queryByTestId('manage')).toBeNull();
            expect(screen.queryByRole('complementary')).toBeNull();
            expect(screen.getAllByRole('tabpanel')).toHaveLength(1);
        }
        fireEvent.click(screen.getByRole('tab', { name: 'Manage' }));
        expect(screen.getAllByRole('tabpanel')).toHaveLength(1);
        expect(within(screen.getByRole('tabpanel')).getByTestId('manage')).toBeInTheDocument();
        expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-label', 'Manage');
    });

    it('a Manage panel with nothing for this viewer draws no tab (hidden, never greyed); no manage at all draws none either', async () => {
        await show(recordFor(ID, 'Ann Able'), { manage: <StubManage empty /> });
        await new Promise((r) => setTimeout(r, 20));
        expect(words()).toEqual(['Overview', 'Service', 'Awards']);
        cleanup();
        await show(recordFor(ID, 'Ann Able'));
        expect(screen.queryByRole('tab', { name: 'Manage' })).toBeNull();
    });

    it('the embedded record (a case file\'s Background) draws Overview alone and no tab bar; its links go through the mount', async () => {
        const onTab = vi.fn();
        await show(recordFor(ID, 'Ann Able', { counts: { requests: { state: 'ok', data: 1 }, operations: { state: 'ok', data: 0 }, certifications: 1, commendations: 1 } }), { variant: 'embedded', tab: 'record', onTab, manage: <StubManage /> });
        expect(screen.queryByRole('tablist')).toBeNull();
        expect(screen.queryByRole('tab', { name: 'Manage' })).toBeNull();
        expect(screen.getByRole('tabpanel')).toHaveAttribute('data-record-panel', 'record');
        fireEvent.click(screen.getByRole('button', { name: /^Full history/ }));
        expect(onTab).toHaveBeenCalledWith('service');
        fireEvent.click(screen.getByRole('button', { name: 'All citations' }));
        expect(onTab).toHaveBeenCalledWith('awards');
        cleanup();
        // Without a mount to follow them (a viewer the full record does not open for), the record keeps its own three
        // tabs in place, so the service and awards the case file showed are never lost.
        await show(recordFor(ID, 'Ann Able', { counts: { requests: { state: 'ok', data: 1 }, operations: { state: 'ok', data: 0 }, certifications: 1, commendations: 1 } }), { variant: 'embedded', manage: <StubManage /> });
        expect(words()).toEqual(['Overview', 'Service', 'Awards']);
        fireEvent.click(screen.getByRole('button', { name: /^Full history/ }));
        expect(screen.getByRole('tabpanel')).toHaveAttribute('data-record-panel', 'service');
        fireEvent.click(screen.getByRole('tab', { name: /^Overview/ }));
        fireEvent.click(screen.getByRole('button', { name: 'All citations' }));
        expect(screen.getByRole('tabpanel')).toHaveAttribute('data-record-panel', 'awards');
    });
});

describe('one page scroll', () => {
    it('nothing inside the record scrolls on its own, on any tab, Manage included', async () => {
        await show(recordFor(ID, 'Ann Able'), { manage: <StubManage /> });
        await screen.findByRole('tab', { name: 'Manage' });
        for (const tab of [/^Overview/, /^Service/, /^Awards/, /^Manage/]) {
            fireEvent.click(screen.getByRole('tab', { name: tab }));
            const scrollers = Array.from(document.querySelectorAll('[data-member-record] *')).filter((el) => /(^|\s)(overflow-y-(auto|scroll)|sticky|max-h-)/.test(el.getAttribute('class') ?? ''));
            expect(scrollers).toEqual([]);
        }
    });

    it('a rule that fails if undone: the record keeps no rail beside it, no Actions sheet, no width hook', () => {
        const src = readFileSync('components/views/personnel/record/MemberRecord.tsx', 'utf8');
        expect(src).not.toMatch(/useRailBeside|RAIL_BESIDE_MIN_WIDTH|closeActions|<aside|<Modal/);
        const ctx = readFileSync('components/views/personnel/record/recordContext.ts', 'utf8');
        expect(ctx).not.toMatch(/useRailBeside|RAIL_BESIDE_MIN_WIDTH|closeActions/);
    });
});

describe('the tabs\' counts', () => {
    it('Awards counts the commendations and certifications sent; Service is the history\'s All, the same number as its chip', async () => {
        await show(recordFor(ID, 'Ann Able', { isSelf: true, operations: { state: 'ok', data: ops(3) }, operationsNext: null, counts: { requests: { state: 'ok', data: 4 }, operations: { state: 'ok', data: 3 }, certifications: 1, commendations: 1 } }));
        expect(badge(/^Awards/)).toBe('2');
        const service = badge(/^Service/);
        fireEvent.click(screen.getByRole('tab', { name: /^Service/ }));
        const all = within(document.querySelector('[data-record-section="record-history"]') as HTMLElement).getByRole('button', { name: /^All/ });
        expect(all.textContent).toContain(service as string);
    });

    it('a history part that could not be read: the Service tab names no count (never a 0); nothing awarded: Awards names none', async () => {
        await show(recordFor(ID, 'Ann Able', { events: { state: 'unavailable' }, commendations: [], certifications: [], counts: { requests: { state: 'ok', data: 0 }, certifications: 0, commendations: 0 } }));
        expect(badge(/^Service/)).toBeNull();
        expect(badge(/^Awards/)).toBeNull();
    });
});

describe('Overview', () => {
    it('w6: the strip (Operations, Requests; no tenure, certification or commendation cell), two stacks: Awards and Latest service on the left; Posts held, Specialisations on the right', async () => {
        await show(recordFor(ID, 'Ann Able', { counts: { requests: { state: 'ok', data: 4 }, operations: { state: 'ok', data: 2 }, certifications: 1, commendations: 1 } }));
        const cells = Array.from(document.querySelectorAll('[data-band-cell]')).map((c) => c.getAttribute('data-band-cell'));
        expect(cells).toEqual(['operations', 'requests']);
        const main = document.querySelector('[data-overview-stack="main"]') as HTMLElement;
        const side = document.querySelector('[data-overview-stack="side"]') as HTMLElement;
        expect(Array.from(main.querySelectorAll(':scope > [data-record-section]')).map((s) => s.getAttribute('data-record-section'))).toEqual(['record-awards-glance', 'record-latest']);
        expect(Array.from(side.querySelectorAll(':scope > [data-record-section]')).map((s) => s.getAttribute('data-record-section'))).toEqual(['record-posts', 'record-specialisations']);
    });

    it('Latest service: the history\'s newest 8 for the member or staff, 6 for a reader without staff tools', async () => {
        const rec = (isSelf: boolean) => recordFor(ID, 'Ann Able', { isSelf, operations: { state: 'ok', data: ops(20) }, operationsNext: null });
        const rows = () => (document.querySelector('[data-record-section="record-latest"]') as HTMLElement).querySelectorAll('li[data-history-kind]').length;
        await show(rec(true));
        expect(rows()).toBe(LATEST_SHOWN);
        cleanup();
        await show(rec(false), { manage: <StubManage /> });
        expect(rows()).toBe(LATEST_SHOWN);
        cleanup();
        await show(rec(false));
        expect(rows()).toBe(LATEST_SHOWN_PEER);
        expect([LATEST_SHOWN, LATEST_SHOWN_PEER]).toEqual([8, 6]);
    });

    it('Posts held: each post with the day it began when the postings were read; read nowhere, the posts stand without a date (never "None yet")', async () => {
        const base = recordFor(ID, 'Ann Able');
        const subject = { ...base.subject, positions: [{ id: 7, name: 'Quartermaster' }] };
        await show({ ...base, subject, positions: { state: 'ok', data: [{ id: 1, kind: 'hr', positionName: 'Quartermaster', startedAt: '2025-05-01T00:00:00Z', endedAt: null }] } } as PersonnelRecord);
        const card = () => document.querySelector('[data-record-section="record-posts"]') as HTMLElement;
        expect(card()).toHaveTextContent('Quartermaster');
        expect(card()).toHaveTextContent('since 1 May 2025');
        cleanup();
        await show({ ...base, subject, positions: { state: 'unavailable' } } as PersonnelRecord);
        expect(card()).toHaveTextContent('Quartermaster');
        expect(card()).not.toHaveTextContent('since');
        expect(card()).not.toHaveTextContent('None yet');
    });

    it('"All citations" opens the Awards tab', async () => {
        await show(recordFor(ID, 'Ann Able'));
        fireEvent.click(screen.getByRole('button', { name: 'All citations' }));
        expect(screen.getByRole('tab', { name: /^Awards/ })).toHaveAttribute('aria-selected', 'true');
        expect(document.querySelector('[data-record-section="record-commendations"]')).not.toBeNull();
    });

    it('a section another module mounts sits on the tab it names (Overview by default)', async () => {
        await show(recordFor(ID, 'Ann Able'), {
            extraSections: [
                { id: 'casework', title: 'Casework', owner: 'hr', content: <p>cases</p> },
                { id: 'learning-log', title: 'Learning log', owner: 'academy', content: <p>log</p>, tab: 'awards' },
            ],
        });
        expect(document.getElementById('record-casework')).not.toBeNull();
        expect(document.getElementById('record-learning-log')).toBeNull();
        fireEvent.click(screen.getByRole('tab', { name: /^Awards/ }));
        expect(document.getElementById('record-learning-log')).not.toBeNull();
        expect(document.getElementById('record-casework')).toBeNull();
    });
});

describe('a tab the record does not draw', () => {
    it('opens Overview, and a mount that addresses the tab is told to correct it (a replace, once the record is read)', async () => {
        const onTab = vi.fn();
        await show(recordFor(ID, 'Ann Able'), { tab: 'profile', onTab });
        expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true');
        await waitFor(() => expect(onTab).toHaveBeenCalledWith('record', { replace: true }));
        // A choice is a navigation (no replace).
        fireEvent.click(screen.getByRole('tab', { name: /^Service/ }));
        expect(onTab).toHaveBeenLastCalledWith('service');
    });
});

describe('retired', () => {
    it('the Changes card and ServiceSection are gone; the history\'s Changes filter holds the changes', () => {
        expect(() => readFileSync('components/views/personnel/record/ServiceSection.tsx', 'utf8')).toThrow();
        const src = readFileSync('components/views/personnel/record/MemberRecord.tsx', 'utf8');
        expect(src).not.toMatch(/ServiceSection|CHANGES_TITLE|record-service/);
    });
});

// =============================================================================
// Each fix pinned by a test that fails if it is undone.
// =============================================================================
const { buildHistory } = await import('../components/views/personnel/record/recordFormat');
const histSection = () => document.querySelector('[data-record-section="record-history"]') as HTMLElement;
const latestSection = () => document.querySelector('[data-record-section="record-latest"]') as HTMLElement;
/** The counted quick row's words (from md), the count dropped. */
const quickWords = () => within(histSection()).getAllByRole('button')
    .filter((b) => !b.closest('[data-quick-menu]') && b.hasAttribute('aria-pressed'))
    .map((b) => (b.textContent ?? '').replace(/[\d,]+$/, '').trim());
const selfWithOps = () => recordFor(ID, 'Ann Able', {
    isSelf: true, operations: { state: 'ok', data: ops(3) }, operationsNext: null, requests: { state: 'ok', data: [] }, requestsNext: null,
    counts: { requests: { state: 'ok', data: 0 }, operations: { state: 'ok', data: 3 }, certifications: 1, commendations: 1 },
});

describe('review: what the record says when there is nothing, or not everything', () => {
    it('Latest service: a peer\'s withheld requests read as withheld, never "Nothing on record yet."', async () => {
        await show(recordFor(ID, 'Ann Able', { certifications: [], commendations: [], counts: { requests: { state: 'ok', data: 4 }, certifications: 0, commendations: 0 } }));
        expect(within(latestSection()).queryByText('Nothing on record yet.')).toBeNull();
        expect(within(latestSection()).getByRole('note')).toHaveTextContent(/4\s+of\s+4\s+entries are withheld/);
        cleanup();
        // Nothing withheld and nothing done: the empty line, as before.
        await show(recordFor(ID, 'Ann Able', { certifications: [], commendations: [], counts: { requests: { state: 'ok', data: 0 }, certifications: 0, commendations: 0 } }));
        expect(within(latestSection()).getByText('Nothing on record yet.')).toBeInTheDocument();
    });

    it('changes that could not be read: no "Nothing on record yet." on Latest service or under the Changes filter, and no pager', async () => {
        const rec = recordFor(ID, 'Ann Able', { events: { state: 'unavailable' }, certifications: [], commendations: [], counts: { requests: { state: 'ok', data: 0 }, certifications: 0, commendations: 0 } });
        await show(rec);
        expect(within(latestSection()).queryByText('Nothing on record yet.')).toBeNull();
        expect(within(latestSection()).getByText("Some of this history couldn't load.")).toBeInTheDocument();
        cleanup();
        await show(rec, { tab: 'service' });
        fireEvent.click(within(histSection()).getByRole('button', { name: /^Changes$/ }));
        expect(within(histSection()).queryByText('Nothing on record yet.')).toBeNull();
        expect(within(histSection()).getByText("Some of this history couldn't load.")).toBeInTheDocument();
        // The Pager is the kit bar under the history card: ask the card's block.
        expect(within(histSection().parentElement as HTMLElement).queryByRole('navigation', { name: 'History pages' })).toBeNull();
    });

    it('the history filter offers no kind with nothing in it (no "Requests 0" beside the band\'s 4); All and the kind on screen stay', async () => {
        await show(recordFor(ID, 'Ann Able'), { tab: 'service' });
        expect(quickWords()).toEqual(['All', 'Awards']);
        expect(within(histSection()).getByRole('note')).toHaveTextContent(/4\s+of\s+6\s+entries are withheld/);
    });

    it('the pager does not repeat the count the filter bar gives', async () => {
        await show(selfWithOps(), { tab: 'service' });
        expect(histSection().querySelector('[data-filter-count]')).toHaveTextContent(/5 entries/);
        expect(within(histSection().parentElement as HTMLElement).getByRole('navigation', { name: 'History pages' }).textContent).not.toMatch(/entries/);
    });

    it('on a phone the kinds are one menu (the counted pills from md): picking from it filters the same list', async () => {
        await show(selfWithOps(), { tab: 'service' });
        const menu = histSection().querySelector('[data-quick-menu]') as HTMLElement;
        expect(menu.className).toMatch(/(^|\s)md:hidden(\s|$)/);
        const pill = within(histSection()).getAllByRole('button').find((b) => b.hasAttribute('aria-pressed')) as HTMLElement;
        expect(pill.parentElement?.className ?? '').toMatch(/max-md:hidden/);
        fireEvent.click(within(menu).getAllByRole('button')[0]);
        fireEvent.click(await screen.findByRole('menuitemradio', { name: /Awards/ }));
        await waitFor(() => expect(histSection().querySelector('[data-filter-count]')).toHaveTextContent(/2 of 5/));
    });
});

describe('review: the band and the awards', () => {
    it('every count names its latest date from the rows read; a peer\'s withheld requests name none', async () => {
        await show(recordFor(ID, 'Ann Able', { operations: { state: 'ok', data: ops(3) }, operationsNext: null, counts: { requests: { state: 'ok', data: 4 }, operations: { state: 'ok', data: 3 }, certifications: 1, commendations: 1 } }));
        const cell = (k: string) => document.querySelector(`[data-band-cell="${k}"]`) as HTMLElement;
        expect(cell('operations')).toHaveTextContent(/Latest 1 Sept? 2026/);
        expect(cell('requests')).not.toHaveTextContent(/Latest/);
    });

    it('w6: one ruled strip, never boxed cells: one column on a narrow file, the figures in one row from @xl/record', async () => {
        await show(recordFor(ID, 'Ann Able', { counts: { requests: { state: 'ok', data: 4 }, operations: { state: 'ok', data: 2 }, certifications: 1, commendations: 1 } }));
        const band = document.querySelector('[data-record-band]') as HTMLElement;
        expect(band.className).toContain('border-y');
        expect(band.className).toContain('@xl/record:grid-cols-2');
        for (const c of Array.from(band.querySelectorAll('[data-band-cell]'))) expect(c.className).not.toMatch(/rounded|bg-panel/);
    });

    it('the Awards tab draws no ribbon rack (Overview\'s glance has it, once); each citation keeps its own ribbon', async () => {
        await show(recordFor(ID, 'Ann Able'), { tab: 'awards' });
        expect(screen.queryByRole('list', { name: 'Ribbon rack' })).toBeNull();
        expect(within(screen.getByRole('list', { name: 'Citations' })).getAllByRole('listitem')).toHaveLength(1);
        cleanup();
        await show(recordFor(ID, 'Ann Able'));
        expect(within(document.querySelector('[data-record-section="record-awards-glance"]') as HTMLElement).getByRole('list', { name: 'Ribbon rack' })).toBeInTheDocument();
    });
});

describe('review: the header and the tabs', () => {
    it('the mount\'s acts sit in the header on the record\'s tabs, never on its own tabs', async () => {
        await show(recordFor(ID, 'Ann Able', { isSelf: true }), { actions: <button type="button">Edit profile</button>, tabs: [{ key: 'settings', label: 'Settings', content: <p>s</p>, standalone: true }] });
        const header = document.querySelector('[data-record-header]') as HTMLElement;
        expect(within(header).getByRole('button', { name: 'Edit profile' })).toBeInTheDocument();
        expect(screen.queryByRole('complementary', { name: 'Actions' })).toBeNull();
        fireEvent.click(screen.getByRole('tab', { name: 'Settings' }));
        expect(screen.queryByRole('button', { name: 'Edit profile' })).toBeNull();
    });

    it('on a phone the tabs are an even grid (three to a row past four), not a ragged wrap', async () => {
        const extra = (k: string) => ({ key: k, label: k, content: <p>{k}</p> });
        await show(recordFor(ID, 'Ann Able'), { tabs: [extra('profile'), extra('learning'), extra('settings')] });
        const bar = screen.getByRole('tablist');
        expect(bar).toHaveAttribute('data-phone-grid');
        expect(bar.className).toContain('max-md:grid-cols-3');
        cleanup();
        await show(recordFor(ID, 'Ann Able'), { tabs: [extra('profile')] });
        expect(screen.getByRole('tablist').className).toContain('max-md:grid-cols-4');
        cleanup();
        // Staff on another member with a profile: five in ONE row, Manage last after its hairline; the counts wait for md.
        await show(recordFor(ID, 'Ann Able', { counts: { requests: { state: 'ok', data: 1 }, operations: { state: 'ok', data: 0 }, certifications: 1, commendations: 1 } }), { tabs: [extra('profile')], manage: <StubManage /> });
        await waitFor(() => expect(words()).toEqual(['Overview', 'Service', 'Awards', 'profile', 'Manage']));
        const five = screen.getByRole('tablist');
        expect(five.className).toContain('max-md:grid-cols-[repeat(5,minmax(max-content,1fr))]');
        expect(five.className).not.toContain('max-md:grid-cols-3');
        for (const count of Array.from(five.querySelectorAll('[data-tab-count]'))) expect(count.className).toContain('max-md:hidden');
        const manage = screen.getByRole('tab', { name: 'Manage' });
        expect(manage.className).toContain('max-md:before:bg-line-strong');
        expect(manage.querySelector('.fa-sliders')).not.toBeNull();
    });
});

describe('review: rows of one instant sort as the server pages them', () => {
    it('the paged lists last, a lower id after a higher one, so an older page never sorts into a page already seen', () => {
        const at = '2026-09-01T00:00:00.000Z';
        const row = (id: string): RecordOperationRow => ({ id, name: id, status: 'Concluded' as never, at, role: null });
        const rec = recordFor(ID, 'Ann Able', {
            operations: { state: 'ok', data: [row('00000000-0000-4000-8000-00000000000a'), row('00000000-0000-4000-8000-00000000000b')] },
            requests: { state: 'ok', data: [{ id: 'SR-AAA111', serviceType: 'Rescue', status: 'Completed' as never, at }] },
            events: { state: 'ok', data: [{ id: 'e1', kind: 'rank', fromLabel: 'A', toLabel: 'B', by: null, at }] },
            certifications: [], commendations: [],
        });
        expect(buildHistory(rec).map((r) => r.key)).toEqual(['evt-e1', 'req-SR-AAA111', 'op-00000000-0000-4000-8000-00000000000b', 'op-00000000-0000-4000-8000-00000000000a']);
    });
});

describe('Conduct on the record, and your Requests', () => {
    const withdrawnLine = { id: 'e-w', kind: 'conduct_withdrawn' as const, fromLabel: 'Warning', toLabel: null, by: { id: 9, name: 'Officer Nine' }, at: '2026-09-20T00:00:00Z' };
    const entry = { id: 1, type: 'Warning' as never, reason: 'Late to the brief.', createdAt: '2026-09-01T00:00:00Z', enteredBy: null };

    it('the Conduct card carries each withdrawn entry as a dated line naming who withdrew it, never its reason', async () => {
        await show(recordFor(ID, 'Ann Able', { isSelf: true, conduct: [entry], events: { state: 'ok', data: [withdrawnLine] } }));
        const card = await waitFor(() => { const el = document.getElementById('record-conduct'); if (!el) throw new Error('none'); return el; });
        const lines = within(card).getByTestId('conduct-withdrawn');
        expect(lines.textContent).toContain('Conduct entry withdrawn by');
        expect(lines.textContent).toContain('Officer Nine');
        expect(lines.textContent).not.toContain('Late to the brief.');
    });

    it('no withdrawn lines where nothing was withdrawn, and none for a reader the record sends no conduct', async () => {
        await show(recordFor(ID, 'Ann Able', { isSelf: true, conduct: [entry] }));
        await waitFor(() => expect(document.getElementById('record-conduct')).not.toBeNull());
        expect(screen.queryByTestId('conduct-withdrawn')).toBeNull();
        cleanup();
        await show(recordFor(ID, 'Ann Able', { events: { state: 'ok', data: [withdrawnLine] } }));
        expect(document.getElementById('record-conduct')).toBeNull();
        expect(screen.queryByTestId('conduct-withdrawn')).toBeNull();
    });

    it('each conduct entry has the slot a later module fills; nothing is drawn there until then', async () => {
        await show(recordFor(ID, 'Ann Able', { isSelf: true, conduct: [entry] }), { conductActions: (c) => <button type="button">{`Dispute ${c.id}`}</button> });
        await waitFor(() => expect(document.querySelector('[data-conduct-entry-slot="1"]')).not.toBeNull());
        expect(screen.getByRole('button', { name: 'Dispute 1' })).toBeInTheDocument();
        cleanup();
        await show(recordFor(ID, 'Ann Able', { isSelf: true, conduct: [entry] }));
        await waitFor(() => expect(document.getElementById('record-conduct')).not.toBeNull());
        expect(document.querySelector('[data-conduct-entry-slot]')).toBeNull();
    });

    it('the Requests tab is drawn only while People Ops is on, never for a Client', async () => {
        const { requestsTabShown } = await import('../components/views/personnel/record/requestsModel');
        expect(requestsTabShown({ hr: { enabled: true } } as never, false)).toBe(true);
        expect(requestsTabShown({ hr: { enabled: false } } as never, false)).toBe(false);
        expect(requestsTabShown({ hr: { enabled: true } } as never, true)).toBe(false);
    });
});
