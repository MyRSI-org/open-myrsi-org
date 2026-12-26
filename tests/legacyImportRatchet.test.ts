// @vitest-environment node
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { ESLint } from 'eslint';
import { LEGACY_IMPORT_LEDGER, LEGACY_PARTS, legacyImportBans } from '../eslint.config.js';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// No new importer of a legacy part, proven against the REAL eslint.config.js
// =============================================================================
// (1) A new file importing a legacy part, directly or by name through the kit barrel, is refused at error, and the kit
// beside it is not. (2) A ledger file keeps only the parts it is listed with. (3) Who imports a legacy part today, read from
// the source with each import resolved (relative or '@/', with or without the extension; dynamic imports too, which the rule
// cannot see), is inside the ledger: a file not listed may not import one, nor a listed file a part it is not listed with. A
// file moved off its part is never a failure; whoever moves it may delete its line, and the next freeze prunes the rest. (4)
// The ledger only shrinks: every entry is inside the frozen copy below. (5) No later block replaces the rule for a guarded
// file.

const ROOT = process.cwd();
const abs = (rel: string) => path.join(ROOT, rel);
const real = new ESLint({ cwd: ROOT });
const RULE = 'no-restricted-imports';

type Part = keyof typeof LEGACY_PARTS;
const PARTS = Object.keys(LEGACY_PARTS) as Part[];
const LEDGER = LEGACY_IMPORT_LEDGER as Record<string, Part[]>;

/** The ledger as it stood. It never grows: an entry outside it is a new importer. */
const FROZEN_2026_11_29: Record<string, readonly Part[]> = {
    'components/shared/ui/index.ts': ['EmptyState', 'StatusBadge', 'TierBadge'],
    'components/help/HelpPanel.tsx': ['BottomSheet'],
    'components/ui/RadioWidget.tsx': ['BottomSheet'],
    'components/views/wiki/WikiView.tsx': ['BottomSheet'],
    'components/views/tools/CommsNetsEditor.tsx': ['Skeleton'],
    'components/views/admin/AdminJobsTab.tsx': ['EmptyState'],
    'components/views/hr/MyApplicationsTab.tsx': ['EmptyState'],
    'components/views/hr/MyTransfersTab.tsx': ['EmptyState'],
    'components/views/hr/NotYetRead.tsx': ['EmptyState'],
    'components/views/operations/dispatch/MDTPanel.tsx': ['EmptyState'],
    'components/views/operations/DispatchCenterView.tsx': ['EmptyState'],
    'components/common/AwardIconInput.tsx': ['ImageInput'],
    'components/modals/UnitModal.tsx': ['ImageInput'],
    'components/views/academy/workspace/CourseDetailsFields.tsx': ['ImageInput'],
    'components/views/admin/console/publicFace/PublicPagePage.tsx': ['ImageInput'],
    'components/views/quartermaster/QmCatalogTab.tsx': ['ImageInput'],
};

/** Each legacy part's own file (no extension), and the names the barrel gives it. */
const PART_FILE: Record<Part, string> = {
    BottomSheet: 'components/shared/ui/BottomSheet',
    Skeleton: 'components/shared/ui/Skeleton',
    EmptyState: 'components/shared/ui/EmptyState',
    StatusBadge: 'components/shared/ui/StatusBadge',
    TierBadge: 'components/shared/ui/TierBadge',
    ImageInput: 'components/common/ImageInput',
};
const BARREL = 'components/shared/ui';
const BARREL_NAMES: Record<string, Part> = { EmptyState: 'EmptyState', StatusBadge: 'StatusBadge', SubscriptionStatus: 'StatusBadge', TierBadge: 'TierBadge' };

/** The import string that reaches `target` from `from`'s folder. */
const spec = (from: string, target: string) => {
    const r = path.posix.relative(path.posix.dirname(from), target);
    return r.startsWith('.') ? r : `./${r}`;
};
/** One import of `part` written in `from`: the part's own file. */
const importOf = (from: string, part: Part) => `import X from '${spec(from, PART_FILE[part])}';\nexport const x = X;\n`;

