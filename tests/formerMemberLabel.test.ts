// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import ts from 'typescript';
import { formerMemberLabel, FORMER_MEMBER_UNNUMBERED } from '../lib/memberChip';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// "Former member 4821" replaces "Deleted User"
// =============================================================================
// formerMemberLabel(org, member) is the org's own stable number for a deleted account (deleteUser assigns it once and
// writes the label as the account's name, so every embed of the name reads it). Per org, stable, never users.id.
// The ratchet: no on-screen string anywhere in the app says "Deleted User" again (string literals, template pieces and
// JSX text; comments are not read).

describe('formerMemberLabel', () => {
    const ORG = 'org-a';
    it('is the org’s number for the member, the same every time it is asked', () => {
        const m = { id: 77, organizationId: ORG, formerMemberNo: 4821 };
        expect(formerMemberLabel(ORG, m)).toBe('Former member 4821');
        expect(formerMemberLabel(ORG, { ...m })).toBe(formerMemberLabel(ORG, m));
    });

    it('is per org: another org never shows this org’s number', () => {
        expect(formerMemberLabel('org-b', { id: 77, organizationId: ORG, formerMemberNo: 4821 })).toBe(FORMER_MEMBER_UNNUMBERED);
        expect(formerMemberLabel('', { id: 77, organizationId: '', formerMemberNo: 4821 })).toBe(FORMER_MEMBER_UNNUMBERED);
    });

    it('never falls back to users.id: without a valid number it is the bare words', () => {
        for (const formerMemberNo of [null, 0, -3, 2.5, Number.NaN]) {
            const label = formerMemberLabel(ORG, { id: 77, organizationId: ORG, formerMemberNo: formerMemberNo as number | null });
            expect(label).toBe(FORMER_MEMBER_UNNUMBERED);
            expect(label).not.toContain('77');
        }
        expect(formerMemberLabel(ORG, { id: 77, organizationId: ORG, formerMemberNo: 3 })).not.toContain('77');
    });
});

const ROOT = join(__dirname, '..');
const SCAN_DIRS = ['components', 'contexts', 'hooks', 'services', 'utils', 'lib', 'api'];
const SCAN_ROOT = /^(?!vite\.config)[A-Za-z]+\.tsx?$/;
const WORDS = /deleted\s+user/i;

function files(dir: string, out: string[] = []): string[] {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
    for (const e of entries) {
        const p = join(dir, e.name);
        if (e.isDirectory()) { if (e.name !== 'node_modules') files(p, out); }
        else if (/\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(p);
    }
    return out;
}

function hitsIn(file: string): string[] {
    const src = readFileSync(file, 'utf8');
    if (!WORDS.test(src)) return [];
    const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const found: string[] = [];
    const visit = (n: ts.Node) => {
        if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isJsxText(n)
            || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) && WORDS.test(n.getText(sf))) {
            const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
            found.push(`${relative(ROOT, file).split(sep).join('/')}:${line}`);
        }
        ts.forEachChild(n, visit);
    };
    visit(sf);
    return found;
}

/**
 * Frozen, and it only shrinks: each file still allowed the words, with why. A new entry needs a reason here.
 * Whoever clears one removes it (the test fails on an entry that no longer holds the words).
 */
const FROZEN: Record<string, string> = {
    'lib/memberProfile.ts': 'RESERVED_CALLSIGNS: nobody may take the old label as a callsign; never drawn',
};

describe('the "Deleted User" ratchet', () => {
    const all = () => [
        ...SCAN_DIRS.flatMap((d) => files(join(ROOT, d))),
        ...readdirSync(ROOT).filter((f) => SCAN_ROOT.test(f)).map((f) => join(ROOT, f)),
    ];

    it('no on-screen string says "Deleted User": a deleted account is "Former member N"', () => {
        const scanned = all();
        expect(scanned.length).toBeGreaterThan(100);
        const outside = scanned.flatMap(hitsIn).filter((hit) => !Object.hasOwn(FROZEN, hit.slice(0, hit.lastIndexOf(':'))));
        expect(outside).toEqual([]);
    }, timeBudget(60_000));

    it('every frozen entry still holds the words (the list only shrinks)', () => {
        for (const file of Object.keys(FROZEN)) expect(hitsIn(join(ROOT, file)).length, file).toBeGreaterThan(0);
    });

    it('the scan sees a literal (a control, so a scan that reads nothing cannot pass)', () => {
        const probe = join(ROOT, 'tests', 'formerMemberLabel.test.ts');
        expect(hitsIn(probe).length).toBeGreaterThan(0);
    });
});

// The control's literal: this file is a test, outside the scanned folders.
export const CONTROL_LITERAL = 'Deleted User';
