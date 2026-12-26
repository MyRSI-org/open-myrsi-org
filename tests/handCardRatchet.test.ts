// The hand-rolled card's ratchet. The kit's card is Panel: a string literal outside the surface kit that frames the panel
// fill in the hairline all round (`border`, `border-line` and `bg-panel`, each unprefixed) is a hand-rolled card. Per
// file of the client tree, the count frozen may only go down, and a file not in the ledger counts 0. A count that falls
// is never a failure; UI_RATCHET_FREEZE=1 writes today's census over the ledger.

import { describe, it, expect } from 'vitest';
import { censusOf, classTokens, freezing, overLedger, readLedger, stringLiterals, writeLedger, type Census } from './helpers/uiRatchet';

export const KIT_DIR = 'components/shared/ui/surface/';

export function handCards(src: string, file?: string): number {
    let n = 0;
    for (const literal of stringLiterals(src, file)) {
        const tokens = classTokens(literal);
        if (tokens.includes('border') && tokens.includes('border-line') && tokens.includes('bg-panel')) n++;
    }
    return n;
}

describe('the hand-rolled card ratchet: per-file counts only go down', () => {
    const today = censusOf(handCards, (file) => !file.startsWith(KIT_DIR));
    if (freezing()) writeLedger('handCard', today);
    const ledger = readLedger<Census>('handCard');

    it('no file outside the kit draws more hand-rolled cards than frozen, and a file not in the ledger draws none', () => {
        expect(overLedger(today, ledger, 'hand-rolled cards')).toEqual([]);
    });

    it('the kit itself is not counted', () => {
        expect(Object.keys(ledger).filter((file) => file.startsWith(KIT_DIR))).toEqual([]);
    });
});

describe('what the hand-rolled card ratchet counts', () => {
    it('the hairline frame on the panel fill is a card; a side rule, a hover fill or panel-2 is not', () => {
        expect(handCards(`<div className="rounded-xl border border-line bg-panel p-4">x</div>`)).toBe(1);
        expect(handCards(`<div className="border-b border-line bg-panel" />`)).toBe(0);
        expect(handCards(`<button className="border border-line hover:bg-panel" />`)).toBe(0);
        expect(handCards(`<div className="border border-line bg-panel-2" />`)).toBe(0);
        expect(handCards(`<Panel padding="sm">x</Panel>`)).toBe(0);
    });

    it('a card inside ${…}, or after a template nested in a template, is counted', () => {
        expect(handCards("<div className={`p-4 ${on ? 'rounded-xl border border-line bg-panel' : ''}`} />")).toBe(1);
        expect(handCards("const t = `${n} ${late ? ` ${late} can't come` : ''}`;\n<div className=\"rounded-xl border border-line bg-panel\" />")).toBe(1);
    });
});
