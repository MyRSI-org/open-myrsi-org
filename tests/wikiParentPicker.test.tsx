import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

// The Parent page list of a page's settings offers no page listed apart (Elsewhere in the wiki); the server refuses every
// move under one (WIKI_MOVE_UNDER_ELSEWHERE_WORDS), so the choice is hidden, never offered and refused. The page's own
// parent stays offered (choosing it is no move); New page may place a page there (a create may).
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ securityClearances: [], limitingMarkers: [] }) }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: { id: 1, clearanceLevel: { level: 0 }, limitingMarkers: [] } }) }));
vi.mock('../components/views/wiki/editor/WikiClassifyPanel', () => ({ default: () => null }));
vi.mock('../components/shared/ui/surface/ImageField', () => ({ default: () => null }));

import WikiPageSettings from '../components/views/wiki/WikiPageSettings';
import type { WikiPage } from '../types';

const page = (id: string, title: string, over: Partial<WikiPage> = {}): WikiPage =>
    ({ id, title, parentPageId: null, classificationLevel: 0, sortOrder: 0, limitingMarkers: [], updatedAt: '2026-11-01T00:00:00Z', ...over }) as WikiPage;
const value = (parentPageId: string | null) =>
    ({ template: 'plain', summary: '', coverImageUrl: null, facts: [], doctrineStatus: null, readingMinutes: '', parentPageId, classificationLevel: 0, markerIds: [], menuStructureLocked: false }) as never;
const offered = () => screen.queryAllByRole('option').map((o) => o.textContent);

describe('the Parent page list', () => {
    it('offers no page listed apart for a page in the tree', () => {
        const top = page('top', 'Top');
        const side = page('side', 'Side', { sortOrder: 1 });
        const deep = page('deep', 'Deep2', { elsewhere: true, sortOrder: 2 });
        render(<WikiPageSettings value={value(null)} onChange={() => {}} page={top} allPages={[top, side, deep]} />);
        expect(offered()).toEqual(['At the top', 'Side']);
    });

    it('keeps the page\'s own parent offered when that parent is listed apart', () => {
        const deep = page('deep', 'Deep2', { elsewhere: true });
        const other = page('other', 'Other2', { elsewhere: true, sortOrder: 1 });
        const own = page('own', 'Own', { parentPageId: 'deep', elsewhere: true, sortOrder: 2 });
        const top = page('top', 'Top', { sortOrder: 3 });
        render(<WikiPageSettings value={value('deep')} onChange={() => {}} page={own} allPages={[deep, other, own, top]} />);
        expect(offered()).toEqual(['At the top', 'Deep2', 'Top']);
    });

    it('offers a page listed apart to a new page', () => {
        const top = page('top', 'Top');
        const deep = page('deep', 'Deep2', { elsewhere: true, sortOrder: 1 });
        render(<WikiPageSettings mode="new" value={value(null)} onChange={() => {}} allPages={[top, deep]} />);
        expect(offered()).toContain('Deep2');
    });
});
