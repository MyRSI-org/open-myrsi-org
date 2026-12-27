// What is kept of the connection to myrsi.org: two settings rows, both read by the server alone. The private key has one of its own,
// protected as every saved key is; the switches and how the last message went have the other.
import { decryptSecret, encryptSecret } from '../crypto.js';
import { THE_ORG_ID } from '../installation.js';
import { LINK_CARD_STATES, LINK_CODES, LINK_REFUSED_FOR, isLinkHex, linkAccountName, type LinkCardState, type LinkRefusedFor } from '../selfHostLink.js';
import { supabase } from '../supabaseServer.js';
import { newPair, openPair, type Pair } from './wire.js';
import type { Said } from './words.js';

export const LINK_KEY_ROW = 'myrsiLinkKey';
export const LINK_ROW = 'myrsiLink';

export interface Switches { members: boolean; orgs: boolean; directory: boolean }
export const SWITCHES: readonly (keyof Switches)[] = ['members', 'orgs', 'directory'];
/** What myrsi.org has not confirmed yet: a message somebody asked for, something taken back, or that this server leaves. */
export type Owed = 'change' | 'off' | 'leave';

export interface Connection {
    /** The address it was made at. Nothing goes out from another one but a Disconnect, when somebody presses it. */
    address: string;
    /** The server's id: which pair it was made with. No other pair speaks for it. */
    id: string;
    account: string | null;
    connectedAt: number;
    switches: Switches;
    /** The switches turned off that myrsi.org has not confirmed. */
    back: (keyof Switches)[];
    /** Goes up with everything somebody presses, so an answer to an older message settles nothing newer. */
    rev: number;
    /** The time of the last message they took: the next one is later. */
    okTime: number;
    said: { what: Said; at: number } | null;
    /** Where the card stood when they last took a message; null until they have taken the first. */
    card: LinkCardState | null;
    reason: LinkRefusedFor | null;
    /** How often in a row they said they do not know this server. */
    unknown: number;
    /** Set after three of them: nothing is sent any more. */
    stopped: boolean;
    owed: Owed | null;
    owedSince: number | null;
    nextAt: number;
}

const failed = (what: string, error: { code?: string }): Error => Object.assign(new Error(what), { code: error.code });
const record = (v: unknown): Record<string, unknown> | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : null);
const at = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);

/** A settings row as stored, or undefined when there is none. A read that failed throws. */
async function readRow(key: string): Promise<unknown> {
    const { data, error } = await supabase.from('settings').select('value').eq('organization_id', THE_ORG_ID).eq('key', key).maybeSingle();
    if (error) throw failed('the connection to myrsi.org could not be read', error);
    return data?.value ?? undefined;
}
/** `next` over the value as it was read; false when somebody else changed it in between. With nothing read, only where there is nothing. */
async function putRow(key: string, was: unknown, next: object): Promise<boolean> {
    if (was === undefined) {
        const { error } = await supabase.from('settings').insert({ organization_id: THE_ORG_ID, key, value: next });
        if (error && error.code !== '23505') throw failed('the connection to myrsi.org could not be saved', error);
        return !error;
    }
    const { data, error } = await supabase.from('settings').update({ value: next }).eq('organization_id', THE_ORG_ID).eq('key', key)
        .filter('value', 'eq', JSON.stringify(was)).select('key');
    if (error) throw failed('the connection to myrsi.org could not be saved', error);
    return (data ?? []).length > 0;
}
async function dropRow(key: string): Promise<void> {
    const { error } = await supabase.from('settings').delete().eq('organization_id', THE_ORG_ID).eq('key', key);
    if (error) throw failed('the connection to myrsi.org could not be cleared', error);
}

// ── The connection ─────────────────────────────────────────────────────────────────────────────────────────────────────

const isSaid = (v: unknown): v is Said => typeof v === 'string' && (v === 'ok' || v === 'unreachable' || v === 'unread' || Object.hasOwn(LINK_CODES, v));

