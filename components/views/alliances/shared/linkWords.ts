import type { ChipTone } from '../../../shared/ui';
import type { LinkChannel, LinkEntry, LinkHealth, LinkPartner } from '../../../../lib/link/types';

export const CHANNEL_WORDS: Readonly<Record<LinkChannel, { label: string; hint: string }>> = Object.freeze({
    reports: { label: 'Intelligence reports', hint: 'Up to the level we send' },
    warrants: { label: 'Advisories', hint: 'Up to the level we send' },
    bulletins: { label: 'Bulletins', hint: 'Only those marked for allies' },
    operations: { label: 'Joint operations', hint: 'Only those they are asked to' },
    roster: { label: 'Roster', hint: 'Names, ranks and units' },
    fleet: { label: 'Fleet summary', hint: 'Counts, never who owns what' },
});

/** What taking something back cannot do. */
export const KEPT_WORDS = 'What we withdraw is closed at their server too. A server on 15.x keeps the intelligence it already has.';

export const KIND_WORDS: Readonly<Record<string, string>> = Object.freeze({ Alliance: 'Alliance', Neutral: 'Neutral', Rivalry: 'Rival' });

export const STATE_WORDS: Readonly<Record<string, { word: string; tone: ChipTone }>> = Object.freeze({
    Active: { word: 'Paired', tone: 'ok' },
    Pending: { word: 'Not paired yet', tone: 'warn' },
    Dissolved: { word: 'Ended', tone: 'neutral' },
});
export const stateOf = (p: Pick<LinkEntry, 'status'>): { word: string; tone: ChipTone } => STATE_WORDS[p.status] ?? { word: p.status, tone: 'neutral' };

export const HEALTH_WORDS: Readonly<Record<LinkHealth, { word: string; tone: ChipTone }>> = Object.freeze({
    healthy: { word: 'In sync', tone: 'ok' },
    degraded: { word: 'Slow to answer', tone: 'warn' },
    down: { word: 'Not answering', tone: 'risk' },
    unknown: { word: 'Not synced yet', tone: 'neutral' },
});

/** A line that answers and still needs somebody is not in sync. */
export const healthOf = (p: Pick<LinkPartner, 'health' | 'alert'>): { word: string; tone: ChipTone } =>
    (p.health === 'healthy' && p.alert ? { word: 'Needs a look', tone: 'warn' } : HEALTH_WORDS[p.health]);

/** What the line to a partner needs from us now, or null. */
export function needsOf(p: LinkPartner): string | null {
    if (p.status === 'Pending') return p.codeEntered ? 'Connect' : 'Enter their code again';
    return (p.status === 'Active' ? p.alert : null) ?? clashWords(p);
}

/** A name that reads like another: whoever looks after partners is told, and what to go by instead. */
export const CLASH_WORDS: Readonly<Record<'ours' | 'partner', string>> = Object.freeze({
    ours: 'This name reads like our own. Go by the address.',
    partner: 'Another partner goes by a name like this. Go by the address.',
});
export const clashWords = (p: Pick<LinkPartner, 'nameClash'>): string | null => (p.nameClash ? CLASH_WORDS[p.nameClash] : null);

/** A partner of an operation: our name for it, and its own where the two differ. */
export const fromWords = (p: { partnerName: string; partnerTheirName: string | null }): string => (p.partnerTheirName ? `${p.partnerName} (${p.partnerTheirName})` : p.partnerName);

/** A partner's own words for an answer, in ours. */
export const ANSWER_WORDS: Readonly<Record<string, { word: string; tone: ChipTone }>> = Object.freeze({
    Accepted: { word: 'In', tone: 'ok' },
    Tentative: { word: 'Maybe', tone: 'warn' },
    Declined: { word: 'Out', tone: 'neutral' },
    Pending: { word: 'No answer', tone: 'neutral' },
});
export const answerOf = (a: string): { word: string; tone: ChipTone } => ANSWER_WORDS[a] ?? ANSWER_WORDS.Pending;

export const many = (n: number, one: string, more = `${one}s`): string => `${n.toLocaleString('en-GB')} ${n === 1 ? one : more}`;

/** Rows another server sent, each with a key of its own: what it says, and a number where two say the same. */
export function keyed<T>(rows: readonly T[], says: (row: T) => string): Array<{ key: string; row: T }> {
    const seen = new Map<string, number>();
    return rows.map((row) => {
        const said = says(row);
        const n = (seen.get(said) ?? 0) + 1;
        seen.set(said, n);
        return { key: `${said}#${n}`, row };
    });
}
