// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// =============================================================================
// The subject chip is the one way into a subject's file, the twin of MemberChip (tests/memberChipAdoption.test.ts is the
// pattern). Today a handle reaches its dossier by hand in a handful of places: a call to `viewDossier(handle)` or a card's
// `onViewDossier(handle)`, a dispatched `app:intel-open-subject` event, or a `setSelectedDossierTarget(handle)`. Each opens
// the v15 dossier BY HANDLE, the very thing the address scheme refuses (ids only). Every such site is FROZEN below, per
// file; each owning lane converts its own to <SubjectChip>.
//
// A RATCHET: a file NOT on the list may not hand-roll a way into a file at all (use the chip), a listed file may not gain
// one, and the frozen counts must EQUAL the real ones, so converting a site (or deleting a file) lowers or removes its line.
// The list can only shrink. Excluded: the chip itself. The scan is CRLF-safe (the patterns hold no line break, and
// `describe('the scanner bites')` pins each shape).

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');

const FROZEN: Readonly<Record<string, number>> = {
};

const EXCLUDED = new Set(['components/shared/ui/surface/SubjectChip.tsx']);

/** A hand-rolled way into a subject's file. A `setSelectedDossierTarget(null)` closes one and is not a site. */
const SITE_RE = /\bviewDossier\(|\bonViewDossier\(|new CustomEvent\(\s*['"]app:intel-open-subject['"]|\bsetSelectedDossierTarget\(\s*(?!null\b)/g;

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

function scan(): Map<string, number> {
    const found = new Map<string, number>();
    for (const full of walk(path.join(repoRoot, 'components'))) {
        const rel = path.relative(repoRoot, full).split(path.sep).join('/');
        if (EXCLUDED.has(rel)) continue;
        const n = countSites(readFileSync(full, 'utf8'));
        if (n > 0) found.set(rel, n);
    }
    return found;
}

describe('the scanner bites', () => {
    it('counts each way into a file by hand', () => {
        expect(countSites('onClick={() => viewDossier(clientHandle)}')).toBe(1);
        expect(countSites('nav.viewDossier(result.data.targetId)')).toBe(1);
        expect(countSites('onClick={(e) => { e.stopPropagation(); onViewDossier(targetId); }}')).toBe(1);
        expect(countSites("window.dispatchEvent(new CustomEvent('app:intel-open-subject', { detail: { subjectId } }))")).toBe(1);
        expect(countSites('window.dispatchEvent(new CustomEvent(\r\n"app:intel-open-subject", {}))')).toBe(1);
        expect(countSites('setSelectedDossierTarget(handle)')).toBe(1);
    });

    it('does not count closing a file, listening for the event, or passing the opener along', () => {
        expect(countSites('setSelectedDossierTarget(null)')).toBe(0);
        expect(countSites("window.addEventListener('app:intel-open-subject', handler)")).toBe(0);
        expect(countSites('onViewDossier={viewDossier}')).toBe(0);
        expect(countSites('// viewDossier opens the dossier by handle')).toBe(0);
    });
});

describe('every other hand-rolled way into a subject\'s file is frozen, and the list only shrinks', () => {
    const found = scan();

    it('no file outside the list opens a file by hand (use <SubjectChip> from the kit)', () => {
        const unlisted = [...found.entries()].filter(([f]) => !(f in FROZEN)).map(([f, n]) => `${f}: ${n}`);
        expect(unlisted).toEqual([]);
    });

    it('no listed file gains one', () => {
        const grew = Object.entries(FROZEN)
            .filter(([f, n]) => (found.get(f) ?? 0) > n)
            .map(([f, n]) => `${f}: frozen ${n}, now ${found.get(f)}`);
        expect(grew).toEqual([]);
    });

    it('the frozen counts equal the real ones (a converted or deleted site lowers or removes its line)', () => {
        const stale = Object.entries(FROZEN)
            .filter(([f, n]) => (found.get(f) ?? 0) < n)
            .map(([f, n]) => `${f}: frozen ${n}, now ${found.get(f) ?? 0}`);
        expect(stale).toEqual([]);
    });

    it('the Intelligence shell and the kit open a file only through the chip and the address', () => {
        for (const f of ['components/views/intel/shell/IntelView.tsx', 'components/shared/ui/surface/IntelligenceKitPreview.tsx']) {
            expect(FROZEN[f], f).toBeUndefined();
            expect(found.get(f) ?? 0, f).toBe(0);
        }
    });
});
