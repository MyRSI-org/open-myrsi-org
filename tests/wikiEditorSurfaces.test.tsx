import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor, within, cleanup } from '@testing-library/react';
import type { Editor } from '@tiptap/react';

// =============================================================================
// The one editor, for every host. Eight hosts mount the one WikiEditor (a writing toolbar on the operator's two alone, tests/wikiEditorToolbar.test.tsx): a Wiki page, the Wiki
// home's welcome, Government's constitution, a bill, a motion, the operator's news and roadmap, and MinimalRichEditor (the public page's blurb, Academy's lessons). Each still
// saves what was written, and each host's slash menu offers ONLY the inserts its save path's sanitiser profile keeps (editorProfileNodes reads lib/tiptapValidate.ts itself), so
// no menu offers a node its server strips: every insert any menu offers, run in a real editor, survives that profile's sanitiser with no node dropped.
// =============================================================================

const h = vi.hoisted(() => ({
    // The home read, whose welcome block carries the welcome words.
    home: null as unknown,
    rpc: vi.fn(async (..._a: unknown[]) => ({ id: 7 }) as unknown),
    portalRpc: vi.fn(async (..._a: unknown[]) => null as unknown),
    getWikiPage: vi.fn(async (..._a: unknown[]) => null as unknown),
    getWikiLinkTargets: vi.fn(async (..._a: unknown[]) => ({ wikiLinkTargets: {}, wikiLinkTargetsNarrow: [] }) as unknown),
}));
vi.mock('../services/apiService', () => ({
    default: {
        portalRpc: (...a: unknown[]) => h.portalRpc(...a),
        getWikiPage: (...a: unknown[]) => h.getWikiPage(...a),
        getWikiLinkTargets: (...a: unknown[]) => h.getWikiLinkTargets(...a),
        getWikiHome: async () => ({ wikiHome: h.home }),
        uploadMedia: vi.fn(),
        uploadOrgMedia: vi.fn(),
    },
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc, wikiPages: [], wikiPagesMeta: null, refreshWiki: async () => undefined }) }));
vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign((s?: string | null) => s ?? '', { date: (s: string) => s, prefs: {} });
    return { useFormatDate: () => fmt, useAuth: () => ({ currentUser: { id: 5 }, hasPermission: () => true }) };
});
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentPositions: [], refreshGovernment: async () => undefined }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: () => {}, confirm: async () => true }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ securityClearances: [], limitingMarkers: [] }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ default: ({ userId }: { userId: number }) => <span>member {userId}</span> }));
vi.mock('../components/views/government/legislation/useActsInForce', () => ({ ACTS_CUT_WORDS: 'cut', useActsInForce: () => ({ state: 'ok', rows: [], cut: false }) }));

import WikiEditor from '../components/views/wiki/WikiEditor';
import WikiPageContent from '../components/views/wiki/WikiPageContent';
import WikiHomePage from '../components/views/wiki/WikiHomePage';
import { WikiProvider } from '../contexts/WikiContext';
import ConstitutionTab from '../components/views/government/ConstitutionTab';
import BillEditor from '../components/views/government/legislation/BillEditor';
import MotionEditor from '../components/views/government/motions/MotionEditor';
import BlurbEditor from '../components/views/admin/publicPage/BlurbEditor';
import { SLASH_ITEMS, editorProfileNodes, slashItemsFor, type EditorProfile, type SlashKey } from '../components/views/wiki/editor/editorProfile';
import { sanitizeTiptapJson, tiptapProfileNodes } from '../lib/tiptapValidate';
import type { WikiPage } from '../types';
import { timeBudget } from './helpers/timeBudget';

// jsdom lays nothing out: ProseMirror's scroll-into-view asks for rects (a real browser has them).
for (const proto of [Element.prototype, Range.prototype] as Array<{ getClientRects?: unknown; getBoundingClientRect?: unknown }>) {
    if (typeof proto.getClientRects !== 'function') proto.getClientRects = () => [];
    if (typeof proto.getBoundingClientRect !== 'function') proto.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
}

