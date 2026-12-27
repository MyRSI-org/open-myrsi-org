// The export as the browser cuts and sends it: the same parts the server's own code finds, never much of the file at once, and an upload
// that goes on by itself after a lost connection.
import { generateKeyPairSync } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHAIN_START, chainAfter, checkExport, partsOf, sealPart } from '../lib/exportSeal';
import { partsIn, requestsOf, type FilePart } from '../components/open/importOrgFile';
import { onUpload, sendFile, stopUpload, uploadNow } from '../components/open/importOrgSend';

const ID = '11111111-2222-4333-8444-555555555555';
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const header = { kind: 'header', version: 2, sealed: true, exportId: ID, sourceApp: 'myrsi.org', exportedAt: '2026-12-27T00:00:00Z', sourceOrg: { name: 'The Paper Fleet' }, tableOrder: ['users'] };
function sealed(rows: string[][]): string {
    const texts = [['header', `${JSON.stringify(header)}\n`], ...rows.map((r) => ['users', r.map((v) => `${JSON.stringify({ kind: 'row', t: 'users', r: { v } })}\n`).join('')]), ['end', `${JSON.stringify({ kind: 'end', leftOut: { rows: {}, picturesRefused: 0, picturesMissing: 0 } })}\n`]];
    let after = CHAIN_START, file = '';
    texts.forEach(([table, text], n) => {
        const place = { exportId: ID, n, table, after, last: n === texts.length - 1 };
        file += sealPart(privateKey, place, text);
        after = chainAfter(place, text);
    });
    return file;
}
/** Read in pieces of this many bytes; `out` counts what was handed out. */
function inPieces(text: string, piece: number, out = { bytes: 0 }): Pick<Blob, 'stream'> {
    const bytes = new TextEncoder().encode(text);
    let at = 0;
    return { stream: () => new ReadableStream<Uint8Array<ArrayBuffer>>({ pull(c) { if (at >= bytes.length) { c.close(); return; } const next = bytes.slice(at, at + piece); at += next.length; out.bytes += next.length; c.enqueue(next); } }, { highWaterMark: 0 }) };
}
const all = async (file: Pick<Blob, 'stream'>): Promise<FilePart[]> => { const out: FilePart[] = []; for await (const p of partsIn(file)) out.push(p); return out; };

describe('the file in its parts', () => {
    const file = sealed([['Mara', 'Ünï 🚀 "quoted" \\ {"kind":"seal",'], ['Zoë\nsecond line'], ['x'.repeat(5_000)]]);
    it.each([1, 3, 64, 1_000_000])('cut like the server cuts it, read %i bytes at a time', async (piece) => {
        expect(checkExport(file, [publicKey]).ok).toBe(true);
        const parts = await all(inPieces(file, piece));
        expect(parts.map(({ text, seal }) => ({ text, seal }))).toEqual([...partsOf(file)]);
        expect(parts.at(-1)?.to).toBe(new TextEncoder().encode(file).length);
    });
    it('a mark put in front by an editor is not taken away in silence', async () => {
        expect((await all(inPieces(`\uFEFF${file}`, 100)))[0].text.startsWith('\uFEFF')).toBe(true);
    });
    it('another kind of file is given up early, with a taste of it and no seal', async () => {
        const out = { bytes: 0 };
        const parts = await all(inPieces('x'.repeat(12_000_000), 500_000, out));
        expect(parts).toHaveLength(1);
        expect(parts[0].seal).toBe('');
        expect(parts[0].text.length).toBeLessThanOrEqual(1_000);
        expect(out.bytes).toBeLessThan(5_000_000);
        expect(await all(inPieces('', 10))).toEqual([{ text: '', seal: '', to: 0 }]);
    });
    it('a request holds at most 40 parts and 6 MB, and no more of the file is read than it needs', async () => {
        const many = sealed(Array.from({ length: 60 }, () => ['a']));
        const sizes: number[] = [];
        for await (const r of requestsOf(inPieces(many, 100))) sizes.push(r.length);
        expect(sizes).toEqual([40, 22]);
        const big = sealed(Array.from({ length: 9 }, () => ['"'.repeat(450_000)])), out = { bytes: 0 };
        for await (const r of requestsOf(inPieces(big, 65_536, out))) {
            expect(JSON.stringify(r.map((p) => p.text)).length).toBeLessThan(6_100_000);
            expect(out.bytes).toBeLessThan(5_000_000);
            break;
        }
    });
});

