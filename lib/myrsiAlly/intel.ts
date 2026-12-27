// Intelligence with an org on myrsi.org. Each side says which records the other may have now, as one whole list; the other closes what is
// not on it and asks for what it lacks. What leaves is judged when it leaves, by the rules every partner is given things under
// (lib/link/share.ts). What comes is stored by the same import as any partner's, under "Accept up to" and our own markers.
import { createHash } from 'node:crypto';
import { moduleSwitchOf } from '../db/common.js';
import { feedCaveatsWhole, feedMarkerCodes, importPartnerAnswer } from '../db/intel.js';
import { feedHoldsBlock } from '../db/intelSources.js';
import { feedLevelOf } from '../intelFeedImport.js';
import { ALLY_LIMITS, type ItemOf } from '../allyLink.js';
import { followChanges } from '../link/followed.js';
import { KINDS, deletedHere, heldAmong, heldFrom, knownOf, numberOf, sift, type Kind, type Lists } from '../link/held.js';
import { nameOf } from '../link/names.js';
import { bulletinIdFor, isNumber } from '../bulletinIds.js';
import { intelFor, standingFor, type Given } from '../link/share.js';
import { roomToday, setAlert, storedToday } from '../link/state.js';
import { DAY_FULL_WORDS } from '../link/intelIn.js';
import { closeWithdrawn, closedAsWithdrawn } from '../link/withdrawn.js';
import { AROUND, bytesOf, type KindModules } from './kind.js';
import { askedOps } from './ops.js';
import { allyChannels } from './channels.js';
import { ORG, handleSupabaseError, log, markAlly, openLists, patchAlly, shrinkMark, supabase, theirList, type AllyRow, type RecordIds } from './store.js';

/** We take in every kind an ally shares: it decides that, and "Accept up to" and our markers decide the rest. */
const ALL = { reports: true, warrants: true, bulletins: true } as const;
const NONE = (): RecordIds => ({ reports: [], warrants: [], bulletins: [] });
const countOf = (r: RecordIds): number => KINDS.reduce((n, k) => n + r[k].length, 0);
const BULLETINS_A_DAY = 50;
const LIST_AGAIN_MS = 15 * 60_000;
/** Lists made anew in one call. The next one makes the others. */
const LISTS_AT_ONCE = 3;
const ASK_AGAIN_MS = 10 * 60_000;
const ASKS = 3;
const IMPORT_MS = 20_000;

const intelOn = async (): Promise<boolean> => await moduleSwitchOf(ORG, 'intel') === true;
const givenTo = (a: AllyRow): Given => ({ id: a.id, channels: allyChannels(a.channels), outboundMaxClearance: a.outbound_max_clearance });
const sharesAny = (a: AllyRow): boolean => { const c = allyChannels(a.channels); return c.reports || c.warrants || c.bulletins; };

// ── Ours ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

interface Built { at: number; under: string; ids: RecordIds; hash: string; cut: boolean; /** How each is kept: its level, its markers and a bulletin's end. */ kept: Map<string, string>; guarded: Set<string> }
const built = new Map<string, Built>();
const FRESH_MS = 60_000;
/** For tests: as a server that has just started. */
export function forgetAllyIntel(): void { built.clear(); desires.clear(); revisions.clear(); skipped.clear(); bulletinsIn.clear(); }

async function build(a: AllyRow): Promise<Built> {
    const under = JSON.stringify([a.share_version, a.share_hash]);
    const had = built.get(a.id);
    if (had && had.under === under && Date.now() - had.at < FRESH_MS) return had;
    const at = Date.now();
    const all = await standingFor(givenTo(a));
    const rows = KINDS.flatMap((kind) => all[kind].map(({ mark: [id, level, codes, end], made }) => ({ kind, id: id.toLowerCase(), made, guarded: level > 0 || codes.length > 0, how: JSON.stringify([level, [...codes].sort(), end]) })));
    // Newest first, where there is more than one list holds
    rows.sort((x, y) => Date.parse(y.made) - Date.parse(x.made) || (x.id < y.id ? -1 : 1));
    const on = rows.slice(0, ALLY_LIMITS.records);
    const ids = NONE();
    for (const r of on) ids[r.kind].push(r.id);
    const kept = new Map(on.map((r) => [`${r.kind}:${r.id}`, r.how]));
    const hash = createHash('sha256').update([...kept].map(([k, how]) => `${k} ${how}`).sort().join('\n')).digest('hex');
    const b: Built = { at, under, ids, hash, cut: rows.length > on.length, kept, guarded: new Set(on.filter((r) => r.guarded).map((r) => `${r.kind}:${r.id}`)) };
    built.set(a.id, b);
    return b;
}
/** Whether more stands than one list holds: the page says that only the newest go. */
export const listIsCut = (partnerId: string): boolean => built.get(partnerId)?.cut === true;

