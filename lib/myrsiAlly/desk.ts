// Alliances on myrsi.org as the screens read them, the two switches in Admin, Connections, and the search for an org there.
import { ALLY_LIMITS, LOOK_PROTOCOL } from '../allyLink.js';
import { nameFrom } from '../link/names.js';
import { stripHtmlSingleLine } from '../textSanitize.js';
import { readConnection, readPair } from '../myrsiLink/store.js';
import { linkIsOn, ownAddress } from '../myrsiLink/wire.js';
import { allyChannels } from './channels.js';
import { listIsCut } from './intel.js';
import { unreadOf } from './messages.js';
import { OFF_WORDS, REPLACES_WORDS, linksFrom, wordsFrom } from './pairs.js';
import { callSoon } from './soon.js';
import { LIVE_MAX, ORG, UPDATE_WORDS, handleSupabaseError, hasAllyTables, liveAllies, patchState, readAllyState, refuse, resumable, supabase, waitingMarks, type AllyRow, type HeldWhy } from './store.js';
import type { AllyDesk, AllyOf, FoundOrg } from './types.js';
import { look } from './wire.js';

const NONE: AllyDesk = { state: 'link', takesRequests: false, paused: null, failures: 0, lastOkAt: null, live: 0, held: 0 };
/** This server speaks to myrsi.org at all: switched on, connected, and at its own address. */
async function connected(): Promise<boolean> {
    if (!linkIsOn()) return false;
    const c = await readConnection();
    return c !== null && !c.stopped && c.owed !== 'leave' && c.address === ownAddress();
}
export async function allyDesk(): Promise<AllyDesk> {
    if (!await hasAllyTables()) return { ...NONE, state: await connected() ? 'update' : 'link' };
    const [state, live, there] = [await readAllyState(), await liveAllies(), await connected()];
    return {
        state: !there ? 'link' : state.switched_on ? 'on' : 'off', takesRequests: state.takes_requests, paused: state.paused, failures: state.failures, lastOkAt: state.last_ok_at,
        live: live.length, held: live.filter((a) => a.held_why !== null).length,
    };
}

export const ENDED_SHOWN = 100;
const OF_COLS = 'id, status, asked_by_us, ask_message, held_why, ended_why, channels, their_share, links';
type OfRow = Pick<AllyRow, 'id' | 'status' | 'asked_by_us' | 'channels' | 'their_share'> & { ask_message: string | null; held_why: HeldWhy | null; ended_why: string | null; links: Record<string, unknown> | null };
/** How each alliance on myrsi.org stands, by partner. A request of ours that met one of theirs is left out: theirs is the one that stands. */
export async function allyOfs(): Promise<Map<string, AllyOf>> {
    const out = new Map<string, AllyOf>();
    if (!await hasAllyTables()) return out;
    const rows = () => supabase.from('alliance_peers').select(OF_COLS).eq('organization_id', ORG).eq('via', 'myrsi');
    const [live, ended, marks] = await Promise.all([rows().neq('status', 'Dissolved').order('id', { ascending: true }).limit(LIVE_MAX * 2), rows().eq('status', 'Dissolved').order('revoked_at', { ascending: false }).limit(ENDED_SHOWN), waitingMarks()]);
    handleSupabaseError({ error: live.error ?? ended.error, message: 'The alliances could not be read' });
    const all = [...(live.data ?? []), ...(ended.data ?? [])] as unknown as OfRow[];
    const unread = await unreadOf(all.filter((r) => r.status === 'Active').map((r) => r.id));
    const waits = new Set(marks.filter((m) => ['ask', 'answer', 'end', 'share'].includes(m.kind)).map((m) => m.peer_id));
    for (const r of all) {
        out.set(r.id, {
            asked: r.status === 'Pending' ? r.asked_by_us ? 'us' : 'them' : null, message: r.ask_message === null ? null : wordsFrom(r.ask_message, ALLY_LIMITS.askChars) || null,
            held: r.held_why, waiting: waits.has(r.id), ended: r.status === 'Dissolved' ? r.ended_why : null, places: allyChannels(r.channels).places, theirs: r.their_share, links: linksFrom(r.links),
            unread: unread.get(r.id) ?? 0, cut: listIsCut(r.id),
        });
    }
    return out;
}
export const CROSSED = 'refused:crossed';

