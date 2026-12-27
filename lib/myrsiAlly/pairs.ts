// Requests, answers, ends, what each side shares and who an org is, over myrsi.org. Which act fits which state is the database's to say
// (myrsi_ally_*); here every word of theirs is cleaned, and ours are read as they leave.
import { randomUUID } from 'node:crypto';
import { cleanDisplayName } from '../displayName.js';
import { identityOf } from '../brandIdentity.js';
import { stripHtml, stripHtmlSingleLine } from '../textSanitize.js';
import { sanitizePublicLinkUrl } from '../linkUrl.js';
import { ALLY_LIMITS } from '../allyLink.js';
import { cleanLinkText } from '../selfHostLink.js';
import { PARTNER_GONE_WORDS, operationsChanged, readSetting } from '../link/store.js';
import { partnerIdOf } from '../link/partners.js';
import { nameFrom } from '../link/names.js';
import { LINK_CEILING_MAX } from '../link/types.js';
import { allyChannels } from './channels.js';
import type { KindModules } from './kind.js';
import { settleOwed, tellAnswered, tellAsked, tellTheyEnded } from './notices.js';
import { callSoon } from './soon.js';
import { ORG, UPDATE_WORDS, allyRow, fileAnswer, fileAsk, fileAsked, fileEnd, fileResume, fileShare, handleSupabaseError, hasAllyTables, markAlly, partnersChanged, patchAlly, readAllyState, refuse, supabase, type AllyRow, type Done, type TheirShare } from './store.js';
import type { AllyLinks } from './types.js';

export const UNNAMED = 'An org on myrsi.org';
/** What our org is called on myrsi.org: its name in Branding. */
export const ourName = async (): Promise<string> => nameFrom(identityOf(await readSetting('brandingConfig'), null).name, ALLY_LIMITS.nameChars);
const line = (raw: unknown, most: number): string | null => stripHtmlSingleLine(raw, most) || null;
/** Words of more than one line, theirs or ours: no markup, and each line cleaned as a card's words are, so that nothing turns a line round and no character is cut in half. */
export const wordsFrom = (raw: unknown, most: number): string => stripHtml(raw, most).split(/\r\n?|\n/).map((l) => cleanLinkText(l, most)).join('\n').replace(/\n{3,}/g, '\n\n').trim();