type Doc = { type: string; attrs?: Record<string, unknown>; content?: Doc[]; text?: string };

const editorIn = (): Editor => {
    const el = document.querySelector('.ProseMirror') as (HTMLElement & { editor?: Editor }) | null;
    if (!el?.editor) throw new Error('no editor mounted');
    return el.editor;
};

/** Write words at the end of the body, as a person typing would (the host's onChange hears it). */
async function write(words: string) {
    await act(async () => { editorIn().chain().focus('end').insertContent(words).run(); });
}

/** Type `/` and read what the menu offers, then close it with Escape. */
async function slashOffers(): Promise<SlashKey[]> {
    lastToolbar = screen.queryByRole('toolbar', { name: 'Formatting' }) !== null;
    await write(' /');
    const list = await screen.findByRole('listbox', { name: 'Insert' });
    const keys = within(list).getAllByRole('option').map((o) => (o.getAttribute('data-slash') ?? '') as SlashKey);
    lastInDialog = !!list.closest('dialog');
    await act(async () => { fireEvent.keyDown(editorIn().view.dom, { key: 'Escape' }); });
    await waitFor(() => expect(screen.queryByRole('listbox', { name: 'Insert' })).toBeNull());
    return keys;
}
/** Whether the last menu read was drawn inside a modal (a dialog is the top layer: a menu outside it sits behind it). */
let lastInDialog = false;
/** Whether the host's editor had the writing toolbar when the last menu was read. */
let lastToolbar = false;

// What each profile's menu offers, written out (the filter undone would offer every insert everywhere).
const BASE: SlashKey[] = ['paragraph', 'heading1', 'heading2', 'heading3', 'bulletList', 'orderedList'];
const WIKI: SlashKey[] = [...BASE, 'blockquote', 'codeBlock', 'horizontalRule', 'table', 'imageAddress', 'youtube', 'iframe'];
const withUpload = (keys: SlashKey[]): SlashKey[] => {
    const at = keys.indexOf('imageAddress');
    return [...keys.slice(0, at + 1), 'imageUpload', ...keys.slice(at + 1)];
};
const CALLOUTS: SlashKey[] = ['calloutInfo', 'calloutSuccess', 'calloutWarning', 'calloutDanger'];
const ordered = (keys: SlashKey[]) => SLASH_ITEMS.map((i) => i.key).filter((k) => keys.includes(k));
const EXPECT = {
    wiki: ordered(WIKI),
    wikiUpload: ordered(withUpload(WIKI)),
    blog: ordered([...withUpload(WIKI), ...CALLOUTS]),
    minimal: ordered(['paragraph', 'heading2', 'heading3', 'bulletList', 'orderedList']),
    wikiPage: ordered([...withUpload(WIKI), ...CALLOUTS, 'taskList', 'details', 'linkTo']),
};

const PAGE_ID = '5a000000-0000-4000-8000-0000000000aa';
const TREE_ROW: WikiPage = { id: PAGE_ID, parentPageId: null, title: 'Doctrine', classificationLevel: 0, sortOrder: 0, limitingMarkers: [], updatedAt: '2026-10-01T00:00:00.000Z' };
const BODY = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Opening words.' }] }] };
const NEWS_ROW = {
    id: 'post-1', slug: 'first-post', title: 'First post', excerpt: 'An excerpt', body: BODY, hero_image_url: null, status: 'published',
    published_at: '2026-09-01T00:00:00.000Z', updated_at: '2026-09-02T00:00:00.000Z', category: 'release', featured: false,
};
const ROADMAP_ROW = { id: 'a', title: 'Being looked at', body: BODY, status: 'investigating', publish_status: 'draft', image_url: null, icon: 'fa-rocket', tag: null, points: [], display_order: 0 };

const sent = (calls: unknown[][], action: string): string => JSON.stringify(calls.filter(([a]) => a === action).map(([, p]) => p));