describe('the upload', () => {
    const text = sealed(Array.from({ length: 50 }, (_, i) => [`m${i}`]));
    const file = (t = text): File => Object.assign(inPieces(t, 500), { name: 'org-export.ndjson', size: t.length }) as unknown as File;
    const org = { name: 'The Paper Fleet', address: 'paper-fleet.myrsi.org', createdAt: null, exportedAt: '2026-12-27T00:00:00Z', members: 3 };
    /** The server: takes parts in order, whole with the last. */
    const server = (say: (go: number) => unknown = () => null) => {
        let go = 0, seen = 0;
        return vi.fn(async (action: string, p: { parts?: { text: string; seal: string }[]; after?: string | null }) => {
            if (action === 'admin:import_check') return { busy: 'checking' };
            go += 1;
            const e = say(go);
            if (e) throw e;
            seen += p.parts?.length ?? 0;
            return { after: `at ${seen}`, parts: seen, whole: seen === 52, exportId: ID, org: p.after === null ? org : null };
        });
    };
    const refusal = (status: number | undefined, message: string) => Object.assign(new Error(message), { status });
    beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
    afterEach(() => { stopUpload(); vi.useRealTimers(); });
    const settle = async (p: Promise<void>) => { let over = false; void p.then(() => { over = true; }); for (let i = 0; i < 400 && !over; i += 1) await vi.advanceTimersByTimeAsync(1_000); expect(over).toBe(true); };

    it('sends from the start, each request after the last answer, then has it checked', async () => {
        const call = server(), shown: string[] = [];
        const off = onUpload(() => { const n = uploadNow().now; shown.push(n === null ? 'over' : `${n.is} ${n.org?.name ?? ''}`); });
        await settle(sendFile(file(), call));
        off();
        expect(call.mock.calls.map(([a, p]) => [a, p.after])).toEqual([['admin:import_part', null], ['admin:import_part', 'at 40'], ['admin:import_check', undefined]]);
        expect(shown[0]).toBe('sending ');
        expect(shown).toContain('checking The Paper Fleet');
        expect(shown.at(-1)).toBe('over');
        expect(uploadNow().failed).toBeNull();
    });
    it('a lost connection, a proxy and a limit: the very same request again, for as long as it takes', async () => {
        const call = server((go) => (go < 12 ? [refusal(undefined, 'Failed to fetch'), refusal(502, 'RPC action admin:import_part failed: HTTP 502'), refusal(429, 'Slow down')][go % 3] : null));
        let waited = false;
        const off = onUpload(() => { waited ||= uploadNow().now?.is === 'waiting'; });
        await settle(sendFile(file(), call));
        off();
        expect(waited).toBe(true);
        expect(uploadNow().failed).toBeNull();
        expect(call.mock.calls[0][1]).toEqual(call.mock.calls[11][1]);
    });
    it('a refusal ends it with the words of the server, a store that stays silent after some tries', async () => {
        const no = server(() => refusal(409, 'This file has no seal.'));
        await settle(sendFile(file(), no));
        expect(no).toHaveBeenCalledOnce();
        expect(uploadNow()).toMatchObject({ now: null, failed: 'This file has no seal.' });
        const silent = server(() => refusal(503, 'A picture could not be stored. Try again.'));
        await settle(sendFile(file(), silent));
        expect(silent).toHaveBeenCalledTimes(6);
        expect(uploadNow().failed).toBe('A picture could not be stored. Try again.');
        await settle(sendFile(file(), server(() => refusal(413, 'RPC action admin:import_part failed: HTTP 413'))));
        expect(uploadNow().failed).toMatch(/proxy in front of the server.*12 MB/);
    });
    it('a file that ends early: the server is told, so that it says so, and nothing is checked', async () => {
        const cut = text.slice(0, text.lastIndexOf('{"kind":"end"'));
        const call = server((go) => (go === 3 ? refusal(409, 'cut off') : null));
        await settle(sendFile(file(cut), call));
        expect(call.mock.calls.at(-1)?.[1].parts).toEqual([{ text: '\n', seal: '' }]);
        expect(uploadNow().failed).toBe('cut off');
    });
    it('a file that cannot be read any more says so', async () => {
        const gone = { name: 'x', size: 9, stream: () => new ReadableStream({ pull() { throw new Error('NotReadableError'); } }) } as unknown as File;
        await settle(sendFile(gone, server()));
        expect(uploadNow().failed).toBe("Couldn't read the file. Choose it again.");
    });
    it('Cancel stops it, and so does another file', async () => {
        const call = server(() => refusal(undefined, 'Failed to fetch'));
        const p = sendFile(file(), call);
        await vi.advanceTimersByTimeAsync(500);
        const before = uploadNow().ended;
        stopUpload();
        await settle(p);
        const sent = call.mock.calls.length;
        await vi.advanceTimersByTimeAsync(60_000);
        expect(call).toHaveBeenCalledTimes(sent);
        expect(uploadNow()).toEqual({ now: null, failed: null, ended: before + 1 });
    });
});
