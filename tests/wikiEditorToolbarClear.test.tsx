import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render } from '@testing-library/react';

// The menus over the words (the bubble at a selection, the table controls) turn below them rather than cover the writing
// toolbar; on every host with no toolbar they are placed exactly as before. jsdom lays nothing out, so what each menu is
// told is read from the menu itself.
const menus = vi.hoisted(() => new Map<string, { options: { flip: unknown } }>());
vi.mock('@tiptap/react/menus', () => ({
    BubbleMenu: (props: { pluginKey: string; options: { flip: unknown } }) => { menus.set(props.pluginKey, props); return null; },
}));
vi.mock('../services/apiService', () => ({ default: { getWikiLinkTargets: vi.fn(), uploadMedia: vi.fn(), uploadOrgMedia: vi.fn() } }));

import WikiEditor from '../components/views/wiki/WikiEditor';
import EditorToolbar from '../components/views/wiki/editor/EditorToolbar';

const KEYS = ['wikiFormat', 'wikiTableControls'];
beforeEach(() => menus.clear());

describe('the menus over the words', () => {
    it('keep clear of the toolbar wherever it stands', () => {
        const { getByRole } = render(<WikiEditor profile="blog" toolbar={EditorToolbar} content={{}} editable />);
        const box = getByRole('toolbar', { name: 'Writing tools' }).parentElement!;
        for (const foot of [340, 190]) {
            box.getBoundingClientRect = () => new DOMRect(0, foot - 76, 700, 76);
            for (const k of KEYS) expect((menus.get(k)!.options.flip as () => unknown)(), k).toEqual({ padding: { top: foot } });
        }
    });

    it('are placed as they were where there is no toolbar', () => {
        render(<WikiEditor profile="wiki" content={{}} editable />);
        for (const k of KEYS) expect(menus.get(k)!.options.flip, k).toBe(true);
    });
});