beforeEach(() => {
    h.rpc.mockClear();
    h.portalRpc.mockReset();
    h.portalRpc.mockImplementation(async (action: unknown) => {
        if (action === 'platform:news_get') return NEWS_ROW;
        if (action === 'platform:news_update') return NEWS_ROW;
        if (action === 'roadmap_list' || action === 'platform:roadmap_list') return [ROADMAP_ROW];
        return { success: true };
    });
    h.getWikiPage.mockImplementation(async () => ({ wikiPage: { ...TREE_ROW, content: BODY, lastEditorId: 15, createdAt: '2026-01-01T00:00:00Z' } }));
    window.localStorage.clear();
});

describe('editorProfileNodes is the server\'s own allowlist', () => {
    it('each profile names exactly the node types its sanitiser keeps', () => {
        for (const p of ['wiki', 'blog', 'minimal', 'wikiPage'] as EditorProfile[]) expect([...editorProfileNodes(p)].sort()).toEqual([...tiptapProfileNodes(p)].sort());
    });
    it('no profile is offered an insert making a node it does not keep', () => {
        const all = new Set(SLASH_ITEMS.flatMap((i) => i.makes));
        for (const p of ['wiki', 'blog', 'minimal', 'wikiPage'] as EditorProfile[]) {
            for (const item of slashItemsFor(p, { schemaNodes: all, headingLevels: [1, 2, 3], canUpload: true })) {
                for (const n of item.makes) expect(tiptapProfileNodes(p).has(n), `${p} offers ${item.key} making ${n}`).toBe(true);
            }
        }
    });
});

