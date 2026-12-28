import React, { Profiler, memo } from 'react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor, within, cleanup } from '@testing-library/react';
import type { Editor } from '@tiptap/react';
import postcss from 'postcss';

// =============================================================================
// The writing toolbar (components/views/wiki/editor/EditorToolbar.tsx): every tool of the operator's news and roadmap
// bodies in one bar that stays in view, and on no other host of the one editor. Each tool writes only what the `blog`
// profile's save keeps, says its state, works from the keyboard and never takes the selection.
// =============================================================================

const h = vi.hoisted(() => ({ portalRpc: vi.fn(), uploadMedia: vi.fn() }));
vi.mock('../services/apiService', () => ({
    default: { portalRpc: (...a: unknown[]) => h.portalRpc(...a), getWikiLinkTargets: vi.fn(), uploadOrgMedia: (...a: unknown[]) => h.uploadMedia(...a) },
}));

import WikiEditor from '../components/views/wiki/WikiEditor';
import EditorToolbar, { type EditorToolbarProps } from '../components/views/wiki/editor/EditorToolbar';
import type { EditorProfile } from '../components/views/wiki/editor/editorProfile';
import { sanitizeTiptapJson } from '../lib/tiptapValidate';
import { timeBudget } from './helpers/timeBudget';

for (const proto of [Element.prototype, Range.prototype] as Array<{ getClientRects?: unknown; getBoundingClientRect?: unknown }>) {
    if (typeof proto.getClientRects !== 'function') proto.getClientRects = () => [];
    if (typeof proto.getBoundingClientRect !== 'function') proto.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
}

type Doc = { type: string; attrs?: Record<string, unknown>; marks?: Array<{ type: string; attrs?: Record<string, unknown> }>; content?: Doc[]; text?: string };
const p = (text: string): Doc => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const BODY = { type: 'doc', content: [p('Opening words.')] };
const NEWS_ROW = {
    id: 'post-1', slug: 'first-post', title: 'First post', excerpt: '', body: BODY, hero_image_url: null, status: 'published',
    published_at: '2026-09-01T00:00:00.000Z', updated_at: '2026-09-02T00:00:00.000Z', category: 'release', featured: false,
};
const ROADMAP_ROW = { id: 'a', title: 'Being looked at', body: BODY, status: 'investigating', publish_status: 'draft', image_url: null, icon: 'fa-rocket', tag: null, points: [], display_order: 0 };

const editorIn = (): Editor => {
    const el = document.querySelector('.ProseMirror') as (HTMLElement & { editor?: Editor }) | null;
    if (!el?.editor) throw new Error('no editor mounted');
    return el.editor;
};
const doc = () => editorIn().getJSON() as Doc;
const bar = () => screen.getByRole('toolbar', { name: 'Formatting' });
const tool = (name: string | RegExp) => within(bar()).getByRole('button', { name });
// A pointer's click counts 1, the keyboard's 0.
const press = async (name: string | RegExp) => { await act(async () => { fireEvent.mouseDown(tool(name)); fireEvent.click(tool(name), { detail: 1 }); }); };
const pressKey = async (name: string | RegExp) => { await act(async () => { tool(name).focus(); fireEvent.click(tool(name), { detail: 0 }); }); };
// The editor takes the focus a frame after it is asked to.
const frames = () => act(async () => { for (let i = 0; i < 3; i++) await new Promise((r) => { requestAnimationFrame(r); }); });
const select = async (from: number, to = from) => { await act(async () => { editorIn().chain().focus().setTextSelection({ from, to }).run(); }); };
const pressed = (name: string) => tool(name).getAttribute('aria-pressed');
const mount = (content: unknown = BODY) => render(<WikiEditor profile="blog" toolbar={EditorToolbar} content={content} editable />);
const find = (d: Doc, t: string): Doc | undefined => (d.type === t ? d : (d.content ?? []).map((c) => find(c, t)).find(Boolean));

