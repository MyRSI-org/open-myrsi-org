import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, renderHook, screen, fireEvent, act } from '@testing-library/react';
import React, { useCallback, useState } from 'react';
import { useFieldSave, type FieldSaveState } from '../components/shared/ui/surface/useFieldSave';
import SaveLine from '../components/shared/ui/surface/SaveLine';
import AutoField from '../components/shared/ui/surface/AutoField';
import { usePendingAct } from '../components/shared/ui/surface/usePendingAct';
import InlineAsk from '../components/shared/ui/surface/InlineAsk';

// The save kit (useFieldSave, SaveLine, AutoField, usePendingAct, InlineAsk) and AdminModal's dirty /
// confirmDiscard, each driven by behaviour.

/** A promise the test settles by hand: a write in flight until it says so. */
function deferred<T = unknown>() {
    let resolve!: (v: T) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}

const flushMicrotasks = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

describe('useFieldSave', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it('waits 800 ms after the last keystroke, then sends the last value once', async () => {
        const send = vi.fn(async () => ({}));
        const { result } = renderHook(() => useFieldSave<string>(send));
        act(() => { result.current.change('a'); });
        act(() => { vi.advanceTimersByTime(500); result.current.change('ab'); });
        act(() => { vi.advanceTimersByTime(799); });
        expect(send).not.toHaveBeenCalled();
        await act(async () => { vi.advanceTimersByTime(1); });
        expect(send).toHaveBeenCalledTimes(1);
        expect(send).toHaveBeenLastCalledWith('ab', undefined);
        expect(result.current.state.status).toBe('saved');
        expect(result.current.held).toBe(false);
    });

    it('leaving the field sends what waits at once, and unmounting does too', async () => {
        const send = vi.fn(async () => ({}));
        const { result, unmount } = renderHook(() => useFieldSave<string>(send));
        act(() => { result.current.change('left'); });
        await act(async () => { result.current.flush(); });
        expect(send).toHaveBeenCalledWith('left', undefined);
        act(() => { result.current.change('closed'); });
        unmount();
        expect(send).toHaveBeenLastCalledWith('closed', undefined);
        expect(send).toHaveBeenCalledTimes(2);
    });

    it('holds one write in flight; what is typed meanwhile waits and only the latest goes', async () => {
        const first = deferred();
        const send = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue({});
        const { result } = renderHook(() => useFieldSave<string>(send));
        act(() => { result.current.commit('a'); });
        act(() => { result.current.commit('ab'); result.current.commit('abc'); });
        expect(send).toHaveBeenCalledTimes(1);
        await act(async () => { first.resolve({}); await first.promise; });
        await flushMicrotasks();
        expect(send).toHaveBeenCalledTimes(2);
        expect(send).toHaveBeenLastCalledWith('abc', undefined);
    });

    it('carries the compare-and-set token it read, then the one each save returns', async () => {
        const send = vi.fn().mockResolvedValueOnce({ updatedAt: 't1' }).mockResolvedValue({ updatedAt: 't2' });
        const { result } = renderHook(() => useFieldSave<string>(send, { token: 't0' }));
        await act(async () => { result.current.commit('one'); });
        await act(async () => { result.current.commit('two'); });
        expect(send.mock.calls.map((c) => c[1])).toEqual(['t0', 't1']);
    });

    it('a failed save keeps the value and says so; Try again sends it; a refused compare-and-set is stale', async () => {
        const send = vi.fn()
            .mockRejectedValueOnce(new Error('The record is locked.'))
            .mockResolvedValueOnce({})
            .mockRejectedValueOnce(Object.assign(new Error('Someone else changed this.'), { code: 'NOTE_STALE' }));
        const { result } = renderHook(() => useFieldSave<string>(send));
        await act(async () => { result.current.commit('kept'); });
        expect(result.current.state).toEqual({ status: 'failed', words: 'The record is locked.' });
        expect(result.current.held).toBe(true);
        await act(async () => { result.current.retry(); });
        expect(send).toHaveBeenLastCalledWith('kept', undefined);
        expect(result.current.state.status).toBe('saved');
        await act(async () => { result.current.commit('later'); });
        expect(result.current.state).toEqual({ status: 'stale', words: 'Someone else changed this.' });
    });

    type Rec = { record: string; send: (v: string, t: string | undefined) => Promise<unknown>; token: string };
    const useOnRecord = ({ record, send, token }: Rec) => useFieldSave<string>(send, { record, token });

    it('another record: what waits goes at once to the record left, with its token; the new record starts clean', async () => {
        const sendA = vi.fn(async () => ({}));
        const sendB = vi.fn(async () => ({}));
        const { result, rerender } = renderHook(useOnRecord, { initialProps: { record: 'a', send: sendA, token: 'tA' } });
        act(() => { result.current.change('for A'); });
        await act(async () => { rerender({ record: 'b', send: sendB, token: 'tB' }); });
        expect(sendA).toHaveBeenCalledWith('for A', 'tA');
        expect(result.current.held).toBe(false);
        expect(result.current.state.status).toBe('idle');
        await act(async () => { vi.advanceTimersByTime(800); });
        expect(sendB).not.toHaveBeenCalled();
        act(() => { result.current.change('for B'); });
        await act(async () => { vi.advanceTimersByTime(800); });
        expect(sendB).toHaveBeenCalledWith('for B', 'tB');
        expect(sendA).toHaveBeenCalledTimes(1);
    });

    it('a write in flight for the record left: its queued value still goes there with the token it returned, and the new line stays quiet', async () => {
        const first = deferred();
        const sendA = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue({});
        const sendB = vi.fn(async () => ({}));
        const { result, rerender } = renderHook(useOnRecord, { initialProps: { record: 'a', send: sendA, token: 'tA' } });
        act(() => { result.current.commit('one'); });
        act(() => { result.current.change('two'); });
        await act(async () => { rerender({ record: 'b', send: sendB, token: 'tB' }); });
        await act(async () => { first.resolve({ updatedAt: 'tA2' }); await first.promise; });
        await flushMicrotasks();
        expect(sendA.mock.calls).toEqual([['one', 'tA'], ['two', 'tA2']]);
        expect(sendB).not.toHaveBeenCalled();
        expect(result.current.state.status).toBe('idle');
    });

    it("A, then B, then back to A while A's write is in flight: the next write for A waits behind it, with the token it returns", async () => {
        // The server keeps the last write it applies; a2 must not be applied before a1, nor sent alongside it.
        let serverA = 'start';
        const order: string[] = [];
        const w1 = deferred();
        const sendA = vi.fn((v: string, t: string | undefined) => {
            order.push(`sent ${v} ${t}`);
            const landed = v === 'a1' ? w1.promise : Promise.resolve({ updatedAt: 'tA3' });
            return landed.then((r) => { serverA = v; order.push(`applied ${v}`); return r; });
        });
        const sendB = vi.fn(async () => ({}));
        const { result, rerender } = renderHook(useOnRecord, { initialProps: { record: 'a', send: sendA, token: 'tA' } });
        act(() => { result.current.commit('a1'); });
        await act(async () => { rerender({ record: 'b', send: sendB, token: 'tB' }); });
        await act(async () => { rerender({ record: 'a', send: sendA, token: 'tA' }); });
        act(() => { result.current.commit('a2'); });
        expect(sendA).toHaveBeenCalledTimes(1);
        await act(async () => { w1.resolve({ updatedAt: 'tA2' }); await w1.promise; });
        await flushMicrotasks();
        expect(order).toEqual(['sent a1 tA', 'applied a1', 'sent a2 tA2', 'applied a2']);
        expect(serverA).toBe('a2');
        expect(sendB).not.toHaveBeenCalled();
        expect(result.current.state.status).toBe('saved');
        // Settled: leaving and coming back again starts a clean session on the new read.
        await act(async () => { rerender({ record: 'b', send: sendB, token: 'tB' }); });
        await act(async () => { rerender({ record: 'a', send: sendA, token: 'tA4' }); });
        await act(async () => { result.current.commit('a3'); });
        expect(sendA).toHaveBeenLastCalledWith('a3', 'tA4');
    });

    it('a value goes to the send it was typed against, even with no record named', async () => {
        const sendA = vi.fn(async () => ({}));
        const sendB = vi.fn(async () => ({}));
        const { result, rerender } = renderHook(({ send }: { send: typeof sendA }) => useFieldSave<string>(send), { initialProps: { send: sendA } });
        act(() => { result.current.change('typed under A'); });
        rerender({ send: sendB });
        await act(async () => { vi.advanceTimersByTime(800); });
        expect(sendA).toHaveBeenCalledWith('typed under A', undefined);
        expect(sendB).not.toHaveBeenCalled();
    });

    it('a held value (a number) waits for leaving, never the pause, and goes on unmount; a dropped one does not', async () => {
        const send = vi.fn(async () => ({}));
        const { result, unmount } = renderHook(() => useFieldSave<number>(send));
        act(() => { result.current.hold(6); });
        await act(async () => { vi.advanceTimersByTime(5000); });
        expect(send).not.toHaveBeenCalled();
        expect(result.current.held).toBe(true);
        act(() => { result.current.drop(); });
        unmount();
        expect(send).not.toHaveBeenCalled();
        const again = renderHook(() => useFieldSave<number>(send));
        act(() => { again.result.current.hold(7); });
        again.unmount();
        expect(send).toHaveBeenCalledWith(7, undefined);
    });

    it('drop also withdraws a value queued behind the write in flight: once the box fails its check, only what was in flight lands', async () => {
        const first = deferred();
        const send = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue({});
        const { result } = renderHook(() => useFieldSave<string>(send));
        act(() => { result.current.change('Alphax'); });
        await act(async () => { vi.advanceTimersByTime(800); });
        expect(send).toHaveBeenCalledTimes(1);
        act(() => { result.current.change('Alphaxy'); });
        await act(async () => { vi.advanceTimersByTime(800); }); // queued behind 'Alphax'
        act(() => { result.current.drop(); });                   // the box no longer passes its check
        await act(async () => { first.resolve({}); await first.promise; });
        await flushMicrotasks();
        expect(send.mock.calls.map((c) => c[0])).toEqual(['Alphax']);
        // A value typed after the drop still goes.
        act(() => { result.current.commit('Alpha'); });
        await flushMicrotasks();
        expect(send.mock.calls.map((c) => c[0])).toEqual(['Alphax', 'Alpha']);
    });

    it('settled waits for the write in flight and the value queued behind it; with nothing in flight it is at once', async () => {
        const first = deferred();
        const send = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue({});
        const { result } = renderHook(() => useFieldSave<string>(send));
        let idleAt: number | null = null;
        await act(async () => { await result.current.settled(); });
        act(() => { result.current.commit('a'); result.current.commit('ab'); }); // 'ab' queued behind 'a'
        const idle = result.current.settled().then(() => { idleAt = send.mock.calls.length; });
        await flushMicrotasks();
        expect(idleAt).toBeNull();
        await act(async () => { first.resolve({}); await idle; });
        expect(send.mock.calls.map((c) => c[0])).toEqual(['a', 'ab']);
        expect(idleAt).toBe(2);
    });
});

