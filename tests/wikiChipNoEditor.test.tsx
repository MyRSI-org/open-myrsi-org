import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

/**
 * The Wiki's plain link chip is drawn on Operations, an event, Me and a member's record (WikiText), so it must not bring the
 * Wiki editor's code (160 KB) with it. Here tiptap cannot be loaded at all: the chip and the text draw.
 */
const loads = vi.hoisted(() => ({ tiptap: 0 }));
vi.mock('@tiptap/react', () => { loads.tiptap += 1; throw new Error('the editor was loaded'); });

describe('the plain wiki chip', () => {
    it('draws with no editor code', async () => {
        const { WikiLinkChip } = await import('../components/views/wiki/reader/WikiLinkChip');
        render(<WikiLinkChip attrs={{ kind: 'page', nid: 'nidA00000001', id: '3f0a6c1e-9d2b-4a57-8e11-2f6d0c9b7a44', title: 'Medevac' }} />);
        expect(screen.getByText('Medevac')).toBeTruthy();
        expect(loads.tiptap).toBe(0);
    });

    it('nor does text with a wiki link in it', async () => {
        const { WikiText } = await import('../components/views/wiki/reader/WikiText');
        render(<p><WikiText text="Read it" segments={[{ text: 'Read ' }, { link: { kind: 'page', id: '3f0a6c1e-9d2b-4a57-8e11-2f6d0c9b7a44', nid: 'nidA00000001', title: 'Casualty handling' } } as never]} /></p>);
        expect(screen.getByText('Casualty handling')).toBeTruthy();
        expect(loads.tiptap).toBe(0);
    });

    it("the reader's node views do: they are where the editor's code is", async () => {
        await expect(import('../components/views/wiki/reader/wikiNodeViews')).rejects.toThrow();
        expect(loads.tiptap).toBeGreaterThan(0);
    });
});
