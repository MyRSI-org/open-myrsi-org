// The off-palette hue ratchet. Violet, purple, indigo, orange and cyan are retired on screens. Per file of the client tree,
// in string literals read by the TypeScript parser, it counts: a Tailwind class of the five families (`text-violet-300`,
// `hover:shadow-indigo-500/20`, `via-cyan-300`, a `--color-orange-500`), a hex of theirs (Tailwind's own shades of the five,
// or a saturated hex in the cyan or the indigo-to-purple band), and Chip's retired `violet` tone passed by name. An org's own
// theme presets are exempt: they live in lib/accentPresets.ts, as an award's ribbons do in lib/awards.ts, outside the census.
// The five folders other lanes held on the day (intel, help, the console, the public door, the portal) are frozen at that
// day's count, which may only go down; every other file counts 0. UI_RATCHET_FREEZE=1 writes today's census over the ledger,
// and a freeze can never admit a file outside the five.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { censusOf, freezing, literalGroups, overLedger, readLedger, writeLedger, type Census } from './helpers/uiRatchet';

/** The folders frozen at their count (a round-2 sweep's); everywhere else the count is 0. */
export const FROZEN_FOLDERS = [
    'components/views/intel/',
    'components/views/help/',
    'components/views/admin/',
    'components/public/',
] as const;

const FAMILIES = 'violet|purple|indigo|orange|cyan';
const CLASS_RE = new RegExp(`(?<![A-Za-z0-9])(?:${FAMILIES})-(?:50|[1-9]50|[1-9]00)(?![0-9])`, 'g');
// As the colour rule reads a hex (eslint-rules/no-colour-literals.js): #rrggbb[aa] always; #rgb[a] with a letter or one digit repeated.
const HEX_RE = /(?:(?<!&)#|%23)([0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![0-9A-Za-z])/g;

/** Tailwind's own shades of the five, 50 to 950. */
const FAMILY_HEXES = new Set([
    'f5f3ff', 'ede9fe', 'ddd6fe', 'c4b5fd', 'a78bfa', '8b5cf6', '7c3aed', '6d28d9', '5b21b6', '4c1d95', '2e1065',
    'faf5ff', 'f3e8ff', 'e9d5ff', 'd8b4fe', 'c084fc', 'a855f7', '9333ea', '7e22ce', '6b21a8', '581c87', '3b0764',
    'eef2ff', 'e0e7ff', 'c7d2fe', 'a5b4fc', '818cf8', '6366f1', '4f46e5', '4338ca', '3730a3', '312e81', '1e1b4b',
    'fff7ed', 'ffedd5', 'fed7aa', 'fdba74', 'fb923c', 'f97316', 'ea580c', 'c2410c', '9a3412', '7c2d12', '431407',
    'ecfeff', 'cffafe', 'a5f3fc', '67e8f9', '22d3ee', '06b6d4', '0891b2', '0e7490', '155e75', '164e63', '083344',
]);

/** A hex's six digits, a short one doubled out, any alpha dropped. */
const sixOf = (digits: string): string => {
    const d = digits.toLowerCase();
    if (d.length <= 4) return d.slice(0, 3).split('').map((c) => c + c).join('');
    return d.slice(0, 6);
};

/**
 * Is this hex of a retired family? One of Tailwind's own shades of the five, or a saturated colour (HSL saturation 0.3 and
 * up, lightness 0.12 to 0.92) whose hue sits in the cyan band (178° to 197°) or the indigo-to-purple band (232° to 285°).
 * The bands keep sky (the actor mark, the default accent: 198° and up), blue (the info hue: 226° and under) and fuchsia
 * (286° and up) out. Orange is Tailwind's shades only: by hue it shares its band with amber, the warn hue.
 */
export function isRetiredHex(digits: string): boolean {
    const six = sixOf(digits);
    if (FAMILY_HEXES.has(six)) return true;
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(six.slice(i, i + 2), 16) / 255);
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    const delta = max - min;
    if (delta === 0 || l < 0.12 || l > 0.92) return false;
    const s = delta / (1 - Math.abs(2 * l - 1));
    if (s < 0.3) return false;
    let h = max === r ? ((g - b) / delta) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
    h *= 60;
    if (h < 0) h += 360;
    return (h >= 178 && h <= 197) || (h >= 232 && h <= 285);
}

