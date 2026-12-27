// A file is read part by part, and nothing of a part is used before its seal and its place have been checked (lib/exportSeal.ts). How far
// a file has been read travels with the browser, signed: two tabs, two admins and a restarted server need nothing kept here.
import { createHmac, timingSafeEqual, type KeyObject } from 'node:crypto';
import { checkPart, END_PART, HEADER_PART, PICTURE_NAME_RE, PICTURES_PART, readSealPublicKey, type SealProgress, type SealRefusal } from '../exportSeal.js';
import { SEAL_KEYS } from './keys.js';

let keys: KeyObject[] | null = null;
const sealKeys = (): KeyObject[] => (keys ??= SEAL_KEYS.map(readSealPublicKey).filter((k): k is KeyObject => k !== null));
/** Whether this release can check any file. */
export const knowsAKey = (): boolean => sealKeys().length > 0;

const mark = (text: string): string => {
    const secret = process.env.JWT_SECRET;
    if (!secret) throw new Error('The server has no session key.');
    return createHmac('sha256', secret).update(`org import place v1\n${text}`).digest('base64url');
};
/** Where the next part has to go on, as the browser carries it. */
export function placeText(at: SealProgress): string {
    const text = Buffer.from(JSON.stringify([at.exportId, at.n, at.after, at.ended])).toString('base64url');
    return `${text}.${mark(text)}`;
}
/** The place again; null for one this server did not give out. */
export function readPlace(raw: unknown): SealProgress | null {
    if (typeof raw !== 'string' || raw.length > 1_000) return null;
    const [text, sig, more] = raw.split('.');
    if (!text || !sig || more !== undefined) return null;
    const want = Buffer.from(mark(text)), got = Buffer.from(sig);
    if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
    const [exportId, n, after, ended] = JSON.parse(Buffer.from(text, 'base64url').toString('utf8')) as [string, number, string, boolean];
    return { exportId, n, after, ended };
}

export interface FilePicture { name: string; data: string }
export interface ReadPart { at: SealProgress; table: string; seal: string; rows: Record<string, unknown>[]; pictures: FilePicture[] }
/** `lines`: the seal fits and what is inside is not what an export holds. */
export type PartAnswer = { ok: true; part: ReadPart } | { ok: false; why: SealRefusal | 'lines' };

/** Nothing the app writes is nested like this; what is could not be walked. A document of 60 levels takes about 125. */
const DEEPEST = 200;
export function tooDeep(value: unknown): boolean {
    let level: unknown[] = [value];
    for (let depth = 0; level.length > 0; depth += 1) {
        if (depth > DEEPEST) return true;
        const next: unknown[] = [];
        for (const v of level) if (v !== null && typeof v === 'object') for (const x of Object.values(v)) if (x !== null && typeof x === 'object') next.push(x);
        level = next;
    }
    return false;
}

function linesOf(text: string): Record<string, unknown>[] | null {
    const out: Record<string, unknown>[] = [];
    for (const line of text.slice(0, -1).split('\n')) {
        let v: unknown;
        try { v = JSON.parse(line); } catch { return null; }
        if (v === null || typeof v !== 'object' || Array.isArray(v) || tooDeep(v)) return null;
        out.push(v as Record<string, unknown>);
    }
    return out;
}

export function readPart(at: SealProgress | null, part: { text: string; seal: string }): PartAnswer {
    const checked = checkPart(at, part, sealKeys());
    if (!checked.ok) return checked;
    const lines = linesOf(part.text);
    const table = checked.table;
    const bad = { ok: false, why: 'lines' } as const;
    if (lines === null) return bad;
    const seal = (JSON.parse(part.seal) as { sig: string }).sig;
    const got = (rows: Record<string, unknown>[], pictures: FilePicture[] = []): PartAnswer => ({ ok: true, part: { at: checked.progress, table, seal, rows, pictures } });
    if (table === HEADER_PART) return got(lines);
    if (table === END_PART) return lines.length === 1 && lines[0].kind === 'end' ? got(lines) : bad;
    if (table === PICTURES_PART) {
        const pictures: FilePicture[] = [];
        for (const l of lines) {
            if (l.kind !== 'picture' || typeof l.name !== 'string' || !PICTURE_NAME_RE.test(l.name) || l.type !== 'image/webp' || typeof l.data !== 'string') return bad;
            pictures.push({ name: l.name, data: l.data });
        }
        return got(pictures.map((p) => ({ name: p.name })), pictures);
    }
    const rows: Record<string, unknown>[] = [];
    for (const l of lines) {
        if (l.kind !== 'row' || l.t !== table || l.r === null || typeof l.r !== 'object' || Array.isArray(l.r)) return bad;
        rows.push(l.r as Record<string, unknown>);
    }
    return got(rows);
}