function connectionOf(raw: unknown): Connection | null {
    const r = record(raw);
    if (!r || typeof r.address !== 'string' || !isLinkHex(r.id) || !at(r.connectedAt)) return null;
    const on = record(r.switches) ?? {};
    const said = record(r.said);
    const owed = r.owed === 'change' || r.owed === 'off' || r.owed === 'leave' ? r.owed : null;
    return {
        address: r.address, id: r.id, account: linkAccountName(r.account), connectedAt: at(r.connectedAt),
        switches: { members: on.members === true, orgs: on.orgs === true, directory: on.directory === true },
        back: SWITCHES.filter((s) => Array.isArray(r.back) && r.back.includes(s)), rev: at(r.rev), okTime: at(r.okTime),
        said: said && isSaid(said.what) ? { what: said.what, at: at(said.at) } : null,
        card: LINK_CARD_STATES.find((s) => s === r.card) ?? null, reason: LINK_REFUSED_FOR.find((s) => s === r.reason) ?? null,
        unknown: at(r.unknown), stopped: r.stopped === true, owed, owedSince: owed ? at(r.owedSince) : null, nextAt: at(r.nextAt),
    };
}

export const readConnection = async (): Promise<Connection | null> => connectionOf(await readRow(LINK_ROW));

/** `change` onto the connection as it stands now, whoever changed it meanwhile. Null when there is none, or `change` wants none of it. */
export async function changeConnection(change: (now: Connection) => Connection | null): Promise<Connection | null> {
    for (let tries = 0; tries < 6; tries += 1) {
        const was = await readRow(LINK_ROW);
        const now = connectionOf(was);
        const next = now && change(now);
        if (!next) return null;
        if (await putRow(LINK_ROW, was, next)) return next;
    }
    throw new Error('the connection to myrsi.org kept changing');
}

/** A new connection in place of whatever stands here by now. */
export async function startConnection(next: (was: Connection | null) => Connection): Promise<void> {
    for (let tries = 0; tries < 6; tries += 1) {
        const was = await readRow(LINK_ROW);
        if (await putRow(LINK_ROW, was, next(connectionOf(was)))) return;
    }
    throw new Error('the connection to myrsi.org kept changing');
}

/** Nothing of it is left here, the key last: with the connection gone, a key alone sends nothing. */
export async function forgetConnection(): Promise<void> {
    await dropRow(LINK_ROW);
    await dropRow(LINK_KEY_ROW);
}

// ── The key ────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** `nextEnc`: a new key beside the one in use, until myrsi.org has taken it. */
type Half = 'keyEnc' | 'nextEnc';
/** The pair in a row as it was read, or null when there is none or SECRETS_ENCRYPTION_KEY does not open it. */
function pairIn(row: unknown, half: Half = 'keyEnc'): Pair | null {
    const sealed = record(row)?.[half];
    try { return openPair(decryptSecret(typeof sealed === 'string' ? sealed : '')); } catch { return null; }
}

/** The pair `c` was made with; 'unreadable' when SECRETS_ENCRYPTION_KEY does not open what is saved, 'gone' when it is not there any more. */
export async function readPair(c: Connection): Promise<Pair | 'unreadable' | 'gone'> {
    const saved = await readRow(LINK_KEY_ROW);
    const [pair, next] = [pairIn(saved), pairIn(saved, 'nextEnc')];
    if (next?.id === c.id) return next;
    if (pair === null) return saved === undefined ? 'gone' : 'unreadable';
    return pair.id === c.id ? pair : 'gone';
}

/** The new key was taken: the one before it is not kept. */
export async function settlePair(id: string): Promise<void> {
    const was = await readRow(LINK_KEY_ROW);
    if (record(was)?.nextEnc === undefined) return;
    await putRow(LINK_KEY_ROW, was, { keyEnc: pairIn(was, 'nextEnc')?.id === id ? record(was)?.nextEnc : record(was)?.keyEnc });
}

/**
 * The pair to connect with in place of `had`, saved before anything is sent so that a lost answer costs nothing: the one there is, or a
 * new one. One that myrsi.org no longer knows is not used again: an old backup holds it too. `another`: two servers speak with the same
 * key, so this one takes a new one. The old one stays beside it and goes on working until the new one is taken.
 */
export async function pairToConnect(had: Connection | null, another = false): Promise<Pair> {
    for (let tries = 0; tries < 6; tries += 1) {
        const was = await readRow(LINK_KEY_ROW);
        const [pair, next] = [pairIn(was), pairIn(was, 'nextEnc')];
        if (another && next !== null && next.id !== had?.id) return next;
        if (!another && pair !== null && !(had?.stopped && had.id === pair.id)) return pair;
        const made = newPair();
        const sealed = encryptSecret(made.save);
        if (await putRow(LINK_KEY_ROW, was, another && pair !== null ? { keyEnc: record(was)?.keyEnc, nextEnc: sealed } : { keyEnc: sealed })) return made.pair;
    }
    throw new Error('the key for myrsi.org could not be saved');
}