const isColourHex = (digits: string): boolean => digits.length >= 6 || /[a-fA-F]/.test(digits) || /^(.)\1+$/.test(digits);

/** Chip's retired tone passed by name: a `'violet'` value (a type that names it draws nothing and is not counted). */
function retiredToneNames(src: string, file: string): number {
    const kind = /\.ts$/.test(file) ? ts.ScriptKind.TS : ts.ScriptKind.TSX;
    const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, false, kind);
    let n = 0;
    const visit = (node: ts.Node): void => {
        if (ts.isTypeNode(node)) return;
        if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && node.text === 'violet') n++;
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return n;
}

/** A source's off-palette hues: each class, each hex of a retired family, each `violet` tone by name. */
export function offPaletteHues(src: string, file = 'source.tsx'): number {
    let n = 0;
    for (const literal of literalGroups(src, file).flat()) {
        n += (literal.match(CLASS_RE) ?? []).length;
        for (const m of literal.matchAll(HEX_RE)) if (isColourHex(m[1]) && isRetiredHex(m[1])) n++;
    }
    return n + retiredToneNames(src, file);
}

const inFrozenFolder = (file: string): boolean => FROZEN_FOLDERS.some((folder) => file.startsWith(folder));

describe('the off-palette hue ratchet: the five folders only go down, every other file holds none', () => {
    const today = censusOf(offPaletteHues);
    if (freezing()) writeLedger('offPaletteHue', Object.fromEntries(Object.entries(today).filter(([file]) => inFrozenFolder(file))));
    const ledger = readLedger<Census>('offPaletteHue');

    it('no file holds more off-palette hues than frozen, and a file not in the ledger holds none', () => {
        expect(overLedger(today, ledger, 'off-palette hues')).toEqual([]);
    });

    it('the ledger holds only files of the five frozen folders, so a freeze cannot admit another', () => {
        expect(Object.keys(ledger).filter((file) => !inFrozenFolder(file))).toEqual([]);
    });
});

/**
 * The token layer (styles/surfaces.css): a class of a token reads no literal, so the census above cannot see a retired hue behind a
 * token. Each `--color-*` token is followed through var() to every value it takes: its own literal (a hex, an rgb(), or Tailwind's
 * own palette variable of the five, `var(--color-violet-400)`), each `--color-*` it reads, and each `--sf-*` it reads as every
 * surface block declares it, the operator's included (its accent is sky). Where it reaches a retired hue it must be named here:
 * MyRSI's own voice (`platform`), Intelligence's `caution`, an award's ribbon violet (the org's pick) and Discord's brand.
 */
const TOKENS_ALLOWED_A_RETIRED_HUE = [
    '--color-caution', '--color-caution-soft',
    '--color-discord', '--color-discord-hover',
    '--color-platform', '--color-platform-2', '--color-platform-soft', '--color-platform-line',
    // The same voice on the light ground: the deeper violet, a literal too, drawn through `ground-light:`.
    '--color-platform-deep',
    '--color-ribbon-violet',
    // The ribbon violet on the light ground: #c084fc fitted for a word on light, a literal too, through `ground-light:`.
    '--color-ribbon-violet-deep',
];
/**
 * The light ground's accent shades: the house sky darkened for contrast sits at 194° to 197°, inside isRetiredHex's cyan band
 * (verify LOW 2, left for the band's owner). Pinned by value, on that block alone: any other value there is read as every other
 * block's is, and the same values on another block count. The fit also clears the band, the well and its own washes (the member
 * dashboard on light), so the accent, its partner, its deep end and its hover moved down with it.
 */
