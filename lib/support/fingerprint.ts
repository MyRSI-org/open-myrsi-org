// A report's fingerprint, "same screen, same console signature". The platform groups faults by it and the filing writer reads
// it for the double press: the same member, kind and fingerprint inside 60 s, and the same words where it cannot tell two
// things apart (lib/db/support/file.ts isSameThing), adds a witness, never a second row. Import-free. Computed on the server
// from the envelope AS STORED, so a line the reporter struck (the screen, the console) is in no part of it: a hash of a struck
// line would carry what they chose not to send.
import type { SupportEnvelope } from './envelope.js';
import type { SupportKind } from './vocabulary.js';

/**
 * The console signature: the newest error, with its numbers, ids and spacing taken out, so two members hitting one fault in
 * different records read the same.
 */
export function consoleSignature(lines: readonly string[] | null): string {
    const newest = lines && lines.length > 0 ? lines[lines.length - 1] : '';
    return newest.toLowerCase().replace(/\[(?:id|number|token|email|link|removed)\]/g, '#').replace(/\d+/g, '#').replace(/\s+/g, ' ').trim().slice(0, 160);
}

/** 64 bits from two 32-bit lanes (cyrb53's mixing, both halves kept): a grouping key, not a secret. */
function hash64(text: string): string {
    let h1 = 0xdeadbeef;
    let h2 = 0x41c6ce57;
    for (let i = 0; i < text.length; i++) {
        const ch = text.charCodeAt(i);
        h1 = Math.imul(h1 ^ ch, 2654435761);
        h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}

/** `bug:` or `ask:` and 16 hex characters (within 046's 128). The screen and the signature as stored, nothing struck. */
export function supportFingerprint(kind: Extract<SupportKind, 'bug' | 'ask'>, envelope: SupportEnvelope): string {
    const screen = envelope.screen?.view ?? '';
    return `${kind}:${hash64(`${kind}\n${screen}\n${consoleSignature(envelope.console)}`)}`;
}
