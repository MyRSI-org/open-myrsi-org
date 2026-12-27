// One call to myrsi.org about alliances, and what becomes of its answer. The order is what keeps both sides right when a call or an answer
// is lost: a hold first, then what they say, then in one transaction what they took of ours, their list of alliances and the ticket
// (myrsi_ally_close). What fails before that leaves the ticket unspoken, and they say all of it again.
import {
    ALLY_LIMITS, ALLY_VERSION, itemBytesLeft, type AllyAnswer, type AllyCallBody, type AllyCode, type AllyItem, type AllyKind, type ReadItem, type TookEntry,
} from '../allyLink.js';
import type { Pair } from '../myrsiLink/wire.js';
import { operationsChanged } from '../link/store.js';
import { APP_VERSION } from '../version.js';
import { NotNow, type KindModule } from './kind.js';
import { KINDS, refreshLists, settleLists, takesNow, wantsNow } from './kinds.js';
import { tellEnded } from './notices.js';
import { ENDED_DAYS, rollOf } from './roll.js';
import { allyRow, closeAnswer, dropMark, endedAllies, holdAll, liveAllies, log, partnersChanged, patchState, readAllyState, setReachable, waitingMarks, type AllyRow, type Mark } from './store.js';
import { exchange } from './wire.js';

export type Said = 'ok' | 'unreachable' | 'unread' | AllyCode;
/** `next`: how long until the next call, in ms. */
export interface Came { said: Said; next: number; moved: boolean }

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const DAY = 24 * 60 * MINUTE;
/** No answer at all, or one that asks for patience: a fifth either way, so that servers do not all come back at once. */
const WAITS = [1, 2, 5, 10, 30].map((m) => m * MINUTE);
const waitAfter = (failures: number): number => WAITS[Math.min(Math.max(failures, 1), WAITS.length) - 1] * (0.8 + Math.random() * 0.4);
/** Their word that nothing passes for now. */
const ASKED_TO_WAIT: Partial<Record<AllyCode, number>> = { paused: 5 * MINUTE, closed: 10 * MINUTE, clock: 10 * MINUTE, unknown: 60 * MINUTE, update: 60 * MINUTE, shape: 60 * MINUTE, too_large: 60 * MINUTE };

/** Goes out whatever is held. */
const ALWAYS: ReadonlySet<string> = new Set(['ask', 'answer', 'end']);
/** Not taken this time, and said again. Everything else they refuse is over. */
const LATER: ReadonlySet<AllyCode> = new Set<AllyCode>(['slow_down', 'try_again', 'paused']);
const isLater = (kind: string, code: AllyCode | null): boolean => code !== null && (LATER.has(code) || (kind === 'list' && code === 'full'));
/** What we ask for has no mark: it is found anew at each call. Numbers no mark ever has. */
const WANTS_FROM = 2 ** 50;
/** Less than this is no room for anything more. */
const NO_ROOM = 256;
const moduleOf = (kind: string): KindModule<AllyKind> | null => (Object.hasOwn(KINDS, kind) ? (KINDS as unknown as Record<string, KindModule<AllyKind>>)[kind] : null);

/** The newest time said: each call's is later. Forgotten once they say that it is wrong, or a clock put right would go on saying it for as long as it was ahead. */
let lastTime = 0;
/** Items of theirs that could not be stored, and how often. */
const failed = new Map<string, number>();
const TRIES = 3;
/** Marks of ours that they put off, each said in the log once: it may be for days, and is asked every minute. */
const putOff = new Set<number>();
export function forgetExchange(): void { lastTime = 0; failed.clear(); putOff.clear(); }

// ── What we say ────────────────────────────────────────────────────────────────────────────────────────────────────────

interface Ours { items: AllyItem[]; marks: Map<number, string>; left: boolean }