const idsOf = (keys: readonly string[]): RecordIds => {
    const out = NONE();
    for (const key of keys) { const at = key.indexOf(':'); out[key.slice(0, at) as Kind].push(key.slice(at + 1)); }
    return out;
};
/** Records on their way to an ally, a hundred at a time. The same hundred twice is one. */
async function sendRecords(a: AllyRow, keys: readonly string[]): Promise<void> {
    for (let i = 0; i < keys.length; i += ALLY_LIMITS.recordsAtOnce) {
        const part = [...keys.slice(i, i + ALLY_LIMITS.recordsAtOnce)].sort();
        await markAlly(a.id, 'intel', createHash('sha256').update(part.join(' ')).digest('hex').slice(0, 24), { ...idsOf(part) });
    }
}

/**
 * Looks again at what an ally may have, every quarter of an hour. A list that changed goes out, and what is protected better than when it
 * was sent goes with it: their copy follows only what it is told. After a restart nobody knows what changed, so all that is protected goes.
 */
export async function refreshLists(allies: readonly AllyRow[], now = Date.now()): Promise<void> {
    const due = allies.filter((a) => a.status === 'Active' && a.held_why === null && a.list_hash !== null && sharesAny(a) && !(now - Date.parse(a.list_made_at ?? '') < LIST_AGAIN_MS));
    if (due.length === 0 || !await intelOn()) return;
    for (const a of due.slice(0, LISTS_AT_ONCE)) {
        try {
            const before = built.get(a.id);
            const is = await build(a);
            if (is.hash !== a.list_hash) {
                const changed = before && before !== is ? [...is.kept].filter(([k, how]) => before.kept.has(k) && before.kept.get(k) !== how).map(([k]) => k) : [...is.guarded];
                await markAlly(a.id, 'list');
                await sendRecords(a, changed);
            }
            await patchAlly(a.id, { list_hash: is.hash, list_made_at: new Date(now).toISOString() });
        } catch (err) {
            // Nothing is said rather than half of it
            log.warn('what an ally may have could not be listed', { partnerId: a.id, kind: err instanceof Error ? err.name : typeof err });
        }
    }
}

// ── Theirs ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** What of an ally's list is not here and is asked for. */
interface Desire { under: string; how: string; left: Map<string, { kind: Kind; id: string }>; asked: Map<string, { at: number; times: number }> }
const desires = new Map<string, Desire>();
/** Goes up with each list that is filed. */
const revisions = new Map<string, number>();
const keyOf = (kind: Kind, id: string): string => `${kind}:${id.toLowerCase()}`;

/** Records kept out, by why: the code of a marker we do not have, or '' for a level above what we accept. */
const skipped = new Map<string, Map<string, string>>();
export function skippedWords(out: ReadonlyMap<string, string>): string | null {
    const n = (of: number): string => `${of} held back`;
    const codes = [...new Set([...out.values()].filter(Boolean))].sort();
    const caveats = [...out.values()].filter(Boolean).length, levels = out.size - caveats;
    return [caveats > 0 ? `${n(caveats)}: unknown caveat ${codes.slice(0, 5).join(', ')}` : '', levels > 0 ? `${n(levels)}: above the level accepted` : ''].filter(Boolean).join('. ') || null;
}
const skippedOf = (id: string): Map<string, string> => { const s = skipped.get(id) ?? new Map<string, string>(); skipped.set(id, s); return s; };

type Marker = { id: number; code: string };
async function ourMarkers(): Promise<Marker[]> {
    const { data, error } = await supabase.from('security_limiting_markers').select('id, code').eq('organization_id', ORG).order('id', { ascending: true }).limit(1000);
    handleSupabaseError({ error, message: 'Our markers could not be read' });
    return (data ?? []) as Marker[];
}
const howOf = (a: AllyRow, markers: readonly Marker[]): string => JSON.stringify([a.inbound_max_clearance, markers.map((m) => m.code).sort()]);

