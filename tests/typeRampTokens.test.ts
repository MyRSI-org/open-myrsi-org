// @vitest-environment node
// The type ramp and the radius ladder, proven on the BUILT CSS from the project's own Tailwind 4 compiler and index.css:
// each role is ONE utility carrying its size, line height and weight; a leading-* or font-* beside it still wins; the two
// titles change size at their breakpoint inside the token; no role name is read as a colour; the radius ladder's values, the
// kit card's 13px among them.

import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compile } from '@tailwindcss/node';
import { timeBudget } from './helpers/timeBudget';

const ROOT = join(__dirname, '..');

/** role: [size, line height, weight]. */
const RAMP: Record<string, [string, string, string]> = {
    'chrome-title': ['19px', '1.2', '600'],
    'record-title': ['26px', '1.15', '700'],
    display: ['34px', '1.08', '700'],
    section: ['17px', '1.25', '600'],
    dialog: ['15px', '1.3', '600'],
    row: ['13.5px', '1.3', '600'],
    body: ['13px', '1.6', '400'],
    meta: ['12.5px', '1.5', '400'],
    note: ['12px', '1.5', '400'],
    'control-sm': ['11.5px', '1', '600'],
    reading: ['15px', '1.7', '400'],
    figure: ['26px', '1', '700'],
    'figure-sm': ['15px', '1.1', '600'],
    'label-lg': ['11px', '1', '500'],
    'label-md': ['10.5px', '1', '500'],
    'label-sm': ['10px', '1', '500'],
    'label-xs': ['9.5px', '1', '500'],
};
/**
 * The ladder, each step what the kit draws: control 9px ActionButton md, inset 10px MemberChip's card, card 13px Panel and
 * FigureCard, dialog 14px Modal.
 */
const RADIUS: Record<string, string> = {
    xs: '0.125rem', sm: '0.25rem', md: '0.375rem', lg: '0.5rem', control: '9px', inset: '10px', xl: '0.75rem', card: '13px', dialog: '14px', full: '9999px',
};

let built = '';
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
/** The body of the rule for a class, its selector as the sheet writes it (`leading-\[34px\]`). */
const ruleFor = (selector: string): string => {
    const m = new RegExp(`(^|\\n)\\s*\\.${esc(selector)}\\s*\\{([^}]*)\\}`).exec(built);
    return m ? m[2] : '';
};
/** The value a `:root, :host` theme declaration gives a variable. */
const themeValue = (name: string): string | undefined => new RegExp(`${esc(name)}:\\s*([^;]+);`).exec(built)?.[1].trim();

beforeAll(async () => {
    const c = await compile(readFileSync(join(ROOT, 'index.css'), 'utf8'), { base: ROOT, onDependency() {} });
    built = c.build([
        ...Object.keys(RAMP).map((r) => `text-${r}`),
        ...Object.keys(RADIUS).map((r) => `rounded-${r}`),
        'text-chrome', 'leading-[34px]', 'font-medium',
    ]);
}, timeBudget(60_000));

describe('the type ramp: one utility per role', () => {
    it.each(Object.entries(RAMP))('text-%s is %j: size, line height and weight from its tokens', (role, [size, line, weight]) => {
        const rule = ruleFor(`text-${role}`);
        expect(rule, role).toContain(`font-size: var(--text-${role});`);
        expect(rule, role).toContain(`line-height: var(--tw-leading, var(--text-${role}--line-height));`);
        expect(rule, role).toContain(`font-weight: var(--tw-font-weight, var(--text-${role}--font-weight));`);
        expect(themeValue(`--text-${role}`), role).toBe(size);
        expect(themeValue(`--text-${role}--line-height`), role).toBe(line);
        expect(themeValue(`--text-${role}--font-weight`), role).toBe(weight);
    });

    it('a leading-* or font-* beside a role still wins: each sets the variable the role reads first', () => {
        expect(ruleFor('leading-\\[34px\\]')).toMatch(/--tw-leading: 34px;/);
        expect(ruleFor('font-medium')).toMatch(/--tw-font-weight: var\(--font-weight-medium\);/);
    });

    it('the titles change size inside the token: record title 24px below sm, chrome title 21px from md', () => {
        const media = (q: string, decl: string) => new RegExp(`@media \\(${esc(q)}\\)\\s*\\{\\s*:root\\s*\\{\\s*${esc(decl)};\\s*\\}`).test(built);
        expect(media('width < 40rem', '--text-record-title: 24px')).toBe(true);
        expect(media('width >= 48rem', '--text-chrome-title: 21px')).toBe(true);
    });

    it('no role is a colour name: text-chrome stays the chrome colour, and no role resolves to a colour', () => {
        expect(ruleFor('text-chrome')).toContain('color: var(--sf-chrome)');
        for (const role of Object.keys(RAMP)) expect(ruleFor(`text-${role}`), role).not.toMatch(/(^|[^-])color:/);
    });
});

describe('the radius ladder', () => {
    it.each(Object.entries(RADIUS))('rounded-%s is %s', (step, value) => {
        expect(ruleFor(`rounded-${step}`), step).toContain(`border-radius: var(--radius-${step});`);
        expect(themeValue(`--radius-${step}`), step).toBe(value);
    });
});
