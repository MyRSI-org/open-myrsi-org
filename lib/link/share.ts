// What of our Intelligence a partner is given. The rules are the outside feed's own (lib/db/feedScope.ts, lib/db/system.ts), with the
// partner's switches and ceiling on top, and only bulletins somebody marked for allies.
import { getSystemRoles } from '../db/common.js';
import { applyFederableBulletins, applyFederableReports, applyFederableWarrants, getIntelSharingConfig } from '../db/system.js';
import { MANUAL_FEED_SCOPE, advisoryPerson, bulletinPerson, decideRecord, reportsNamingOurPeople, subjectsNow, type FeedClient, type ReportPerson } from '../db/feedScope.js';
import { ORG, log, nowIso, supabase, withinTime } from './store.js';
import { CURRENT_MAX } from './numbers.js';
import type { CallingPartner } from './partners.js';

/** One page of each kind. The partner asks again from where it ended. */
export const SHARE_PAGE = 500;
const MARKERS_MAX = 500;
const CHUNK = 100;

/** All a partner is told when something here could not be read. */
export const SHARE_UNAVAILABLE = 'Feed temporarily unavailable';
function stop(what: string, error: unknown): never {
    log.error('a partner could not be answered', { what, code: (error as { code?: string } | null)?.code ?? null });
    throw new Error(SHARE_UNAVAILABLE);
}

type Row = { id: string; created_at: string } & Record<string, unknown>;
interface Page { rows: Row[]; upTo: string | null }

/**
 * Where the partner carries on after a full page: the last moment below the page's final one, so that rows sharing the final
 * moment are offered again. Null when the whole page is one moment.
 */
export function carryOnFrom(rows: readonly Record<string, unknown>[], column: string): string | null {
    const last = rows[rows.length - 1]?.[column];
    for (let i = rows.length - 2; i >= 0; i -= 1) if (rows[i][column] !== last) return String(rows[i][column]);
    return null;
}

/** The most of one moment that goes out in one answer, and the most of one kind a partner takes. */
const MOMENT_MAX = 1000;
/** As much of a query as a page needs. */
interface Pages extends PromiseLike<{ data: unknown; error: unknown }> {
    eq(column: string, value: unknown): Pages;
    gt(column: string, value: unknown): Pages;
    order(column: string, o: { ascending: boolean }): Pages;
    limit(n: number): Pages;
}
const UP = { ascending: true } as const;

/** One page, by its time and then its number. A page that is all one moment goes on to the end of that moment, so there is always a step forward. */
async function pageOf(what: string, on: boolean, column: string, query: () => unknown, most = MOMENT_MAX): Promise<Page> {
    if (!on) return { rows: [], upTo: null };
    const read = async (q: Pages, n: number): Promise<Row[]> => {
        const { data, error } = await q.order(column, UP).order('id', UP).limit(n);
        if (error || !Array.isArray(data)) stop(what, error);
        return data as Row[];
    };
    const rows = await read(query() as Pages, SHARE_PAGE);
    if (rows.length < SHARE_PAGE) return { rows, upTo: null };
    const upTo = carryOnFrom(rows, column);
    if (upTo !== null) return { rows, upTo };
    const moment = String(rows[0][column]);
    while (rows.length < most) {
        const n = Math.min(SHARE_PAGE, most - rows.length);
        const more = await read((query() as Pages).eq(column, moment).gt('id', rows[rows.length - 1].id), n);
        rows.push(...more);
        if (more.length < n) return { rows, upTo: moment };
    }
    // Passed by all the same: stopping here would keep everything after it from the partner for good
    log.error('more records of one moment than one answer takes; the rest of that moment is not sent', { what, moment });
    return { rows, upTo: moment };
}

/** Each record's markers, read whole or not at all: a marker missed is a record sent that should have stayed. */
export async function markersOn(table: string, column: string, ids: readonly string[], atOnce = CHUNK): Promise<Map<string, number[]>> {
    const out = new Map<string, number[]>();
    for (let i = 0; i < ids.length; i += atOnce) {
        const some = ids.slice(i, i + atOnce);
        const { data, error } = await supabase.from(table).select(`${column}, marker_id`).in(column, some).limit(1000);
        const rows = (data ?? []) as unknown as Array<Record<string, unknown>>;
        // Too many for one answer: half as many records at a time
        if (!error && rows.length >= 1000 && some.length > 1) { for (const [id, on] of await markersOn(table, column, some, Math.ceil(some.length / 2))) out.set(id, on); continue; }
        if (error || rows.length >= 1000) stop(`markers of ${table}`, error);
        for (const r of rows) out.set(String(r[column]), [...(out.get(String(r[column])) ?? []), Number(r.marker_id)]);
    }
    return out;
}