async function desireOf(a: AllyRow, how: string): Promise<Desire> {
    // One blocked here wants nothing, and wants all of it again once it is not
    const blocked = await feedHoldsBlock(ORG, a.id, null);
    const under = `${revisions.get(a.id) ?? 0} ${blocked} ${how}`;
    const had = desires.get(a.id);
    if (had?.under === under) return had;
    const list = await theirList(a.id);
    // More is accepted now, or another marker is known: what was asked for in vain is asked for at once
    const d: Desire = { under, how, left: new Map(), asked: had?.how === how ? had.asked : new Map() };
    if (list && countOf(list) > 0 && !blocked) {
        const [held, deleted, closed] = [await heldFrom(a.id, ALL), await deletedHere(a.id), await closedAsWithdrawn(a.id)];
        const known = knownOf(a.id, how);
        for (const kind of KINDS) {
            for (const id of list[kind]) {
                const key = numberOf(kind, a.id, id);
                if (key === null || deleted.has(key) || known.here.has(key) || known.passed.has(key)) continue;
                // Closed while they did not list it: it stands again once the record itself said how it is kept now
                if (!held.keys.has(key) || closed[kind].has(key.slice(kind.length + 1))) d.left.set(keyOf(kind, id), { kind, id });
            }
        }
    }
    const names = new Set(list ? KINDS.flatMap((k) => list[k].map((id) => keyOf(k, id))) : []);
    const out = skippedOf(a.id);
    let fewer = false;
    for (const key of out.keys()) if (!names.has(key) || d.left.has(key)) { out.delete(key); fewer = true; }
    if (fewer) await setAlert(a.id, skippedWords(out));
    desires.set(a.id, d);
    return d;
}

/** The records to ask an ally for in this call. One they do not send after a few times is not asked for until their list changes. */
export async function wantedRecords(allies: readonly AllyRow[]): Promise<Map<string, RecordIds>> {
    const out = new Map<string, RecordIds>();
    const live = allies.filter((a) => a.their_share !== null && a.held_why === null);
    if (live.length === 0 || !await intelOn()) return out;
    const markers = await ourMarkers();
    const now = Date.now();
    for (const a of live) {
        try {
            const d = await desireOf(a, howOf(a, markers));
            if (d.left.size === 0) continue;
            if (roomToday(a.id) === 0) { await setAlert(a.id, DAY_FULL_WORDS); continue; }
            const ask: string[] = [];
            for (const key of d.left.keys()) {
                const was = d.asked.get(key);
                if (was && now - was.at < ASK_AGAIN_MS) continue;
                if (was && was.times >= ASKS) { d.left.delete(key); d.asked.delete(key); continue; }
                ask.push(key);
                d.asked.set(key, { at: now, times: (was?.times ?? 0) + 1 });
                if (ask.length >= ALLY_LIMITS.recordsAtOnce) break;
            }
            if (ask.length > 0) out.set(a.id, idsOf(ask));
        } catch (err) {
            log.warn('what an ally lists could not be compared', { partnerId: a.id, kind: err instanceof Error ? err.name : typeof err });
        }
    }
    return out;
}

/** Closes here what an ally no longer lists. Nothing stands again by a list alone. */
export async function followLists(): Promise<void> {
    for (const { id, their_list } of await openLists()) {
        const list = their_list ?? NONE();
        const closed = await closedAsWithdrawn(id);
        if (await closeWithdrawn(id, ALL, list, new Set(stillClosed(id, list, closed)))) await patchAlly(id, { their_list_open: false });
    }
}
const stillClosed = (partnerId: string, list: RecordIds, closed: Record<Kind, Set<string>>): string[] => KINDS.flatMap((kind) => list[kind].filter((id) => closed[kind].has(kind === 'bulletins' ? bulletinIdFor(partnerId, id) ?? '' : id.toLowerCase())));

const bulletinsIn = new Map<string, { day: string; n: number }>();
function bulletinRoom(id: string, take: number): number {
    const day = new Date().toISOString().slice(0, 10);
    const b = bulletinsIn.get(id);
    const n = b?.day === day ? b.n : 0;
    const room = Math.max(0, Math.min(take, BULLETINS_A_DAY - n));
    bulletinsIn.set(id, { day, n: n + room });
    return room;
}

