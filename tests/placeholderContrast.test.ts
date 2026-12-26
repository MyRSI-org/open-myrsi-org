import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { INPUT_CLASS } from '../components/shared/ui/surface/Field';
import { contrastRatio, AA_BODY } from '../lib/a11y';

// A field's placeholder is drawn in the mute colour, never the faint one (about 3.5:1 on a well, under the floor for words
// a reader needs). The kit input carries it; no other field may go back.

const repoRoot = path.resolve(__dirname, '..');
function files(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
        const full = path.join(dir, name);
        if (statSync(full).isDirectory()) return files(full);
        return /\.(tsx?|css)$/.test(name) ? [full] : [];
    });
}

describe('a placeholder is readable', () => {
    it('the kit input draws its placeholder in the mute colour', () => {
        expect(INPUT_CLASS).toContain('placeholder:text-mute');
        expect(INPUT_CLASS).not.toContain('placeholder:text-faint');
    });

    it('no field in the app draws its placeholder faint', () => {
        const faint = [...files(path.join(repoRoot, 'components')), path.join(repoRoot, 'DashboardApp.tsx')]
            .filter((f) => readFileSync(f, 'utf8').includes('placeholder:text-faint'))
            .map((f) => path.relative(repoRoot, f));
        expect(faint).toEqual([]);
    });
});

// The field's own ground is the well, and the light well moved darker than the page (so a skeleton on the page reads): the
// placeholder's mute must still clear the floor on it, on both grounds, and faint must not.
describe('the placeholder on the well, both grounds (styles/surfaces.css)', () => {
    const css = readFileSync(path.join(repoRoot, 'styles', 'surfaces.css'), 'utf8').replace(/\r/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
    const tokens = (selector: string): Record<string, string> => {
        const out: Record<string, string> = {};
        for (const [, sel, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
            if (sel.replace(/\s+/g, ' ').trim() !== selector) continue;
            for (const d of body.split(';')) { const i = d.indexOf(':'); if (i >= 0) out[d.slice(0, i).trim()] = d.slice(i + 1).trim(); }
        }
        return out;
    };
    const dark = tokens("[data-surface='console']");
    const light = tokens("[data-surface='console'][data-ground='light'], [data-surface='console'] [data-ground='light']");
    it('mute clears 4.5:1 on the dark well and on the light well', () => {
        for (const [ground, t] of [['dark', dark], ['light', light]] as const) {
            expect(t['--sf-well'], ground).toMatch(/^#[0-9a-f]{6}$/);
            expect(contrastRatio(t['--sf-mute'], t['--sf-well']), `${ground} mute on the well`).toBeGreaterThanOrEqual(AA_BODY);
        }
    });
});