describe('the eight hosts mount the one editor, offer their profile\'s inserts, and save', () => {
    it('a Wiki page (wikiPage): the page\'s editor saves the words through onSave', async () => {
        const onSave = vi.fn(async () => ({ id: PAGE_ID, updatedAt: '2026-10-02T00:00:00.000Z' }));
        render(<WikiProvider><WikiPageContent page={TREE_ROW} allPages={[TREE_ROW]} canEdit canDelete={false} onSave={onSave} onDelete={vi.fn()} /></WikiProvider>);
        fireEvent.click(await screen.findByText('Edit'));
        await screen.findByText('Opening words.');
        expect(await slashOffers()).toEqual(EXPECT.wikiPage);
        expect(lastToolbar).toBe(false);
        await write(' Page words.');
        await act(async () => { fireEvent.click(screen.getByText('Save')); });
        expect(JSON.stringify(onSave.mock.calls[0])).toContain('Page words.');
    });

    it('a new Wiki page and the reader mount the same profile (no menus while reading)', async () => {
        const onSave = vi.fn();
        render(<WikiEditor profile="wikiPage" content={{}} editable onSave={onSave} />);
        expect(await slashOffers()).toEqual(ordered([...WIKI, ...CALLOUTS, 'taskList', 'details', 'linkTo']));
        expect(lastToolbar).toBe(false);
        cleanup();
        render(<WikiEditor profile="wikiPage" content={BODY} editable={false} />);
        await act(async () => { editorIn().chain().focus('end').insertContent(' /').run(); });
        expect(screen.queryByRole('listbox', { name: 'Insert' })).toBeNull();
        expect(screen.queryByText('Insert')).toBeNull();
    });

    it('the Wiki home\'s welcome (wiki): the editor open, write, Save', async () => {
        const onSaveConfig = vi.fn(async () => undefined);
        const ok = (data: unknown) => ({ state: 'ok', data });
        h.home = { startHere: ok(null), featured: ok([]), used: ok([]), needs: ok({ flagged: [], flaggedMore: false, wanted: [], wantedMore: false, unchecked: [], uncheckedMore: false }), writers: ok({ writers: [], more: false }), welcome: ok(BODY) };
        render(
            <WikiProvider>
                <WikiHomePage config={{}} visiblePages={[]} canEdit editing onEditing={vi.fn()} onOpenPage={vi.fn()} onOpenWanted={vi.fn()} onSaveConfig={onSaveConfig} />
            </WikiProvider>,
        );
        await waitFor(() => expect(editorIn()).toBeTruthy());
        expect(await slashOffers()).toEqual(EXPECT.wikiUpload);
        expect(lastToolbar).toBe(false);
        await write(' Welcome words.');
        await act(async () => { fireEvent.click(screen.getByText('Save')); });
        expect(JSON.stringify(onSaveConfig.mock.calls[0])).toContain('Welcome words.');
    });

    it('Government\'s constitution (wiki): its Save sends gov:update_constitution with the words', async () => {
        render(<ConstitutionTab governmentConfig={{ name: 'The Assembly', constitutionContent: BODY }} canAdmin editOpen />);
        expect(await slashOffers()).toEqual(EXPECT.wikiUpload);
        expect(lastToolbar).toBe(false);
        expect(lastInDialog).toBe(false);
        await write(' Article one.');
        await act(async () => { fireEvent.click(screen.getByText('Save')); });
        expect(sent(h.rpc.mock.calls, 'gov:update_constitution')).toContain('Article one.');
    });

    it('a bill (wiki): Save as draft sends the text it holds', async () => {
        render(<BillEditor offices={[]} onClose={vi.fn()} onSaved={vi.fn()} />);
        fireEvent.change(screen.getByRole('textbox', { name: /title/i }), { target: { value: 'The Fuel Act' } });
        expect(await slashOffers()).toEqual(EXPECT.wikiUpload);
        expect(lastToolbar).toBe(false);
        expect(lastInDialog).toBe(true);
        await write(' Section one.');
        await act(async () => { fireEvent.click(screen.getByTestId('bill-editor-save')); });
        expect(sent(h.rpc.mock.calls, 'gov:create_legislation')).toContain('Section one.');
    });

    it('a motion (wiki, no upload): Raise it sends the description it holds', async () => {
        render(<MotionEditor onClose={vi.fn()} onSaved={vi.fn()} />);
        fireEvent.change(screen.getAllByRole('textbox')[0], { target: { value: 'That the Assembly approves' } });
        expect(await slashOffers()).toEqual(EXPECT.wiki);
        expect(lastToolbar).toBe(false);
        expect(lastInDialog).toBe(true);
        await write('Because.');
        await act(async () => { fireEvent.click(screen.getByTestId('motion-editor-save')); });
        expect(sent(h.rpc.mock.calls, 'gov:create_motion')).toContain('Because.');
    });

    it('MinimalRichEditor (minimal: the blurb and lessons): its host hears every change', async () => {
        const onChange = vi.fn();
        render(<BlurbEditor value="" onChange={onChange} />);
        expect(await slashOffers()).toEqual(EXPECT.minimal);
        expect(lastToolbar).toBe(false);
        await write(' Blurb words.');
        expect(String(onChange.mock.calls.at(-1)?.[0])).toContain('Blurb words.');
        // The words' count and no reading time (a blurb is not read by the minute).
        expect(screen.getByTestId('wiki-editor-count').textContent).toMatch(/^\d+ words?$/);
    });
});

/** Every node type in a body, counted. */
function typeCounts(doc: Doc, out: Map<string, number> = new Map()): Map<string, number> {
    out.set(doc.type, (out.get(doc.type) ?? 0) + 1);
    for (const c of doc.content ?? []) typeCounts(c, out);
    return out;
}