type Theirs = Record<string, unknown> & { id: string };
async function fileRecords(a: AllyRow, item: ItemOf<'intel'>): Promise<void> {
    if (!await intelOn() || await feedHoldsBlock(ORG, a.id, null)) return;
    const markers = await ourMarkers();
    const how = howOf(a, markers);
    const inbound = a.inbound_max_clearance;
    const lists: Record<Kind, Theirs[]> = { reports: [], warrants: [], bulletins: [] };
    // Without its number nobody could ever take a record back
    for (const kind of KINDS) for (const r of item.records[kind]) if (isNumber(r.id)) lists[kind].push({ ...r, id: r.id.toLowerCase() });
    const out = skippedOf(a.id);
    const before = JSON.stringify([...out]);
    const d = desires.get(a.id);
    for (const kind of KINDS) for (const r of lists[kind]) { d?.left.delete(keyOf(kind, r.id)); out.delete(keyOf(kind, r.id)); }

    // An advisory has no level and no marker here: one that has either there stays out
    const plain = lists.warrants.filter((r) => { const ok = (feedLevelOf(r.classification_level) ?? 1) === 0 && feedCaveatsWhole(r.limiting_markers) && feedMarkerCodes(r.limiting_markers).length === 0; if (!ok) out.set(keyOf('warrants', r.id), feedMarkerCodes(r.limiting_markers)[0] ?? ''); return ok; });
    const numbers = KINDS.flatMap((kind) => lists[kind].map((r) => numberOf(kind, a.id, r.id)).filter((k): k is string => k !== null));
    const [held, deleted, closed] = [await heldAmong(a.id, numbers), await deletedHere(a.id), await closedAsWithdrawn(a.id)];

    // What is here already: protected as well as there, and open or closed by how it is kept now
    const mine = (kind: Kind): Theirs[] => lists[kind].filter((r) => held.has(numberOf(kind, a.id, r.id) ?? ''));
    const marksOf = (kind: 'reports' | 'bulletins') => mine(kind).map((r) => [r.id, r.classification_level, r.limiting_markers, r.expires_at ?? null]);
    const hidden = await followChanges(a.id, ALL, { marks: { reports: marksOf('reports'), bulletins: marksOf('bulletins') } }, markers);
    for (const kind of ['reports', 'bulletins'] as const) {
        for (const r of mine(kind)) {
            const level = feedLevelOf(r.classification_level);
            if (level === null || level > inbound) hidden.add(r.id);
            if (hidden.has(r.id)) out.set(keyOf(kind, r.id), level === null || level > inbound ? '' : feedMarkerCodes(r.limiting_markers).find((c) => !markers.some((m) => m.code === c)) ?? '');
        }
    }
    const barred = new Set(lists.warrants.filter((r) => !plain.includes(r)).map((r) => r.id));
    for (const id of barred) hidden.add(id);
    const again = KINDS.flatMap((kind) => mine(kind).filter((r) => !hidden.has(r.id) && closed[kind].has(kind === 'bulletins' ? bulletinIdFor(a.id, r.id) ?? '' : r.id)).map((r) => r.id));
    const list = again.length + hidden.size > 0 ? await theirList(a.id) : null;
    if (list) await closeWithdrawn(a.id, ALL, list, new Set([...stillClosed(a.id, list, closed).filter((id) => !again.includes(id)), ...hidden]));

    // What is new
    const known = knownOf(a.id, how);
    const offered: Lists = { reports: lists.reports, warrants: plain, bulletins: lists.bulletins };
    const { take, tried, refused, marked } = sift(a.id, offered, [held, deleted, known.here], inbound, markers);
    const by = new Map(KINDS.flatMap((kind) => lists[kind].map((r) => [numberOf(kind, a.id, r.id), { kind, r }] as const)));
    // It is here. Closed and listed again, it is asked for at once
    for (const [key, { kind, r }] of by) if (key && held.has(key) && !hidden.has(r.id)) d?.asked.delete(keyOf(kind, r.id));
    for (const key of [...refused, ...marked]) {
        known.passed.add(key);
        const of = by.get(key);
        if (of) out.set(keyOf(of.kind, of.r.id), marked.includes(key) ? feedMarkerCodes(of.r.limiting_markers).find((c) => !markers.some((m) => m.code === c)) ?? 'unread' : '');
    }
    take.bulletins = take.bulletins.slice(0, bulletinRoom(a.id, take.bulletins.length));
    let room = roomToday(a.id);
    for (const kind of KINDS) { take[kind] = take[kind].slice(0, room); room -= take[kind].length; }
    if (JSON.stringify([...out]) !== before) await setAlert(a.id, skippedWords(out));
    if (take.reports.length + take.warrants.length + take.bulletins.length === 0) return;

    const came = await importPartnerAnswer({
        id: a.id, organization_id: ORG, label: nameOf(a), url: `myrsi:${a.id}`, api_key: '', last_synced_at: null, created_at: new Date().toISOString(), partner_organization_id: null,
        sync_reports: true, sync_warrants: true, sync_bulletins: true, inbound_max_clearance: inbound,
    }, take, new Date().toISOString(), Date.now() + IMPORT_MS, (theirs) => bulletinIdFor(a.id, theirs), (kind, theirs) => { const key = numberOf(kind, a.id, theirs); if (key) known.here.add(key); });
    storedToday(a.id, came.reports + came.warrants + came.bulletins);
    // One that did not come in is asked for with the rest, as often as any other
    const now = await heldAmong(a.id, tried);
    for (const key of tried) {
        const of = by.get(key);
        if (of && now.has(key)) d?.asked.delete(keyOf(of.kind, of.r.id));
        if (of && !now.has(key) && !known.here.has(key) && (take[of.kind] as Theirs[]).includes(of.r)) d?.left.set(keyOf(of.kind, of.r.id), { kind: of.kind, id: of.r.id });
    }
    if (came.outcome !== 'ok' && came.outcome !== 'held') log.warn('the records of an ally did not come in whole', { partnerId: a.id });
}

