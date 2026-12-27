// The seal on an org's export. SHARED: the open edition carries this file byte for byte, so the text that is signed at
// myrsi.org and the text that is checked on a self-hosted server are the same code. It imports node:crypto and nothing
// else, and it is for the server alone: the browser writes and sends the text as it comes.
//
// The file is NDJSON. It is a chain of PARTS. A part is its lines (its TEXT, every line ended by one "\n") and then one
// seal line:
//
//   {"kind":"seal","n":3,"t":"users","last":false,"sig":"<base64url>"}
//
// What is signed is not the part but the sealed text below: which export, which part, which table, the part before it,
// whether it is the last, and the length and SHA-256 of the part's text. So a changed byte, and a part left out, doubled,
// swapped, cut off or taken from another export all fail.
import { createHash, createPrivateKey, createPublicKey, sign, verify, type KeyObject } from 'node:crypto';

/** The first line of every sealed text: this seal, and nothing else signed with the same key, is an export's. */
export const EXPORT_SEAL_DOMAIN = 'myrsi.org org export seal v1';
export const EXPORT_VERSION = 2;

/** The names a part has beside the exported tables. */
export const HEADER_PART = 'header';
export const PICTURES_PART = 'pictures';
export const END_PART = 'end';

/** The text of a part of records, in UTF-8 bytes. One record too long for it is a part of its own, up to the hard limit. */
export const PART_MAX_BYTES = 1_000_000;
/** No part's text is longer: one record alone, or one picture (at most 750 KiB, as base64). */
export const PART_HARD_MAX_BYTES = 3_000_000;
export const PICTURE_MAX_BYTES = 750 * 1024;

/** What a record says in place of an address, for a picture that is in the file: this and the picture's name. */
export const PICTURE_REF_PREFIX = 'myrsi-picture:';
/** A picture's name: one folder, then the name myrsi.org gave the upload. Nothing a person typed fits it by accident. */
export const PICTURE_NAME_RE = /^[a-z][a-z-]{0,31}\/(?:[1-9][0-9]{0,15}-)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.webp$/;

export interface ExportHeader {
    kind: 'header';
    version: number;
    /** False when the server that made it had no key: such a copy has no seal lines and no server takes it. */
    sealed: boolean;
    /** This export's own id, in every seal. */
    exportId: string;
    sourceApp: 'myrsi.org';
    exportedAt: string;
    sourceOrg: {
        id: string;
        slug: string;
        /** The org's web address, `long-range-patrol.myrsi.org`. */
        address: string;
        name: string;
        createdAt: string | null;
        /** Members when it was exported (clients and deleted accounts are not members). */
        members: number;
        features: Record<string, boolean>;
    };
    /** The order the tables come in: what is named comes before what names it. */
    tableOrder: string[];
}
export interface ExportRowLine { kind: 'row'; t: string; r: Record<string, unknown> }
export interface ExportPictureLine { kind: 'picture'; name: string; type: 'image/webp'; data: string }
/** The last part. It counts what was left out for a reason that may be said, never what may not be. */
export interface ExportEndLine {
    kind: 'end';
    leftOut: {
        /** Records left out, by table. */
        rows: Record<string, number>;
        /** Places emptied: the address named no picture this org may take along. */
        picturesRefused: number;
        /** Pictures named by a record whose file was gone or damaged. */
        picturesMissing: number;
    };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PART_NAME_RE = /^[a-z][a-z0-9_]{0,62}$/;
const LINK_RE = /^[0-9a-f]{64}$/;
const SIG_RE = /^[A-Za-z0-9_-]{86}$/;
/** What the header's part follows. */
export const CHAIN_START = '0'.repeat(64);

/** Whether the text is one UTF-8 can hold: a lone half of a character is written as another, so two texts would have one seal. */
const wellFormed = (text: string): boolean => !/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(text);

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/** Where a part stands: which export, which part (the header is 0), what it carries, what it follows, whether it is the last. */
export interface PartPlace { exportId: string; n: number; table: string; after: string; last: boolean }

/** The exact text that is signed for a part. Every line ends in "\n", the last one too. */
export function sealedText(place: PartPlace, text: string): string {
    if (!UUID_RE.test(place.exportId) || !Number.isSafeInteger(place.n) || place.n < 0 || !PART_NAME_RE.test(place.table) || !LINK_RE.test(place.after)) {
        throw new Error('A part of an export was given no place.');
    }
    return `${EXPORT_SEAL_DOMAIN}\n`
        + `export:${place.exportId}\n`
        + `part:${place.n}\n`
        + `table:${place.table}\n`
        + `after:${place.after}\n`
        + `last:${place.last ? 1 : 0}\n`
        + `bytes:${Buffer.byteLength(text, 'utf8')}\n`
        + `sha256:${sha256(text)}\n`;
}

/** What the next part follows: the SHA-256 of this part's sealed text. */
export const chainAfter = (place: PartPlace, text: string): string => sha256(sealedText(place, text));

/** An Ed25519 private key from base64 of its PKCS#8 DER; null for anything else. Says nothing of what it was given. */
export function readSealPrivateKey(raw: string): KeyObject | null {
    return readKey(raw, (der) => createPrivateKey({ key: der, format: 'der', type: 'pkcs8' }));
}
/** An Ed25519 public key from base64 of its SPKI DER; null for anything else. */
export function readSealPublicKey(raw: string): KeyObject | null {
    return readKey(raw, (der) => createPublicKey({ key: der, format: 'der', type: 'spki' }));
}
function readKey(raw: string, read: (der: Buffer) => KeyObject): KeyObject | null {
    const text = raw.trim();
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(text)) return null;
    try {
        const key = read(Buffer.from(text, 'base64'));
        return key.asymmetricKeyType === 'ed25519' ? key : null;
    } catch {
        return null;
    }
}