const NAMES = [
    'Undo', 'Redo', 'Text style: Text', 'Bold', 'Italic', 'Underline', 'Strikethrough', 'Inline code', 'Link', 'Align left', 'Align centre', 'Align right',
    'Bulleted list', 'Numbered list', 'Quote', 'Code block', 'Divider', 'Image from a web address', 'Upload an image', 'Table', 'YouTube video', 'Embed',
    'Callout', 'Success callout', 'Warning callout', 'Danger callout',
];

beforeEach(() => {
    h.portalRpc.mockReset();
    h.portalRpc.mockImplementation(async (action: unknown) => (/news_get/.test(String(action)) ? NEWS_ROW : /roadmap_list/.test(String(action)) ? [ROADMAP_ROW] : { success: true }));
    h.uploadMedia.mockReset();
    window.localStorage.clear();
});

describe('where it is drawn', () => {

    it('every other profile draws as it did, handed the toolbar or not', () => {
        for (const profile of ['wiki', 'minimal', 'lesson', 'wikiPage'] as EditorProfile[]) {
            render(<WikiEditor profile={profile} toolbar={EditorToolbar} content={BODY} editable />);
            expect(screen.queryByRole('toolbar', { name: 'Formatting' }), profile).toBeNull();
            expect(document.querySelector('.wk-editor-frame')!.className).toBe('wk-editor-frame relative rounded-lg border border-accent-line bg-well/60');
            expect(document.querySelector('.wk-editor-frame')!.previousElementSibling, profile).toBeNull();
            expect(screen.getByRole('button', { name: 'Undo' }).className).toBe('wk-foot-btn');
            expect(screen.getByRole('button', { name: 'Redo' }).className).toBe('wk-foot-btn');
            cleanup();
        }
    });

    it('a body that is only read has none', () => {
        render(<WikiEditor profile="blog" toolbar={EditorToolbar} content={BODY} editable={false} />);
        expect(screen.queryByRole('toolbar')).toBeNull();
    });

    it('it sticks under the page\'s own sticky bar, and the page\'s scrolling clears both until it goes', () => {
        const page = document.createElement('header');
        page.setAttribute('data-page-bar', '');
        page.style.cssText = 'position: sticky; top: 52px';
        page.getBoundingClientRect = () => new DOMRect(0, 52, 800, 61.5);
        document.body.append(page);
        const { unmount } = mount();
        expect(bar().parentElement!.className).toContain('sticky');
        expect(bar().parentElement!.style.top).toBe('113.5px');
        expect(document.documentElement.style.scrollPaddingTop).toBe('121.5px');
        unmount();
        expect(document.documentElement.style.scrollPaddingTop).toBe('');
        page.remove();
    });
});

// the operator's colours are on its own root, not on the body as an org's are: a menu outside it has no ground.
describe('where its menus are drawn', () => {
    it('opens them inside the surface root the editor sits in', async () => {
        render(<div data-surface="operator" data-testid="root"><WikiEditor profile="blog" toolbar={EditorToolbar} content={BODY} editable /></div>);
        await press('YouTube video');
        expect(within(screen.getByTestId('root')).getByRole('dialog', { name: /YouTube/ })).toBeInTheDocument();
    });
});

