import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

// =============================================================================
// The soft dialog pass: a dialog's footer actions are the kit ActionButton at its own size (md), so every footer
// stands one height on a desk; under md both sizes are 44px anyway. A file that still draws a small button in a kit
// Modal's inline `footer={…}` is on the frozen list below, which only shrinks: a new one is red, and a listed file
// that no longer has one is red until it leaves the list. CRLF-safe (the source is read with its CRs stripped).
// =============================================================================

const ROOT = join(__dirname, '..');
const FROZEN = new Set([
    'components/help/report/ReportSheet.tsx',
    'components/shared/ui/surface/KitPreview.tsx',
    'components/views/blueprints/BillOfMaterialsDialog.tsx',
    'components/views/blueprints/BlueprintDialogs.tsx',
    'components/views/blueprints/CraftMaterials.tsx',
    'components/views/finances/claim/RequestWithdrawalDialog.tsx',
    'components/views/finances/ledger/ReverseDialog.tsx',
    'components/views/finances/treasury/StatementSheet.tsx',
    'components/views/onboarding/HandleChangeJourney.tsx',
    'components/views/personnel/unit/UnitPage.tsx',
    'components/views/quartermaster/dialogs/AskKitDialog.tsx',
    'components/views/quartermaster/dialogs/DeclineDialog.tsx',
    'components/views/quartermaster/requests/UnitAskBlock.tsx',
    'components/views/warehouse/modals/WhWithdrawalRequestDialog.tsx',
]);

const walk = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : path.endsWith('.tsx') ? [path] : [];
});

/** The text of each inline `footer={…}` prop, by brace depth from its opening brace. */
const footers = (source: string): string[] => {
    const out: string[] = [];
    for (const m of source.matchAll(/footer=\{/g)) {
        let depth = 0;
        const start = (m.index ?? 0) + m[0].length - 1;
        for (let i = start; i < source.length; i += 1) {
            if (source[i] === '{') depth += 1;
            else if (source[i] === '}' && (depth -= 1) === 0) { out.push(source.slice(start, i + 1)); break; }
        }
    }
    return out;
};

const smallInFooter = (source: string): boolean =>
    footers(source).some((f) => /<ActionButton\b[^>]*\bsize="sm"/.test(f));

const dialogs = walk(join(ROOT, 'components'))
    .map((path) => ({ file: relative(ROOT, path).replace(/\\/g, '/'), source: readFileSync(path, 'utf8').replace(/\r/g, '') }))
    .filter(({ file, source }) => file !== 'components/shared/ui/surface/Modal.tsx' && /<Modal\b/.test(source));

describe("a dialog's footer actions are the kit button at its own size", () => {
    it('finds the dialogs (the scan is not empty)', () => {
        expect(dialogs.length).toBeGreaterThan(100);
    });

    it('no new dialog draws a small button in its footer', () => {
        const offenders = dialogs.filter(({ file, source }) => !FROZEN.has(file) && smallInFooter(source)).map(({ file }) => file);
        expect(offenders).toEqual([]);
    });

    it('the frozen list only shrinks: a listed file with none left leaves it', () => {
        const cleared = [...FROZEN].filter((file) => !dialogs.some((d) => d.file === file && smallInFooter(d.source)));
        expect(cleared).toEqual([]);
    });
});
