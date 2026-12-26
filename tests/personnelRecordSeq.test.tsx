import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, act } from '@testing-library/react';

// =============================================================================
// usePersonnelRecord numbers its reads, so the profile can hold a save until a read started after it lands (ProfileTab's
// `readSeq`). `retry` returns the number of the read it asks for; `seq` is the number of the read the record came from; a
// read asked for later always has a higher number, and a read superseded before it lands never shows.
// =============================================================================

const h = vi.hoisted(() => ({
    calls: [] as Array<{ resolve: (v: unknown) => void; signal?: AbortSignal }>,
}));
vi.mock('../services/apiService', () => ({
    default: {
        getPersonnelRecord: (_id: number, signal?: AbortSignal) => new Promise((resolve) => { h.calls.push({ resolve, signal }); }),
    },
}));
vi.mock('../contexts/DataCoreContext', () => ({ useMemberUpdates: () => undefined }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: [] }) }));

const { usePersonnelRecord } = await import('../hooks/usePersonnelRecord');

const record = (name: string) => ({ subject: { id: 7, name } });
const probe = { retry: (): number => -1 };
function Probe() {
    const s = usePersonnelRecord(7);
    React.useEffect(() => { probe.retry = s.retry; });
    return <span data-testid="read">{`${s.status}:${s.record?.subject.name ?? ''}:${s.seq}`}</span>;
}
const land = async (i: number, name: string) => { await act(async () => { h.calls[i].resolve(record(name)); }); };

beforeEach(() => { h.calls = []; });
afterEach(cleanup);

describe('the record numbers its reads', () => {
    it('retry returns the number of the read it asks for; seq is the number of the read on screen; a superseded read never lands', async () => {
        render(<Probe />);
        expect(h.calls).toHaveLength(1);
        await land(0, 'First');
        expect(screen.getByTestId('read')).toHaveTextContent('ready:First:0');
        let asked = 0;
        await act(async () => { asked = probe.retry(); });
        expect(asked).toBe(1);
        await land(1, 'Second');
        expect(screen.getByTestId('read')).toHaveTextContent('ready:Second:1');
        let a2 = 0;
        let a3 = 0;
        await act(async () => { a2 = probe.retry(); });
        await act(async () => { a3 = probe.retry(); });
        expect([a2, a3]).toEqual([2, 3]);
        expect(h.calls[2].signal?.aborted).toBe(true);
        await land(2, 'Stale');
        expect(screen.getByTestId('read')).toHaveTextContent('ready:Second:1');
        await land(3, 'Fourth');
        expect(screen.getByTestId('read')).toHaveTextContent('ready:Fourth:3');
    });
});
