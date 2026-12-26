import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';

// =============================================================================
// The reader's page and its five frames. A template decides only what sits above the one body. Plain is today's layout
// exactly: the v15 page's header (title, last editor, date, level and caveat chips, Edit and Delete), its two
// classification bands and its body, and nothing of the four frames. Doctrine draws a cover head with its chips,
// title, summary and At a glance; lore the serif frame, a portrait infobox and no out-of-date tap; reference no cover,
// "Checked … by" with Mark as checked for editors and tables with a filter and Copy; onboarding its reading time.
// Every state of the page's read says what it is in words.
// =============================================================================

vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ securityClearances: [{ id: 1, level: 2, name: 'Restricted' }], limitingMarkers: [] }) }));
vi.mock('../contexts/AuthContext', () => ({ useFormatDate: () => ({ date: (s: string) => `D(${s.slice(0, 10)})` }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ default: ({ userId }: { userId: number }) => <span data-member-chip={userId}>member {userId}</span> }));

import WikiReaderPage, { type WikiReaderHandlers } from '../components/views/wiki/reader/WikiReaderPage';
import { timeBudget } from './helpers/timeBudget';
import type { WikiPage, WikiPageDetail } from '../types';
import type { WikiPageDetailState } from '../hooks/useWikiPageDetail';
import type { WikiTemplate } from '../lib/wiki/vocab';

const ID = '11111111-1111-4111-8111-111111111111';
const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const cell = (type: 'tableHeader' | 'tableCell', text: string) => ({ type, content: [para(text)] });
const TABLE = {
    type: 'table',
    content: [
        { type: 'tableRow', content: [cell('tableHeader', 'Hull'), cell('tableHeader', 'Medigel')] },
        { type: 'tableRow', content: [cell('tableCell', 'Cutlass Red'), cell('tableCell', '4')] },
        { type: 'tableRow', content: [cell('tableCell', 'Apollo'), cell('tableCell', '12')] },
    ],
};

function rows(template: WikiTemplate, over: Partial<WikiPageDetail> = {}) {
    const page: WikiPage = {
        id: ID, parentPageId: null, title: 'Search and rescue', classificationLevel: 2, sortOrder: 0,
        limitingMarkers: [{ id: 7, name: 'Noforn', code: 'NOFORN' } as WikiPage['limitingMarkers'][number]],
        updatedAt: '2026-10-16T10:00:00Z', template, summary: 'How we run a rescue call.', doctrineStatus: template === 'doctrine' ? 'current' : null,
    };
    const detail: WikiPageDetail = {
        ...page, content: { type: 'doc', content: [para('Body words of the page.'), ...(template === 'reference' ? [TABLE] : [])] },
        createdAt: '2026-01-01T00:00:00Z', startedById: 3, lastEditorId: 15, contributorIds: [3, 15], contributorCount: 4,
        helpedCount: 23, staleCount: 0, myMarks: { helped: false, stale: false }, coverImageUrl: null,
        facts: [{ label: 'Net', value: 'RESCUE NET' }, { label: 'Owner', value: 'Rescue Wing' }], wordCount: 900,
        linkedFrom: { items: [], withheld: 0, next: null }, ...over,
    };
    delete (detail as Partial<WikiPage>).sortOrder;
    return { page, detail };
}

const ready = (page: WikiPageDetail): WikiPageDetailState => ({ status: 'ready', page, reload: vi.fn() });
const handlers = (over: Partial<WikiReaderHandlers> = {}): WikiReaderHandlers => ({
    mark: vi.fn(), unmark: vi.fn(), markChecked: vi.fn(async () => ({})), ...over,
});

function mount(template: WikiTemplate, opts: { over?: Partial<WikiPageDetail>; canEdit?: boolean; canDelete?: boolean; detail?: WikiPageDetailState; h?: WikiReaderHandlers } = {}) {
    const { page, detail } = rows(template, opts.over);
    return render(
        <WikiReaderPage
            page={page}
            allPages={[page]}
            detail={opts.detail ?? ready(detail)}
            canEdit={opts.canEdit ?? false}
            canDelete={opts.canDelete ?? false}
            onEdit={vi.fn()}
            onDelete={vi.fn()}
            isDeleting={false}
            deleteError={null}
            handlers={opts.h ?? handlers()}
        />,
    );
}

beforeEach(() => { document.body.innerHTML = ''; });

describe('plain is today\'s layout exactly', () => {
    it('the v15 header, its two bands round the body, Edit and Delete in the header, and nothing of the four frames', async () => {
        const { container } = mount('plain', { canEdit: true, canDelete: true });
        await screen.findByText('Body words of the page.');
        const article = container.querySelector('article[data-wiki-frame="plain"]') as HTMLElement;
        expect(article.className).toBe('space-y-4');
        const h1 = within(article).getByRole('heading', { level: 1, name: 'Search and rescue' });
        // The record title: 26px bold, 24 below sm; never font-black.
        expect(h1.className).toBe('wk-title text-[24px] sm:text-[26px] font-bold leading-tight tracking-[-0.01em] text-ink');
        expect(h1.className).not.toMatch(/font-black/);
        const header = h1.closest('header') as HTMLElement;
        expect(header.className).toBe('flex flex-col md:flex-row md:items-end md:justify-between gap-3 pb-4 border-b border-line-2');
        // The meta row in its order: the last editor, the date, the level, the caveats.
        const meta = h1.nextElementSibling as HTMLElement;
        expect(meta.className).toBe('flex items-center gap-3 mt-2 text-xs text-mute flex-wrap');
        expect([...meta.children].map((c) => c.textContent)).toEqual(['member 15', 'D(2026-10-16)', 'Level 2', 'NOFORN']);
        expect(within(header).getByRole('button', { name: 'Edit' })).toBeInTheDocument();
        expect(within(header).getByRole('button', { name: 'Delete' })).toBeInTheDocument();
        // header, band, body, band: the bands name the clearance and the caveats as they always did.
        const kids = [...article.children];
        expect(kids[0]).toBe(header);
        expect(kids[1]).toHaveTextContent('Restricted // NOFORN');
        // The body is the wiki's own reading column (styles/wiki.css), with none of the dead typography-plugin classes.
        expect(kids[2].className.split(' ')).toEqual(['wk-body', 'max-w-none']);
        expect(kids[2]).toHaveTextContent('Body words of the page.');
        expect(kids[3]).toHaveTextContent('Restricted // NOFORN');
        expect(kids).toHaveLength(4);
        // None of a template's head: no cover head, no chips, no infobox, no summary.
        expect(container.querySelector('[data-wiki-head]')).toBeNull();
        expect(container.querySelector('[data-wiki-infobox]')).toBeNull();
        expect(screen.queryByText('How we run a rescue call.')).toBeNull();
        // The crumb bar names the page without a second h1 (the frame's title is the page's h1).
        expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    });

    it('an unclassified plain page draws no band and no level chip, as today', async () => {
        const { container } = mount('plain', { over: {} });
        await screen.findByText('Body words of the page.');
        expect(container.querySelector('[data-wiki-band]')).not.toBeNull();
        document.body.innerHTML = '';
        const { page, detail } = rows('plain');
        const open = { ...page, classificationLevel: 0, limitingMarkers: [] };
        const r = render(<WikiReaderPage page={open} allPages={[open]} detail={ready({ ...detail, classificationLevel: 0, limitingMarkers: [] })} canEdit={false} canDelete={false} onEdit={vi.fn()} onDelete={vi.fn()} isDeleting={false} deleteError={null} />);
        await screen.findByText('Body words of the page.');
        expect(r.container.querySelector('[data-wiki-band]')).toBeNull();
        expect(screen.queryByText(/^Level /)).toBeNull();
        expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    });
});

describe('the four template frames', () => {
    it('doctrine: the cover head with Doctrine, its status and the stamp; the title, the summary; At a glance from the facts', async () => {
        const { container } = mount('doctrine', { over: { coverImageUrl: 'https://cdn.example/cover.webp' } });
        await screen.findByText('Body words of the page.');
        const head = container.querySelector('[data-wiki-head="doctrine"]') as HTMLElement;
        expect(head.className).toContain('wk-hero');
        expect(within(head).getByText('Doctrine')).toBeInTheDocument();
        expect(within(head).getByText('Current')).toBeInTheDocument();
        expect(within(head).getByText('Restricted · Clearance 2 · NOFORN')).toBeInTheDocument();
        expect(within(head).getByRole('heading', { level: 1, name: 'Search and rescue' })).toBeInTheDocument();
        expect(within(head).getByText('How we run a rescue call.')).toBeInTheDocument();
        expect(head.querySelector('img.wk-hero-img')?.getAttribute('src')).toBe('https://cdn.example/cover.webp');
        const box = screen.getByRole('region', { name: 'At a glance' });
        expect(within(box).getByText('RESCUE NET')).toBeInTheDocument();
        expect(container.querySelector('[data-wiki-band]')).toBeNull();
    });

    it('lore: the serif frame and its infobox; no out-of-date tap; written by who started it', async () => {
        const { container } = mount('lore');
        await screen.findByText('Body words of the page.');
        expect(container.querySelector('article.wk-frame.wk-lore')).not.toBeNull();
        expect(screen.getByRole('heading', { level: 1, name: 'Search and rescue' }).className).toContain('font-serif');
        expect(screen.getByRole('region', { name: 'In this story' })).toBeInTheDocument();
        expect(container.querySelector('[data-wiki-tap="helped"]')).not.toBeNull();
        expect(container.querySelector('[data-wiki-tap="stale"]')).toBeNull();
        expect(container.querySelector('[data-wiki-attribution]')).toHaveTextContent('Written by member 3');
    });

    it('reference: no cover; checked by whom, and Mark as checked only for an editor', async () => {
        const h = handlers();
        const { container } = mount('reference', { canEdit: true, over: { checkedAt: '2026-09-14T00:00:00Z', checkedById: 15, coverImageUrl: 'https://cdn.example/c.webp' }, h });
        await screen.findByText('Body words of the page.');
        expect(container.querySelector('.wk-hero')).toBeNull();
        expect(container.querySelector('img')).toBeNull();
        const checked = container.querySelector('[data-wiki-checked]') as HTMLElement;
        expect(checked).toHaveTextContent('Checked D(2026-09-14) by member 15');
        fireEvent.click(within(checked).getByRole('button', { name: 'Mark as checked' }));
        await waitFor(() => expect(h.markChecked).toHaveBeenCalledWith(ID));
        document.body.innerHTML = '';
        const r = mount('reference', { canEdit: false, over: { checkedAt: null } });
        await screen.findByText('Body words of the page.');
        expect(r.container.querySelector('[data-wiki-checked]')).toHaveTextContent('Not checked yet');
        expect(screen.queryByRole('button', { name: 'Mark as checked' })).toBeNull();
    });

    it('reference: a table filters its rows and copies itself as text; a plain page\'s table has neither', async () => {
        const writeText = vi.fn(async () => undefined);
        Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
        const { container } = mount('reference');
        const filter = await screen.findByRole('searchbox', { name: 'Filter this table' });
        fireEvent.change(filter, { target: { value: 'apollo' } });
        const style = container.querySelector('.wk-table style') as HTMLStyleElement;
        // The header row and Apollo stay; Cutlass Red (the table's second row) is hidden.
        expect(style.textContent).toMatch(/tr:nth-child\(2\)\{display:none\}$/);
        expect(style.textContent).not.toMatch(/nth-child\(1\)|nth-child\(3\)/);
        expect(screen.getByText('1 of 2 rows')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
        await waitFor(() => expect(writeText).toHaveBeenCalledWith('Hull\tMedigel\nCutlass Red\t4\nApollo\t12'));
        expect(await screen.findByRole('status')).toHaveTextContent('Copied');
        document.body.innerHTML = '';
        mount('plain', { over: { content: { type: 'doc', content: [para('Body words of the page.'), TABLE] } } });
        await screen.findByText('Body words of the page.');
        expect(screen.queryByRole('searchbox', { name: 'Filter this table' })).toBeNull();
    });

    it('onboarding: its badge and its reading time from the words', async () => {
        const { container } = mount('onboarding', { over: { wordCount: 900 } });
        await screen.findByText('Body words of the page.');
        const head = container.querySelector('[data-wiki-head="onboarding"]') as HTMLElement;
        expect(within(head).getByText('Onboarding')).toBeInTheDocument();
        expect(within(head).getByText('5 min read')).toBeInTheDocument();
    });
});

describe('every state of the page read says what it is', () => {
    it('the one 404, a failed read with its retry, and loading', async () => {
        const { page } = rows('doctrine');
        const reload = vi.fn();
        const base = { page, allPages: [page], canEdit: true, canDelete: false, onEdit: vi.fn(), onDelete: vi.fn(), isDeleting: false, deleteError: null };
        const r = render(<WikiReaderPage {...base} detail={{ status: 'notFound', page: null, reload }} />);
        expect(screen.getByText('That page is not available.')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
        expect(r.container.querySelector('[data-wiki-taps]')).toBeNull();
        r.rerender(<WikiReaderPage {...base} detail={{ status: 'error', page: null, reload }} />);
        expect(screen.getByText("Couldn't load this page.")).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        expect(reload).toHaveBeenCalled();
        r.rerender(<WikiReaderPage {...base} detail={{ status: 'loading', page: null, reload }} />);
        expect(r.container.querySelector('[aria-busy="true"]')).not.toBeNull();
        expect(screen.queryByText('0 people')).toBeNull();
    });

    it('Linked from: the first names, "and N more", the count in place of what the reader may not read, Unavailable when absent', async () => {
        const items = ['A', 'B', 'C', 'D', 'E'].map((t, i) => ({ kind: 'page' as const, id: `2222222${i}-2222-4222-8222-222222222222`, title: `Page ${t}`, template: 'plain' as const, updatedAt: '2026-10-01T00:00:00Z' }));
        const { container } = mount('plain', { over: { linkedFrom: { items, withheld: 1, next: null } } });
        await screen.findByText('Body words of the page.');
        const lf = container.querySelector('[data-wiki-linked-from]') as HTMLElement;
        expect(lf).toHaveTextContent('Page A, Page B, Page C and 2 more');
        expect(lf).toHaveTextContent('1 page you cannot read links here');
        expect(lf).not.toHaveTextContent('Page D');
        fireEvent.click(within(lf).getByRole('button', { name: '2 more' }));
        expect(await within(lf).findByText('Page E')).toBeInTheDocument();
        document.body.innerHTML = '';
        const r = mount('plain', { over: { linkedFrom: undefined } });
        await screen.findByText('Body words of the page.');
        expect(r.container.querySelector('[data-wiki-linked-from]')).toHaveTextContent('Linked fromUnavailable');
    });

    it('The page read\'s Lessons reach Linked from (tests/wikiBacklinksLessons.test.tsx holds the group)', async () => {
        const lessons = { state: 'ok' as const, items: [{ lessonId: 7, title: 'Taking a rescue call', courseId: '33333333-3333-4333-8333-333333333333', courseTitle: 'Rescue Basics', required: true }], more: 0 };
        const { container } = mount('plain', { over: { linkedFromLessons: lessons } });
        await screen.findByText('Body words of the page.');
        const group = container.querySelector('[data-wiki-linked-from] [data-wiki-linked-lessons]') as HTMLElement;
        expect(group).toHaveTextContent('Taking a rescue call in Rescue BasicsRequired reading');
    });

    it('The page read\'s Operations reach Linked from (tests/opTextLinksScreens.test.tsx holds the group)', async () => {
        const operations = { state: 'ok' as const, items: [{ operationId: '44444444-4444-4444-8444-444444444444', name: 'OP LANTERN', status: 'Scheduled', order: false, debrief: true }], more: 0, cut: false };
        const { container } = mount('plain', { over: { linkedFromOperations: operations } });
        await screen.findByText('Body words of the page.');
        const group = container.querySelector('[data-wiki-linked-from] [data-wiki-linked-operations]') as HTMLElement;
        expect(group).toHaveTextContent('OP LANTERN in the debrief');
    });

    it('The targets the page drew live (its body\'s live links, Linked from\'s Operations) are held while it is on screen', async () => {
        const { drawnRelationOf } = await import('../lib/support/drawnRelation');
        const REC = 'd0000000-0000-4000-8000-000000000001';
        const operations = { state: 'ok' as const, items: [{ operationId: '44444444-4444-4444-8444-444444444444', name: 'OP LANTERN', status: 'Scheduled', order: true, debrief: false }], more: 0, cut: false };
        const content = { type: 'doc', content: [{ type: 'paragraph', content: [
            { type: 'text', text: 'See ' }, { type: 'wikilink', attrs: { kind: 'record', id: REC, nid: 'n1', title: 'Bay 3', meta: null } },
            { type: 'text', text: ' and ' }, { type: 'wikilink', attrs: { kind: 'member', nid: 'n2' } },
        ] }] };
        const view = mount('plain', { over: { linkedFromOperations: operations, content } });
        await screen.findByText('OP LANTERN', { exact: false });
        // The hold is taken in an effect after the text paints: waited for, never read in the same tick.
        await waitFor(() => expect(drawnRelationOf('wiki', ID)).toEqual({ tie: 'reader', reads: ['operation:44444444-4444-4444-8444-444444444444', `record:${REC}`] }), { timeout: timeBudget(3000) });
        view.unmount();
        expect(drawnRelationOf('wiki', ID)).toBeNull();
    });

    it('The page read\'s Staff notes reach Linked from (tests/staffNoteLinksScreens.test.tsx holds the group)', async () => {
        const staffNotes = { state: 'ok' as const, items: [{ memberId: 11, name: 'Ann Able', admin: false, personnel: true }], more: 0, cut: false };
        const { container } = mount('plain', { over: { linkedFromStaffNotes: staffNotes } });
        await screen.findByText('Body words of the page.');
        const group = container.querySelector('[data-wiki-linked-from] [data-wiki-linked-staff-notes]') as HTMLElement;
        expect(group).toHaveTextContent('in the personnel notes');
    });
});
