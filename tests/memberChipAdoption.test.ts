import { describe, it, expect } from 'vitest';
import { readdirSync  } from 'node:fs';
import path from 'node:path';

/** A JSX `src={…}` naming a person's avatar. `[^{}]` spans CR and LF alike. */
const SITE_RE = /src=\{[^{}]*?\bavatar(?:Url|_url)\b[^{}]*?\}/g;

export function countSites(src: string): number {
    return (src.match(SITE_RE) ?? []).length;
}

function walk(dir: string): string[] {
    const out: string[] = [];
    for (const e of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) out.push(...walk(full));
        else if (e.isFile() && /\.(ts|tsx)$/.test(e.name)) out.push(full);
    }
    return out;
}

describe('the scanner bites', () => {
    it('counts a site on one line, across LF and CRLF line breaks, and in an embed field', () => {
        expect(countSites('<img src={m.avatarUrl} alt="" />')).toBe(1);
        expect(countSites('<img\r\n  src={\r\n    member.avatarUrl\r\n  }\r\n/>')).toBe(1);
        expect(countSites('<img\n  src={row.author?.avatar_url || fallback}\n/>')).toBe(1);
        expect(countSites('<img src={a.avatarUrl} /><img src={b.avatarUrl} />')).toBe(2);
    });

    it('does not count a rank insignia, a unit logo or a prose mention', () => {
        expect(countSites('<img src={m.rank.iconUrl} />')).toBe(0);
        expect(countSites('<img src={unit.logoUrl} />')).toBe(0);
        expect(countSites('// the avatarUrl is on the roster row')).toBe(0);
    });
});