describe('SaveLine', () => {
    afterEach(() => { vi.useRealTimers(); });

    it('says Saving, then "Saved 14 s ago", and is gone after a minute', () => {
        vi.useFakeTimers();
        let now = 1_000_000;
        const clock = () => now;
        const { rerender } = render(<SaveLine state={{ status: 'saving' }} clock={clock} />);
        expect(screen.getByRole('status')).toHaveTextContent('Saving');
        rerender(<SaveLine state={{ status: 'saved', at: now }} clock={clock} />);
        expect(screen.getByRole('status')).toHaveTextContent('Saved just now');
        act(() => { now += 14_000; vi.advanceTimersByTime(1000); });
        expect(screen.getByRole('status')).toHaveTextContent('Saved 14 s ago');
        act(() => { now += 46_000; vi.advanceTimersByTime(1000); });
        expect(screen.getByRole('status')).toHaveTextContent('');
    });

    it('a failed save is an alert with Try again; a refused compare-and-set offers Reload', () => {
        const onRetry = vi.fn();
        const onReload = vi.fn();
        const failed: FieldSaveState = { status: 'failed', words: 'The record is locked.' };
        const { rerender } = render(<SaveLine state={failed} onRetry={onRetry} onReload={onReload} />);
        expect(screen.getByRole('alert')).toHaveTextContent('Not saved. The record is locked.');
        expect(screen.queryByRole('button', { name: 'Reload' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        expect(onRetry).toHaveBeenCalledTimes(1);
        rerender(<SaveLine state={{ status: 'stale', words: 'Changed by someone else.' }} onRetry={onRetry} onReload={onReload} />);
        expect(screen.getByRole('alert')).toHaveTextContent('Changed by someone else.');
        expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
        expect(onReload).toHaveBeenCalledTimes(1);
    });
});

describe('AutoField', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it('a text field saves itself on the pause and its line says so', async () => {
        const send = vi.fn(async () => ({}));
        render(<AutoField record="r1" label="Callsign" value="Alpha" send={send} />);
        const box = screen.getByRole('textbox', { name: 'Callsign' });
        fireEvent.change(box, { target: { value: 'Alpha 2' } });
        expect(send).not.toHaveBeenCalled();
        await act(async () => { vi.advanceTimersByTime(800); });
        expect(send).toHaveBeenCalledWith('Alpha 2', undefined);
        expect(screen.getByRole('status')).toHaveTextContent('Saved just now');
    });

    it('a number saves on Enter once it parses, never before', async () => {
        const send = vi.fn(async () => ({}));
        render(<AutoField record="r1" kind="number" label="Seats" value={4} integer min={1} max={20} send={send} />);
        const box = screen.getByRole('textbox', { name: 'Seats' });
        fireEvent.change(box, { target: { value: 'six' } });
        fireEvent.blur(box);
        expect(send).not.toHaveBeenCalled();
        expect(screen.getByRole('alert')).toHaveTextContent('Enter a whole number from 1 to 20');
        fireEvent.change(box, { target: { value: '6' } });
        await act(async () => { vi.advanceTimersByTime(800); });
        expect(send).not.toHaveBeenCalled();
        await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }); });
        expect(send).toHaveBeenCalledWith(6, undefined);
    });

    it('a new read shows, unless something typed here is not saved yet', () => {
        const send = vi.fn(() => new Promise(() => undefined));
        const { rerender } = render(<AutoField record="r1" label="Notes" value="first" send={send} />);
        rerender(<AutoField record="r1" label="Notes" value="second" send={send} />);
        const box = screen.getByRole('textbox', { name: 'Notes' });
        expect(box).toHaveValue('second');
        fireEvent.change(box, { target: { value: 'mine' } });
        rerender(<AutoField record="r1" label="Notes" value="third" send={send} />);
        expect(box).toHaveValue('mine');
    });

    it('the read after a save that comes back trimmed keeps the text typed (the space for the next word); another read still shows', async () => {
        const send = vi.fn(async () => ({}));
        const { rerender } = render(<AutoField record="r1" label="Callsign" value="Alpha" send={send} />);
        const box = screen.getByRole('textbox', { name: 'Callsign' });
        fireEvent.change(box, { target: { value: 'Alpha Two ' } });
        await act(async () => { vi.advanceTimersByTime(800); });
        expect(send).toHaveBeenCalledWith('Alpha Two ', undefined);
        rerender(<AutoField record="r1" label="Callsign" value="Alpha Two" send={send} />);
        expect(box).toHaveValue('Alpha Two ');
        rerender(<AutoField record="r1" label="Callsign" value="Bravo" send={send} />);
        expect(box).toHaveValue('Bravo');
    });

    it("handed another record, it sends A's words to A at once and shows B's read; nothing typed for A reaches B", async () => {
        const sendA = vi.fn(async () => ({}));
        const sendB = vi.fn(async () => ({}));
        const { rerender } = render(<AutoField record="a" label="Callsign" value="Alpha" send={sendA} />);
        const box = screen.getByRole('textbox', { name: 'Callsign' });
        fireEvent.change(box, { target: { value: 'Alpha edited' } });
        await act(async () => { rerender(<AutoField record="b" label="Callsign" value="Bravo" send={sendB} />); });
        expect(sendA).toHaveBeenCalledWith('Alpha edited', undefined);
        expect(box).toHaveValue('Bravo');
        await act(async () => { vi.advanceTimersByTime(800); });
        expect(sendB).not.toHaveBeenCalled();
        rerender(<AutoField record="b" label="Callsign" value="Bravo 2" send={sendB} />);
        expect(box).toHaveValue('Bravo 2');
    });

    it('a number typed and then the row closed (unmount, no blur) is sent; one that does not parse is not', async () => {
        const send = vi.fn(async () => ({}));
        const first = render(<AutoField record="r1" kind="number" label="Seats" value={4} integer min={1} max={20} send={send} />);
        fireEvent.change(screen.getByRole('textbox', { name: 'Seats' }), { target: { value: '6' } });
        await act(async () => { first.unmount(); });
        expect(send).toHaveBeenCalledWith(6, undefined);
        const second = render(<AutoField record="r1" kind="number" label="Seats" value={4} integer min={1} max={20} send={send} />);
        const box = screen.getByRole('textbox', { name: 'Seats' });
        fireEvent.change(box, { target: { value: '7' } });
        fireEvent.change(box, { target: { value: '7x' } });
        await act(async () => { second.unmount(); });
        expect(send).toHaveBeenCalledTimes(1);
    });

    it('an emptied number sends its none only where the field is given one, once, and not when the read is already none', async () => {
        const send = vi.fn(async () => ({}));
        const none = vi.fn(async () => ({}));
        const { rerender } = render(<AutoField record="r1" kind="number" label="Guide" value={500} min={0} send={send} sendNone={none} />);
        const box = screen.getByRole('textbox', { name: 'Guide' });
        fireEvent.change(box, { target: { value: '' } });
        expect(none).not.toHaveBeenCalled();
        await act(async () => { fireEvent.blur(box); });
        expect(none).toHaveBeenCalledTimes(1);
        rerender(<AutoField record="r1" kind="number" label="Guide" value={null} min={0} send={send} sendNone={none} />);
        await act(async () => { fireEvent.focus(box); fireEvent.blur(box); });
        expect(none).toHaveBeenCalledTimes(1);
        expect(send).not.toHaveBeenCalled();
        fireEvent.change(box, { target: { value: '700' } });
        await act(async () => { fireEvent.blur(box); });
        expect(send).toHaveBeenLastCalledWith(700, undefined);
        // Emptied again while that save's read is on its way: a correction, sent though the read still says none.
        fireEvent.change(box, { target: { value: '' } });
        await act(async () => { fireEvent.blur(box); });
        expect(none).toHaveBeenCalledTimes(2);
    });

    it('an emptied number with no such send (the default) sends nothing, left or closed', async () => {
        const send = vi.fn(async () => ({}));
        const r = render(<AutoField record="r1" kind="number" label="Seats" value={4} integer send={send} />);
        const box = screen.getByRole('textbox', { name: 'Seats' });
        fireEvent.change(box, { target: { value: '' } });
        await act(async () => { fireEvent.blur(box); });
        await act(async () => { r.unmount(); });
        expect(send).not.toHaveBeenCalled();
    });

    it('a number being typed is not replaced by a new read, parsed or not; once sent, a new read shows', async () => {
        const send = vi.fn(async () => ({}));
        const { rerender } = render(<AutoField record="r1" kind="number" label="Seats" value={4} integer send={send} />);
        const box = screen.getByRole('textbox', { name: 'Seats' });
        fireEvent.change(box, { target: { value: '6' } });
        rerender(<AutoField record="r1" kind="number" label="Seats" value={5} integer send={send} />);
        expect(box).toHaveValue('6');
        fireEvent.change(box, { target: { value: '6.5' } });
        rerender(<AutoField record="r1" kind="number" label="Seats" value={3} integer send={send} />);
        expect(box).toHaveValue('6.5');
        fireEvent.change(box, { target: { value: '8' } });
        await act(async () => { fireEvent.blur(box); });
        expect(send).toHaveBeenCalledWith(8, undefined);
        rerender(<AutoField record="r1" kind="number" label="Seats" value={9} integer send={send} />);
        expect(box).toHaveValue('9');
    });

    it("a number typed back to the read while the last save's read is on its way is sent (the correction), and the box keeps it", async () => {
        const send = vi.fn(async () => ({}));
        const { rerender } = render(<AutoField record="r1" kind="number" label="Seats" value={4} integer send={send} />);
        const box = screen.getByRole('textbox', { name: 'Seats' });
        fireEvent.change(box, { target: { value: '6' } });
        await act(async () => { fireEvent.blur(box); });
        expect(send).toHaveBeenLastCalledWith(6, undefined);
        // The save landed; its read (6) has not. Typed back to 4, the read the field still holds.
        fireEvent.change(box, { target: { value: '4' } });
        await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }); });
        expect(send.mock.calls.map((c) => (c as unknown[])[0])).toEqual([6, 4]);
        rerender(<AutoField record="r1" kind="number" label="Seats" value={6} integer send={send} />);
        rerender(<AutoField record="r1" kind="number" label="Seats" value={4} integer send={send} />);
        expect(box).toHaveValue('4');
        // Nothing changed since: the same number again sends nothing.
        await act(async () => { fireEvent.blur(box); });
        expect(send).toHaveBeenCalledTimes(2);
    });

    it('a box only focused and left sends nothing once the read has moved on from the last number sent; typed to the read, nothing either', async () => {
        const send = vi.fn(async () => ({}));
        const field = (value: number) => <AutoField record="r1" kind="number" label="Seats" value={value} integer send={send} />;
        const { rerender } = render(field(4));
        const box = screen.getByRole('textbox', { name: 'Seats' });
        const sent = () => send.mock.calls.map((c) => (c as unknown[])[0]);
        fireEvent.change(box, { target: { value: '6' } });
        await act(async () => { fireEvent.blur(box); });
        rerender(field(6)); // its own read
        rerender(field(9)); // a colleague's change
        expect(box).toHaveValue('9');
        await act(async () => { fireEvent.focus(box); fireEvent.blur(box); });
        expect(sent()).toEqual([6]);
        // Its own read has come: the number typed to the read shown is the server's, not a correction.
        fireEvent.change(box, { target: { value: '' } });
        fireEvent.change(box, { target: { value: '9' } });
        await act(async () => { fireEvent.blur(box); });
        expect(sent()).toEqual([6]);
        // Its own read never seen (a colleague's change came in the same re-read): focused and left, still nothing.
        fireEvent.change(box, { target: { value: '12' } });
        await act(async () => { fireEvent.blur(box); });
        rerender(field(15));
        expect(box).toHaveValue('15');
        await act(async () => { fireEvent.focus(box); fireEvent.blur(box); });
        expect(sent()).toEqual([6, 12]);
    });
});

