import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';

// =============================================================================
// The conversion offer. Web links in the words that point at one of this app's records (`parseAddress` on a same-origin
// address) are OFFERED as link nodes: "3 links here point at records. Convert them?". Never automatic: until the writer taps
// Convert, the save sends the web links exactly as they were. Another site's address, an address naming no record and a kind
// a link node cannot hold are never offered.
// =============================================================================

vi.mock('../services/apiService', () => ({ default: { getWikiDrafts: vi.fn(async () => ({ wikiDrafts: { drafts: [], draft: null } })), uploadOrgMedia: vi.fn(), uploadMedia: vi.fn() } }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ securityClearances: [], limitingMarkers: [] }) }));
vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign((s: string) => s, { date: (s: string) => s });
    return {
        useFormatDate: () => fmt,
        useAuth: () => ({ currentUser: { clearanceLevel: { level: 1 }, limitingMarkers: [] } }),
    };
});

import { urlConversions, convertUrlLinks, conversionWords } from '../components/views/wiki/editor/wikiAuthoringModel';
import WikiPageEditor from '../components/views/wiki/WikiPageEditor';
import type { WikiPage, WikiPageDetail } from '../types';

const ORIGIN = window.location.origin;
const OP = '0b000000-0000-4000-8000-000000000001';
const PAGE_TARGET = '5a000000-0000-4000-8000-0000000000cc';
const link = (text: string, href: string, marks: Array<Record<string, unknown>> = []) => ({ type: 'text', text, marks: [...marks, { type: 'link', attrs: { href } }] });
const DOC = {
    type: 'doc',
    content: [
        { type: 'paragraph', content: [
            { type: 'text', text: 'Raise ' },
            link('the rescue op', `${ORIGIN}/?view=operation-detail&operation=${OP}`),
            { type: 'text', text: ', read ' },
            link('the ', `/?view=wiki&page=${PAGE_TARGET}`),
            link('standing orders', `/?view=wiki&page=${PAGE_TARGET}`, [{ type: 'bold' }]),
            { type: 'text', text: ' and ask ' },
            link('the unit', `/?view=unit-detail&unit=42`),
        ] },
        { type: 'paragraph', content: [
            link('elsewhere', 'https://example.com/?view=wiki&page=5a000000-0000-4000-8000-0000000000dd'),
            { type: 'text', text: ' ' },
            link('the board', `${ORIGIN}/?view=dashboard`),
        ] },
    ],
};

describe('what is offered', () => {
    it('finds this app\'s record links, one per run of words, and nothing else', () => {
        expect(urlConversions(DOC, ORIGIN)).toEqual([
            { kind: 'operation', id: OP, words: 'the rescue op' },
            { kind: 'page', id: PAGE_TARGET, words: 'the standing orders' },
            { kind: 'unit', id: '42', words: 'the unit' },
        ]);
        expect(conversionWords(3)).toBe('3 links here point at records. Convert them?');
        expect(conversionWords(1)).toBe('1 link here points at a record. Convert it?');
    });

    it('a conversion makes each one a link node with its words, and leaves the rest as they were', () => {
        const out = convertUrlLinks(DOC, ORIGIN) as typeof DOC;
        const first = out.content[0].content as Array<Record<string, unknown>>;
        expect(first.filter((n) => n.type === 'wikilink').map((n) => n.attrs)).toEqual([
            { kind: 'operation', id: OP, label: 'the rescue op', title: 'the rescue op' },
            { kind: 'page', id: PAGE_TARGET, label: 'the standing orders', title: 'the standing orders' },
            { kind: 'unit', id: '42', label: 'the unit', title: 'the unit' },
        ]);
        // No nid: the server gives one, and checks the target as it checks a picked one.
        expect(JSON.stringify(first)).not.toContain('"nid"');
        expect(out.content[1]).toEqual(DOC.content[1]);
    });
});

describe('in the page editor: offered, never automatic', () => {
    const PAGE: WikiPage = { id: '5a000000-0000-4000-8000-0000000000aa', parentPageId: null, title: 'Rescue SOP', classificationLevel: 0, sortOrder: 0, limitingMarkers: [], updatedAt: '2026-10-01T00:00:00.000Z' };
    const OPENED = { ...PAGE, content: DOC, createdAt: '2026-01-01T00:00:00Z' } as unknown as WikiPageDetail;
    const sentLinks = (data: Record<string, unknown>) => JSON.stringify(data.content);

    it('the offer counts the links; a save without Convert sends the web links unchanged', async () => {
        const onSave = vi.fn(async () => ({ id: PAGE.id, updatedAt: '2026-10-02T00:00:00.000Z' }));
        render(<WikiPageEditor page={PAGE} opened={OPENED} allPages={[]} onSave={onSave} onSaved={vi.fn()} onCancel={vi.fn()} />);
        expect(await screen.findByText('3 links here point at records. Convert them?')).toBeInTheDocument();
        await act(async () => { fireEvent.click(screen.getByText('Save')); });
        const data = (onSave.mock.calls[0] as unknown as [string, Record<string, unknown>])[1];
        expect(sentLinks(data)).not.toContain('wikilink');
        expect(sentLinks(data)).toContain(`operation=${OP}`);
    });

    it('Convert makes them link nodes, and the offer goes', async () => {
        const onSave = vi.fn(async () => ({ id: PAGE.id, updatedAt: '2026-10-02T00:00:00.000Z' }));
        render(<WikiPageEditor page={PAGE} opened={OPENED} allPages={[]} onSave={onSave} onSaved={vi.fn()} onCancel={vi.fn()} />);
        await act(async () => { fireEvent.click(await screen.findByText('Convert')); });
        expect(screen.queryByText(/point at records/)).toBeNull();
        await act(async () => { fireEvent.click(screen.getByText('Save')); });
        const data = (onSave.mock.calls[0] as unknown as [string, Record<string, unknown>])[1];
        expect(sentLinks(data).match(/"type":"wikilink"/g)).toHaveLength(3);
        expect(sentLinks(data)).toContain('example.com');
    });

    it('Not now keeps the web links and puts the offer away', async () => {
        render(<WikiPageEditor page={PAGE} opened={OPENED} allPages={[]} onSave={vi.fn()} onSaved={vi.fn()} onCancel={vi.fn()} />);
        fireEvent.click(await screen.findByText('Not now'));
        expect(screen.queryByText(/point at records/)).toBeNull();
    });
});
