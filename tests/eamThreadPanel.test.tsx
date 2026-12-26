import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent, cleanup } from '@testing-library/react';
import { FakeEamServer, thread, uuid } from './fixtures/eamFakeServer';
import type { EamLine } from '../types';

// =============================================================================
// The thread panel (components/views/broadcasts/EamThreadPanel.tsx), the real panel over the real api service against
// the fake `eam_thread` read. Its states: the lines; the server's one 404 said with the 90 days; a read cut at the line
// cap said as "the first N of M"; a failed read with Try again; and a re-read when the log's line count passes what is
// on screen (the log's own signal, no new one).
// =============================================================================

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ hasPermission: () => true, currentUser: { id: 7, name: 'Kael Drexler' } }),
    useFormatDate: () => ({ prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({
    MemberAvatar: () => null,
    default: ({ person: p }: { person?: { name: string } | null }) => <span data-chip="">{p?.name ?? ''}</span>,
}));

const EamThreadPanel = (await import('../components/views/broadcasts/EamThreadPanel')).default;

let server: FakeEamServer;
const flush = async (rounds = 8) => {
    for (let i = 0; i < rounds; i += 1) await act(async () => { await Promise.resolve(); });
};
const ID = uuid(1);
const line = (rev: number, kind: EamLine['kind'], body: string): EamLine => ({
    id: `l${rev}`, kind, rev, body, templateKey: null, sender: { id: 7, name: 'Kael Drexler' }, at: `2026-10-02T18:0${rev}:00.000Z`,
});

beforeEach(() => {
    server = new FakeEamServer();
    server.threads = [thread(1, { headline: 'Break off and RTB.' })];
    vi.stubGlobal('fetch', vi.fn(server.fetch));
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

describe('the thread panel', () => {
    it('a message past its 90 days (the one 404) says so in words, with nothing to try again', async () => {
        render(<EamThreadPanel eamId={uuid(9)} />);
        await flush();
        expect(screen.getByTestId('eam-thread-gone')).toHaveTextContent('That message is no longer available. Emergency messages are kept for 90 days.');
        expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
        expect(screen.queryAllByTestId('eam-thread-line')).toHaveLength(0);
    });

    it('a read cut at the line cap says how many it shows; a whole one says nothing', async () => {
        server.threads[0].lines = [line(1, 'send', 'One.'), line(2, 'update', 'Two.')];
        server.threads[0].total = 3;
        render(<EamThreadPanel eamId={ID} />);
        await flush();
        expect(screen.getAllByTestId('eam-thread-line')).toHaveLength(2);
        expect(screen.getByTestId('eam-thread-cut')).toHaveTextContent('The first 2 of 3 lines.');
        cleanup();
        server.threads[0].total = 2;
        render(<EamThreadPanel eamId={ID} />);
        await flush();
        expect(screen.queryByTestId('eam-thread-cut')).toBeNull();
    });

    it('a failed read is said, never an empty thread; Try again reads again', async () => {
        server.threadFailures = [500];
        render(<EamThreadPanel eamId={ID} />);
        await flush();
        expect(screen.getByRole('alert')).toHaveTextContent("Couldn't load the thread.");
        expect(screen.queryAllByTestId('eam-thread-line')).toHaveLength(0);
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        await flush();
        expect(screen.getAllByTestId('eam-thread-line')).toHaveLength(1);
        expect(server.threadReads()).toBe(2);
    });

    it('reads again when the log\'s line count passes what is on screen, and only then', async () => {
        const { rerender } = render(<EamThreadPanel eamId={ID} lines={1} />);
        await flush();
        expect(server.threadReads()).toBe(1);
        rerender(<EamThreadPanel eamId={ID} lines={1} />);
        await flush();
        expect(server.threadReads()).toBe(1);
        server.threads[0].lines = [line(1, 'send', 'Break off and RTB.'), line(2, 'update', 'Rally at Olisar.')];
        rerender(<EamThreadPanel eamId={ID} lines={2} />);
        await flush();
        expect(server.threadReads()).toBe(2);
        expect(screen.getAllByTestId('eam-thread-line').map((l) => l.dataset.kind)).toEqual(['send', 'update']);
    });
});
