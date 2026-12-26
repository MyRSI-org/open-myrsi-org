import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';

// A Wiki page (plain and templated), New page and the editor centre their column in the space beside the page tree on a very wide
// screen, and only there: at phone and normal widths the column keeps to the left as before, its own width unchanged. jsdom draws
// no layout, so each column is checked for what decides it: its width class as it was, the centring only under the wide breakpoint,
// and no horizontal margin of its own at any narrower width.

vi.mock('../services/apiService', () => ({
    default: {
        getWikiClassifyPreview: vi.fn(async () => ({ wikiClassifyPreview: { readers: 9 } })),
        getWikiDrafts: vi.fn(async () => ({ wikiDrafts: { drafts: [], draft: null } })),
        uploadOrgMedia: vi.fn(), uploadMedia: vi.fn(),
    },
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ securityClearances: [{ id: 1, level: 1, name: 'Internal' }], limitingMarkers: [] }) }));
vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign((s: string) => s, { date: (s: string) => s });
    return { useFormatDate: () => fmt, useAuth: () => ({ currentUser: { clearanceLevel: { level: 1 }, limitingMarkers: [] } }) };
});
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ default: ({ userId }: { userId: number }) => <span>member {userId}</span> }));

import WikiReaderPage from '../components/views/wiki/reader/WikiReaderPage';
import WikiNewPage from '../components/views/wiki/WikiNewPage';
import WikiPageEditor from '../components/views/wiki/WikiPageEditor';
import type { WikiPage, WikiPageDetail } from '../types';
import type { WikiTemplate } from '../lib/wiki/vocab';

const WIDE = 'min-[2048px]:mx-auto';
const PAGE = (template: WikiTemplate): WikiPage => ({
    id: '5a000000-0000-4000-8000-0000000000aa', parentPageId: null, title: 'Rescue SOP', classificationLevel: 0, sortOrder: 0,
    limitingMarkers: [], updatedAt: '2026-10-01T00:00:00.000Z', template,
});
const detailOf = (page: WikiPage) => ({
    ...page, content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hold the line.' }] }] },
    createdAt: '2026-01-01T00:00:00Z', startedById: 3, lastEditorId: 3, contributorIds: [3], contributorCount: 1, helpedCount: 0, staleCount: 0,
    myMarks: { helped: false, stale: false }, linkedFrom: { items: [], withheld: 0, next: null }, staleReasons: [],
}) as unknown as WikiPageDetail;

/** The page's one column: its width class kept, centred under the wide breakpoint alone, no horizontal margin below it. */
const expectWideOnlyCentre = (width: string) => {
    const columns = document.querySelectorAll('[data-wiki-column]');
    expect(columns).toHaveLength(1);
    const classes = (columns[0] as HTMLElement).className.split(/\s+/);
    expect(classes).toContain(width);
    expect(classes).toContain(WIDE);
    expect(classes.filter((c) => /^-?m[xlrs]?-|^-?me-|^-?ms-/.test(c))).toEqual([]);
    expect(classes.filter((c) => /:-?m[xlrse]?-/.test(c) && c !== WIDE)).toEqual([]);
};

afterEach(() => { cleanup(); });

describe('the Wiki column on a very wide screen', () => {
    it.each<[WikiTemplate, string]>([['plain', 'max-w-[820px]'], ['doctrine', 'max-w-[1120px]']])('a %s page', async (template, width) => {
        const page = PAGE(template);
        render(
            <WikiReaderPage page={page} allPages={[page]} detail={{ status: 'ready', page: detailOf(page), reload: vi.fn() }} canEdit={false} canDelete={false}
                onEdit={vi.fn()} onDelete={vi.fn()} isDeleting={false} deleteError={null} handlers={{ mark: vi.fn(), unmark: vi.fn(), markChecked: vi.fn() }} />,
        );
        await screen.findByText('Hold the line.');
        expectWideOnlyCentre(width);
    });

    it('New page', () => {
        render(<WikiNewPage start={{ parentId: null, words: null }} allPages={[]} onCreate={vi.fn()} onCancel={vi.fn()} />);
        expect(screen.getByRole('heading', { name: 'New page' })).toBeInTheDocument();
        expectWideOnlyCentre('max-w-[820px]');
    });

    it('the editor', async () => {
        const page = PAGE('plain');
        render(<WikiPageEditor page={page} opened={detailOf(page)} allPages={[]} onSave={vi.fn()} onSaved={vi.fn()} onCancel={vi.fn()} />);
        expect(await screen.findByRole('textbox', { name: 'Page title' })).toBeInTheDocument();
        expectWideOnlyCentre('max-w-[820px]');
    });
});

describe('a templated page\'s head spans the space beside the tree', () => {
    it.each<WikiTemplate>(['doctrine', 'lore', 'onboarding', 'reference'])('a %s page: the head is outside the column and nothing caps its width; its words, the body and the foot keep to the column', async (template) => {
        const page = PAGE(template);
        render(
            <WikiReaderPage page={page} allPages={[page]} detail={{ status: 'ready', page: detailOf(page), reload: vi.fn() }} canEdit={false} canDelete={false}
                onEdit={vi.fn()} onDelete={vi.fn()} isDeleting={false} deleteError={null} handlers={{ mark: vi.fn(), unmark: vi.fn(), markChecked: vi.fn() }} />,
        );
        await screen.findByText('Hold the line.');
        const head = document.querySelector(`[data-wiki-head="${template}"]`) as HTMLElement;
        const column = document.querySelector('[data-wiki-column]') as HTMLElement;
        expect(column.contains(head)).toBe(false);
        for (let el: HTMLElement | null = head; el && !el.hasAttribute('data-wiki-page'); el = el.parentElement) {
            expect([...el.classList].filter((c) => /(^|:)(max-)?w-|(^|:)-?m[xlrse]?-/.test(c)), el.tagName).toEqual([]);
        }
        // The head's words stand over the column's: the same width and the same wide-screen centring.
        const words = screen.getByRole('heading', { level: 1, name: 'Rescue SOP' }).parentElement as HTMLElement;
        expect(words.classList).toContain('max-w-[1120px]');
        expect(words.classList).toContain(WIDE);
        expect(words.classList).toContain('w-full');
        expect(column.querySelector('.wk-body')).not.toBeNull();
        expect(column.querySelector('[data-wiki-foot]')).not.toBeNull();
    });
});

describe('a plain page bar sits on its pane gutter', () => {
    it('the crumbs bar has the same side padding as the column pane under it', async () => {
        const page = PAGE('plain');
        render(
            <WikiReaderPage page={page} allPages={[page]} detail={{ status: 'ready', page: detailOf(page), reload: vi.fn() }} canEdit={false} canDelete={false}
                onEdit={vi.fn()} onDelete={vi.fn()} isDeleting={false} deleteError={null} handlers={{ mark: vi.fn(), unmark: vi.fn(), markChecked: vi.fn() }} />,
        );
        await screen.findByText('Hold the line.');
        const sidesOf = (el: Element): string[] => el.className.split(/\s+/).filter((c) => /^(?:md:)?px-/.test(c));
        const bar = document.querySelector('[data-page-bar]') as HTMLElement;
        const pane = (document.querySelector('[data-wiki-column]') as HTMLElement).parentElement as HTMLElement;
        expect(sidesOf(pane)).toEqual(['px-4', 'md:px-8']);
        expect(sidesOf(bar)).toEqual(sidesOf(pane));
    });
});