/** The highest level anything leaves at: the organisation's own setting. A setting that cannot be read sends nothing. */
export async function ourCeiling(): Promise<number> {
    const cfg = await getIntelSharingConfig(ORG, { strict: true }) as { maxShareableClearance?: unknown } | null;
    const v = cfg?.maxShareableClearance;
    return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}
export const ceilingFor = async (partner: Pick<CallingPartner, 'outboundMaxClearance'>): Promise<number> => Math.min(await ourCeiling(), partner.outboundMaxClearance);

/** A partner's `since` as an instant, or none. */
export function sinceOf(raw: unknown): string | undefined {
    if (typeof raw !== 'string' || raw === '' || raw.length > 40) return undefined;
    // A plus sign arrives as a space when it was not escaped
    const at = Date.parse(raw.replace(' ', '+'));
    return Number.isFinite(at) ? raw.replace(' ', '+') : undefined;
}

export interface SharedIntel {
    reports: Array<Record<string, unknown>>;
    warrants: Array<Record<string, unknown>>;
    bulletins: Array<Record<string, unknown>>;
    /** `more`: this answer was cut, and the next one carries on exactly at `fetchedAt`. */
    _meta: { maxShareableLevel: number; fetchedAt: string; more?: true };
}

/** The records asked for by number; each is judged as any other is. */
export interface Asked { reports: readonly string[]; warrants: readonly string[]; bulletins: readonly string[] }
/** Whoever is given something: only what decides it. */
export type Given = Pick<CallingPartner, 'id' | 'channels' | 'outboundMaxClearance'>;

