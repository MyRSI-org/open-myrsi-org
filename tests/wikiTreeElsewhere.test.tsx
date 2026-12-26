import { describe, it, expect } from 'vitest';
import React from 'react';
import { render, screen, within } from '@testing-library/react';

// The v15 tree shows a page with a withheld ancestor in ONE flat list apart, "Elsewhere in the wiki", in the order the
// server gives (by title), never nested and never draggable; the tree above holds only the pages whose every ancestor the
// reader may read.
import WikiPageTree from '../components/views/wiki/WikiPageTree';
import type { WikiPage } from '../types';

const page = (id: string, title: string, sortOrder: number, extra: Partial<WikiPage> = {}): WikiPage => ({
    id, parentPageId: null, title, classificationLevel: 0, sortOrder, limitingMarkers: [], updatedAt: '2026-10-20T00:00:00Z', ...extra,
});

describe('the v15 tree lists pages under a withheld parent apart', () => {
    it('Elsewhere in the wiki: flat, in the server\'s order, never in the tree above or nested under a readable parent', () => {
        const pages = [
            page('a', 'Alpha root', 0),
            page('b', 'Bravo root', 1),
            page('z', 'Annex', 2, { elsewhere: true }),
            page('y', 'Zulu under annex', 3, { elsewhere: true, parentPageId: 'z' }),
        ];
        render(<WikiPageTree pages={pages} selectedPageId={null} onSelect={() => undefined} onReorder={() => undefined} canEdit />);
        const apart = screen.getByTestId('wiki-tree-elsewhere');
        expect(within(apart).getByText('Elsewhere in the wiki')).toBeInTheDocument();
        const titles = within(apart).getAllByText(/Annex|Zulu under annex/).map((n) => n.textContent);
        expect(titles).toEqual(['Annex', 'Zulu under annex']);
        // The page under a readable parent listed apart is shown once, in the flat list, and its row is not draggable.
        expect(screen.getAllByText('Zulu under annex')).toHaveLength(1);
        expect(screen.getAllByText('Annex')).toHaveLength(1);
        expect(within(apart).getByText('Annex').closest('[draggable]')?.getAttribute('draggable')).toBe('false');
        expect(within(apart).queryByText('Alpha root')).toBeNull();
    });

    it('no section when nothing is listed apart', () => {
        render(<WikiPageTree pages={[page('a', 'Alpha root', 0)]} selectedPageId={null} onSelect={() => undefined} canEdit={false} />);
        expect(screen.queryByTestId('wiki-tree-elsewhere')).toBeNull();
    });
});