async function refusals(code: string, at: string): Promise<string[]> {
    const [result] = await real.lintText(code, { filePath: abs(at) });
    return result.messages.filter((m) => m.ruleId === RULE && m.severity === 2).map((m) => m.message);
}

/** Every file the ratchet guards, read from disk: the client tree and the root's .tsx. */
function guardedFiles(): string[] {
    const out: string[] = [];
    const walk = (dir: string) => {
        for (const e of fs.readdirSync(abs(dir), { withFileTypes: true })) {
            const rel = `${dir}/${e.name}`;
            if (e.isDirectory()) walk(rel);
            else if (/\.tsx?$/.test(e.name)) out.push(rel);
        }
    };
    for (const d of ['components', 'contexts', 'hooks', 'services']) walk(d);
    for (const e of fs.readdirSync(ROOT)) if (e.endsWith('.tsx')) out.push(e);
    return out;
}

/** Where an import string lands, repo-relative with no extension, trailing '/' or '/index': a relative path against its file,
 *  the '@/' alias (tsconfig paths, the vite alias) against the root; null for a package. */
const resolveSpec = (file: string, s: string): string | null => {
    const joined = s.startsWith('@/') ? s.slice(2) : s.startsWith('.') ? path.posix.join(path.posix.dirname(file), s) : null;
    return joined === null ? null : path.posix.normalize(joined).replace(/\/+$/, '').replace(/\.[jt]sx?$/, '').replace(/\/index$/, '');
};