export async function intelFor(partner: Given, since?: string, only?: Asked): Promise<SharedIntel> {
    // Before the reads: what is written while they run is offered next time
    const readAt = nowIso();
    const wanted = (kind: keyof Asked): boolean => partner.channels[kind] === true && (!only || only[kind].length > 0);
    const [wantReports, wantWarrants, wantBulletins] = [wanted('reports'), wanted('warrants'), wanted('bulletins')];
    const among = <Q>(q: Q, kind: keyof Asked): Q => (only ? (q as { in(column: 'id', ids: string[]): Q }).in('id', [...only[kind]]) : q);
    const [ceiling, markers] = await Promise.all([
        ceilingFor(partner),
        supabase.from('security_limiting_markers').select('id, code, sync_restricted').eq('organization_id', ORG).order('id', { ascending: true }).limit(MARKERS_MAX),
    ]);
    if (markers.error || !markers.data || markers.data.length >= MARKERS_MAX) stop('markers', markers.error);
    const markerOf = new Map((markers.data as Array<{ id: number; code: string; sync_restricted: boolean | null }>).map((m) => [m.id, m]));

    const reportCols = 'id, target_id, subject_id, subject_type, threat_level, tags, summary, created_at, accepted_at, affiliated_org, classification_level';
    // The level in the read itself: pages of what stays home would keep what goes out waiting
    const reports = () => among(applyFederableReports(supabase.from('intel_reports').select(reportCols)).eq('organization_id', ORG).lte('classification_level', ceiling), 'reports');
    const warrants = () => among(applyFederableWarrants(supabase.from('warrants').select('id, target_rsi_handle, reason, action, uec_reward, status, created_at')).eq('organization_id', ORG), 'warrants');
    const bulletins = () => among(applyFederableBulletins(supabase.from('intel_bulletins').select('id, title, body, threat_level, location, expires_at, classification_level, created_at, subject_id, subject_kind, subject_handle'), readAt)
        .eq('organization_id', ORG).eq('shared_with_allies', true).lte('classification_level', ceiling), 'bulletins');
    // A report leaves once it is accepted, which may be long after it was written
    const accepted = await pageOf('reports accepted since', wantReports && !!since, 'accepted_at', () => reports().gt('accepted_at', since!).lte('created_at', since!), SHARE_PAGE);
    const [written, advisories, notes] = await Promise.all([
        pageOf('reports', wantReports, 'created_at', () => (since ? reports().gt('created_at', since) : reports()), MOMENT_MAX - accepted.rows.length),
        pageOf('advisories', wantWarrants, 'created_at', () => (since ? warrants().gt('created_at', since) : warrants())),
        pageOf('bulletins', wantBulletins, 'created_at', () => (since ? bulletins().gt('created_at', since) : bulletins())),
    ]);

    const client = supabase as unknown as FeedClient;
    const reportRows = [...written.rows, ...accepted.rows];
    const [onReports, onBulletins, onWarrants] = await Promise.all([
        markersOn('intel_report_limiting_markers', 'report_id', reportRows.map((r) => r.id)),
        markersOn('intel_bulletin_limiting_markers', 'bulletin_id', notes.rows.map((r) => r.id)),
        markersOn('warrant_limiting_markers', 'warrant_id', advisories.rows.map((r) => r.id)),
    ]);
    let subjects: Awaited<ReturnType<typeof subjectsNow>>;
    let ours: Array<Map<string, 'member' | 'client'>>;
    try {
        subjects = await subjectsNow(client, ORG, reportRows.map((r) => r.subject_id as string | null));
        ours = [
            await reportsNamingOurPeople(client, ORG, reportRows.map((r) => reportPerson(r, subjects)), clientRole),
            await reportsNamingOurPeople(client, ORG, advisories.rows.map((w) => advisoryPerson(w as { id: string })), clientRole),
            await reportsNamingOurPeople(client, ORG, notes.rows.map((b) => bulletinPerson(b as { id: string })), clientRole),
        ];
    } catch (err) { stop('who a record is about', err); }

    /** Sent with its markers' codes, or null: about one of ours, over the ceiling, held by a marker, or by one we do not know. */
    const codesOf = (kind: 'report' | 'advisory' | 'bulletin', r: Row, on: number[] | undefined, person: 'member' | 'client' | undefined): string[] | null => {
        const held = (on ?? []).some((id) => markerOf.get(id)?.sync_restricted !== false);
        const level = typeof r.classification_level === 'number' ? r.classification_level : 0;
        const d = decideRecord({ kind, level, caveat: held, caveated: (on ?? []).length > 0, ourPerson: person ?? null }, MANUAL_FEED_SCOPE, ceiling);
        return d.outcome === 'sent' ? (on ?? []).map((id) => markerOf.get(id)!.code) : null;
    };
    const outReports: SharedIntel['reports'] = [];
    for (const r of reportRows) {
        const codes = codesOf('report', r, onReports.get(r.id), ours[0].get(r.id));
        if (!codes) continue;
        const { subject_id, accepted_at: _acceptedAt, ...wire } = r;
        outReports.push({ ...wire, target_id: subjects.get(String(subject_id))?.handle ?? r.target_id, limiting_markers: codes });
    }
    const outBulletins: SharedIntel['bulletins'] = [];
    for (const b of notes.rows) {
        const codes = codesOf('bulletin', b, onBulletins.get(b.id), ours[2].get(b.id));
        if (!codes) continue;
        const { subject_id: _id, subject_kind: _kind, subject_handle: _handle, ...wire } = b;
        outBulletins.push({ ...wire, limiting_markers: codes });
    }
    // An advisory has no place for a marker on the wire, so one that carries any stays
    const outWarrants = advisories.rows.filter((w) => !onWarrants.has(w.id) && codesOf('advisory', w, undefined, ours[1].get(w.id)) !== null);

    const stops = [written.upTo, accepted.upTo, advisories.upTo, notes.upTo].filter((t): t is string => t !== null);
    // By the text where the moment is one to a millisecond: the database counts finer
    const earliest = stops.sort((a, b) => Date.parse(a) - Date.parse(b) || (a < b ? -1 : 1))[0];
    return { reports: outReports, warrants: outWarrants, bulletins: outBulletins, _meta: { maxShareableLevel: ceiling, fetchedAt: earliest ?? readAt, ...(earliest ? { more: true as const } : {}) } };
}

const clientRole = async (): Promise<number | null> => { const id = (await getSystemRoles(ORG))?.client?.id; return typeof id === 'number' ? id : null; };
/** The subject a report is on now, and the handle it was filed under. */
function reportPerson(r: Row, subjects: Awaited<ReturnType<typeof subjectsNow>>): ReportPerson {
    const on = subjects.get(String(r.subject_id));
    return on ? { id: r.id, subject_type: on.kind === 'person' ? 'Person' : null, target_id: on.handle } : r as ReportPerson;
}

// ── What we share now ──────────────────────────────────────────────────────────────────────────────────────────────────

