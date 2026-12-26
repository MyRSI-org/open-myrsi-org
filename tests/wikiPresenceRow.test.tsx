import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';

// =============================================================================
// "Also editing:". The row stamps the member's claim on mount and every 30 seconds while the editor is open, draws exactly
// the member ids the server answered, ends the claim when the editor closes, draws nothing alone, and says so when the
// heartbeat fails (never an empty room).
// =============================================================================

vi.mock('../components/shared/ui/surface/MemberChip', () => ({ default: ({ userId }: { userId: number }) => <span>member {userId}</span> }));

import WikiPresenceRow, { WIKI_HEARTBEAT_MS } from '../components/views/wiki/editor/WikiPresenceRow';

const PAGE = '5a000000-0000-4000-8000-0000000000aa';
afterEach(() => { vi.useRealTimers(); });

describe('the presence row', () => {
    it('beats on open and every 30 seconds, draws who the server answered, and ends the claim on close', async () => {
        vi.useFakeTimers();
        let editors = [16];
        const call = vi.fn(async (action: string) => (action === 'wiki:edit_heartbeat' ? { editorIds: editors } : undefined));
        const { unmount } = render(<WikiPresenceRow pageId={PAGE} call={call} />);
        await act(async () => { await Promise.resolve(); });
        expect(call).toHaveBeenCalledWith('wiki:edit_heartbeat', { pageId: PAGE });
        expect(screen.getByText('Also editing:')).toBeInTheDocument();
        expect(screen.getByText('member 16')).toBeInTheDocument();
        editors = [16, 21];
        await act(async () => { vi.advanceTimersByTime(WIKI_HEARTBEAT_MS); await Promise.resolve(); });
        expect(call.mock.calls.filter((c) => c[0] === 'wiki:edit_heartbeat')).toHaveLength(2);
        expect(screen.getByText('member 21')).toBeInTheDocument();
        expect(WIKI_HEARTBEAT_MS).toBe(30_000);
        unmount();
        expect(call).toHaveBeenLastCalledWith('wiki:end_edit', { pageId: PAGE });
    });

    it('draws nothing when nobody else is editing', async () => {
        const { container } = render(<WikiPresenceRow pageId={PAGE} call={vi.fn(async () => ({ editorIds: [] }))} />);
        await act(async () => { await Promise.resolve(); });
        expect(container).toBeEmptyDOMElement();
    });

    it('a failed heartbeat says so', async () => {
        render(<WikiPresenceRow pageId={PAGE} call={vi.fn(async (a: string) => { if (a === 'wiki:edit_heartbeat') throw new Error('down'); })} />);
        expect(await screen.findByText("Couldn't check who else is editing.")).toBeInTheDocument();
        expect(screen.queryByText('Also editing:')).toBeNull();
    });

    it('an answer that is not a list of members is a failure, never an empty room', async () => {
        render(<WikiPresenceRow pageId={PAGE} call={vi.fn(async () => ({ editorIds: 'everyone' }))} />);
        expect(await screen.findByText("Couldn't check who else is editing.")).toBeInTheDocument();
    });
});
