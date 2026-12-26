import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, waitFor, cleanup } from '@testing-library/react';
import { AUDIENCE_WORDS, type Audience, type MoveKind, type UndoableField } from '../lib/brandIdentity';

// =============================================================================
// Pinned through the real component.
//   - each row's field first, its words by field and kind, the audiences it reached, the old picture where there is one;
//   - tags the move cleaned named under the tags row, or in a block of their own (counted in the lead) when there is none;
//   - Undo ("Use the old one", "Use the old ones" for tags, "Use the plain one" for an About only the page saw) only where
//     the row may be put back; a row put back says so; a row that cannot be (a Discord or RSI value that is not one) says
//     why and where to put it;
//   - each act re-reads (an Undo put back whose row could not be marked too); a refusal is said on its own row, in the
//     server's words;
//   - Done asks once, in the console's confirm, and sends nothing on No.
// =============================================================================

const h = vi.hoisted(() => ({
    undo: vi.fn<(field: string) => Promise<void>>(),
    dismiss: vi.fn<() => Promise<void>>(),
    confirm: vi.fn<(o: Record<string, unknown>) => Promise<boolean>>(),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ undoBrandingMove: h.undo, dismissBrandingMove: h.dismiss }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: h.confirm, addToast: vi.fn() }) }));

const MoveNotice = (await import('../components/views/admin/console/publicFace/MoveNotice')).default;
const { FIELD_WORDS, MOVE_WORDS } = await import('../components/views/admin/console/publicFace/brandModel');

const row = (field: UndoableField, kind: MoveKind, old: string | string[] | null, audiences: Audience[], over: Partial<{ canUndo: boolean; undone: boolean }> = {}) =>
    ({ field, kind, old, audiences, canUndo: over.canUndo ?? kind === 'replaced', undone: over.undone ?? false });

const ROWS = [
    row('name', 'replaced', 'Jim’s Old Name', []),
    row('logo', 'replaced', 'https://cdn.example.org/old-logo.png', []),
    row('banner', 'added', null, []),
    row('tags', 'replaced', ['Old', 'Tags'], []),
    row('about', 'replaced', 'The old About', ['page'], { canUndo: true }),
    row('discord', 'replaced', 'https://example.org/not-an-invite', [], { canUndo: false }),
    row('rsi', 'carried', null, ['page']),
];
const MOVE = { state: 'moved' as const, movedAt: '2026-12-08T10:00:00Z', rows: ROWS, cleanedTags: [{ from: 'Mining, hauling', to: 'Mining hauling' }, { from: '{x}', to: null }] };

const rowOf = (field: UndoableField) => document.querySelector(`[data-move-row="${field}"]`) as HTMLElement;
let reread: ReturnType<typeof vi.fn<() => Promise<void>>>;
const show = (move = MOVE) => render(<MoveNotice move={move} reread={reread} />);

beforeEach(() => {
    reread = vi.fn(async () => undefined);
    h.undo.mockReset().mockResolvedValue(undefined);
    h.dismiss.mockReset().mockResolvedValue(undefined);
    h.confirm.mockReset().mockResolvedValue(true);
});
afterEach(cleanup);

