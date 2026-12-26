import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

// =============================================================================
// The capture marking. A classified page (a level above 0, or any caveat) marks its body, its classification stamp and
// its editors' notes `data-capture="classified"`, so an Alt+B screenshot leaves them out; every live or withheld link
// chip is marked on any page. An open page's body and stamp are not, and a red or removed link (words with no target)
// is not.
// =============================================================================

vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ securityClearances: [{ id: 1, level: 3, name: 'Confidential' }], limitingMarkers: [] }) }));
vi.mock('../contexts/AuthContext', () => ({ useFormatDate: () => ({ date: (s: string) => s }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ default: ({ userId }: { userId: number }) => <span>member {userId}</span> }));

import WikiReaderPage from '../components/views/wiki/reader/WikiReaderPage';
import type { WikiPage, WikiPageDetail } from '../types';
import type { WikiTemplate } from '../lib/wiki/vocab';

const ID = '66666666-6666-4666-8666-666666666666';
const link = (attrs: Record<string, unknown>) => ({ type: 'wikilink', attrs });
const BODY = {
    type: 'doc',
    content: [{
        type: 'paragraph',
        content: [
            { type: 'text', text: 'Classified words. ' },
            link({ kind: 'page', id: '77777777-7777-4777-8777-777777777777', nid: 'nidLive0001', title: 'Convoy SOP', meta: 'plain' }),
            { type: 'text', text: ' ' },
            link({ kind: 'page', nid: 'nidHidden01' }),
            { type: 'text', text: ' ' },
            link({ kind: 'page', nid: 'nidRed00001', label: 'Rescue loadout' }),
            { type: 'text', text: ' ' },
            link({ kind: 'unit', nid: 'nidGone0001', state: 'removed' }),
        ],
    }],
};

function mount(template: WikiTemplate, level: number, caveat: boolean, canEdit = false) {
    const page: WikiPage = {
        id: ID, parentPageId: null, title: 'Page', classificationLevel: level, sortOrder: 0, updatedAt: '2026-10-20T00:00:00Z', template,
        limitingMarkers: caveat ? [{ id: 4, name: 'Noforn', code: 'NOFORN' } as WikiPage['limitingMarkers'][number]] : [],
    };
    const d = {
        ...page, content: BODY, createdAt: '2026-01-01T00:00:00Z', startedById: 3, lastEditorId: 3, contributorIds: [3], contributorCount: 1,
        helpedCount: 0, staleCount: 1, myMarks: { helped: false, stale: false }, linkedFrom: { items: [], withheld: 0, next: null },
        staleReasons: [{ reason: 'specific', note: 'The grid changed' }],
    } as unknown as WikiPageDetail;
    return render(
        <WikiReaderPage page={page} allPages={[page]} detail={{ status: 'ready', page: d, reload: vi.fn() }} canEdit={canEdit} canDelete={false}
            onEdit={vi.fn()} onDelete={vi.fn()} isDeleting={false} deleteError={null} handlers={{ mark: vi.fn(), unmark: vi.fn(), markChecked: vi.fn() }} />,
    );
}
const marked = (el: Element) => el.closest('[data-capture="classified"]') !== null;

describe('a classified page marks what an Alt+B capture must leave out', () => {
    it('a template frame: the body, the stamp, the notes and every live or withheld chip; never a red or removed link', async () => {
        const { container } = mount('doctrine', 3, false, true);
        await screen.findByText('Convoy SOP');
        expect(screen.getByText(/Classified words\./).closest('.wk-body')?.getAttribute('data-capture')).toBe('classified');
        expect(container.querySelector('[data-wiki-stamp]')?.getAttribute('data-capture')).toBe('classified');
        expect(screen.getByText('The grid changed').getAttribute('data-capture')).toBe('classified');
        for (const shape of ['live', 'withheld']) {
            for (const chip of container.querySelectorAll(`[data-wiki-chip="${shape}"]`)) expect(chip.getAttribute('data-capture')).toBe('classified');
        }
        expect(container.querySelector('[data-wiki-chip="red"]')?.hasAttribute('data-capture')).toBe(false);
        expect(container.querySelector('[data-wiki-chip="removed"]')?.hasAttribute('data-capture')).toBe(false);
    });

    it('plain: the two bands, the level chip, the caveat chip and the body', async () => {
        const { container } = mount('plain', 3, true);
        await screen.findByText('Convoy SOP');
        const bands = container.querySelectorAll('[data-wiki-band]');
        expect(bands).toHaveLength(2);
        for (const b of bands) expect(b.getAttribute('data-capture')).toBe('classified');
        expect(screen.getByText('Level 3').getAttribute('data-capture')).toBe('classified');
        expect(screen.getByText('NOFORN').getAttribute('data-capture')).toBe('classified');
        expect(marked(screen.getByText(/Classified words\./))).toBe(true);
    });

    it('a caveat alone makes a page classified', async () => {
        const { container } = mount('reference', 0, true);
        await screen.findByText('Convoy SOP');
        expect(container.querySelector('.wk-body')?.getAttribute('data-capture')).toBe('classified');
        expect(container.querySelector('[data-wiki-stamp]')?.getAttribute('data-capture')).toBe('classified');
    });
});

describe('an open page', () => {
    it('leaves its body and stamp unmarked, and still marks its live and withheld chips', async () => {
        const { container } = mount('doctrine', 0, false);
        await screen.findByText('Convoy SOP');
        expect(container.querySelector('.wk-body')?.hasAttribute('data-capture')).toBe(false);
        const stamp = container.querySelector('[data-wiki-stamp]') as HTMLElement;
        expect(stamp.textContent).toBe('Open to all members');
        expect(stamp.hasAttribute('data-capture')).toBe(false);
        expect(container.querySelector('[data-wiki-chip="live"]')?.getAttribute('data-capture')).toBe('classified');
        expect(container.querySelector('[data-wiki-chip="withheld"]')?.getAttribute('data-capture')).toBe('classified');
    });
});

// A page under a classified parent the reader may read is open itself, so its view is not classified, and the parent's
// title in the crumbs is marked; the open page's own crumb and the Wiki crumb are not.
describe('the crumbs', () => {
    it('The open page and the Wiki crumb keep their words', async () => {
        const parent: WikiPage = {
            id: '88888888-8888-4888-8888-888888888888', parentPageId: null, title: 'Operation KESTREL ingress plan', classificationLevel: 3, sortOrder: 0,
            updatedAt: '2026-10-20T00:00:00Z', template: 'plain', limitingMarkers: [],
        };
        const child: WikiPage = { ...parent, id: ID, parentPageId: parent.id, title: 'Fuel stops', classificationLevel: 0 };
        const d = {
            ...child, content: { type: 'doc', content: [] }, createdAt: '2026-01-01T00:00:00Z', startedById: 3, lastEditorId: 3, contributorIds: [3],
            contributorCount: 1, helpedCount: 0, staleCount: 0, myMarks: { helped: false, stale: false }, linkedFrom: { items: [], withheld: 0, next: null },
            staleReasons: [],
        } as unknown as WikiPageDetail;
        render(
            <WikiReaderPage page={child} allPages={[parent, child]} detail={{ status: 'ready', page: d, reload: vi.fn() }} canEdit={false} canDelete={false}
                onEdit={vi.fn()} onDelete={vi.fn()} isDeleting={false} deleteError={null} handlers={{ mark: vi.fn(), unmark: vi.fn(), openHome: vi.fn() }} />,
        );
        const bar = screen.getByRole('navigation', { name: 'Breadcrumb' });
        const crumb = (words: string) => Array.from(bar.querySelectorAll('*')).find((el) => el.textContent === words && el.children.length === 0) as Element;
        expect(marked(crumb('Operation KESTREL ingress plan'))).toBe(true);
        expect(marked(crumb('Fuel stops'))).toBe(false);
        expect(marked(crumb('Wiki'))).toBe(false);
    });
});