const sealLineOf = (n: number, table: string, last: boolean, sig: string): string =>
    JSON.stringify({ kind: 'seal', n, t: table, last, sig });

/** A part as it goes into the file: its text, then its seal line. */
export function sealPart(key: KeyObject, place: PartPlace, text: string): string {
    if (text.length === 0 || !text.endsWith('\n')) throw new Error('A part of an export must end its last line.');
    if (!wellFormed(text)) throw new Error('A part of an export must be whole text.');
    const sig = sign(null, Buffer.from(sealedText(place, text), 'utf8'), key).toString('base64url');
    return `${text}${sealLineOf(place.n, place.table, place.last, sig)}\n`;
}

/** A part as it is read back: its text, and its seal line without the line end. */
export interface ExportPart { text: string; seal: string }

/** How far a file has been checked. Plain values, so it can be kept between two requests. */
export interface SealProgress { exportId: string; n: number; after: string; ended: boolean }

/**
 * Why a file is refused: `unsealed` it has no seal (an older or an unsealed copy); `newer` a version this code does not know;
 * `order` a part is missing, doubled, swapped or follows the last one; `changed` the seal does not fit (another key, another
 * export, or a changed byte); `cut_off` the last part is not there.
 */
export type SealRefusal = 'unsealed' | 'newer' | 'order' | 'changed' | 'cut_off';
export type SealResult = { ok: true; progress: SealProgress; table: string } | { ok: false; why: SealRefusal };

interface SealLine { n: number; t: string; last: boolean; sig: string }
function readSealLine(line: string): SealLine | null {
    let v: unknown;
    try { v = JSON.parse(line); } catch { return null; }
    if (v === null || typeof v !== 'object') return null;
    const s = v as Record<string, unknown>;
    if (typeof s.n !== 'number' || typeof s.t !== 'string' || typeof s.last !== 'boolean' || typeof s.sig !== 'string' || !SIG_RE.test(s.sig)) return null;
    // One way to write it: a seal line is what sealPart writes, to the byte.
    // The last character of a signature carries bits that are thrown away: only the spelling that wrote them is taken.
    if (Buffer.from(s.sig, 'base64url').toString('base64url') !== s.sig) return null;
    return sealLineOf(s.n, s.t, s.last, s.sig) === line ? { n: s.n, t: s.t, last: s.last, sig: s.sig } : null;
}

