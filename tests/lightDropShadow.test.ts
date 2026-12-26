// =============================================================================
// Light mode, the finish's sweep: a drop shadow drawn black (the handle search's dropdown, the operation record's docked bar
// on a phone, the run's You bar, the board's drawer) is scaled by the drop-scale knob (styles/surfaces.css): times one on
// dark, what each drew, value for value; a fifth on light, as the lift shadow eases there (.9 to .18), where the dark strength
// lays a grey smear on the white page. Killed by: a light drop-scale left at 1 (or a dark one moved); a caller back on its
// bare black alpha; a new black arbitrary shadow in the member dashboard that skips the knob.
// =============================================================================
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..');
const css = readFileSync(join(ROOT, 'styles', 'surfaces.css'), 'utf8').replace(/\r/g, '').replace(/\/\*[\s\S]*?\*\//g, '');

/** The value of `name` in every rule whose selector list is exactly `selector`. */
function declared(selector: string, name: string): string[] {
    const out: string[] = [];
    for (const [, sel, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (sel.replace(/\s+/g, ' ').trim() !== selector) continue;
        for (const decl of body.split(';')) {
            const i = decl.indexOf(':');
            if (i >= 0 && decl.slice(0, i).trim() === name) out.push(decl.slice(i + 1).trim());
        }
    }
    return out;
}
const LIGHT = "[data-surface='console'][data-ground='light'], [data-surface='console'] [data-ground='light']";
const NESTED_DARK = "[data-surface='console'] [data-ground='dark']";

/** Every black arbitrary shadow in the member dashboard's source (the portal and the landing pages have no light ground). */
function blackShadows(): Array<{ file: string; cls: string }> {
    const files = (readdirSync(join(ROOT, 'components'), { recursive: true }) as string[])
        .map((f) => f.replace(/\\/g, '/'))
        .filter((f) => /\.tsx?$/.test(f) && !/^(portal|landing)\//.test(f));
    const out: Array<{ file: string; cls: string }> = [];
    for (const f of files) {
        const src = readFileSync(join(ROOT, 'components', f), 'utf8');
        for (const [cls] of src.matchAll(/shadow-\[[^\]\s'"`]*\]/g)) {
            if (/rgba?\(0[_,\s]*0[_,\s]*0/.test(cls)) out.push({ file: f, cls });
        }
    }
    return out;
}

/** The shadow's alpha with the knob at `scale`: a bare alpha stays itself, `calc(a*var(--sf-drop-scale))` is a times the scale. */
function alphaAt(cls: string, scale: number): number {
    const knob = /\/calc\(([\d.]+)\*var\(--sf-drop-scale\)\)\)/.exec(cls);
    if (knob) return Number(knob[1]) * scale;
    const bare = /\/([\d.]+)\)|,\s*([\d.]+)\)/.exec(cls);
    return Number(bare?.[1] ?? bare?.[2]);
}

describe('the drop-scale knob', () => {
    it('is one on every dark root and a fifth on light', () => {
        expect(declared('[data-surface]', '--sf-drop-scale')).toEqual(['1']);
        expect(declared(NESTED_DARK, '--sf-drop-scale')).toEqual(['1']);
        expect(declared(LIGHT, '--sf-drop-scale')).toEqual(['0.2']);
    });
});

describe('every black drop shadow in the member dashboard rides the knob', () => {
    const shadows = blackShadows();
    it('the four callers draw on dark the alpha they drew, value for value, and a fifth of it on light', () => {
        const was: Record<string, number[]> = {
            'views/operations/dispatch/HandleSearch.tsx': [0.8],
            'views/operations/OperationDetailView.tsx': [0.5],
            'views/operations/run/YouBar.tsx': [0.5, 0.6],
            'views/operations/board/TacticalBoard.tsx': [0.6],
        };
        for (const [file, alphas] of Object.entries(was)) {
            const mine = shadows.filter((s) => s.file === file);
            expect(mine.map((s) => alphaAt(s.cls, 1)), file).toEqual(alphas);
            expect(mine.map((s) => alphaAt(s.cls, 0.2)), file).toEqual(alphas.map((a) => a * 0.2));
        }
    });
    it('none draws its black bare (a new one takes the knob too)', () => {
        expect(shadows.length).toBeGreaterThanOrEqual(5);
        expect(shadows.filter((s) => !s.cls.includes('var(--sf-drop-scale)')).map((s) => `${s.file}: ${s.cls}`)).toEqual([]);
    });
});
