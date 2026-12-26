import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';

// =============================================================================
// Who can read it (the server's `wiki_classify_preview`). The panel draws the server's answer as it came: names
// (MemberChip) only when the server sent member ids (it does only to a clearance manager), the count otherwise;
// "Couldn't count all members." for a cut window; Unavailable in words with Try again for a failure, never a 0. It asks
// with the level and the caveats set.
// =============================================================================

vi.mock('../services/apiService', () => ({ default: {} }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ default: ({ userId }: { userId: number }) => <span>member {userId}</span> }));

import WikiClassifyPanel from '../components/views/wiki/editor/WikiClassifyPanel';

const settle = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 300)); }); };

describe('the classify panel', () => {
    it('names the members when the server sends their ids, with "and N more"', async () => {
        const read = vi.fn(async () => ({ wikiClassifyPreview: { readers: 12, memberIds: [3, 15], memberIdsMore: 10 } }));
        render(<WikiClassifyPanel level={2} caveatIds={[7, 1]} read={read} />);
        await settle();
        expect(read).toHaveBeenCalledWith(2, [1, 7], expect.anything());
        expect(screen.getByText('12 members can read it.')).toBeInTheDocument();
        expect(screen.getByText('member 3')).toBeInTheDocument();
        expect(screen.getByText('member 15')).toBeInTheDocument();
        expect(screen.getByText('and 10 more')).toBeInTheDocument();
    });

    it('draws the count alone when the server sends no names', async () => {
        render(<WikiClassifyPanel level={1} caveatIds={[]} read={async () => ({ wikiClassifyPreview: { readers: 1 } })} />);
        await settle();
        expect(screen.getByText('1 member can read it.')).toBeInTheDocument();
        expect(screen.queryByText(/member \d/)).toBeNull();
    });

    it('a cut window says it could not count everyone, never a number', async () => {
        render(<WikiClassifyPanel level={1} caveatIds={[]} read={async () => ({ wikiClassifyPreview: { readers: null, reason: 'cut' } })} />);
        await settle();
        expect(screen.getByText("Couldn't count all members.")).toBeInTheDocument();
        expect(screen.queryByText(/members? can read it/)).toBeNull();
    });

    it('a failure is Unavailable in words, and Try again asks again', async () => {
        const read = vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValueOnce({ wikiClassifyPreview: { readers: 4 } });
        render(<WikiClassifyPanel level={1} caveatIds={[]} read={read} />);
        await settle();
        expect(screen.getByText(/Unavailable/)).toBeInTheDocument();
        expect(screen.queryByText(/members? can read it/)).toBeNull();
        fireEvent.click(screen.getByText('Try again'));
        await settle();
        expect(screen.getByText('4 members can read it.')).toBeInTheDocument();
    });

    it('an answer with no count the server stands behind is Unavailable, never 0', async () => {
        render(<WikiClassifyPanel level={1} caveatIds={[]} read={async () => ({ wikiClassifyPreview: { readers: null, reason: 'unavailable' } })} />);
        await settle();
        expect(screen.getByText(/Unavailable/)).toBeInTheDocument();
    });

    it('a new level asks again, and the old answer is not shown meanwhile', async () => {
        const read = vi.fn(async (level: number) => ({ wikiClassifyPreview: { readers: level * 10 } }));
        const { rerender } = render(<WikiClassifyPanel level={1} caveatIds={[]} read={read} />);
        await settle();
        expect(screen.getByText('10 members can read it.')).toBeInTheDocument();
        rerender(<WikiClassifyPanel level={3} caveatIds={[]} read={read} />);
        expect(screen.queryByText('10 members can read it.')).toBeNull();
        await settle();
        expect(screen.getByText('30 members can read it.')).toBeInTheDocument();
    });
});