/** It is asked for with every pull, which is minutes apart. */
const CURRENT_AGAIN_MS = 20_000;
/** A partner gives up after 15 seconds of silence. What takes longer than this is told with its next question. */
const CURRENT_WAIT_MS = 5000;
/** The longest a partner lets pass between two questions is four hours. */
const CURRENT_KEPT_MS = 5 * 3_600_000;
/** What was written this long before a list was begun may not be in it. */
const CURRENT_MARGIN_MS = 60_000;

/** How a record is kept here now: its number, its level, its markers' codes, and a bulletin's end. */
export type Mark = [id: string, level: number, codes: string[], end: string | null];
/** The numbers of everything this partner is given today, each kind whole or not there at all. `marks`: every bulletin, and each report that has a level or a marker. */
export interface CurrentIntel { reports?: string[]; warrants?: string[]; bulletins?: string[]; marks?: { reports?: Mark[]; bulletins?: Mark[] } }

/** Every row of a query, a thousand at a time by its number, or null when there are more than `most`. */
async function everyId(what: string, most: number, query: () => unknown, column = 'id'): Promise<Row[] | null> {
    const out: Row[] = [];
    for (;;) {
        const last = out[out.length - 1]?.[column];
        const { data, error } = await (last === undefined ? query() as Pages : (query() as Pages).gt(column, last)).order(column, UP).limit(1000);
        if (error || !Array.isArray(data)) stop(what, error);
        out.push(...data as Row[]);
        if (out.length > most) return null;
        if (data.length < 1000) return out;
    }
}

interface Listing { under: string; from: number; work: Promise<CurrentIntel | null>; done: CurrentIntel | null; took: number; late: boolean }
const listings = new Map<string, Listing>();
/** For tests: as a server that has just started. */
export function forgetListings(): void { listings.clear(); }
type Told = CurrentIntel | undefined;
/** A list with the records of an answer put in: whatever went out just now stands. */
export const withSent = (list: Told, sent: Pick<SharedIntel, 'reports' | 'warrants' | 'bulletins'>): Told => list && { marks: list.marks, ...Object.fromEntries((['reports', 'warrants', 'bulletins'] as const)
    .map((k) => [k, list[k] && [...new Set([...list[k], ...sent[k].map((r) => String(r.id))])]])) };

/**
 * The list of what still stands, for one answer. A large one takes longer than a partner waits: then the answer goes without it, the
 * work runs on, and the next answer takes it. Records written since it was begun are not in it and the partner would close them, so
 * they are read and put in.
 */
export async function currentFor(partner: CallingPartner, waitMs = CURRENT_WAIT_MS): Promise<Told> {
    const ceiling = await ceilingFor(partner);
    // One made under other switches or another ceiling says nothing any more
    const under = JSON.stringify([ceiling, partner.channels.reports === true, partner.channels.warrants === true, partner.channels.bulletins === true]);
    let l = listings.get(partner.id);
    const age = l ? Date.now() - l.from : Infinity;
    if (!l || l.under !== under || age > CURRENT_KEPT_MS || (l.done && !l.late)) {
        if (l && l.under === under && age < CURRENT_AGAIN_MS) return undefined;
        l = begin(partner, ceiling, under);
    }
    const list = l.done ?? await withinTime(waitMs, l.work);
    if (!list) { l.late = true; return undefined; }
    if (!l.late) return list;
    // A late one is used once. If it is that slow every time, the next one is begun now for the next answer
    l.late = false;
    if (l.took > waitMs) begin(partner, ceiling, under).late = true;
    const since = await intelFor(partner, new Date(l.from - CURRENT_MARGIN_MS).toISOString());
    return since._meta.more ? undefined : withSent(list, since);
}
function begin(partner: CallingPartner, ceiling: number, under: string): Listing {
    const l: Listing = { under, from: Date.now(), done: null, took: 0, late: false, work: Promise.resolve(null) };
    listings.set(partner.id, l);
    l.work = listFor(partner, ceiling).then((list) => { l.done = list; l.took = Date.now() - l.from; return list; }, () => { if (listings.get(partner.id) === l) listings.delete(partner.id); return null; });
    return l;
}

/**
 * What of ours this partner is given now, by number, under the rules of intelFor: whatever it holds beside these was withdrawn, deleted
 * or put out of its reach since. A kind that is switched off is an empty list. One that cannot be read whole is left out, and says nothing.
 */