/** Every alliance that is held, shared again as it was. */
export async function resumeAll(resume: (id: string) => Promise<void>): Promise<number> {
    const held = await resumable();
    for (const id of held) await resume(id);
    return held.length;
}

// ── Admin, Connections ─────────────────────────────────────────────────────────────────────────────────────────────────

export const ALLY_SWITCHES = ['allies', 'requests'] as const;
export type AllySwitch = typeof ALLY_SWITCHES[number];
/** False where it was so already. */
export async function switchAllies(which: AllySwitch, on: boolean): Promise<boolean> {
    if (!await hasAllyTables()) throw refuse(UPDATE_WORDS, 'link.refused', {}, 409);
    const state = await readAllyState();
    if (state.paused === 'replaces') throw refuse(REPLACES_WORDS, 'link.refused', {}, 409);
    if ((which === 'allies' ? state.switched_on : state.takes_requests) === on) return false;
    if (which === 'allies' && !on) {
        const n = (await liveAllies()).length;
        if (n > 0) throw refuse(n === 1 ? 'End the alliance on myrsi.org first.' : `End the ${n} alliances on myrsi.org first.`, 'link.refused', {}, 409);
    }
    await patchState(which === 'allies' ? { switched_on: on } : { takes_requests: on });
    callSoon();
    return true;
}

// ── The search ─────────────────────────────────────────────────────────────────────────────────────────────────────────

const FOUND_MOST = 50;
export const NOT_CONNECTED_WORDS = 'This server is not connected to myrsi.org.';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const short = (v: unknown, most: number): string | null => (typeof v === 'string' ? stripHtmlSingleLine(v, most) || null : null);

export function foundFrom(raw: unknown): FoundOrg | null {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const o = raw as Record<string, unknown>;
    const name = nameFrom(o.name, ALLY_LIMITS.nameChars);
    if (typeof o.id !== 'string' || !UUID.test(o.id) || name === '') return null;
    const links = linksFrom({ rsi: o.rsi, discord: o.discord, web: o.web, focus: o.focus });
    return {
        id: o.id, name, description: wordsFrom(o.description, 300) || null, focus: links.focus ?? [], recruitment: short(o.recruitment, 40),
        members: typeof o.members === 'number' && Number.isSafeInteger(o.members) && o.members >= 0 ? o.members : null, rsi: links.rsi ?? null, discord: links.discord ?? null, web: links.web ?? null,
    };
}
let lastLook = 0;
export async function findOrgs(rawWords: unknown, rawAfter: unknown): Promise<{ orgs: FoundOrg[]; after: string | null }> {
    if (!await hasAllyTables()) throw refuse(UPDATE_WORDS, 'link.refused', {}, 409);
    const c = await connected() ? await readConnection() : null;
    const pair = c && await readPair(c);
    if (!pair || typeof pair === 'string') throw refuse(NOT_CONNECTED_WORDS, 'link.refused', {}, 409);
    if (!(await readAllyState()).switched_on) throw refuse(OFF_WORDS, 'link.refused', {}, 409);
    const words = stripHtmlSingleLine(rawWords, 80);
    const after = typeof rawAfter === 'string' && rawAfter !== '' && rawAfter.length <= 200 ? rawAfter : null;
    lastLook = Math.max(Date.now(), lastLook + 1);
    const got = await look(pair, lastLook, { v: 1, ask: 'find', words, after });
    const a = got?.json as { look?: unknown; ok?: unknown; orgs?: unknown; after?: unknown; code?: unknown } | null | undefined;
    if (got?.status !== 200 || a?.look !== LOOK_PROTOCOL || a.ok !== true || !Array.isArray(a.orgs)) {
        throw refuse(a?.code === 'slow_down' ? 'Too many searches. Wait a minute.' : a?.code === 'update' ? 'Update this server to use alliances on myrsi.org.' : 'myrsi.org did not answer. Try again in a minute.', 'link.refused', {}, 502);
    }
    return { orgs: a.orgs.slice(0, FOUND_MOST).map(foundFrom).filter((o): o is FoundOrg => o !== null), after: typeof a.after === 'string' && a.after.length <= 200 ? a.after : null };
}
