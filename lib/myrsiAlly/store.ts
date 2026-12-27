// What every part of the alliances on myrsi.org shares: the rows, the acts of the database (their rules are in its functions: which state
// takes what, what is held, what is sent), and whether this database has them yet.
import { ALLY_LIMITS } from '../allyLink.js';
import { ORG, handleSupabaseError, log as linkLog, operationsChanged, partnersChanged, refuse, supabase } from '../link/store.js';

export { ORG, handleSupabaseError, partnersChanged, refuse, supabase };
export const log = linkLog.child({ via: 'myrsi' });

/** What stands where another partner has its address. Nothing here has one to call. */
export const MYRSI_ADDRESS = 'myrsi:';
export const isMyrsi = (r: { base_url?: unknown }): boolean => typeof r.base_url === 'string' && r.base_url.startsWith(MYRSI_ADDRESS);

/** Why an alliance is held: nothing of ours goes out until somebody who signs for the org says so. */
export type HeldWhy = 'restored' | 'key' | 'copies' | 'doubt' | 'state' | 'other_side';

/** What one side shares, as the wire has it. */
export interface TheirShare { reports: boolean; advisories: boolean; bulletins: boolean; places: boolean; operations: boolean; upTo: number; levels: Array<{ n: number; name: string }> }
export interface RecordIds { reports: string[]; warrants: string[]; bulletins: string[] }

export const ALLY_COLS = 'id, label, peer_org_name, status, asked_by_us, share_version, share_hash, their_version, their_hash, revoked_at, held_why, channels, outbound_max_clearance, inbound_max_clearance, their_share, list_hash, list_made_at';
export interface AllyRow {
    id: string; label: string; peer_org_name: string | null; status: 'Pending' | 'Active' | 'Dissolved'; asked_by_us: boolean | null; share_version: number; share_hash: string | null; their_version: number; their_hash: string | null;
    revoked_at: string | null; held_why: HeldWhy | null; channels: Record<string, unknown> | null; outbound_max_clearance: number; inbound_max_clearance: number;
    their_share: TheirShare | null; list_hash: string | null; list_made_at: string | null;
}
export interface Mark { n: number; peer_id: string; kind: string; ref: string; payload: Record<string, unknown> | null }
export interface AllyState { ticket: string | null; restored: boolean; hold_seen: number; switched_on: boolean; takes_requests: boolean; paused: string | null; last_ok_at: string | null; next_at: string | null; failures: number }

// ── Whether the database has them ──────────────────────────────────────────────────────────────────────────────────────

let there = false;
let lookedAt = 0;
const LOOK_AGAIN_MS = 30_000;
/** Column or table missing, as the REST layer and Postgres say it. */
const NOT_THERE = new Set(['42703', '42P01', 'PGRST204', 'PGRST205', 'PGRST202']);
/** False on a database of 16.0.10 that has not had update-16.1.sql. Once there, it stays. A read that failed throws. */
export async function hasAllyTables(now = Date.now()): Promise<boolean> {
    if (there) return true;
    if (now - lookedAt < LOOK_AGAIN_MS) return false;
    const { error } = await supabase.from('myrsi_ally_state').select('ticket').limit(1);
    if (error && !NOT_THERE.has(error.code ?? '')) handleSupabaseError({ error, message: 'Alliances on myrsi.org could not be read' });
    if (error) lookedAt = now; else there = true;
    return there;
}
export function _forgetAllyTables(): void { there = false; lookedAt = 0; }
export const UPDATE_WORDS = 'The database needs an update for alliances on myrsi.org: run update-16.1.sql in the SQL Editor of Supabase.';

// ── Rows ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

const rows = ({ data, error }: { data: unknown; error: Parameters<typeof handleSupabaseError>[0]['error'] }): AllyRow[] => {
    handleSupabaseError({ error, message: 'The alliances could not be read' });
    return (data ?? []) as AllyRow[];
};
/** Active, and asked for on either side. The database lets no more than LIVE_MAX be. */
export const liveAllies = async (): Promise<AllyRow[]> =>
    rows(await supabase.from('alliance_peers').select(ALLY_COLS).eq('organization_id', ORG).eq('via', 'myrsi').neq('status', 'Dissolved').order('id', { ascending: true }).limit(LIVE_MAX * 2));
