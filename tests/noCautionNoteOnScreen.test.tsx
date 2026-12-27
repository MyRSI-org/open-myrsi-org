import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup  } from '@testing-library/react';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// A caution note is an advisory now, so no screen calls it a caution note. Two halves.
//   2. A RATCHET over the source's strings (string literals, template text and JSX text; never comments): a file
//      not listed in ALLOWED may not carry the words at all, and a listed file carries exactly its count. Each
//      allowance is one that must keep the old name.
// =============================================================================

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');

/** "caution note", "caution notes", "Caution-Note", "CAUTION NOTES"; no word boundary at the end, since textContent glues a
 * label to the next node ("Caution noteOpen"). */
const CAUTION_NOTE_RE = /caution[\s-]?note/gi;

const ALLOWED: Readonly<Record<string, number>> = {
    // Retired names answer in words: the words a stale tab gets for a warrant: action and the warrants subset.
    'api/services.ts': 1,
    'lib/intelReads.ts': 1,
    // "Advisories (formerly caution notes)" in both legal places, and the Index's one Show pill.
    'components/views/intel/shell/IntelView.tsx': 1,
    // ⌘K finds the Advisories row by its old name: a search alias, never drawn.
    'lib/moduleNav.ts': 1,
    // The retired warrant:view stays in the catalogue (lib/retiredPermissions.ts), hidden from every role editor.
    'lib/db/system.ts': 1,
    // The changelog's history: what earlier versions shipped, under their names then, and 16.0 saying what they became. The
    // lines moved, words unchanged, into the changelog's typed list. The condensed history keeps 15.0's.
    'lib/changelog/releases.ts': 2,
};

const ROOTS = ['components', 'contexts', 'hooks', 'lib', 'api'];

function sourceFiles(): string[] {
    const out: string[] = [];
    const walk = (dir: string) => {
        for (const name of readdirSync(dir)) {
            if (name === 'node_modules') continue;
            const full = path.join(dir, name);
            if (statSync(full).isDirectory()) walk(full);
            else if (/\.tsx?$/.test(name) && !name.endsWith('.d.ts')) out.push(full);
        }
    };
    for (const r of ROOTS) walk(path.join(repoRoot, r));
    for (const name of readdirSync(repoRoot)) if (/\.tsx?$/.test(name) && !name.endsWith('.d.ts') && !name.endsWith('.config.ts')) out.push(path.join(repoRoot, name));
    return out;
}

/** Every piece of text a file can put on screen or on the wire: string literals, template text and JSX text. */
export function countSites(src: string, fileName = 'x.tsx'): number {
    const sf = ts.createSourceFile(fileName, src, ts.ScriptTarget.Latest, true, fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    let n = 0;
    const count = (text: string) => { n += (text.match(CAUTION_NOTE_RE) ?? []).length; };
    const visit = (node: ts.Node) => {
        if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isJsxText(node)) count(node.text);
        else if (ts.isTemplateExpression(node)) {
            count(node.head.text);
            for (const span of node.templateSpans) count(span.literal.text);
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return n;
}

describe('the scanner bites', () => {
    it('counts a string literal, template text and JSX text, and never a comment', () => {
        expect(countSites(`const a = 'Closed caution notes';`, 'a.ts')).toBe(1);
        expect(countSites('const b = `${n} caution-note${s}`;', 'b.ts')).toBe(1);
        expect(countSites(`const c = <p>Two Caution Notes here</p>;`, 'c.tsx')).toBe(1);
        expect(countSites(`// a caution note\n/* caution notes */\nconst d = 'advisory';`, 'd.ts')).toBe(0);
        expect(countSites(`const e = 'CAUTION NOTES: none';`, 'e.ts')).toBe(1);
    });
});

describe('the ratchet: no caution-note words in the source outside the frozen allowances', () => {
    // A scan of the whole source tree: it outgrew vitest's 5 s default under a full gate's load.
    it('every file carries exactly its allowance, and a file not listed carries none', () => {
        const found: Record<string, number> = {};
        for (const file of sourceFiles()) {
            const rel = path.relative(repoRoot, file).split(path.sep).join('/');
            const n = countSites(readFileSync(file, 'utf8'), rel);
            if (n > 0) found[rel] = n;
        }
        expect(found).toEqual(ALLOWED);
    }, timeBudget(60_000));
});

// ── The behaviour: the rewritten surfaces, rendered ─────────────────────────────────────────────────────────────────

vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ hasPermission: () => true, currentUser: { id: 1 } }) }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: { features: new Proxy({}, { get: () => ({ enabled: true }) }) }, rpcAction: vi.fn() }),
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: vi.fn() }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: true } }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn() }) }));

afterEach(cleanup);

const words = () => document.body.textContent ?? '';
const cautionNotes = (text: string) => (text.match(CAUTION_NOTE_RE) ?? []).length;

describe('the surfaces rewrote say advisory, never caution note', () => {
    it('the manual: Intelligence as built, no claim flow and no party cross-reference', async () => {
        const HowItWorksNotes = (await import('./helpers/howItWorksAll')).default;
        render(<HowItWorksNotes />);
        const text = words();
        expect(cautionNotes(text)).toBe(0);
        expect(text).not.toMatch(/\bClaim\b(?! a (seat|conversation)\b)/);
        expect(text).not.toMatch(/cross-referenc/i);
        expect(text).toMatch(/Hostile, Caution, Watch, Unknown, Clear or Trusted/);
        expect(text).toMatch(/Rescinded advisories stay on the file as history/);
    });

    it('the console purge and Search label the advisory as one', async () => {
        const { purgeTarget, purgePhrase } = await import('../lib/console/purgeTargets');
        const { GROUP_WORDS } = await import('../components/views/search/searchWords');
        const t = purgeTarget('warrants');
        for (const w of [t.label, t.rowWords, t.rule, ...t.survives]) expect(cautionNotes(w)).toBe(0);
        expect(t.label).toBe('Closed advisories');
        expect(purgePhrase('warrants', 12)).toBe('PURGE 12 ADVISORIES');
        expect(GROUP_WORDS.advisories.label).toBe('Advisories');
        expect(GROUP_WORDS.advisories.chip).toBe('Advisories');
    });
});
