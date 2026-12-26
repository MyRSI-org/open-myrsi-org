import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

// A module page's width is the kit PageBody's (components/shared/ui/surface/pageFrame.ts: the 1480 cap, full bleed, the 820
// reading width), never a max-w-[1Npx] wrapper of its own. A RATCHET over components/views and, since mc-layout-1208, the
// operator (components/portal/admin, components/portal/sections: its shell frames every screen through pageBodyClass, so a
// screen's own wide cap is a second frame): no new wide wrapper; what is left is frozen here with its reason, and whoever moves
// one onto the kit frame lowers its count.

const repoRoot = path.resolve(__dirname, '..');
const WIDE = /max-w-\[1\d{3}px\]/g;

const FROZEN: Record<string, { count: number; why: string }> = {
    'components/views/admin/console/shell/ConsolePage.tsx': { count: 2, why: 'the console frames its own pages at 1480 (ConsolePage), out of this pass' },
    'components/views/admin/console/shell/ConsoleRecord.tsx': { count: 1, why: 'the console record, on the console\'s own frame' },
    'components/views/admin/console/structure/RanksPage.tsx': { count: 1, why: 'a console page, on the console\'s own frame' },
    'components/views/admin/console/structure/government/GovernmentConsolePage.tsx': { count: 1, why: 'a console page, on the console\'s own frame' },
    'components/views/finances/settle/SettlePage.tsx': { count: 1, why: 'a framed sheet (border, rounded) at the form\'s width, not a page wrapper' },
    'components/views/operations/create/CreateOperationView.tsx': { count: 1, why: 'a framed form sheet at the form\'s width; whether it widens to 1480 is an open reading' },
    'components/views/onboarding/WizardShell.tsx': { count: 1, why: 'the setup wizard, outside the shell (no module page)' },
    'components/views/wiki/reader/WikiReaderPage.tsx': { count: 1, why: 'a doctrine page keeps its wide templated frame (1120); a plain page reads at 820' },
};

/** The trees the ratchet reads: the module pages, and the operator's screens and the portal sections it mounts. */
const ROOTS = ['components/views',];

function walk(dir: string): string[] {
    const out: string[] = [];
    for (const name of readdirSync(dir)) {
        const full = path.join(dir, name);
        if (statSync(full).isDirectory()) out.push(...walk(full));
        else if (/\.(tsx?|jsx?)$/.test(name)) out.push(full);
    }
    return out;
}

const wideWrappers = (): Record<string, number> => {
    const found: Record<string, number> = {};
    for (const file of ROOTS.flatMap((root) => walk(path.join(repoRoot, ...root.split('/'))))) {
        const n = (readFileSync(file, 'utf8').match(WIDE) ?? []).length;
        if (n > 0) found[path.relative(repoRoot, file).split(path.sep).join('/')] = n;
    }
    return found;
};

describe('no module page draws its own wide wrapper', () => {
    it('the pattern finds a wide wrapper and leaves the kit widths alone', () => {
        expect('<div className="mx-auto w-full max-w-[1180px] px-4">'.match(WIDE)).toHaveLength(1);
        expect('md:max-w-[1320px]'.match(WIDE)).toHaveLength(1);
        expect('max-w-[820px] max-w-[360px] max-w-4xl'.match(WIDE)).toBeNull();
    });

    it('what is left is exactly the frozen list: a new wrapper is red, and a moved one lowers its count', () => {
        expect(wideWrappers()).toEqual(Object.fromEntries(Object.entries(FROZEN).map(([f, v]) => [f, v.count])));
    });
});