const LIGHT_GROUND = "[data-surface='console'][data-ground='light']";
const LIGHT_GROUND_SKY = ['006587', '217799', '003c52', '005674', '0096c6'];
const TAILWIND_PALETTE_VAR_RE = new RegExp(`var\\(\\s*--color-(?:${FAMILIES})-(?:50|[1-9]50|[1-9]00)(?![\\w-])`);

/**
 * Where a stylesheet's `--color-*` tokens reach a retired hue: `<token> @ <block>`, the block (its first selector) holding the
 * literal the token's var() chain ends on.
 */
export function tokensWithRetiredHue(css: string): string[] {
    const decls: Array<{ name: string; value: string; where: string }> = [];
    const stack: string[] = [];
    let buf = '';
    const take = (text: string) => {
        const m = /^\s*(--(?:color|sf)-[\w-]+)\s*:\s*([\s\S]+?)\s*$/.exec(text);
        if (m) decls.push({ name: m[1], value: m[2], where: stack[stack.length - 1] ?? ':root' });
    };
    for (const ch of css.replace(/\/\*[\s\S]*?\*\//g, '')) {
        if (ch === '{') { stack.push(buf.trim().split(',')[0].replace(/\s+/g, ' ')); buf = ''; }
        else if (ch === '}') { take(buf); stack.pop(); buf = ''; }
        else if (ch === ';') { take(buf); buf = ''; }
        else buf += ch;
    }
    const hex = (n: string) => Number(n).toString(16).padStart(2, '0');
    const retired = (digits: string, where: string): boolean =>
        isRetiredHex(digits) && !(where === LIGHT_GROUND && LIGHT_GROUND_SKY.includes(sixOf(digits)));
    const literal = (value: string, where: string): boolean =>
        TAILWIND_PALETTE_VAR_RE.test(value)
        || Array.from(value.matchAll(/#([0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![0-9A-Za-z])/g)).some((m) => retired(m[1], where))
        || Array.from(value.matchAll(/rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/g)).some((m) => retired(hex(m[1]) + hex(m[2]) + hex(m[3]), where));
    const reaches = new Map<string, Set<string>>();
    const note = (name: string, where: string): boolean => {
        const at = reaches.get(name) ?? new Set<string>();
        reaches.set(name, at);
        if (at.has(where)) return false;
        at.add(where);
        return true;
    };
    for (const d of decls) if (literal(d.value, d.where)) note(d.name, d.where);
    for (let grew = true; grew;) {
        grew = false;
        for (const d of decls) {
            for (const m of d.value.matchAll(/var\(\s*(--(?:color|sf)-[\w-]+)/g)) {
                for (const where of reaches.get(m[1]) ?? []) if (note(d.name, where)) grew = true;
            }
        }
    }
    return [...reaches].filter(([name]) => name.startsWith('--color-')).flatMap(([name, at]) => [...at].map((where) => `${name} @ ${where}`)).sort();
}

/** The reports the allowance above does not cover. */
const unexplained = (found: string[]): string[] => found.filter((entry) => !TOKENS_ALLOWED_A_RETIRED_HUE.includes(entry.split(' @ ')[0]));
const tokensOf = (found: string[]): string[] => [...new Set(found.map((entry) => entry.split(' @ ')[0]))].sort();

describe('the token layer holds no retired hue outside the named few', () => {
    const css = readFileSync(join(process.cwd(), 'styles', 'surfaces.css'), 'utf8');

    it('styles/surfaces.css: only the platform voice, the caution, the ribbon violet and Discord reach one', () => {
        const found = tokensWithRetiredHue(css);
        expect(unexplained(found)).toEqual([]);
        // Every allowance is still needed, so none outlives what it was for.
        expect(tokensOf(found)).toEqual([...TOKENS_ALLOWED_A_RETIRED_HUE].sort());
    });

    it('each pinned light-ground sky is still declared on that block and still inside the band, so no pin outlives what it was for', () => {
        const at = css.indexOf(`${LIGHT_GROUND},`);
        expect(at).toBeGreaterThan(-1);
        const light = css.slice(css.indexOf('{', at), css.indexOf('}', at));
        const declared = [
            ...Array.from(light.matchAll(/#([0-9a-fA-F]{6})\b/g), (m) => m[1].toLowerCase()),
            ...Array.from(light.matchAll(/rgb\(\s*(\d+)\s+(\d+)\s+(\d+)/g), (m) => m.slice(1, 4).map((n) => Number(n).toString(16).padStart(2, '0')).join('')),
        ];
        for (const six of LIGHT_GROUND_SKY) {
            expect(declared, six).toContain(six);
            expect(isRetiredHex(six), six).toBe(true);
        }
    });

    it('A token by literal, by rgb() or by var() to one counts', () => {
        expect(tokensOf(tokensWithRetiredHue('@theme { --color-a: #a78bfa; --color-b: rgb(167 139 250 / 0.1); --color-c: var(--color-a); --color-d: var(--color-c); }')))
            .toEqual(['--color-a', '--color-b', '--color-c', '--color-d']);
        expect(tokensWithRetiredHue('[data-surface] { --sf-info: #60a5fa; } @theme { --color-info: var(--sf-info); --color-stage-planned: var(--color-info); --color-sky: #38bdf8; }')).toEqual([]);
    });

    it("a token through --sf-* counts, on the block that declares the hue, the operator's too", () => {
        const sheet = `[data-surface] { --sf-c: #fb923c; --sf-n: var(--sf-c); }
            [data-surface='console'][data-ground='light'], [data-surface='console'] [data-ground='light'] { --sf-l: #a78bfa; }
            [data-surface='operator'] { --sf-p: #a78bfa; }
            @theme inline { --color-x: var(--sf-c); --color-y: var(--sf-p); --color-z: var(--sf-n); --color-w: var(--color-z); --color-l: var(--sf-l); }`;
        expect(tokensWithRetiredHue(sheet)).toEqual([
            `--color-l @ ${LIGHT_GROUND}`, '--color-w @ [data-surface]', '--color-x @ [data-surface]', "--color-y @ [data-surface='operator']", '--color-z @ [data-surface]',
        ]);
    });

    // Tailwind's own palette variable, and the light ground's accent shades moved off the sky they were pinned to.
    it.each([
        ['--color-stage-planned: var(--sf-info);', '--color-stage-planned: var(--sf-caution);'],
        ['--color-stage-planned: var(--sf-info);', '--color-stage-planned: var(--sf-caution-soft);'],
        ['--color-stage-planned: var(--sf-info);', '--color-stage-planned: #a78bfa;'],
        ['--color-info: var(--sf-info);', '--color-info: var(--sf-caution);'],
        ['--color-stage-planned: var(--sf-info);', '--color-stage-planned: var(--color-violet-400);'],
        ['--color-stage-planned: var(--sf-info);', '--color-stage-planned: var(--color-indigo-950);'],
        ['--sf-accent: #006587;', '--sf-accent: #7c3aed;'],
        ['--sf-accent-deep: #003c52;', '--sf-accent-deep: #4338ca;'],
        ['--sf-brand-deep: #0096c6;', '--sf-brand-deep: #0891b2;'],
        ['--sf-accent-line: rgb(0 101 135 / 0.4);', '--sf-accent-line: rgb(124 58 237 / 0.4);'],
    ])('a token put back on a retired hue (%s to %s) is reported', (from, to) => {
        expect(css).toContain(from);
        expect(unexplained(tokensWithRetiredHue(css.replace(from, to))).length).toBeGreaterThan(0);
    });

    // The brand's edge reads the accent on light (styles/surfaces.css brand-edge), so the accent's hue reaches it as well.
    it("the light ground's pinned sky counts on any other block", () => {
        const darkSky = css.replace(/(\[data-surface='console'\] \{[^}]*?--sf-accent: )#4cc3f5;/, '$1#006587;');
        expect(darkSky).not.toBe(css);
        expect(unexplained(tokensWithRetiredHue(darkSky))).toEqual(["--color-accent @ [data-surface='console']", "--color-brand-edge @ [data-surface='console']", "--color-stage-progress @ [data-surface='console']"]);
    });

    it('the light accent on a retired hue on another ground is reported, and so is a surface hue edited to one', () => {
        const darkAccent = css.replace(/(\[data-surface='console'\] \{[^}]*?--sf-accent: )#4cc3f5;/, '$1#a78bfa;');
        expect(darkAccent).not.toBe(css);
        expect(unexplained(tokensWithRetiredHue(darkAccent))).toEqual(["--color-accent @ [data-surface='console']", "--color-brand-edge @ [data-surface='console']", "--color-stage-progress @ [data-surface='console']"]);
        const lightInfo = css.replace('--sf-info: #1d4ed8;', '--sf-info: #7c3aed;');
        expect(lightInfo).not.toBe(css);
        expect(unexplained(tokensWithRetiredHue(lightInfo))).toEqual([`--color-info @ ${LIGHT_GROUND}`, `--color-stage-planned @ ${LIGHT_GROUND}`]);
    });
});

describe('what the off-palette hue ratchet counts', () => {
    it('A class of each retired family, with its variants and opacity, is one each', () => {
        expect(offPaletteHues(`<b className="text-violet-300 hover:bg-purple-500/10 via-indigo-950/20 border-orange-400 shadow-cyan-300" />`)).toBe(5);
        expect(offPaletteHues(`const v = 'var(--color-orange-500)';`)).toBe(1);
        expect(offPaletteHues(`<b className="text-platform bg-platform-soft text-caution text-actor bg-ribbon-violet text-info" />`)).toBe(0);
        expect(offPaletteHues(`<b className="text-sky-400 bg-blue-500 text-fuchsia-400 text-amber-600" />`)).toBe(0);
    });

    it('a retired hex counts, by shade or by band; sky, blue, amber, fuchsia, pink and grey do not', () => {
        expect(offPaletteHues(`const a = { ship: '#06b6d4', icon: '#a855f7', link: '#8b7ff0', glow: 'bg-[#6366f1]' };`)).toBe(4);
        expect(offPaletteHues(`const o = '#fb923c'; const o2 = '#F97316CC';`)).toBe(2);
        expect(offPaletteHues(`const k = ['#38bdf8', '#0ea5e9', '#3b82f6', '#60a5fa', '#f59e0b', '#d97706', '#d946ef', '#ec4899', '#94a3b8', '#fff'];`)).toBe(0);
    });

    it("Chip's violet tone by name counts as a value, never as a type; comments and JSX text are not literals", () => {
        expect(offPaletteHues(`<Chip tone="violet">Op</Chip>`)).toBe(1);
        expect(offPaletteHues(`const T: Record<string, ChipTone> = { all: 'violet' };`)).toBe(1);
        expect(offPaletteHues(`type RetiredChipTone = 'violet';`, 'x.ts')).toBe(0);
        expect(offPaletteHues(`// text-violet-300 #a855f7\n<p>violet and text-indigo-400</p>`)).toBe(0);
    });

    it('a hue inside ${…}, or after a template nested in a template, is counted', () => {
        expect(offPaletteHues("<b className={`p-2 ${on ? 'text-indigo-400' : ''}`} />")).toBe(1);
        expect(offPaletteHues("const t = `${n} ${late ? ` ${late} can't come` : ''}`;\n<b className=\"text-cyan-300\" />")).toBe(1);
    });
});
