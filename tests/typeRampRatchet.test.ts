// The type ramp's ratchet. Per file of the client tree, four counts frozen that may only go down, and a file not in the
// ledger counts 0: offRamp an arbitrary text-[Npx] whose N is not a ramp size (and is 9.5 or more) named Tailwind's named
// text-sm, text-lg, text-xl and up (the ramp's roles replace them) sub an arbitrary text-[Npx] under 9.5px, the floor for
// any text black font-black (it renders 700, the bold it pretends not to be) A literal that carries a Font Awesome class is
// a glyph, not type, and is not counted, nor is any literal of a template whose static text or `${…}` carries one (the
// group is one className). A count that falls is never a failure: whoever lowers one may lower its line;
// UI_RATCHET_FREEZE=1 writes today's census over the ledger.

import { describe, it, expect } from 'vitest';
import { censusOf, classTokens, freezing, literalGroups, overLedger, readLedger, utilityOf, writeLedger, type Census } from './helpers/uiRatchet';

/** Every px size the ramp names: labels 9.5 to 11, control-sm 11.5, note 12, meta 12.5, body 13, row 13.5, dialog and
 *  reading and figure-sm 15, section 17, chrome title 19 and 21, record title 24 and 26, figure 26, display 34. */
export const RAMP_PX: readonly number[] = [9.5, 10, 10.5, 11, 11.5, 12, 12.5, 13, 13.5, 15, 17, 19, 21, 24, 26, 34];
export const FLOOR_PX = 9.5;
const KINDS = ['offRamp', 'named', 'sub', 'black'] as const;
type Kind = typeof KINDS[number];
type Counts = Record<Kind, number>;
type Ledger = Record<Kind, Census>;

const PX = /^text-\[(\d+(?:\.\d+)?)px\]$/;
const NAMED = /^text-(?:sm|lg|xl|[2-9]xl)(?:\/\S+)?$/;

export function typeCounts(src: string, file?: string): Counts {
    const counts: Counts = { offRamp: 0, named: 0, sub: 0, black: 0 };
    for (const group of literalGroups(src, file)) {
        const tokens = group.flatMap(classTokens);
        if (tokens.some((t) => /^fa-/.test(utilityOf(t)))) continue;
        for (const token of tokens) {
            const u = utilityOf(token);
            const px = PX.exec(u)?.[1];
            if (px !== undefined) {
                const size = Number(px);
                if (size < FLOOR_PX) counts.sub++;
                else if (!RAMP_PX.includes(size)) counts.offRamp++;
            } else if (NAMED.test(u)) counts.named++;
            else if (u === 'font-black') counts.black++;
        }
    }
    return counts;
}

const census = (): Ledger => {
    const perFile: Record<string, Counts> = {};
    censusOf((src, file) => {
        const c = typeCounts(src, file);
        perFile[file] = c;
        return c.offRamp + c.named + c.sub + c.black;
    });
    const out = { offRamp: {}, named: {}, sub: {}, black: {} } as Ledger;
    for (const [file, c] of Object.entries(perFile)) for (const k of KINDS) if (c[k] > 0) out[k][file] = c[k];
    return out;
};

describe('the type ramp ratchet: per-file counts only go down', () => {
    const today = census();
    if (freezing()) writeLedger('typeRamp', today);
    const ledger = readLedger<Ledger>('typeRamp');

    it.each(KINDS)('%s: no file is over its frozen count, and a file not in the ledger is at 0', (kind) => {
        expect(overLedger(today[kind], ledger[kind] ?? {}, kind)).toEqual([]);
    });
});