describe('each tool writes what the save keeps', () => {
    const kept = () => sanitizeTiptapJson(doc(), 'blog') as Doc;

    it('the five marks, each on and off again, pressed while on', async () => {
        mount();
        for (const [name, mark] of [['Bold', 'bold'], ['Italic', 'italic'], ['Underline', 'underline'], ['Strikethrough', 'strike'], ['Inline code', 'code']]) {
            await select(1, 8);
            expect(pressed(name)).toBe('false');
            await press(name);
            expect(pressed(name)).toBe('true');
            expect(find(kept(), 'text')!.marks).toEqual([{ type: mark }]);
            // The selection is as it was.
            expect([editorIn().state.selection.from, editorIn().state.selection.to]).toEqual([1, 8]);
            await press(name);
            expect(find(kept(), 'text')!.marks).toBeUndefined();
        }
    });

    it('the style menu names the caret\'s style and changes it', async () => {
        mount();
        await select(3);
        for (const [item, level] of [['Heading 1', 1], ['Heading 2', 2], ['Heading 3', 3]] as const) {
            await press(/^Text style/);
            const menu = screen.getByRole('menu', { name: 'Text style' });
            expect(within(menu).getAllByRole('menuitemradio').map((m) => m.textContent)).toEqual(['Text', 'Heading 1', 'Heading 2', 'Heading 3']);
            await act(async () => { fireEvent.click(within(menu).getByRole('menuitemradio', { name: item })); });
            expect(kept().content![0].attrs?.level).toBe(level);
            expect(tool(`Text style: ${item}`)).toBeTruthy();
        }
        await press(/^Text style/);
        expect(screen.getByRole('menuitemradio', { name: 'Heading 3' }).getAttribute('aria-checked')).toBe('true');
        await act(async () => { fireEvent.click(screen.getByRole('menuitemradio', { name: 'Text' })); });
        expect(kept().content![0].type).toBe('paragraph');
    });

    it('alignment: words with none sit left, and Left takes a stored one off', async () => {
        mount();
        await select(3);
        expect([pressed('Align left'), pressed('Align centre'), pressed('Align right')]).toEqual(['true', 'false', 'false']);
        await press('Align centre');
        expect(kept().content![0].attrs).toEqual({ textAlign: 'center' });
        expect([pressed('Align left'), pressed('Align centre'), pressed('Align right')]).toEqual(['false', 'true', 'false']);
        await press('Align right');
        expect(kept().content![0].attrs).toEqual({ textAlign: 'right' });
        await press('Align left');
        expect(doc().content![0].attrs?.textAlign ?? null).toBeNull();
        expect(pressed('Align left')).toBe('true');
    });

    it('lists, quote, code block, divider and table', async () => {
        for (const [name, node, toggles] of [
            ['Bulleted list', 'bulletList', true], ['Numbered list', 'orderedList', true], ['Quote', 'blockquote', true], ['Code block', 'codeBlock', true],
            ['Divider', 'horizontalRule', false], ['Table', 'table', false],
        ] as const) {
            mount();
            await select(3);
            await press(name);
            expect(find(kept(), node), name).toBeTruthy();
            expect(pressed(name), name).toBe(toggles ? 'true' : null);
            cleanup();
        }
    });

    it('the callouts: one puts the words in, another changes its kind, the same takes it away', async () => {
        mount();
        await select(3);
        for (const [name, variant] of [['Callout', 'info'], ['Success callout', 'success'], ['Warning callout', 'warning'], ['Danger callout', 'danger']]) {
            await press(name);
            expect(kept().content![0].attrs).toEqual({ variant });
            // Never one inside the other.
            expect(kept().content![0].content![0].type).toBe('paragraph');
            expect(NAMES.filter((n) => /callout/i.test(n) && pressed(n) === 'true')).toEqual([name]);
        }
        await press('Danger callout');
        expect(kept().content![0].type).toBe('paragraph');
    });

    it('an image, a video and an embed ask for their address in the editor\'s own prompt', async () => {
        for (const [name, node, address] of [
            ['Image from a web address', 'image', 'https://cdn.example.org/a.png'],
            ['YouTube video', 'youtube', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'],
            ['Embed', 'iframe', 'https://player.vimeo.com/video/76979871'],
        ]) {
            mount();
            await press(name);
            const ask = screen.getByRole('dialog', { name: /address/i });
            fireEvent.change(within(ask).getByRole('textbox'), { target: { value: address } });
            await act(async () => { fireEvent.click(within(ask).getByRole('button', { name: 'Insert' })); });
            expect(find(kept(), node), name).toBeTruthy();
            cleanup();
        }
    }, timeBudget(15_000));

    it('the prompt opens beside the tool that asked, not at a caret that may be scrolled away', async () => {
        mount();
        tool('Embed').getBoundingClientRect = () => new DOMRect(100, 200, 32, 32);
        await press('Embed');
        expect(screen.getByRole('dialog', { name: 'Embed address' }).style).toMatchObject({ top: '238px', left: '100px' });
    });

    it('another address tool pressed while a prompt is open swaps it: a new field, holding the focus, never the words', async () => {
        mount();
        await press('Image from a web address');
        await frames();
        const focus = vi.spyOn(editorIn().view, 'focus');
        for (const [name, label] of [['YouTube video', 'YouTube address'], ['Embed', 'Embed address'], ['Link', 'Link address']]) {
            fireEvent.change(document.activeElement!, { target: { value: 'half an addr' } });
            // A finger's press and click land in one frame.
            await act(async () => { fireEvent.mouseDown(tool(name)); });
            await act(async () => { fireEvent.click(tool(name), { detail: 1 }); });
            await frames();
            const field = within(screen.getByRole('dialog', { name: label })).getByRole('textbox') as HTMLInputElement;
            expect(document.activeElement, name).toBe(field);
            expect(field.value, name).toBe('');
        }
        expect(focus).not.toHaveBeenCalled();
        // Any other tool closes it and gives the focus back to the words.
        await press('Bold');
        await frames();
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(focus).toHaveBeenCalled();
    });

    describe('the web link at a selection', () => {
        const code = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'npm run', marks: [{ type: 'code' }] }] }] };
        const ask = async (address: string) => {
            await select(1, 6);
            fireEvent.click(await screen.findByRole('button', { name: 'Web link' }, { timeout: timeBudget(2_000) }));
            fireEvent.change(screen.getByRole('textbox', { name: 'Web address' }), { target: { value: address } });
            await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Apply' })); });
        };
        it('refuses under the toolbar what the toolbar\'s Link refuses, in words shown', async () => {
            for (const [content, address, words] of [
                [BODY, 'https://', 'Enter an address starting https://'],
                [code, 'https://example.org/a', "Links can't be added to code or images."],
            ] as const) {
                mount(content);
                const before = JSON.stringify(doc());
                await ask(address);
                expect(screen.getByRole('alert').textContent).toBe(words);
                expect(screen.getByRole('alert').className).not.toContain('sr-only');
                expect(JSON.stringify(doc())).toBe(before);
                cleanup();
            }
        });
        it('is as it was on every other host', async () => {
            render(<WikiEditor profile="wikiPage" content={BODY} editable />);
            await ask('ftp://example.org/a');
            expect(screen.getByRole('alert').className).toBe('sr-only');
            fireEvent.change(screen.getByRole('textbox', { name: 'Web address' }), { target: { value: 'https://a b' } });
            await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Apply' })); });
            expect(screen.queryByRole('textbox', { name: 'Web address' })).toBeNull();
            expect(find(doc(), 'text')!.marks).toMatchObject([{ type: 'link', attrs: { href: 'https://a b' } }]);
        });
    });

    it('Upload an image opens the file picker the slash menu opens', async () => {
        h.uploadMedia.mockResolvedValue({ url: 'https://cdn.example.org/up.png' });
        render(<WikiEditor profile="blog" toolbar={EditorToolbar} content={BODY} editable uploadFeature="wiki" />);
        const input = screen.getByTestId('wiki-editor-upload');
        const click = vi.spyOn(input, 'click').mockImplementation(() => {});
        await press('Upload an image');
        expect(click).toHaveBeenCalledTimes(1);
        fireEvent.change(input, { target: { files: [new File(['x'], 'up.png', { type: 'image/png' })] } });
        await waitFor(() => expect(find(kept(), 'image')?.attrs?.src).toBe('https://cdn.example.org/up.png'));
        expect(h.uploadMedia.mock.calls[0][1]).toBe('wiki');
    });

    describe('a link', () => {
        const ask = () => screen.getByRole('dialog', { name: 'Link address' });
        const answer = async (v: string) => {
            fireEvent.change(within(ask()).getByRole('textbox'), { target: { value: v } });
            await act(async () => { fireEvent.click(within(ask()).getByRole('button', { name: 'Apply' })); });
        };
        it('goes on the selected words, opens with its own address and comes off', async () => {
            mount();
            await select(1, 8);
            await press('Link');
            expect(within(ask()).queryByRole('button', { name: 'Remove link' })).toBeNull();
            await answer('https://example.org/a');
            expect(find(kept(), 'text')).toMatchObject({ text: 'Opening', marks: [{ type: 'link', attrs: { href: 'https://example.org/a' } }] });
            await select(3);
            expect(pressed('Link')).toBe('true');
            await press('Link');
            expect((within(ask()).getByRole('textbox') as HTMLInputElement).value).toBe('https://example.org/a');
            await act(async () => { fireEvent.click(within(ask()).getByRole('button', { name: 'Remove link' })); });
            expect(find(kept(), 'text')!.marks).toBeUndefined();
        });
        it('with nothing selected the address goes in as the words, and the next words are plain', async () => {
            mount({ type: 'doc', content: [{ type: 'paragraph' }] });
            await press('Link');
            await answer('https://example.org/a');
            await act(async () => { editorIn().view.dispatch(editorIn().state.tr.insertText(' and on')); });
            expect(kept().content![0].content).toMatchObject([{ text: 'https://example.org/a', marks: [{ type: 'link' }] }, { text: ' and on' }]);
            expect(kept().content![0].content![1].marks).toBeUndefined();
        });
        const refusesHere = async (address: string, words: string) => {
            const before = JSON.stringify(doc());
            await press('Link');
            await answer(address);
            expect(within(ask()).getByRole('alert').textContent, address).toBe(words);
            expect(JSON.stringify(doc()), address).toBe(before);
            cleanup();
        };
        it('an address the save would drop is refused in words and changes nothing', async () => {
            for (const range of [[1, 8], [3, 3]]) for (const address of ['ftp://example.org/a', 'https://', 'https://a b', 'http:// foo', 'mailto:']) {
                mount();
                await select(range[0], range[1]);
                await refusesHere(address, 'Enter an address starting https://');
            }
        });
        it('a host with a space is refused where the browser reads it as %20', async () => {
            // Chrome's parser: it writes the space as %20 where the save's refuses it.
            const Real = URL;
            vi.stubGlobal('URL', class { constructor(v: string) { return new Proxy(new Real(v.replace(/ /g, '')), { get: (u, k) => (k === 'hostname' ? 'a%20b' : Reflect.get(u, k, u)) }) as never; } });
            try {
                mount();
                await select(1, 8);
                await refusesHere('https://a b', 'Enter an address starting https://');
            } finally { vi.unstubAllGlobals(); }
        });
        const NOT_HERE = "Links can't be added to code or images.";
        const code: Doc = { type: 'paragraph', content: [{ type: 'text', text: 'npm run', marks: [{ type: 'code' }] }, { type: 'text', text: ' it' }] };
        it('where no link can go it says so and changes nothing: inline code, a code block, an image', async () => {
            for (const [content, at] of [
                [[code], [2, 5]],
                [[code], [4, 4]],
                [[{ type: 'codeBlock', content: [{ type: 'text', text: 'npm run' }] }], [2, 5]],
                [[{ type: 'codeBlock', content: [{ type: 'text', text: 'npm run' }] }], [3, 3]],
            ] as Array<[Doc[], [number, number]]>) {
                mount({ type: 'doc', content });
                await select(...at);
                await refusesHere('https://example.org/a', NOT_HERE);
            }
            mount({ type: 'doc', content: [{ type: 'image', attrs: { src: 'https://cdn.example.org/a.png' } }, p('Words')] });
            await act(async () => { editorIn().commands.setNodeSelection(0); });
            await refusesHere('https://example.org/a', NOT_HERE);
        });
        it('words beside inline code are linked, and at its end the address goes in after it', async () => {
            mount({ type: 'doc', content: [code] });
            await select(5, 11);
            await press('Link');
            await answer('https://example.org/a');
            expect(kept().content![0].content!.at(-1)).toMatchObject({ text: ' it', marks: [{ type: 'link' }] });
            cleanup();
            mount({ type: 'doc', content: [{ ...code, content: code.content!.slice(0, 1) }] });
            await select(8);
            await press('Link');
            await answer('https://example.org/a');
            expect(kept().content![0].content).toMatchObject([{ text: 'npm run', marks: [{ type: 'code' }] }, { text: 'https://example.org/a', marks: [{ type: 'link' }] }]);
        });
    });
});

