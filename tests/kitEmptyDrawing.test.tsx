// Signature touch 06, empty with somewhere to go: the kit EmptyNote may carry a small line drawing for its kind of place
// and a next-up line from what the page holds; its act is drawn only for a viewer who may take it. Only an answered read
// draws it.
import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, within, fireEvent } from '@testing-library/react';
import { EmptyNote, EMPTY_DRAWINGS } from '../components/shared/ui';
import WikiPageTree from '../components/views/wiki/WikiPageTree';

describe('EmptyNote: a drawing and a next-up line', () => {
    it('every drawing is hidden from a screen reader and carries exactly one light mark', () => {
        for (const name of EMPTY_DRAWINGS) {
            const { container, unmount } = render(<EmptyNote drawing={name} words="Nothing here." />);
            const svg = container.querySelector(`svg[data-empty-drawing="${name}"]`);
            expect(svg).not.toBeNull();
            expect(svg).toHaveAttribute('aria-hidden', 'true');
            expect(svg!.querySelectorAll('.sf-empty-mark')).toHaveLength(1);
            unmount();
        }
    });

    it('a drawing takes the glyph\'s place; the next line is drawn only when given', () => {
        const { container, rerender } = render(<EmptyNote drawing="radar" icon="fa-inbox" words="No operations yet." next={<>Next up: OP LANTERN</>} />);
        expect(container.querySelector('i.fa-inbox')).toBeNull();
        expect(container.querySelector('[data-empty-next]')).toHaveTextContent('Next up: OP LANTERN');
        rerender(<EmptyNote drawing="radar" words="No operations yet." />);
        expect(container.querySelector('[data-empty-next]')).toBeNull();
        rerender(<EmptyNote icon="fa-inbox" words="No transfers yet." />);
        expect(container.querySelector('i.fa-inbox')).not.toBeNull();
        expect(container.querySelector('[data-empty-drawing]')).toBeNull();
    });

    it('row: the drawing beside its words and the next line, left-aligned', () => {
        const { container } = render(<EmptyNote density="row" drawing="horizon" words="Nothing is waiting on you." next="Next up: OP LANTERN at 21:00." />);
        const note = container.querySelector('[data-empty-note="row"]') as HTMLElement;
        expect(note).not.toBeNull();
        expect(note.querySelector('[data-empty-drawing="horizon"]')).not.toBeNull();
        expect(note).toHaveTextContent('Nothing is waiting on you.Next up: OP LANTERN at 21:00.');
    });
});

describe('the Wiki\'s page tree: an empty wiki says where to go', () => {
    it('draws its pages drawing, and New page only for who may add one', () => {
        const onAddChild = vi.fn();
        const { unmount } = render(<WikiPageTree pages={[]} selectedPageId={null} onSelect={() => {}} onAddChild={onAddChild} canEdit />);
        const empty = screen.getByTestId('wiki-tree-empty');
        expect(empty).toHaveTextContent('No pages yet.');
        expect(empty.querySelector('[data-empty-drawing="pages"]')).not.toBeNull();
        fireEvent.click(within(empty).getByRole('button', { name: 'New page' }));
        expect(onAddChild).toHaveBeenCalledWith(null);
        unmount();
        render(<WikiPageTree pages={[]} selectedPageId={null} onSelect={() => {}} canEdit={false} />);
        expect(screen.getByTestId('wiki-tree-empty').querySelector('[data-empty-drawing="pages"]')).not.toBeNull();
        expect(within(screen.getByTestId('wiki-tree-empty')).queryByRole('button', { name: 'New page' })).toBeNull();
    });
});
