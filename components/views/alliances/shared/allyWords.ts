import type { ChipTone } from '../../../shared/ui';
import type { AllyDesk, AllyLinks, AllyOf } from '../../../../lib/myrsiAlly/types';
import type { LinkPartner } from '../../../../lib/link/types';

/** An alliance with an org on myrsi.org, in the words of the screens. */

export type Ally = LinkPartner & { ally: AllyOf };
export const isAlly = (p: LinkPartner): p is Ally => p.ally !== null;

const HELD: Readonly<Record<NonNullable<AllyOf['held']>, string>> = Object.freeze({
    restored: 'This database was restored from a backup.', key: 'This server has a new key.', copies: 'Another copy of this server used the same connection.',
    doubt: 'myrsi.org holds newer sharing settings than this server.', state: 'myrsi.org has this alliance as a request.', other_side: 'myrsi.org put it on hold.',
});
export const heldWords = (why: NonNullable<AllyOf['held']>): string => HELD[why];

const ENDED: Readonly<Record<string, string>> = Object.freeze({
    we_declined: 'Declined by us', declined: 'Declined by them', we_ended: 'Ended by us', ended: 'Ended by them', lost: 'Unknown to myrsi.org',
    'refused:full': 'Not sent: no room for another alliance', 'refused:gone': 'Not sent: the org takes no requests', 'refused:code': 'Not sent: the invitation has expired', 'refused:name': 'Not sent: myrsi.org does not take the name in Branding',
    'refused:card': 'Not sent: the org card needs approval on myrsi.org first', 'refused:too_many': 'Not sent: too many requests today', 'refused:soon': 'Not sent: already asked in the last 30 days',
});
export const endedWords = (why: string): string => ENDED[why] ?? (why.startsWith('refused:') ? 'Not accepted by myrsi.org' : 'Ended');

/** Where an alliance stands, in one word. */
export function allyState(p: Ally): { word: string; tone: ChipTone } {
    if (p.status === 'Dissolved') return { word: 'Ended', tone: 'neutral' };
    if (p.ally.asked === 'them') return { word: 'Requests Allied', tone: 'warn' };
    if (p.ally.asked === 'us') return { word: 'Requested Allied', tone: 'neutral' };
    return p.ally.held !== null ? { word: 'On hold', tone: 'warn' } : { word: 'Allied', tone: 'ok' };
}

/** Why nothing passes to any of them just now, or null. */
export function pausedWords(desk: Pick<AllyDesk, 'state' | 'paused'>): string | null {
    if (desk.state === 'update') return 'The database needs an update. Run update-16.1.sql in the Supabase SQL Editor.';
    switch (desk.paused) {
        case null: return null;
        case 'two_copies': return 'Another copy of this server is using the same connection. Switch it off, or connect this one again in Admin console › Connections.';
        case 'replaces': return 'myrsi.org asks whether this server replaces another one. Answer on your myrsi.org account.';
        case 'account': return 'The myrsi.org account of this server is suspended.';
        case 'master_control': return 'Paused by myrsi.org.';
        case 'update': return 'Update this server to keep its alliances on myrsi.org.';
        case 'unknown': return 'myrsi.org does not know this server any more. Connect it again in Admin console › Connections.';
        case 'clock': return "This server's clock is off by more than five minutes.";
        case 'closed': return 'myrsi.org is closed for maintenance.';
        default: return 'myrsi.org is not taking this server\'s messages.';
    }
}

/** Addresses made from ids; their own page passed the link check when it was stored. */
export function linkList(l: AllyLinks): Array<{ label: string; href: string }> {
    return [
        ...(l.rsi ? [{ label: 'RSI page', href: `https://robertsspaceindustries.com/orgs/${encodeURIComponent(l.rsi)}` }] : []),
        ...(l.discord ? [{ label: 'Discord', href: `https://discord.gg/${encodeURIComponent(l.discord)}` }] : []),
        ...(l.web && l.web.startsWith('https://') ? [{ label: 'Website', href: l.web }] : []),
    ];
}