/** The last that ended, for the list we send: a side that was put back from a backup hears of the end from it. */
export const endedAllies = async (sinceMs: number): Promise<AllyRow[]> =>
    rows(await supabase.from('alliance_peers').select(ALLY_COLS).eq('organization_id', ORG).eq('via', 'myrsi').eq('status', 'Dissolved').gte('revoked_at', new Date(sinceMs).toISOString()).order('revoked_at', { ascending: false }).limit(ALLY_LIMITS.roll - LIVE_MAX * 2));
/** Active ones that are held: nothing goes to them until somebody resumes it. */
export const resumable = async (): Promise<string[]> => (await liveAllies()).filter((a) => a.status === 'Active' && a.held_why !== null).map((a) => a.id);
/** What we may share changed for all of them: the lists are looked at in the next call, not in a quarter of an hour. */
export async function listsSooner(): Promise<void> {
    const { error } = await supabase.from('alliance_peers').update({ list_made_at: null }).eq('organization_id', ORG).eq('via', 'myrsi').eq('status', 'Active');
    handleSupabaseError({ error, message: 'The alliances were not saved' });
}
export async function allyRow(id: string): Promise<AllyRow | null> {
    const { data, error } = await supabase.from('alliance_peers').select(ALLY_COLS).eq('organization_id', ORG).eq('id', id).eq('via', 'myrsi').maybeSingle();
    handleSupabaseError({ error, message: 'The alliance could not be read' });
    return data as unknown as AllyRow | null;
}
/** Every row of a read, however many: the server cuts each answer. The read is in the order of its key and goes on behind the last row it had, or past the `had` rows before. */
export async function allRows<T>(message: string, read: (last: T | null, had: number) => PromiseLike<{ data: unknown; error: Parameters<typeof handleSupabaseError>[0]['error'] }>): Promise<T[]> {
    const out: T[] = [];
    for (;;) {
        const { data, error } = await read(out.at(-1) ?? null, out.length);
        handleSupabaseError({ error, message });
        const some = (data ?? []) as T[];
        if (some.length === 0) return out;
        out.push(...some);
    }
}
export const PAGE = 1_000;
/** Oldest first. What does not fit into one call is there for the next. All of them: what is switched off may wait for long, and holds up nothing behind it. */
export const waitingMarks = (): Promise<Mark[]> => allRows<Mark>('What waits for myrsi.org could not be read', (last) =>
    supabase.from('myrsi_ally_marks').select('n, peer_id, kind, ref, payload').eq('organization_id', ORG).gt('n', last?.n ?? 0).order('n', { ascending: true }).limit(PAGE));
/** Its list of what stands, as it said it last: up to 2,000 numbers, so it is read alone. */
export async function theirList(id: string): Promise<RecordIds | null> {
    const { data, error } = await supabase.from('alliance_peers').select('their_list').eq('organization_id', ORG).eq('id', id).eq('via', 'myrsi').maybeSingle();
    handleSupabaseError({ error, message: 'What an ally lists could not be read' });
    return (data?.their_list as RecordIds | null | undefined) ?? null;
}
/** Those whose list has not been followed here yet, one that ended with "take back" too. */
export async function openLists(): Promise<Array<{ id: string; their_list: RecordIds | null }>> {
    const { data, error } = await supabase.from('alliance_peers').select('id, their_list').eq('organization_id', ORG).eq('via', 'myrsi').eq('their_list_open', true).order('id', { ascending: true }).limit(10);
    handleSupabaseError({ error, message: 'What allies list could not be read' });
    return (data ?? []) as unknown as Array<{ id: string; their_list: RecordIds | null }>;
}
/** Whether myrsi.org is there at all: its orgs' operations are shown only while it is (lib/link/guest.ts). */
export async function setReachable(on: boolean): Promise<void> {
    const { data, error } = await supabase.from('alliance_peers').update({ pairing_state: on ? 'active' : 'refused' }).eq('organization_id', ORG).eq('via', 'myrsi').eq('status', 'Active').neq('pairing_state', on ? 'active' : 'refused').select('id');
    handleSupabaseError({ error, message: 'How myrsi.org stands was not saved' });
    if ((data ?? []).length > 0) operationsChanged();
}
export async function patchAlly(id: string, patch: Record<string, unknown>): Promise<void> {
    const { error } = await supabase.from('alliance_peers').update(patch).eq('organization_id', ORG).eq('id', id).eq('via', 'myrsi');
    handleSupabaseError({ error, message: 'The alliance was not saved' });
}

