// The files beside the server that the setup shows or sends: the two database files, the small setup file, and the licence.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type SetupKind = 'install' | 'upgrade';
export const DATABASE_FILE: Readonly<Record<SetupKind, string>> = { install: 'schema.sql', upgrade: 'v16-upgrade.sql' };

const held = new Map<string, string>();

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** The folder the server is started from; else up from this file, which is `lib/setup` here and `dist-server/lib/setup` when built. */
const ROOTS = [process.cwd(), path.join(HERE, '..', '..', '..'), path.join(HERE, '..', '..')];
function find(name: string): string {
    const at = ROOTS.map((d) => path.join(d, name)).find((p) => existsSync(p));
    if (!at) throw new Error(`${name} is missing beside the server. Deploy the whole of the release again.`);
    return at;
}

/** With line endings as published: the database checks the text letter for letter, and a Windows copy may have changed them. */
export function setupText(name: string): string {
    const have = held.get(name);
    if (have !== undefined) return have;
    const text = readFileSync(find(name), 'utf8').replace(/^\uFEFF/, '').replaceAll('\r\n', '\n');
    // The two large ones are sent once in a server's life.
    if (text.length < 100_000) held.set(name, text);
    return text;
}

export type FontWeight = '400' | '500' | '700';
const fonts = new Map<FontWeight, Buffer | null>();
/** The app's own letters, from the browser build. Null where they cannot be found: the page then uses the reader's own. */
export function setupFont(weight: FontWeight): Buffer | null {
    const have = fonts.get(weight);
    if (have !== undefined) return have;
    let font: Buffer | null = null;
    try {
        const dir = ROOTS.map((d) => path.join(d, 'dist', 'assets')).find((d) => existsSync(d));
        const name = dir && readdirSync(dir).find((n) => n.startsWith(`space-grotesk-latin-${weight}-normal-`) && n.endsWith('.woff2'));
        if (dir && name) font = readFileSync(path.join(dir, name));
    } catch { /* the page reads well without it */ }
    fonts.set(weight, font);
    return font;
}

export interface Licence { text: string; sha256: string }
let licence: Licence | null = null;
export function licenceText(): Licence {
    if (licence === null) {
        const text = setupText('LICENCE.md');
        licence = { text, sha256: createHash('sha256').update(text, 'utf8').digest('hex') };
    }
    return licence;
}