describe('every insert a menu offers survives its host\'s server profile whole', () => {
    const ADDRESSES: Partial<Record<SlashKey, string>> = {
        imageAddress: 'https://cdn.example.org/a.png',
        youtube: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        iframe: 'https://player.vimeo.com/video/76979871',
    };
    const PAGES: WikiPage[] = [{ ...TREE_ROW, id: '5a000000-0000-4000-8000-0000000000bb', title: 'Rescue Wing' }];

    for (const profile of ['wiki', 'blog', 'minimal', 'wikiPage'] as EditorProfile[]) {
        it(`${profile}: each insert, made through the menu, keeps every node through sanitizeTiptapJson(…, '${profile}')`, async () => {
            render(<WikiEditor profile={profile} content={{}} editable headingLevels={profile === 'minimal' ? [2, 3] : [1, 2, 3]} linkPages={PAGES} />);
            const offered = (await slashOffers()).filter((k) => k !== 'imageUpload');
            expect(offered.length).toBeGreaterThan(4);
            for (const key of offered) {
                await act(async () => { editorIn().commands.clearContent(); });
                await write('/');
                const list = await screen.findByRole('listbox', { name: 'Insert' });
                await act(async () => { fireEvent.click(within(list).getByRole('option', { name: SLASH_ITEMS.find((i) => i.key === key)!.label })); });
                const address = ADDRESSES[key];
                if (address) {
                    fireEvent.change(await screen.findByRole('textbox', { name: /address/i }), { target: { value: address } });
                    await act(async () => { fireEvent.click(within(screen.getByRole('dialog', { name: /address/i })).getByRole('button', { name: 'Insert' })); });
                }
                if (key === 'linkTo') {
                    await screen.findByTestId('wiki-link-picker');
                    await act(async () => { fireEvent.keyDown(screen.getByRole('combobox', { name: 'Link to' }), { key: 'Enter' }); });
                }
                if (key === 'details' || key === 'taskList' || key.startsWith('callout') || key === 'blockquote') await write('Inside');
                const made = editorIn().getJSON() as Doc;
                const kept = sanitizeTiptapJson(made, profile) as Doc;
                const wanted = SLASH_ITEMS.find((i) => i.key === key)!.makes;
                for (const n of wanted) expect(typeCounts(made).get(n), `${key} made ${n}`).toBeGreaterThan(0);
                expect(Object.fromEntries(typeCounts(kept)), `${profile} ${key}`).toEqual(Object.fromEntries(typeCounts(made)));
            }
        }, timeBudget(30_000));
    }

    for (const [profile, bad, words] of [
        ['blog', 'http://cdn.example.org/a.png', 'Enter an https:// address of a .png, .jpg, .gif, .webp or .avif image.'],
        ['blog', 'https://cdn.example.org/a', 'Enter an https:// address of a .png, .jpg, .gif, .webp or .avif image.'],
        ['wiki', 'javascript:alert(1)', 'Enter an address starting https://'],
        // The prompt asks for https, so an http address is refused in its words, never inserted.
        ['wiki', 'http://cdn.example.org/a.png', 'Enter an address starting https://'],
    ] as Array<[EditorProfile, string, string]>) {
        it(`${profile}: the image prompt refuses ${bad}, an address the save would drop, in words, and inserts nothing`, async () => {
            render(<WikiEditor profile={profile} content={{}} editable />);
            await write('/');
            const list = await screen.findByRole('listbox', { name: 'Insert' });
            await act(async () => { fireEvent.click(within(list).getByRole('option', { name: SLASH_ITEMS.find((i) => i.key === 'imageAddress')!.label })); });
            fireEvent.change(await screen.findByRole('textbox', { name: /address/i }), { target: { value: bad } });
            const dialog = screen.getByRole('dialog', { name: /address/i });
            await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Insert' })); });
            expect(within(dialog).getByRole('alert').textContent).toBe(words);
            expect(typeCounts(editorIn().getJSON() as Doc).get('image')).toBeUndefined();
        });
    }

    it('the official task item and collapsible write only the attributes the page profile keeps (checked, open)', async () => {
        render(<WikiEditor profile="wikiPage" content={{}} editable />);
        await act(async () => { editorIn().chain().focus().toggleTaskList().insertContent('Step').run(); });
        await act(async () => { editorIn().chain().focus('end').insertContent({ type: 'paragraph' }).setDetails().run(); });
        const made = editorIn().getJSON() as Doc;
        const find = (d: Doc, t: string): Doc | undefined => (d.type === t ? d : (d.content ?? []).map((c) => find(c, t)).find(Boolean));
        expect(find(made, 'taskItem')?.attrs).toEqual({ checked: false });
        expect(find(made, 'details')?.attrs).toEqual({ open: false });
        const kept = sanitizeTiptapJson(made, 'wikiPage') as Doc;
        expect(find(kept, 'taskItem')?.attrs).toEqual({ checked: false });
        expect(find(kept, 'details')?.attrs).toEqual({ open: false });
    });
});
