import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

// =============================================================================
// Admin Console › Branding › Clients (was Legal), its Terms of Service, a console page of its own.
//   - its own page: the page chrome and its line on the console's explainer row, never a legacy body;
//   - the Branding save row: what is unsaved, Discard, Publish terms (disabled with nothing to send);
//   - Publish sends the terms alone (the server merges them into the blob: a stale tab never carries an old name or logo);
//   - a refusal is said in the server's words above the row and the draft stays;
//   - the template replaces the draft only after its confirm, and sends nothing;
//   - the draft waits across a tab switch with the tab's Unsaved mark, and a publish clears it;
//   - the editor puts a value from outside in without counting it as an edit (tiptap's form of the same HTML).
// =============================================================================

// tiptap scrolls the selection into view after an edit; jsdom has no layout, so give the editor empty rects (as tiptapDrawn does).
for (const proto of [Element.prototype, Range.prototype] as Array<{ getClientRects?: unknown; getBoundingClientRect?: unknown }>) {
    if (typeof proto.getClientRects !== 'function') proto.getClientRects = () => [];
    if (typeof proto.getBoundingClientRect !== 'function') proto.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
}

const SERVER = {
    name: 'Jim’s Rescue',
    iconUrl: 'https://cdn.example.com/logo.png',
    bootSoundUrl: 'https://cdn.example.com/boot.mp3',
    termsOfService: '<p>Saved terms.</p>',
};

const h = vi.hoisted(() => ({
    branding: {} as Record<string, unknown>,
    update: vi.fn(),
    confirm: vi.fn(),
}));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({ brandingConfig: h.branding, updateBrandingConfig: h.update, heroCardConfig: {}, publicPageConfig: {}, themeConfig: { enabled: false }, openGraphConfig: {}, updateHeroCardConfig: vi.fn() }),
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: { id: 7, name: 'Jim Halloran', timezone: 'UTC' }, hasPermission: () => true }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: h.confirm, addToast: vi.fn() }) }));
vi.mock('../components/views/admin/console/shell/ConsolePage', () => ({
    default: ({ chrome, explainer, children }: { chrome?: string; explainer?: React.ReactNode; children?: React.ReactNode }) => (
        <section data-console-page-stub="" data-chrome={chrome ?? 'page'}>
            <div data-testid="console-explainer">{explainer}</div>
            {children}
        </section>
    ),
}));
// tiptap is pinned on its own below; the page's suite drives a textarea that reports HTML as the editor does.
vi.mock('../components/views/admin/console/publicFace/TermsEditor', () => ({
    default: ({ value, onChange }: { value: string; onChange: (html: string) => void }) => (
        <textarea aria-label="Terms of Service" value={value} onChange={(e) => onChange(e.target.value)} />
    ),
}));

const { default: ClientsPage } = await import('../components/views/admin/console/publicFace/ClientsPage');
const area = await import('../components/views/admin/console/registry/publicFace');
const { DEFAULT_TOS_HTML, LEGAL_EXPLAINER } = await import('../components/views/admin/console/publicFace/legalModel');
const { clearKeptDrafts, useUnsavedPages } = await import('../components/views/admin/console/publicFace/draftStore');
const { PAGE_DRESS } = await import('../components/views/admin/console/shell/consoleNav');

/** The tab row's Unsaved marks, drawn where the test can read them. */
function Marks() {
    return <span data-testid="unsaved-marks">{[...useUnsavedPages()].join(' ')}</span>;
}
const marks = { has: (page: string) => (screen.queryByTestId('unsaved-marks')?.textContent ?? '').split(' ').includes(page) };
const mount = () => render(<><ClientsPage page="public.legal" item={null} /><Marks /></>);
const terms = () => screen.getByRole('textbox', { name: 'Terms of Service' }) as HTMLTextAreaElement;
const publish = () => screen.getByRole('button', { name: 'Publish terms' });
const type = (html: string) => fireEvent.change(terms(), { target: { value: html } });

beforeEach(() => {
    h.branding = { ...SERVER };
    h.update.mockReset().mockImplementation(async (b: Record<string, unknown>) => { h.branding = { ...h.branding, ...b }; });
    h.confirm.mockReset().mockResolvedValue(true);
    clearKeptDrafts();
});
afterEach(cleanup);

describe('the page', () => {
    it('is a console page of its own, its line on the explainer row, never a legacy mount', async () => {
        render(<React.Suspense fallback={null}><area.ClientsPage page="public.legal" item={null} /></React.Suspense>);
        const frame = await screen.findByTestId('legal-page');
        expect(frame.closest('[data-console-page-stub]')).toHaveAttribute('data-chrome', 'page');
        expect(screen.getByTestId('console-explainer')).toHaveTextContent(LEGAL_EXPLAINER);
        expect(document.querySelector('[data-console-legacy-body]')).toBeNull();
        expect(screen.getByRole('heading', { name: 'Terms of Service' }).className).toMatch(/text-accent/);
    });

    it('is named for its audience, and holds no privacy notice (none is kept anywhere)', () => {
        expect(PAGE_DRESS['public.legal'].sentence).toMatch(/^What clients see: your Terms of Service/);
        expect(PAGE_DRESS['public.legal'].sentence).not.toMatch(/privacy/i);
    });

    it('opens on the saved terms with nothing unsaved and nothing to publish', () => {
        mount();
        expect(terms()).toHaveValue('<p>Saved terms.</p>');
        expect(screen.getByTestId('section-status')).toHaveTextContent('Nothing unsaved.');
        expect(publish()).toBeDisabled();
        expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull();
    });
});

