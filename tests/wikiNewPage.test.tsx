import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';

// =============================================================================
// New page: the four template cards and Plain, then the title, the parent, the level and the caveats (with who could read
// it), then the words. The create sends the template with them; written from red words it starts titled with them and
// sends `fromWanted`; a refusal is said in the server's words and nothing typed is lost. Levels above the writer's own and
// caveats they do not hold are not offered.
// =============================================================================

vi.mock('../services/apiService', () => ({ default: { getWikiClassifyPreview: vi.fn(async () => ({ wikiClassifyPreview: { readers: 9 } })), uploadOrgMedia: vi.fn(), uploadMedia: vi.fn() } }));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        securityClearances: [{ id: 1, level: 1, name: 'Internal', description: 'Members, not allies' }, { id: 2, level: 2, name: 'Restricted' }, { id: 3, level: 3, name: 'Secret' }],
        limitingMarkers: [{ id: 7, name: 'Noforn', code: 'NOFORN' }, { id: 8, name: 'Alpha', code: 'ALPHA' }],
    }),
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: { clearanceLevel: { level: 2 }, limitingMarkers: [{ id: 7 }] } }) }));

import WikiNewPage from '../components/views/wiki/WikiNewPage';
import type { WikiPage } from '../types';

const PARENT: WikiPage = { id: '5a000000-0000-4000-8000-0000000000aa', parentPageId: null, title: 'Operations', classificationLevel: 0, sortOrder: 0, limitingMarkers: [], updatedAt: 'x' };

describe('New page', () => {
    it("Its editor holds a link field open, so a page held at the address names no targets for a picture's filing", async () => {
        const { holdDrawnRelation, drawnRelationOf } = await import('../lib/support/drawnRelation');
        const release = holdDrawnRelation('wiki', PARENT.id, { tie: 'reader', reads: ['member:77'] });
        const view = render(<WikiNewPage start={{ parentId: PARENT.id, words: 'Night ops' }} allPages={[PARENT]} onCreate={vi.fn()} onCancel={vi.fn()} />);
        expect(drawnRelationOf('wiki', PARENT.id)).toEqual({ tie: 'reader', links: true });
        view.unmount();
        expect(drawnRelationOf('wiki', PARENT.id)).toEqual({ tie: 'reader', reads: ['member:77'] });
        release();
    });

    it('offers the four templates and Plain, and creates with the template, title, place and classification', async () => {
        const onCreate = vi.fn(async (_data: Record<string, unknown>) => undefined);
        render(<WikiNewPage start={{ parentId: PARENT.id, words: null }} allPages={[PARENT]} onCreate={onCreate} onCancel={vi.fn()} />);
        for (const t of ['Doctrine', 'Lore', 'Reference', 'Onboarding', 'Plain']) expect(screen.getByRole('radio', { name: new RegExp(t) })).toBeInTheDocument();
        // Each card draws its layout sketch above its title (1c).
        expect([...document.querySelectorAll('[data-wiki-template-sketch]')].map((e) => e.getAttribute('data-wiki-template-sketch'))).toEqual(['doctrine', 'lore', 'reference', 'onboarding', 'plain']);
        fireEvent.click(screen.getByRole('radio', { name: /Doctrine/ }));
        fireEvent.change(screen.getByRole('textbox', { name: /Title/ }), { target: { value: 'Search and rescue SOP' } });
        fireEvent.click(screen.getByRole('radio', { name: /L2\s*Restricted/ }));
        fireEvent.click(screen.getByRole('button', { name: /^NOFORN/ }));
        // The stamp as the page will carry it, from the level and the caveats chosen (the reader's own words).
        expect(document.querySelector('[data-wiki-settings-stamp]')).toHaveTextContent('Restricted · Clearance 2 · NOFORN');
        await act(async () => { fireEvent.click(screen.getByText('Save')); });
        expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({
            title: 'Search and rescue SOP', template: 'doctrine', parentPageId: PARENT.id, classificationLevel: 2, markerIds: [7],
        }));
        expect(onCreate.mock.calls[0][0]).not.toHaveProperty('fromWanted');
    });

    it('offers only the levels within the writer\'s clearance and the caveats they hold', () => {
        render(<WikiNewPage start={{ parentId: null, words: null }} allPages={[]} onCreate={vi.fn()} onCancel={vi.fn()} />);
        const levels = (screen.getAllByRole('radio') as HTMLInputElement[]).filter((r) => r.name === 'wiki-settings-level').map((r) => r.value);
        expect(levels).toEqual(['0', '1', '2']);
        // Each level by its org name and its one line; each caveat by its code and name.
        expect(screen.getByRole('radio', { name: /L1\s*Internal\s*Members, not allies/ })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'NOFORN Noforn' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /^ALPHA/ })).toBeNull();
    });

    it('written from red words: titled with them, and the create sends them as fromWanted', async () => {
        const onCreate = vi.fn(async () => undefined);
        render(<WikiNewPage start={{ parentId: null, words: 'Rescue Wing casualty reports' }} allPages={[]} onCreate={onCreate} onCancel={vi.fn()} />);
        expect((screen.getByRole('textbox', { name: /Title/ }) as HTMLInputElement).value).toBe('Rescue Wing casualty reports');
        await act(async () => { fireEvent.click(screen.getByText('Save')); });
        expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ title: 'Rescue Wing casualty reports', fromWanted: 'Rescue Wing casualty reports', template: 'plain' }));
    });

    it('a refusal is said in the server\'s words and the title stays; no title is asked for in words', async () => {
        const onCreate = vi.fn(async () => { throw new Error('You cannot classify a page above your own clearance level.'); });
        render(<WikiNewPage start={{ parentId: null, words: null }} allPages={[]} onCreate={onCreate} onCancel={vi.fn()} />);
        await act(async () => { fireEvent.click(screen.getByText('Save')); });
        expect(onCreate).not.toHaveBeenCalled();
        expect(screen.getByText('A page needs a title.')).toBeInTheDocument();
        fireEvent.change(screen.getByRole('textbox', { name: /Title/ }), { target: { value: 'Mine' } });
        await act(async () => { fireEvent.click(screen.getByText('Save')); });
        expect(screen.getByRole('alert')).toHaveTextContent('You cannot classify a page above your own clearance level.');
        expect((screen.getByRole('textbox', { name: /Title/ }) as HTMLInputElement).value).toBe('Mine');
    });
});