/** The header of a part's text when that is what it is: one line of kind header; else null. Checks its shape, never its seal. */
export function readHeaderText(text: string): ExportHeader | null {
    if (!text.endsWith('\n') || text.indexOf('\n') !== text.length - 1) return null;
    let v: unknown;
    try { v = JSON.parse(text); } catch { return null; }
    if (v === null || typeof v !== 'object' || (v as { kind?: unknown }).kind !== 'header') return null;
    return v as ExportHeader;
}

/**
 * Checks the next part of a file: `progress` is null for the first and what the last call answered after that. The keys are
 * the public halves it may be sealed with. Nothing of a part may be used before this has said yes, nor of a file before its
 * last part has (`progress.ended`).
 */
export function checkPart(progress: SealProgress | null, part: ExportPart, publicKeys: readonly KeyObject[]): SealResult {
    if (!wellFormed(part.text)) return { ok: false, why: 'changed' };
    let exportId: string;
    if (progress === null) {
        const header = readHeaderText(part.text);
        if (header === null) return { ok: false, why: 'unsealed' };
        if (typeof header.version === 'number' && header.version > EXPORT_VERSION) return { ok: false, why: 'newer' };
        if (header.version !== EXPORT_VERSION || header.sealed !== true || typeof header.exportId !== 'string' || !UUID_RE.test(header.exportId)) return { ok: false, why: 'unsealed' };
        exportId = header.exportId;
    } else {
        if (progress.ended) return { ok: false, why: 'order' };
        exportId = progress.exportId;
    }
    if (Buffer.byteLength(part.text, 'utf8') > PART_HARD_MAX_BYTES || !part.text.endsWith('\n')) return { ok: false, why: 'changed' };
    const seal = readSealLine(part.seal);
    if (seal === null) return { ok: false, why: progress === null ? 'unsealed' : 'changed' };
    const n = progress === null ? 0 : progress.n + 1;
    if (seal.n !== n) return { ok: false, why: 'order' };
    if (!PART_NAME_RE.test(seal.t) || (n === 0) !== (seal.t === HEADER_PART) || seal.last !== (seal.t === END_PART)) return { ok: false, why: 'changed' };
    const place: PartPlace = { exportId, n, table: seal.t, after: progress === null ? CHAIN_START : progress.after, last: seal.last };
    const signed = sealedText(place, part.text);
    const sig = Buffer.from(seal.sig, 'base64url');
    const fits = publicKeys.some((key) => key.asymmetricKeyType === 'ed25519' && verify(null, Buffer.from(signed, 'utf8'), key, sig));
    if (!fits) return { ok: false, why: 'changed' };
    return { ok: true, table: seal.t, progress: { exportId, n, after: sha256(signed), ended: seal.last } };
}

const SEAL_LINE_START = '{"kind":"seal",';

/** A file's parts, in the order they stand in it. Text after the last seal line is a part with an empty seal, which no check takes. */
export function* partsOf(file: string): Generator<ExportPart> {
    let start = 0;
    let line = 0;
    while (line < file.length) {
        const nl = file.indexOf('\n', line);
        const end = nl === -1 ? file.length : nl;
        if (nl !== -1 && file.startsWith(SEAL_LINE_START, line)) {
            yield { text: file.slice(start, line), seal: file.slice(line, end) };
            start = end + 1;
        }
        line = end + 1;
    }
    if (start < file.length) yield { text: file.slice(start), seal: '' };
}

/** A whole file checked from its header to its last part. */
export function checkExport(file: string, publicKeys: readonly KeyObject[]): { ok: true; header: ExportHeader; parts: number } | { ok: false; why: SealRefusal } {
    let progress: SealProgress | null = null;
    let header: ExportHeader | null = null;
    for (const part of partsOf(file)) {
        if (part.seal === '') return { ok: false, why: progress === null ? 'unsealed' : 'cut_off' };
        const r: SealResult = checkPart(progress, part, publicKeys);
        if (!r.ok) return r;
        if (progress === null) header = readHeaderText(part.text);
        progress = r.progress;
    }
    if (progress === null || header === null) return { ok: false, why: 'unsealed' };
    return progress.ended ? { ok: true, header, parts: progress.n + 1 } : { ok: false, why: 'cut_off' };
}