// ── The database's acts ────────────────────────────────────────────────────────────────────────────────────────────────

async function act<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    const { data, error } = await supabase.rpc(name, args);
    handleSupabaseError({ error, message: 'The alliance was not changed' });
    return data as T;
}
export type Done = 'done' | 'again' | 'gone' | 'state' | 'full' | 'closed' | 'filed';
export const LIVE_MAX = 100;
export const readAllyState = (): Promise<AllyState> => act('myrsi_ally_now');
export const holdAll = (number: number | null, why: HeldWhy): Promise<boolean> => act('myrsi_ally_hold', { p_number: number, p_why: why });
export const newKeyForAllies = (): Promise<void> => act('myrsi_ally_new_key');
export const leaveAllies = (): Promise<number> => act('myrsi_ally_leave');
export const fileAsk = (id: string, label: string, to: string | null, code: string | null, name: string, message: string | null): Promise<Done> =>
    act('myrsi_ally_ask', { p_peer: id, p_label: label, p_to: to, p_code: code, p_name: name, p_message: message, p_most: LIVE_MAX });
export const fileAsked = (id: string, label: string, message: string | null): Promise<Done> => act('myrsi_ally_asked', { p_peer: id, p_label: label, p_message: message, p_most: LIVE_MAX });
export const fileAnswer = (id: string, byUs: boolean, yes: boolean): Promise<Done> => act('myrsi_ally_answer', { p_peer: id, p_by_us: byUs, p_yes: yes });
export const fileEnd = (id: string, byUs: boolean, takeBack: boolean): Promise<Done> => act('myrsi_ally_end', { p_peer: id, p_by_us: byUs, p_take_back: takeBack });
export const fileShare = (id: string, channels: Record<string, boolean>, upTo: number): Promise<Done> => act('myrsi_ally_share', { p_peer: id, p_channels: channels, p_up_to: upTo });
export const fileResume = (id: string): Promise<Done> => act('myrsi_ally_resume', { p_peer: id });
/** False where the alliance is not active: then there is nothing to send. */
export const markAlly = (id: string, kind: string, ref = '', payload: Record<string, unknown> | null = null): Promise<boolean> => act('myrsi_ally_mark', { p_peer: id, p_kind: kind, p_ref: ref, p_payload: payload });
export const closeAnswer = (ticket: string, took: unknown[], roll: unknown[], nextAt: string): Promise<{ ended: string[]; lowered: string[]; waits: number }> =>
    act('myrsi_ally_close', { p_ticket: ticket, p_took: took, p_roll: roll, p_next_at: nextAt });

/** Only this much of it goes now. */
export async function shrinkMark(n: number, payload: Record<string, unknown>): Promise<void> {
    const { error } = await supabase.from('myrsi_ally_marks').update({ payload }).eq('organization_id', ORG).eq('n', n);
    handleSupabaseError({ error, message: 'What waits for myrsi.org was not saved' });
}
/** Nothing stands behind it any more: it is not sent. One that was marked again meanwhile has another number and stays. */
export async function dropMark(n: number): Promise<void> {
    const { error } = await supabase.from('myrsi_ally_marks').delete().eq('organization_id', ORG).eq('n', n);
    handleSupabaseError({ error, message: 'What waits for myrsi.org was not cleared' });
}
export async function patchState(patch: Partial<Pick<AllyState, 'switched_on' | 'takes_requests' | 'paused' | 'next_at' | 'failures'>>): Promise<void> {
    const { error } = await supabase.from('myrsi_ally_state').update(patch).eq('organization_id', ORG).eq('id', true);
    handleSupabaseError({ error, message: 'How myrsi.org answered was not saved' });
}