describe('usePendingAct', () => {
    /** A screen: its slice, a fetchDataSubset that keeps the real one's 2 s dedupe, and the hook over both. */
    function useScreen(send: (a: string, p: Record<string, unknown>) => Promise<unknown>, reads: { count: number; last: number }) {
        const [slice, setSlice] = useState(() => ({ status: 'open', n: 0 }));
        const fetchDataSubset = useCallback((_subset: string, options?: { force?: boolean }) => {
            const now = Date.now();
            if (!options?.force && now - reads.last < 2000) return Promise.resolve();
            reads.last = now;
            reads.count += 1;
            const n = reads.count;
            return Promise.resolve().then(() => setSlice({ status: 'closed', n }));
        }, [reads]);
        const pa = usePendingAct<string>({ slice, send, fetchDataSubset });
        return { slice, setSlice, fetchDataSubset, pa };
    }

    it('an act inside 2 s of the slice\'s last read sends a forced read, and that read drops the paint', async () => {
        const reads = { count: 0, last: -Infinity };
        const send = vi.fn(async () => ({}));
        const { result } = renderHook(() => useScreen(send, reads));
        await act(async () => { await result.current.fetchDataSubset('requests'); });
        expect(reads.count).toBe(1);
        let out: unknown;
        await act(async () => { out = await result.current.pa.act({ key: 'r1', paint: 'closed', action: 'request:close', payload: { id: 'r1' }, reconcile: { subset: 'requests' } }); });
        await flushMicrotasks();
        expect(out).toEqual({ ok: true, value: {} });
        expect(reads.count).toBe(2);
        expect(result.current.pa.pending.size).toBe(0);
        expect(result.current.pa.shown('r1', result.current.slice.status)).toBe('closed');
    });

    it('a reconcile that resolves with the slice unchanged keeps the paint', async () => {
        const send = vi.fn(async () => ({}));
        const reconcile = vi.fn(async () => undefined);
        const { result } = renderHook(() => useScreen(send, { count: 0, last: -Infinity }));
        await act(async () => { await result.current.pa.act({ key: 'r1', paint: 'closed', action: 'request:close', payload: {}, reconcile }); });
        await flushMicrotasks();
        expect(reconcile).toHaveBeenCalledTimes(1);
        expect(result.current.pa.shown('r1', result.current.slice.status)).toBe('closed');
        expect(result.current.slice.status).toBe('open');
    });

    it('the next slice drops it, but a slice that lands while the write is out does not', async () => {
        const write = deferred();
        const other = deferred();
        const send = vi.fn().mockReturnValueOnce(write.promise).mockReturnValueOnce(other.promise);
        const { result } = renderHook(() => useScreen(send, { count: 0, last: -Infinity }));
        let done!: Promise<unknown>;
        act(() => {
            done = result.current.pa.act({ key: 'r1', paint: 'closed', action: 'request:close', payload: {}, reconcile: () => undefined });
            void result.current.pa.act({ key: 'r2', paint: 'closed', action: 'request:close', payload: {}, reconcile: () => undefined });
        });
        expect(result.current.pa.shown('r1', 'open')).toBe('closed');
        act(() => { result.current.setSlice({ status: 'open', n: 9 }); });
        expect(result.current.pa.shown('r1', 'open')).toBe('closed');
        await act(async () => { write.resolve({}); await done; });
        expect(result.current.pa.shown('r1', 'open')).toBe('closed');
        act(() => { result.current.setSlice({ status: 'closed', n: 10 }); });
        expect(result.current.pa.shown('r1', 'open')).toBe('open');
        // r2's write is still out: the same new slice leaves its paint.
        expect(result.current.pa.shown('r2', 'open')).toBe('closed');
    });

    describe('settlesOn: read (a slice other rows\' reads land too)', () => {
        function useRows(send: (a: string, p: Record<string, unknown>) => Promise<unknown>) {
            const [slice, setSlice] = useState(() => ({ n: 0 }));
            return { setSlice, pa: usePendingAct<string>({ slice, send, settlesOn: 'read' }) };
        }
        const press = (r: { current: ReturnType<typeof useRows> }, key: string, paint: string, reconcile: () => unknown) =>
            act(async () => { await r.current.pa.act({ key, paint, action: 'operation:set_intent', payload: { key }, reconcile }); });

        it('another row\'s read landing first leaves the paint; its own read takes it', async () => {
            const read = deferred();
            const { result } = renderHook(() => useRows(vi.fn(async () => ({}))));
            await press(result, 'heron', 'in', () => read.promise);
            act(() => { result.current.setSlice({ n: 1 }); });
            expect(result.current.pa.shown('heron', 'none')).toBe('in');
            act(() => { result.current.setSlice({ n: 2 }); });
            expect(result.current.pa.shown('heron', 'none')).toBe('in');
            // Landed, then resolved, in one batch.
            await act(async () => { result.current.setSlice({ n: 3 }); read.resolve({}); await Promise.resolve(); await Promise.resolve(); });
            expect(result.current.pa.pending.size).toBe(0);
        });

        it('landed and drawn before the read resolves: the paint goes when it does', async () => {
            const read = deferred();
            const { result } = renderHook(() => useRows(vi.fn(async () => ({}))));
            await press(result, 'heron', 'in', () => read.promise);
            act(() => { result.current.setSlice({ n: 1 }); });
            expect(result.current.pa.pending.size).toBe(1);
            await act(async () => { read.resolve({}); await Promise.resolve(); });
            expect(result.current.pa.pending.size).toBe(0);
        });

        it('a read that resolved, or failed, with nothing landed keeps the paint until the next slice', async () => {
            const read = deferred();
            const { result } = renderHook(() => useRows(vi.fn(async () => ({}))));
            await press(result, 'heron', 'in', () => read.promise);
            await act(async () => { read.reject(new Error('No.')); await Promise.resolve(); });
            expect(result.current.pa.shown('heron', 'none')).toBe('in');
            act(() => { result.current.setSlice({ n: 1 }); });
            expect(result.current.pa.pending.size).toBe(0);
        });

        it('the read of one act never takes the paint of a later act on its key', async () => {
            const first = deferred();
            const second = deferred();
            const { result } = renderHook(() => useRows(vi.fn(async () => ({}))));
            await press(result, 'heron', 'in', () => first.promise);
            await press(result, 'heron', 'maybe', () => second.promise);
            await act(async () => { result.current.setSlice({ n: 1 }); first.resolve({}); await Promise.resolve(); });
            expect(result.current.pa.shown('heron', 'none')).toBe('maybe');
            await act(async () => { result.current.setSlice({ n: 2 }); second.resolve({}); await Promise.resolve(); });
            expect(result.current.pa.pending.size).toBe(0);
        });
    });

    it('a refusal takes the paint back, reads again and returns the server\'s words for the row', async () => {
        const send = vi.fn(async () => { throw new Error('That request is already closed.'); });
        const reconcile = vi.fn();
        const { result } = renderHook(() => useScreen(send, { count: 0, last: -Infinity }));
        let out: unknown;
        await act(async () => { out = await result.current.pa.act({ key: 'r1', paint: 'closed', action: 'request:close', payload: {}, reconcile }); });
        expect(out).toEqual({ ok: false, words: 'That request is already closed.' });
        expect(result.current.pa.shown('r1', 'open')).toBe('open');
        expect(result.current.pa.refusals.get('r1')).toBe('That request is already closed.');
        expect(reconcile).toHaveBeenCalledTimes(1);
    });

    it('a second act on the same key waits for the first; another key does not', async () => {
        const first = deferred();
        const send = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue({});
        const { result } = renderHook(() => useScreen(send, { count: 0, last: -Infinity }));
        let a!: Promise<unknown>;
        let b!: Promise<unknown>;
        act(() => {
            a = result.current.pa.act({ key: 'r1', paint: 'held', action: 'request:hold', payload: {}, reconcile: () => undefined });
            b = result.current.pa.act({ key: 'r1', paint: 'closed', action: 'request:close', payload: {}, reconcile: () => undefined });
        });
        await flushMicrotasks();
        expect(send).toHaveBeenCalledTimes(1);
        expect(result.current.pa.shown('r1', 'open')).toBe('closed');
        await act(async () => { void result.current.pa.act({ key: 'r2', paint: 'closed', action: 'request:close', payload: {}, reconcile: () => undefined }); });
        expect(send).toHaveBeenCalledTimes(2);
        await act(async () => { first.resolve({}); await a; await b; });
        expect(send).toHaveBeenCalledTimes(3);
        expect(send.mock.calls.map((c) => c[0])).toEqual(['request:hold', 'request:close', 'request:close']);
    });
});

