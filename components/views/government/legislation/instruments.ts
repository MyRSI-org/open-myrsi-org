/**
 * The three instruments, pure: their cards' words, the verb each one is started by, and the header's verb for what a
 * viewer may start ("Draft a bill" when that is all; "New bill or motion" for more). No React.
 */
export type Instrument = 'motion' | 'bill' | 'order';

const ORDER: readonly Instrument[] = ['motion', 'bill', 'order'];

export const INSTRUMENT_CARDS: Readonly<Record<Instrument, { icon: string; title: string; badge: string; lead: string; rest: string; verb: string }>> = Object.freeze({
    motion: { icon: 'fa-scale-balanced', title: 'A motion', badge: 'Hours', lead: 'One decision, now.', rest: 'Buy the ship, approve the budget. No stages, an optional secret ballot, done in a day.', verb: 'Raise a motion' },
    bill: { icon: 'fa-scroll', title: 'A bill', badge: 'Weeks', lead: 'A standing rule.', rest: 'How salvage is always divided. A debate, a public division, a veto, and it can be repealed later.', verb: 'Draft a bill' },
    order: { icon: 'fa-gavel', title: 'An order', badge: 'Minutes', lead: 'No vote at all.', rest: 'An office acting within its own authority. Nobody approves it; it can be revoked, and everyone sees who signed it.', verb: 'Issue an order' },
});

/** What a single instrument's verb reads ("Draft a bill"), for the header when it is the only one this viewer may start. */
export const INSTRUMENT_VERB: Readonly<Record<Instrument, string>> = Object.freeze({
    motion: INSTRUMENT_CARDS.motion.verb, bill: INSTRUMENT_CARDS.bill.verb, order: INSTRUMENT_CARDS.order.verb,
});

/** The instruments this viewer may start, in the chooser's order. */
export const offeredInstruments = (may: Readonly<Record<Instrument, boolean>>): Instrument[] => ORDER.filter((k) => may[k]);

/** The header's verb for several instruments, naming them: "New bill or motion", "New bill, motion or order". */
export function newInstrumentWords(offered: readonly Instrument[]): string {
    const nouns = (['bill', 'motion', 'order'] as const).filter((k) => offered.includes(k));
    if (nouns.length <= 1) return nouns[0] ? INSTRUMENT_VERB[nouns[0]] : 'New';
    return `New ${nouns.slice(0, -1).join(', ')} or ${nouns[nouns.length - 1]}`;
}