async function listFor(partner: CallingPartner, ceiling: number): Promise<CurrentIntel> {
    const { reports, warrants, bulletins } = await standing(partner, ceiling, (what, err) => { log.warn('a partner is not told what still stands', { what, kind: err instanceof Error ? err.name : typeof err }); return undefined; });
    const ids = (list: Kept[] | undefined): string[] | undefined => list?.map((k) => k.mark[0]);
    return { reports: ids(reports), warrants: ids(warrants), bulletins: ids(bulletins), marks: { reports: reports?.map((k) => k.mark).filter(([, level, codes]) => level > 0 || codes.length > 0), bulletins: bulletins?.map((k) => k.mark) } };
}
/** A record that stands, with the time it was written. */
export interface Kept { mark: Mark; made: string }
/** All of it or nothing: a kind that cannot be read whole throws. */
export const standingFor = async (partner: Given): Promise<{ reports: Kept[]; warrants: Kept[]; bulletins: Kept[] }> => {
    const { reports, warrants, bulletins } = await standing(partner, await ceilingFor(partner), (_what, err) => { throw err; }, STANDING_MAX);
    if (!reports || !warrants || !bulletins) throw new Error(SHARE_UNAVAILABLE);
    return { reports, warrants, bulletins };
};
/** More records of one kind than any org has. */
const STANDING_MAX = 50_000;

async function standing(partner: Given, ceiling: number, unread: (what: string, err: unknown) => undefined, most = CURRENT_MAX): Promise<{ reports?: Kept[]; warrants?: Kept[]; bulletins?: Kept[] }> {
    const client = supabase as unknown as FeedClient;
    const { data: marks, error: marksError } = await supabase.from('security_limiting_markers').select('id, code, sync_restricted').eq('organization_id', ORG).order('id', { ascending: true }).limit(MARKERS_MAX);
    if (marksError || !marks || marks.length >= MARKERS_MAX) stop('markers', marksError);
    const codeOf = new Map(marks.filter((m) => m.sync_restricted === false).map((m) => [Number(m.id), String(m.code)]));
    /** Which of these stand, and how they are kept. `any`: every marker keeps an advisory at home, since it has no place for one on its way. */
    const kind = async (on: boolean, what: string, query: () => unknown, links: [string, string, 'any' | 'closed'], person: (rows: Row[]) => Promise<ReportPerson[]>): Promise<Kept[] | undefined> => {
        if (!on) return [];
        try {
            const rows = await everyId(what, most, query);
            if (!rows) throw new Error('There is too much of it.');
            const carried = marks.length > 0 ? await markersOn(links[0], links[1], rows.map((r) => r.id)) : new Map<string, number[]>();
            const held = (r: Row): boolean => (carried.get(r.id) ?? []).some((m) => links[2] === 'any' || !codeOf.has(m));
            const named = await reportsNamingOurPeople(client, ORG, await person(rows), clientRole);
            return rows.filter((r) => !held(r) && !named.has(r.id)).map((r): Kept => ({ mark: [r.id, Number(r.classification_level ?? 0), (carried.get(r.id) ?? []).map((m) => codeOf.get(m)!), (r.expires_at as string | undefined) ?? null], made: r.created_at }));
        } catch (err) {
            return unread(what, err);
        }
    };
    const now = nowIso();
    const reports = await kind(partner.channels.reports === true, 'reports', () => applyFederableReports(supabase.from('intel_reports').select('id, target_id, subject_id, subject_type, classification_level, created_at')).eq('organization_id', ORG).lte('classification_level', ceiling),
        ['intel_report_limiting_markers', 'report_id', 'closed'], async (rows) => { const on = await subjectsNow(client, ORG, rows.map((r) => r.subject_id as string | null)); return rows.map((r) => reportPerson(r, on)); });
    const warrants = await kind(partner.channels.warrants === true, 'advisories', () => applyFederableWarrants(supabase.from('warrants').select('id, target_rsi_handle, created_at')).eq('organization_id', ORG),
        ['warrant_limiting_markers', 'warrant_id', 'any'], async (rows) => rows.map((w) => advisoryPerson(w as { id: string })));
    const bulletins = await kind(partner.channels.bulletins === true, 'bulletins', () => applyFederableBulletins(supabase.from('intel_bulletins').select('id, subject_id, subject_kind, subject_handle, classification_level, expires_at, created_at'), now).eq('organization_id', ORG).eq('shared_with_allies', true).lte('classification_level', ceiling),
        ['intel_bulletin_limiting_markers', 'bulletin_id', 'closed'], async (rows) => rows.map((b) => bulletinPerson(b as { id: string })));
    return { reports, warrants, bulletins };
}
