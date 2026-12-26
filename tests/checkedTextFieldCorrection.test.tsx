import React, { useState } from 'react';
import { it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import CheckedTextField, { type TextCheck } from '../components/shared/CheckedTextField';
import AutoField from '../components/shared/ui/surface/AutoField';

// =============================================================================
// A field typed back to the value as last READ, while the save of another value is in flight (or has landed and its read
// has not), is the correction and is sent. Dropped, the server kept the typo and the read then put it back in the box
// under "Saved just now". CheckedTextField behaves as the kit's AutoField under the same sequence.
// =============================================================================

const check: TextCheck = (t) => ({ value: t.trim(), problem: t.trim() ? null : 'Name it.' });

function deferred() {
    let resolve!: (v: unknown) => void;
    const promise = new Promise((res) => { resolve = res; });
    return { promise, resolve };
}

afterEach(() => { cleanup(); vi.useRealTimers(); });

const server = { value: 'Alpha' };

function Harness({ kit, send }: { kit: boolean; send: (v: string) => Promise<unknown> }) {
    // The server's copy, read back only when the test says so.
    const [value, setValue] = useState('Alpha');
    return (
        <>
            {kit
                ? <AutoField label="Name" record={1} value={value} send={(v) => send(v)} />
                : <CheckedTextField id="n" label="Name" record={1} value={value} check={check} send={send} />}
            <button type="button" onClick={() => setValue(server.value)}>read</button>
        </>
    );
}

for (const kit of [false, true]) {
    it(`${kit ? 'AutoField (the kit)' : 'CheckedTextField'}: a typo saved, then corrected back to the read value, is not lost`, async () => {
        vi.useFakeTimers();
        server.value = 'Alpha';
        const writes: ReturnType<typeof deferred>[] = [];
        const send = vi.fn((v: string) => { const d = deferred(); writes.push(d); return d.promise.then(() => { server.value = v; }); });
        render(<Harness kit={kit} send={send} />);
        const box = screen.getByRole('textbox') as HTMLInputElement;
        fireEvent.change(box, { target: { value: 'Alphax' } });
        await act(async () => { vi.advanceTimersByTime(900); });
        expect(send).toHaveBeenCalledTimes(1);
        expect(send).toHaveBeenLastCalledWith('Alphax');
        // The typo is noticed while it saves: the x is deleted.
        fireEvent.change(box, { target: { value: 'Alpha' } });
        await act(async () => { vi.advanceTimersByTime(900); });
        await act(async () => { writes[0].resolve(undefined); await Promise.resolve(); });
        await act(async () => { vi.advanceTimersByTime(900); });
        for (const d of writes.slice(1)) await act(async () => { d.resolve(undefined); await Promise.resolve(); });
        // The read after the saves lands.
        fireEvent.click(screen.getByRole('button', { name: 'read' }));
        await act(async () => { vi.advanceTimersByTime(900); });
        expect(send).toHaveBeenLastCalledWith('Alpha');
        expect({ server: server.value, box: box.value }).toEqual({ server: 'Alpha', box: 'Alpha' });
    });
}

it('CheckedTextField: a value that fails its check is never sent, and the next one that passes is', async () => {
    vi.useFakeTimers();
    const send = vi.fn(async () => undefined);
    render(<CheckedTextField id="n" label="Name" record={1} value="Alpha" check={check} send={send} />);
    const box = screen.getByRole('textbox') as HTMLInputElement;
    fireEvent.change(box, { target: { value: '  ' } });
    await act(async () => { vi.advanceTimersByTime(900); });
    expect(send).not.toHaveBeenCalled();
    expect(screen.getByText('Name it.')).toBeInTheDocument();
    fireEvent.change(box, { target: { value: 'Alpha' } });
    await act(async () => { vi.advanceTimersByTime(900); });
    expect(send).toHaveBeenCalledWith('Alpha');
});