describe('InlineAsk', () => {
    it('asks in the row with its consequence; Keep it has the focus; Yes answers, Keep it and Esc keep', () => {
        const onConfirm = vi.fn();
        const onKeep = vi.fn();
        render(<InlineAsk consequence="Its bookings are cancelled." onConfirm={onConfirm} onKeep={onKeep} />);
        const ask = screen.getByRole('group', { name: 'Delete it?' });
        expect(ask).toHaveTextContent('Its bookings are cancelled.');
        expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Keep it' }));
        // Esc keeps, and its default is prevented: never also a close request for a dialog the row sits in.
        expect(fireEvent.keyDown(ask, { key: 'Escape' })).toBe(false);
        expect(onKeep).toHaveBeenCalledTimes(1);
        fireEvent.click(screen.getByRole('button', { name: 'Keep it' }));
        expect(onKeep).toHaveBeenCalledTimes(2);
        fireEvent.click(screen.getByRole('button', { name: 'Yes' }));
        expect(onConfirm).toHaveBeenCalledTimes(1);
    });

    it('while the act runs nothing else answers, and a refusal is said in the row', () => {
        const onConfirm = vi.fn();
        const onKeep = vi.fn();
        render(<InlineAsk busy refusal="It has open bookings." onConfirm={onConfirm} onKeep={onKeep} />);
        fireEvent.keyDown(screen.getByRole('group', { name: 'Delete it?' }), { key: 'Escape' });
        fireEvent.click(screen.getByRole('button', { name: 'Keep it' }));
        fireEvent.click(screen.getByRole('button', { name: 'Yes' }));
        expect(onKeep).not.toHaveBeenCalled();
        expect(onConfirm).not.toHaveBeenCalled();
        expect(screen.getByRole('alert')).toHaveTextContent('It has open bookings.');
    });
});