describe('the rows', () => {
    it('the title, the count of things that changed for someone, and the date', () => {
        show();
        expect(screen.getByRole('heading', { name: MOVE_WORDS.title })).toBeInTheDocument();
        expect(screen.getByTestId('move-notice')).toHaveTextContent(MOVE_WORDS.lead(ROWS.length));
        expect(screen.getByTestId('move-date')).toHaveTextContent('08 Dec');
    });

    it('each row says what changed and who saw it', () => {
        show();
        expect(rowOf('name')).toHaveTextContent('Partner orgs saw “Jim’s Old Name”. They now see your name.');
        expect(rowOf('logo')).toHaveTextContent('Visitors saw a different picture on your page');
        expect(rowOf('banner')).toHaveTextContent('Partner orgs now see your banner.');
        expect(rowOf('tags')).toHaveTextContent('The card’s areas are now your tags.');
        expect(rowOf('about')).toHaveTextContent('Your public page shows your formatted About again.');
        expect(rowOf('rsi')).toHaveTextContent('Your RSI page came from Our face.');
        expect(within(within(rowOf('rsi')).getByRole('list', { name: 'Who saw it' })).getAllByRole('listitem').map((li) => li.textContent))
            .toEqual([AUDIENCE_WORDS.page]);
    });

    it('the old logo is shown beside its row; a row with no old picture shows none', () => {
        show();
        expect(within(rowOf('logo')).getByRole('img', { name: MOVE_WORDS.oldLogo })).toHaveAttribute('src', 'https://cdn.example.org/old-logo.png');
        expect(within(rowOf('banner')).queryByRole('img')).toBeNull();
    });

    it('each row names its field first', () => {
        show();
        for (const r of ROWS) expect(within(rowOf(r.field)).getByTestId('move-row-field')).toHaveTextContent(FIELD_WORDS[r.field]);
    });

    it('the tags row lists each tag the move cleaned', () => {
        show();
        const cleaned = within(rowOf('tags')).getByTestId('move-cleaned-tags');
        expect(cleaned).toHaveTextContent('“Mining, hauling” became “Mining hauling”');
        expect(cleaned).toHaveTextContent('“{x}” was removed');
        expect(document.querySelector('[data-move-row="cleaned-tags"]')).toBeNull();
    });

    it('cleaned tags with no tags row: named in a block of their own and counted, never "0 things changed"', () => {
        show({ ...MOVE, rows: [] });
        const block = document.querySelector('[data-move-row="cleaned-tags"]') as HTMLElement;
        expect(block).toHaveTextContent(FIELD_WORDS.tags);
        expect(block).toHaveTextContent(MOVE_WORDS.cleanedTags);
        expect(within(block).getByTestId('move-cleaned-tags')).toHaveTextContent('“{x}” was removed');
        expect(screen.getByTestId('move-notice')).toHaveTextContent(MOVE_WORDS.lead(1));
        show({ ...MOVE, rows: [row('name', 'replaced', 'Old', [])] });
        expect(screen.getAllByTestId('move-notice')[1]).toHaveTextContent(MOVE_WORDS.lead(2));
    });

    it('Undo is offered only where the row may be put back, in its own words', () => {
        show();
        const button = (f: UndoableField) => within(rowOf(f)).queryByTestId('move-row-undo');
        expect(button('name')).toHaveTextContent(MOVE_WORDS.useOld);
        expect(button('tags')).toHaveTextContent(MOVE_WORDS.useOldOnes);
        expect(button('about')).toHaveTextContent(MOVE_WORDS.usePlain);
        expect(button('banner')).toBeNull();
        expect(button('rsi')).toBeNull();
        expect(button('discord')).toBeNull();
    });

    it('an old Discord value that is no invite says why it cannot be put back, and where it can go', () => {
        show();
        expect(within(rowOf('discord')).getByTestId('move-row-note')).toHaveTextContent('The old one is not a Discord invite, so it cannot be put back here. Add it under the more links');
    });

    it('a row put back says so and offers no Undo', () => {
        show({ ...MOVE, rows: [row('name', 'replaced', 'Old', [], { undone: true })] });
        expect(within(rowOf('name')).getByTestId('move-row-undone')).toHaveTextContent(MOVE_WORDS.putBack);
        expect(within(rowOf('name')).queryByTestId('move-row-undo')).toBeNull();
    });
});

describe('Undo and Done', () => {
    it('Undo sends the row\'s field and re-reads', async () => {
        show();
        fireEvent.click(within(rowOf('tags')).getByTestId('move-row-undo'));
        await waitFor(() => expect(h.undo).toHaveBeenCalledWith('tags'));
        await waitFor(() => expect(reread).toHaveBeenCalledTimes(1));
    });

    it('a refused Undo is said on its own row in the server\'s words, never on another', async () => {
        h.undo.mockRejectedValueOnce(new Error('The name changed since the move, so the old one cannot be put back.'));
        show();
        fireEvent.click(within(rowOf('name')).getByTestId('move-row-undo'));
        expect(await within(rowOf('name')).findByTestId('move-row-refused')).toHaveTextContent('The name changed since the move');
        expect(within(rowOf('tags')).queryByTestId('move-row-refused')).toBeNull();
        expect(reread).not.toHaveBeenCalled();
    });

    it('an Undo put back whose row could not be marked says so on its row and re-reads', async () => {
        h.undo.mockRejectedValueOnce(Object.assign(new Error('Put back. The notice could not be updated: reload the page.'), { code: 'WROTE_THEN_FAILED' }));
        show();
        fireEvent.click(within(rowOf('name')).getByTestId('move-row-undo'));
        expect(await within(rowOf('name')).findByTestId('move-row-refused')).toHaveTextContent('Put back.');
        await waitFor(() => expect(reread).toHaveBeenCalledTimes(1));
    });

    it('Done asks first; No sends nothing', async () => {
        h.confirm.mockResolvedValueOnce(false);
        show();
        fireEvent.click(screen.getByTestId('move-done'));
        await waitFor(() => expect(h.confirm).toHaveBeenCalledTimes(1));
        expect(h.confirm.mock.calls[0][0]).toMatchObject({ title: MOVE_WORDS.confirmTitle, message: MOVE_WORDS.confirmBody, confirmText: MOVE_WORDS.confirmYes });
        expect(h.dismiss).not.toHaveBeenCalled();
    });

    it('Done confirmed closes the notice on the server and re-reads; a refusal is said beside Done', async () => {
        const r = show();
        fireEvent.click(screen.getByTestId('move-done'));
        await waitFor(() => expect(h.dismiss).toHaveBeenCalledTimes(1));
        await waitFor(() => expect(reread).toHaveBeenCalledTimes(1));
        r.unmount();
        h.dismiss.mockRejectedValueOnce(new Error('Nothing to close.'));
        show();
        fireEvent.click(screen.getByTestId('move-done'));
        expect(await screen.findByTestId('move-done-refused')).toHaveTextContent('Nothing to close.');
    });
});