/** The legacy parts one file's source imports, each import resolved (static, re-exports and import()). */
function legacyPartsIn(file: string, src: string): Part[] {
    const STATIC = /(?:import|export)\s+(?:type\s+)?([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/g;
    const DYNAMIC = /import\(\s*['"]([^'"]+)['"]\s*\)/g;
    const parts = new Set<Part>();
    const take = (target: string | null, clause: string | null) => {
        if (target === null) return;
        for (const p of PARTS) if (PART_FILE[p] === target) parts.add(p);
        if (target !== BARREL) return;
        if (clause === null) { for (const p of Object.values(BARREL_NAMES)) parts.add(p); return; }
        const names = (clause.match(/\{([\s\S]*)\}/)?.[1] ?? '').split(',').map((n) => n.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0]);
        for (const n of names) if (BARREL_NAMES[n]) parts.add(BARREL_NAMES[n]);
        if (/^\*/.test(clause.trim())) for (const p of Object.values(BARREL_NAMES)) parts.add(p);
    };
    for (const m of src.matchAll(STATIC)) take(resolveSpec(file, m[2]), m[1]);
    for (const m of src.matchAll(DYNAMIC)) take(resolveSpec(file, m[1]), null);
    return [...parts].sort();
}

/** Who imports which legacy part, read from disk. */
function census(): Record<string, Part[]> {
    const found: Record<string, Part[]> = {};
    for (const file of guardedFiles()) {
        const parts = legacyPartsIn(file, fs.readFileSync(abs(file), 'utf8'));
        if (parts.length) found[file] = parts;
    }
    return found;
}

/** The census entries the ledger does not hold, in words: a file not listed, or a part a listed file is not listed with. A
 *  ledger entry the census no longer finds is not one of them (a lowered count is never a failure). */
const outsideLedger = (found: Record<string, readonly string[]>, ledger: Record<string, readonly string[]>): string[] =>
    Object.entries(found).flatMap(([file, parts]) => parts.filter((p) => !(ledger[file] ?? []).includes(p)).map((p) => `${file} imports ${p}, not in LEGACY_IMPORT_LEDGER`));

describe('a new importer of a legacy part is refused (the real config)', () => {
    const NEW = 'components/views/zz/Probe.tsx';

    it.each(PARTS)('%s, imported from its own file, is refused at error with its replacement named', async (part) => {
        const words = await refusals(importOf(NEW, part), NEW);
        expect(words).toHaveLength(1);
        expect(words[0]).toContain(`${part} is a legacy part: use ${LEGACY_PARTS[part].replacement}`);
    }, timeBudget(30_000));

    it('the barrel\'s three by name are refused, the kit beside them passes', async () => {
        const code = "import { Chip, StatusChip, Modal, ImageField, EmptyState, StatusBadge, TierBadge } from '../../shared/ui';\n"
            + "import type { SubscriptionStatus } from '../../shared/ui';\nexport const x = [Chip, StatusChip, Modal, ImageField, EmptyState, StatusBadge, TierBadge] as unknown as SubscriptionStatus;\n";
        const words = await refusals(code, NEW);
        expect(words.map((w) => w.match(/'(\w+)' import/)?.[1]).sort()).toEqual(['EmptyState', 'StatusBadge', 'SubscriptionStatus', 'TierBadge']);
        expect(await refusals("import { Chip, StatusChip, Modal, ImageField } from '../../shared/ui';\nexport const x = [Chip, StatusChip, Modal, ImageField];\n", NEW)).toEqual([]);
    }, timeBudget(30_000));

    it('the near ways in are refused too: inside the kit folder, through ./ui, from a root file, and in each guarded tree', async () => {
        expect(await refusals("import EmptyState from './EmptyState';\nexport const x = EmptyState;\n", 'components/shared/ui/NewPart.tsx')).toHaveLength(1);
        expect(await refusals("import { TierBadge } from './ui';\nexport const x = TierBadge;\n", 'components/shared/NewShared.tsx')).toHaveLength(1);
        for (const at of ['NewRoot.tsx', 'contexts/NewContext.tsx', 'hooks/useNew.ts', 'services/newService.ts']) {
            expect(await refusals(importOf(at, 'BottomSheet'), at), at).toHaveLength(1);
        }
    }, timeBudget(30_000));

    it('every spelling the resolver accepts is refused: the @/ alias and the file\'s own extension, the barrel by /, /index or /index.ts', async () => {
        const wrong: string[] = [];
        for (const part of PARTS) {
            for (const s of [`@/${PART_FILE[part]}`, `@/${PART_FILE[part]}.tsx`, `${spec(NEW, PART_FILE[part])}.tsx`, `${spec(NEW, PART_FILE[part])}.ts`]) {
                const n = (await refusals(`import X from '${s}';\nexport const x = X;\n`, NEW)).length;
                if (n !== 1) wrong.push(`${s}: ${n} refusal(s)`);
            }
        }
        const barrel: Array<[string, string]> = [
            ['@/components/shared/ui', NEW], ['@/components/shared/ui/', NEW], ['@/components/shared/ui/index.ts', NEW],
            ['../../shared/ui/', NEW], ['../../shared/ui/index.ts', NEW], ['../../shared/ui/index.tsx', NEW],
            ['./ui/index.ts', 'components/shared/NewShared.tsx'], ['./EmptyState.tsx', 'components/shared/ui/NewPart.tsx'],
        ];
        for (const [s, at] of barrel) {
            const n = (await refusals(`import { EmptyState } from '${s}';\nexport const x = EmptyState;\n`, at)).length;
            if (n !== 1) wrong.push(`${s} at ${at}: ${n} refusal(s)`);
        }
        expect(wrong).toEqual([]);
        expect(await refusals("import { Chip } from '@/components/shared/ui/index.ts';\nimport S from '@/components/shared/ui/surface/Skeleton.tsx';\nexport const x = [Chip, S];\n", NEW)).toEqual([]);
    }, timeBudget(60_000));
});

describe('a ledger file keeps only its own parts', () => {
    it('each listed file may import what it is listed with, and is refused every other part', async () => {
        const wrong: string[] = [];
        for (const [file, keep] of Object.entries(LEDGER)) {
            for (const part of PARTS) {
                // The rule's one blind spot: './Skeleton' inside the kit folder is left to the census (a surface/Skeleton
                // beside it must stay importable as './Skeleton' from surface/).
                if (part === 'Skeleton' && path.posix.dirname(file) === BARREL) continue;
                const n = (await refusals(importOf(file, part), file)).length;
                if (n !== (keep.includes(part) ? 0 : 1)) wrong.push(`${file} ${part}: ${n} refusal(s)`);
            }
        }
        expect(wrong).toEqual([]);
    }, timeBudget(60_000));

    it('no later block replaces the rule: each guarded file carries exactly its bans', async () => {
        const probes: Array<[string, Part[]]> = [
            ...Object.entries(LEDGER),
            ['components/views/zz/Probe.tsx', []], ['contexts/Probe.tsx', []], ['hooks/useProbe.ts', []], ['services/probe.ts', []], ['Probe.tsx', []],
        ];
        for (const [file, keep] of probes) {
            const rule = (await real.calculateConfigForFile(abs(file)))?.rules?.[RULE] as [number | string, unknown] | undefined;
            expect(rule?.[0], file).toBe(2);
            expect(rule?.[1], file).toEqual(legacyImportBans(keep));
        }
    }, timeBudget(30_000));
});

describe('the ledger is the truth, and only shrinks', () => {
    it('who imports a legacy part today is inside the ledger: no file joins, no listed file takes another part', () => {
        expect(outsideLedger(census(), LEDGER)).toEqual([]);
    }, timeBudget(30_000));

    it('the census reads every spelling the resolver accepts: relative or the @/ alias, with or without the extension, the barrel by folder, / or /index', () => {
        const at = 'components/shared/ui/surface/Chip.tsx';
        const cases: Array<[string, Part[]]> = [
            ["import LegacyEmpty from '@/components/shared/ui/EmptyState.tsx';", ['EmptyState']],
            ["import LegacyEmpty from '@/components/shared/ui/EmptyState';", ['EmptyState']],
            ["import LegacyEmpty from '../EmptyState.tsx';", ['EmptyState']],
            ["import { TierBadge } from '@/components/shared/ui/index.ts';", ['TierBadge']],
            ["import { type SubscriptionStatus } from '../index';", ['StatusBadge']],
            ["import { EmptyState } from '../';", ['EmptyState']],
            ["const M = import('@/components/common/ImageInput.tsx');", ['ImageInput']],
            ["export { default } from '@/components/shared/ui/BottomSheet.jsx';", ['BottomSheet']],
            ["import S from '@/components/shared/ui/Skeleton.ts';", ['Skeleton']],
            ["import { Chip } from '@/components/shared/ui/index.ts';\nimport S from '@/components/shared/ui/surface/Skeleton.tsx';\nimport R from 'react';\nimport A from '@scope/pkg/shared/ui/EmptyState';", []],
        ];
        for (const [src, parts] of cases) expect(legacyPartsIn(at, src), src).toEqual(parts);
    });

    it('the census rule: a file moved off its part passes, a new importer or a new part is refused', () => {
        const ledger = { 'a.tsx': ['Skeleton', 'EmptyState'], 'b.tsx': ['TierBadge'] };
        expect(outsideLedger({ 'a.tsx': ['EmptyState'] }, ledger)).toEqual([]);
        expect(outsideLedger({}, ledger)).toEqual([]);
        expect(outsideLedger({ 'a.tsx': ['EmptyState', 'BottomSheet'], 'b.tsx': ['TierBadge'] }, ledger)).toEqual(['a.tsx imports BottomSheet, not in LEGACY_IMPORT_LEDGER']);
        expect(outsideLedger({ 'c.tsx': ['Skeleton'] }, ledger)).toEqual(['c.tsx imports Skeleton, not in LEGACY_IMPORT_LEDGER']);
    });

    it('every entry is inside the frozen copy of 2026-11-29: no file joins, no part is added to one', () => {
        const grew = Object.entries(LEDGER).flatMap(([file, keep]) => keep.filter((p) => !(FROZEN_2026_11_29[file] ?? []).includes(p)).map((p) => `${file} ${p}`));
        expect(grew).toEqual([]);
        for (const keep of Object.values(LEDGER)) for (const p of keep) expect(PARTS).toContain(p);
    });
});