async function collect(rows: ReadonlyMap<string, AllyRow>, marks: readonly Mark[], call: Omit<AllyCallBody, 'items'>, onlyEnds: boolean): Promise<Ours> {
    const out: Ours = { items: [], marks: new Map(), left: false };
    let room = itemBytesLeft(call);
    const put = (n: number, kind: string, pair: string, body: object): boolean => {
        const item = { n, kind, pair, ...body } as unknown as AllyItem;
        const bytes = Buffer.byteLength(JSON.stringify(item), 'utf8') + 1;
        if (bytes > room || out.items.length >= ALLY_LIMITS.items) return false;
        out.items.push(item);
        room -= bytes;
        return true;
    };
    for (const mark of marks) {
        if (onlyEnds && mark.kind !== 'end') continue;
        if (room < NO_ROOM || out.items.length >= ALLY_LIMITS.items) { out.left = true; break; }
        const of = moduleOf(mark.kind);
        const ally = rows.get(mark.peer_id) ?? await allyRow(mark.peer_id);
        if (!of || !ally) { await dropMark(mark.n); continue; }
        if (!ALWAYS.has(mark.kind) && (ally.status !== 'Active' || ally.held_why !== null)) continue;
        try {
            const body = await of.collect(ally, mark, room);
            if (body === 'off') continue;
            if (body === 'drop') await dropMark(mark.n);
            else if (body === 'wait' || !put(mark.n, mark.kind, ally.id, body)) out.left = out.left || out.items.length > 0;
            else out.marks.set(mark.n, mark.kind);
        } catch (err) {
            // It waits, and holds up nothing behind it
            log.warn('something for an ally could not be read', { partnerId: ally.id, what: mark.kind, kind: err instanceof Error ? err.name : typeof err });
        }
    }
    if (onlyEnds) return out;
    let n = WANTS_FROM;
    for (const want of await wantsNow([...rows.values()].filter((r) => r.status === 'Active'))) {
        const { pair, ...body } = want;
        if (!put(n, 'want', pair, body)) { out.left = true; break; }
        n += 1;
    }
    return out;
}

// ── What they say ──────────────────────────────────────────────────────────────────────────────────────────────────────

const nameOfItem = (i: AllyItem): string => `${i.kind}:${'pair' in i ? i.pair : ''}:${'op' in i ? i.op : ''}${'id' in i ? i.id : ''}`;

/** 'again': something could not be stored; 'later': something is switched off here since they were told what this server takes. Either is to be said again.
 * One that never can be stored is passed by after a few times, or nothing after it would come. */
async function fileAll(items: readonly ReadItem[]): Promise<'all' | 'later' | 'again'> {
    const left = { later: false, again: false };
    for (const read of items) {
        if ('refused' in read) { log.info('something of an ally was not understood', { refused: read.refused }); continue; }
        const { item } = read;
        const of = moduleOf(item.kind);
        if (!of || !('pair' in item)) continue;
        const name = nameOfItem(item);
        try {
            await of.file(await allyRow(item.pair), item);
            failed.delete(name);
        } catch (err) {
            const times = (failed.get(name) ?? 0) + 1;
            if (failed.size > 1_000) failed.clear();
            failed.set(name, times);
            const later = err instanceof NotNow;
            if (times < TRIES) left[later ? 'later' : 'again'] = true;
            if (!later) log.warn('something of an ally was not stored', { partnerId: item.pair, what: item.kind, times, kind: err instanceof Error ? err.name : typeof err, code: (err as { code?: unknown }).code ?? null });
        }
    }
    return left.again ? 'again' : left.later ? 'later' : 'all';
}

// ── The call ───────────────────────────────────────────────────────────────────────────────────────────────────────────

const refusedOf = (took: readonly TookEntry[], n: number): AllyCode | null | undefined => took.find((t) => t[0] === n)?.[1];