// ── The items ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Hundreds that may wait for one ally: all it may have, twice over. */
const HUNDREDS = 2 * ALLY_LIMITS.records / ALLY_LIMITS.recordsAtOnce;

export const INTEL_KINDS: KindModules<'list' | 'want' | 'intel'> = {
    list: {
        async file(ally, item) {
            if (ally?.status !== 'Active') return;
            const lower = (ids: readonly string[]): string[] => ids.map((id) => id.toLowerCase());
            await patchAlly(ally.id, { their_list: { reports: lower(item.records.reports), warrants: lower(item.records.warrants), bulletins: lower(item.records.bulletins) }, their_list_open: true });
            revisions.set(ally.id, (revisions.get(ally.id) ?? 0) + 1);
        },
        async collect(ally) {
            if (!sharesAny(ally)) {
                await patchAlly(ally.id, { list_hash: createHash('sha256').digest('hex'), list_made_at: new Date().toISOString() });
                return { complete: true, records: NONE() };
            }
            if (!await intelOn()) return 'wait';
            const { ids, hash } = await build(ally);
            await patchAlly(ally.id, { list_hash: hash, list_made_at: new Date().toISOString() });
            return { complete: true, records: ids };
        },
    },
    want: {
        async file(ally, item) {
            if (ally?.status !== 'Active') return;
            // Nothing named: it asks for the list itself
            if (countOf(item.records) === 0 && item.ops.length === 0) { if (ally.list_hash !== null || sharesAny(ally)) await markAlly(ally.id, 'list'); return; }
            if (item.ops.length > 0) await askedOps(ally, item.ops);
            const keys = KINDS.flatMap((kind) => item.records[kind].map((id) => keyOf(kind, id)));
            if (keys.length === 0 || !sharesAny(ally)) return;
            const { count, error } = await supabase.from('myrsi_ally_marks').select('n', { count: 'exact', head: true }).eq('organization_id', ORG).eq('peer_id', ally.id).eq('kind', 'intel');
            handleSupabaseError({ error, message: 'What waits for an ally could not be counted' });
            if ((count ?? HUNDREDS) < HUNDREDS) await sendRecords(ally, keys);
        },
        // Asked for anew at each call (wantsNow)
        collect: async () => 'drop',
    },
    intel: {
        async file(ally, item) { if (ally?.status === 'Active') await fileRecords(ally, item); },
        async collect(ally, mark, room) {
            if (!sharesAny(ally)) return 'drop';
            if (!await intelOn()) return 'wait';
            const p = mark.payload as Partial<RecordIds> | null;
            const got = await intelFor(givenTo(ally), undefined, { reports: p?.reports ?? [], warrants: p?.warrants ?? [], bulletins: p?.bulletins ?? [] });
            const places = allyChannels(ally.channels).places;
            const all = KINDS.flatMap((kind) => got[kind].map((r) => (kind === 'bulletins' && !places ? { ...r, location: null } : r)).map((r) => ({ kind, r, bytes: bytesOf(r) + 1 })));
            const fit = all.filter((x) => x.bytes + AROUND <= ALLY_LIMITS.itemBytes);
            if (fit.length < all.length) log.warn('a record is larger than a call holds and stays here', { partnerId: ally.id });
            if (fit.length === 0) return 'drop';
            let left = room - AROUND;
            const now = fit.filter((x) => { const goes = x.bytes <= left; if (goes) left -= x.bytes; return goes; });
            if (now.length === 0) return 'wait';
            const rest = fit.filter((x) => !now.includes(x));
            if (rest.length > 0) {
                await sendRecords(ally, rest.map((x) => keyOf(x.kind, String(x.r.id))));
                await shrinkMark(mark.n, { ...idsOf(now.map((x) => keyOf(x.kind, String(x.r.id)))) });
            }
            const records: Record<Kind, Array<Record<string, unknown>>> = { reports: [], warrants: [], bulletins: [] };
            for (const x of now) records[x.kind].push(x.r);
            return { records };
        },
    },
};
