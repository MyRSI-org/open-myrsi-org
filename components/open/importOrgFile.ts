// An org's export, cut into its parts as it is read. Never the whole file at once: what is held is one part and the piece read last.
import { PARTS_AT_ONCE } from '../../lib/orgImport/state';

/** A part as the server takes it, and how far into the file it reaches. An empty seal: text that no seal follows. */
export interface FilePart { text: string; seal: string; to: number }

/** How lib/exportSeal.ts begins a seal line. */
const SEAL_LINE = '{"kind":"seal",';
/** No part is longer (PART_HARD_MAX_BYTES there): from here on it is another kind of file. */
const LONGEST_PART = 3_100_000;
/** Enough of an unsealed text for the server to say what is wrong with it. */
const TASTE = 1_000;

export async function* partsIn(file: Pick<Blob, 'stream'>): AsyncGenerator<FilePart> {
    const reader = file.stream().getReader();
    // The mark at the start of a file some editor has saved again is text like any other: the seal has to see it.
    const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
    let text = '', line = 0, looked = 0, read = 0, none = true;
    try {
        for (let done = false; !done && text.length <= LONGEST_PART; ) {
            const next = await reader.read();
            done = next.done;
            read += next.value?.byteLength ?? 0;
            text += next.value ? decoder.decode(next.value, { stream: true }) : decoder.decode();
            for (let end = text.indexOf('\n', looked); end !== -1; end = text.indexOf('\n', looked)) {
                if (text.startsWith(SEAL_LINE, line)) {
                    none = false;
                    yield { text: text.slice(0, line), seal: text.slice(line, end), to: read - (text.length - end - 1) };
                    text = text.slice(end + 1);
                    line = looked = 0;
                } else line = looked = end + 1;
            }
            looked = text.length;
        }
        if (text !== '' || none) yield { text: text.slice(0, TASTE), seal: '', to: read };
    } finally {
        void reader.cancel().catch(() => undefined);
    }
}

/** What one request carries at most, as it goes over the wire: well under the 10 MB the server holds for it. */
const REQUEST_BYTES = 6_000_000;
const wireBytes = (p: FilePart): number => new Blob([JSON.stringify(p.text)]).size + p.seal.length;

/** The parts, as many together as fit one request. */
export async function* requestsOf(file: Pick<Blob, 'stream'>): AsyncGenerator<FilePart[]> {
    let held: FilePart[] = [], bytes = 0;
    for await (const part of partsIn(file)) {
        const more = wireBytes(part);
        if (held.length > 0 && (held.length === PARTS_AT_ONCE || bytes + more > REQUEST_BYTES)) {
            yield held;
            held = [];
            bytes = 0;
        }
        held.push(part);
        bytes += more;
    }
    if (held.length > 0) yield held;
}