describe('the write', () => {
    it('Publish sends the terms alone', async () => {
        mount();
        type('<p>New terms.</p>');
        expect(screen.getByTestId('section-status')).toHaveTextContent('1 unsaved change');
        fireEvent.click(publish());
        await waitFor(() => expect(h.update).toHaveBeenCalledTimes(1));
        expect(h.update.mock.calls[0][0]).toEqual({ termsOfService: '<p>New terms.</p>' });
        await waitFor(() => expect(screen.getByTestId('section-status')).toHaveTextContent('Saved.'));
    });

    it('a refusal is said in the server’s words and the draft stays', async () => {
        h.update.mockRejectedValueOnce(new Error('The terms are longer than the org may save. (ref: abc123)'));
        mount();
        type('<p>Too long.</p>');
        fireEvent.click(publish());
        const banner = await screen.findByTestId('section-save-failed');
        expect(banner).toHaveTextContent('The terms were not published.');
        expect(banner).toHaveTextContent('The terms are longer than the org may save.');
        expect(banner).not.toHaveTextContent('ref:');
        expect(terms()).toHaveValue('<p>Too long.</p>');
        expect(screen.getByTestId('section-status')).toHaveTextContent('1 unsaved change');
    });

    it('Discard puts the saved terms back', () => {
        mount();
        type('<p>Scratch.</p>');
        fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
        expect(terms()).toHaveValue('<p>Saved terms.</p>');
        expect(screen.getByTestId('section-status')).toHaveTextContent('Nothing unsaved.');
    });

    it('the template replaces the draft only after its confirm, and sends nothing', async () => {
        h.confirm.mockResolvedValueOnce(false);
        mount();
        fireEvent.click(screen.getByRole('button', { name: 'Start from the template' }));
        await waitFor(() => expect(h.confirm).toHaveBeenCalledTimes(1));
        expect(terms()).toHaveValue('<p>Saved terms.</p>');
        fireEvent.click(screen.getByRole('button', { name: 'Start from the template' }));
        await waitFor(() => expect(terms()).toHaveValue(DEFAULT_TOS_HTML));
        expect(h.update).not.toHaveBeenCalled();
        expect(screen.getByTestId('section-status')).toHaveTextContent('1 unsaved change');
    });
});

describe('the draft', () => {
    it('waits across a tab switch with the tab’s Unsaved mark, and a publish clears it', async () => {
        const first = mount();
        type('<p>Half done.</p>');
        expect(marks.has('public.legal')).toBe(true);
        first.unmount();
        mount();
        expect(terms()).toHaveValue('<p>Half done.</p>');
        fireEvent.click(publish());
        await waitFor(() => expect(h.update).toHaveBeenCalledTimes(1));
        await waitFor(() => expect(marks.has('public.legal')).toBe(false));
    });
});

describe('the editor', () => {
    it('puts a value from outside in without counting an edit', async () => {
        vi.doUnmock('../components/views/admin/console/publicFace/TermsEditor');
        vi.resetModules();
        const { default: TermsEditor } = await import('../components/views/admin/console/publicFace/TermsEditor');
        const onChange = vi.fn();
        // Not tiptap's own form (whitespace between the blocks, a bare list item): the editor normalises it on the way in.
        const outside = '\n<h2>Terms</h2>\n<ul><li>One</li></ul>\n';
        const { rerender } = render(<TermsEditor value={outside} onChange={onChange} />);
        await screen.findByRole('toolbar', { name: 'Formatting' });
        await act(async () => { rerender(<TermsEditor value={'\n<p>Discarded back.</p>\n'} onChange={onChange} />); });
        await waitFor(() => expect(document.querySelector('.tos-content')?.textContent).toContain('Discarded back.'));
        expect(onChange).not.toHaveBeenCalled();
    });

    // Sweep (recorded item): stored terms not in tiptap's own form still read Unsaved after the change was undone, because
    // the editor emitted its own spelling. Mutant: onUpdate back to `onChange(e.getHTML())`, red here.
    it('an edit undone back to the stored terms emits them as stored, so nothing reads unsaved', async () => {
        vi.doUnmock('../components/views/admin/console/publicFace/TermsEditor');
        vi.resetModules();
        const { default: TermsEditor } = await import('../components/views/admin/console/publicFace/TermsEditor');
        const onChange = vi.fn();
        const stored = '\n<h2>Terms</h2>\n<ul><li>One</li></ul>\n';
        render(<TermsEditor value={stored} onChange={onChange} />);
        const bar = await screen.findByRole('toolbar', { name: 'Formatting' });
        const heading = bar.querySelector('[title="Heading"]') as HTMLElement;
        await act(async () => { fireEvent.click(heading); });
        expect(onChange).toHaveBeenCalledTimes(1);
        expect(onChange.mock.calls[0][0]).not.toBe(stored);
        // Undo (the editor's own history, Ctrl+Z) puts the stored terms back.
        const surface = document.querySelector('.ProseMirror') as HTMLElement;
        await act(async () => { fireEvent.keyDown(surface, { key: 'z', code: 'KeyZ', ctrlKey: true }); });
        expect(onChange).toHaveBeenCalledTimes(2);
        expect(onChange.mock.calls[1][0]).toBe(stored);
    });
});