// ── The items ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Links from checked ids, never an address they wrote, but for their page, which passes as any link of a member's. */
export function linksFrom(raw: unknown): AllyLinks {
    const i = (raw !== null && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const web = typeof i.web === 'string' && i.web.startsWith('https:') ? sanitizePublicLinkUrl(i.web) : null;
    return {
        ...(typeof i.rsi === 'string' && /^[A-Za-z0-9]{1,10}$/.test(i.rsi) ? { rsi: i.rsi.toUpperCase() } : {}), ...(typeof i.discord === 'string' && /^[A-Za-z0-9-]{2,32}$/.test(i.discord) ? { discord: i.discord } : {}),
        ...(web ? { web } : {}), focus: (Array.isArray(i.focus) ? i.focus : []).slice(0, 3).map((f) => line(f, 40)).filter((f): f is string => f !== null),
    };
}
/** The names of our levels, as far as we share. */
async function levelsUpTo(upTo: number): Promise<Array<{ n: number; name: string }>> {
    const { data, error } = await supabase.from('security_clearances').select('level, name').eq('organization_id', ORG).gte('level', 0).lte('level', upTo).order('level', { ascending: true }).order('id', { ascending: true }).limit(100);
    handleSupabaseError({ error, message: 'The clearance levels could not be read' });
    const out: Array<{ n: number; name: string }> = [];
    for (const l of (data ?? []) as Array<{ level: number; name: string | null }>) {
        const name = cleanDisplayName(l.name, 60);
        if (name && out.length < 20 && !out.some((o) => o.n === l.level)) out.push({ n: l.level, name });
    }
    return out;
}

export const PAIR_KINDS: KindModules<'ask' | 'answer' | 'end' | 'card' | 'share'> = {
    ask: {
        async file(_ally, item) {
            const name = nameFrom(item.name, ALLY_LIMITS.nameChars) || UNNAMED;
            // Not wanted here, or one too many: it is not in our list, and that is their answer
            if (await fileAsked(item.pair, name, item.message === null ? null : wordsFrom(item.message, ALLY_LIMITS.askChars) || null) !== 'filed') return;
            partnersChanged();
            await tellAsked(item.pair);
        },
        async collect(ally, mark) {
            const p = mark.payload as { to?: string | null; code?: string | null; name?: string; message?: string | null } | null;
            return ally.status !== 'Pending' || !ally.asked_by_us || !p?.name ? 'drop' : { to: p.to ?? null, code: p.code ?? null, name: p.name, message: p.message ?? null };
        },
    },
    answer: {
        async file(ally, item) {
            if (!ally || await fileAnswer(ally.id, false, item.yes) !== 'done') return;
            partnersChanged();
            await tellAnswered(ally.id, item.yes);
        },
        collect: async (_ally, mark) => ({ yes: mark.payload?.yes === true }),
    },
    end: {
        async file(ally, item) {
            if (!ally || await fileEnd(ally.id, false, item.take_back) !== 'done') return;
            partnersChanged();
            operationsChanged();
            await settleOwed(ally.id);
            if (ally.status === 'Active') await tellTheyEnded(ally.id);
            else if (ally.asked_by_us) await tellAnswered(ally.id, false);
        },
        collect: async (_ally, mark) => ({ take_back: mark.payload?.take_back === true }),
    },
    card: {
        async file(ally, item) {
            if (ally?.status !== 'Active') return;
            const name = nameFrom(item.name, ALLY_LIMITS.nameChars);
            await patchAlly(ally.id, { ...(name ? { peer_org_name: name } : {}), peer_org_tag: line(item.code, 10), peer_blurb: wordsFrom(item.description, 300) || null, links: linksFrom(item) });
            partnersChanged();
        },
        // Ours goes with the state of the connection (lib/myrsiLink/state.ts)
        collect: async () => 'drop',
    },
    share: {
        async file(ally, item) {
            if (ally?.status !== 'Active') return;
            const share: TheirShare = {
                reports: item.reports, advisories: item.advisories, bulletins: item.bulletins, places: item.places, operations: item.operations, upTo: item.upTo,
                levels: item.levels.map((l) => ({ n: l.n, name: cleanDisplayName(stripHtmlSingleLine(l.name, 60), 60) })).filter((l) => l.name !== ''),
            };
            // This version or a later one is here already: nothing is written
            const { data, error } = await supabase.from('alliance_peers').update({ their_version: item.version, their_hash: item.hash, their_share: share })
                .eq('organization_id', ORG).eq('id', ally.id).eq('via', 'myrsi').eq('status', 'Active').lt('their_version', item.version).select('id');
            handleSupabaseError({ error, message: 'What an ally shares was not saved' });
            if ((data ?? []).length === 0) return;
            // Switched on there: they passed over our list until now
            if (share.operations && ally.their_share?.operations !== true) {
                await markAlly(ally.id, 'ops');
                // With whatever waited for it
                callSoon();
            }
            partnersChanged();
            operationsChanged();
        },
        async collect(ally) {
            if (!ally.share_hash || ally.share_version < 1) return 'drop';
            const { warrants, ...on } = allyChannels(ally.channels);
            return { version: ally.share_version, hash: ally.share_hash, ...on, advisories: warrants, trade: false, upTo: ally.outbound_max_clearance, levels: await levelsUpTo(ally.outbound_max_clearance) };
        },
    },
};

// ── What somebody presses ──────────────────────────────────────────────────────────────────────────────────────────────

export const OFF_WORDS = 'Alliances on myrsi.org are switched off. An admin switches them on in Admin console › Connections.';
export const REPLACES_WORDS = 'myrsi.org asks whether this server replaces another one. Answer on your myrsi.org account first.';
const STATE_WORDS = 'This alliance has changed. Open it again.';
const FULL_WORDS = `No more than ${ALLY_LIMITS.pairs} alliances and requests at once.`;

/** While myrsi.org does not know which server this is, nothing of its alliances changes here either. */
async function open(needsSwitch = false): Promise<void> {
    if (!await hasAllyTables()) throw refuse(UPDATE_WORDS, 'link.refused', {}, 409);
    const state = await readAllyState();
    if (state.paused === 'replaces') throw refuse(REPLACES_WORDS, 'link.refused', {}, 409);
    if (needsSwitch && !state.switched_on) throw refuse(OFF_WORDS, 'link.refused', {}, 409);
}
async function mine(rawId: unknown): Promise<AllyRow> {
    const id = partnerIdOf(rawId);
    const row = await allyRow(id);
    if (!row) throw refuse(PARTNER_GONE_WORDS, 'authz.partner.denied', { partnerId: id }, 404);
    return row;
}
const done = (came: Done, id: string): void => {
    if (came === 'full') throw refuse(FULL_WORDS, 'link.refused', { partnerId: id }, 409);
    if (came !== 'done' && came !== 'again') throw refuse(STATE_WORDS, 'link.refused', { partnerId: id }, 409);
    partnersChanged();
    callSoon();
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** An invitation as somebody pastes it: the code alone, or at the end of an address. */
export const inviteCodeOf = (raw: unknown): string | null => (typeof raw === 'string' ? /(?:^|[/=#])([A-Za-z0-9_-]{43})$/.exec(raw.trim())?.[1] ?? null : null);

export async function askOrg(raw: { orgId?: unknown; code?: unknown; name?: unknown; message?: unknown }): Promise<{ partnerId: string }> {
    const to = typeof raw.orgId === 'string' && UUID.test(raw.orgId) ? raw.orgId : null;
    const code = to === null ? inviteCodeOf(raw.code) : null;
    if (to === null && code === null) throw refuse(raw.code === undefined ? 'Choose an org.' : 'That is not a whole code.');
    await open(true);
    const ours = await ourName();
    if (!ours) throw refuse('Set the name of the org in Branding first.', 'link.refused', {}, 409);
    const message = wordsFrom(raw.message, ALLY_LIMITS.askChars) || null;
    const id = randomUUID();
    done(await fileAsk(id, nameFrom(raw.name, ALLY_LIMITS.nameChars) || UNNAMED, to, code, ours, message), id);
    return { partnerId: id };
}
export async function answerOrg(rawId: unknown, yes: unknown, byUserId: number): Promise<void> {
    if (typeof yes !== 'boolean') throw refuse('Accept or decline.');
    await open();
    const { id } = await mine(rawId);
    done(await fileAnswer(id, true, yes), id);
    await settleOwed(id, byUserId);
}
/** Ends an alliance, or takes a request back. */
export async function endOrg(rawId: unknown, takeBack: boolean, byUserId: number): Promise<void> {
    await open();
    const row = await mine(rawId);
    if (row.status === 'Pending' && !row.asked_by_us) return await answerOrg(row.id, false, byUserId);
    done(await fileEnd(row.id, true, takeBack && row.status === 'Active'), row.id);
    operationsChanged();
    await settleOwed(row.id, byUserId);
}
/** Shares again after a hold, what was shared before. */
export async function resumeOrg(rawId: unknown): Promise<void> {
    await open();
    const { id } = await mine(rawId);
    done(await fileResume(id), id);
}
/** What we share with an org from now on, as one signature: it lifts a hold too. */
export async function shareWithOrg(row: AllyRow, channels: unknown, upTo: unknown): Promise<void> {
    await open();
    const level = upTo === undefined ? row.outbound_max_clearance : upTo;
    if (typeof level !== 'number' || !Number.isSafeInteger(level) || level < 0 || level > LINK_CEILING_MAX) throw refuse('That is not a clearance level.');
    done(await fileShare(row.id, { ...allyChannels(channels === undefined ? row.channels : channels) }, level), row.id);
}