/** `onlyEnds`: the module is off or the site is closed, and only what takes back still goes. */
export async function callMyrsi(pair: Pair, onlyEnds: boolean): Promise<Came> {
    const state = await readAllyState();
    const now = Date.now();
    const [live, ended] = await Promise.all([liveAllies(), endedAllies(now - ENDED_DAYS * DAY)]);
    // Notes what goes out of ours, so before the marks are read
    if (!onlyEnds) await refreshLists(live, now);
    const marks = await waitingMarks();
    const rows = [...live, ...ended];
    const roll = rollOf(rows, new Set(marks.filter((m) => m.kind === 'answer').map((m) => m.peer_id)), now);
    const takes = onlyEnds ? [] : (await takesNow()).filter((k) => k !== 'ask' || (state.switched_on && state.takes_requests));
    const head = { v: ALLY_VERSION, edition: APP_VERSION.slice(0, 20), takes: [...takes], ticket: state.ticket, restored: state.restored, roll, trades: [], listings: [] } satisfies Omit<AllyCallBody, 'items'>;
    const ours = await collect(new Map(rows.map((r) => [r.id, r])), marks, head, onlyEnds);

    const time = Math.max(Date.now(), lastTime + 1);
    lastTime = time;
    const answer = await exchange(pair, time, JSON.stringify({ ...head, items: ours.items } satisfies AllyCallBody));
    if (!answer?.ok) return refused(answer, state.failures, state.last_ok_at);
    return settled(answer, ours, state.failures);
}

async function refused(answer: Extract<AllyAnswer, { ok: false }> | null, failures: number, lastOkAt: string | null): Promise<Came> {
    const said: Said = answer?.code ?? 'unreachable';
    if (said === 'clock') lastTime = 0;
    const next = (answer && ASKED_TO_WAIT[answer.code]) ?? waitAfter(failures + 1);
    // Nothing of ours changes on a refusal: told `replaces`, this server may not even be the one its alliances are with
    // Why nothing passes stays as it was said last until a call is taken: one that only came too soon says nothing about it
    await patchState({ paused: !answer || !(answer.code in ASKED_TO_WAIT) ? undefined : answer.code === 'paused' ? answer.paused ?? 'paused' : answer.code, failures: failures + 1, next_at: new Date(Date.now() + next).toISOString() });
    if (failures === 0) log.info('myrsi.org did not take the call about alliances', { said, paused: answer?.paused ?? null });
    if (lastOkAt !== null && Date.now() - Date.parse(lastOkAt) > SILENT_DAYS * DAY) await setReachable(false);
    return { said, next, moved: false };
}
/** Without a word from myrsi.org for this long, its orgs' operations are not shown as if they stood. */
const SILENT_DAYS = 30;

async function settled(answer: Extract<AllyAnswer, { ok: true }>, ours: Ours, failures: number): Promise<Came> {
    if (answer.hold !== null && await holdAll(answer.hold, 'other_side')) partnersChanged();
    const filed = await fileAll(answer.items);
    if (filed !== 'all') {
        const next = filed === 'later' ? 2 * SECOND : waitAfter(failures + 1);
        await patchState({ ...(filed === 'later' ? {} : { failures: failures + 1 }), next_at: new Date(Date.now() + next).toISOString() });
        return { said: 'unread', next, moved: true };
    }
    const took = [...ours.marks].flatMap(([n, kind]): Array<[number, AllyCode | null]> => {
        const code = refusedOf(answer.took, n);
        const later = isLater(kind, code ?? null);
        if (code && !(later && putOff.has(n))) log.info('myrsi.org did not take something', { what: kind, said: code });
        if (later) { if (putOff.size > 1_000) putOff.clear(); putOff.add(n); }
        return code === undefined || later ? [] : [[n, code]];
    });
    const more = answer.more || (ours.left && took.length > 0);
    const next = more ? 2 * SECOND : Math.max(2 * SECOND, answer.next);
    const { ended, lowered } = await closeAnswer(answer.ticket, took, answer.roll, new Date(Date.now() + next).toISOString());
    if (failures > 0) { await setReachable(true); partnersChanged(); }
    if (ended.length + lowered.length > 0) {
        partnersChanged();
        operationsChanged();
        await tellEnded(ended);
    }
    await settleLists();
    return { said: 'ok', next, moved: answer.items.length > 0 || took.length > 0 };
}