describe('what the type ratchet counts', () => {
    it('an off-ramp size, a named size, a size under the floor and font-black, each once, with or without a variant', () => {
        const src = `
            <p className="text-[14px] text-[13px] md:text-[28px] text-lg font-black">
              <b className={cx('hover:text-[9px]', on && '!text-sm')}>x</b>
              <span className="text-[9.5px] text-[12.5px] text-xs text-base text-ink-2 text-smoke">y</span>
            </p>`;
        expect(typeCounts(src)).toEqual({ offRamp: 2, named: 2, sub: 1, black: 1 });
    });

    it('a glyph is not type, and a comment is not a class', () => {
        expect(typeCounts(`<i className="fa-solid fa-plus text-[8px]" />{/* text-[8px] */}
            // text-lg in a comment
            const icon = cx('fa-regular text-[14px]', glyph);`)).toEqual({ offRamp: 0, named: 0, sub: 0, black: 0 });
    });

    it('a class beside an apostrophe in JSX text is still counted', () => {
        expect(typeCounts(`<p>Don't <span className="text-[16px]">x</span></p>`).offRamp).toBe(1);
    });

    it('the literals are the parser\'s: two apostrophes or a URL in JSX text hide nothing', () => {
        expect(typeCounts(`<p>Don't <span className="text-[16px]">it's</span></p>`).offRamp).toBe(1);
        expect(typeCounts(`<p>See https://example.org <span className="text-[16px]">x</span></p>`).offRamp).toBe(1);
    });

    it('a class string inside ${…} is counted, and classes either side of a substitution share a literal', () => {
        expect(typeCounts("<p className={`flex ${on ? 'text-[16px] font-black' : 'text-lg'}`}>x</p>")).toEqual({ offRamp: 1, named: 1, sub: 0, black: 1 });
        expect(typeCounts('const c = `text-[14px] ${tone} text-xl`;')).toEqual({ offRamp: 1, named: 1, sub: 0, black: 0 });
    });

    it('a template nested in a template, holding a quote, moves no count: nested or not, the same classes count the same', () => {
        const after = '\nexport const P = () => <b className="text-[8px] font-black text-lg">x</b>;';
        const nested = "const tail = (n: number, late: number) => `${n} ${late > 0 ? ` · ${late} can't come` : ''}`;" + after;
        const flat = "const sub = (late: number) => ` · ${late} can't come`;\nconst tail =(n: number, late: number) => `${n} ${late > 0 ? sub(late) : ''}`;" + after;
        expect(typeCounts(nested)).toEqual({ offRamp: 0, named: 1, sub: 1, black: 1 });
        expect(typeCounts(flat)).toEqual(typeCounts(nested));
    });

    it('a glyph built in a template is a glyph whether its fa- class is in the static text or inside a ${…}', () => {
        expect(typeCounts("<i className={`${tool.icon || 'fa-solid fa-link'} text-[14px]`} />")).toEqual({ offRamp: 0, named: 0, sub: 0, black: 0 });
        expect(typeCounts("<i className={`fa-solid ${icon} ${compact ? 'text-xl' : 'text-3xl'}`} />")).toEqual({ offRamp: 0, named: 0, sub: 0, black: 0 });
    });

    it('a .ts file parses as TypeScript: an angle-bracket cast is not JSX', () => {
        expect(typeCounts("const n = <number>size;\nexport const c = 'text-lg';", 'components/x/sizes.ts').named).toBe(1);
    });

    it('the ledger rule: a rise is refused, a new file counts 0, a fall and a file gone are fine', () => {
        const ledger: Census = { 'a.tsx': 3, 'gone.tsx': 2 };
        expect(overLedger({ 'a.tsx': 3 }, ledger, 'offRamp')).toEqual([]);
        expect(overLedger({ 'a.tsx': 1 }, ledger, 'offRamp')).toEqual([]);
        expect(overLedger({ 'a.tsx': 4 }, ledger, 'offRamp')).toEqual(['a.tsx: 4 offRamp, frozen at 3']);
        expect(overLedger({ 'new.tsx': 1 }, ledger, 'offRamp')).toEqual(['new.tsx: 1 offRamp, frozen at 0']);
    });
});