describe('how it is worked', () => {
    it('Undo and Redo dim when there is nothing to undo, and do nothing then', async () => {
        mount({});
        expect([tool('Undo'), tool('Redo')].map((b) => b.getAttribute('aria-disabled'))).toEqual(['true', 'true']);
        await act(async () => { editorIn().commands.insertContent('Words'); });
        expect(tool('Undo').getAttribute('aria-disabled')).toBeNull();
        await press('Undo');
        expect(editorIn().getText()).toBe('');
        expect(tool('Undo').getAttribute('aria-disabled')).toBe('true');
        const acts = vi.spyOn(editorIn(), 'chain');
        await press('Undo');
        expect(acts).not.toHaveBeenCalled();
        acts.mockRestore();
        await press('Redo');
        expect(editorIn().getText()).toBe('Words');
        // No other tool is ever dimmed.
        expect(within(bar()).getAllByRole('button').filter((b) => b.hasAttribute('disabled') || b.getAttribute('aria-disabled') === 'true').map((b) => b.getAttribute('aria-label'))).toEqual(['Redo']);
    });

    it('one tab stop: the arrows go round, Home and End jump, and the stop stays where it was left', () => {
        mount();
        const all = within(bar()).getAllByRole('button');
        const stops = () => all.filter((b) => b.tabIndex === 0);
        const key = (k: string) => fireEvent.keyDown(document.activeElement!, { key: k });
        expect(stops()).toEqual([all[0]]);
        act(() => all[0].focus());
        for (let i = 1; i < all.length; i++) { key('ArrowRight'); expect(document.activeElement).toBe(all[i]); }
        key('ArrowRight');
        expect(document.activeElement).toBe(all[0]);
        key('ArrowLeft');
        expect(document.activeElement).toBe(all.at(-1));
        key('Home');
        expect(document.activeElement).toBe(all[0]);
        key('End');
        expect(document.activeElement).toBe(all.at(-1));
        expect(stops()).toEqual([all.at(-1)]);
    });

    it('a press on any tool keeps the focus and the selection where they are', () => {
        mount();
        // fireEvent answers false when the press was stopped from moving focus.
        for (const b of within(bar()).getAllByRole('button')) expect(fireEvent.mouseDown(b), b.getAttribute('aria-label')!).toBe(false);
    });

    it('a tool pressed from the keyboard keeps the focus, so the next Enter is its own', async () => {
        mount();
        await select(1, 8);
        await frames();
        const focus = vi.spyOn(editorIn().view, 'focus');
        const held = async (name: string | RegExp) => { await frames(); expect(document.activeElement, String(name)).toBe(tool(name)); expect(focus, String(name)).not.toHaveBeenCalled(); };
        await pressKey('Bold');
        expect(pressed('Bold')).toBe('true');
        await held('Bold');
        await pressKey('Bold');
        expect(pressed('Bold')).toBe('false');
        await pressKey('Undo');
        expect(pressed('Bold')).toBe('true');
        await pressKey('Undo');
        expect(pressed('Bold')).toBe('false');
        await held('Undo');
        for (const name of ['Align centre', 'Bulleted list', 'Callout', 'Danger callout', 'Divider']) { await pressKey(name); await held(name); }
        await pressKey(/^Text style/);
        await act(async () => { fireEvent.click(screen.getByRole('menuitemradio', { name: 'Heading 2' }), { detail: 0 }); });
        await held(/^Text style/);
        // A pointer's press still goes back to the words.
        await press('Italic');
        await frames();
        expect(focus).toHaveBeenCalled();
    });

    it('a held Enter is one press, but for Undo and Redo', () => {
        mount();
        // fireEvent answers false when the key was stopped from pressing again.
        for (const b of within(bar()).getAllByRole('button')) {
            const again = ['Undo', 'Redo'].includes(b.getAttribute('aria-label')!);
            expect(fireEvent.keyDown(b, { key: 'Enter' }), b.getAttribute('aria-label')!).toBe(true);
            expect(fireEvent.keyDown(b, { key: 'Enter', repeat: true }), b.getAttribute('aria-label')!).toBe(again);
        }
        act(() => { fireEvent.click(tool('Embed'), { detail: 0 }); });
        expect(fireEvent.keyDown(screen.getByRole('textbox', { name: 'EMBED ADDRESS' }), { key: 'Enter', repeat: true })).toBe(false);
    });

    it('a keystroke that changes nothing it shows draws nothing again', async () => {
        let drawn = 0;
        // The bar is memoed, and so is the count, so a prop that moves on each keystroke is counted too.
        expect((EditorToolbar as unknown as { $$typeof: symbol }).$$typeof).toBe(Symbol.for('react.memo'));
        const Counted = memo((props: EditorToolbarProps) => <Profiler id="bar" onRender={() => { drawn += 1; }}><EditorToolbar {...props} /></Profiler>);
        const Host = () => {
            const [body, setBody] = React.useState<unknown>(BODY);
            return <WikiEditor profile="blog" toolbar={Counted} content={body} editable onChange={setBody} />;
        };
        render(<Host />);
        await select(8);
        await act(async () => { editorIn().commands.insertContent('a'); });
        const before = drawn;
        for (const c of 'word after word') await act(async () => { editorIn().view.dispatch(editorIn().state.tr.insertText(c)); });
        expect(editorIn().getText()).toContain('word after word');
        expect(drawn).toBe(before);
        await press('Bold');
        expect(drawn).toBeGreaterThan(before);
    });

    it('a post\'s editor fills its column and its words keep the reading width, by padding, so a press beside them still lands', () => {
        const css = postcss.parse(readFileSync(path.resolve(import.meta.dirname, '../styles/wiki.css'), 'utf8'));
        const held: Record<string, string> = {};
        css.walkRules((r) => { if (r.selector.includes("[data-profile='blog'] > .wk-editor-frame[data-editable] .wiki-editor-content")) r.walkDecls((d) => { held[d.prop] = d.value; }); });
        expect(held).toEqual({ 'padding-right': 'max(1.75rem, calc(100% - 820px - 1.75rem))' });
    });

    it('on a phone it is one line that scrolls sideways, and a finger gets 44px', () => {
        const css = postcss.parse(readFileSync(path.resolve(import.meta.dirname, '../styles/wiki.css'), 'utf8'));
        const held = (media: RegExp, selector: string) => {
            const out: Record<string, string> = {};
            css.walkAtRules('media', (a) => { if (media.test(a.params)) a.walkRules((r) => { if (r.selector === selector) r.walkDecls((d) => { out[d.prop] = d.value; }); }); });
            return out;
        };
        const phone = /^\(max-width: 767px\)/;
        // Held sideways too: wider than a phone's column, and short.
        const oneLine: string[] = [];
        css.walkAtRules('media', (a) => { a.walkDecls('overflow-x', () => { if (a.toString().includes('.wk-bar ')) oneLine.push(a.params); }); });
        expect(oneLine.map((q) => q.split(/,\s*/))).toEqual([['(max-width: 767px)', '(pointer: coarse) and (min-width: 1024px)', '(pointer: coarse) and (max-height: 500px)']]);
        expect(held(phone, '.wk-bar')).toMatchObject({ 'flex-wrap': 'nowrap', 'flex-direction': 'row', 'overflow-x': 'auto' });
        expect(held(phone, '.wk-bar-row')).toMatchObject({ 'flex-wrap': 'nowrap' });
        expect(held(/^\(pointer: coarse\), \(max-width: 767px\)$/, '.wk-tool')).toMatchObject({ width: '44px', height: '44px' });
    });
});
