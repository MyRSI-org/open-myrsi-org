import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';

// =============================================================================
// A link the reader may not read. The server sends a withheld node as `{ kind, nid }` alone (lib/db/wikiLinks.ts); the
// chip draws the uniform "Wiki page · not available to you", the kind word its only difference, and carries nothing else:
// no title, no id, no nid, no level, nobody to ask. Two withheld links to different pages are the same node. Its explainer
// opens on a tap and offers the door, Request clearance, only to a member who may file one. Red, removed and live links
// draw as their own shapes; Write it only for wiki:add_page.
// =============================================================================

vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ securityClearances: [], limitingMarkers: [] }) }));
vi.mock('../contexts/AuthContext', () => ({ useFormatDate: () => ({ date: (s: string) => s }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ default: ({ userId }: { userId: number }) => <span data-member-chip={userId}>member {userId}</span> }));

import WikiReaderPage from '../components/views/wiki/reader/WikiReaderPage';
import { WikiLinkChip } from '../components/views/wiki/reader/WikiLinkChip';
import { WikiReaderEnvContext, type WikiReaderEnv } from '../components/views/wiki/reader/wikiReaderEnv';
import { wikiClearanceDoorOpen } from '../components/views/wiki/reader/wikiReaderModel';
import type { WikiPage, WikiPageDetail } from '../types';

const ID = '44444444-4444-4444-8444-444444444444';
const LIVE = '55555555-5555-4555-8555-555555555555';
const link = (attrs: Record<string, unknown>) => ({ type: 'wikilink', attrs });
// The shapes the projection sends (lib/db/wikiLinks.ts projectDocForReader).
const BODY = {
    type: 'doc',
    content: [{
        type: 'paragraph',
        content: [
            { type: 'text', text: 'Escorts operate under ' },
            link({ kind: 'page', nid: 'nidHiddenAAA' }),
            { type: 'text', text: ' and ' },
            link({ kind: 'page', nid: 'nidHiddenBBB' }),
            { type: 'text', text: '; see ' },
            link({ kind: 'page', id: LIVE, nid: 'nidLive0001', title: 'Convoy SOP', meta: 'doctrine' }),
            { type: 'text', text: ', ' },
            link({ kind: 'member', id: '15', nid: 'nidMember01', title: 'J. Vance', meta: null }),
            { type: 'text', text: ', ' },
            link({ kind: 'page', nid: 'nidRed00001', label: 'Rescue loadout' }),
            { type: 'text', text: ' and ' },
            link({ kind: 'operation', nid: 'nidGoneOp01', state: 'removed' }),
            { type: 'text', text: '.' },
        ],
    }],
};
const page: WikiPage = { id: ID, parentPageId: null, title: 'SAR SOP', classificationLevel: 0, sortOrder: 0, limitingMarkers: [], updatedAt: '2026-10-20T00:00:00Z', template: 'doctrine' };
const detail = { ...page, content: BODY, createdAt: '2026-01-01T00:00:00Z', startedById: 3, lastEditorId: 3, contributorIds: [3], contributorCount: 1, helpedCount: 0, staleCount: 0, myMarks: { helped: false, stale: false }, linkedFrom: { items: [], withheld: 0, next: null } } as unknown as WikiPageDetail;

function mountBody(env: WikiReaderEnv = {}) {
    return render(
        <WikiReaderEnvContext value={env}>
            <WikiReaderPage page={page} allPages={[page]} detail={{ status: 'ready', page: detail, reload: vi.fn() }} canEdit={false} canDelete={false}
                onEdit={vi.fn()} onDelete={vi.fn()} isDeleting={false} deleteError={null} />
        </WikiReaderEnvContext>,
    );
}
/** A chip's markup without the ids each Popover instance mints for itself. */
const shapeOf = (el: Element) => el.outerHTML.replace(/\s(id|aria-controls|popovertarget)="[^"]*"/g, '');

describe('a withheld link is uniform and carries nothing', () => {
    it('two withheld links to different pages are the same node: the kind\'s words, no title, id or nid anywhere', async () => {
        const { container } = mountBody();
        await screen.findByText('Convoy SOP');
        const chips = [...container.querySelectorAll('[data-wiki-chip="withheld"]')];
        expect(chips).toHaveLength(2);
        expect(chips.map((c) => c.textContent)).toEqual(['Wiki page · not available to you', 'Wiki page · not available to you']);
        expect(shapeOf(chips[0])).toBe(shapeOf(chips[1]));
        for (const c of chips) {
            expect(c.hasAttribute('title')).toBe(false);
            expect(c.getAttribute('aria-label')).toBeNull();
        }
        const html = container.innerHTML;
        for (const nid of ['nidHiddenAAA', 'nidHiddenBBB', 'nidLive0001', 'nidRed00001', 'nidMember01', 'nidGoneOp01']) expect(html).not.toContain(nid);
    });

    it('another kind changes the word and nothing else', () => {
        const { container } = render(<><WikiLinkChip attrs={{ kind: 'operation', nid: 'nidX00000001' }} /><WikiLinkChip attrs={{ kind: 'page', nid: 'nidY00000001' }} /></>);
        const [op, pg] = [...container.querySelectorAll('[data-wiki-chip="withheld"]')];
        expect(op.textContent).toBe('Operation · not available to you');
        expect(shapeOf(op).replace('Operation', 'Wiki page')).toBe(shapeOf(pg));
    });

    it('a stray title or id on a node with no title and id together reads withheld, never the words it carried', () => {
        const { container } = render(<><WikiLinkChip attrs={{ kind: 'page', nid: 'nidZ00000001', title: 'Casualty handling (L3)' }} /><WikiLinkChip attrs={{ kind: 'member', id: '9' }} /></>);
        expect(container.textContent).toBe('Wiki page · not available to youMember · not available to you');
    });
});

describe('the explainer and its door', () => {
    it('a tap opens the explainer; Request clearance only for a member who may file it, and it files nothing itself', () => {
        const requestClearance = vi.fn();
        const { unmount } = render(<WikiReaderEnvContext value={{ requestClearance }}><WikiLinkChip attrs={{ kind: 'page', nid: 'nidA00000001' }} /></WikiReaderEnvContext>);
        fireEvent.click(screen.getByRole('button', { name: 'Wiki page · not available to you' }));
        const panel = screen.getByRole('dialog', { name: 'Wiki page · not available to you' });
        expect(within(panel).getByText("You don't have access to this record.")).toBeInTheDocument();
        fireEvent.click(within(panel).getByRole('button', { name: 'Request clearance' }));
        expect(requestClearance).toHaveBeenCalledTimes(1);
        unmount();

        render(<WikiLinkChip attrs={{ kind: 'page', nid: 'nidA00000001' }} />);
        fireEvent.click(screen.getByRole('button', { name: 'Wiki page · not available to you' }));
        const bare = screen.getByRole('dialog', { name: 'Wiki page · not available to you' });
        expect(within(bare).getByText("You don't have access to this record.")).toBeInTheDocument();
        expect(within(bare).queryByRole('button', { name: 'Request clearance' })).toBeNull();
    });
});

describe('the other shapes', () => {
    it('a live page in the accent opens in place; a person through MemberChip; removed in words; red dashed', async () => {
        const openPage = vi.fn();
        const { container } = mountBody({ openPage, pageHref: (id) => `/?view=wiki&page=${id}` });
        const live = await screen.findByRole('link', { name: 'Convoy SOP' });
        expect(live.className).toContain('text-accent');
        expect(live.getAttribute('href')).toBe(`/?view=wiki&page=${LIVE}`);
        fireEvent.click(live);
        expect(openPage).toHaveBeenCalledWith(LIVE);
        expect(container.querySelector('[data-wiki-chip="live"] [data-member-chip="15"]')).not.toBeNull();
        expect(container.querySelector('[data-wiki-chip="removed"]')?.textContent).toBe('Operation · removed');
        const red = container.querySelector('[data-wiki-chip="red"]') as HTMLElement;
        expect(red.tagName).toBe('SPAN');
        expect(red.textContent).toBe('Rescue loadout');
    });

    it('Write it on a red link only where the member may add pages, with the words filled', async () => {
        const writePage = vi.fn();
        mountBody({ writePage });
        fireEvent.click(await screen.findByRole('button', { name: 'Create page: Rescue loadout' }));
        expect(writePage).toHaveBeenCalledWith('Rescue loadout');
    });
});

describe('who is offered the door', () => {
    it('a member where People Ops is on; never a Client; nobody while People Ops is off', () => {
        const on = { hr: { enabled: true } };
        const off = { hr: { enabled: false } };
        expect(wikiClearanceDoorOpen(on, false)).toBe(true);
        expect(wikiClearanceDoorOpen(on, true)).toBe(false);
        expect(wikiClearanceDoorOpen(off, false)).toBe(false);
    });
});
