// The mono label's ratchet. MonoLabel is the mono caps label: a string literal outside the surface kit that carries both
// `font-mono` and `uppercase` is a hand-rolled one. Per file of the client tree, the count frozen may only go down, and a
// file not in the ledger counts 0. A count that falls is never a failure; UI_RATCHET_FREEZE=1 writes today's census over
// the ledger.

import { describe, it, expect } from 'vitest';
import { censusOf, classTokens, freezing, overLedger, readLedger, stringLiterals, utilityOf, writeLedger, type Census } from './helpers/uiRatchet';

export const KIT_DIR = 'components/shared/ui/surface/';

export function handMonoLabels(src: string, file?: string): number {
    let n = 0;
    for (const literal of stringLiterals(src, file)) {
        const utilities = classTokens(literal).map(utilityOf);
        if (utilities.includes('font-mono') && utilities.includes('uppercase')) n++;
    }
    return n;
}

describe('the mono label ratchet: per-file counts only go down', () => {
    const today = censusOf(handMonoLabels, (file) => !file.startsWith(KIT_DIR));
    if (freezing()) writeLedger('monoLabel', today);
    const ledger = readLedger<Census>('monoLabel');

    it('no file outside the kit holds more hand-rolled mono caps labels than frozen, and a file not in the ledger holds none', () => {
        expect(overLedger(today, ledger, 'hand-rolled mono caps labels')).toEqual([]);
    });

    it('the kit itself is not counted', () => {
        expect(Object.keys(ledger).filter((file) => file.startsWith(KIT_DIR))).toEqual([]);
    });
});

describe('what the mono label ratchet counts', () => {
    it('one literal with both classes is one label; the two split across literals, or one alone, is none', () => {
        expect(handMonoLabels(`<span className="font-mono text-[10px] uppercase tracking-[0.16em]">x</span>`)).toBe(1);
        expect(handMonoLabels(`<span className={cx('font-mono', 'uppercase')} />`)).toBe(0);
        expect(handMonoLabels(`<span className="font-mono tabular-nums" /><b className="uppercase" />`)).toBe(0);
        expect(handMonoLabels(`<MonoLabel size="xs">x</MonoLabel>`)).toBe(0);
    });

    it('a variant still counts, and a comment does not', () => {
        expect(handMonoLabels(`const a = 'md:font-mono uppercase'; // font-mono uppercase`)).toBe(1);
    });

    it('a label inside ${…}, or after a template nested in a template, is counted', () => {
        expect(handMonoLabels("<b className={`x ${on ? 'font-mono uppercase text-[10px]' : ''}`} />")).toBe(1);
        expect(handMonoLabels("const t = `${n} ${late ? ` ${late} can't come` : ''}`;\n<b className=\"font-mono uppercase\">x</b>")).toBe(1);
    });
});
